import { MMARKET_BASE_TEMPLATE_DEFINITIONS } from "./mMarketCatalogFields";
import { catalogCategory } from "./mMarketDraftCatalog";

// The four base marketplace characteristics only. No inferred brand, model or default colour.
// Require the name to remain unique as the editor also checks templates by category name.
const leaves = [
  [3016, "Аксессуары и расходники для водонагревателей"],
  [4037, "Прожекторы"],
  [3882, "Розетки"],
  [3927, "Строительные уровни"],
  [4273, "Фонари"],
] as const;

export const draftSpecTemplates = leaves.flatMap(([id, name]) => {
  const category = catalogCategory(name);
  return category?.id === id ? [{ category, fields: MMARKET_BASE_TEMPLATE_DEFINITIONS }] : [];
});
