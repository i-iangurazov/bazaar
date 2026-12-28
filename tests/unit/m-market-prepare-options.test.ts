import { describe, expect, it } from "vitest";
import { explicitTitleOption } from "@/server/services/mMarketLocalFacts";
import { markedOption, corroboratedColor } from "@/server/services/mMarketDraftEvidence";
import { observedSupplyCategory } from "@/server/services/mMarketDraftCatalog";
import { corroboratesPhotoAlias } from "@/server/services/mMarketPhotoIdentity";

const photo = {
  type: "ручная пила",
  category: "ручной инструмент",
  label: "",
  model: "",
  manufacturer: "",
  brand: "",
  color: "чёрный",
  rating: "",
  makerSource: "",
  description: "",
  overlay: "none" as const,
};
describe("unpaid marketplace preparation", () => {
  it.each([
    ["Фланец стальной PN16 DN50", "Вариант PN16 DN50"],
    ["Кран Маевского 25 желтый", "Вариант 25 желтый"],
    ["Коронка алмазная для керамики Ф50 ACME", "Размер Ф50"],
    ["Пила 450мм или 550мм", ""],
    ["Фланец стальной PN16 DN50 DN80", ""],
    ["Кабельный наконечник 10-16 ACME", "Размер 10-16"],
    ["Шланг для душа 0м", ""],
    ["Пила 300мм для модели 50", ""],
    ["Смеситель", ""],
  ])("keeps only unambiguous literal options %s", (name, value) =>
    expect(explicitTitleOption(name)).toBe(value),
  );
  it("requires independent support for a supply leaf", () => {
    expect(observedSupplyCategory("Пила 400мм ACME", photo)?.id).toBe(3922);
    expect(observedSupplyCategory("Пила 400мм ACME", { ...photo, type: "электропила" })).toBeNull();
    expect(observedSupplyCategory("Запчасти для пилы", photo)).toBeNull();
  });
  it("uses an exact label and refuses a second rating or a conflicting model", () => {
    const p = { ...photo, type: "газовая горелка", label: "ACME\nNO.:925" };
    expect(markedOption("Горелка газовая ACME", p, "ACME")).toBe("925");
    for (const patch of [
      { label: p.label + "\nNO.:992" },
      { model: "992" },
      { overlay: "watermark" as const },
    ])
      expect(markedOption("Горелка газовая ACME", { ...p, ...patch }, "ACME")).toBe("");
    expect(markedOption("Горелка газовая ACME", p, "OTHER")).toBe("");
  });
  it("does not guess the color", () => {
    expect(corroboratedColor("Патрон черный", photo)).toBe("чёрный");
    expect(corroboratedColor("Патрон черный белый", photo)).toBe("");
    expect(corroboratedColor("Патрон синий", photo)).toBe("");
  });
  it("requires type, family and specific geometry rather than a shared pipe noun", () => {
    const args = [
      "Канал. Переходник 110х50 (сер)",
      "патрубок",
      "переходник",
      "переходник для труб",
    ] as const;
    expect(corroboratesPhotoAlias(...args)).toBe(false);
    expect(corroboratesPhotoAlias(...args, "Для соединения труб разного диаметра")).toBe(true);
    expect(
      corroboratesPhotoAlias(
        args[0],
        "патрубок",
        "воздуховод",
        args[3],
        "Для соединения труб разного диаметра",
      ),
    ).toBe(false);
  });
});
