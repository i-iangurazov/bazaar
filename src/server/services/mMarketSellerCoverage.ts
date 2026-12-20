import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MMARKET_SELLER_MAX_AGE_MS,
  mMarketSellerSnapshot,
  type MMarketSellerSnapshot,
} from "@/lib/mMarketSeller";

type Pair = MMarketSellerSnapshot["rows"][number];
type Identity = { productId: string; storeId: string; sku: string; branchId: string };
type Sent = {
  productId: string;
  storeId: string | null;
  sentSku: string | null;
  sentBranchId: string | null;
  lastExportedAt: Date | null;
};
type Receipt = { id: string; finishedAt: Date; uncertain: boolean };
type Comparison = Pair & {
  previousPrice: number | null;
  previousQuantity: number | null;
  status: "added" | "changed" | "unchanged";
};
export type MMarketCoverage = {
  allowEmpty: boolean;
  status: "required" | "invalid" | "stale" | "omitted" | "uncertain" | "matched";
  added: number;
  changed: number;
  unchanged: number;
  omitted: Pick<Pair, "sku" | "branch_id">[];
  legacy: number;
  pairs: Comparison[];
};

// The queued job only needs the digest and freshness window. Never retain a copy of
// the merchant's CSV in job reports, logs, URLs or worker messages.
const receiptSchema = z
  .object({
    capturedAt: z.string().datetime({ offset: true }),
    digest: z.string().length(64),
    count: z.number().int().nonnegative(),
  })
  .strict();
export type SellerProof = z.infer<typeof receiptSchema>;
export function readSellerProof(value: unknown): SellerProof | undefined {
  const parsed = receiptSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const key = (sku: string, branch: string) => JSON.stringify([sku, branch]);
export function compareSellerCoverage(input: {
  snapshot?: MMarketSellerSnapshot;
  // Only read from an already authorized job. The worker must also compare the
  // original fingerprint, including exact history, scope, selection and payload.
  queuedProof?: SellerProof;
  latest: Receipt | null;
  history: Sent[];
  identities: Identity[];
  listings: { sku: string; price: number; stock: { branch_id: string; quantity: number }[] }[];
  now: number;
}) {
  const { snapshot, history, identities, latest, queuedProof, now } = input;
  const coverage: MMarketCoverage = {
    allowEmpty: history.length === 0 && !latest,
    status: latest?.uncertain ? "uncertain" : "required",
    added: 0,
    changed: 0,
    unchanged: 0,
    omitted: [],
    pairs: [],
    legacy: history.filter((h) => !h.sentBranchId || !h.sentSku).length,
  };
  const block = (status: MMarketCoverage["status"]) => ({
    coverage: { ...coverage, status },
    proof: null,
  });
  if (!snapshot && !queuedProof) return block(coverage.status);
  const parsed = snapshot && mMarketSellerSnapshot.safeParse(snapshot);
  if (parsed && !parsed.success) return block("invalid");
  const statement = parsed?.data;
  const proof =
    queuedProof ??
    (statement && {
      capturedAt: statement.capturedAt,
      digest: createHash("sha256").update(JSON.stringify(statement)).digest("hex"),
      count: statement.rows.length,
    });
  if (!proof) return block("invalid");
  const captured = Date.parse(proof.capturedAt);
  if (!Number.isFinite(captured) || captured > now || now - captured > MMARKET_SELLER_MAX_AGE_MS)
    return block("stale");
  if (latest && (captured <= latest.finishedAt.getTime() || !proof.count))
    return block(latest.uncertain ? "uncertain" : "stale");
  if (!coverage.allowEmpty && !proof.count) return block("invalid");
  if (history.some((h) => h.lastExportedAt && captured <= h.lastExportedAt.getTime()))
    return block("stale");

  if (statement) {
    const remote = new Map(statement.rows.map((r) => [key(r.sku, r.branch_id), r]));
    const pending = new Map(remote);
    const selected = new Map(identities.map((r) => [key(r.productId, r.storeId), r]));
    for (const { sku, price, stock } of input.listings) {
      for (const { branch_id, quantity } of stock) {
        const id = key(sku, branch_id);
        const prior = remote.get(id);
        pending.delete(id);
        const status = !prior
          ? "added"
          : quantity === prior.quantity && price === prior.price
            ? "unchanged"
            : "changed";
        coverage[status]++;
        coverage.pairs.push({
          sku,
          branch_id,
          quantity,
          price,
          status,
          previousQuantity: prior?.quantity ?? null,
          previousPrice: prior?.price ?? null,
        });
      }
    }
    for (const { sku, branch_id } of pending.values()) coverage.omitted.push({ sku, branch_id });
    // Full imports can zero a missing pair. Local history alone can't identify
    // legacy mappings. Require an exact seller match for every prior local pair.
    for (const sent of history) {
      const id = sent.storeId ? selected.get(key(sent.productId, sent.storeId)) : null;
      if (
        !id ||
        (sent.sentSku !== null && sent.sentSku !== id.sku) ||
        (sent.sentBranchId !== null && sent.sentBranchId !== id.branchId)
      )
        return block("omitted");
      if (!remote.has(key(id.sku, id.branchId))) return block("invalid");
    }
    if (coverage.omitted.length) return block("omitted");
  }
  coverage.status = "matched";
  return { coverage, proof };
}
