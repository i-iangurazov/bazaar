import { describe, it, expect } from "vitest";
import {
  mMarketSellerSnapshot,
  MMARKET_SELLER_MAX_AGE_MS,
  MMARKET_SELLER_MAX_BYTES,
  parseMMarketSellerCsv,
} from "@/lib/mMarketSeller";
import { compareSellerCoverage } from "@/server/services/mMarketSellerCoverage";
import { canReadMMarketReport, isMMarketAcceptance } from "@/server/services/mMarket";

const now = Date.UTC(2026, 11, 20, 12);
const pair = { sku: "0034", branch_id: "007", quantity: 2, price: 99.91 };
const snapshot = {
  capturedAt: new Date(now - 1000).toISOString(),
  complete: true as const,
  rows: [pair],
};
const identity = { productId: "p", storeId: "s", sku: pair.sku, branchId: pair.branch_id };
const sent = {
  ...identity,
  sentSku: pair.sku,
  sentBranchId: pair.branch_id,
  lastExportedAt: new Date(now - 2000),
};
const base = {
  now,
  latest: null,
  snapshot,
  history: [],
  identities: [identity],
  listings: [
    {
      sku: pair.sku,
      price: pair.price,
      stock: [{ branch_id: pair.branch_id, quantity: pair.quantity }],
    },
  ],
};

describe("seller statement", () => {
  it("retains exact identifiers and decimal prices, supports reordered semicolon exports", () => {
    expect(
      parseMMarketSellerCsv("\uFEFFprice;sku;branch_id;quantity\r\n99,91;0034;007;2\r\n"),
    ).toEqual([pair]);
    expect(parseMMarketSellerCsv('sku,branch_id,price,quantity\n"ABC,123",007,0,0')).toEqual([
      { sku: "ABC,123", branch_id: "007", price: 0, quantity: 0 },
    ]);
  });
  it.each([
    "",
    "123,a,1,100\n123,a,1,100",
    "123,a,2.5,100",
    "123,a,-1,100",
    "123,a,1,1e2",
    "123,a,1,0.001",
    "123,a,1,",
    "123,a,9007199254740992,100",
    '"123,a,1,2\n123,b,1,2',
  ])("rejects a malformed, duplicate or ambiguous row %s", (row) => {
    expect(() => parseMMarketSellerCsv("sku,branch_id,quantity,price\n" + row)).toThrow();
  });
  it("rejects oversized, partial and duplicate statements through the server schema", () => {
    expect(() => parseMMarketSellerCsv("я".repeat(MMARKET_SELLER_MAX_BYTES / 2 + 1))).toThrow();
    expect(mMarketSellerSnapshot.safeParse({ ...snapshot, complete: false }).success).toBe(false);
    expect(mMarketSellerSnapshot.safeParse({ ...snapshot, rows: [pair, pair] }).success).toBe(
      false,
    );
    expect(
      mMarketSellerSnapshot.safeParse({
        ...snapshot,
        rows: [{ ...pair, quantity: Number.MAX_SAFE_INTEGER + 1 }],
      }).success,
    ).toBe(false);
  });
  it("distinguishes the same SKU in several branches and reports outside offers even at zero", () => {
    const { coverage, proof } = compareSellerCoverage({
      ...base,
      snapshot: {
        ...snapshot,
        rows: [
          pair,
          { ...pair, branch_id: "008", price: 90 },
          { ...pair, branch_id: "009", quantity: 0 },
        ],
      },
      listings: [
        {
          sku: pair.sku,
          price: pair.price,
          stock: ["007", "008", "010"].map((branch_id) => ({ quantity: 2, branch_id })),
        },
      ],
    });
    expect(proof).toBeNull();
    expect(coverage).toMatchObject({
      status: "omitted",
      added: 1,
      changed: 1,
      unchanged: 1,
      omitted: [{ sku: pair.sku, branch_id: "009" }],
    });
    expect(coverage.pairs[1]).toMatchObject({ previousPrice: 90, price: 99.91, branch_id: "008" });
    expect(coverage.pairs[2]).toMatchObject({ previousPrice: null, previousQuantity: null });
  });
  it("requires explicit confirmation for a new seller and never resets a known sale with an empty statement", () => {
    expect(compareSellerCoverage({ ...base, snapshot: undefined }).coverage).toMatchObject({
      allowEmpty: true,
      status: "required",
    });
    const empty = { ...snapshot, rows: [] };
    expect(compareSellerCoverage({ ...base, snapshot: empty }).coverage).toMatchObject({
      status: "matched",
      added: 1,
    });
    expect(compareSellerCoverage({ ...base, history: [sent], snapshot: empty })).toMatchObject({
      proof: null,
      coverage: { allowEmpty: false },
    });
    expect(
      compareSellerCoverage({ ...base, history: [{ ...sent, sentSku: null, sentBranchId: null }] })
        .coverage,
    ).toMatchObject({ status: "matched", legacy: 1 });
    expect(
      compareSellerCoverage({ ...base, history: [{ ...sent, storeId: null }] }).proof,
    ).toBeNull();
    expect(
      compareSellerCoverage({ ...base, history: [{ ...sent, sentBranchId: "remapped" }] }).proof,
    ).toBeNull();
    expect(
      compareSellerCoverage({ ...base, history: [{ ...sent, sentSku: "old" }] }).proof,
    ).toBeNull();
    expect(compareSellerCoverage({ ...base, history: [sent], identities: [] }).proof).toBeNull();
  });
  it("requires fresh seller data after an ambiguous response and expires queued proof", () => {
    const latest = { id: "attempt", finishedAt: new Date(now - 500), uncertain: true };
    expect(compareSellerCoverage({ ...base, latest }).coverage.status).toBe("uncertain");
    expect(
      compareSellerCoverage({
        ...base,
        latest,
        snapshot: { ...snapshot, capturedAt: new Date(now).toISOString(), rows: [] },
      }).proof,
    ).toBeNull();
    const accepted = compareSellerCoverage({
      ...base,
      latest,
      snapshot: { ...snapshot, capturedAt: new Date(now).toISOString() },
    });
    expect(accepted.coverage).toMatchObject({ status: "matched", allowEmpty: false });
    expect(Object.keys(accepted.proof!).sort()).toEqual(["capturedAt", "count", "digest"]);
    expect(
      compareSellerCoverage({
        ...base,
        latest,
        snapshot: undefined,
        queuedProof: accepted.proof!,
        now: now + MMARKET_SELLER_MAX_AGE_MS + 1,
      }).coverage.status,
    ).toBe("stale");
    expect(compareSellerCoverage({ ...base, now: now - 1001 }).coverage.status).toBe("stale");
  });
  it("denies partial access to multi-store reports and reports without provable scope", () => {
    expect(canReadMMarketReport({}, ["A"])).toBe(false);
    expect(canReadMMarketReport({ catalogStoreIds: ["A", "B"] }, ["A"])).toBe(false);
    expect(canReadMMarketReport({ catalogStoreIds: ["A", "B"] }, ["A", "B"])).toBe(true);
    expect(canReadMMarketReport({}, null)).toBe(true);
  });
  it("does not equate a transport response or mixed acknowledgement with success", () => {
    for (const value of [
      null,
      "ok",
      {},
      { ok: false },
      { ok: true, errors: ["rejected"] },
      { ok: true, failed: 1 },
      { success: true, status: "partial" },
      { ok: true, results: [{ accepted: false }] },
    ])
      expect(isMMarketAcceptance(value)).toBe(false);
    for (const value of [{ ok: true }, { status: "accepted" }, { success: true, errors: [] }])
      expect(isMMarketAcceptance(value)).toBe(true);
  });
});
