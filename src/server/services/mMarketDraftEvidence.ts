import { z } from "zod";
import {
  MMARKET_MIN_DESCRIPTION_LEN,
  draftContent,
  draftReview,
  manufacturerInput,
  type DraftReview,
} from "@/lib/mMarketDraft";
import { normalizeSpecLabel } from "./mMarketCatalogFields";

export const draftObservation = draftContent
  .extend({
    label: z.string().trim().max(1800),
    brand: z.string().trim().max(250),
    makerSource: z.string().trim().max(500),
    rating: z.string().trim().max(250),
  })
  .strict();

type Observation = z.infer<typeof draftObservation>;
const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[‐‑–—]/g, "-");
const redact = (v: string) =>
  /^(?:unknown|null|n\/a|неизвестно|нет данных|не указан[ао]?|[-—])$|https?:\/\/|<[^>]*>/iu.test(v)
    ? ""
    : v;
export const categoryTerms = (phrase: string) =>
  (normalize(phrase).match(/[а-яa-z]{3,}/gu) ?? [])
    .filter(
      (w) =>
        ![
          "для",
          "под",
          "без",
          "при",
          "или",
          "комплектующие",
          "изделия",
          "прочее",
          "товары",
          "аксессуары",
          "запчасти",
        ].includes(w),
    )
    .map((w) =>
      w === "уровень"
        ? "уровн"
        : w.replace(/(?:ами|ями|ов|ев|ой|ая|ый|ые|ий|ого|яя|ую|[аяыиеуь])$/u, ""),
    )
    .filter((w) => w.length >= 3);
const overlaps = (a: string, b: string) =>
  categoryTerms(a).some((w) => categoryTerms(b).includes(w));

// Only choose an existing full template. A shared adjective or one ambiguous sibling isn't a match.
export function matchDraftCategory(name: string, type: string, hint: string, categories: string[]) {
  const keys = categoryTerms(name);
  const evidence = [...categoryTerms(type), ...categoryTerms(hint)];
  const matches = categories.filter((category) =>
    category.split(/[,;/]/).some((part) => {
      const words = categoryTerms(part);
      return (
        words.length > 0 && words.every((word) => keys.includes(word) && evidence.includes(word))
      );
    }),
  );
  if (matches.length === 1) return matches[0];
  const exact = matches.filter((c) => normalizeSpecLabel(c) === normalizeSpecLabel(hint));
  return exact.length === 1 ? exact[0] : "";
}

// Exact, leading technical term, with the conventional Russian abbreviation.
// Do not equate a generic heating element or an accessory with a tubular heater.
const tubularHeatingElement = (text: string) =>
  /^(?:тэн|трубчатый нагревательный элемент)(?![\p{L}\d])/u.test(normalize(text).trim());

// Compare only exact whole-token transliterations of single brands. Do not
// use visual lookalikes or fuzzy matching; those can conceal a different brand.
export const sameTransliteratedBrand = (a: string, b: string) => {
  const letters: Record<string, string> = {
    а: "a",
    б: "b",
    в: "v",
    г: "g",
    д: "d",
    е: "e",
    з: "z",
    и: "i",
    к: "k",
    л: "l",
    м: "m",
    н: "n",
    о: "o",
    п: "p",
    р: "r",
    с: "s",
    т: "t",
    у: "u",
    ф: "f",
  };
  const cyrillicToLatin = (text: string) => {
    const source = normalize(text).trim();
    if (!/^[а-я]{4,}$/u.test(source) || [...source].some((letter) => !letters[letter])) return "";
    return [...source].map((letter) => letters[letter]).join("");
  };
  const matches = (cyrillic: string, latin: string) => {
    const expected = normalize(latin).trim();
    return /^[a-z]{4,}$/u.test(expected) && cyrillicToLatin(cyrillic) === expected;
  };
  return matches(a, b) || matches(b, a);
};

// Expand short forms only when the initials are actually present in the title.
const sameType = (title: string, type: string) => {
  if (tubularHeatingElement(title) && tubularHeatingElement(type)) return true;
  const initials = categoryTerms(type)
    .map((w) => w[0])
    .join("");
  if (initials.length >= 3 && supported(title, initials)) return true;
  return overlaps(title, type);
};
const purpose = (text: string) =>
  normalize(text)
    .split(/(?:^|\s)для\s+/u)[1]
    ?.split(/[,;(]/)[0] ?? "";
const form = (text: string) =>
  normalize(text).match(
    /(?:^|\s)(налобн|ручн|настенн|напольн|потолочн|настольн|встраиваем|подвесн|проводн|беспроводн|накладн)[а-я]+/u,
  )?.[1];
const colorToken = (text: string) =>
  normalize(text).match(
    /(?:^|[^а-я])(красн|бел|черн|син|зелен|желт|розов|оранжев|сер|коричнев|фиолетов)(?:ая|ый|ий|яя|ое|ее|ые|ие|ого|ей|ой)(?![а-я])/u,
  )?.[1];

const modelKey = (v: string) =>
  normalize(v)
    .replace(/[\s-]/g, "")
    .replace(/[авекмнорстух]/gu, (c) => "abekmhopctyx"["авекмнорстух".indexOf(c)]);
const codeIn = (text: string) =>
  Array.from(
    normalize(text).matchAll(
      /(?<![\p{L}\d])[a-zа-я]{1,10}\d*[a-zа-я]*-?\d{2,}[a-zа-я\d]*(?:-[a-zа-я\d]+)*(?![\p{L}\d])/gu,
    ),
  )
    .map((m) => m[0].toUpperCase())
    .filter((s) => !/^(?:ГОСТ|DIN|IP|ISO|IEC|EN|DN|PN|R|M|М|Ф|Ø|AC|DC)-?\d/i.test(s));
const supported = (text: string, value: string) =>
  !!normalizeSpecLabel(value) &&
  (" " + normalize(text).replace(/[^\p{L}\d]+/gu, " ") + " ").includes(
    " " + normalize(value).replace(/[^\p{L}\d]+/gu, " ") + " ",
  );
const units: Record<string, string> = {
  a: "A",
  а: "A",
  ампер: "A",
  w: "W",
  вт: "W",
  v: "V",
  в: "V",
  mm: "mm",
  мм: "mm",
  квт: "kW",
  kw: "kW",
  ma: "mA",
  ма: "mA",
  л: "l",
  l: "l",
  см: "cm",
  cm: "cm",
};
const ratings = (text: string) => {
  const result = new Map<string, Set<number>>();
  const pattern =
    /(?<![\p{L}\d.,])(?:in\s*[:=]?\s*)?(\d+(?:[.,]\d+)?)\s*(ампер|квт|kw|mm|мм|вт|ma|ма|cm|см|[aаwвvлl])(?![\p{L}\d])/gu;
  for (const m of normalize(text).matchAll(pattern)) {
    const unit = units[m[2]];
    const values = result.get(unit) ?? new Set<number>();
    values.add(Number(m[1].replace(",", ".")));
    result.set(unit, values);
  }
  return result;
};

// DN identifies nominal bore, not a model, length or angle. Only the title may
// use a bare size and only in the conventional sewer-fitting name position.
function nominalDiameters(text: string, title = false) {
  const value = normalize(text).trim();
  const explicit = value.matchAll(
    /(?<![\p{L}\d-])dn\s*[:=-]?\s*([1-9]\d{0,3}(?:\s*[xх×/]\s*[1-9]\d{0,3}){0,2})(?![\p{L}\d]|[.,]\d|\s*[xх×/]\s*\d)/gu,
  );
  const sizes = Array.from(explicit, (match) => match[1]);
  if (title && !sizes.length) {
    const fitting = value.match(
      /^канал\.\s*(?:ревизия|муфта|заглушка|тройник|крестовина|переходник(?: короткий)?|полуотвод|(?:(?:радиальный|универсальный) )?отвод)\s+/u,
    );
    const diameter =
      fitting &&
      value
        .slice(fitting[0].length)
        .match(
          /^([1-9]\d{1,2}(?:\s*[xх×]\s*[1-9]\d{1,2}){0,2})(?=$|\s*\(|\s+\d{2,3}\s*(?:°|град)|\s+(?!град)\p{L}{3,})/u,
        );
    if (diameter) sizes.push(diameter[1]);
  }
  return new Set(sizes.flatMap((size) => size.split(/[xх×/]/u).map(Number)));
}

// Compact “3м” or “3m” is a cable-length marking on a network extension lead.
// Scope the check to this product family so a standalone brand such as 3M does not count.
const extensionLengths = (text: string) =>
  new Set(
    [...normalize(text).matchAll(/(?<![\p{L}\d.,])(\d+(?:[.,]\d+)?)\s*[мm](?![\p{L}\d])/gu)].map(
      (match) => Number(match[1].replace(",", ".")),
    ),
  );

// On protection devices, leakage, breaking and conditional currents aren't nominal amperage.
const nominalAmps = (label: string, model: string) => {
  const nominal = normalize(label).match(
    /(?:^|\s)in\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*[aа](?![\p{L}\d])/u,
  );
  if (nominal) return Number(nominal[1].replace(",", "."));
  if (!model || !/(?:i[δ∆]|i(?:nc|m)\s*=)/iu.test(label)) return;
  const split = normalize(label).split(normalize(model));
  const adjacent =
    split.length === 2 ? split[1].match(/^\s+(\d+(?:[.,]\d+)?)\s*[aа](?![\p{L}\d])/u) : null;
  if (adjacent) return Number(adjacent[1].replace(",", "."));
};
// The verb alone says nothing about the maker. Require a legal entity
// immediately after the manufacturing claim and its literal citation on the label.
function manufacturingClaim(label: string, citation: string) {
  const compact = (s: string) => s.trim().replace(/\s+/gu, " ");
  const quote = compact(citation);
  const entity = quote.match(
    /^изготовлено(?: и упаковано)?(?: в (?:РФ|России))?(?: предприятием)? ((?:АО|ОАО|ПАО|ЗАО|ООО|ОсОО) (?:«[^«»]{1,120}»|"[^"]{1,120}"|[\p{L}][\p{L}\d-]{1,119}))[.]?$/iu,
  )?.[1];
  if (!entity || !/\p{L}/u.test(entity.split(" ").slice(1).join(" "))) return "";
  const text = compact(label);
  const start = text.indexOf(quote);
  if (start < 0 || /(?:[\p{L}\d]|(?:^| )не )$/iu.test(text.slice(0, start))) return "";
  // Never accept a shortened citation that drops a name suffix or qualifier.
  const rest = text.slice(start + quote.length);
  if (rest && !/^[,.;|]/u.test(rest) && !(rest.startsWith(" ") && /[»"]$/u.test(entity))) return "";
  return entity;
}

const makerFrom = (text: string) => {
  const candidate =
    text
      .replace(/страна[\s-]+(?:изготовитель|производитель)/giu, "")
      .match(
        /(?:^|[^\p{L}])(?:изготовитель|производитель|manufacturer|manufactured by)(?:\s*[:：-]\s*|\s+)([^\n;,|]{2,150})/iu,
      )?.[1]
      ?.trim() ?? "";
  return /^(?:китай|россия|турция|кыргызстан|неизвестен|нет|бренд|страна|без бренда|china|russia|unknown|none|n\/a)$/iu.test(
    candidate,
  )
    ? ""
    : candidate;
};

export function possibleBrand(name: string) {
  // An uppercase suffix is a review hint only. Country names and standards are not manufacturers.
  const suffix =
    name
      .replace(/\s+(?:КИТАЙ|РОССИЯ|ТУРЦИЯ|КЫРГЫЗСТАН|CHINA|RUSSIA)$/u, "")
      .match(/(?:^|\s)([A-ZА-ЯЁ]{3,}(?: [A-ZА-ЯЁ]{3,}){0,2})$/u)?.[1] ?? "";
  return /^(?:IP|ГОСТ|DIN|ISO|LED|USB|IEC|EN|ППР|ПВХ|УЗО|ТЭН)$/u.test(suffix) ? "" : suffix;
}

// MMarket accepts a readable trade brand in its free-form producer field.
// A country, generic packaging phrase, standard or product type is not a brand.
function verifiedPhotoBrand(observation: Observation, label: string) {
  const { brand, manufacturer, makerSource, model, type, category } = observation;
  const key = normalize(brand)
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();
  if (
    !manufacturerInput.safeParse(brand).success ||
    !supported(label, brand) ||
    makerSource ||
    (manufacturer &&
      normalizeSpecLabel(manufacturer) !== normalizeSpecLabel(brand) &&
      !sameTransliteratedBrand(manufacturer, brand)) ||
    (model && modelKey(brand) === modelKey(model)) ||
    supported(type, brand) ||
    supported(category, brand) ||
    /^(?:made in .+|(?:p r c|prc|китай|china|россия|russia|турция|turkey|türkiye|кыргызстан|kyrgyzstan|казахстан|kazakhstan|узбекистан|uzbekistan|германия|germany|италия|italy|rf|рф|eu|сша|usa)|без бренда|no brand|unbranded|none|unknown|not specified|неизвестен|неизвестно|производитель|изготовитель|марка|бренд|brand|manufacturer|товар|изделие|factory|завод|original|оригинал|professional(?: tools)?|industrial(?: tools)?|tools|quality|top quality|super quality|standard|pro|universal|универсальный|модель|model|s2|cr v|crv|hss|abs|pp|pvc|пвх|ппр|[a-zа-я] \d+)$/iu.test(
      key,
    ) ||
    /^(?:ip|гост|din|iso|iec|en|eac|ce|ul|ccc|rohs|tuv|tüv|usb|led|smd|mpa|pn|dn)(?:\s*\d+.*)?$/iu.test(
      key,
    )
  )
    return "";
  return brand;
}

export function reconcileDraft(
  name: string,
  categories: string[],
  raw: Observation,
  hasPhoto: boolean,
) {
  const o = { ...raw };
  for (const key of Object.keys(o) as (keyof Observation)[]) o[key] = redact(o[key]);
  const label = hasPhoto ? o.label : name;
  const checks: DraftReview["checks"] = [];
  const add = (kind: DraftReview["checks"][number]["kind"], title: string, photo: string) => {
    if (checks.length < 12)
      checks.push({ kind, title: title.slice(0, 250), photo: photo.slice(0, 250) });
  };
  // A verb-led claim already requires a verbatim substring including quotation
  // marks. Token matching alone loses the closing quote before the next line.
  const claim = hasPhoto ? manufacturingClaim(label, o.makerSource) : "";
  const makerLine = claim || makerFrom(o.makerSource);
  const maker =
    makerLine &&
    (claim || supported(label, o.makerSource)) &&
    normalizeSpecLabel(makerLine) === normalizeSpecLabel(o.manufacturer)
      ? claim || o.manufacturer
      : "";
  const titleMaker = redact(makerFrom(name));
  const markedBrand = supported(label, o.brand) ? o.brand : "";
  const brandInName = possibleBrand(name);
  const brand = brandInName || markedBrand;
  const titleCodes = [...new Set(codeIn(name))].filter((c) => c.length <= 250);
  const titleModel = titleCodes.length === 1 ? titleCodes[0] : "";
  const photoModel =
    o.model &&
    /\p{L}/u.test(o.model) &&
    /\d/u.test(o.model) &&
    !ratings(o.model).size &&
    !/^(?:ГОСТ|DIN|IP|ISO|IEC|EN|DN|PN|M|М|AC|DC)[-\s]*\d/iu.test(o.model) &&
    (supported(label, o.model) || codeIn(label).some((c) => modelKey(c) === modelKey(o.model)))
      ? o.model
      : "";
  if (hasPhoto) {
    if (titleMaker && maker && normalizeSpecLabel(titleMaker) !== normalizeSpecLabel(maker))
      add("maker", titleMaker, maker);
    if (
      markedBrand &&
      brandInName &&
      !supported(brandInName, markedBrand) &&
      !supported(markedBrand, brandInName) &&
      !sameTransliteratedBrand(brandInName, markedBrand)
    )
      add("brand", brandInName, markedBrand);
    const sameFamily =
      sameType(name, o.type) ||
      (sameType(name, o.category) && categoryTerms(o.category).length === 1);
    if (
      !o.type ||
      !sameFamily ||
      (purpose(name) && purpose(o.type) && !overlaps(purpose(name), purpose(o.type))) ||
      (form(name) && form(o.type) && form(name) !== form(o.type))
    )
      add("identity", name, o.type);
    if (colorToken(name) && colorToken(o.color) && colorToken(name) !== colorToken(o.color))
      add("color", name, o.color);
    if (titleModel && photoModel && modelKey(titleModel) !== modelKey(photoModel))
      add("model", titleModel, photoModel);
    const marked = nominalDiameters(label);
    const expectedDN = nominalDiameters(name, true);
    if (marked.size && expectedDN.size) {
      const common = [...marked].filter((n) => expectedDN.has(n)).length;
      const titleSize = "DN " + [...expectedDN].join("/");
      const photoSize = "DN " + [...marked].join("/");
      if (!common) add("rating", titleSize, photoSize);
      else if (common !== marked.size || common !== expectedDN.size)
        add("unreadable", titleSize, photoSize);
    }
    if (
      /^удлинитель(?: |$)/u.test(normalize(name).trim()) &&
      /(?:сетевой|электрический) удлинитель/iu.test(o.type + " " + o.category)
    ) {
      const expected = extensionLengths(name);
      const observed = extensionLengths(label);
      if (expected.size) {
        const shared = [...expected].filter((length) => observed.has(length)).length;
        const titleLength = [...expected].join("/") + " m";
        const photoLength = observed.size ? [...observed].join("/") + " m" : "";
        if (!observed.size) add("unreadable", titleLength, photoLength);
        else if (!shared) add("rating", titleLength, photoLength);
        else if (shared !== expected.size || shared !== observed.size)
          add("unreadable", titleLength, photoLength);
      }
    }
    const observed = ratings(o.rating),
      printed = ratings(label);
    const amperage = nominalAmps(label, photoModel);
    if (amperage !== undefined) {
      observed.set("A", new Set([amperage]));
      printed.set("A", new Set([amperage]));
    }
    for (const [unit, expected] of ratings(name)) {
      const candidates = observed.get(unit) ?? printed.get(unit);
      const values = [...(candidates ?? [])].filter((value) => printed.get(unit)?.has(value));
      const original = [...expected].join("/") + " " + unit;
      if (!values.length) add("unreadable", original, "");
      else if (!values.some((v) => expected.has(v)))
        add("rating", original, values.join("/") + " " + unit);
      else if (values.some((v) => !expected.has(v)))
        add("unreadable", original, values.join("/") + " " + unit);
    }
  }
  const blocked = checks.some((check) => check.kind !== "brand");
  const category = matchDraftCategory(name, o.type, o.category, categories);
  const photoBrand = hasPhoto && !checks.length ? verifiedPhotoBrand(o, label) : "";
  const producer = checks.length ? "" : maker || titleMaker || photoBrand;
  const makerKind = !producer
    ? undefined
    : maker
      ? "label-manufacturer"
      : titleMaker
        ? "source-manufacturer"
        : "label-brand";
  const content = draftContent.parse({
    category,
    type: blocked ? "" : o.type,
    description: blocked || o.description.length < MMARKET_MIN_DESCRIPTION_LEN ? "" : o.description,
    color: blocked ? "" : o.color,
    model: checks.some((check) => check.kind === "model")
      ? ""
      : titleModel || (blocked ? "" : photoModel),
    manufacturer: producer,
  });
  return {
    content,
    review: draftReview.parse({
      checks,
      brand: makerKind === "label-brand" ? photoBrand : brand,
      makerSource: maker ? o.makerSource : titleMaker ? name.slice(0, 500) : "",
      ...(makerKind ? { makerKind } : {}),
      categoryHint: content.category ? "" : o.category,
    }),
  };
}
