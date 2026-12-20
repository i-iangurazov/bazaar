import { describe, expect, it } from "vitest";
import { draftContent, MMARKET_MIN_DESCRIPTION_LEN, type DraftContent } from "@/lib/mMarketDraft";
import { localDraftFacts } from "@/server/services/mMarketLocalFacts";
import { catalogCategory } from "@/server/services/mMarketDraftCatalog";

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
  ])("does not treat sizes, ratings or competing codes as models in %s", (title) => {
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
