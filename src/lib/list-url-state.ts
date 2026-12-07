export type ListUrlField = { key: string; param: string; aliases?: string[]; preference?: boolean };

const getField = (value: unknown, key: string): unknown =>
  key.split(".").reduce<unknown>((item, part) => (item as Record<string, unknown>)?.[part], value);
const putField = <T>(value: T, key: string, next: unknown): T => {
  const [head, tail] = key.split(".");
  return { ...value, [head]: tail ? { ...(getField(value, head) as object), [tail]: next } : next };
};
export const hasListUrl = (params: URLSearchParams, fields: readonly ListUrlField[]) =>
  params.has("list") ||
  fields.some((field) => [field.param, ...(field.aliases ?? [])].some((key) => params.has(key)));

/** A deep link starts a new filter scope, retaining only display preferences. */
export function readListUrl<T>(
  params: URLSearchParams,
  stored: T,
  defaults: T,
  fields: readonly ListUrlField[],
  parse: (raw: string) => T | null,
): T {
  if (!hasListUrl(params, fields)) return stored;
  let value = stored;
  for (const field of fields) {
    if (!field.preference) value = putField(value, field.key, getField(defaults, field.key));
  }
  for (const field of fields) {
    const param = [field.param, ...(field.aliases ?? [])].find((key) => params.has(key));
    if (!param) continue;
    const raw = params.get(param)!;
    const defaultValue = getField(defaults, field.key);
    const decoded =
      typeof defaultValue === "number"
        ? Number(raw)
        : typeof defaultValue === "boolean"
          ? raw === "true" || raw === "1"
          : raw;
    const candidate = parse(JSON.stringify(putField(value, field.key, decoded)));
    if (candidate) value = candidate;
  }
  return value;
}

export function writeListUrl<T>(
  params: URLSearchParams,
  value: T,
  fields: readonly ListUrlField[],
) {
  const next = new URLSearchParams(params);
  next.set("list", "1");
  for (const field of fields) {
    for (const alias of field.aliases ?? []) next.delete(alias);
    next.set(field.param, String(getField(value, field.key) ?? ""));
  }
  return next;
}

export const commonListFields: readonly ListUrlField[] = [
  { key: "storeId", param: "storeId" },
  { key: "search", param: "q", aliases: ["query", "search"] },
  { key: "page", param: "page" },
  { key: "pageSize", param: "pageSize", preference: true },
  { key: "sort.key", param: "sortBy", preference: true },
  { key: "sort.direction", param: "sortDirection", preference: true },
  { key: "viewMode", param: "view", preference: true },
];
