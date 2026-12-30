import { describe, expect, it } from "vitest";
import {
  catalogCategory,
  catalogCategoryHint,
  categoryConflictsWithProduct,
  draftCategories,
  proposeCatalogCategory,
  observedApplianceCategory,
  localCatalogCategory,
} from "@/server/services/mMarketDraftCatalog";
import { draftBrandKey, manufacturerInput } from "@/lib/mMarketDraft";
import tree from "@/server/data/mMarketCategories.json";

describe("public MMarket tree", () => {
  it.each([
    ["Кран кредит 15м/15п оригинал", "Кран", "шаровой кран", [3017, 3949]],
    ["Сварной кран 80 РОССИЯ", "Сварной кран", "шаровой кран", [3017, 3949]],
    ["Сварной кран 50 РОССИЯ", "Сварной кран", "шаровой кран", [3017, 3949]],
    ["Тройник сварной 20", "Тройник", "тройник для труб", [3949, 3887, 3889]],
  ] as const)("does not force a neighbouring department on %s", (title, type, hint, unsafe) => {
    expect(proposeCatalogCategory(title, type, hint)).toBeNull();
    expect(localCatalogCategory(title, type)).toBeNull();
    for (const id of unsafe) {
      const leaf = draftCategories.find((c) => c.id === id)!;
      expect(categoryConflictsWithProduct(leaf, title, type)).toBe(true);
      expect(proposeCatalogCategory(title, type, leaf.name)?.id).not.toBe(id);
    }
  });
  it("keeps a spiral power tool attachment separate from kitchen accessories", () => {
    const title = "Насадка-миксер спиральная (маленькая)";
    expect(localCatalogCategory(title, "Насадка-миксер")?.id).toBe(3913);
    expect(
      categoryConflictsWithProduct(
        draftCategories.find((c) => c.id === 3062)!,
        title,
        "Насадка",
      ),
    ).toBe(true);
  });
  it("distinguishes a washer seal from its parent device", () => {
    const title = "Прокладка стиральной машины 30*52*10/12";
    const type = "Прокладка для стиральной машины";
    expect(localCatalogCategory(title, type)?.id).toBe(3087);
    expect(
      categoryConflictsWithProduct(catalogCategory("Стиральные машины", 3088)!, title, type),
    ).toBe(true);
    expect(proposeCatalogCategory(title, type, "Стиральные машины")?.id).not.toBe(3088);
    expect(localCatalogCategory(title, "Стиральная машина")).toBeNull();
    expect(localCatalogCategory("Коронка алмазная Ф35", "Алмазная коронка")?.id).toBe(3906);
    expect(localCatalogCategory("ТЭН для водонагревателя 1500Вт", "ТЭН")?.id).toBe(3016);
    expect(localCatalogCategory("ТЭН 1500Вт", "ТЭН")).toBeNull();
  });
  it("rejects a legacy meter in detector or banknote counter leaves while retaining actual detectors", () => {
    for (const id of [3928, 3272]) {
      const leaf = draftCategories.find((item) => item.id === id)!;
      expect(categoryConflictsWithProduct(leaf, "Счетчик воды СВК-15", "")).toBe(true);
      expect(categoryConflictsWithProduct(leaf, "Прибор СВК-15", "Счётчик холодной воды")).toBe(
        true,
      );
      expect(categoryConflictsWithProduct(leaf, "Детектор скрытой проводки", "Детектор")).toBe(
        false,
      );
    }
  });
  it.each([
    ["Очки защитные строительные", "Защитные очки", "", 4574],
    ["Очки защитные для плавания", "Защитные очки", "", undefined],
    ["Душ шланг 360 2м", "Душевой шланг", "", 3949],
    ["Душ шланг стандарт чёрный", "Шланг", "Автохимия", undefined],
    ["Удлинитель силовой на катушке 50м", "Силовой удлинитель", "", 3888],
    ["LED лампочка 30w E27", "Светодиодная лампа", "", 4032],
    ["Инструмент для разметки", "Инструмент", "", undefined],
    ["Смеситель для кухни XX-42", "Смеситель", "", 3944],
    ["Заглушка 25 ППР ACME", "Заглушка", "заглушка для трубы", 3946],
    ["Заглушка 25 ППР ACME", "Заглушка", "кабельная заглушка", undefined],
    [
      "Комб. уголок с наруж. резьбой ВК51 20х1/2 ППР ACME",
      "Комбинированный уголок",
      "полипропиленовый угольник с наружной резьбой",
      3949,
    ],
    ["Кран пласт. с пласт.шар. 20 ППР ACME", "Кран", "шаровой кран", 3949],
    [
      "Труба полипропил. 20х2,8 PN20 ВК01 ППР ACME",
      "Полипропиленовая труба",
      "труба полимерная",
      undefined,
    ],
    ["Заливной шланг ПЗ-300 ACME", "Шланг", "шланг для стиральной машины", 3087],
    ["Заливной шланг ПЗ-300 ACME", "Шланг", "шланг для полива", undefined],
    ["Горелка газовая ACME (красн)", "Газовая горелка", "газовая горелка", 4263],
    ["Горелка газовая ACME (красн)", "Газовая горелка", "запчасти котла", undefined],
    ["Перчатка L918", "Перчатка", "рабочая перчатка", 4575],
    ["Рулетка строительная 5м", "Рулетка", "", 3926],
    ["Бокорезы (диагональные кусачки) 6’’ ZZIRIX", "Бокорезы", "кусачки", 3919],
    ["Бокорезы мини 115 мм", "Бокорезы", "", 3919],
    ["Бокорезы 160 мм", "Маникюрные кусачки", "", undefined],
    ["Бокорезы 115 мм для маникюра", "Кусачки", "", undefined],
    ["Рулетка строительная 5м", "Поводок", "", undefined],
    ["Шпатель малярный 150 мм", "Малярный шпатель", "", 3923],
    ["Стамеска по дереву 30 мм", "Стамеска", "", 3921],
    ["Уровень строительный 400мм", "Уровень", "", 3927],
    ["Индикатор TEST-199021", "Индикатор", "индикатор напряжения", 4563],
    ["Перчатки XL", "Перчатки", "рабочие перчатки", 4575],
    ["Холодная сварка клей 100г", "Холодная сварка", "клей", 4572],
    ["Пена клей ACME", "Пена", "клей-пена", 4572],
    ["Кран разъем 20 (американка)", "Кран", "кран шаровой", undefined],
    ["ПП-труба 110/500 (серый) ПРИМЕР", "Полипропиленовая труба", "трубы", 3946],
    ["ПП-труба 110/500 (серый) ПРИМЕР", "Полипропиленовая труба", "вентиляция", undefined],
    ["ПП-труба 110/500 (серый) ПНД PN20", "Полипропиленовая труба", "трубы", undefined],
    ["Индикатор TEST-199021", "Индикатор", "индикатор уровня", undefined],
    ["Перчатки медицинские", "Перчатки", "рабочие перчатки", undefined],
    ["Кран газовый 15м/15п", "Кран", "шаровой кран", undefined],
    ["Силиконовый герметик для авто", "Герметик", "герметик", undefined],
  ])("checks the exact leaf and product context for %s / %s / %s", (name, type, hint, id) => {
    expect(proposeCatalogCategory(name, type, hint)?.id).toBe(id);
  });
  it("uses the marketplace's verified mounting foam and stationery knife categories", () => {
    expect(
      proposeCatalogCategory("Пена монтажная 805 AKFIX", "Монтажная пена", "монтажная пена")?.id,
    ).toBe(3940);
    expect(
      proposeCatalogCategory("Нож выдвижной BOLIAN", "Нож выдвижной", "канцелярский нож")?.id,
    ).toBe(3211);
    expect(proposeCatalogCategory("Пена монтажная клей", "Клей", "монтажная пена")).toBeNull();
    expect(proposeCatalogCategory("Нож выдвижной", "Нож выдвижной", "нож для охоты")).toBeNull();
  });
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
      "Аксессуары и расходники для стиральных и сушильных машин",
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
  it("resolves exact paths without changing the canonical category name", () => {
    const leaf = catalogCategory("Сифоны, трапы, донные клапаны", 3946)!;
    expect(catalogCategoryHint(leaf.path)).toEqual(leaf);
    expect(catalogCategoryHint(leaf.path.toUpperCase().replace(/›/gu, ">"))).toEqual(leaf);
    expect(
      catalogCategoryHint("Смартфоны и аксессуары › Сифоны, трапы, донные клапаны"),
    ).toBeNull();
    expect(catalogCategory(leaf.path, leaf.id)).toBeNull();
    expect(proposeCatalogCategory("Трап ТО-3110 ОРИО", "Горизонтальный трап", leaf.path)?.id).toBe(
      leaf.id,
    );
    const duplicate = draftCategories.find((c) => c.id === 3858)!;
    expect(catalogCategoryHint(duplicate.name)).toBeNull();
    expect(catalogCategoryHint(duplicate.path)).toEqual(duplicate);
  });
  it.each([
    ["Трап ТО-3110 ОРИО", "Горизонтальный трап", "трап", 3946],
    ["Сифон двойной бутылочный", "Сифон", "бутылочный сифон", 3946],
    ["Унитаз подвесной белый", "Унитаз", "унитаз", 3951],
    [
      "Антивибрационная подставка для стиральной машины",
      "Подставка для стиральной машины",
      "подставка",
      3087,
    ],
    ["Вилка боковая", "Электрическая вилка", "вилка", 3890],
    [
      "Лейка 100",
      "Душевая лейка",
      "Строительство и ремонт › Сантехника › Комплектующие для сантехники › Лейки для душа",
      3948,
    ],
    [
      "Канал. Крестовина 110x50x50 90 градусов",
      "Канализационная крестовина",
      "трубный фитинг",
      3946,
    ],
    ["Канал. Муфта 160 (Оранж)", "Канализационная муфта", "фитинг для труб", 3946],
    [
      "Канал. Тройник 110x110 90 градусов",
      "Канализационный тройник",
      "трубопроводная арматура",
      3946,
    ],
    [
      "Канал. Полуотвод 110 45 градусов",
      "Канализационный полуотвод",
      "канализационный фитинг",
      3946,
    ],
    ["Труба канализационная 40x750 мм", "Труба", "канализационная труба", 3946],
    ["Ревизия наружной канализации 110", "Ревизия", "трубный фитинг", 3946],
    ["Канал. Заглушка 110 (Оранж)", "Канализационная заглушка", "пластиковый фитинг", 3946],
    ["Электрическая лента ПВХ", "Изолента ПВХ", "изолента", 3940],
    ["Тканевая изолента", "Тканевая изолента", "изоляционная лента", 3940],
    ["Нивелир лазерный 12 линий", "Лазерный нивелир", "лазерный уровень", 3927],
    ["Обогреватель электрический 2 кВт", "Электрический обогреватель", "обогреватель", 3031],
    ["Кабель силовой ВВГ-НГ 2x4 мм", "Силовой кабель", "кабель", 4555],
    ["Скоба для кабеля 6 мм", "Скоба", "крепёж для кабеля", 4556],
    ["Подрозетник 68 мм", "Установочная коробка", "подрозетник", 4557],
    [
      "Коробка распределительная для электропроводки 100x100",
      "Распределительная коробка",
      "Распределительные коробки",
      4558,
    ],
    ["Гильза для соединения проводов 16 мм", "Соединительная гильза", "гильза", 4559],
  ])("reuses precise title/type evidence with a descriptive hint: %s", (name, type, hint, id) => {
    expect(proposeCatalogCategory(name, type, hint)?.id).toBe(id);
  });
  it.each([
    ["Трап ТО-3110 ОРИО", "Горизонтальный трап", "водонагреватель"],
    [
      "Водонагреватель накопительный 50 л",
      "Накопительный водонагреватель",
      "проточный водонагреватель",
    ],
    [
      "Удлинитель нержавейка 15/20мм",
      "Удлинитель из нержавеющей стали",
      "Строительство и ремонт › Электрика и безопасность › Удлинители и сетевые фильтры › Удлинители",
    ],
    ["Труба полипропиленовая PN20", "Полипропиленовая труба", "Трубы духовые"],
    ["Счётчик воды", "Счётчик воды", "Детекторы проводки, труб и конструкций"],
    ["Тройник ППР с резьбой", "Тройник", "Тройники"],
    ["ТЭН для духовки", "ТЭН", "нагревательный элемент"],
    ["Кран шаровой 15 мм", "Кран", "Водонагревательные краны"],
    ["Фильтр сетчатый для воды", "Фильтр", "Сетевые фильтры"],
    ["Вентилятор настольный", "Насос", "Вентиляторы"],
    ["Канал. Тройник 110x110 45 градусов", "Канализационный тройник", "фильтр для труб"],
    ["Канал. Отвод 110x50 90 градусов", "Канализационный отвод", "Воздуховод"],
    ["Канал. Переходник 110x50", "Канализационный переходник", "вентиляционный элемент"],
    ["Канал. Клипса 75", "Клипса для канализационной трубы", "крепёж"],
    ["Канал. Тройник 110x110", "Тройник", "фитинг"],
    ["Канал. Тройник 110x110", "Канализационная муфта", "фитинг"],
    ["Воздуховод канализационный", "Канализационный отвод", "фитинг"],
    ["Канал. Труба для кабеля", "Канализационная труба", "фитинг"],
    ["Муфта PPR 40-25", "Муфта", "фитинг"],
    ["Нивелир лазерный 12 линий", "Дальномер", "лазерный уровень"],
    ["Обогреватель газовый", "Обогреватель", "электрический обогреватель"],
    ["Обогреватель LX-2820", "Обогреватель", "обогреватель"],
    ["Кабельный наконечник 16 мм", "Кабельный наконечник", "Гильзы"],
    ["Кабель HDMI 2 м", "Кабель", "Кабели провода"],
    ["Клипса для канализационной трубы", "Клипса", "Крепёж для кабеля"],
    ["Гильза патрона", "Гильза", "Гильзы"],
    ["Гильза соединительная для трубы", "Соединительная гильза", "Гильзы"],
    [
      "Распределительная коробка автомобиля",
      "Распределительная коробка",
      "Распределительные коробки",
    ],
  ])(
    "leaves conflicting evidence or missing marketplace leaves unresolved: %s",
    (name, type, hint) => {
      expect(proposeCatalogCategory(name, type, hint)).toBeNull();
    },
  );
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

it.each([
  [
    "Автомат С32 ОДИНАРНЫЙ NXB-63 ACME",
    "Автоматический выключатель",
    "модульный автоматический выключатель",
    3883,
  ],
  ["Автомат С63 ОДИНАРНЫЙ NXB-63 ACME", "УЗО", "модульный автоматический выключатель", undefined],
  ["Кран фланцевый 80", "Кран", "Шаровой кран", undefined],
  ["Кран фланцевый 80", "Кран", "Краны водонагревательные", undefined],
  ["Кран сварной 25", "Кран", "Шаровой кран", undefined],
  ["Кран тройник на стиралку 15м/15п/20п", "Шаровой кран", "Шаровой кран", undefined],
  ["Кран подъемный 25", "Кран", "Шаровой кран", undefined],
  ["Тройник с заземлением (прямой) ACME", "Тройник", "Сетевой тройник", 3889],
  ["Тройник с заземлением (прямой) ACME", "Тройник", "Тройник трубный", undefined],
] as const)("uses the independent evidence for %s (%s, %s)", (name, type, hint, id) => {
  expect(proposeCatalogCategory(name, type, hint)?.id).toBe(id);
});
it("requires explicit form-factor evidence for a desktop appliance", () => {
  const photo = {
    type: "Индукционная плитка",
    category: "индукционная плитка",
    description: "Компактная настольная индукционная плитка с чёрной поверхностью.",
  };
  expect(observedApplianceCategory("Индукционная плита 3500w S-211 ACME", photo)?.id).toBe(4553);
  expect(
    observedApplianceCategory("Индукционная плита 3500w S-211 ACME", {
      ...photo,
      description: "Плита с духовкой.",
    }),
  ).toBeNull();
  expect(observedApplianceCategory("Индукционная плита для встраивания", photo)).toBeNull();
});

it("distinguishes immersion heater elements from unrelated appliances", () => {
  const photo = {
    type: "Трубчатый нагревательный элемент",
    category: "ТЭН для водонагревателя",
    description: "Для нагрева воды в баке водонагревателя.",
  };
  expect(observedApplianceCategory("ТЭН WNA-24/13", photo)?.id).toBe(3016);
  expect(
    observedApplianceCategory("ТЭН WNA-24/13", {
      ...photo,
      description: "Для нагрева воды в баке стиральной машины.",
    }),
  ).toBeNull();
  expect(observedApplianceCategory("ТЭН для печи", photo)).toBeNull();
});

describe("specific fittings and supplies with a matching photo observation", () => {
  it.each([
    ["Переход сварной 40/25", "Сварной переход", "редукция трубная", 3949],
    ["Ерш переход хром 40/25", "Переходной ёрш", "штуцер переходной", 3949],
    ["Отвод шовный 20 РОССИЯ", "Шовный отвод", "отвод для трубопровода", undefined],
    ["Отвод 15 ИРАН", "Отвод", "отвод для трубопровода", undefined],
    ["Футорка желтый 32/40", "Футорка", "редукционная втулка", undefined],
    ["Тройник нержавейка 20 м/м/м", "Тройник", "тройник резьбовой", undefined],
    ["Муфта чугун 25", "Муфта", "муфта соединительная для труб", 3949],
    ["Гайка для насоса (американка) Ф25", "Гайка", "накидная гайка с уплотнительным кольцом", 3932],
    ["Хомут пластиковый 5x400 CABLE TIE", "Пластиковый хомут", "кабельные стяжки", 4556],
    ["Анкер золотой 10х100", "Анкер", "анкерный болт", 4571],
    ["Газовая горелка для казана 7 КИТАЙ", "Газовая горелка", "газовая горелка", 4263],
    ["Скотч прозрачный 5568", "Клейкая лента", "клейкая упаковочная лента", 3212],
    ["Переход сварной 40/25", "Сварной переход", "фитинг", undefined],
    ["Переход сварной 40/25 или 40/32", "Сварной переход", "редукция трубная", undefined],
    ["Тройник сварной 20", "Тройник", "электрический тройник", undefined],
    ["Муфта чугун 25", "Муфта", "муфта кабельная", undefined],
    ["Муфта чугун 25", "Муфта", "", undefined],
    ["Отвод 20 ИРАН", "Воздуховод", "отвод для трубопровода", undefined],
    ["Очки лыжные", "Очки", "защитные очки", undefined],
    ["Фланец стальной PN10 DN50", "Фланец", "фланец", undefined],
  ])("checks the source and visual context for %s / %s / %s", (name, type, hint, id) => {
    expect(proposeCatalogCategory(name, type, hint)?.id).toBe(id);
  });
});

it.each([
  ["Заглушка м желтый 15", "Заглушка", "Резьбовая заглушка", 3946],
  ["Заглушка п жёлтый 32", "Заглушка", "заглушка сантехническая", 3946],
  ["Заглушка м желтый 15", "Заглушка", "заглушка электрическая", undefined],
  ["Уголок чугун 25", "Уголок", "резьбовой отвод", 3949],
  ["Уголок чугун 25", "Уголок", "профиль стальной", undefined],
  ["Ерш стальной 25", "Стальной ёрш", "штуцер переходной", 3949],
  ["Ерш стальной 25", "Стальной ёрш", "щетка", undefined],
  ["Хомут пластиковый Cable Tie 4x300", "Пластиковый хомут", "кабельные стяжки", 4556],
])("checks the full fitting family for %s / %s / %s", (title, kind, hint, expected) => {
  expect(proposeCatalogCategory(title, kind, hint)?.id).toBe(expected);
});

it("requires use-specific photo evidence for conduit and filters", () => {
  const id = (description: string) =>
    observedApplianceCategory("Труба гофрированная 16 ACME", {
      type: "труба гофрированная",
      category: "гофрированная труба",
      description,
    })?.id;
  expect(id("Для защиты кабелей и проводов.")).toBe(4576);
  expect(id("Для водоснабжения и защиты кабелей.")).toBeUndefined();
  expect(id("Гофрированная труба.")).toBeUndefined();
  const filter = (description: string) =>
    observedApplianceCategory("Фильтр косой 20 желтый", {
      type: "фильтр",
      category: "сетчатый фильтр",
      description,
    })?.id;
  expect(filter("Сетчатый фильтр для воды")).toBe(3104);
  expect(filter("Сетчатый фильтр для топлива")).toBeUndefined();
});

it("uses corroborated leaf hints without treating all heaters as water heater parts", () => {
  const o = {
    type: "Нагревательный элемент",
    category: "Нагревательный элемент водонагревателя",
    description: "Металлический трубчатый нагревательный элемент с фланцем",
  };
  expect(observedApplianceCategory("ТЭН ABC-123/4", o)?.id).toBe(3016);
  expect(observedApplianceCategory("ТЭН для духовки", o)).toBeNull();
  expect(observedApplianceCategory("ТЭН ABC-123/4", { ...o, category: "Нагреватель" })).toBeNull();
  expect(
    proposeCatalogCategory(
      "Нано-скотч двусторонний 2смХ2м XB2002",
      "Нано-скотч",
      "двусторонняя клейкая лента",
    )?.id,
  ).toBe(3212);
});
