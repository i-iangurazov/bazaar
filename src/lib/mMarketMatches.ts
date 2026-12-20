import {
  draftBrandKey as key,
  manufacturerInput,
  makerSourceUrl,
  type DraftSummary,
} from "./mMarketDraft";

// A reference is a lead. Only a human who has checked the original may attest it.
export type MakerLead = { manufacturer: string; sourceUrl: string; variant: string };
export type MatchIdentity = {
  title: string;
  brand: string;
  model: string;
  barcodes: string[];
};
export type MatchRecord = MatchIdentity & {
  productId: string;
  revision: number;
  hash: string;
  eligible: boolean;
  photo?: { sku: string; url: string };
  maker?: MakerLead;
  ambiguous?: boolean;
  related?: { sku: string; title: string }[];
};
export type MatchSource = MatchIdentity & {
  productId: string;
  sku: string;
  photos: string[];
  categoryId: number | null;
  type: string;
  color: string;
  proof?: MakerLead;
  listingTitle?: string;
  blocked?: boolean;
};
const sameCode = (a: string[], b: string[]) =>
  !a.length || !b.length || a.some((code) => b.includes(code));
const titleKey = (v: MatchIdentity) => key(v.title);
function agree(a: string, b: string) {
  return !a || !b || key(a) === key(b);
}
export function localMatches(
  rows: MatchSource[],
  targets: Map<string, { revision: number; hash: string; eligible: boolean; needsPhoto: boolean }>,
) {
  const models = new Map<string, MatchSource[]>();
  const index = new Map<string, MatchSource[]>();
  const modelTitles = new Map<string, Set<string>>();
  for (const item of rows) {
    if (item.model.length >= 3 && /[0-9]/.test(item.model)) {
      const model = key(item.model);
      const family = models.get(model) ?? [];
      family.push(item);
      models.set(model, family);
      const titles = modelTitles.get(model) ?? new Set<string>();
      titles.add(titleKey(item));
      modelTitles.set(model, titles);
    }
    if (item.proof || item.photos.length) {
      const group = index.get(titleKey(item)) ?? [];
      group.push(item);
      index.set(titleKey(item), group);
    }
  }
  const result: MatchRecord[] = [];
  for (const row of rows) {
    const target = targets.get(row.productId);
    if (!target) continue;
    const { title, brand, model, barcodes, productId } = row;
    const match: MatchRecord = {
      productId,
      title,
      brand,
      model,
      barcodes,
      revision: target.revision,
      hash: target.hash,
      eligible: target.eligible,
    };
    const modelKey = key(row.model);
    const rowTitle = titleKey(row);
    if ((modelTitles.get(modelKey)?.size ?? 0) > 1) {
      for (const other of models.get(modelKey) ?? []) {
        if (
          other.productId === row.productId ||
          !agree(other.brand, brand) ||
          titleKey(other) === rowTitle
        )
          continue;
        (match.related ??= []).push({ sku: other.sku, title: other.title });
        if (match.related.length === 5) break;
      }
    }
    for (const other of index.get(rowTitle) ?? []) {
      if ((!target.needsPhoto || match.photo) && (!target.eligible || match.ambiguous)) break;
      if (
        productId === other.productId ||
        !sameCode(barcodes, other.barcodes) ||
        !agree(brand, other.brand) ||
        !agree(model, other.model) ||
        other.blocked ||
        !agree(row.listingTitle ?? "", other.listingTitle ?? "") ||
        !agree(row.color, other.color) ||
        (row.categoryId && other.categoryId && row.categoryId !== other.categoryId)
      )
        continue;
      if (
        target.needsPhoto &&
        !match.photo &&
        ((model && key(model) === key(other.model)) || (barcodes.length && other.barcodes.length))
      ) {
        const url = other.photos.find((photo) => !row.photos.includes(photo));
        if (url) match.photo = { url, sku: other.sku };
      }
      if (
        target.eligible &&
        other.proof &&
        brand &&
        model &&
        row.categoryId &&
        row.categoryId === other.categoryId &&
        key(model) === key(other.model) &&
        key(brand) === key(other.brand) &&
        row.type &&
        row.color &&
        key(row.listingTitle ?? "") === key(other.listingTitle ?? "") &&
        key(row.type) === key(other.type) &&
        other.type &&
        other.color
      )
        mergeMaker(match, other.proof);
    }
    if (match.photo || match.eligible || match.related) result.push(match);
  }
  return result;
}
function mergeMaker(item: MatchRecord, next: MakerLead) {
  if (item.ambiguous) return;
  if (item.maker && key(item.maker.manufacturer) !== key(next.manufacturer)) {
    delete item.maker;
    item.ambiguous = true;
  } else item.maker ??= next;
}

// The supplier file is parsed locally. Match on the complete variant name and model,
// never on a fuzzy brand, a common model prefix or a barcode alone.
export const referenceColumns = [
  "brand",
  "model",
  "variant",
  "barcode",
  "manufacturer",
  "sourceUrl",
];
export function fromSupplier(records: MatchRecord[], rows: string[][]) {
  const [header, ...data] = rows;
  if (
    !header ||
    !data.length ||
    data.length > 10000 ||
    header.length !== referenceColumns.length ||
    !referenceColumns.every((c) => header.includes(c))
  )
    throw Error("invalid_reference");
  const order = referenceColumns.map((c) => header.indexOf(c));
  const index = new Map<string, MatchRecord[]>();
  const copy = records.map((item) => ({ ...item }));
  const id = (brand: string, model: string, title: string) =>
    JSON.stringify([key(brand), key(model), key(title)]);
  for (const item of copy) {
    if (!item.eligible || !item.brand || !item.model) continue;
    const k = id(item.brand, item.model, item.title);
    const group = index.get(k) ?? [];
    group.push(item);
    index.set(k, group);
  }
  const matched = new Set<string>();
  for (const row of data) {
    const [brand, model, variant, barcode, manufacturer, sourceUrl] = order.map(
      (i) => row[i]?.trim() ?? "",
    );
    if (row.length === order.length && !manufacturer && !sourceUrl) continue;
    if (
      row.length !== order.length ||
      !brand ||
      !model ||
      !variant ||
      variant.length > 250 ||
      !manufacturerInput.safeParse(manufacturer).success ||
      !makerSourceUrl.safeParse(sourceUrl).success
    )
      throw Error("invalid_reference");
    for (const item of index.get(id(brand, model, variant)) ?? []) {
      if (barcode && !item.barcodes.includes(barcode)) continue;
      mergeMaker(item, { manufacturer, sourceUrl, variant });
      matched.add(item.productId);
    }
  }
  return { records: copy, matched: matched.size };
}
export function reviewKeys(row?: DraftSummary, match?: MatchRecord) {
  if (!row) return ["absent"];
  if (row.stale) return ["stale", "exceptions"];
  const keys: string[] = row.missing.filter((k) => k !== "category" || !row.categoryCheck);
  if (row.photoCheck) keys.push("photoCheck");
  if (row.photoMissing) keys.push("photoMissing");
  if (row.categoryCheck) keys.push("categoryCheck");
  if (row.templateCheck) keys.push("templateCheck");
  if (!keys.length) return ["full"];
  if (keys.length === 1 && keys[0] === "manufacturer" && !match?.ambiguous) keys.push("makerOnly");
  else keys.push("exceptions");
  if (row.reference || match?.maker || match?.photo) keys.push("suggestions");
  return keys;
}
