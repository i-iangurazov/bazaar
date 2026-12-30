import { describe, it, expect } from "vitest";
import { compareModerationPaste, compareSellerSelection } from "@/lib/mMarketModeration";
import { moderationTopic, moderationRepair } from "@/lib/baamModeration";
import { matchBaamNavigationIntent } from "@/lib/baamNavigation";
describe("guided moderation", () => {
  it("only uses the exact SKU cell and an explicit decision", () => {
    const result = compareModerationPaste(
      "001\tОтклонён\tВодяной знак\nB\tДеактивирован модератором",
      ["001", "B", "1"],
    );
    expect(result.counts).toMatchObject({ rejected: 1, inactive: 1, missing: 1, accepted: 0 });
    expect(result.rows[1].reason).toBeNull();
    expect(() => compareModerationPaste("product 001\tОтклонён", ["001"])).toThrow();
    expect(() => compareModerationPaste("001\t1\tОтклонён", ["001", "1"])).toThrow();
    expect(() => compareModerationPaste("001\tОтклонён\tapproved", ["001"])).toThrow();
    expect(() => compareModerationPaste("001\tВодяной знак", ["001"])).toThrow();
  });
  it("accepts one shared decision without requiring a spreadsheet", () => {
    const rows = compareSellerSelection(
      "001\n002",
      ["001", "002", "B"],
      "rejected",
      "Водяной знак",
    );
    expect(rows.counts).toMatchObject({ rejected: 2, missing: 1 });
    expect(() => compareSellerSelection("foreign", ["001"], "rejected", "")).toThrow();
  });
  it("keeps remote categories separate and refuses conflicting decisions", () => {
    const r = compareModerationPaste(
      "Артикул продавца\tСтатус\tКатегория\tПричина\nA\trejected\tБиты\tВодяной знак\nB\tapproved\tOne\t\nB\tapproved\tTwo\t",
      ["A", "B"],
    );
    expect(r.rows[0].category).toBe("Биты");
    expect(r.counts.conflict).toBe(1);
  });
  it("keeps ambiguous notes manual and never includes commercial fields", () => {
    expect(moderationTopic("Текст карточки относится к другому товарному разделу")).toBe(
      "category",
    );
    expect(moderationTopic("Наложенный логотип")).toBe("photo");
    expect(moderationTopic("Фото и категория")).toBe("other");
    expect(moderationTopic(null)).toBe("other");
    const t = { sku: "A", revision: 2, fingerprint: "a".repeat(64) };
    const valid = {
      jobId: "j",
      targets: [t],
      change: { kind: "category", categoryId: 2 },
      confirmed: true,
    };
    expect(moderationRepair.safeParse(valid).success).toBe(true);
    for (const patch of [
      { confirmed: false },
      { price: 1 },
      { quantity: 0 },
      { targets: [t, t] },
      { change: { kind: "photo", url: "file:///tmp/a.jpg" } },
    ])
      expect(moderationRepair.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
  it("routes BAAM requests to the actual integration", () => {
    expect(
      matchBaamNavigationIntent({
        access: { role: "ADMIN", isOrgOwner: true },
        planFeatures: ["marketplaces"],
        locale: "ru",
        message: "Покажи отказы М-маркета",
      })[0]?.id,
    ).toBe("mmarket");
  });
});
