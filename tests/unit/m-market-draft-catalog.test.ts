import { describe, expect, it } from "vitest";
import {
  catalogCategory,
  draftCategories,
  proposeCatalogCategory,
  localCatalogCategory,
} from "@/server/services/mMarketDraftCatalog";
import { draftBrandKey, manufacturerInput } from "@/lib/mMarketDraft";
import tree from "@/server/data/mMarketCategories.json";

describe("public MMarket tree", () => {
  it("retains the hierarchy, unique ids and selectable leaves only", () => {
    expect(tree.rows.length).toBeGreaterThan(1500);
    const parents = new Set(tree.rows.map((r) => r[1]));
    expect(new Set(tree.rows.map((r) => r[0])).size).toBe(tree.rows.length);
    expect(draftCategories.length).toEqual(tree.rows.filter((r) => !parents.has(r[0])).length);
    for (const entry of draftCategories) {
      expect(entry.path.endsWith(entry.name)).toBe(true);
      expect(catalogCategory(entry.name, entry.id)).toEqual(entry);
      expect(catalogCategory("Wrong", entry.id)).toBeNull();
    }
    const dup = draftCategories.find((c) => !catalogCategory(c.name));
    expect(dup).toBeDefined();
    expect(catalogCategory("Строительство и ремонт")).toBeNull();
  });
  it.each([
    ["Тройник ППР с резьбой", "Тройник", "", undefined],
    ["Удлинитель нержавейка 15/20мм", "Удлинитель", "", undefined],
    [
      "Антивибрационная подставка для стиральной машины",
      "Подставка для стиральной машины",
      "",
      undefined,
    ],
    ["Пена клей", "Клей", "", undefined],
    ["Фильтр фланцевый 100", "Фильтр", "", undefined],
    ["Перчатки XL", "Перчатки", "", undefined],
    ["Цепь для бензопилы 325", "Цепь", "", undefined],
    ["Насос автомат для воды", "Насос", "", undefined],
    ["Сифон для раковины A123", "Сифон", "", "Сифоны, трапы, донные клапаны"],
    ["Бита бейсбольная", "Бита", "", undefined],
    ["Бита 8х42мм", "Бита", "", "Биты"],
    [
      "Комбинированный рожковый ключ 12х12 мм",
      "Комбинированный ключ",
      "",
      "Рожковые и накидные ключи",
    ],
    ["Сверло по бетону", "Сверло", "", "Сверла"],
    ["Патрон для сверла", "Сверло", "", undefined],
    ["Электрика", "Электрика", "", undefined],
    ["Освещение", "Освещение", "", undefined],
    ["Прожектор 30Вт", "прожектор", "Светодиодный прожектор", "Прожекторы"],
    ["Уровень 700мм", "строительный уровень", "уровень", "Строительные уровни"],
    ["Розетка белая", "розетка", "розетка", "Розетки"],
    ["Фонарь налобный", "", "фонарь", "Фонари"],
    ["ТЭН для водонагревателя", "", "ТЭН", "Аксессуары и расходники для водонагревателей"],
    ["Счётчик воды", "Счётчик воды", "Счётчик воды", undefined],
    ["Маска для сварки", "маска", "сварочная маска", undefined],
    ["УЗО двухполюсное", "", "автоматический выключатель", undefined],
    ["Крепление для фонаря", "крепление для фонаря", "крепление", undefined],
  ])("only matches supported families: %s", (name, type, hint, target) => {
    expect(proposeCatalogCategory(name, type, hint)?.name).toBe(target);
  });
  it.each([
    ["Утюг под пайку", "Утюг"],
    ["Мыло жидкое строительное", "Мыло"],
    ["Сетка на кухню", "Сетка"],
    ["Термометр круглый", "Термометр"],
    ["Универсальный чехол на унитаз", "Универсальный"],
    ["Вилка столовая", "Вилка"],
    ["Тройник ППР", "Тройник"],
    ["Удлинитель латунный", "Удлинитель"],
  ])("rejects cross-industry names: %s", (title, type) => {
    expect(localCatalogCategory(title, type)).toBeNull();
    expect(proposeCatalogCategory(title, type, "")).toBeNull();
  });
  it.each([
    ["Тройник для розетки", "Разветвитель", 3887],
    ["Удлинитель 3 м", "Электрический удлинитель", 3888],
    ["Вилка боковая", "Электрическая вилка", 3890],
    ["Обратный клапан для насоса", "Обратный клапан", 3932],
    ["Утеплитель для труб 15", "Теплоизоляция для труб", 3940],
  ])("confirms a compatible leaf and type: %s", (title, type, id) => {
    expect(localCatalogCategory(title, type)?.id).toEqual(id);
  });
  it("keeps distinct brands separate, rejects placeholders", () => {
    expect(draftBrandKey("  Example  Ltd ")).toBe("EXAMPLE LTD");
    expect(draftBrandKey("A-C")).not.toBe(draftBrandKey("AC"));
    for (const x of ["-", "unknown", "China", "https://example.invalid", "12", " "])
      expect(manufacturerInput.safeParse(x).success).toBe(false);
  });
});
