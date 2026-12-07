import { z } from "zod";

import { commonListFields, readListUrl } from "./list-url-state";

export const productListFields = [
  ...commonListFields,
  { key: "category", param: "category" },
  { key: "productType", param: "type" },
  { key: "readiness", param: "readiness" },
  { key: "showArchived", param: "archived" },
];

const productTypeFilterSchema = z.enum(["all", "product", "bundle"]);
export const productReadinessFilterSchema = z.enum([
  "all",
  "missingBarcode",
  "missingImage",
  "missingPrice",
  "missingCost",
  "lowStock",
  "outOfStock",
  "negativeStock",
]);
const productViewModeSchema = z.enum(["table", "grid"]);
export const productSortKeySchema = z.enum([
  "updatedAt",
  "sku",
  "image",
  "name",
  "category",
  "unit",
  "onHandQty",
  "salePrice",
  "avgCost",
  "barcodes",
  "stores",
]);
const productSortDirectionSchema = z.enum(["asc", "desc"]);
const productVisibleColumnSchema = z.enum([
  "sku",
  "image",
  "name",
  "category",
  "unit",
  "onHandQty",
  "salePrice",
  "wholesalePrice",
  "avgCost",
  "barcodes",
  "readiness",
  "stores",
]);
export const defaultProductVisibleColumns = [
  "image",
  "name",
  "onHandQty",
  "salePrice",
  "readiness",
] as const;
const productsDefaultSortVersion = 4;
const productsTableStateSchema = z.object({
  search: z.string(),
  category: z.string(),
  productType: productTypeFilterSchema,
  readiness: productReadinessFilterSchema.optional().default("all"),
  storeId: z.string(),
  showArchived: z.boolean(),
  viewMode: productViewModeSchema,
  page: z.number().int().min(1).optional().default(1),
  pageSize: z.number().int().min(1).max(200),
  defaultSortVersion: z.number().int().optional().default(productsDefaultSortVersion),
  sort: z.object({
    key: productSortKeySchema,
    direction: productSortDirectionSchema,
  }),
  visibleColumns: z
    .array(productVisibleColumnSchema)
    .optional()
    .default([...defaultProductVisibleColumns]),
});

export type ProductsTableState = z.infer<typeof productsTableStateSchema>;
export type ProductVisibleColumnKey = z.infer<typeof productVisibleColumnSchema>;

const migrateProductsTableState = (
  state: ProductsTableState,
  rawDefaultSortVersion?: unknown,
): ProductsTableState => {
  const version =
    typeof rawDefaultSortVersion === "number" && Number.isFinite(rawDefaultSortVersion)
      ? rawDefaultSortVersion
      : 0;
  if (version >= productsDefaultSortVersion) {
    return state;
  }
  return {
    ...state,
    defaultSortVersion: productsDefaultSortVersion,
    sort: {
      key: "updatedAt",
      direction: "desc",
    },
  };
};

export const defaultProductsTableState: ProductsTableState = {
  search: "",
  category: "",
  productType: "all",
  readiness: "all",
  storeId: "",
  showArchived: false,
  viewMode: "table",
  page: 1,
  pageSize: 25,
  defaultSortVersion: productsDefaultSortVersion,
  sort: {
    key: "updatedAt",
    direction: "desc",
  },
  visibleColumns: [...defaultProductVisibleColumns],
};

export function normalizeProductsTableState(input: unknown): ProductsTableState | null {
  const parsed = productsTableStateSchema.safeParse(input);
  if (!parsed.success) return null;
  const version = input && typeof input === "object"
    ? (input as { defaultSortVersion?: unknown }).defaultSortVersion
    : undefined;
  return migrateProductsTableState(parsed.data, version);
}

export const parseProductsTableState = (raw: string): ProductsTableState | null => {
  try {
    return normalizeProductsTableState(JSON.parse(raw));
  } catch {
    return null;
  }
};

export type ProductsQueryState = Pick<ProductsTableState,
  "search" | "category" | "productType" | "readiness" | "storeId" | "showArchived" | "page" | "pageSize" | "sort"
>;

export function getProductsBootstrapInput(state: ProductsQueryState, canManageProducts: boolean) {
  return {
    search: state.search || undefined,
    category: state.category || undefined,
    type: state.productType,
    includeArchived: canManageProducts ? state.showArchived : undefined,
    readiness: state.readiness === "all" ? undefined : state.readiness,
    storeId: state.storeId || undefined,
    includeContextDetails: false,
    page: state.page,
    pageSize: state.pageSize,
    sortKey: state.sort.key,
    sortDirection: state.sort.direction,
  };
}

export function productsTableStateFromUrl(searchParams: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(searchParams)) {
    if (value !== undefined) params.set(name, Array.isArray(value) ? (value[0] ?? "") : value);
  }
  return readListUrl(
    params, defaultProductsTableState, defaultProductsTableState, productListFields, parseProductsTableState,
  );
}
