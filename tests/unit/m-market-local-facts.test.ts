import { describe, expect, it } from "vitest";
import { draftContent, MMARKET_MIN_DESCRIPTION_LEN, type DraftContent } from "@/lib/mMarketDraft";
import {
  isDraftVariantDesignation,
  localDraftFacts,
  verifiedTitleDesignation,
} from "@/server/services/mMarketLocalFacts";
import { catalogCategory, proposeCatalogCategory } from "@/server/services/mMarketDraftCatalog";

const blank: DraftContent = Object.freeze({
  type: "",
  category: "",
  model: "",
  color: "",
  manufacturer: "",
  description: "",
});

describe("MMarket local draft facts", () => {
  it.each([
    ["Коронка по гипсокартону 80мм ACME", "Коронка", "Размер 80мм", 3906],
    ["Коронка по дереву Ф45", "Коронка", "Размер Ф45", 3906],
    ["Кровельный шуруп зелёный 4,8х42", "Кровельный шуруп", "Размер 4,8х42", 4570],
    ["Уголок крепёжный усиленный 40*40*20мм (белый)", "Уголок", "Размер 40*40*20мм", undefined],
    ["Молоток-киянка 500г", "Киянка", undefined, 3917],
    ["Рулетка 7.5м ACME", "Рулетка", "Размер 7.5м", 3926],
    ["Шпатель фасадный 300мм", "Шпатель", "Размер 300мм", 3923],
    ["Бита двухсторонняя 65мм", "Бита", "Размер 65мм", 3903],
    ["Круг шлифовальный Ø125мм", "Шлифовальный круг", undefined, 3909],
    ["Включатель внутренний 2", "Выключатель", undefined, 3883],
    ["Автомат С25 ДВОЙНОЙ", "Автоматический выключатель", undefined, undefined],
    ["LED-лампа 12w", "Светодиодная лампа", undefined, 4032],
  ] as const)(
    "prepares %s without implying a maker or a model code",
    (title, type, model, leaf) => {
      const facts = localDraftFacts(title, blank);
      expect(facts.type).toBe(type);
      expect(facts.description?.length).toBeGreaterThanOrEqual(MMARKET_MIN_DESCRIPTION_LEN);
      expect(facts.model).toBe(model);
      expect(facts).not.toHaveProperty("manufacturer");
      expect(proposeCatalogCategory(title, type, "")?.id).toBe(leaf);
      expect(localDraftFacts(title, { ...blank, ...facts })).toEqual({});
    },
  );
  it("respects contradictory product kinds, accessories and ambiguous sizes", () => {
    expect(localDraftFacts("Коронка по дереву Ф40 Ф50", blank).model).toBeUndefined();
    expect(localDraftFacts("Рулетка 5м для собак", blank).description).toBeUndefined();
    expect(localDraftFacts("Розетка наружная RJ45", blank).description).toBeUndefined();
    expect(localDraftFacts("Шпатель 40мм стоматологический", blank).description).toBeUndefined();
    expect(localDraftFacts("Коронка по бетону 50мм", { ...blank, type: "Ключ" })).toEqual({});
    expect(proposeCatalogCategory("Молоток-киянка 500г", "Перчатка", "")).toBeNull();
    expect(proposeCatalogCategory("LED-лампа 12w для авто", "Светодиодная лампа", "")).toBeNull();
    expect(proposeCatalogCategory("Рулетка 5м для собак", "Поводок", "")).toBeNull();
  });
  it.each([
    ["Тройник для розетки ACME KE30121", "KE30121"],
    ["Вилка переходник KE30120 ACME", "KE30120"],
    ["Фонарь налобный GD-G010 ACME", "GD-G010"],
    ["Фонарь налобный YD-811 LED", "YD-811"],
    ["Вилка прямая PNTTR-29 ACME", "PNTTR-29"],
    ["Бита двусторонняя 65мм черная ACME", "Размер 65мм"],
    ["Бита магнитная 100мм ACME", "Размер 100мм"],
    ["Перчатки оранж/черн 301#", "Вариант 301#"],
    ["Сверло по кафельной плитке золотистый 10мм", "Размер 10мм"],
    ["Утеплитель для труб 32", "Размер 32"],
  ])(
    "keeps literal model codes and unitless sizes from an unambiguous title %s",
    (title, model) => {
      expect(localDraftFacts(title, blank).model).toBe(model);
      expect(localDraftFacts(title, { ...blank, model: "Manual" }).model).toBeUndefined();
      expect(localDraftFacts(title + " KE12345", blank).model).toBeUndefined();
    },
  );
  it.each([
    "Чехол для фонаря GD-G010",
    "Тройник для розетки ACME KE30121 KE30120",
    "Фонарь налобный ISO-9001",
    "Перчатки 300",
    "Перчатки 200# 300#",
    "Утеплитель для труб 32 или 43",
    "Бита магнитная 100мм комплект 2шт",
  ])("skips an accessory, standard or compound designation %s", (title) => {
    expect(localDraftFacts(title, blank).model).toBeUndefined();
  });
  it.each([
    [
      "Вилка угловая чёрная ACME",
      "Вилки",
      "Электрическая вилка",
      "черный",
      "Вариант угловая чёрная",
    ],
    ["Вилка прямая ACME", "Вилки", "Электрическая вилка", "белый", "Вариант прямая"],
    [
      "Душ шланг стандарт белый ACME",
      "Комплектующие для смесителей",
      "Душевой шланг",
      "Белый",
      "Вариант стандарт белый",
    ],
    [
      "Душ шланг 360 1.5м ACME",
      "Комплектующие для смесителей",
      "Душевой шланг",
      "Серый",
      "Вариант 360 1.5м",
    ],
    [
      "Удлинитель силовой на катушке 50м ACME",
      "Удлинители",
      "Удлинитель",
      "Чёрный",
      "Вариант на катушке 50м",
    ],
    ["LED лампочка 30w E27 ACME", "Лампочки", "Светодиодная лампа", "Белый", "Вариант 30w E27"],
    ["Прожектор IP65 200w ACME", "Прожекторы", "Прожектор", "Белый", "Вариант IP65 200w"],
    ["Вилка угловая чёрная ACME", "Вилки", "Электрическая вилка", "Белый", ""],
    ["Душ шланг 1м или 2м ACME", "Комплектующие для смесителей", "Шланг", "Белый", ""],
  ])(
    "uses the complete declared variant only for compatible listings %s",
    (name, category, type, color, expected) => {
      expect(
        verifiedTitleDesignation(name, { ...blank, manufacturer: "ACME", category, type, color }),
      ).toBe(expected);
    },
  );
  it.each([
    [
      "Кабель силовой ПВС 4х6мм ACME WIRE",
      "Кабели провода",
      "Кабель",
      "ACME WIRE",
      "Вариант ПВС 4х6мм",
    ],
    [
      "Бокорезы (диагональные кусачки) 6’’ ACME",
      "Плоскогубцы и пассатижи",
      "Бокорезы",
      "ACME",
      "Размер 6’’",
    ],
    ["Колер голубой 140г ACME", "Строительные краски", "Колер", "ACME", "Вариант голубой 140г"],
    ["Бита PH2x50мм ACME", "Биты", "Бита", "ACME", "Вариант PH2x50мм"],
    ["Уровень строительный 600 мм ACME", "Строительные уровни", "Уровень", "ACME", "Размер 600 мм"],
    ["Ножовка по дереву 450мм ACME", "Ручные ножовки", "Ножовка", "ACME", "Размер 450мм"],
    ["Розетка двухместная 2904 МАНЕВР", "Розетки", "Розетка", "Манёвр", "Вариант двухместная 2904"],
    [
      "Кран пласт. с пласт.шар. 20 ППР ACME",
      "Комплектующие для смесителей",
      "Кран",
      "ACME",
      "Размер 20",
    ],
    [
      "Сифон раковины со стаканчиком 32001 ACME",
      "Сифоны, трапы, донные клапаны",
      "Сифон",
      "ACME",
      "Вариант 32001",
    ],
    ["Рулетка строительная 5м×19мм ACME", "Рулетки", "Рулетка", "ACME", "Размер 5м×19мм"],
    ["Прожектор 200w FAN", "Прожекторы", "Прожектор", "FAN", "Мощность 200w"],
    [
      "Трап металлический Villagio 70см",
      "Сифоны, трапы, донные клапаны",
      "Трап",
      "VILLAGIO",
      "Размер 70см",
    ],
    ["Кисть макловица 150х50 BIBBER", "Кисти", "Макловица", "BiBBER", "Размер 150х50"],
    ["Лейка стандарт 838", "Лейки для душа", "Лейка", "ACME", "Вариант стандарт 838"],
    [
      "Отрезной диск по металлу для болгарки 230x1.6x22 RODEX",
      "Отрезные диски",
      "Отрезной диск по металлу",
      "RODEX",
      "Размер 230x1.6x22",
    ],
  ])(
    "keeps an explicit verified variant designation for %s",
    (title, category, type, manufacturer, expected) => {
      const content = { ...blank, category, type, manufacturer };
      expect(verifiedTitleDesignation(title, content)).toBe(expected);
      expect(isDraftVariantDesignation(expected)).toBe(true);
      expect(verifiedTitleDesignation(title, { ...content, model: "REAL-42" })).toBe("");
      expect(verifiedTitleDesignation(title, { ...content, manufacturer: "" })).toBe("");
    },
  );
  it("keeps explicit weight and shade while the leaf is pending, never normalizing conflicts away", () => {
    const item = { ...blank, type: "Колер", manufacturer: "ACME" };
    expect(verifiedTitleDesignation("Колер бежевый 110г ACME", item)).toBe("Вариант бежевый 110г");
    expect(verifiedTitleDesignation("Колер бежевый 110г ACME", { ...item, color: "Красный" })).toBe(
      "",
    );
    expect(
      verifiedTitleDesignation("Колер бежевый 110г ACME", { ...item, category: "Прожекторы" }),
    ).toBe("");
    expect(
      verifiedTitleDesignation("Кисть 3 синяя ручка", {
        ...item,
        category: "Кисти",
        type: "Кисть",
      }),
    ).toBe("");
  });
  it("does not assign variants from ambiguous, unrelated or accessory titles", () => {
    expect(
      verifiedTitleDesignation("Розетка двухместная 2904 2905 ACME", {
        ...blank,
        category: "Розетки",
        type: "Розетка",
        manufacturer: "ACME",
      }),
    ).toBe("");
    const content = { ...blank, category: "Прожекторы", type: "Прожектор", manufacturer: "FAN" };
    expect(verifiedTitleDesignation("Прожектор 200W или 150W FAN", content)).toBe("");
    expect(verifiedTitleDesignation("Крепление для прожектора 200W FAN", content)).toBe("");
    expect(
      verifiedTitleDesignation("Прожектор 200W FAN", { ...content, category: "Лейки для душа" }),
    ).toBe("");
  });
  it.each([
    ["Канал. Муфта 80 (сер)", "Канализационная муфта"],
    ["Канал. Полуотвод 60 (оранж)", "Канализационный полуотвод"],
    ["Переход сварной 70/15", "Сварной переход"],
    ["Комбинированный накидной ключ 15х15 мм", "Комбинированный ключ"],
    ["Бита двусторонняя PH2", "Бита"],
    ["Шина нулевая 7", "Нулевая шина"],
    ["Автомат С16 NXB-32", "Автоматический выключатель"],
    ["Автомат УЗО двухполюсный NL1E-32", "Устройство защитного отключения"],
    ["Сверло по бетону 10 мм", "Сверло"],
    ["Утеплитель для труб 36", "Теплоизоляция для труб"],
    ["Кабельный наконечник медный 16 мм", "Кабельный наконечник"],
  ])("describes a supported family without assigning a guessed category: %s", (name, type) => {
    const patch = localDraftFacts(name, blank);
    expect(patch.type).toBe(type);
    expect(patch.description?.startsWith(name)).toBe(true);
    expect(patch.category).toBeUndefined();
    expect(patch).not.toHaveProperty("manufacturer");
  });
  it.each([
    ["Автомат С16 NXB-32, 2 полюса", "NXB-32"],
    ["Терморегулятор цифровой RTC80.11", "RTC80.11"],
    ["Крышка унитаза Су87", "СУ87"],
  ])("keeps the exact series instead of a rating: %s", (name, model) => {
    expect(localDraftFacts(name, blank).model).toBe(model);
  });
  it.each([
    ["Переход сварной 120/80", "Размер 120/80"],
    ["Канал. Тройник 50х32 45 градусов (сер) ПРИМЕР", "Размер 50х32 45 градусов"],
    ["Канал. Крестовина 75x50x50 90°", "Размер 75x50x50 90°"],
    ["ПП-Труба 50/250 (Оранж)", "Размер 50/250"],
    ["Канал. труба 50/1000", "Размер 50/1000"],
    ["Набор коронок по дереву 16 штук ПРИМЕР", "Вариант 16 штук"],
    ["Газовый баллон 9л красный", "Вариант 9л"],
    ["Канал. Заглушка 110 (сер) ПРИМЕР", "Размер 110"],
    ["Канал. Переходник короткий 110х50 (сер) ПРИМЕР", "Размер 110х50"],
    ["Коронка алмазная по керамике Ф60 ПРИМЕР", "Размер Ф60"],
    ["Труба ДУ20", "Размер ДУ20"],
    ["Фланец стальной PN16 DN80", "Вариант PN16 DN80"],
    ["Тэн 3х фазный 220v-380v 3000w Ф32", "Вариант 3х фазный 220v-380v 3000w Ф32"],
    ["Канал. Клипса 110 (сер) ПРИМЕР", "Размер 110"],
    ["Муфта стальная 32", "Размер 32"],
    ["Тройник сварной 40", "Размер 40"],
    ["Переход желтый 20/25 п/м", "Размер 20/25 п/м"],
    ["Фланец DN 50", "Размер DN 50"],
    ["Муфта диаметр 25 мм", "Размер диаметр 25 мм"],
    ["Перчатки размер 10", "Размер 10"],
    ["Комбинированный накидной ключ 15×15 мм", "Размер 15×15 мм"],
    ["Сверло по металлу 5,5 мм", "Размер 5,5 мм"],
    ["Бур по бетону 6*160", "Размер 6*160"],
  ])("preserves the explicit variant without inventing a model or unit: %s", (title, model) => {
    const patch = localDraftFacts(title, blank);
    expect(patch.model).toBe(model);
    expect(isDraftVariantDesignation(model)).toBe(true);
    expect(localDraftFacts(title, { ...blank, ...patch })).toEqual({});
  });
  it("keeps real models ahead of size designations and respects conflicting types", () => {
    expect(isDraftVariantDesignation("HS-120")).toBe(false);
    expect(localDraftFacts("Переход сварной 120/80 HS-120", blank).model).toBe("HS-120");
    const title = "Переход сварной 120/80";
    expect(localDraftFacts(title, { ...blank, model: "A-25" }).model).toBeUndefined();
    expect(localDraftFacts(title, { ...blank, type: "Клапан" }).model).toBeUndefined();
  });
  it.each([
    "Бита бейсбольная",
    "Автомат игрушечный С12",
    "Лейка 150",
    "Удлинитель 150 мм",
    "Уровень воды",
  ])("does not invent a specific application for %s", (name) => {
    expect(localDraftFacts(name, blank).description).toBeUndefined();
  });
  it("extracts a single unambiguous model and uses the longest product prefix", () => {
    const patch = localDraftFacts("Счётчик   воды свкм-25 мокроходный", blank);
    expect(patch).toEqual({
      type: "Счётчик воды",
      model: "СВКМ-25",
      description: expect.stringContaining("Счётчик воды свкм-25 мокроходный."),
    });
    expect(patch.description!.length).toBeGreaterThanOrEqual(MMARKET_MIN_DESCRIPTION_LEN);
    const applied = Object.freeze(draftContent.parse({ ...blank, ...patch }));
    expect(localDraftFacts("Счётчик   воды свкм-25 мокроходный", applied)).toEqual({});
    expect(localDraftFacts("Кран Маевского жёлтый", blank)).toMatchObject({
      type: "Кран Маевского",
      color: "жёлтый",
    });
  });

  it("cannot emit a manufacturer, overwrite edits or repair short but intentional content", () => {
    const manual = Object.freeze({
      ...blank,
      type: "Сифон",
      category: "Мой выбор",
      color: "белый",
      model: "X-1",
      description: "Короткий текст",
    });
    expect(localDraftFacts("Сифон для раковины А-1234 серый", manual)).toEqual({});
    expect(localDraftFacts("Сифон для раковины А-1234 серый", { ...manual, model: "  " })).toEqual({
      model: "А-1234",
    });
    expect(localDraftFacts("Сифон для раковины", { ...blank, type: "Дозатор" })).toEqual({});
  });

  it.each([
    "Сифон для мойки К-12345",
    "Сифон бутылочный с переливом",
    "Сифон двойной для мойки",
    "Трап для душа",
    "Трап металлический 100 боковой",
    "Донный клапан для раковины",
  ])("resolves a real sanitary leaf for %s", (title) => {
    const patch = localDraftFacts(title, blank);
    expect(catalogCategory(patch.category ?? "")?.id).toBe(3946);
    expect(patch.description!.length).toBeGreaterThanOrEqual(MMARKET_MIN_DESCRIPTION_LEN);
  });
  it.each([
    "Канал. Сифон",
    "Сифон для сливок",
    "Трап для лодки",
    "Крышка сифона для раковины",
    "Трап металлический для самолёта",
    "Кран строительный подъёмный",
    "Уголок мебельный",
  ])("does not assume plumbing for %s", (title) => {
    const patch = localDraftFacts(title, blank);
    expect(patch.category).toBeUndefined();
    expect(patch.description).toBeUndefined();
  });

  it.each([
    "Труба PN25 DN80 20х25",
    "Провод 3x1.5",
    "Прожектор IP67 50W",
    "Автомат С25 16А",
    "Лейка HS-100 HS-101",
    "Лейка HS-100 XYZ-202",
    "Ключ для УШМ XP-T1234",
    "Чехол для HS-100",
    "Сифон А-1234 К-30000",
    "Кран А-1234/А-1235",
    "Шланг 200см",
    "Переход сварной 120/80 или 120/90",
    "Переход сварной 120/80 / 120/90",
    "Переход сварной 120/80 100/90",
    "Переход сварной 120/80 ZY-456",
    "Переход сварной 120/80 аналог",
    "Переход сварной 120/80 PN16",
    "Переход сварной 120/80/40",
    "Переход сварной 120/0",
    "Переход сварной 120",
    "Труба DN20 DN25",
    "Труба DN20 или DN25",
    "Канал. Отвод 5045гр",
    "Тройник 15",
    "Фланец стальной PN10 DN25 DN32",
    "Тэн 3х фазный 3000w или 6000w Ф32",
    "Муфта стальная 32 40",
    "Переход желтый 20/25 п/м комплект",
    "Кран 100 Вт",
    "Тэн 1500W",
    "Водонагреватель 1500 Вт",
    "Лейка 999",
    "Перчатки размер 8-10",
    "Муфта 20/25",
    "Маслостойкий шланг 25/1.6",
  ])("rejects bare sizes, unrelated ratings and competing codes in %s", (title) => {
    expect(localDraftFacts(title, blank).model).toBeUndefined();
  });

  it.each([
    "Кран с красной ручкой",
    "Пистолет чёрный чемодан",
    "Шланг белый синий",
    "Клапан красный/чёрный",
    "Кабель все цвета",
    "Лампа белый свет",
    "Кран красная ручка",
    "Фильтр синий корпус белый",
  ])("does not select component or ambiguous colors for %s", (title) => {
    expect(localDraftFacts(title, blank).color).toBeUndefined();
  });

  it.each([
    "",
    "UNKNOWN",
    "Water meter HS-1234",
    "Суу өлчөгүч",
    "Газ үчүн клапан",
    "Сифон для ванны <script>",
    "Трап " + "x".repeat(250),
  ])("leaves unsupported titles unchanged: %s", (title) => {
    expect(localDraftFacts(title, blank)).toEqual({});
  });
});

it.each([
  ["Кран сварной 25 КИТАЙ", "Размер 25"],
  ["Заглушка сварная 32", "Размер 32"],
  ["Удлинитель нержавейка 15/10мм", "Размер 15/10мм"],
  ["Кабель силовой ПВС 2х1.5мм DEMO WIRE", "Вариант ПВС 2х1.5мм"],
  ["Шина нулевая 4", "Размер 4"],
  ["Водонагреватель 10л ACME", "Вариант 10л"],
  ["Трос сантех. 2,5м тонкий 9мм ACME РОССИЯ", "Размер 2,5м тонкий 9мм"],
  ["Прокладка стиральной машины 25*47*10/12", "Размер 25*47*10/12"],
  ["Кран сварной 25 или 32", undefined],
  ["Кабель силовой ПВС 2х1.5мм 4х4мм", undefined],
  ["Прокладка стиральной машины 25*47*10*/12", undefined],
  ["Шина нулевая 4 и 8", undefined],
])("preserves exact source variant and existing edits for %s", (name, variant) => {
  expect(localDraftFacts(name, blank).model).toBe(variant);
  expect(localDraftFacts(name, { ...blank, model: "ARCHIVE-1" }).model).toBeUndefined();
});

it.each([
  ["Переход (бочонок) нержавейка 20/15 п/п", "Резьбовой переход", "Размер 20/15 п/п"],
  ["Переход (бочонок) нержавейка 20/15 п/п", "Кабель", undefined],
  ["Воздуховод 100ВА ACME РОССИЯ", "Воздуховод", "Вариант 100ВА"],
  ["Газовая горелка для казана 7 КИТАЙ", "Газовая горелка", "Вариант для казана 7"],
  ["Газовая горелка для казана 7 или 9", "Газовая горелка", undefined],
  ["Маслостойкий шланг 16/0.63", "Маслостойкий шланг", undefined],
  ["Солнечный LED-прожектор T1", "Прожектор", "Вариант T1"],
  ["Кабель силовой ВВГ-НГ 2x1.5мм HAS KABLO", "Силовой кабель", "Вариант ВВГ-НГ 2x1.5мм"],
  ["Хомут пластиковый 6х500 CABLE TIE", "Пластиковый хомут", "Размер 6х500"],
  ["Скотч прозрачный 501200", "Клейкая лента", "Вариант 501200"],
  ["Скотч прозрачный 501200 601200", "Клейкая лента", undefined],
])("retains literal option text for %s (%s)", (name, type, model) => {
  expect(localDraftFacts(name, { ...blank, type }).model).toBe(model);
  expect(localDraftFacts(name, { ...blank, type, model: "Custom" }).model).toBeUndefined();
});

it.each([
  ["Тэн для фритюрницы 230v 2500w", "Вариант для фритюрницы 230v 2500w"],
  ["Тэн для духовки 1400w11", undefined],
  ["Прокладка стиральной машины 37*66*9.5/13", "Размер 37*66*9.5/13"],
  ["Прокладка стиральной машины 25*47*10*/12", undefined],
  ["Заглушка нержавейка 20 м", "Вариант 20 м"],
  ["Хомут пластиковый 5x400 CABLE TIE", "Размер 5x400"],
  ["Сварочные электроды ACME 3мм оригинал", "Размер 3мм"],
  ["Кран радиат. угловой 15/15 латунь ACME", "Размер 15/15 латунь"],
  ["Кран разъем 20 двусторонний ППР ACME", "Размер 20 двусторонний ППР"],
  ["Ведро белый 18л", "Вариант белый 18л"],
  ["Черенок топора средний-большой", "Вариант средний-большой"],
  ["Черенок топора средний или большой", undefined],
  ["Шланг 50 LAYFLAT", "Размер 50"],
])("does not invent units or truncate the designation in %s", (name, expected) => {
  expect(localDraftFacts(name, blank).model).toBe(expected);
});
