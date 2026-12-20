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

// Compare complete leaf names, not individual comma fragments such as "маски" in diving equipment.
// A broad family word (e.g. a cosmetic mask) must not match unrelated protective equipment.
const indexed = draftCategories
  .filter((c) => !requiresCategoryContext(c.name))
  .map((c) => ({ c, terms: categoryTerms(c.name) }));
export function proposeCatalogCategory(title: string, type: string, hint: string) {
  const titleKeys = new Set(categoryTerms(title));
  const seen = new Set(categoryTerms(type + " " + hint));
  const text = title.toLowerCase().replace(/ё/g, "е");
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
  const matches = indexed.filter(({ terms, c }) => {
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
