import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { z } from "zod";

import { getRedisPublisher } from "@/server/redis";
import type { MMarketPreflightResult } from "./mMarket";
import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";

export const reviewPageSchema = z
  .object({
    storeId: z.string().min(1),
    reviewId: z.string().uuid(),
    fingerprint: z.string().length(64),
    search: z.string().max(200),
    page: z.number().int().positive(),
    pageSize: z.number().int().min(1).max(100),
    failedPage: z.number().int().positive(),
    omittedPage: z.number().int().positive(),
  })
  .strict();

type Scope = { organizationId: string; actorId: string; storeId: string };
type Page = Pick<
  z.infer<typeof reviewPageSchema>,
  "search" | "page" | "pageSize" | "failedPage" | "omittedPage"
>;
type ReviewPlan = Pick<
  MMarketPreflightResult,
  | "fingerprint"
  | "canExport"
  | "canExportReady"
  | "branches"
  | "cooldown"
  | "omitted"
  | "coverage"
  | "listings"
  | "failedProducts"
>;
type Rows = ReturnType<typeof projectRows>;
type Review = { reviewId: string; fingerprint: string; expiresAt: number; rows: Rows };

// Only the immutable projection used for display is cached. The operator's
// statement, previous commercial values, credentials and export payload stay out.
// Queueing and worker checks always use the original full preflight fingerprint.
const TTL_MS = 10 * 60_000;
const MAX_LOCAL_BYTES = 32 * 1024 * 1024;
const MAX_RAW_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 32;
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const local = new Map<string, { value: Review; bytes: number }>();
const conflict = () => new AppError("conflict", "CONFLICT", 409);
function keyFor(scope: Scope, id: string, fingerprint: string) {
  return (
    "mmarket:review:v1:" +
    createHash("sha256")
      .update(JSON.stringify([scope.organizationId, scope.actorId, scope.storeId, id, fingerprint]))
      .digest("hex")
  );
}
function remember(key: string, value: Review, bytes: number) {
  if (bytes > MAX_LOCAL_BYTES) return false;
  let size = bytes;
  for (const [id, record] of local) {
    if (record.value.expiresAt <= Date.now() || id === key) local.delete(id);
    else size += record.bytes;
  }
  for (const [id, record] of local) {
    if (size <= MAX_LOCAL_BYTES && local.size < MAX_ENTRIES) break;
    size -= record.bytes;
    local.delete(id);
  }
  local.set(key, { value, bytes });
  return true;
}
function projectRows(plan: ReviewPlan) {
  const status = new Map(
    plan.coverage.pairs.map((row) => [JSON.stringify([row.sku, row.branch_id]), row.status]),
  );
  return {
    listings: plan.listings.map(({ name, sku, price, stock, retainedCategory }) => ({
      ...(retainedCategory ? { retainedCategory } : {}),
      name,
      sku,
      price,
      stock: stock.map(({ branch_id, quantity }) => ({
        branch_id,
        quantity,
        status: status.get(JSON.stringify([sku, branch_id])),
      })),
    })),
    failedProducts: plan.failedProducts.map(({ productId, name, sku, issues }) => ({
      productId,
      name,
      sku,
      issues: [...issues],
    })),
    missing: plan.coverage.omitted.map(({ sku, branch_id }) => ({ sku, branch_id })),
  };
}
function slice<T>(rows: T[], page: number, pageSize = 10) {
  const start = (page - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}
function pageOf(rows: Rows, input: Page) {
  const term = input.search.trim().toLowerCase();
  const found = term
    ? rows.listings.filter((item) => (item.name + " " + item.sku).toLowerCase().includes(term))
    : rows.listings;
  return {
    filteredCount: found.length,
    listings: slice(found, input.page, input.pageSize),
    failedProducts: slice(rows.failedProducts, input.failedPage),
    missing: slice(rows.missing, input.omittedPage),
  };
}
export async function createCatalogReview(scope: Scope, plan: ReviewPlan) {
  const { fingerprint, canExport, canExportReady, branches, cooldown, omitted } = plan;
  const { status, allowEmpty, added, changed, unchanged } = plan.coverage;
  const reviewId = randomUUID();
  const key = keyFor(scope, reviewId, fingerprint);
  const expiresAt = Date.now() + TTL_MS;
  const rows = projectRows(plan);
  // Keep flagged SKUs on the first review pages even in a long list of content errors.
  const flagged = rows.failedProducts.filter((row) => row.issues.includes("SUSPICIOUS_PRICE"));
  if (flagged.length) {
    rows.failedProducts = flagged.concat(
      rows.failedProducts.filter((row) => !row.issues.includes("SUSPICIOUS_PRICE")),
    );
  }
  const review = { reviewId, fingerprint, expiresAt, rows };
  const serialized = Buffer.from(JSON.stringify(review));
  if (serialized.length > MAX_RAW_BYTES) throw conflict();
  const retained = remember(key, review, serialized.length);
  let shared = false;
  try {
    const redis = getRedisPublisher();
    if (redis) {
      const body = await compress(serialized, { level: 1 });
      shared = (await redis.set(key, body, "PX", TTL_MS)) === "OK";
    }
  } catch {
    // A process-local entry is still safe. A different worker must fail closed.
  }
  if (!shared && !retained) throw conflict();
  return {
    reviewId,
    fingerprint,
    expiresAt,
    canExport,
    canExportReady,
    branches,
    cooldown,
    omitted,
    retainedCount: rows.listings.filter((l) => l.retainedCategory).length,
    retainedExample: rows.listings.find((l) => l.retainedCategory)?.sku,
    zeroCount: rows.listings.reduce(
      (n, l) => n + l.stock.filter((o) => o.quantity === 0).length,
      0,
    ),
    listingCount: rows.listings.length,
    pairCount: rows.listings.reduce((n, item) => n + item.stock.length, 0),
    failedCount: rows.failedProducts.length,
    suspiciousPriceCount: flagged.length,
    coverage: { status, allowEmpty, added, changed, unchanged, missingCount: rows.missing.length },
    firstPage: pageOf(rows, { search: "", page: 1, pageSize: 10, failedPage: 1, omittedPage: 1 }),
  };
}
export async function readCatalogReviewPage(scope: Scope, input: z.infer<typeof reviewPageSchema>) {
  await assertMarketplaceFeature(scope.organizationId);
  if (scope.storeId !== input.storeId) throw conflict();
  const key = keyFor(scope, input.reviewId, input.fingerprint);
  let review = local.get(key)?.value;
  if (!review) {
    try {
      const bytes = await getRedisPublisher()?.getBuffer(key);
      if (bytes) {
        const body = await decompress(bytes, { maxOutputLength: MAX_RAW_BYTES });
        review = JSON.parse(body.toString("utf8")) as Review;
        if (
          review.reviewId === input.reviewId &&
          review.fingerprint === input.fingerprint &&
          review.expiresAt > Date.now()
        )
          remember(key, review, body.length);
      }
    } catch {
      throw conflict();
    }
  }
  if (
    !review ||
    review.reviewId !== input.reviewId ||
    review.fingerprint !== input.fingerprint ||
    !(review.expiresAt > Date.now())
  ) {
    local.delete(key);
    throw conflict();
  }
  return pageOf(review.rows, input);
}
