import { describe, expect, it } from "vitest";
import { MMARKET_MIN_DESCRIPTION_LEN, type DraftContent } from "@/lib/mMarketDraft";
import { publicDraftReference } from "@/server/services/mMarketPublicReferences";

const blank: DraftContent = {
  category: "",
  description: "",
  model: "",
  color: "",
  type: "",
  manufacturer: "",
};
const match = (title: string, fields: Partial<DraftContent> = {}, codes: string[] = []) =>
  publicDraftReference(title, { ...blank, ...fields }, codes);

describe("offline public MMarket facts", () => {
  it.each([
    ["Сифоны для раковины А3013 OРИО Россия", "А-3013"],
    ["ORIO A-3013", "А-3013"],
    ["Сифон бутылочный с круглым переливом А-5007 ОРИО", "А-5007"],
    ["Сифон кухонной мойки A40079 ORIO", "А-40079"],
    ["Сифон для писсуара Р31009 ОРИО", "P-31009"],
    ["Сифон ванны А70089 ОРИО", "А-70089"],
  ])("keeps maker and independent color evidence separate for %s", (title, model) => {
    const ref = match(title, { type: "Сифон" });
    expect(ref).toMatchObject({ manufacturer: "ОРИО", model, color: "Белый" });
    expect(ref?.description.length).toBeGreaterThanOrEqual(MMARKET_MIN_DESCRIPTION_LEN);
    expect(new URL(ref!.sourceUrl).hostname).toBe("orio.ru");
    expect(new Set(ref?.colorSources?.map((url) => new URL(url).hostname)).size).toBe(2);
  });
  it("keeps the exact hose length without assuming color", () => {
    expect(match("Сливной шланг ШСМП-150см ОРИО", { model: "ШСМП-150 см" })).toMatchObject({
      model: "ШСМП-150",
      color: "",
      description: expect.stringContaining("150 см"),
    });
    expect(match("ОРИО Заливной шланг ШЗ-500")).toMatchObject({
      model: "ШЗ-500",
      sourceUrl: "https://orio.ru/hose_inlet_shz",
    });
  });
  it.each([
    "Сифон ОРИО",
    "Сифон для раковины А-3013",
    "Сифон для ванны ORIO A3013",
    "Аналог ОРИО А-3013",
    "Сифон для раковины А3013-В ОРИО",
    "Крепление для ОРИО А3013",
    "Сифон для раковины А3013 А3014 ОРИО",
    "Сифон для раковины А3013 ОРИО 2 бар",
    "Сифон для раковины со стаканчиком А32019 ОРИО",
    "Гофра унитаза С998 (С198) ОРИО",
    "Заливной шланг ШСМП-100см ОРИО",
    "Сливной шланг ШСМП-120см ОРИО",
    "Сливной шланг ШСМП-100мм ОРИО",
    "Сливной шланг ШСМП-100см ОРИО 3/4",
    "Пена монтажная 805PX AKFIX",
    "Пена монтажная 805 AKFIX 500 мл",
  ])("leaves unverified title unresolved: %s", (title) => expect(match(title)).toBeNull());
  it.each([{ type: "Кран" }, { manufacturer: "Другой" }, { model: "A3013P" }, { color: "Серый" }])(
    "rejects evidence in conflict with existing fields %o",
    (fields) => {
      expect(match("Сифон для раковины А3013 ОРИО", fields)).toBeNull();
    },
  );
  it("does not identify the manufacturer from an adhesive line or truncate the suffix", () => {
    const ref = match("Пена монтажная 805Р AKFIX");
    expect(ref?.model).toBe("805P");
    expect(ref?.manufacturer).toBeUndefined();
    expect(match("Пена монтажная 805P AKFIX", { model: "805" })).toBeNull();
    expect(match("Силикон прозрачный 100Е Akfix")?.color).toBe("Прозрачный");
  });
  it("requires a single matching pack GTIN, exact weight and kit", () => {
    const kit = "Сантехпаста с льном 65 г СантехКреп";
    const barcode = "04649752681042";
    expect(match(kit, {}, [barcode])).toMatchObject({
      model: "2.2.5",
      manufacturer: "ООО «Катюша»",
    });
    expect(match(kit, {}, [barcode.slice(1)])?.model).toBe("2.2.5");
    expect(match(kit)).toBeNull();
    expect(match(kit, {}, [barcode, "04649752681059"])).toBeNull();
    expect(match(kit.replace("65", "20"), {}, [barcode])).toBeNull();
    expect(match("Сантехпаста 65г СантехКреп", {}, [barcode])).toBeNull();
    expect(match("Сифон для раковины А3013 ОРИО", {}, [barcode])).toBeNull();
  });
});
