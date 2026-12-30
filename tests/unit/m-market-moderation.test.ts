import { describe, expect, it } from "vitest";
import {
  compareMMarketModerationCsv as compare,
  MMARKET_MODERATION_MAX_BYTES,
} from "@/lib/mMarketModeration";

describe("local MMarket moderation CSV", () => {
  it("reconciles against exact receipt SKUs, preserving leading zeroes, case and unknown rows", () => {
    const report = compare(
      [
        "\uFEFFstatus;reason;SKU",
        "Одобрен;;001",
        "approved;;001",
        'rejected;"Фото; бликует";002',
        "на модерации;;A",
        "approved;;a",
        "updated;;003",
        "approved;;004",
        "rejected;;004",
      ].join("\r\n"),
      ["001", "002", "A", "003", "004", "1"],
    );
    expect(report.counts).toEqual({
      inactive: 0,
      accepted: 1,
      rejected: 1,
      pending: 1,
      unknown: 1,
      missing: 1,
      conflict: 1,
      extra: 1,
    });
    expect(report.rows).toMatchObject([
      { sku: "001", status: "accepted" },
      { sku: "002", status: "rejected", reason: "Фото; бликует" },
      { sku: "A", status: "pending" },
      { sku: "003", status: "unknown" },
      { sku: "004", status: "conflict" },
      { sku: "1", status: "missing" },
      { sku: "a", status: "extra" },
    ]);
  });

  it("accepts bilingual status labels and fails closed on unrecognized status or reason conflict", () => {
    const report = compare(
      "sku,status\nA,Жактырылды\nB,четке кагылды\nC,кароодо\nD,Не одобрен пока\nE,exported\nF,",
      ["A", "B", "C", "D", "E", "F"],
    );
    expect(report.counts).toMatchObject({ accepted: 1, rejected: 1, pending: 1, unknown: 3 });
    expect(
      compare("sku,status,reason\nA,rejected,Фото\nA,rejected,Категория", ["A"]).counts.conflict,
    ).toBe(1);
  });

  it.each(["accepted", "принят", "принято", "кабыл алынды"])(
    "does not mistake receipt %s for moderation",
    (status) => {
      expect(compare("sku,status\nA," + status, ["A"]).counts.unknown).toBe(1);
    },
  );

  it.each([
    "",
    "sku,status",
    "sku,branch_id,quantity,price\nA,1,2,3",
    '"sku,status"\nA',
    "sku,status,status\nA,accepted,rejected",
    "sku,status\n,approved",
    "sku,status\nA,accepted,1",
    'sku,status\nA,"accepted',
    "sku,status\nA,\uFFFD",
  ])("rejects malformed input", (csv) => {
    expect(() => compare(csv, ["A"])).toThrow("invalid_moderation");
  });
  it("rejects oversized input and ambiguous receipts", () => {
    const csv = "sku,status\nA,accepted";
    expect(() => compare(csv + "a".repeat(MMARKET_MODERATION_MAX_BYTES), ["A"])).toThrow();
    expect(() => compare(csv, ["A", "A"])).toThrow();
    expect(() => compare(csv, [])).toThrow();
  });
});
