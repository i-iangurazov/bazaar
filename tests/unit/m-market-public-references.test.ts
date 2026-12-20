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
  it.each([
    ["Сифон для ванны A80089 ORIO", "a80089"],
    ["Сифон для ванны A-60089 ORIO", "a60089"],
    ["Двойной бутылочный сифон K-4059 ORIO", "k4059"],
    ["Бутылочный сифон А-5012 ОРИО", "a5012"],
    ["Двойной бутылочный сифон А-4009 ОРИО", "a4009"],
    ["Двойной бутылочный сифон K40093 ORIO", "k40093"],
    ["Сифон А-20589 ОРИО", "a20589"],
    ["Сифон для душевого поддона А-42589 ОРИО", "a42589"],
    ["Гибкая труба с выпуском А-30135 ОРИО", "a30135"],
    ["Гибкая труба AC-1012 ORIO", "ac1012"],
    ["Трап ТО 3210 ОРИО", "to3210"],
    ["Трап горизонтальный TO-3110 ORIO", "to3110"],
    ["Вертикальный трап ТО-2115 ОРИО", "to2115"],
  ])("requires the correct family for %s", (title, slug) => {
    const result = match(title);
    expect(result).toMatchObject({
      manufacturer: "ОРИО",
      sourceUrl: "https://orio.ru/" + slug,
      color: "",
    });
    expect(result?.description.length).toBeGreaterThanOrEqual(MMARKET_MIN_DESCRIPTION_LEN);
    expect(match(title + " 32 мм")).toBeNull();
  });
  it.each([
    ["Сифон AC-30125 ORIO", "ac30125"],
    ["Отражатель В4276 ОРИО", "b4276"],
    ["Минисифон AB-2231 ORIO", "ab2231"],
  ])("uses a color only when specified on the exact manufacturer's page: %s", (title, slug) => {
    const result = match(title);
    expect(result).toMatchObject({ color: "Белый", sourceUrl: "https://orio.ru/" + slug });
    expect(result?.colorSources).toBeUndefined();
    expect(match(title, { color: "Серый" })).toBeNull();
  });
  it("keeps dimensions, materials and product subtypes tied to their own article", () => {
    expect(match("Трап ТО-3210 ОРИО")?.description).toContain("нержавеющей стали");
    expect(match("Трап ТО-3110 ОРИО")?.description).toContain("Пластиковая");
    expect(match("Сливной шланг ШСМП-450 ОРИО")?.description).toContain("450 см");
    expect(match("Гибкая труба А-1012 ОРИО")).toBeNull();
    expect(match("Манжета С-197 прямая ОРИО")).toBeNull();
    expect(match("Трап горизонтальный ТО-2115 ОРИО")).toBeNull();
    expect(match("Сифон для ванны А42589 ОРИО")).toBeNull();
    expect(match("Сифон для раковины А10132 ОРИО")).toBeNull();
    expect(match("Сифон для раковины А10152 ОРИО")).toBeNull();
    expect(match("Сифон для мойки А50079 ОРИО")).toBeNull();
    expect(match("Минисифон АВ-2232 ОРИО")).toBeNull();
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
  it.each([16, 25, 32, 40, 63])("matches documented CHINT C%d variants", (amps) => {
    for (const [model, poles, poleLabel, type, document] of [
      ["NXB-63", "ТРОЙНОЙ", "3 полюса", "Автоматический выключатель", "CE"],
      ["NXBLE-63Y", "ДВОЙНОЙ", "1P+N", "Дифференциальный автомат", "Manual"],
    ]) {
      const title = "Автомат С" + amps + " " + poles + " " + model + " CHINT";
      const ref = match(title, { type: "автоматический выключатель", model });
      expect(ref).toMatchObject({
        brand: "CHINT",
        manufacturer: "Zhejiang Chint Electrics Co., Ltd.",
        model,
        type,
        color: "",
        variant: model + " C" + amps + " · " + poleLabel,
      });
      expect(new URL(ref!.sourceUrl).hostname).toBe("www.chintglobal.com");
      expect(ref?.sourceUrl).toContain(document);
      expect(ref?.description).toContain(amps + " А");
      expect(match(title + " 10кА")).toBeNull();
      expect(match(title, { model: model + "E" })).toBeNull();
      expect(match(title, { manufacturer: "Другой" })).toBeNull();
      expect(match(title, { type: "Реле" })).toBeNull();
    }
  });
  it.each([
    "Автомат С25 NXB-63 CHINT",
    "Автомат С25 ТРОЙНОЙ NXBLE-63Y CHINT",
    "Автомат С80 ТРОЙНОЙ NXB-63 CHINT",
    "Автомат С32 ТРОЙНОЙ NXB-63E CHINT",
    "Автомат УЗО двухполюсный NL1E-63 40A CHINT",
    "Автомат D32 ТРОЙНОЙ NXB-63 CHINT",
    "Автомат С32 ТРОЙНОЙ NXB-63 CHINT аналог",
  ])("keeps missing or unmatched breaker variant unresolved: %s", (title) => {
    expect(match(title)).toBeNull();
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
