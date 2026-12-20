import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { setTimeout as pause } from "node:timers/promises";

import type { MarketReport, MarketRow } from "@/lib/mMarketBranches";
import type {
  CatalogFilter,
  CatalogPageInput,
  CatalogScope,
  CatalogSelectionInput,
} from "@/lib/mMarketCatalogPage";
import { getRedisPublisher } from "@/server/redis";
import { prisma } from "@/server/db/prisma";

import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { previewDraftCatalog } from "./mMarketDraftPreview";
import { createCatalogSelectionIds } from "./mMarketCatalogSelectionStore";
export { readCatalogSelectionIds } from "./mMarketCatalogSelectionStore";

type Scope = Parameters<typeof previewDraftCatalog>[0];
type CatalogReport = MarketReport;
export type CatalogSnapshot = {
  id: string;
  capturedAt: string;
  generatedAt: string;
  report: CatalogReport;
};

const FRESH_MS = 20_000;
export const MAX_CATALOG_SNAPSHOT_PRODUCTS = 6_000;
const PIN_MS = 900_000;
const TTL_SECONDS = PIN_MS / 1_000;
const CHUNK_BYTES = 512 * 1_024;
const MAX_COMPRESSED_BYTES = 64 * 1_024 * 1_024;
const MAX_RAW_BYTES = 256 * 1_024 * 1_024;
const MAX_LOCAL_BYTES = 128 * 1_024 * 1_024;
const MAX_LOCAL_ENTRIES = 32;
const MAX_GENERATIONS_PER_SCOPE = 8;
const MAX_SCOPE_BYTES = 96 * 1_024 * 1_024;
const encode = promisify(gzip);
const decode = promisify(gunzip);

type SnapshotMetadata = {
  id: string;
  capturedAt: string;
  generatedAt: string;
  parts: number;
  bytes: number;
};
type LocalEntry = {
  scopeKey: string;
  size: number;
  snapshot: CatalogSnapshot;
};
const local = new Map<string, LocalEntry>();
let localBytes = 0;
const inFlight = new Map<string, { sequence: number; promise: Promise<CatalogSnapshot> }>();
let sequence = 0;

const conflict = () => new AppError("conflict", "CONFLICT", 409);
const scopeKeyOf = ({ organizationId, storeIds }: Scope) => {
  const scopeHash = createHash("sha256")
    .update(
      JSON.stringify([organizationId, storeIds === null ? null : [...new Set(storeIds)].sort()]),
    )
    .digest("hex");
  return "mmarket:catalog:v1:" + scopeHash;
};
const snapshotKey = (scopeKey: string, id: string) => scopeKey + ":snapshot:" + id;
const pointerKey = (scopeKey: string) => scopeKey + ":current";
const versionsKey = (scopeKey: string) => scopeKey + ":versions";
const metaKey = (key: string) => key + ":meta";
const partKey = (key: string, part: number) => key + ":part:" + part;
const age = (capturedAt: string) => Date.now() - Date.parse(capturedAt);

function removeLocal(key: string) {
  const entry = local.get(key);
  if (entry) localBytes -= entry.size;
  local.delete(key);
}
function rememberLocal(scopeKey: string, snapshot: CatalogSnapshot, size: number) {
  const key = snapshotKey(scopeKey, snapshot.id);
  removeLocal(key);
  for (const [storedKey, entry] of local)
    if (age(entry.snapshot.capturedAt) >= PIN_MS) removeLocal(storedKey);
  if (size > MAX_LOCAL_BYTES) return false;
  while ((localBytes + size > MAX_LOCAL_BYTES || local.size >= MAX_LOCAL_ENTRIES) && local.size) {
    removeLocal(local.keys().next().value!);
  }
  local.set(key, { scopeKey, snapshot, size });
  localBytes += size;
  return true;
}
function localSnapshot(scopeKey: string, id: string) {
  const key = snapshotKey(scopeKey, id);
  const entry = local.get(key);
  if (!entry) return null;
  if (age(entry.snapshot.capturedAt) >= PIN_MS) {
    removeLocal(key);
    return null;
  }
  // Bounded LRU across tenants and memberships.
  local.delete(key);
  local.set(key, entry);
  return entry.snapshot;
}
function newestLocal(scopeKey: string) {
  let newest: CatalogSnapshot | null = null;
  for (const [key, entry] of local) {
    if (age(entry.snapshot.capturedAt) >= PIN_MS) {
      removeLocal(key);
      continue;
    }
    if (entry.scopeKey !== scopeKey) continue;
    if (!newest || entry.snapshot.capturedAt >= newest.capturedAt) newest = entry.snapshot;
  }
  return newest && age(newest.generatedAt) < FRESH_MS ? newest : null;
}
function readMetadata(value: string | null): SnapshotMetadata | null {
  if (!value) return null;
  try {
    const data = JSON.parse(value) as SnapshotMetadata;
    if (
      !/^[0-9a-f-]{36}$/i.test(data.id) ||
      !Number.isFinite(Date.parse(data.capturedAt)) ||
      !Number.isFinite(Date.parse(data.generatedAt)) ||
      age(data.capturedAt) >= PIN_MS ||
      !Number.isInteger(data.parts) ||
      data.parts < 1 ||
      !Number.isInteger(data.bytes) ||
      data.bytes < 1 ||
      data.bytes > MAX_COMPRESSED_BYTES ||
      data.parts !== Math.ceil(data.bytes / CHUNK_BYTES)
    )
      return null;
    return data;
  } catch {
    return null;
  }
}

async function trimVersions(
  scopeKey: string,
  redis: NonNullable<ReturnType<typeof getRedisPublisher>>,
) {
  const ids = await redis.zrange(versionsKey(scopeKey), 0, -1);
  const metas = await Promise.all(
    ids.map((id) => redis.get(metaKey(snapshotKey(scopeKey, id))).then(readMetadata)),
  );
  let bytes = 0;
  let retained = 0;
  // Keep the newest snapshots and evict old generations instead of allowing
  // repeated refreshes to consume an unbounded amount of Redis storage.
  for (let i = ids.length - 1; i >= 0; i--) {
    const meta = metas[i];
    if (meta && retained < MAX_GENERATIONS_PER_SCOPE && bytes + meta.bytes <= MAX_SCOPE_BYTES) {
      bytes += meta.bytes;
      retained++;
      continue;
    }
    const key = snapshotKey(scopeKey, ids[i]);
    const keys = [metaKey(key)];
    for (let part = 0; part < (meta?.parts ?? 0); part++) keys.push(partKey(key, part));
    const remove = redis.pipeline().zrem(versionsKey(scopeKey), ids[i]);
    for (const name of keys) remove.del(name);
    await remove.exec();
    removeLocal(key);
  }
}

async function publishSnapshot(scopeKey: string, snapshot: CatalogSnapshot) {
  const serialized = JSON.stringify(snapshot);
  const size = Buffer.byteLength(serialized);
  if (size > MAX_RAW_BYTES) throw conflict();
  const retainedLocally = rememberLocal(scopeKey, snapshot, size);
  let shared = false;
  try {
    const redis = getRedisPublisher();
    if (redis) {
      const body = await encode(serialized, { level: 3 });
      if (body.length <= MAX_COMPRESSED_BYTES) {
        const metadata: SnapshotMetadata = {
          id: snapshot.id,
          capturedAt: snapshot.capturedAt,
          generatedAt: snapshot.generatedAt,
          bytes: body.length,
          parts: Math.ceil(body.length / CHUNK_BYTES),
        };
        const key = snapshotKey(scopeKey, snapshot.id);
        const write = redis.pipeline();
        for (let part = 0; part < metadata.parts; part++) {
          write.set(
            partKey(key, part),
            body.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES),
            "EX",
            TTL_SECONDS,
          );
        }
        const result = await write.exec();
        if (!result || result.some(([err]) => err)) throw conflict();
        const encodedMeta = JSON.stringify(metadata);
        // Publish metadata only after every part has landed. An older, slower
        // catalog read cannot displace a newer generation in the current pointer.
        await redis.set(metaKey(key), encodedMeta, "EX", TTL_SECONDS);
        await redis.eval(
          `local old=redis.call('GET',KEYS[1])
          if not old or cjson.decode(old).capturedAt <= ARGV[2] then
            redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[3])
          end
          redis.call('ZADD',KEYS[2],ARGV[4],ARGV[5])
          redis.call('EXPIRE',KEYS[2],ARGV[3])
          return 1`,
          2,
          pointerKey(scopeKey),
          versionsKey(scopeKey),
          encodedMeta,
          snapshot.capturedAt,
          TTL_SECONDS,
          Date.parse(snapshot.capturedAt),
          snapshot.id,
        );
        shared = true;
        await trimVersions(scopeKey, redis);
      }
    }
  } catch {
    // A local, bounded cache keeps the same authorized snapshot available in
    // this process when the shared cache is temporarily unavailable.
  }
  if (!shared && !retainedLocally) throw conflict();
}

async function sharedSnapshot(scopeKey: string, id: string, metadata?: SnapshotMetadata) {
  const redis = getRedisPublisher();
  if (!redis) return null;
  const key = snapshotKey(scopeKey, id);
  const meta = metadata ?? readMetadata(await redis.get(metaKey(key)));
  if (!meta || meta.id !== id) return null;
  const read = redis.pipeline();
  for (let part = 0; part < meta.parts; part++) read.getBuffer(partKey(key, part));
  const result = await read.exec();
  if (!result || result.some(([error, value]) => error || !Buffer.isBuffer(value))) return null;
  const body = Buffer.concat(result.map(([, value]) => value as Buffer));
  if (body.length !== meta.bytes) return null;
  const raw = await decode(body, { maxOutputLength: MAX_RAW_BYTES });
  const snapshot = JSON.parse(raw.toString("utf8")) as CatalogSnapshot;
  if (
    snapshot.id !== id ||
    snapshot.capturedAt !== meta.capturedAt ||
    snapshot.generatedAt !== meta.generatedAt
  )
    return null;
  // JSON cache serialization converts Date instances; preserve the report's
  // established contract for both process-local and shared cache reads.
  for (const row of snapshot.report.rows)
    if (row.lastExportedAt) row.lastExportedAt = new Date(row.lastExportedAt);
  rememberLocal(scopeKey, snapshot, raw.length);
  return snapshot;
}

async function freshSharedSnapshot(scopeKey: string, notBefore?: number) {
  const redis = getRedisPublisher();
  if (!redis) return null;
  const meta = readMetadata(await redis.get(pointerKey(scopeKey)));
  if (!meta || age(meta.generatedAt) >= FRESH_MS) return null;
  if (notBefore !== undefined && Date.parse(meta.capturedAt) <= notBefore) return null;
  return localSnapshot(scopeKey, meta.id) ?? (await sharedSnapshot(scopeKey, meta.id, meta));
}

async function buildCatalogSnapshot(scope: Scope, scopeKey: string) {
  const capturedAt = new Date().toISOString();
  const { report } = await previewDraftCatalog(
    scope,
    false,
    true,
    true,
    true,
    undefined,
    MAX_CATALOG_SNAPSHOT_PRODUCTS,
  );
  const snapshot = { id: randomUUID(), capturedAt, generatedAt: new Date().toISOString(), report };
  await publishSnapshot(scopeKey, snapshot);
  return snapshot;
}

// Across Vercel instances, one caller owns a full report build while readers
// can use the resulting generation. A forced refresh after a mutation cannot
// join an older generation and accidentally re-display pre-mutation state.
async function buildWithSharedLock(scope: Scope, scopeKey: string, notBefore?: number) {
  const key = scopeKey + ":build";
  const owner = randomUUID();
  let redis: ReturnType<typeof getRedisPublisher>;
  try {
    redis = getRedisPublisher();
  } catch {
    return buildCatalogSnapshot(scope, scopeKey);
  }
  if (!redis) return buildCatalogSnapshot(scope, scopeKey);
  const deadline = Date.now() + 45_000;
  let acquired = false;
  try {
    while (!acquired) {
      const cached = await freshSharedSnapshot(scopeKey, notBefore);
      if (cached) return cached;
      acquired = (await redis.set(key, owner, "PX", 90_000, "NX")) === "OK";
      if (acquired || Date.now() >= deadline) break;
      await pause(200);
    }
  } catch {
    // If Redis is unavailable, the bounded process-level single-flight cache
    // below still prevents duplicate catalog reads in this instance.
    return buildCatalogSnapshot(scope, scopeKey);
  }
  if (!acquired) throw conflict();
  try {
    const cached = await freshSharedSnapshot(scopeKey, notBefore).catch(() => null);
    return cached ?? (await buildCatalogSnapshot(scope, scopeKey));
  } finally {
    await redis
      .eval(
        "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
        1,
        key,
        owner,
      )
      .catch(() => undefined);
  }
}

export async function getCurrentCatalogSnapshot(
  scope: Scope,
  refresh = false,
): Promise<CatalogSnapshot> {
  const requestedSequence = ++sequence;
  const requestedAt = Date.now();
  await assertMarketplaceFeature(scope.organizationId);
  const scopeKey = scopeKeyOf(scope);
  if (!refresh) {
    try {
      const redis = getRedisPublisher();
      const cached = redis ? await freshSharedSnapshot(scopeKey) : newestLocal(scopeKey);
      if (cached) return cached;
    } catch {
      const cached = newestLocal(scopeKey);
      if (cached) return cached;
    }
  }
  while (true) {
    const pending = inFlight.get(scopeKey);
    if (!pending) break;
    if (!refresh || pending.sequence > requestedSequence) return pending.promise;
    await pending.promise.catch(() => undefined);
    if (inFlight.get(scopeKey) === pending) inFlight.delete(scopeKey);
  }
  const promise = buildWithSharedLock(scope, scopeKey, refresh ? requestedAt : undefined);
  const pending = { sequence: ++sequence, promise };
  inFlight.set(scopeKey, pending);
  try {
    return await promise;
  } finally {
    if (inFlight.get(scopeKey) === pending) inFlight.delete(scopeKey);
  }
}

export async function readCatalogSnapshot(scope: Scope, snapshotId?: string, refresh = false) {
  if (!snapshotId || refresh) return getCurrentCatalogSnapshot(scope, refresh);
  const snapshot = await findPinnedCatalogSnapshot(scope, snapshotId);
  if (!snapshot) throw conflict();
  return snapshot;
}

/** Resolve only a snapshot in the signed-in tenant and current store scope. */
export async function findPinnedCatalogSnapshot(scope: Scope, snapshotId: string) {
  await assertMarketplaceFeature(scope.organizationId);
  const scopeKey = scopeKeyOf(scope);
  const cached = localSnapshot(scopeKey, snapshotId);
  if (cached) return cached;
  try {
    const snapshot = await sharedSnapshot(scopeKey, snapshotId);
    if (snapshot) return snapshot;
  } catch {
    // An unavailable or different generation must never silently broaden an
    // already confirmed selection.
  }
  return null;
}

/** A draft write may precede the creation of a background generation. Reject
 * an outdated ready selection even during that short bootstrap interval. */
export async function assertPinnedDraftsCurrent(scope: Scope, snapshot: CatalogSnapshot) {
  const productIds = snapshot.report.rows.map(({ productId }) => productId);
  if (!productIds.length) return;
  const changed = await prisma.mMarketDraft.findFirst({
    where: {
      organizationId: scope.organizationId,
      productId: { in: productIds },
      updatedAt: { gt: new Date(snapshot.capturedAt) },
    },
    select: { productId: true },
  });
  if (changed) throw conflict();
}

const collator = new Intl.Collator("ru", { numeric: true });

// Reproduce the established filter cascade once on the server. Stock/price
// reasons remain global to the listing, with the existing unavailable reason
// added when the chosen branch has no available stock.
export function filterCatalogRows(snapshot: CatalogSnapshot, filter: CatalogFilter) {
  const { report } = snapshot;
  const activeStore = report.stores.some(({ id }) => id === filter.storeId)
    ? filter.storeId
    : undefined;
  const storeRows = activeStore
    ? report.rows.flatMap((row): MarketRow[] => {
        if (row.storeIds.includes(activeStore)) return [row];
        if (filter.availableOnly || !row.unavailable.some((entry) => entry.storeId === activeStore))
          return [];
        return [
          {
            ...row,
            price: null,
            reasons: ["unavailable", ...row.reasons.filter((reason) => reason !== "unavailable")],
          },
        ];
      })
    : filter.availableOnly
      ? report.rows.filter((row) => row.storeIds.length > 0)
      : report.rows;
  const categories = [...new Set(storeRows.map((row) => row.category))].sort();
  const activeCategory =
    filter.category !== undefined && categories.includes(filter.category)
      ? filter.category
      : undefined;
  const searchedTerm = (filter.search ?? "").trim().toLocaleLowerCase();
  const searched = storeRows.filter(
    (row) =>
      (activeCategory === undefined || row.category === activeCategory) &&
      (!searchedTerm ||
        [row.name, row.sku, ...row.barcodes].some((value) =>
          value.toLocaleLowerCase().includes(searchedTerm),
        )),
  );
  const reasons = new Map<MarketRow["reasons"][number], number>();
  for (const row of searched)
    for (const reason of row.reasons) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const issues = [...reasons.keys()];
  const activeReason = issues.find((reason) => reason === filter.reason);
  const included = (row: MarketRow) =>
    activeStore ? row.selectedStores.includes(activeStore) : row.selectedStores.length > 0;
  const readyCount = searched.filter((row) => !row.reasons.length).length;
  const includedCount = searched.filter(included).length;
  const filtered = searched.filter((row) => {
    if (activeReason && !row.reasons.includes(activeReason)) return false;
    if (filter.status === "selected" && !included(row)) return false;
    if (filter.status === "ready" && row.reasons.length) return false;
    if (filter.status === "needsData" && !row.reasons.length) return false;
    return true;
  });
  if (filter.sort === "sku") {
    filtered.sort(
      (a, b) =>
        collator.compare(a.sku, b.sku) ||
        collator.compare(a.name, b.name) ||
        a.productId.localeCompare(b.productId),
    );
  }
  return {
    rows: filtered,
    searchedCount: searched.length,
    readyCount,
    includedCount,
    categories,
    issues,
    reasonCounts: Object.fromEntries(reasons),
    activeStore,
    activeCategory,
    activeReason,
  };
}

function scopeCounts(rows: MarketRow[], activeStore?: string) {
  let products = 0;
  let pairs = 0;
  let available = 0;
  let toAdd = 0;
  const stores = new Set<string>();
  for (const row of rows) {
    const eligible = activeStore ? row.storeIds.filter((id) => id === activeStore) : row.storeIds;
    const unavailable = activeStore
      ? Number(row.unavailable.some((item) => item.storeId === activeStore))
      : row.unavailable.length;
    if (!eligible.length && !unavailable) continue;
    products++;
    available += eligible.length;
    pairs += eligible.length + unavailable;
    if (row.reasons.length) continue;
    for (const storeId of eligible) {
      if (row.selectedStores.includes(storeId)) continue;
      stores.add(storeId);
      toAdd++;
    }
  }
  return { products, pairs, available, toAdd, storeCount: stores.size };
}

export async function readCatalogPage(scope: Scope, input: CatalogPageInput) {
  const snapshot = await readCatalogSnapshot(scope, input.snapshotId, input.refresh);
  const { report } = snapshot;
  const filtered = filterCatalogRows(snapshot, input);
  const { rows, ...facets } = filtered;
  const counts = scopeCounts(rows, facets.activeStore);
  const total = rows.length;
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / input.pageSize)));
  return {
    ...facets,
    rows: rows
      .slice((page - 1) * input.pageSize, page * input.pageSize)
      .map((row) => ({ ...row, draftSummary: undefined })),
    stores: report.stores,
    limited: report.limited,
    duplicate: report.duplicate,
    omitted: report.omitted,
    passed: report.passed,
    total,
    page,
    pageSize: input.pageSize,
    selectedTotal: report.rows.reduce((total, row) => total + row.selectedStores.length, 0),
    unavailableSelections: report.unavailableSelections.slice(0, 50),
    unavailableCount: report.unavailableSelections.length,
    scope: counts,
    supplierCount: rows.filter((row) => row.missingPhotos > 0).length,
    snapshotId: snapshot.id,
    snapshotAt: snapshot.capturedAt,
  };
}

export async function readCatalogSelection(scope: Scope, input: CatalogSelectionInput) {
  const snapshot = await readCatalogSnapshot(scope, input.snapshotId);
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 5_000;
  const result = {
    count: 0,
    nextOffset: null as number | null,
    scope: undefined as CatalogScope | undefined,
    additions: [] as Array<{ storeId: string; productIds: string[] }>,
    photos: [] as Array<Pick<MarketRow, "sku" | "name" | "barcodes" | "missingPhotos">>,
    unavailableSelections: [] as CatalogReport["unavailableSelections"],
  };
  if (input.action === "unavailable") {
    result.count = snapshot.report.unavailableSelections.length;
    result.unavailableSelections = snapshot.report.unavailableSelections.slice(
      offset,
      offset + limit,
    );
  } else {
    const filtered = filterCatalogRows(snapshot, input.filters);
    if (
      input.filters.storeId !== filtered.activeStore ||
      input.filters.category !== filtered.activeCategory ||
      input.filters.reason !== filtered.activeReason
    )
      throw conflict();
    if (input.action === "prepare") {
      result.count = filtered.rows.length;
      const selectionId = await createCatalogSelectionIds(
        scope,
        filtered.rows.map((row) => row.productId),
      );
      result.scope = {
        snapshotId: snapshot.id,
        selectionId,
        filters: input.filters,
        count: result.count,
      };
      return result;
    }
    if (input.action === "photos") {
      const products = filtered.rows.filter((row) => row.missingPhotos > 0);
      result.count = products.length;
      result.photos = products
        .slice(offset, offset + limit)
        .map(({ sku, name, barcodes, missingPhotos }) => ({ sku, name, barcodes, missingPhotos }));
    }
    if (input.action === "selectReady") {
      if (snapshot.report.duplicate) throw conflict();
      const additions = new Map<string, string[]>();
      for (const row of filtered.rows) {
        if (row.reasons.length) continue;
        for (const storeId of row.storeIds) {
          if (
            (filtered.activeStore && filtered.activeStore !== storeId) ||
            row.selectedStores.includes(storeId)
          )
            continue;
          const position = result.count++;
          if (position < offset || position >= offset + limit) continue;
          const ids = additions.get(storeId) ?? [];
          ids.push(row.productId);
          additions.set(storeId, ids);
        }
      }
      result.additions = [...additions].map(([storeId, productIds]) => ({ storeId, productIds }));
    }
  }
  result.nextOffset = offset + limit < result.count ? offset + limit : null;
  return result;
}
