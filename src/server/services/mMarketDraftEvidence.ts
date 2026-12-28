import type { z } from "zod";
import {
  MMARKET_MIN_DESCRIPTION_LEN,
  draftContent,
  draftPhotoObservation,
  draftReview,
  manufacturerInput,
  type DraftReview,
} from "@/lib/mMarketDraft";
import { normalizeSpecLabel } from "./mMarketCatalogFields";
import { corroboratedPhotoKind, matchPhotoProductKind } from "./mMarketPhotoIdentity";

export const draftObservation = draftPhotoObservation;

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
      /(?<![\p{L}\d])[a-zа-я]{1,10}\d*[a-zа-я]*-?\d{2,}[a-zа-я\d]*(?:-[a-zа-я\d]+)*(?:\/\d+)?(?![\p{L}\d/])/gu,
    ),
  )
    .map((m) => m[0].toUpperCase())
    .filter((s) => !/^(?:ГОСТ|DIN|IP|ISO|IEC|EN|DN|PN|R|M|М|Ф|Ø|AC|DC)-?\d/i.test(s));
// Numeric codes are ambiguous without a field label. Reject a loose number,
// a unit, a barcode, or multiple competing model lines on the same packaging.
const numericModel = (value: string) => /^(?!0+$)\d{3,8}$/u.test(value);
function printedNumericModel(value: string, label: string) {
  if (!numericModel(value)) return false;
  const fields = label.split(/[\r\n|;]/u).flatMap((line) => {
    const match = /^\s*(?:модель|модели|model(?: no\.?| number)?)\s*[:：]\s*(.*?)\s*$/iu.exec(line);
    return match ? [match[1]] : [];
  });
  return fields.length > 0 && fields.every((field) => field === value);
}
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
  watt: "W",
  watts: "W",
  ватт: "W",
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
    /(?<![\p{L}\d.,])(?:in\s*[:=]?\s*)?(\d+(?:[.,]\d+)?)\s*(ампер|watts?|ватт|квт|kw|mm|мм|вт|ma|ма|cm|см|[aаwвvлl])(?![\p{L}\d])/gu;
  for (const m of normalize(text).matchAll(pattern)) {
    const unit = units[m[2]];
    const values = result.get(unit) ?? new Set<number>();
    values.add(Number(m[1].replace(",", ".")));
    result.set(unit, values);
  }
  return result;
};

// Concrete bits are sold by diameter × length. A shared length alone does
// not verify the variant, even when the label omits the unit after “size”.
function drillPairs(text: string) {
  return new Set(
    [
      ...normalize(text).matchAll(
        /(?<![\p{L}\d.,×*])([1-9]\d{0,2}(?:[.,]\d{1,2})?)\s*[xх×*]\s*([1-9]\d{1,3})\s*(?:мм|mm)?(?![\p{L}\d×*]|[.,]\d|\s*[xх×*]\s*\d)/gu,
      ),
    ].map((m) => Number(m[1].replace(",", ".")) + "×" + m[2]),
  );
}

// On a wrench the two numbers describe the openings. They can be printed
// as one size when both ends match. Do not reinterpret product dimensions.
function wrenchOpenings(name: string) {
  const match = normalize(name)
    .trim()
    .match(
      /^(?:(?:комбинированный|рожковый|накидной)\s+){0,2}ключ\s+(?:(?:комбинированный|рожковый|накидной)\s+){0,2}([1-9]\d{0,2})\s*[xх×]\s*([1-9]\d{0,2})\s*(?:мм|mm)$/u,
    );
  return match ? new Set([Number(match[1]), Number(match[2])]) : null;
}

const stampedEnds = (label: string) => /^([1-9]\d?)\s+chrome\s+vanadium\s+\1$/iu.exec(label.trim());

export function confirmsPriorMarking(
  name: string,
  check: DraftReview["checks"][number],
  label: string,
) {
  if (check.kind !== "unreadable" || check.photo) return false;
  const ends = stampedEnds(label);
  if (ends && check.title === ends[1] + " mm") {
    const expected = wrenchOpenings(name);
    return expected?.size === 1 && expected.has(Number(ends[1]));
  }
  const watts = ratings(name).get("W");
  if (!watts || watts.size !== 1 || !/\d\s*(?:watts?|ватт)(?!\p{L})/iu.test(label)) return false;
  const [value] = watts;
  const printed = ratings(label).get("W");
  return check.title === value + " W" && printed?.size === 1 && printed.has(value);
}

function printedOpenings(label: string, singles?: Set<number>) {
  const values = new Set(singles);
  // Forged combination wrenches may stamp the same opening at both ends
  // without a unit. Do not parse isolated digits, models or price labels.
  const ends = stampedEnds(label);
  if (ends) values.add(Number(ends[1]));
  for (const m of normalize(label).matchAll(
    /(?<![\p{L}\d.,×])([1-9]\d{0,2})\s*[xх×]\s*([1-9]\d{0,2})\s*(?:мм|mm)(?![\p{L}\d])/gu,
  )) {
    values.add(Number(m[1]));
    values.add(Number(m[2]));
  }
  return values;
}

// DN identifies nominal bore, not a model, length or angle. Only the title may
// use a bare size and only in the conventional sewer-fitting name position.
function nominalDiameters(text: string, title = false) {
  // In "DN 110×50×87°" the last number is a bend angle. Keep all
  // connector diameters, even on four-component markings on crosses.
  const value = normalize(text)
    .trim()
    .replace(/([0-9])\s*[xх×]\s*\d{1,3}(?:[.,]\d+)?\s*°/gu, "$1 ");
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
  return !manufacturerInput.safeParse(candidate).success ||
    /^(?:китай|россия|турция|кыргызстан|неизвестен|нет|бренд|страна|без бренда|china|russia|unknown|none|n\/a)$/iu.test(
      candidate,
    )
    ? ""
    : candidate;
};

// Require the complete quoted line. Matching normalized tokens alone would
// also accept an invented shorter legal name or a negated maker declaration.
function hasLiteralMakerCitation(label: string, citation: string) {
  if (
    !citation ||
    !/^(?:изготовитель|производитель|manufacturer|manufactured by)(?:\s|[:：-])/iu.test(citation)
  )
    return false;
  const text = normalize(label).replace(/[\t ]+/gu, " ");
  const quote = normalize(citation).replace(/[\t ]+/gu, " ");
  const start = text.indexOf(quote);
  if (start < 0 || /(?:[\p{L}\d]|(?:^|\s)не |(?:^|\s)not )$/iu.test(text.slice(0, start)))
    return false;
  const rest = text.slice(start + quote.length);
  return !rest || /^[\n\r,.;|]/u.test(rest);
}

export function possibleBrand(name: string) {
  // An uppercase suffix is a review hint only. Country names and standards are not manufacturers.
  const suffix =
    name
      .replace(
        /\s+(?:КИТАЙ|РОССИЯ|ТУРЦИЯ|КЫРГЫЗСТАН|КАЗАХСТАН|ИРАН|CHINA|RUSSIA|KAZAKHSTAN|IRAN)$/u,
        "",
      )
      .match(/(?:^|\s)([A-ZА-ЯЁ]{3,}(?: [A-ZА-ЯЁ]{3,}){0,2})$/u)?.[1] ?? "";
  if (suffix === "CABLE TIE" && /^хомут пластиковый /iu.test(name.trim())) return "";
  // In pipe and fitting titles the material often precedes the trade name.
  const brand = /(?:^|\s)\d+(?:[хx×]\d+(?:\/\d+)?)? (?:ППР|PPR|ПВХ|PVC) /u.test(name)
    ? suffix.replace(/^(?:ППР|PPR|ПВХ|PVC) /u, "")
    : suffix;
  return /^(?:IP|ГОСТ|DIN|ISO|LED|USB|IEC|EN|ППР|PPR|ПВХ|PVC|УЗО|ТЭН)$/u.test(brand) ? "" : brand;
}

// MMarket accepts a readable trade brand in its free-form producer field.
// A country, generic packaging phrase, standard or product type is not a brand.
export function validTradeBrand(
  brand: string,
  observation: Pick<Observation, "model" | "type" | "category" | "color">,
) {
  const { model, type, category, color } = observation;
  const key = normalize(brand)
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();
  if (
    !manufacturerInput.safeParse(brand).success ||
    (model && modelKey(brand) === modelKey(model)) ||
    supported(type, brand) ||
    supported(category, brand) ||
    supported(color, brand) ||
    /^(?:made in .+|(?:p r c|prc|китай|china|россия|russia|турция|turkey|türkiye|кыргызстан|kyrgyzstan|казахстан|kazakhstan|узбекистан|uzbekistan|германия|germany|италия|italy|rf|рф|eu|сша|usa)|без бренда|no brand|unbranded|none|unknown|not specified|неизвестен|неизвестно|производитель|изготовитель|марка|бренд|brand|manufacturer|товар|изделие|factory|завод|original|оригинал|professional(?: tools)?|industrial(?: tools)?|tools|quality|top quality|super quality|standard|pro|universal|универсальный|модель|model|s2|cr v|crv|hss|abs|pp|pvc|пвх|ппр|[a-zа-я] \d+)$/iu.test(
      key,
    ) ||
    /^(?:поли(?:пропилен|этилен)(?:ов[а-я]+)?|пластик(?:ов[а-я]+)?|металл(?:ическ[а-я]+)?|латунь|латунн[а-я]+|нержавейка|нержавеющ[а-я]+|сталь|стальн[а-я]+|чугун(?:н[а-я]+)?|резин(?:а|ов[а-я]+)|силикон(?:ов[а-я]+)?|комплект|набор|бел[а-я]+|черн[а-я]+|красн[а-я]+|син[а-я]+|сер[а-я]+|зелен[а-я]+|желт[а-я]+|оранжев[а-я]+|прозрачн[а-я]+)$/iu.test(
      key,
    ) ||
    /^(?:ip|гост|din|iso|iec|en|eac|еас|ce|се|ul|ccc|rohs|tuv|tüv|usb|led|smd|mpa|pn|dn)(?:\s*\d+.*)?$/iu.test(
      key,
    )
  )
    return false;
  return true;
}

// The uppercase suffix is a possible brand, often also the title's material,
// color or type. Independent product facts distinguish those cases.
function sourceBrandHint(name: string, observation: Observation) {
  // Check the wordmark before a trailing model or colour as well. This is
  // only a conflict signal: it never establishes a brand on its own.
  const hint =
    possibleBrand(name) ||
    name
      .trim()
      .match(
        /(?:^|\s)([A-ZА-ЯЁ]{4,}(?:-[A-ZА-ЯЁ]{2,})?)(?=\s+(?:[A-ZА-ЯЁ]{1,6}-\d{2,6}|\((?:красн|зелен|синяя|белая|черная)\))$)/u,
      )?.[1] ||
    "";
  const descriptive = new Set(
    categoryTerms([observation.type, observation.category, observation.color].join(" ")),
  );
  const words = hint.split(/\s+/u).filter(Boolean);
  const descriptiveWord = (word: string) =>
    categoryTerms(word).every((term) => descriptive.has(term));
  if (words.every((word) => descriptiveWord(word) || !validTradeBrand(word, observation)))
    return "";
  while (words.length > 1 && descriptiveWord(words[0])) words.shift();
  const value = words.join(" ");
  return validTradeBrand(value, observation) ? value : "";
}

function declaredTradeBrand(label: string) {
  return (
    label
      .match(
        /(?:^|[\n\r;,|])\s*(?:торговая марка|бренд|trademark|trade mark|brand)\s*[:：-]\s*([^\n\r;,|]{2,150})/iu,
      )?.[1]
      ?.trim() ?? ""
  );
}

// An explicit product declaration is independent of the recognition hint.
// A bare title suffix or the same suffix repeated in a legacy review isn't proof.
export function declaredProductBrand(
  source: {
    name: string;
    description: string | null;
    attributeValues: { key: string; value: unknown }[];
  },
  content: Pick<Observation, "model" | "type" | "category" | "color">,
  hint: string,
) {
  const declarations = new Map<string, { brand: string; citation: string }>();
  const record = (brand: string, citation: string) => {
    if (
      !validTradeBrand(brand, content) ||
      citation.length > 500 ||
      !/^[\p{L}\d][\p{L}\d &.’'-]{1,60}$/u.test(brand) ||
      /(?:^| )(?:или|для|аналог|совместим\p{L}*|or|for|and|и|не|not)(?: |$)/iu.test(brand)
    )
      return false;
    declarations.set(normalize(brand), { brand, citation });
    return true;
  };
  for (const { key, value } of source.attributeValues) {
    if (!/^(?:бренд|торговаямарка|brand|brandname|trademark)$/u.test(normalizeSpecLabel(key)))
      continue;
    if (typeof value !== "string" || !record(value.trim(), key + ": " + value.trim())) return;
  }
  for (const text of [source.name, source.description ?? ""]) {
    for (const part of text.split(/[;|\n\r]/u)) {
      const line = part.trim();
      if (!/^(?:бренд|торговая марка|brand|trademark|trade mark)\s*[:：]/iu.test(line)) continue;
      const value = declaredTradeBrand(line);
      if (!value || !line.endsWith(value) || !record(value, line)) return;
    }
  }
  if (declarations.size !== 1) return;
  const [declaration] = declarations.values();
  if (
    hint &&
    normalize(hint) !== normalize(declaration.brand) &&
    !sameTransliteratedBrand(hint, declaration.brand)
  )
    return;
  return declaration;
}

type DeclaredField = "type" | "color" | "manufacturer" | "model";
const sourceLabels = new Map<string, DeclaredField>([
  ["тип", "type"],
  ["type", "type"],
  ["түрү", "type"],
  ["типтовара", "type"],
  ["типизделия", "type"],
  ["producttype", "type"],
  ["цвет", "color"],
  ["цветтовара", "color"],
  ["түсү", "color"],
  ["productcolor", "color"],
  ["productcolour", "color"],
  ["color", "color"],
  ["colour", "color"],
  ["модель", "model"],
  ["модельтовара", "model"],
  ["модели", "model"],
  ["productmodel", "model"],
  ["model", "model"],
  ["modelnumber", "model"],
  ["изготовитель", "manufacturer"],
  ["производитель", "manufacturer"],
  ["производители", "manufacturer"],
  ["өндүрүүчү", "manufacturer"],
  ["manufacturer", "manufacturer"],
  ["manufacturername", "manufacturer"],
  ["mmarketmanufacturer", "manufacturer"],
]);

// Use only explicit labels from the unchanged source. A variant, a partial
// citation and a second, competing value are not disambiguated by row order.
export function sourceSpecifications(
  source: {
    name: string;
    description: string | null;
    attributeValues: { key: string; value: unknown }[];
  },
  content: Pick<Observation, "model" | "type" | "category" | "color">,
) {
  const entries = new Map<DeclaredField, { value: string; citation: string } | null>();
  const add = (label: string, raw: unknown) => {
    const key = sourceLabels.get(normalizeSpecLabel(label));
    if (!key) return;
    const value = typeof raw === "string" ? redact(raw.trim()) : "";
    const citation = label + ": " + value;
    const previous = entries.get(key);
    if (previous === null) return;
    if (
      value.length < 2 ||
      value.length > 120 ||
      citation.length > 500 ||
      /(?:^|\s)(?:или|аналог|совместим\p{L}*|or|not|не|нет|без|разные|ассортимент|none|mixed|unknown|уточняется|отсутствует)(?:\s|$)|[<>;,|+\r\n]/iu.test(
        value,
      ) ||
      (previous && normalize(previous.value) !== normalize(value))
    ) {
      entries.set(key, null);
      return;
    }
    entries.set(key, { value, citation });
  };
  for (const attr of source.attributeValues) add(attr.key, attr.value);
  // A source title can carry a delimited supplier specification block.
  // Never look for embedded labels such as “для модели” inside free text.
  for (const line of [source.name, source.description ?? ""].join("\n").split(/[;|\r\n]/u)) {
    const pair = /^\s*([\p{L} _-]{2,45})\s*[:：]\s*(.*)$/u.exec(line);
    if (pair) add(pair[1].trim(), pair[2]);
  }
  const result: {
    type?: string;
    color?: string;
    model?: string;
    producer?: string;
    citation?: string;
    makerDeclared: boolean;
  } = {
    makerDeclared: entries.has("manufacturer"),
  };
  const type = entries.get("type")?.value;
  if (type && /^[\p{L} -]+$/u.test(type) && supported(source.name, type)) result.type = type;
  const color = entries.get("color")?.value;
  if (
    color &&
    /^[\p{L}]{3,24}(?:-[\p{L}]{3,24})?$/u.test(color) &&
    !/^(?:любой|разноцвет|различн|случайн|микс|выбор|ассорти|random|various|multicolor)/iu.test(
      color,
    )
  ) {
    const titleColor = colorToken(source.name);
    if (!titleColor || titleColor === colorToken(color)) result.color = color;
  }
  const model = entries.get("model")?.value;
  if (
    model &&
    /^[\p{L}\d]+(?:[-.][\p{L}\d]+)*(?:\/\d+)?$/u.test(model) &&
    /\d/u.test(model) &&
    (/\p{L}/u.test(model) || numericModel(model)) &&
    !ratings(model).size &&
    !/^(?:ГОСТ|DIN|IP|ISO|IEC|EN|DN|PN|M|М|Ф|AC|DC)[-\s]*\d/iu.test(model) &&
    codeIn(source.name).every((candidate) => modelKey(candidate) === modelKey(model))
  ) {
    result.model = model;
  }
  const maker = entries.get("manufacturer");
  if (
    maker &&
    /^[\p{L}\d][\p{L}\d &.«»"’'-]+$/u.test(maker.value) &&
    validTradeBrand(maker.value, { ...content, ...result }) &&
    !/(?:^| )(?:для|for|and|и|страна|country)(?: |$)/iu.test(maker.value)
  ) {
    result.producer = maker.value;
    result.citation = maker.citation;
  }
  return result;
}

// Retain a standalone wordmark when the transcription includes its trademark
// symbol but the secondary AI field is empty. Do not expand a title hint into
// a maker, pick between logos or attribute a compatibility statement.
function registeredWordmark(label: string) {
  if ((label.match(/[®™]/gu)?.length ?? 0) !== 1) return "";
  const mark = label
    .split(/[|\r\n]/u)
    .map((line) => line.trim())
    .find((line) => /[®™]/u.test(line));
  const value = mark?.match(/^([\p{L}][\p{L}\d-]*(?: [\p{L}][\p{L}\d-]*){0,2})\s*[®™]$/u)?.[1];
  if (
    !value ||
    value.length < 3 ||
    value.length > 60 ||
    /(?:^|\s)(?:для|для моделей|совместим\p{L}*|аналог|for|fits|compatible|by|not|не|brand|марка|бренд)(?: |$)/iu.test(
      value,
    ) ||
    /(?:^|[\s|])(?:совместим\p{L}*|совместимость|аналог|для|for|fits|compatible|importer|импорт[её]р|дистрибьютор|distributor)\s*[:：-]?\s*[|\r\n]/iu.test(
      label,
    )
  )
    return "";
  return value;
}

function verifiedPhotoBrand(observation: Observation, label: string, title: string) {
  const declared = declaredTradeBrand(label);
  const observed =
    observation.brand ||
    (!declared && !observation.manufacturer && !observation.makerSource
      ? registeredWordmark(label)
      : "");
  // NFKC expands ™ to the letters TM, joining them to the preceding word.
  const printed = label.replace(/[®™]/gu, " ");
  const brand = [declared, observed].find(
    (value) => validTradeBrand(value, observation) && supported(printed, value),
  );
  if (!brand) return "";
  // An unsupported AI claim about the maker must not erase a separately
  // declared trade brand. A logo without its own citation can likewise be
  // retained when the independent transcription and source title agree.
  const { manufacturer, makerSource } = observation;
  if (
    brand !== declared &&
    (makerSource ||
      (manufacturer &&
        normalizeSpecLabel(manufacturer) !== normalizeSpecLabel(brand) &&
        !sameTransliteratedBrand(manufacturer, brand))) &&
    !supported(title, brand) &&
    !sameTransliteratedBrand(sourceBrandHint(title, observation), brand)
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
  const { overlay, ...o } = raw;
  for (const key of Object.keys(o) as (keyof typeof o)[]) o[key] = redact(o[key]);
  const label = hasPhoto ? o.label : name;
  const checks: DraftReview["checks"] = [];
  const add = (kind: DraftReview["checks"][number]["kind"], title: string, photo: string) => {
    if (checks.length < 12)
      checks.push({ kind, title: title.slice(0, 250), photo: photo.slice(0, 250) });
  };
  const overlayIssue = hasPhoto && overlay && overlay !== "none" ? overlay : null;
  // Reserve a review slot before parsing the label, even for a photo with many conflicts.
  if (overlayIssue) add(overlayIssue, "", "");
  // A verb-led claim already requires a verbatim substring including quotation
  // marks. Token matching alone loses the closing quote before the next line.
  const claim = hasPhoto ? manufacturingClaim(label, o.makerSource) : "";
  const makerLine = claim || makerFrom(o.makerSource);
  const maker =
    hasPhoto && makerLine && (claim || hasLiteralMakerCitation(label, o.makerSource))
      ? makerLine
      : "";
  const titleMaker = redact(makerFrom(name));
  const photoBrand = hasPhoto && !overlayIssue ? verifiedPhotoBrand(o, label, name) : "";
  const markedBrand =
    photoBrand ||
    (hasPhoto && !overlayIssue && validTradeBrand(o.brand, o) && supported(label, o.brand)
      ? o.brand
      : "");
  const brandInName = sourceBrandHint(name, o);
  const brand = brandInName || markedBrand;
  const titleCodes = [...new Set(codeIn(name))].filter((c) => c.length <= 250);
  const titleModel = titleCodes.length === 1 ? titleCodes[0] : "";
  const photoModel =
    o.model &&
    (/\p{L}/u.test(o.model) || printedNumericModel(o.model, label)) &&
    /\d/u.test(o.model) &&
    !ratings(o.model).size &&
    !/^(?:ГОСТ|DIN|IP|ISO|IEC|EN|DN|PN|M|М|AC|DC)[-\s]*\d/iu.test(o.model) &&
    (supported(label, o.model) || codeIn(label).some((c) => modelKey(c) === modelKey(o.model)))
      ? o.model
      : "";
  if (hasPhoto) {
    if (titleMaker && maker && normalizeSpecLabel(titleMaker) !== normalizeSpecLabel(maker))
      add("maker", titleMaker, maker);
    // A single printed article such as "ABC 52/7" is evidence for
    // ABC-52/7. Its prefix alone does not also identify the trade brand.
    if (
      markedBrand &&
      !brandInName &&
      titleModel &&
      modelKey(label) === modelKey(titleModel) &&
      modelKey(titleModel).startsWith(modelKey(markedBrand)) &&
      modelKey(markedBrand) !== modelKey(titleModel)
    )
      add("brand", titleModel, markedBrand);
    // A generic last word alone cannot establish a multi-word cable brand.
    if (
      brandInName &&
      /^(?:kablo|cables?)$/iu.test(markedBrand) &&
      /^(?:кабель|провод) /iu.test(name) &&
      normalize(brandInName) !== normalize(markedBrand) &&
      supported(brandInName, markedBrand)
    )
      add("brand", brandInName, markedBrand);
    if (
      markedBrand &&
      brandInName &&
      !supported(name, markedBrand) &&
      !supported(brandInName, markedBrand) &&
      !supported(markedBrand, brandInName) &&
      !sameTransliteratedBrand(brandInName, markedBrand)
    )
      add("brand", brandInName, markedBrand);
    const sameFamily =
      matchPhotoProductKind(name, o.type, o.category) ??
      (sameType(name, o.type) ||
        (sameType(name, o.category) && categoryTerms(o.category).length === 1));
    if (
      !o.type ||
      (!sameFamily && !corroboratedPhotoKind(name, o)) ||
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
    const expectedRatings = ratings(name);
    if (/^(?:бур|сверло)\s+по\s+бетону\s/iu.test(name.trim())) {
      const sizes = [...drillPairs(name)];
      if (sizes.length === 1) {
        const printedSizes = drillPairs(label);
        const marked = [...printedSizes].join(" / ");
        if (printedSizes.size && !printedSizes.has(sizes[0])) add("rating", sizes[0], marked);
        else if (printedSizes.size !== 1) add("unreadable", sizes[0], marked);
        // The pair already includes the length. Reading only “160 мм” as
        // a separate single measurement would create a duplicate warning.
        expectedRatings.delete("mm");
      }
    }
    const openings = wrenchOpenings(name);
    if (openings) {
      const sizes = printedOpenings(label, printed.get("mm"));
      const original = [...openings].join("/") + " mm";
      const photo = sizes.size ? [...sizes].join("/") + " mm" : "";
      const shared = [...sizes].filter((v) => openings.has(v)).length;
      if (sizes.size && !shared) add("rating", original, photo);
      else if (shared !== openings.size || shared !== sizes.size)
        add("unreadable", original, photo);
      expectedRatings.delete("mm");
    }
    for (const [unit, expected] of expectedRatings) {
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
  // A possible overlay alone does not invalidate the product type, colour or description.
  const blocked = checks.some((check) => check.kind !== "brand" && check.kind !== overlayIssue);
  // An unreadable marking alone does not contradict the observed item type
  // or colour. Keep technical claims and free text pending.
  const blockAppearance = blocked && checks.some(({ kind }) => kind !== "unreadable");
  const category = matchDraftCategory(name, o.type, o.category, categories);
  // An unreadable variant marking remains reviewable but does not disprove
  // other independently verified facts. Actual identity conflicts block the
  // inferred maker until the photo/model is corrected.
  const producer = checks.some((check) => check.kind !== "unreadable")
    ? ""
    : maker || titleMaker || photoBrand;
  const makerKind = !producer
    ? undefined
    : maker
      ? "label-manufacturer"
      : titleMaker
        ? "source-manufacturer"
        : "label-brand";
  const content = draftContent.parse({
    category,
    type: blockAppearance ? "" : o.type,
    description: blocked || o.description.length < MMARKET_MIN_DESCRIPTION_LEN ? "" : o.description,
    color: blockAppearance ? "" : o.color,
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

// A printed number alone can be a rating, barcode or a quantity. Only recover
// a model when the product family and an independent marking agree.
export function markedOption(name: string, o: Observation, maker: string) {
  const title = name.trim().replace(/\s+/gu, " ");
  if (
    o.overlay !== "none" ||
    title.length > 200 ||
    /(?:^| )(?:или|все виды|аналог|комплект)(?: |$)/iu.test(title)
  )
    return "";
  const label = o.label.trim();
  const model = o.model.trim();
  if (
    /^аккумулятор /iu.test(title) &&
    /^NR\d+V\d+AH\(\d+HR\)$/iu.test(model) &&
    label.split(/\r?\n/u).some((line) => line.trim() === model) &&
    o.brand &&
    supported(title, o.brand) &&
    supported(label, o.brand)
  )
    return model;
  if (
    /^замок врезной /iu.test(title) &&
    /^\d{3}-\d$/u.test(model) &&
    supported(title, model) &&
    supported(label, model)
  )
    return model;
  if (
    /^горелка газовая /iu.test(title) &&
    maker &&
    supported(title, maker) &&
    supported(label, maker)
  ) {
    const marks = [...label.matchAll(/\bNO\.?\s*:\s*([1-9]\d{2,4})(?![\p{L}\d./-])/giu)];
    if (marks.length === 1 && (!model || model === marks[0][1])) return marks[0][1];
  }
  if (
    /^лейка [1-9]\d{2,4}$/iu.test(title) &&
    label === title.split(" ")[1] &&
    (!model || label === model)
  )
    return label;
  if (/^пена монтажная /iu.test(title) && /^[1-9]\d{1,3} ml$/iu.test(o.rating)) {
    const sizes = [...label.matchAll(/(?<![\d.,])([1-9]\d{1,3})\s*(?:ml|мл)(?!\p{L})/giu)];
    if (sizes.length === 1 && o.rating === sizes[0][1] + " ml" && !/\d/u.test(title))
      return "Вариант " + sizes[0][1] + " мл";
  }
  if (/^герметик [а-яё]+ красный$/iu.test(title) && o.color.toLowerCase() === "красный")
    return "Вариант красный";
  return "";
}

export function corroboratedColor(name: string, o: Observation) {
  const normalized = (v: string) => v.toLowerCase().replace(/ё/gu, "е");
  const colors = normalized(name).match(
    /(?<![\p{L}-])(?:белый|белая|черная|черный|золотистый|красный|синий|синяя|серый|зеленый|прозрачный)(?![\p{L}-])/gu,
  );
  return colors?.length === 1 && colors[0] === normalized(o.color) && o.overlay === "none"
    ? o.color
    : "";
}
