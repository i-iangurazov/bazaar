import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";

import { getRedisPublisher } from "@/server/redis";
import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";

type Scope = { organizationId: string; userId: string; storeIds: string[] | null };
type LocalSelection = { ids: string[]; size: number; expiresAt: number };
type SelectionMetadata = { bytes: number; parts: number; count: number };
const TTL_SECONDS = 3_600;
const TTL_MS = TTL_SECONDS * 1_000;
const CHUNK_BYTES = 512 * 1_024;
const MAX_COMPRESSED_BYTES = 16 * 1_024 * 1_024;
const MAX_RAW_BYTES = 64 * 1_024 * 1_024;
const MAX_LOCAL_BYTES = 32 * 1_024 * 1_024;
const MAX_LOCAL_ENTRIES = 128;
const MAX_SELECTIONS = 12;
const encode = promisify(gzip);
const decode = promisify(gunzip);
const local = new Map<string, LocalSelection>();
let localBytes = 0;

const conflict = () => new AppError("conflict", "CONFLICT", 409);
const scopeKey = (scope: Scope) =>
  "mmarket:catalog-selection:v1:" +
  createHash("sha256")
    .update(
      JSON.stringify([
        scope.organizationId,
        scope.userId,
        scope.storeIds === null ? null : [...new Set(scope.storeIds)].sort(),
      ]),
    )
    .digest("hex");
const selectionKey = (key: string, id: string) => key + ":" + id;
const metaKey = (key: string) => key + ":meta";
const partKey = (key: string, part: number) => key + ":part:" + part;
const versionsKey = (key: string) => key + ":versions";

function removeLocal(key: string) {
  const item = local.get(key);
  if (item) localBytes -= item.size;
  local.delete(key);
}
function remember(key: string, ids: string[], size: number) {
  removeLocal(key);
  for (const [stored, entry] of local) if (entry.expiresAt <= Date.now()) removeLocal(stored);
  if (size > MAX_LOCAL_BYTES) return false;
  while ((localBytes + size > MAX_LOCAL_BYTES || local.size >= MAX_LOCAL_ENTRIES) && local.size)
    removeLocal(local.keys().next().value!);
  local.set(key, { ids, size, expiresAt: Date.now() + TTL_MS });
  localBytes += size;
  return true;
}
function getLocal(key: string) {
  const entry = local.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    removeLocal(key);
    return null;
  }
  entry.expiresAt = Date.now() + TTL_MS;
  local.delete(key);
  local.set(key, entry);
  return entry.ids;
}
function readMeta(value: string | null): SelectionMetadata | null {
  try {
    if (!value) return null;
    const meta = JSON.parse(value) as SelectionMetadata;
    return Number.isSafeInteger(meta.count) &&
      meta.count >= 0 &&
      Number.isSafeInteger(meta.bytes) &&
      meta.bytes > 0 &&
      meta.bytes <= MAX_COMPRESSED_BYTES &&
      Number.isSafeInteger(meta.parts) &&
      meta.parts === Math.ceil(meta.bytes / CHUNK_BYTES)
      ? meta
      : null;
  } catch {
    return null;
  }
}
async function trimSelections(
  base: string,
  redis: NonNullable<ReturnType<typeof getRedisPublisher>>,
) {
  const ids = await redis.zrange(versionsKey(base), 0, -(MAX_SELECTIONS + 1));
  if (!ids.length) return;
  const metas = await Promise.all(
    ids.map((id) => redis.get(metaKey(selectionKey(base, id))).then(readMeta)),
  );
  const trim = redis.pipeline();
  for (let i = 0; i < ids.length; i++) {
    const key = selectionKey(base, ids[i]);
    trim.zrem(versionsKey(base), ids[i]);
    trim.del(metaKey(key));
    for (let part = 0; part < (metas[i]?.parts ?? 0); part++) trim.del(partKey(key, part));
    removeLocal(key);
  }
  await trim.exec();
}

// Retain only the exact IDs from the original authorized confirmation. Product
// content, prices, stock, source data, and payment or marketplace credentials
// are deliberately absent. A new catalog generation cannot change the set.
export async function createCatalogSelectionIds(scope: Scope, ids: string[]) {
  const id = randomUUID();
  const base = scopeKey(scope);
  const key = selectionKey(base, id);
  const raw = JSON.stringify(ids);
  const size = Buffer.byteLength(raw);
  if (size > MAX_RAW_BYTES) throw conflict();
  const retained = remember(key, ids, size);
  let shared = false;
  try {
    const redis = getRedisPublisher();
    if (redis) {
      const body = await encode(raw, { level: 3 });
      if (body.length <= MAX_COMPRESSED_BYTES) {
        const meta: SelectionMetadata = {
          bytes: body.length,
          parts: Math.ceil(body.length / CHUNK_BYTES),
          count: ids.length,
        };
        const write = redis.pipeline();
        for (let part = 0; part < meta.parts; part++)
          write.set(
            partKey(key, part),
            body.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES),
            "EX",
            TTL_SECONDS,
          );
        const result = await write.exec();
        if (!result || result.some(([error]) => error)) throw conflict();
        await redis.set(metaKey(key), JSON.stringify(meta), "EX", TTL_SECONDS);
        await redis.zadd(versionsKey(base), Date.now(), id);
        await redis.expire(versionsKey(base), TTL_SECONDS);
        shared = true;
        await trimSelections(base, redis);
      }
    }
  } catch {
    // This process may still have the bounded local selection; never recreate
    // a missing selection from a current filter that could broaden its scope.
  }
  if (!shared && !retained) throw conflict();
  return id;
}

export async function readCatalogSelectionIds(scope: Scope, id: string): Promise<string[]> {
  await assertMarketplaceFeature(scope.organizationId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw conflict();
  const base = scopeKey(scope);
  const key = selectionKey(base, id);
  const cached = getLocal(key);
  try {
    const redis = getRedisPublisher();
    if (redis) {
      const meta = readMeta(await redis.get(metaKey(key)));
      if (meta) {
        let ids = cached;
        if (ids && ids.length !== meta.count) throw conflict();
        if (!ids) {
          const parts = redis.pipeline();
          for (let part = 0; part < meta.parts; part++) parts.getBuffer(partKey(key, part));
          const result = await parts.exec();
          if (!result || result.some(([error, value]) => error || !Buffer.isBuffer(value)))
            throw conflict();
          const joined = Buffer.concat(result.map(([, value]) => value as Buffer));
          if (joined.length !== meta.bytes) throw conflict();
          const raw = await decode(joined, { maxOutputLength: MAX_RAW_BYTES });
          const parsed: unknown = JSON.parse(raw.toString("utf8"));
          if (
            !Array.isArray(parsed) ||
            parsed.length !== meta.count ||
            parsed.some((value) => typeof value !== "string")
          )
            throw conflict();
          ids = parsed as string[];
          remember(key, ids, raw.length);
        }
        const ttl = redis
          .pipeline()
          .expire(metaKey(key), TTL_SECONDS)
          .zadd(versionsKey(base), Date.now(), id)
          .expire(versionsKey(base), TTL_SECONDS);
        for (let part = 0; part < meta.parts; part++) ttl.expire(partKey(key, part), TTL_SECONDS);
        await ttl.exec();
        return ids;
      }
    }
  } catch {
    // A cached exact set is safe to reuse, while an absent token must be
    // explicitly renewed by the operator.
  }
  if (cached) return cached;
  throw conflict();
}
