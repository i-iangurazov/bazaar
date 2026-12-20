import { expect, it } from "vitest";
import {
  fromSupplier,
  referenceColumns,
  reviewKeys,
  localMatches,
  type MatchSource,
  type MatchRecord,
} from "@/lib/mMarketMatches";
const record: MatchRecord = {
  title: "Lamp 12 W",
  model: "L-01",
  brand: "ACME",
  barcodes: ["00123"],
  productId: "a",
  revision: 1,
  hash: "s",
  eligible: true,
};
const row = ["ACME", "L-01", "Lamp 12 W", "00123", "Acme Ltd", "https://example.invalid/12W"];
const read = (...rows: string[][]) =>
  fromSupplier([record], [referenceColumns, ...rows]).records[0];
it("checks exact model, variant, brand and barcode without modifying the input", () => {
  expect(read(row).maker?.manufacturer).toBe("Acme Ltd");
  for (const [index, value] of ["Acme2", "L-010", "Lamp 120 W", "123"].entries()) {
    const changed = [...row];
    changed[index] = value;
    expect(read(changed).maker).toBeUndefined();
  }
  expect(record.maker).toBeUndefined();
  expect(reviewKeys()).toEqual(["absent"]);
});
it("never resolves conflicting sources by file order, or accepts a URL with credentials", () => {
  const conflict = [...row];
  conflict[4] = "Other Ltd";
  expect(read(row, conflict, row).ambiguous).toBe(true);
  expect(read(conflict, row).maker).toBeUndefined();
  expect(() => read([...row.slice(0, 5), "https://example.invalid/a?key=abc"])).toThrow();
  expect(() => read([...row.slice(0, 5), "https://test:pw@example.invalid/b"])).toThrow();
  expect(read([...row.slice(0, 4), "", ""]).maker).toBeUndefined();
});

it("shows other sizes as information, never as replacement parts", () => {
  const a: MatchSource = {
    ...record,
    sku: "A",
    type: "lamp",
    color: "black",
    categoryId: 1,
    photos: [],
  };
  const b: MatchSource = {
    ...a,
    productId: "b",
    sku: "B",
    photos: ["https://example.invalid/b.jpg"],
    proof: {
      manufacturer: "Example Ltd",
      sourceUrl: "https://example.invalid/model",
      variant: a.title,
    },
  };
  const test = (item: MatchSource) =>
    localMatches([a, item], new Map([["a", { ...record, needsPhoto: true }]]))[0];
  expect(test(b).maker).toEqual(b.proof);
  expect(test(b).photo?.sku).toBe("B");
  const longer = test({ ...b, title: "Lamp 120 W" });
  expect(longer.related).toEqual([{ sku: "B", title: "Lamp 120 W" }]);
  for (const candidate of [
    longer,
    test({ ...b, color: "silver" }),
    test({ ...b, blocked: true }),
    test({ ...b, categoryId: 2 }),
    test({ ...b, barcodes: ["123"] }),
  ]) {
    expect(candidate.photo).toBeUndefined();
    expect(candidate.maker).toBeUndefined();
  }
  expect(test({ ...b, listingTitle: "different" }).maker).toBeUndefined();
  expect(test({ ...b, proof: undefined }).maker).toBeUndefined();
});
it("keeps counts distinct and rejects malformed files and duplicate headers", () => {
  expect(fromSupplier([record], [referenceColumns, row, row]).matched).toBe(1);
  expect(fromSupplier([{ ...record, eligible: false }], [referenceColumns, row]).matched).toBe(0);
  expect(() =>
    fromSupplier([record], [["brand", ...referenceColumns.slice(0, -1)], row]),
  ).toThrow();
  expect(() => fromSupplier([record], [])).toThrow();
});
it("does not report a draft with a missing photo or a conflict as manufacturer-only", () => {
  const draft = {
    productId: "a",
    revision: 1,
    missing: ["manufacturer" as const],
    photoCheck: false,
    categoryCheck: false,
    templateCheck: false,
    stale: false,
    aiUsed: false,
    brand: "ACME",
    canConfirmMaker: true,
    canMatchCategory: false,
    difference: null,
  };
  expect(reviewKeys(draft)).toContain("makerOnly");
  expect(reviewKeys({ ...draft, photoMissing: true })).toContain("exceptions");
  expect(reviewKeys(draft, { ...record, ambiguous: true })).not.toContain("makerOnly");
  expect(reviewKeys({ ...draft, missing: [], photoMissing: true })).not.toContain("full");
});
