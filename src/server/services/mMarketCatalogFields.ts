export const MMARKET_BASE_TEMPLATE_DEFINITIONS = [
  { key: "mmarket_type", labelRu: "Тип", labelKg: "Түрү", type: "TEXT" },
  { key: "mmarket_color", labelRu: "Цвет", labelKg: "Түсү", type: "TEXT" },
  { key: "mmarket_manufacturer", labelRu: "Производители", labelKg: "Өндүрүүчү", type: "TEXT" },
  { key: "mmarket_model", labelRu: "Модель", labelKg: "Модели", type: "TEXT" },
] as const;

export const normalizeSpecLabel = (value?: string | null) =>
  (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

export const normalizeMMarketSpec = (value: string) => {
  const label = normalizeSpecLabel(value);
  return label === "производитель" ? "производители" : label === "модели" ? "модель" : label;
};

export const toSpecString = (value: unknown): string | null => {
  if (typeof value === "string") {
    return value.trim() || null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(toSpecString).filter(Boolean).join(", ") || null;
  }
  return null;
};
