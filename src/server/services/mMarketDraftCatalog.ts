import snapshot from "@/server/data/mMarketCategories.json";
import { normalizeSpecLabel } from "./mMarketCatalogFields";
import { categoryTerms } from "./mMarketDraftEvidence";

export type DraftCategory = { id: number; name: string; path: string };
const all = new Map<number, DraftCategory>();
const parents = new Set<number>();
for (const [id, parent, name] of snapshot.rows as [number, number | null, string][]) {
  const path = parent === null ? name : all.get(parent)!.path + " › " + name;
  all.set(id, { id, name, path });
  if (parent !== null) parents.add(parent);
}
export const draftCategories = [...all.values()]
  .filter((r) => !parents.has(r.id))
  .sort((a, b) => a.path.localeCompare(b.path, "ru"));
const byId = new Map(draftCategories.map((r) => [r.id, r]));
const byName = new Map<string, DraftCategory[]>();
const byPath = new Map<string, DraftCategory>();
const pathKey = (path: string) => path.split(/[›>]/u).map(normalizeSpecLabel).join("›");
for (const row of draftCategories) {
  const key = normalizeSpecLabel(row.name);
  byName.set(key, [...(byName.get(key) ?? []), row]);
  byPath.set(pathKey(row.path), row);
}
export const catalogCategory = (name: string, id?: number | null) => {
  const candidates = byName.get(normalizeSpecLabel(name));
  const row = id != null ? byId.get(id) : candidates?.length === 1 ? candidates[0] : undefined;
  return row?.name === name ? row : null;
};

// These names are leaves in unrelated subtrees (auto parts and billiards).
// Keep explicit per-listing choices, never import a path from the label alone.
const ambiguous = new Set(
  [
    "Инструменты",
    "Электрика",
    "Освещение",
    "Тройники",
    "Удлинители",
    "Цепи",
    "Фильтры",
    "Клей",
    "Перчатки",
    "Вешалки",
    "Термометры",
    "Утюги",
    "Мыло",
    "Универсальные",
    "Сетки",
    "Горелки",
    "Кабели и переходники",
    "Вилки",
    "Гильзы",
    "Кабели провода",
    "Распределительные коробки",
  ].map(normalizeSpecLabel),
);
export const requiresCategoryContext = (name: string) => ambiguous.has(normalizeSpecLabel(name));

/** Resolve recognition hints separately from the canonical name stored on a listing. */
export function catalogCategoryHint(hint: string) {
  if (/[›>]/u.test(hint)) return byPath.get(pathKey(hint)) ?? null;
  const names = byName.get(normalizeSpecLabel(hint));
  return names?.length === 1 ? names[0] : null;
}

// A recognised product type (e.g. a floor drain) can support a canonical leaf
// even when the model has not spelled out the entire marketplace category.
function compatibleHint(leaf: DraftCategory, title: string, type: string, hint: string) {
  if (!hint.trim()) return true;
  const exact = catalogCategoryHint(hint);
  if (exact) return exact.id === leaf.id;
  const hintTerms = categoryTerms(hint);
  if (!hintTerms.length) return false;
  const productTerms = new Set(categoryTerms(title + " " + type));
  const knownTerms = new Set([...productTerms, ...categoryTerms(leaf.path)]);
  return (
    hintTerms.some((term) => productTerms.has(term)) &&
    hintTerms.every((term) => knownTerms.has(term))
  );
}

// Require both an independent type and an unambiguous product title.
// Leaf IDs and names must still agree with the bundled tree.
const families = [
  [
    "Комбинированный ключ",
    /^комбинированный (?:рожковый|накидной) ключ(?: |$)/u,
    3918,
    "Рожковые и накидные ключи",
  ],
  [
    "Сифон",
    /^сифон(?:ы)? (?:для )?(?:ванн|раковин|душев|мойк|умывальник)/u,
    3946,
    "Сифоны, трапы, донные клапаны",
  ],
  [
    "Бита",
    /^бита (?:насадка|двусторонн|[0-9]+[хx×][0-9]+ *мм|ph[0-9]|pz[0-9]|torx)/u,
    3903,
    "Биты",
  ],
  ["Сверло", /^сверло по (?:бетону|металлу|кафел|дереву|стеклу|керамике)/u, 3905, "Сверла"],
] as const;

type CatalogFamily = [RegExp, RegExp, number, string];

// A precise product name can identify a leaf even before a type has been
// entered. An existing type must still agree. Accessories need their own leaf.
const explicitFamilies: CatalogFamily[] = [
  [
    /^(?:очки защитные|защитные очки)(?: строительные| рабочие| для работы| [a-z0-9-]{3,20})$/u,
    /^(?:очки защитные|защитные очки|очки для защиты глаз)$/u,
    4574,
    "Каски, очки, респираторы",
  ],
  [
    /^душ шланг (?:гелевый|стандарт|360)(?: |$)(?!.*(?:гигиенич|лейк|держател|набор|комплект))/u,
    /^(?:душевой шланг|шланг(?: для душа)?|душ шланг)$/u,
    3949,
    "Комплектующие для смесителей",
  ],
  [
    /^(?:led лампочка|светодиодная лампочка|лампочка led) [1-9]\d{0,2} ?(?:вт|w) [еe](?:14|27|40)(?: |$)(?!.*(?:умн|смарт|smart|wi-?fi|zigbee|авто))/u,
    /^(?:светодиодная |led )?ламп(?:а|очка)$/u,
    4032,
    "Лампочки",
  ],
  [
    /^(?:силовой удлинитель|удлинитель силовой)(?: на катушке)? [1-9]\d{0,2} ?м(?: |$)(?!.*(?:фильтр|комплект|адаптер))/u,
    /^(?:(?:силовой|электрический|сетевой) )?удлинитель(?: силовой| на катушке)?$/u,
    3888,
    "Удлинители",
  ],
  [
    /^(?:смеситель для (?:ванн(?:ы|ой)|душа|кухни|раковины|мойки|умывальника)|кухонный смеситель)(?: |$)(?!.*(?:запчаст|ремкомплект|картридж|запасн|адаптер))/u,
    /^(?:кухонный |однорычажный |двухвентильный )?смеситель(?: для (?:ванн(?:ы|ой)|душа|кухни|раковины|мойки|умывальника))?$/u,
    3944,
    "Смесители",
  ],
  [
    /^(?:рулетка (?:строительная|измерительная)|строительная рулетка)(?: |$)(?!.*(?:чехол|футляр|лазерн))/u,
    /^(?:строительная |измерительная )?рулетка(?: строительная| измерительная)?$/u,
    3926,
    "Рулетки",
  ],
  [
    /^(?:шпатель (?:фасадный|малярный|зубчатый)|(?:резиновый|фасадный|малярный|зубчатый) шпатель)(?: |$)(?!.*(?:кухонн|кондитер|медицин|косметич))/u,
    /^(?:резиновый |фасадный |малярный |зубчатый )?шпатель(?: малярный| фасадный| зубчатый)?$/u,
    3923,
    "Шпатели",
  ],
  [
    /^(?:стамеска (?:столярная|по дереву)|столярная стамеска)(?: |$)/u,
    /^(?:столярная )?стамеска(?: столярная| по дереву)?$/u,
    3921,
    "Стамески",
  ],
  [
    /^(?:уровень строительный|строительный уровень)(?: |$)/u,
    /^(?:строительный )?уровень(?: строительный)?$/u,
    3927,
    "Строительные уровни",
  ],
  [
    /^(?:мультиметр|индикаторная отвертка|тестер напряжения|индикатор напряжения)(?: |$)(?!.*(?:чехол|щуп|держатель|запчаст))/u,
    /^(?:мультиметр|индикаторная отвертка|отвертка-индикатор|тестер напряжения|индикатор напряжения)$/u,
    4563,
    "Мультиметры и электрические тестеры",
  ],
  [
    /^(?:перчатки|рукавицы) (?:рабочие|строительные|защитные|сварочные)(?: |$)/u,
    /^(?:рабочие |строительные |защитные |сварочные )?(?:перчатки|рукавицы)(?: рабочие| строительные| защитные| сварочные)?$/u,
    4575,
    "Перчатки и рукавицы",
  ],
  [
    /^(?:(?:универсальный )?силикон(?:овый)? герметик|герметик (?:акриловый|силиконовый|полиуретановый))(?: |$)(?!.*(?:авто|двигател|шин |пистолет|удалител|очистител))/u,
    /^(?:силиконовый |акриловый |полиуретановый )?герметик$/u,
    4572,
    "Герметики и клеи",
  ],
  [
    /^холодная сварка (?:клей|эпоксидная)(?: |$)/u,
    /^(?:холодная сварка|(?:эпоксидный )?клей)$/u,
    4572,
    "Герметики и клеи",
  ],
  [
    /^(?:насос циркуляционный|циркуляционный насос)(?: |$)(?!.*(?:авто|двигател|масл|топлив|посудомоеч|стиральн|ремкомплект))/u,
    /^(?:насос циркуляционный|циркуляционный насос|водяной насос)$/u,
    3931,
    "Водяные насосы",
  ],
  [
    /^(?:длинногубцы|тонкогубцы)(?:\(| |$)/u,
    /^(?:длинногубцы|тонкогубцы|плоскогубцы с удлиненными губками)$/u,
    3919,
    "Плоскогубцы и пассатижи",
  ],
  [
    /^(?:(?:силовой|электрический|установочный|монтажный) (?:кабель|провод)|(?:кабель|провод) (?:силовой|электрический|установочный|монтажный|ввг(?:[- ]?нг)?|апунп|пвс|шввп|нум|nym))(?: |$)(?!.*(?:удлинител|наконечник|гильз|скоб|крепеж|переходник))/u,
    /^(?:(?:силовой|электрический|установочный|монтажный) )?(?:кабель|провод)(?: (?:силовой|электрический|установочный|монтажный))?$/u,
    4555,
    "Кабели провода",
  ],
  [
    /^(?:крепеж|скоба|клипса|зажим|держатель) (?:для )?(?:электрического кабеля|кабеля|электропроводки)(?: |$)/u,
    /^(?:крепеж|скоба|клипса|зажим|держатель)(?: (?:для )?(?:электрического кабеля|кабеля|электропроводки))?$/u,
    4556,
    "Крепёж для кабеля",
  ],
  [
    /^подрозетник(?: |$)/u,
    /^(?:подрозетник|установочная коробка|коробка для розетки)$/u,
    4557,
    "Подрозетники",
  ],
  [
    /^(?:(?:электрическая распределительная коробка|распределительная электрическая коробка)|(?:коробка распределительная|распределительная коробка) (?:для электропроводки|электрическая))(?: |$)/u,
    /^(?:электрическая )?распределительная коробка(?: для электропроводки)?$/u,
    4558,
    "Распределительные коробки",
  ],
  [
    /^(?:гильза (?:для соединения )?(?:электропроводов|проводов|электрического кабеля|кабеля)|(?:кабельная|электромонтажная) гильза)(?: |$)/u,
    /^(?:(?:соединительная|кабельная|электромонтажная) )?гильза(?: (?:для )?(?:проводов|электропроводов|кабеля))?$/u,
    4559,
    "Гильзы",
  ],
  [
    /^(?:лазерный нивелир|нивелир лазерный)(?: |$)/u,
    /^(?:лазерный (?:уровень|нивелир)|нивелир лазерный)$/u,
    3927,
    "Строительные уровни",
  ],
  [
    /^унитаз (?:литой|напольный|подвесной|компакт|\d{3,})(?: |$)/u,
    /^(?:(?:напольный|подвесной) )?унитаз$/u,
    3951,
    "Унитазы и инсталляции",
  ],
  [
    /^тропически{1,2}й душ(?: |$)(?!.*(?:лейк|шланг|держател|стойк|креплен|насадк))/u,
    /^(?:(?:тропический )?душ|душевая система)$/u,
    3950,
    "Души и душевые кабины",
  ],
  [
    /^(?:мыльница(?!.*(?:фото|камер|цифров))|дозатор (?:для )?жидкого мыла)(?: |$)/u,
    /^(?:мыльница|дозатор(?: (?:для )?жидкого мыла)?)$/u,
    3998,
    "Мыльницы, стаканы и дозаторы",
  ],
  [
    /^(?:(?:колечко )?полотенцедержатель|держатель (?:для )?туалетной бумаги)(?: |$)/u,
    /^(?:полотенцедержатель|держатель(?: (?:для )?(?:полотенец|туалетной бумаги))?)$/u,
    3997,
    "Держатели и крючки",
  ],
  [
    /^(?:картридж для смесителя|(?:ручка|гайка|переключатель) (?:тропического )?смесителя|(?:гибкий |цветной )?гусак (?:смесителя|(?:[а-я]+ ){0,2}на смеситель)|джойстик (?:латунь|пластик) на смеситель)(?: |$)/u,
    /^(?:картридж|ручка|гайка|переключатель|гусак|излив|джойстик)(?: (?:для )?смесителя)?$/u,
    3949,
    "Комплектующие для смесителей",
  ],
  [
    /^(?:душевая лейка|лейка (?:(?:для )?(?:(?:верхнего|летнего|тропического) )?душа|(?:комплект )?тропическая))(?: |$)/u,
    /^(?:душевая )?лейка(?: (?:для )?(?:(?:верхнего|летнего|тропического) )?душа)?$/u,
    3948,
    "Лейки для душа",
  ],
  [
    /^(?:накопительный водонагреватель|водонагреватель накопительный)(?: |$)/u,
    /^(?:накопительный )?водонагреватель$/u,
    3018,
    "Накопительные водонагреватели",
  ],
  [
    /^(?:проточный водонагреватель|водонагреватель проточный)(?: |$)/u,
    /^(?:проточный )?водонагреватель$/u,
    3019,
    "Проточные водонагреватели",
  ],
  [
    /^радиатор (?:отопления|биметаллический)(?: |$)(?!.*(?:авто|машин|двигател))/u,
    /^(?:биметаллический )?радиатор(?: отопления)?$/u,
    3936,
    "Радиаторы отопления",
  ],
  [
    /^(?:электрический обогреватель|обогреватель электрический|электрообогреватель)(?: |$)(?!.*(?:газов|керосин|дров))/u,
    /^(?:электрический обогреватель|обогреватель электрический|электрообогреватель|обогреватель)$/u,
    3031,
    "Электрообогреватели",
  ],
  [
    /^трап (?:металлический квадрат \d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2} (?:скрытый клик-клак|пластик|с обратным клапаном)|(?:горизонтальный )?т[ао][- ]\d{4} (?:пластик )?(?:орио|orio|ани ?пласт))(?: |$)/u,
    /^(?:(?:душевой|напольный|канализационный|горизонтальный|вертикальный) )?трап$/u,
    3946,
    "Сифоны, трапы, донные клапаны",
  ],
  [
    /^(?:сифон (?:(?:двойной )?бутылочный|евро мойки|полуавтомат ванна|прямой для мойки)|(?:мини)?сифон [а-яa-z]{1,2}[- ]\d{3,5} (?:орио|orio|ани ?пласт))(?: |$)/u,
    /^(?:двойной )?(?:(?:бутылочный|гофрированный) )?(?:мини)?сифон(?: для стиральной машины)?$/u,
    3946,
    "Сифоны, трапы, донные клапаны",
  ],
];

function explicitCategory(title: string, type: string) {
  // undefined allows the generic matcher to try. A conflicting type must
  // instead stop here so a common word cannot silently reverse the match.
  const match = explicitFamilies.find(([pattern]) => pattern.test(title));
  if (!match) return undefined;
  if (
    title.length > 250 ||
    /[<>]|\s\+|\+\s|https?:|(?:^| )(?:или|аналог|совместим)(?: |$)/u.test(title)
  )
    return null;
  const normalizedType = type.trim().toLowerCase().replace(/ё/g, "е");
  if (normalizedType && !match[1].test(normalizedType)) return null;
  return catalogCategory(match[3], match[2]);
}

const sewerContext = /(?:^|[^а-я])(?:канал\.|канализац[а-я]+)(?![а-я])/u;
function sewerPart(value: string) {
  const part = value.match(
    /^(?:канал\.\s*|канализационн[а-я]+\s+)?(?:(?:радиальный|универсальный|наружный|внутренний|редукционный|трубный) )?(труба|тройник|крестовина|муфта|заглушка|ревизия|переходник|переход|полуотвод|отвод)(?![а-я])/u,
  )?.[1];
  if (part === "переходник") return "переход";
  return part === "полуотвод" ? "отвод" : part;
}

// The public storefront uses leaf 3946 for explicitly sewer-system fittings
// and pipes, including real drain couplers, crosses, plugs and elbows:
// https://mmarket.kg/product/mufta-kanalizatsionnaia-remontnaia-tebo-110/
// https://mmarket.kg/product/truba-kanalizatsionnaia-tebo-40-x-750-mm/
// https://mmarket.kg/product/krestovina-kanalizatsionnaia-tebo-50-50-50-x-875/
// https://mmarket.kg/product/otvod-kanalizatsionnyi-universalnyi-s-vykhodom-tebo-110-50-x-875-tyl/
// No general pipe fittings rule: published PPR tees appear under multiple leaves.
function sewerCategory(title: string, type: string, hint = "") {
  const part = sewerPart(title);
  if (!part || !sewerContext.test(title)) return undefined;
  const kind = type.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
  if (
    sewerPart(kind) !== part ||
    (!sewerContext.test(kind) && title.startsWith("канал.")) ||
    /(?:вентиляц|воздуховод|электрическ|кабел|музыкальн|газов)/u.test(title + " " + kind) ||
    /[<>]|https?:|(?:^| )(?:или|аналог|совместим)(?: |$)/u.test(title)
  )
    return null;
  const leaf = catalogCategory("Сифоны, трапы, донные клапаны", 3946);
  const evidence = hint.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
  const exact = catalogCategoryHint(hint);
  if (exact) return exact.id === leaf?.id ? leaf : null;
  return !evidence ||
    sewerPart(evidence) === part ||
    /^(?:сантехника|(?:канализационн[а-я]+|трубн[а-я]+|пластиков[а-я]+) фитинг[иа]?|фитинг[иа]?(?: для труб)?|трубы и фитинги|(?:трубопроводная|сантехническая) арматура)$/u.test(
      evidence,
    )
    ? leaf
    : null;
}

// Local template names are often shared between industries. Require the title
// and a compatible type for these leaves.
const catalogFamilies: CatalogFamily[] = [
  [
    /^(?:заливной|сливной) шланг(?: на стиралку| для стиральной машины)/u,
    /шланг/u,
    3087,
    "Аксессуары и расходники для стиральных и сушильных машин",
  ],
  [
    /^антивибрационная подставка для стиральной машины(?: |$)/u,
    /подставка для стиральной машины/u,
    3087,
    "Аксессуары и расходники для стиральных и сушильных машин",
  ],
  [/^плоскогу(?:[бп]цы|псы)(?: |$)/u, /плоскогу/u, 3919, "Плоскогубцы и пассатижи"],
  [/^канал\. сифон/u, /сифон/u, 3946, "Сифоны, трапы, донные клапаны"],
  [/^пробка для ванны/u, /пробк/u, 3947, "Комплектующие для ванн"],
  [
    /^(?:эксцентрик смесителя|двойное креп\. под смеситель)/u,
    /эксцентрик|креплени/u,
    3949,
    "Комплектующие для смесителей",
  ],
  [/^набор коронок по дереву/u, /коронок/u, 3906, "Коронки"],
  [/^(?:бита (?:магнитная|с ограничителем)|набор кованые биты)/u, /бит/u, 3903, "Биты"],
  [/^(?:сверло спиральное|набор сверл)/u, /сверл/u, 3905, "Сверла"],
  [
    /^(?:линейка строительная|угольник столярный)/u,
    /линейк|угольник/u,
    3929,
    "Линейки и угольники",
  ],
  [/^эмаль .*пф-115/u, /эмаль/u, 3939, "Строительные эмали"],
  [/^ведро(?: |$)/u, /ведро/u, 4082, "Тазы и ведра"],
  [/^фонарь налобный/u, /фонарь/u, 4273, "Фонари"],
  [/^очиститель карбюратора/u, /очистител/u, 2952, "Автохимия"],
  [/^тряпка для авто/u, /тряпк|салфетк/u, 4550, "Щетки, губки и салфетки для автомобиля"],
  [
    /^(?:вентиль баллон(?:а)? [вк]б2|насадка на газ баллон)/u,
    /вентиль|насадк/u,
    3935,
    "Газовые баллоны и комплектующие",
  ],
  [/^утеплитель для труб(?: |$)/u, /теплоизоляци|утеплитель/u, 3940, "Изоляционные материалы"],
  [/^вилка(?: |$)/u, /электрическ.*вилк/u, 3890, "Вилки"],
  [/^удлинитель(?: |$)/u, /электрическ.*удлинител/u, 3888, "Удлинители"],
  [/^тройник для розетки(?: |$)/u, /разветвител|тройник/u, 3887, "Тройники"],
  [/^переходник (?:универсальный )?для розетки/u, /переходник/u, 3889, "Электрические переходники"],
  [/^(?:алмазная коронка(?: |$)|коронка алмазная по керамике)/u, /коронк/u, 3906, "Коронки"],
  [/^насадка[- ]миксер(?: |$)/u, /насадк/u, 3913, "Насадки для электроинструмента"],
  [
    /^уровень (?:[0-9]+ *(?:мм|см)|лазерный|строительный)/u,
    /уровень/u,
    3927,
    "Строительные уровни",
  ],
  [/^болгарка(?: |$)/u, /болгарк|угловая шлифовальная/u, 3894, "Электрические шлифовальные машины"],
  [/^газ(?:овый)? баллон композитный(?: |$)/u, /баллон/u, 3935, "Газовые баллоны и комплектующие"],
  [/^обратный клапан для насоса(?: |$)/u, /клапан/u, 3932, "Аксессуары для насосов"],
  [/^насос автомат для горяч\/холод воды/u, /насос/u, 3931, "Водяные насосы"],
  [/^набор торцевых головок(?: |$)/u, /головок/u, 3914, "Торцевые головки"],
  [/^ножовка по дереву(?: |$)/u, /ножовк/u, 3922, "Ручные ножовки"],
  [/^молоток(?: |-|$)/u, /молоток/u, 3917, "Молотки и кувалды"],
  [/^набор бит(?: |$)/u, /набор бит/u, 3903, "Биты"],
  [/^шестигранник набор(?: |$)/u, /шестигран/u, 3920, "Шестигранные ключи"],
];

// An existing ID proves that a leaf exists, not that it fits this listing.
// Check even manually imported legacy IDs, without rewriting the saved choice.
const waterMeter =
  /^(?:сч[её]тчик(?:и)? (?:расхода )?(?:(?:горячей|холодной|питьевой) )?воды|водосч[её]тчик|водомер|water meter)(?=$|[^\p{L}])/iu;
export function categoryConflictsWithProduct(leaf: DraftCategory, title: string, type: string) {
  if (leaf.id !== 3928 && leaf.id !== 3272) return false;
  return [title, type].some((value) => waterMeter.test(value.trim().replace(/\s+/gu, " ")));
}

export function localCatalogCategory(title: string, type: string) {
  const normalized = title.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
  const sewer = sewerCategory(normalized, type);
  if (sewer !== undefined) return sewer;
  const explicit = explicitCategory(normalized, type);
  if (explicit !== undefined) return explicit;
  const match = catalogFamilies.find(
    ([pattern, kind]) => pattern.test(normalized) && kind.test(type.toLowerCase()),
  );
  return match ? catalogCategory(match[3], match[2]) : null;
}

// Compare complete leaf names, not individual comma fragments such as "маски" in diving equipment.
// A broad family word (e.g. a cosmetic mask) must not match unrelated protective equipment.
const indexed = new Map<string, Array<{ c: DraftCategory; terms: string[] }>>();
for (const c of draftCategories) {
  // Cross-department names require precise contextual rules above.
  if (
    requiresCategoryContext(c.name) ||
    [4555, 4556, 4557, 4558, 4559, 4563, 4567, 4572, 4575].includes(c.id)
  )
    continue;
  const terms = categoryTerms(c.name);
  if (!terms.length) continue;
  const group = indexed.get(terms[0]) ?? [];
  group.push({ c, terms });
  indexed.set(terms[0], group);
}
export function proposeCatalogCategory(title: string, type: string, hint: string) {
  const titleKeys = new Set(categoryTerms(title));
  const exactHint = catalogCategoryHint(hint);
  const hintName = exactHint?.name ?? hint;
  const seen = new Set(categoryTerms(type + " " + hintName));
  const text = title.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
  const supported = (leaf: DraftCategory | null) =>
    leaf && compatibleHint(leaf, title, type, hint) ? leaf : null;
  const sewer = sewerCategory(text, type, hint);
  if (sewer !== undefined) return sewer;
  if (
    /^(?:пена клей|клей-пена) [а-яa-z0-9-]+$/u.test(text) &&
    /^(?:пена|клей-пена)$/iu.test(type.trim()) &&
    /^клей-пена$/iu.test(hint.trim())
  )
    return catalogCategory("Герметики и клеи", 4572);
  // Short-form PP drain pipe: require all three signals, including the
  // diameter/length series. Never route a pressure pipe or a generic "ПП".
  // https://mmarket.kg/product/truba-kanalizatsionnaia-naruzhnaia-tebo-pp-rastrubnaia-s-koltsom-110-kh-500-mm-stenka-34/
  if (
    /^пп-труба (?:50|75|110|160)\/(?:250|500|1000|2000|3000) \((?:оранж|оранжевый|сер|серый)\)(?: [а-яa-z]{3,24})?$/u.test(
      text,
    ) &&
    !/(?:кабел|вентиляц|напор|водопровод|ппр|ppr|газ|электр)/u.test(text) &&
    /^полипропиленовая труба$/iu.test(type.trim()) &&
    /^(?:канализационн(?:ая|ые) )?труб[аы]$/iu.test(hint.trim())
  )
    return catalogCategory("Сифоны, трапы, донные клапаны", 3946);
  // Short titles such as "Индикатор" and "Перчатки" cross departments.
  // Require a precise, independently observed use before resolving them.
  if (
    /^индикатор [a-zа-я]+-?\d{3,}(?: |$)/u.test(text) &&
    /^индикатор(?: напряжения)?$/iu.test(type.trim()) &&
    /^индикатор напряжения$/iu.test(hint.trim())
  )
    return catalogCategory("Мультиметры и электрические тестеры", 4563);
  if (
    /^перчатк[аи] /u.test(text) &&
    !/медицин|бокс|спорт|садов|хозяйств|зимн/u.test(text) &&
    /^перчатк[аи]$/iu.test(type.trim()) &&
    /^(?:рабочие перчатки|перчатки рабочие)$/iu.test(hint.trim())
  )
    return catalogCategory("Перчатки и рукавицы", 4575);
  // MMarket sells inline ball valves under this leaf, including threaded
  // valves. Require a plumbing connection and the recognized valve type.
  // https://mmarket.kg/product/kran-sharovoi-s-termometrom-priamoi-tebo-vnnar-1-chernaia-babochka/
  if (
    /^кран (?:разъем \d{1,3} \(американка\)|(?:кредит|шаровой|шаровый|водопроводный) \d{1,3}[мп]\/\d{1,3}[мп](?: оригинал| эконом)?)$/u.test(
      text,
    ) &&
    /^кран$/iu.test(type.trim()) &&
    /^(?:шаров[оы]й кран|кран шаров[оы]й)$/iu.test(hint.trim())
  )
    return catalogCategory("Комплектующие для смесителей", 3949);
  const explicit = explicitCategory(text, type);
  // A bare "клей" is also a stationery leaf. A specific construction
  // adhesive in the title and product type takes precedence over that word.
  if (explicit?.id === 4572 && /^холодная сварка /u.test(text) && /^клей$/iu.test(hint.trim()))
    return explicit;
  if (explicit !== undefined) return supported(explicit);
  // Published mounting foam in this channel uses the insulation-material leaf.
  // Examples: Strong Fix A1 and Maximum 2в1 (public MMarket product pages).
  if (
    /^(?:пена монтажная|монтажная пена)(?: |$)/u.test(text) &&
    !/(?:очистител|пистолет|насадк|клей)/u.test(text) &&
    /^(?:монтажная пена|пена монтажная)$/iu.test(type.trim()) &&
    (/^(?:монтажная пена|пена монтажная)$/iu.test(hint.trim()) || exactHint?.id === 3940)
  )
    return catalogCategory("Изоляционные материалы", 3940);
  if (
    /^нож (?:выдвижной|канцелярский)(?: |$)/u.test(text) &&
    /^(?:нож выдвижной|выдвижной нож|канцелярский нож)$/iu.test(type.trim()) &&
    (/^канцелярский нож$/iu.test(hint.trim()) || exactHint?.id === 3211)
  )
    return catalogCategory("Канцелярские ножницы и ножи", 3211);
  // The public storefront classifies electrical insulating tape in this leaf.
  // The name and independent type/hint must agree; ordinary adhesive tape is excluded.
  if (
    /^(?:изолента|тканевая изолента|электрическая лента пвх|изоляционная лента|лента изоляционная|изолированная (?:черная|белая|синяя|красная|зеленая) лента)(?: |$)/u.test(
      text.trim(),
    ) &&
    /^(?:(?:тканевая )?изолента(?: пвх)?|изоляционная лента)$/iu.test(type.trim()) &&
    (/^(?:изолента|изоляционная лента)$/iu.test(hint.trim()) || exactHint?.id === 3940)
  )
    return catalogCategory("Изоляционные материалы", 3940);
  // A numbered generic leika may be for a shower or a garden. The photo
  // suggestion must identify the shower family before choosing its leaf.
  if (
    /^лейка (?:\d+|(?:люкс|стандарт) \d+|hs-\d+)$/u.test(text.trim().replace(/\s+/gu, " ")) &&
    /^(?:лейка|душевая лейка|(?:ручная )?лейка для душа)$/iu.test(type.trim()) &&
    (/^(?:душевая лейка|душевые лейки|лейка для душа)$/iu.test(hint.trim()) ||
      exactHint?.id === 3948)
  )
    return catalogCategory("Лейки для душа", 3948);
  for (const [kind, pattern, id, leaf] of families) {
    if (normalizeSpecLabel(type) === normalizeSpecLabel(kind) && pattern.test(text.trim()))
      return supported(catalogCategory(leaf, id));
  }
  // These are the same title-and-type rules used during initial local preparation.
  // Unlike a generic accessory name, a precise local family identifies its own leaf.
  const local = localCatalogCategory(title, type);
  if (local) return supported(local);
  // An accessory often names the parent device more precisely than itself.
  if (/^(?:креплени|подставк|антивибрационн|чехол|запчаст|ремкомплект|насадк)/u.test(text.trim()))
    return null;
  const evidence = (type + " " + hint).toLowerCase().replace(/ё/g, "е");
  if (
    /(?:^|[^а-я])т[еэ]н(?:[^а-я]|$)/u.test(text) &&
    /водонагревател/u.test(text) &&
    /т[еэ]н|нагревательн/u.test(evidence)
  ) {
    return supported(catalogCategory("Аксессуары и расходники для водонагревателей"));
  }
  if (titleKeys.has("маск") && !/космет|кожи лица|для лица/u.test(text)) return null;
  const typeKeys = categoryTerms(type);
  const primary = [type, hintName]
    .map((s) => categoryTerms(s.split(/\s+для\s+/iu)[0])[0])
    .filter(Boolean);
  // Every accepted leaf must have all of its terms in `seen`. Its first
  // term therefore identifies a complete, much smaller candidate set.
  const candidates = [...seen].flatMap((term) => indexed.get(term) ?? []);
  const matches = candidates.filter(({ terms, c }) => {
    // The generic “tools” leaf is automotive. A ruler is not an auto part.
    if (c.id === 2941 && !/(?:автомобил|автосервис|автоинструмент|для авто(?: |$))/u.test(text))
      return false;
    if (exactHint && exactHint.id !== c.id) return false;
    if (categoryConflictsWithProduct(c, title, type)) return false;
    if (/^(?:аксессуары|расходники|комплектующие|запчасти) /iu.test(c.name)) return false;
    if (c.id === 3903 || (c.id === 3904 && !/бур по (?:бетону|камню|кирпичу)/u.test(text)))
      return false;
    if (!terms.length || !terms.every((t) => seen.has(t)) || !terms.some((t) => titleKeys.has(t)))
      return false;
    if (typeKeys.length && !terms.some((t) => typeKeys.includes(t))) return false;
    if (terms.length === 1 && !primary.includes(terms[0])) return false;
    if (terms.every((t) => titleKeys.has(t))) return true;
    // A more specific independent type may supply the missing modifier.
    // An exact category hint alone cannot turn a ball valve into a water-heating tap.
    return (
      terms.length > 1 &&
      titleKeys.has(terms[terms.length - 1]) &&
      terms.every((t) => typeKeys.includes(t))
    );
  });
  return matches.length === 1 ? matches[0].c : null;
}
