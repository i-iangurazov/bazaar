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
  it.each([
    ["Унитаз подвесной белый", "Унитаз", 3951],
    ["Тропический   душ R78", "", 3950],
    ["Мыльница настенная", "", 3998],
    ["Дозатор для жидкого мыла", "Дозатор", 3998],
    ["Полотенцедержатель на присосках", "", 3997],
    ["Картридж для смесителя 40 мм", "Картридж", 3949],
    ["Гусак на смеситель", "", 3949],
    ["Лейка для верхнего душа", "Лейка", 3948],
    ["Лейка летнего душа хром+серый", "Лейка", 3948],
    ["Душевая лейка массажная", "", 3948],
    ["Водонагреватель накопительный 50 л", "Водонагреватель", 3018],
    ["Проточный водонагреватель 3 кВт", "Проточный водонагреватель", 3019],
    ["Радиатор биметаллический 8 секций", "", 3936],
    ["Трап металлический квадрат 10/10", "Трап", 3946],
    ["Трап ТО-3110 ОРИО", "Горизонтальный трап", 3946],
    ["Трап ТО 2115 ОРИО", "Вертикальный трап", 3946],
    ["Минисифон AB-2260 ORIO", "Минисифон для стиральной машины", 3946],
    ["Сифон AC-33125 ORIO", "Гофрированный сифон", 3946],
    ["Сифон двойной бутылочный", "Двойной бутылочный сифон", 3946],
    ["Сифон двойной бутылочный", "Сифон", 3946],
  ])("recognizes an explicit product family locally and during review: %s", (title, type, id) => {
    expect(localCatalogCategory(title, type)?.id).toBe(id);
    expect(proposeCatalogCategory(title, type, "")?.id).toBe(id);
  });
  it.each([
    ["Трап для катера", "Трап"],
    ["Трап 10/10", "Трап"],
    ["Трап ТО-3110 ОРИО", "Судовой трап"],
    ["Сифон для сливок", "Сифон"],
    ["Тропический душ держатель", ""],
    ["Лейка массажная", "Лейка"],
    ["Лейка садовая с насадкой для душа", "Лейка"],
    ["Крепление тропического душа", ""],
    ["Душевой шланг 1,5 м", "Душевой шланг"],
    ["Водонагреватель 80 л", "Водонагреватель"],
    ["Водонагреватель накопительный 50 л", "Проточный водонагреватель"],
    ["Радиатор алюминиевый", "Радиатор"],
    ["Гайка радиатора", "Гайка"],
    ["Картридж фильтра", "Картридж"],
    ["Крышка унитаза", "Крышка унитаза"],
    ["Дозатор встроенный", "Дозатор"],
    ["Мыльница цифровая", ""],
    ["Мыльница или полотенцедержатель", ""],
    ["Мыльница", "Фотоаппарат"],
  ])("leaves ambiguous titles and conflicting types unresolved: %s", (title, type) => {
    expect(localCatalogCategory(title, type)).toBeNull();
    expect(proposeCatalogCategory(title, type, "")).toBeNull();
  });
  it("only uses local accessory evidence in the matching product family", () => {
    expect(
      proposeCatalogCategory("Трап ТО-3110 ОРИО", "Горизонтальный трап", "Смесители"),
    ).toBeNull();
    expect(
      localCatalogCategory(
        "Антивибрационная подставка для стиральной машины",
        "Подставка для стиральной машины",
      )?.id,
    ).toBe(3087);
    expect(localCatalogCategory("Плоскогупсы 130 мм", "Плоскогубцы")?.id).toBe(3919);
    expect(localCatalogCategory("Плоскогупсы 130 мм", "Кусачки")).toBeNull();
  });
  it.each([
    ["Лейка 864", "Лейка", "душевая лейка"],
    ["Лейка люкс 039", "Лейка", "Душевые лейки"],
    ["Лейка стандарт 838", "Лейка", "лейка для душа"],
    ["Лейка HS-2601", "Лейка для душа", "Лейка для душа"],
  ])("uses the independent shower hint for a numbered leika: %s", (title, type, hint) => {
    expect(proposeCatalogCategory(title, type, hint)?.id).toBe(3948);
  });
  it.each([
    ["Лейка HS-2604", "Лейка", "кухонные принадлежности"],
    ["Лейка HS-2604", "Сито", "душевая лейка"],
    ["Лейка садовая 10", "Лейка", ""],
    ["Лейка 864", "Лейка", ""],
    ["Лейка комплект TH15+SH15", "Лейка", "душевая лейка"],
  ])("does not infer the shower leaf without matching evidence: %s", (title, type, hint) => {
    expect(proposeCatalogCategory(title, type, hint)?.id).not.toBe(3948);
  });
  it("keeps distinct brands separate, rejects placeholders", () => {
    expect(draftBrandKey("  Example  Ltd ")).toBe("EXAMPLE LTD");
    expect(draftBrandKey("A-C")).not.toBe(draftBrandKey("AC"));
    for (const x of ["-", "unknown", "China", "https://example.invalid", "12", " "])
      expect(manufacturerInput.safeParse(x).success).toBe(false);
  });
  it("matches an independently identified electrical insulating tape, not generic adhesive tape", () => {
    expect(proposeCatalogCategory("Изолента ПВХ синяя 1570", "Изолента", "изолента")?.id).toBe(
      3940,
    );
    expect(
      proposeCatalogCategory("Изолированная черная лента ТИГРЫ", "Изолента", "изолента")?.id,
    ).toBe(3940);
    expect(proposeCatalogCategory("Клейкая лента белая", "Лента", "изолента")?.id).not.toBe(3940);
    expect(proposeCatalogCategory("Изолента ПВХ", "Лента", "")).toBeNull();
  });
});
