import { describe, expect, it } from "vitest";
import { compareMMarketModerationCsv } from "@/lib/mMarketModeration";
import { parseMMarketSellerCsv } from "@/lib/mMarketSeller";
import { compareSellerCoverage } from "@/server/services/mMarketSellerCoverage";

const combined = [
  "\uFEFFsep=;",
  'Артикул;SKU;ID филиала;Филиал;Остаток;Цена, сом;Статус модерации;Причина отклонения;"Серия; цвет"',
  "101;001;03;Юг;2;1 000,50;Опубликована;;белый",
  "101;001;04;Север;0;1\u00a0000,50;Опубликована;;белый",
  '102;002-COPY-4;03;Юг;9;19,99;Отклонён;"Фото; водяной знак";красный',
].join("\r\n");

describe("self-service MMarket seller reports", () => {
  it("independently compares branch offers and SKU-level decisions from one combined sheet", () => {
    const rows = parseMMarketSellerCsv(combined);
    expect(rows).toEqual([
      { sku: "001", branch_id: "03", quantity: 2, price: 1000.5 },
      { sku: "001", branch_id: "04", quantity: 0, price: 1000.5 },
      { sku: "002-COPY-4", branch_id: "03", quantity: 9, price: 19.99 },
    ]);
    const report = compareMMarketModerationCsv(combined, ["001", "002-COPY-4"]);
    expect(report.rows).toEqual([
      { sku: "001", status: "accepted", reason: null },
      { sku: "002-COPY-4", status: "rejected", reason: "Фото; водяной знак" },
    ]);
    // Publication of a listing is never proof that a full update is safe.
    const now = Date.now();
    const coverage = compareSellerCoverage({
      snapshot: { rows, capturedAt: new Date(now).toISOString(), complete: true },
      now,
      latest: null,
      history: [],
      identities: [],
      listings: [
        { sku: "001", price: 1000.5, stock: [{ branch_id: "03", quantity: 2 }] },
        { sku: "002-COPY-4", price: 19.99, stock: [{ branch_id: "03", quantity: 9 }] },
      ],
    });
    expect(coverage).toMatchObject({
      proof: null,
      coverage: { status: "omitted", omitted: [{ sku: "001", branch_id: "04" }] },
    });
  });
  it("keeps contradictory moderation decisions for the same SKU open", () => {
    const report = combined.replace(
      "Север;0;1\u00a0000,50;Опубликована",
      "Север;0;1\u00a0000,50;На проверке",
    );
    expect(compareMMarketModerationCsv(report, ["001"]).counts).toMatchObject({
      accepted: 0,
      conflict: 1,
      extra: 1,
    });
  });
  it.each([
    ["Артикул продавца", "ID   филиала", "Количество", "Цена", "Статус", "На проверке"],
    ["Сатуучунун артикулу", "Филиалдын ID", "Калдык", "Баасы", "Статусу", "Кароодо"],
    ["seller_sku", "Branch ID", "Qty", "Price (KGS)", "Moderation status", "pending"],
  ])(
    "supports tab-separated %s with explicit seller identity",
    (sku, branch, qty, price, status, label) => {
      const csv = [sku, branch, qty, price, status].join("\t") + "\n000a\t09\t0\t0,50\t" + label;
      expect(parseMMarketSellerCsv(csv)).toEqual([
        { sku: "000a", branch_id: "09", quantity: 0, price: 0.5 },
      ]);
      expect(compareMMarketModerationCsv(csv, ["000a"]).counts.pending).toBe(1);
    },
  );
  it("distinguishes a comma inside a quoted title from a column delimiter", () => {
    expect(
      parseMMarketSellerCsv('"Цена, сом",sku,branch_id,quantity\n"55,9",001,3,2')[0].price,
    ).toBe(55.9);
  });
  it.each([
    "Артикул,branch_id,quantity,price\n001,3,2,99",
    "sku,Филиал,quantity,price\n001,3,2,99",
    "sku,branch_id,quantity,price,Цена\n001,3,2,99,88",
    "sku,branch_id,quantity,price,Артикул продавца\n001,3,2,99,002",
    "sku,branch_id,quantity,price,Остаток\n001,3,2,99,5",
    "sep=;\nsku,branch_id,quantity,price\n001,3,2,99",
    "sku,branch_id,quantity,price\n001,3,2,1 00",
    "sku,branch_id,quantity,price\n001,3,2,10 0000",
    "sku,branch_id,quantity,price\n001,3,2,100 som",
    "sku,branch_id,quantity,price\n001,3,2,1.999",
    "sku,branch_id,quantity,price\n00\u200b1,3,2,99",
    'sku,branch_id,quantity,price,note\n001,3,2,99,"first\n002,3,2,99,last"',
    "sku,branch_id,quantity,price,note\n001,3,2,99,\uFFFD",
  ])("refuses ambiguous or malformed statements (%#)", (csv) => {
    expect(() => parseMMarketSellerCsv(csv)).toThrow("invalid_snapshot");
  });
  it.each([
    "Артикул,статус\n001,опубликован",
    "sku,Статус,moderation_status\n001,Одобрен,Отклонён",
    "sku,Статус,причина,reason\n001,Отклонён,Фото,Цвет",
    "sku,Статус,Артикул продавца\n001,Одобрен,002",
  ])("refuses ambiguous moderation columns (%#)", (csv) => {
    expect(() => compareMMarketModerationCsv(csv, ["001"])).toThrow("invalid_moderation");
  });
  it("reports a non-sensitive duplicate record number", () => {
    expect(() => parseMMarketSellerCsv(combined + "\r\n" + combined.split("\r\n")[2])).toThrow(
      expect.objectContaining({ code: "duplicate", dataRow: 4 }),
    );
    expect(() => parseMMarketSellerCsv(combined.replace("19,99", "-3"))).toThrow(
      expect.objectContaining({ code: "row", dataRow: 3 }),
    );
  });
  it("does not silently truncate an oversized report", () => {
    const csv =
      "sku,status,branch_id,quantity,price\n" +
      Array.from({ length: 10001 }, (_, i) => i + ",published,03,2,50").join("\n");
    expect(() => parseMMarketSellerCsv(csv)).toThrow("invalid_snapshot");
    expect(() => compareMMarketModerationCsv(csv, ["001"])).toThrow("invalid_moderation");
  });
});
