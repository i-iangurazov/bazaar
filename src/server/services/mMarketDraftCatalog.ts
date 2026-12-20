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
for (const row of draftCategories) {
  const key = normalizeSpecLabel(row.name);
  byName.set(key, [...(byName.get(key) ?? []), row]);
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
  ].map(normalizeSpecLabel),
);
export const requiresCategoryContext = (name: string) => ambiguous.has(normalizeSpecLabel(name));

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
  const normalizedType = type.trim().toLowerCase();
  if (normalizedType && !match[1].test(normalizedType)) return null;
  return catalogCategory(match[3], match[2]);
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

export function localCatalogCategory(title: string, type: string) {
  const normalized = title.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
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
  if (requiresCategoryContext(c.name)) continue;
  const terms = categoryTerms(c.name);
  if (!terms.length) continue;
  const group = indexed.get(terms[0]) ?? [];
  group.push({ c, terms });
  indexed.set(terms[0], group);
}
export function proposeCatalogCategory(title: string, type: string, hint: string) {
  const titleKeys = new Set(categoryTerms(title));
  const seen = new Set(categoryTerms(type + " " + hint));
  const text = title.toLowerCase().replace(/ё/g, "е");
  const explicit = explicitCategory(text.trim().replace(/\s+/gu, " "), type);
  if (explicit !== undefined) return !hint || hint === explicit?.name ? explicit : null;
  // The public storefront classifies electrical insulating tape in this leaf.
  // The name and independent type/hint must agree; ordinary adhesive tape is excluded.
  if (
    /^(?:изолента|изоляционная лента|лента изоляционная|изолированная (?:черная|белая|синяя|красная|зеленая) лента)(?: |$)/u.test(
      text.trim(),
    ) &&
    /^(?:изолента|изоляционная лента)$/iu.test(type.trim()) &&
    /^(?:изолента|изоляционная лента)$/iu.test(hint.trim())
  )
    return catalogCategory("Изоляционные материалы", 3940);
  // A numbered generic leika may be for a shower or a garden. The photo
  // suggestion must identify the shower family before choosing its leaf.
  if (
    /^лейка (?:\d+|(?:люкс|стандарт) \d+|hs-\d+)$/u.test(text.trim().replace(/\s+/gu, " ")) &&
    /^(?:лейка|душевая лейка|(?:ручная )?лейка для душа)$/iu.test(type.trim()) &&
    /^(?:душевая лейка|душевые лейки|лейка для душа)$/iu.test(hint.trim())
  )
    return catalogCategory("Лейки для душа", 3948);
  for (const [kind, pattern, id, leaf] of families) {
    if (normalizeSpecLabel(type) === normalizeSpecLabel(kind) && pattern.test(text.trim()))
      return catalogCategory(leaf, id);
  }
  // An accessory often names the parent device more precisely than itself.
  if (/^(?:креплени|подставк|антивибрационн|чехол|запчаст|ремкомплект|насадк)/u.test(text.trim()))
    return null;
  const evidence = (type + " " + hint).toLowerCase().replace(/ё/g, "е");
  if (
    /(?:^|[^а-я])т[еэ]н(?:[^а-я]|$)/u.test(text) &&
    /водонагревател/u.test(text) &&
    /т[еэ]н|нагревательн/u.test(evidence)
  ) {
    return catalogCategory("Аксессуары и расходники для водонагревателей");
  }
  if (titleKeys.has("маск") && !/космет|кожи лица|для лица/u.test(text)) return null;
  const typeKeys = categoryTerms(type);
  const primary = [type, hint]
    .map((s) => categoryTerms(s.split(/\s+для\s+/iu)[0])[0])
    .filter(Boolean);
  // Every accepted leaf must have all of its terms in `seen`. Its first
  // term therefore identifies a complete, much smaller candidate set.
  const candidates = [...seen].flatMap((term) => indexed.get(term) ?? []);
  const matches = candidates.filter(({ terms, c }) => {
    if (/^(?:аксессуары|расходники|комплектующие|запчасти) /iu.test(c.name)) return false;
    if (c.id === 3903 || (c.id === 3904 && !/бур по (?:бетону|камню|кирпичу)/u.test(text)))
      return false;
    if (!terms.length || !terms.every((t) => seen.has(t)) || !terms.some((t) => titleKeys.has(t)))
      return false;
    if (terms.length === 1 && !primary.includes(terms[0])) return false;
    if (terms.every((t) => titleKeys.has(t))) return true;
    // A more specific type may supply the missing modifier, never a shared adjective alone.
    return (
      terms.length > 1 &&
      titleKeys.has(terms[terms.length - 1]) &&
      (normalizeSpecLabel(c.name) === normalizeSpecLabel(hint) ||
        terms.every((t) => typeKeys.includes(t)))
    );
  });
  return matches.length === 1 ? matches[0].c : null;
}
