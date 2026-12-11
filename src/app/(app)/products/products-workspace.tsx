"use client";

import { liveQueryRefreshOptions } from "@/lib/live-query";
import { useIsMobile } from "@/hooks/useIsMobile";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef, OnChangeFn, SortingState } from "@tanstack/react-table";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { useEffectivePermissions } from "@/lib/useEffectivePermissions";
import { useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ProductDescriptionGenerationJobStatus,
  ProductDescriptionGenerationSource,
} from "@prisma/client";

import { useScopedListState } from "@/lib/useScopedListState";
import { productsMobileEntryParam } from "@/lib/products-mobile-entry";
import {
  defaultProductsTableState,
  getProductsBootstrapInput,
  normalizeProductsTableState,
  parseProductsTableState,
  productListFields,
  productSortKeySchema,
  productsListPreferencesCookie,
  productsSavedViewsStoragePrefix,
  productsTableStoragePrefix,
  serializeProductsListPreferences,
  type productReadinessFilterSchema,
  type ProductVisibleColumnKey,
} from "@/lib/products-table-state";
import { cn } from "@/lib/utils";
import { ListViewOptions, ListToolbar, FilterField } from "@/components/list-toolbar";
import { ProductListSearch } from "@/components/products/product-list-search";
import { ProductListPhoto } from "@/components/products/product-list-photo";
import { ProductPhotoSearchButton } from "@/components/products/product-photo-search";
import { PageHeader } from "@/components/page-header";
import { SubscriptionFeatureAvailability } from "@/components/billing/subscription-feature-lock";
import { ColumnVisibilityMenu } from "@/components/column-visibility-menu";
import {
  isDescriptionGenerationJobRunning,
  ProductDescriptionGenerationProgress,
} from "@/components/product-description-generation-progress";
import { ProductDuplicateDialog } from "@/components/products/product-duplicate-dialog";
import { useQuickProductDuplicate } from "@/components/products/use-quick-product-duplicate";
import { SavedTableViews } from "@/components/saved-table-views";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useSse } from "@/lib/useSse";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/spinner";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { RowActions } from "@/components/row-actions";
import { InlineEditableCell, InlineEditTableProvider } from "@/components/table/InlineEditableCell";
import { Alert } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { FormActions } from "@/components/form-layout";
import {
  AddIcon,
  ArchiveIcon,
  ChevronDownIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  EmptyIcon,
  GridViewIcon,
  MoreIcon,
  PriceIcon,
  PrintIcon,
  RestoreIcon,
  SparklesIcon,
  StoresIcon,
  TableViewIcon,
  TagIcon,
  ViewIcon,
} from "@/components/icons";
import { type DownloadFormat } from "@/lib/fileExport";
import {
  buildBarcodeLabelPrintItems,
  hasPrintableBarcode,
  type BarcodePrintProduct,
} from "@/lib/barcodePrint";
import { downloadPdfBlob, fetchPdfBlob, printPdfBlob } from "@/lib/pdfClient";
import { qzTrayErrorMessageKey } from "@/lib/qzTrayError";
import {
  PRICE_TAG_ROLL_DEFAULTS,
  PRICE_TAG_ROLL_LIMITS,
  PRICE_TAG_TEMPLATES,
  ROLL_PRICE_TAG_TEMPLATE,
  isRollPriceTagTemplate,
} from "@/lib/priceTags";
import {
  buildSavedLabelPrintValues,
  resolveLabelPrintDispatch,
  resolveLabelPrintFlowAction,
} from "@/lib/labelPrintFlow";
import { trpc } from "@/lib/trpc";
import { useNativePlatform } from "@/lib/native/useNativePlatform";
import { translateError } from "@/lib/translateError";
import { updateSelectedProductArchiveState } from "@/lib/productBulkActions";
import { normalizeCurrencyCode } from "@/lib/currency";
import { formatCurrency } from "@/lib/i18nFormat";
import { defaultLocale, normalizeLocale } from "@/lib/locales";
import { isAiDescriptionGenerationEnabled, isAiFeaturesEnabled } from "@/lib/featureFlags";
import {
  buildScopedStorageKey,
  useScopedLocalStorageState,
} from "@/lib/useScopedLocalStorageState";
import {
  createSavedTableView,
  findMatchingSavedTableView,
  overwriteSavedTableView,
  parseSavedTableViews,
  renameSavedTableView,
} from "@/lib/saved-table-views";
import {
  inlineEditRegistry,
  type InlineMutationOperation,
  type InlineProductsContext,
} from "@/lib/inlineEdit/registry";
import { useToast } from "@/components/ui/toast";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import type { getProductsBootstrap } from "@/server/services/products/read";

function ProductDialogLoading() {
  const tCommon = useTranslations("common");
  return (
    <div role="status" className="fixed inset-x-0 bottom-[var(--mobile-bottom-safe-area)] z-50 mx-auto mb-4 flex w-fit items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm shadow-sm">
      <Spinner className="h-4 w-4" />
      {tCommon("loading")}
    </div>
  );
}

const ProductDeletionDialog = dynamic(
  () => import("@/components/products/product-deletion-dialog").then((module) => module.ProductDeletionDialog),
  { loading: ProductDialogLoading },
);
const ProductStorePreparationDialog = dynamic(
  () => import("@/components/products/product-store-preparation-dialog").then((module) => module.ProductStorePreparationDialog),
  { loading: ProductDialogLoading },
);
const CatalogDiscountDialog = dynamic(
  () => import("@/components/products/catalog-discount-dialog").then((module) => module.CatalogDiscountDialog),
  { loading: ProductDialogLoading },
);
const BranchPriceDialog = dynamic(
  () => import("@/components/products/branch-price-dialog").then((module) => module.BranchPriceDialog),
  { loading: ProductDialogLoading },
);
const WarehousePriceLinksDialog = dynamic(
  () => import("@/components/products/warehouse-price-links-dialog").then((module) => module.WarehousePriceLinksDialog),
  { loading: ProductDialogLoading },
);

type ProductSortKey =
  | "updatedAt"
  | "sku"
  | "image"
  | "name"
  | "category"
  | "unit"
  | "onHandQty"
  | "salePrice"
  | "avgCost"
  | "barcodes"
  | "stores";

type ProductSortDirection = "asc" | "desc";
type ProductReadinessBadgeVariant = "muted" | "warning" | "danger";
type ProductActionSurface = "table" | "grid" | "mobile";

const CATEGORY_IN_USE_DETAILS_PREFIX = "categoryInUseDetails:";

type CategoryRemovalUsageDetails = {
  activeProducts?: number;
  selectedStoreActiveProducts?: number;
  otherStoreActiveProducts?: number;
  archivedProducts?: number;
  templates?: number;
};

const parseCategoryRemovalUsageDetails = (message: string): CategoryRemovalUsageDetails | null => {
  if (!message.startsWith(CATEGORY_IN_USE_DETAILS_PREFIX)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      decodeURIComponent(message.slice(CATEGORY_IN_USE_DETAILS_PREFIX.length)),
    ) as CategoryRemovalUsageDetails;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

const legacyProductsPrintModalEnabled = process.env.NODE_ENV !== "production";

const defaultSortDirectionByKey: Record<ProductSortKey, ProductSortDirection> = {
  updatedAt: "desc",
  sku: "asc",
  image: "asc",
  name: "asc",
  category: "asc",
  unit: "asc",
  onHandQty: "desc",
  salePrice: "desc",
  avgCost: "desc",
  barcodes: "asc",
  stores: "asc",
};

const aiArrangeCategoriesBatchSize = 25;
const aiFeaturesVisuallyDisabled = !isAiFeaturesEnabled();
const aiDescriptionGenerationDisabled = !isAiDescriptionGenerationEnabled();
const customCategorySelectValue = "__custom__";
const clearCategorySelectValue = "__clear__";
const priceTagQuickQuantities = [1, 2, 3, 5] as const;
const productExportColumnKeys = [
  "sku",
  "name",
  "unit",
  "categories",
  "description",
  "basePriceKgs",
  "wholesalePriceKgs",
  "purchasePriceKgs",
  "avgCostKgs",
  "minStock",
  "onHandQty",
  "stockScope",
  "images",
  "variants",
  "barcodes",
] as const;
type ProductExportColumnKey = (typeof productExportColumnKeys)[number];

const normalizeProductCategoryKey = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru-RU");

type AiArrangeCategoriesProgressState = {
  status: "running" | "done" | "error";
  totalCount: number;
  processedCount: number;
  scannedCount: number;
  eligibleCount: number;
  updatedCount: number;
  skippedCount: number;
  batchIndex: number;
  batchCount: number;
  startedAt: number;
  errorMessage: string | null;
};

export type InitialProducts = {
  scope: { id: string; organizationId: string; role: string; isOrgOwner: boolean; isPlatformOwner: boolean };
  input: ReturnType<typeof getProductsBootstrapInput>;
  data: Awaited<ReturnType<typeof getProductsBootstrap>>;
  fetchedAt: number;
  serverSearch?: string;
};

const ProductsPage = ({ initialProducts }: { initialProducts?: InitialProducts } = {}) => {
  const t = useTranslations("products");
  const isMobile = useIsMobile();
  const nativePlatform = useNativePlatform();
  const tInventory = useTranslations("inventory");
  const tCommon = useTranslations("common");
  const tWorkspace = useTranslations("workspace");
  const tErrors = useTranslations("errors");
  const tPrinting = useTranslations("printingSettings");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, status: sessionStatus } = useSession();
  const sessionUser = session?.user;
  const [checkedInitialProducts, setCheckedInitialProducts] = useState<InitialProducts>();
  const initialScope = initialProducts?.scope;
  const sessionMatchesInitialScope = Boolean(
    initialScope && sessionUser && initialScope.id === sessionUser.id &&
    initialScope.organizationId === sessionUser.organizationId && initialScope.role === sessionUser.role &&
    initialScope.isOrgOwner === Boolean(sessionUser.isOrgOwner) &&
    initialScope.isPlatformOwner === Boolean(sessionUser.isPlatformOwner),
  );
  const serverList = initialProducts && checkedInitialProducts !== initialProducts &&
    ((!sessionUser && sessionStatus === "loading") || sessionMatchesInitialScope)
    ? initialProducts
    : undefined;
  const listUser = sessionUser ?? serverList?.scope;
  const serverSearch = serverList?.serverSearch;
  const role = sessionUser?.role;
  const isAdmin = role === "ADMIN";
  const effectivePermissions = useEffectivePermissions();
  const canManageProducts = effectivePermissions.can("manageProducts");
  const canViewCost = effectivePermissions.can("viewProductCost");
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const canSelectProducts = canManageProducts;
  const canManagePrices = canManageProducts;
  const billing = trpc.billing.features.useQuery(undefined, {
    enabled: Boolean(session),
    staleTime: 60_000,
  });
  const features = billing.data?.featureFlags;
  const canBulkProducts =
    canManageProducts && Boolean(billing.data?.access.hasAccess && features?.bulkProducts);
  const canBulkAi =
    canManageProducts && Boolean(billing.data?.access.hasAccess && features?.bulkAiContent);
  const canBulkPrices = canManagePrices && Boolean(billing.data?.access.hasAccess && features?.priceBooks);
  const canAssortments =
    canManageProducts && Boolean(billing.data?.access.hasAccess && features?.assortments);
  const canUseBundles = canManageProducts && Boolean(billing.data?.access.hasAccess && features?.bundles);
  const canExpandedExports = Boolean(features?.exports);
  const canRawExport =
    canExpandedExports ||
    Boolean(features?.rawDataExport && (isAdmin || session?.user?.isOrgOwner));
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const trpcUtils = trpc.useUtils();
  const productsBootstrapUtils = useMemo(() => trpcUtils.products.bootstrap, [trpcUtils]);
  const productsListUtils = useMemo(() => trpcUtils.products.list, [trpcUtils]);
  const inventoryListUtils = useMemo(() => trpcUtils.inventory.list, [trpcUtils]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [categoryInputValue, setCategoryInputValue] = useState("");
  const [categoryToRemove, setCategoryToRemove] = useState("");
  const [bulkCategoryOpen, setBulkCategoryOpen] = useState(false);
  const [bulkCategoryMode, setBulkCategoryMode] = useState<"existing" | "custom" | "clear">(
    "existing",
  );
  const [bulkCategoryValue, setBulkCategoryValue] = useState("");
  const [bulkStorePriceOpen, setBulkStorePriceOpen] = useState(false);
  const [branchPriceSelection, setBranchPriceSelection] = useState<{
    sourceStoreId: string;
    products: Array<{ id: string; name: string }>;
    getReturnFocus: () => HTMLElement | null;
  } | null>(null);
  const [warehousePriceStoreId, setWarehousePriceStoreId] = useState<string | null>(null);
  const productsActionsTriggerRef = useRef<HTMLButtonElement>(null);
  const warehousePriceFocusRef = useRef<HTMLElement | null>(null);
  const [catalogDiscountMode, setCatalogDiscountMode] = useState<"APPLY" | "REMOVE" | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const pendingBulkConfirmationRef = useRef<(() => void) | null>(null);
  const bulkArchiveRunningRef = useRef(false);
  const [bulkArchiveRunning, setBulkArchiveRunning] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<DownloadFormat>("csv");
  const [selectedExportColumns, setSelectedExportColumns] = useState<ProductExportColumnKey[]>([
    ...productExportColumnKeys,
  ]);
  const [assignExistingOpen, setAssignExistingOpen] = useState(false);
  const [assignExistingSearch, setAssignExistingSearch] = useState("");
  const [assignExistingSelectedIds, setAssignExistingSelectedIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectingAllResults, setSelectingAllResults] = useState(false);
  const [arrangeCategoriesProgress, setArrangeCategoriesProgress] =
    useState<AiArrangeCategoriesProgressState | null>(null);
  const [arrangeCategoriesElapsedSeconds, setArrangeCategoriesElapsedSeconds] = useState(0);
  const [descriptionGenerationJobId, setDescriptionGenerationJobId] = useState<string | null>(null);
  const [printSetupOpen, setPrintSetupOpen] = useState(false);
  const [quickPrintLoading, setQuickPrintLoading] = useState(false);
  // Dev-only fallback for the old all-in-one print modal. Normal product and inventory
  // actions must use the saved-profile quick print flow instead.
  const [legacyProductsPrintModalOpen, setLegacyProductsPrintModalOpen] = useState(false);
  const [printQueue, setPrintQueue] = useState<string[]>([]);
  const [printAdvancedOpen, setPrintAdvancedOpen] = useState(false);
  const [exportImagesProgress, setExportImagesProgress] = useState<{
    status: "running" | "zipping" | "done" | "error";
    done: number;
    total: number;
    currentName: string;
    elapsedSeconds: number;
    startedAt: number;
  } | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [storePreparationTarget, setStorePreparationTarget] = useState<{
    id: string;
    name: string;
    sku: string;
    sourceStoreId?: string;
  } | null>(null);
  const productMoreTriggersRef = useRef(
    new Map<string, Map<ProductActionSurface, HTMLButtonElement>>(),
  );
  const storePreparationFocusProductIdRef = useRef<string | null>(null);
  const storePreparationReturnFocusRef = useRef<HTMLElement | null>(null);
  const getVisibleProductMoreTrigger = useCallback((productId: string) => {
    const triggers = productMoreTriggersRef.current.get(productId);
    return [...(triggers?.values() ?? [])].find(
      (node) => node.isConnected && node.getClientRects().length > 0,
    ) ?? null;
  }, []);
  const refreshStorePreparationReturnFocus = useCallback(() => {
    const productId = storePreparationFocusProductIdRef.current;
    storePreparationReturnFocusRef.current = productId ? getVisibleProductMoreTrigger(productId) : null;
  }, [getVisibleProductMoreTrigger]);
  const getProductMoreTriggerRef = useCallback(
    (productId: string, surface: ProductActionSurface) => {
      let registeredNode: HTMLButtonElement | null = null;
      return (node: HTMLButtonElement | null) => {
        const triggers = productMoreTriggersRef.current.get(productId);
        if (node) {
          const next = triggers ?? new Map<ProductActionSurface, HTMLButtonElement>();
          next.set(surface, node);
          productMoreTriggersRef.current.set(productId, next);
        } else if (triggers?.get(surface) === registeredNode) {
          triggers.delete(surface);
          if (!triggers.size) productMoreTriggersRef.current.delete(productId);
        }
        registeredNode = node;
        refreshStorePreparationReturnFocus();
      };
    },
    [refreshStorePreparationReturnFocus],
  );
  useEffect(refreshStorePreparationReturnFocus);
  const quickDuplicate = useQuickProductDuplicate();
  const inlineEditingEnabled = true;

  const productsTableStorageKey = useMemo(
    () =>
      buildScopedStorageKey({
        prefix: productsTableStoragePrefix,
        organizationId: listUser?.organizationId,
        userId: listUser?.id,
      }),
    [listUser?.id, listUser?.organizationId],
  );
  const {
    value: productsTableState,
    setValue: setProductsTableState,
    isReady: productsTableStateReady,
    hasStoredValue: hasStoredProductsTableState,
  } = useScopedListState({
    pathname: "/products",
    fields: productListFields,
    storageKey: productsTableStorageKey,
    defaultValue: defaultProductsTableState,
    parse: parseProductsTableState,
    serverSearch,
    transientParam: productsMobileEntryParam,
  });
  const defaultProductsSavedViewsState = useMemo(
    () => ({ views: [], defaultViewId: null, activeViewId: null }),
    [],
  );
  const productsSavedViewsStorageKey = useMemo(
    () =>
      buildScopedStorageKey({
        prefix: productsSavedViewsStoragePrefix,
        organizationId: session?.user?.organizationId,
        userId: session?.user?.id,
      }),
    [session?.user?.id, session?.user?.organizationId],
  );
  const productsReturnStateStorageKey = useMemo(
    () =>
      buildScopedStorageKey({
        prefix: "products-return-state",
        organizationId: session?.user?.organizationId,
        userId: session?.user?.id,
      }),
    [session?.user?.id, session?.user?.organizationId],
  );
  const parseProductsSavedViews = useCallback(
    (raw: string) => parseSavedTableViews(raw, normalizeProductsTableState),
    [],
  );
  const {
    value: productsSavedViewsState,
    setValue: setProductsSavedViewsState,
    isReady: productsSavedViewsReady,
  } = useScopedLocalStorageState({
    storageKey: productsSavedViewsStorageKey,
    defaultValue: defaultProductsSavedViewsState,
    parse: parseProductsSavedViews,
  });
  const search = productsTableState.search;
  const category = productsTableState.category;
  const productType = productsTableState.productType;
  const readiness = productsTableState.readiness;
  const rawStoreId = productsTableState.storeId;
  const showArchived = productsTableState.showArchived;
  const viewMode = productsTableState.viewMode;
  const productsPage = productsTableState.page;
  const productsPageSize = productsTableState.pageSize;
  const productSort = productsTableState.sort;
  useEffect(() => {
    if (nativePlatform !== "web" || !productsTableStateReady || !sessionUser?.id || !sessionUser.organizationId) return;
    const value = encodeURIComponent(serializeProductsListPreferences(
      { id: sessionUser.id, organizationId: sessionUser.organizationId },
      { pageSize: productsPageSize, sort: { key: productSort.key, direction: productSort.direction }, viewMode },
    ));
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    try {
      document.cookie = `${productsListPreferencesCookie}=${value}; Path=/products; Max-Age=2592000; SameSite=Lax${secure}`;
    } catch {
      // Local state still works in browsers that block preference cookies.
    }
  }, [
    nativePlatform, productsTableStateReady, sessionUser?.id, sessionUser?.organizationId,
    productsPageSize, productSort.key, productSort.direction, viewMode,
  ]);
  const visibleProductColumns = productsTableState.visibleColumns;
  const productsListSearch = searchParams?.toString() ?? "";
  const productsListReturnPath = productsListSearch
    ? `/products?${productsListSearch}`
    : "/products";
  const setProductsPage = useCallback(
    (nextValue: number) =>
      setProductsTableState((current) => ({
        ...current,
        page: nextValue,
      })),
    [setProductsTableState],
  );
  const setSearch = useCallback(
    (nextValue: string) =>
      setProductsTableState((current) => ({
        ...current,
        search: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setCategory = useCallback(
    (nextValue: string) =>
      setProductsTableState((current) => ({
        ...current,
        category: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setProductType = useCallback(
    (nextValue: "all" | "product" | "bundle") =>
      setProductsTableState((current) => ({
        ...current,
        productType: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setReadiness = useCallback(
    (nextValue: z.infer<typeof productReadinessFilterSchema>) =>
      setProductsTableState((current) => ({
        ...current,
        readiness: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setStoreId = useCallback(
    (nextValue: string) =>
      setProductsTableState((current) => ({
        ...current,
        storeId: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setShowArchived = useCallback(
    (nextValue: boolean) =>
      setProductsTableState((current) => ({
        ...current,
        showArchived: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const setViewMode = useCallback(
    (nextValue: "table" | "grid") =>
      setProductsTableState((current) => ({
        ...current,
        viewMode: nextValue,
      })),
    [setProductsTableState],
  );
  const setProductsPageSize = useCallback(
    (nextValue: number) =>
      setProductsTableState((current) => ({
        ...current,
        pageSize: nextValue,
        page: 1,
      })),
    [setProductsTableState],
  );
  const toggleVisibleProductColumn = useCallback(
    (columnKey: ProductVisibleColumnKey) =>
      setProductsTableState((current) => ({
        ...current,
        visibleColumns: current.visibleColumns.includes(columnKey)
          ? current.visibleColumns.filter((value) => value !== columnKey)
          : [...current.visibleColumns, columnKey],
      })),
    [setProductsTableState],
  );
  const matchingProductsSavedView = useMemo(
    () => findMatchingSavedTableView(productsSavedViewsState.views, productsTableState, productsSavedViewsState.activeViewId),
    [productsSavedViewsState.views, productsSavedViewsState.activeViewId, productsTableState],
  );
  const baseProductColumnOptions = useMemo(
    () => [
      { key: "sku", label: t("sku") },
      { key: "image", label: t("imageLabel") },
      { key: "name", label: t("name"), required: true },
      { key: "category", label: t("category") },
      { key: "unit", label: t("unit") },
      { key: "onHandQty", label: tInventory("onHand") },
      { key: "salePrice", label: t("salePrice") },
      { key: "wholesalePrice", label: t("wholesalePrice") },
      { key: "avgCost", label: t("avgCost") },
      { key: "barcodes", label: t("barcodes") },
      { key: "readiness", label: t("readinessColumn") },
      { key: "stores", label: t("stores") },
    ],
    [t, tInventory],
  );
  const listRole = listUser?.role;
  const productsBootstrapInput = useMemo(
    () => getProductsBootstrapInput({
      search,
      category,
      productType,
      readiness,
      storeId: rawStoreId,
      showArchived,
      page: productsPage,
      pageSize: productsPageSize,
      sort: { key: productSort.key, direction: productSort.direction },
    }, listRole === "ADMIN" || listRole === "MANAGER"),
    [
      category,
      listRole,
      productSort.direction,
      productSort.key,
      productType,
      readiness,
      productsPage,
      productsPageSize,
      search,
      showArchived,
      rawStoreId,
    ],
  );
  const canQueryProducts = Boolean(sessionUser && productsTableStateReady);
  const initialMatch = serverList && (productsTableStateReady || serverSearch !== undefined) &&
    JSON.stringify(serverList.input) === JSON.stringify(productsBootstrapInput) &&
    (!canQueryProducts || productsBootstrapUtils.getData(productsBootstrapInput) === undefined)
    ? serverList
    : undefined;
  const productsBootstrapQuery = trpc.products.bootstrap.useQuery(productsBootstrapInput, {
    enabled: canQueryProducts && !initialMatch,
    keepPreviousData: true,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    trpc: { abortOnUnmount: true },
  });
  useEffect(() => {
    // The server result may paint the list while NextAuth is loading, but
    // only an authenticated, matching session can put it into the query cache.
    if (!canQueryProducts || !initialProducts || checkedInitialProducts === initialProducts) return;
    if (sessionMatchesInitialScope && initialMatch && productsBootstrapUtils.getData(productsBootstrapInput) === undefined) {
      productsBootstrapUtils.setData(productsBootstrapInput, initialMatch.data, { updatedAt: initialMatch.fetchedAt });
    }
    setCheckedInitialProducts(initialProducts);
  }, [canQueryProducts, checkedInitialProducts, initialMatch, initialProducts, productsBootstrapInput, productsBootstrapUtils, sessionMatchesInitialScope]);
  // React Query can retain the previous page during pagination. Store changes
  // require a response authorized for the new selection before showing rows.
  const bootstrapResult = (canQueryProducts ? productsBootstrapQuery.data : undefined) ?? initialMatch?.data;
  const productsData = bootstrapResult?.requestedStoreId === (rawStoreId || null)
    ? bootstrapResult
    : undefined;
  const storeId = productsData?.selectedStoreId ?? "";
  const productsError = canQueryProducts ? productsBootstrapQuery.error : null;
  const productsLoading = !productsError && !productsData;
  const productsCategoriesQuery = trpc.productCategories.list.useQuery(undefined, {
    enabled: canQueryProducts && !productsLoading,
    staleTime: 60_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    trpc: { abortOnUnmount: true },
  });
  const stores = useMemo(
    () => productsData?.stores ?? [],
    [productsData?.stores],
  );
  const lastStoreScope = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!productsData) return;
    const scope = JSON.stringify(stores.map((store) => store.id).sort());
    const previousScope = lastStoreScope.current;
    lastStoreScope.current = scope;
    if (previousScope !== undefined && scope !== previousScope) {
      void productsBootstrapUtils.invalidate(undefined, undefined, liveQueryRefreshOptions);
      void trpcUtils.stores.list.invalidate();
    }
  }, [productsBootstrapUtils, productsData, stores, trpcUtils]);
  const selectedStore = useMemo(
    () => stores.find((store) => store.id === storeId) ?? null,
    [storeId, stores],
  );
  const canReadWarehousePrices =
    nativePlatform === "web" &&
    canManagePrices &&
    Boolean(billing.data?.access.hasAccess && features?.storePrices) &&
    Boolean(selectedStore);
  const canEditBranchPrices = canReadWarehousePrices && stores.length > 1;
  const canConfigureWarehousePrices = canEditBranchPrices && isAdmin;
  const warehousePrices = trpc.storePrices.warehousePriceLinks.useQuery(
    { storeId },
    { enabled: canReadWarehousePrices, staleTime: 60_000 },
  );
  const activeWarehousePrices = canReadWarehousePrices ? warehousePrices.data : undefined;
  const warehouseSource = activeWarehousePrices?.incomingSource;
  const warehouseTargetCount = activeWarehousePrices?.outgoingTargetCount ?? 0;
  const warehousePriceStatus = activeWarehousePrices?.receivesPrices
    ? warehouseSource ? t("warehousePrices.incoming", { store: warehouseSource.name }) : t("warehousePrices.incomingRestricted")
    : warehouseTargetCount > 0
      ? t("warehousePrices.outgoing", { count: warehouseTargetCount })
      : null;
  const warehousePriceEditHint = activeWarehousePrices?.receivesPrices
    ? t("warehousePrices.individualEdit")
    : warehouseTargetCount > 0
      ? t("warehousePrices.sourceEdit")
      : undefined;
  const openWarehousePriceLinks = (trigger: HTMLElement | null) => {
    warehousePriceFocusRef.current = trigger;
    setWarehousePriceStoreId(storeId);
  };
  const openBranchPrices = useCallback(
    (rows: Array<{ id: string; name: string }>, getReturnFocus: () => HTMLElement | null) => {
      if (canEditBranchPrices && rows.length) {
        setBranchPriceSelection({ sourceStoreId: storeId, products: rows, getReturnFocus });
      }
    },
    [canEditBranchPrices, storeId],
  );
  const editableCostHint = nativePlatform === "web" ? t("branchPrices.costScope") : undefined;
  const persistProductsReturnState = useCallback(() => {
    if (typeof window === "undefined" || !productsReturnStateStorageKey) {
      return;
    }
    try {
      window.sessionStorage.setItem(
        productsReturnStateStorageKey,
        JSON.stringify({ pageScrollY: window.scrollY }),
      );
    } catch {
      // Best-effort restore only.
    }
  }, [productsReturnStateStorageKey]);
  const buildProductListLaunchedHref = useCallback(
    (pathname: string, paramsInit?: Record<string, string>) => {
      const params = new URLSearchParams(paramsInit);
      params.set("returnTo", productsListReturnPath);
      if (storeId) {
        params.set("storeId", storeId);
      }
      const query = params.toString();
      return query ? `${pathname}?${query}` : pathname;
    },
    [productsListReturnPath, storeId],
  );
  const enableSku = selectedStore?.enableSku ?? true;
  const enableBarcode = selectedStore?.enableBarcode ?? true;
  const wholesalePricesEnabled = Boolean(
    storeId && productsData?.list.priceTypesEnabled,
  );
  const productSearchPlaceholder = useMemo(() => {
    if (enableSku && enableBarcode) {
      return t("searchPlaceholderFull");
    }
    if (enableSku) {
      return t("searchPlaceholder");
    }
    if (enableBarcode) {
      return t("searchPlaceholderNameBarcode");
    }
    return t("searchPlaceholderNameOnly");
  }, [enableBarcode, enableSku, t]);
  const productColumnOptions = useMemo(
    () =>
      baseProductColumnOptions.filter((column) => {
        if (column.key === "avgCost") return canViewCost;
        if (column.key === "wholesalePrice") return wholesalePricesEnabled;
        if (column.key === "sku") {
          return enableSku;
        }
        if (column.key === "barcodes") {
          return enableBarcode;
        }
        return true;
      }),
    [baseProductColumnOptions, canViewCost, enableBarcode, enableSku, wholesalePricesEnabled],
  );
  const productExportColumns = useMemo(
    () =>
      productExportColumnKeys
        .filter((key) => canViewCost || !["avgCostKgs", "purchasePriceKgs"].includes(key))
        .filter((key) => key !== "wholesalePriceKgs" || Boolean(storeId && wholesalePricesEnabled))
        .map((key) => ({
          key,
          label: t(`exportColumns.${key}`),
        })),
    [t, canViewCost, storeId, wholesalePricesEnabled],
  );
  const selectedExportColumnSet = useMemo(
    () => new Set(selectedExportColumns),
    [selectedExportColumns],
  );
  const visibleColumnSignature = visibleProductColumns.join("|");
  const visibleProductColumnSet = useMemo(
    () =>
      new Set<ProductVisibleColumnKey>(
        (visibleColumnSignature.split("|") as ProductVisibleColumnKey[]).filter((column) => {
          if (column === "wholesalePrice") return wholesalePricesEnabled;
          if (column === "sku") {
            return enableSku;
          }
          if (column === "barcodes") {
            return enableBarcode;
          }
          return true;
        }),
      ),
    [enableBarcode, enableSku, visibleColumnSignature, wholesalePricesEnabled],
  );
  useEffect(() => {
    if (!enableBarcode && readiness === "missingBarcode") {
      setReadiness("all");
    }
  }, [enableBarcode, readiness, setReadiness]);
  const defaultPrintStoreId =
    storeId ||
    stores.find((store) => Boolean(store.printerSettings?.id))?.id ||
    (stores.length === 1 ? (stores[0]?.id ?? "") : "");
  const printPreviewStore = useMemo(
    () => stores.find((store) => store.id === defaultPrintStoreId) ?? selectedStore,
    [defaultPrintStoreId, selectedStore, stores],
  );
  const rollPreviewPriceText = printPreviewStore
    ? formatCurrency(0, locale, normalizeCurrencyCode(printPreviewStore.currencyCode))
    : t("rollPreviewPriceUnavailable");
  const printProfileQuery = trpc.stores.hardware.useQuery(
    { storeId: defaultPrintStoreId },
    { enabled: Boolean(sessionUser && defaultPrintStoreId) },
  );
  const printProfileSettings = printProfileQuery.data?.settings;
  const products = useMemo(
    () => productsData?.list.items ?? [],
    [productsData?.list.items],
  );
  useEffect(() => {
    if (
      !productsReturnStateStorageKey ||
      !productsTableStateReady ||
      productsBootstrapQuery.isLoading
    ) {
      return;
    }
    let pageScrollY = 0;
    try {
      const raw = window.sessionStorage.getItem(productsReturnStateStorageKey);
      if (!raw) {
        return;
      }
      window.sessionStorage.removeItem(productsReturnStateStorageKey);
      const parsed = JSON.parse(raw) as { pageScrollY?: unknown };
      pageScrollY =
        typeof parsed.pageScrollY === "number" && Number.isFinite(parsed.pageScrollY)
          ? Math.max(0, parsed.pageScrollY)
          : 0;
    } catch {
      return;
    }
    window.requestAnimationFrame(() => window.scrollTo({ top: pageScrollY }));
  }, [
    productsBootstrapQuery.isLoading,
    products.length,
    productsReturnStateStorageKey,
    productsTableStateReady,
  ]);
  const productsTotal = productsData?.list.total ?? 0;
  const hasProductFilters = Boolean(
    search.trim() || category || readiness !== "all" || productType !== "all" ||
      (canManageProducts && showArchived),
  );
  const activeStoreCardCount = productsData?.activeStoreCardCount;
  const storeCardCountLabel =
    activeStoreCardCount == null
      ? undefined
      : tCommon.markup("storeCardCountLabel", {
          count: activeStoreCardCount,
          amount: (text) => text,
        });
  const resultCountLabel = hasProductFilters
    ? [storeCardCountLabel, t("filteredCardCount", { count: productsTotal })]
        .filter(Boolean)
        .join(" · ")
    : storeCardCountLabel ?? t("catalogCardCount", { count: productsTotal });
  const assignExistingProductsQuery = trpc.products.list.useQuery(
    {
      search: assignExistingSearch.trim() || undefined,
      page: 1,
      pageSize: 12,
      includeArchived: false,
      sortKey: "name",
      sortDirection: "asc",
    },
    {
      enabled: assignExistingOpen && canManageProducts && Boolean(storeId),
      keepPreviousData: true,
    },
  );
  const assignProductsToStoreMutation = trpc.products.assignToStore.useMutation({
    onSuccess: async (result) => {
      await Promise.all([
        productsBootstrapQuery.refetch(),
        productsBootstrapUtils.invalidate(),
        productsListUtils.invalidate(),
        trpcUtils.products.listContext.invalidate(),
        trpcUtils.stores.catalogSettings.invalidate(),
      ]);
      toast({
        variant: "success",
        description: t("addExistingProductsSuccess", {
          assigned: result.assignedCount,
          skipped: result.skippedCount,
        }),
      });
      setAssignExistingOpen(false);
      setAssignExistingSearch("");
      setAssignExistingSelectedIds(new Set());
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const patchProductArchiveState = useCallback(
    (productId: string, isDeleted: boolean) => {
      productsBootstrapUtils.setData(productsBootstrapInput, (current) => {
        if (!current) {
          return current;
        }
        const currentProduct = current.list.items.find((item) => item.id === productId);
        if (!currentProduct) {
          return current;
        }
        if (isDeleted && !showArchived) {
          return {
            ...current,
            list: {
              ...current.list,
              items: current.list.items.filter((item) => item.id !== productId),
              total: Math.max(0, current.list.total - 1),
            },
          };
        }
        return {
          ...current,
          list: {
            ...current.list,
            items: current.list.items.map((item) =>
              item.id === productId ? { ...item, isDeleted } : item,
            ),
          },
        };
      });
    },
    [productsBootstrapInput, showArchived, productsBootstrapUtils],
  );
  const storeVisibilityMutation = trpc.products.setStoreVisibility.useMutation();
  const { mutateAsync: setStoreVisibility, isLoading: changingStoreVisibility } =
    storeVisibilityMutation;
  const changeStoreVisibility = useCallback(
    async (productIds: string[], hidden: boolean) => {
      if (!storeId || !productIds.length || changingStoreVisibility) return;
      if (
        !(await confirm({
          description: t(hidden ? "confirmHideInStore" : "confirmShowInStore", {
            store: selectedStore?.name ?? storeId,
            count: productIds.length,
          }),
        }))
      )
        return;
      try {
        for (let index = 0; index < productIds.length; index += 500) {
        const batch = productIds.slice(index, index + 500);
        await setStoreVisibility({ storeId, productIds: batch, hidden });
        setSelectedIds((current) => new Set([...current].filter((id) => !batch.includes(id))));
      }
        toast({
          variant: "success",
          description: t(hidden ? "hiddenInStoreSuccess" : "shownInStoreSuccess"),
        });
      } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
        await Promise.all([
          productsBootstrapUtils.invalidate(),
          productsListUtils.invalidate(),
          trpcUtils.products.listContext.invalidate(),
          trpcUtils.stores.catalogSettings.invalidate(),
          trpcUtils.products.byIds.invalidate(),
          trpcUtils.inventory.searchProducts.invalidate(),
        ]);
      }
    },
    [
      confirm,
      selectedStore?.name,
      storeId,
      setStoreVisibility,
      changingStoreVisibility,
      t,
      tErrors,
      toast,
      trpcUtils,
      productsBootstrapUtils,
      productsListUtils,
    ],
  );
  const archiveMutation = trpc.products.archive.useMutation({
    onMutate: async ({ productId }) => {
      await productsBootstrapUtils.cancel(productsBootstrapInput);
      const previous = productsBootstrapUtils.getData(productsBootstrapInput);
      patchProductArchiveState(productId, true);
      return { previous };
    },
    onSuccess: () => {
      toast({ variant: "success", description: t("archiveSuccess") });
    },
    onError: (error, _variables, context) => {
      if (context?.previous) {
        productsBootstrapUtils.setData(productsBootstrapInput, context.previous);
      }
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
    onSettled: () => {
      void Promise.all([
        productsBootstrapUtils.invalidate(productsBootstrapInput),
        productsListUtils.invalidate(),
        trpcUtils.products.listContext.invalidate(),
        trpcUtils.stores.catalogSettings.invalidate(),
        trpcUtils.inventory.searchProducts.invalidate(),
      ]);
    },
  });
  const restoreMutation = trpc.products.restore.useMutation({
    onMutate: async ({ productId }) => {
      await productsBootstrapUtils.cancel(productsBootstrapInput);
      const previous = productsBootstrapUtils.getData(productsBootstrapInput);
      patchProductArchiveState(productId, false);
      return { previous };
    },
    onSuccess: () => {
      toast({ variant: "success", description: t("restoreSuccess") });
    },
    onError: (error, _variables, context) => {
      if (context?.previous) {
        productsBootstrapUtils.setData(productsBootstrapInput, context.previous);
      }
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
    onSettled: () => {
      void Promise.all([
        productsBootstrapUtils.invalidate(productsBootstrapInput),
        productsListUtils.invalidate(),
        trpcUtils.products.listContext.invalidate(),
        trpcUtils.stores.catalogSettings.invalidate(),
        trpcUtils.inventory.searchProducts.invalidate(),
      ]);
    },
  });
  const bulkArchiveMutation = trpc.products.archive.useMutation();
  const bulkRestoreMutation = trpc.products.restore.useMutation();
  const inlineProductMutation = trpc.products.inlineUpdate.useMutation();
  const inlineCategoryMutation = trpc.products.bulkUpdateCategory.useMutation();
  const inlineStorePriceMutation = trpc.storePrices.upsert.useMutation();
  const inlineInventoryAdjustMutation = trpc.inventory.setOnHand.useMutation();
  const bulkPriceOperationRef = useRef<{ signature: string; key: string } | null>(null);

  const bulkPriceMutation = trpc.storePrices.bulkUpdate.useMutation({
    onSuccess: (result) => {
      bulkPriceOperationRef.current = null;
      productsBootstrapQuery.refetch();
      toast({
        variant: "success",
        description: t("bulkPriceSuccess", { count: result.updated }),
      });
      setBulkOpen(false);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const previewCatalogDiscountMutation = trpc.storePrices.previewDiscount.useMutation();
  const applyCatalogDiscountMutation = trpc.storePrices.applyDiscount.useMutation();
  const removeCatalogDiscountMutation = trpc.storePrices.removeDiscount.useMutation();

  const createCategoryMutation = trpc.productCategories.create.useMutation({
    onSuccess: async () => {
      await Promise.all([
        productsBootstrapQuery.refetch(),
        productsCategoriesQuery.refetch(),
        trpcUtils.productCategories.listForStore.invalidate(),
        trpcUtils.productCategories.list.invalidate(),
      ]);
      toast({ variant: "success", description: t("categoryCreateSuccess") });
      setCategoryInputValue("");
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const formatCategoryRemoveError = (message: string) => {
    const details = parseCategoryRemovalUsageDetails(message);
    if (!details) {
      return null;
    }

    const blockers: string[] = [];
    const selectedStoreActiveProducts = details.selectedStoreActiveProducts ?? 0;
    const otherStoreActiveProducts = details.otherStoreActiveProducts ?? 0;
    if (selectedStoreActiveProducts > 0) {
      blockers.push(
        t("categoryRemoveBlockedSelectedStoreProducts", {
          count: selectedStoreActiveProducts,
        }),
      );
    }
    if (otherStoreActiveProducts > 0) {
      blockers.push(
        t("categoryRemoveBlockedOtherStoreProducts", {
          count: otherStoreActiveProducts,
        }),
      );
    }
    if (!blockers.length && (details.activeProducts ?? 0) > 0) {
      blockers.push(
        t("categoryRemoveBlockedActiveProducts", {
          count: details.activeProducts ?? 0,
        }),
      );
    }
    if ((details.templates ?? 0) > 0) {
      blockers.push(
        t("categoryRemoveBlockedTemplates", {
          count: details.templates ?? 0,
        }),
      );
    }
    if ((details.archivedProducts ?? 0) > 0) {
      blockers.push(
        t("categoryRemoveBlockedArchivedProducts", {
          count: details.archivedProducts ?? 0,
        }),
      );
    }

    return `${t("categoryRemoveBlockedTitle")}: ${
      blockers.length ? blockers.join("; ") : t("categoryRemoveBlockedUnknown")
    }`;
  };

  const removeCategoryMutation = trpc.productCategories.remove.useMutation({
    onSuccess: async (_result, input) => {
      await Promise.all([
        productsBootstrapQuery.refetch(),
        productsCategoriesQuery.refetch(),
        trpcUtils.productCategories.listForStore.invalidate(),
        trpcUtils.productCategories.list.invalidate(),
      ]);
      if (category === input.name) {
        setCategory("");
      }
      if (categoryToRemove === input.name) {
        setCategoryToRemove("");
      }
      toast({ variant: "success", description: t("categoryRemoveSuccess") });
    },
    onError: (error) => {
      toast({
        variant: "error",
        description: formatCategoryRemoveError(error.message) ?? translateError(tErrors, error),
      });
    },
  });

  const bulkCategoryMutation = trpc.products.bulkUpdateCategory.useMutation({
    onSuccess: (result) => {
      productsBootstrapQuery.refetch();
      toast({
        variant: "success",
        description: t("bulkCategorySuccess", { count: result.updated }),
      });
      setBulkCategoryOpen(false);
      setSelectedIds(new Set());
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const arrangeCategoriesMutation = trpc.products.arrangeClothingCategories.useMutation();

  const bulkStorePriceMutation = trpc.storePrices.upsert.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const bulkGenerateBarcodesMutation = trpc.products.bulkGenerateBarcodes.useMutation({
    onSuccess: (result) => {
      productsBootstrapQuery.refetch();
      setSelectedIds(new Set());
      toast({
        variant: "success",
        description: t("bulkGenerateBarcodesSuccess", {
          generated: result.generatedCount,
          skipped: result.skippedCount,
        }),
      });
    },
    onError: (error) => {
      toast({
        variant: "error",
        description: translateError(tErrors, error),
      });
    },
  });
  const startDescriptionGenerationJobMutation =
    trpc.products.startDescriptionGenerationJob.useMutation({
      onSuccess: (job) => {
        setDescriptionGenerationJobId(job.id);
      },
      onError: (error) => {
        toast({ variant: "error", description: translateError(tErrors, error) });
      },
    });
  const retryDescriptionGenerationJobMutation =
    trpc.products.retryDescriptionGenerationJobFailed.useMutation({
      onSuccess: async (job) => {
        setDescriptionGenerationJobId(job.id);
        await Promise.all([productsBootstrapUtils.invalidate(), productsListUtils.invalidate()]);
      },
      onError: (error) => {
        toast({ variant: "error", description: translateError(tErrors, error) });
      },
    });
  const descriptionGenerationJobQuery = trpc.products.descriptionGenerationJob.useQuery(
    { jobId: descriptionGenerationJobId ?? "" },
    {
      enabled: Boolean(descriptionGenerationJobId),
      refetchInterval: (job) => (isDescriptionGenerationJobRunning(job?.status) ? 2_000 : false),
      onSuccess: async (job) => {
        if (!isDescriptionGenerationJobRunning(job.status)) {
          await Promise.all([productsBootstrapUtils.invalidate(), productsListUtils.invalidate()]);
          if (job.status === ProductDescriptionGenerationJobStatus.DONE && job.failedCount === 0) {
            setSelectedIds(new Set());
          }
        }
      },
    },
  );

  useEffect(() => {
    if (!productsTableStateReady || !productsSavedViewsReady || hasStoredProductsTableState) {
      return;
    }
    const defaultView = productsSavedViewsState.views.find(
      (view) => view.id === productsSavedViewsState.defaultViewId,
    );
    if (!defaultView) {
      return;
    }
    setProductsTableState(defaultView.state);
    setProductsSavedViewsState((current) => ({ ...current, activeViewId: defaultView.id }));
  }, [
    hasStoredProductsTableState,
    productsSavedViewsReady,
    productsSavedViewsState.defaultViewId,
    productsSavedViewsState.views,
    productsTableStateReady,
    setProductsTableState,
    setProductsSavedViewsState,
  ]);

  useEffect(() => {
    if (!bulkCategoryOpen) {
      setBulkCategoryMode("existing");
      setBulkCategoryValue("");
    }
  }, [bulkCategoryOpen]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [search, category, showArchived, storeId, productType, readiness, productsTableStorageKey]);

  useEffect(() => {
    if (!assignExistingOpen) {
      setAssignExistingSearch("");
      setAssignExistingSelectedIds(new Set());
    }
  }, [assignExistingOpen]);

  useEffect(() => {
    if (assignExistingOpen) {
      setAssignExistingSelectedIds(new Set());
    }
  }, [assignExistingOpen, storeId]);

  useEffect(() => {
    if (!arrangeCategoriesProgress) {
      setArrangeCategoriesElapsedSeconds(0);
      return;
    }
    if (arrangeCategoriesProgress.status !== "running") {
      setArrangeCategoriesElapsedSeconds(
        Math.max(0, Math.floor((Date.now() - arrangeCategoriesProgress.startedAt) / 1000)),
      );
      return;
    }
    const updateElapsed = () => {
      setArrangeCategoriesElapsedSeconds(
        Math.max(0, Math.floor((Date.now() - arrangeCategoriesProgress.startedAt) / 1000)),
      );
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1_000);
    return () => window.clearInterval(timer);
  }, [arrangeCategoriesProgress]);

  const getProductCategories = useCallback(
    (product: { category?: string | null; categories?: string[] }) => {
      const seen = new Set<string>();
      const values = [
        ...(product.category ? [product.category] : []),
        ...(product.categories ?? []),
      ].filter((value): value is string => Boolean(value?.trim()));
      return values.filter((value) => {
        if (seen.has(value)) {
          return false;
        }
        seen.add(value);
        return true;
      });
    },
    [],
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    (productsCategoriesQuery.data ?? []).forEach((value) => {
      if (value) {
        set.add(value);
      }
    });
    products.forEach((product) => {
      for (const value of getProductCategories(product)) {
        set.add(value);
      }
    });
    return Array.from(set.values()).sort((a, b) => a.localeCompare(b));
  }, [getProductCategories, products, productsCategoriesQuery.data]);
  const categoryInputKey = normalizeProductCategoryKey(categoryInputValue);
  const categoryAlreadyExists = Boolean(
    categoryInputKey &&
    categories.some((item) => normalizeProductCategoryKey(item) === categoryInputKey),
  );

  useEffect(() => {
    if (!categoryManagerOpen) {
      setCategoryInputValue("");
      setCategoryToRemove("");
      return;
    }
    setCategoryToRemove((current) => (current && categories.includes(current) ? current : ""));
  }, [categories, categoryManagerOpen]);

  const showEffectivePrice = Boolean(storeId);
  const inlineProductsContext = useMemo<InlineProductsContext>(
    () => ({
      storeId: storeId || null,
      wholesalePricesEnabled,
      currencyCode: selectedStore?.currencyCode ?? null,
      currencyRateKgsPerUnit: selectedStore?.currencyRateKgsPerUnit ?? null,
      categories,
      stockAdjustReason: tInventory("stockAdjustment"),
    }),
    [
      categories,
      selectedStore?.currencyCode,
      selectedStore?.currencyRateKgsPerUnit,
      storeId,
      wholesalePricesEnabled,
      tInventory,
    ],
  );

  const applyProductListPatch = useCallback(
    (productId: string, patch: (item: ProductRow) => ProductRow) => {
      productsBootstrapUtils.setData(productsBootstrapInput, (current) => {
        if (!current) {
          return current;
        }
        return {
          ...current,
          list: {
            ...current.list,
            items: current.list.items.map((item) => (item.id === productId ? patch(item) : item)),
          },
        };
      });
    },
    [productsBootstrapInput, productsBootstrapUtils],
  );

  const updateInlineProduct = inlineProductMutation.mutateAsync;
  const updateInlineCategory = inlineCategoryMutation.mutateAsync;
  const updateInlineStorePrice = inlineStorePriceMutation.mutateAsync;
  const updateInlineInventory = inlineInventoryAdjustMutation.mutateAsync;
  const executeInlineProductMutation = useCallback(
    async (operation: InlineMutationOperation) => {
      const previous = productsBootstrapUtils.getData(productsBootstrapInput);
      const rollback = () => {
        productsBootstrapUtils.setData(productsBootstrapInput, previous);
      };

      if (operation.route === "products.inlineUpdate") {
        const patch = operation.input.patch;
        applyProductListPatch(operation.input.productId, (item) => {
          const nextBasePrice =
            patch.basePriceKgs !== undefined ? patch.basePriceKgs : item.basePriceKgs;
          return {
            ...item,
            name: patch.name ?? item.name,
            baseUnitId: patch.baseUnitId ?? item.baseUnitId,
            unit: item.unit,
            basePriceKgs: nextBasePrice,
            avgCostKgs: patch.avgCostKgs !== undefined ? patch.avgCostKgs : item.avgCostKgs,
            effectivePriceKgs: showEffectivePrice ? item.effectivePriceKgs : nextBasePrice,
          };
        });
        try {
          await updateInlineProduct(operation.input);
        } catch (error) {
          rollback();
          throw error;
        }
        await productsBootstrapUtils.invalidate(productsBootstrapInput);
        return;
      }

      if (operation.route === "products.bulkUpdateCategory") {
        applyProductListPatch(operation.input.productIds[0], (item) => {
          const currentCategories = getProductCategories(item);
          const nextCategories = !operation.input.category
            ? []
            : operation.input.mode === "setPrimary"
              ? [
                  operation.input.category,
                  ...currentCategories.filter((value) => value !== operation.input.category),
                ]
              : operation.input.mode === "replace"
                ? [operation.input.category]
                : currentCategories.includes(operation.input.category)
                  ? currentCategories
                  : [...currentCategories, operation.input.category];
          return {
            ...item,
            category: nextCategories[0] ?? null,
            categories: nextCategories,
          };
        });
        try {
          await updateInlineCategory(operation.input);
        } catch (error) {
          rollback();
          throw error;
        }
        await productsBootstrapUtils.invalidate(productsBootstrapInput);
        return;
      }

      if (operation.route === "storePrices.upsert") {
        const input = operation.input;
        applyProductListPatch(input.productId, (item) => input.wholesalePriceKgs !== undefined
          ? { ...item, wholesalePriceKgs: input.wholesalePriceKgs }
          : { ...item, effectivePriceKgs: input.priceKgs, priceOverridden: true });
        try {
          await updateInlineStorePrice(operation.input);
        } catch (error) {
          rollback();
          throw error;
        }
        await productsBootstrapUtils.invalidate(productsBootstrapInput);
        return;
      }

      if (operation.route === "inventory.setOnHand") {
        try {
          await updateInlineInventory(operation.input);
        } finally {
          await Promise.all([
            productsBootstrapUtils.invalidate(),
            productsListUtils.invalidate(),
            inventoryListUtils.invalidate(),
          ]);
        }
        return;
      }

      throw new Error(`Unsupported inline operation: ${operation.route}`);
    },
    [
      applyProductListPatch,
      getProductCategories,
      updateInlineCategory,
      updateInlineInventory,
      updateInlineProduct,
      updateInlineStorePrice,
      productsBootstrapInput,
      showEffectivePrice,
      productsBootstrapUtils,
      productsListUtils,
      inventoryListUtils,
    ],
  );

  useSse({
    "products.updated": () => {
      void trpcUtils.products.invalidate(undefined, undefined, liveQueryRefreshOptions);
    },
    // A live event must not cancel the refresh awaited by an inline save.
    // Otherwise that save can finish with the previous stock revision cached.
    "assortment.updated": () => {
      void trpcUtils.products.invalidate(undefined, undefined, liveQueryRefreshOptions);
    },
    "pricing.updated": () => {
      void trpcUtils.products.invalidate(undefined, undefined, liveQueryRefreshOptions);
    },
    "inventory.updated": () => {
      void productsBootstrapUtils.invalidate(undefined, undefined, liveQueryRefreshOptions);
    },
  });

  const bulkSchema = useMemo(
    () =>
      z.object({
        storeId: z.string().min(1, t("storeRequired")),
        search: z.string().optional(),
        category: z.string().optional(),
        mode: z.enum(["set", "increasePct", "increaseAbs"]),
        value: z.coerce.number<number>(),
      }),
    [t],
  );

  const bulkForm = useForm<z.input<typeof bulkSchema>, unknown, z.output<typeof bulkSchema>>({
    resolver: zodResolver(bulkSchema),
    defaultValues: {
      storeId: storeId || "",
      search: "",
      category: "",
      mode: "set",
      value: 0,
    },
  });

  useEffect(() => {
    if (bulkOpen) {
      bulkForm.reset({
        storeId: storeId || "",
        search,
        category,
        mode: "set",
        value: 0,
      });
    }
  }, [bulkOpen, bulkForm, storeId, search, category]);

  const bulkValues = bulkForm.watch();
  const previewQuery = trpc.products.list.useQuery(
    {
      search: bulkValues.search || undefined,
      category: bulkValues.category || undefined,
      type: productType,
      includeArchived: canManageProducts ? showArchived : undefined,
      page: 1,
      pageSize: 1,
    },
    { enabled: bulkOpen },
  );

  const printSchema = useMemo(
    () =>
      z.object({
        template: z.enum(PRICE_TAG_TEMPLATES),
        storeId: z.string().optional(),
        quantity: z.coerce.number<number>().int().min(1, t("printQtyMin")),
        widthMm: z.coerce
          .number<number>()
          .min(
            PRICE_TAG_ROLL_LIMITS.widthMm.min,
            t("rollWidthRange", {
              min: PRICE_TAG_ROLL_LIMITS.widthMm.min,
              max: PRICE_TAG_ROLL_LIMITS.widthMm.max,
            }),
          )
          .max(
            PRICE_TAG_ROLL_LIMITS.widthMm.max,
            t("rollWidthRange", {
              min: PRICE_TAG_ROLL_LIMITS.widthMm.min,
              max: PRICE_TAG_ROLL_LIMITS.widthMm.max,
            }),
          ),
        heightMm: z.coerce
          .number<number>()
          .min(
            PRICE_TAG_ROLL_LIMITS.heightMm.min,
            t("rollHeightRange", {
              min: PRICE_TAG_ROLL_LIMITS.heightMm.min,
              max: PRICE_TAG_ROLL_LIMITS.heightMm.max,
            }),
          )
          .max(
            PRICE_TAG_ROLL_LIMITS.heightMm.max,
            t("rollHeightRange", {
              min: PRICE_TAG_ROLL_LIMITS.heightMm.min,
              max: PRICE_TAG_ROLL_LIMITS.heightMm.max,
            }),
          ),
        allowWithoutBarcode: z.boolean().default(false),
      }),
    [t],
  );

  const printForm = useForm<z.input<typeof printSchema>, unknown, z.output<typeof printSchema>>({
    resolver: zodResolver(printSchema),
    defaultValues: {
      template: ROLL_PRICE_TAG_TEMPLATE,
      storeId: defaultPrintStoreId,
      quantity: 1,
      widthMm: PRICE_TAG_ROLL_DEFAULTS.widthMm,
      heightMm: PRICE_TAG_ROLL_DEFAULTS.heightMm,
      allowWithoutBarcode: false,
    },
  });
  const printTemplate = printForm.watch("template");
  const printQuantity = printForm.watch("quantity");
  const allowWithoutBarcode = printForm.watch("allowWithoutBarcode");
  const rollWidthMm = printForm.watch("widthMm");
  const rollHeightMm = printForm.watch("heightMm");
  const resolvedPrintQuantity = Math.max(1, Number(printQuantity) || 1);
  const parsedRollWidthMm = Number(rollWidthMm);
  const parsedRollHeightMm = Number(rollHeightMm);
  const resolvedRollWidthMm = Number.isFinite(parsedRollWidthMm)
    ? parsedRollWidthMm
    : PRICE_TAG_ROLL_DEFAULTS.widthMm;
  const resolvedRollHeightMm = Number.isFinite(parsedRollHeightMm)
    ? parsedRollHeightMm
    : PRICE_TAG_ROLL_DEFAULTS.heightMm;
  const rollPreviewPaddingX = Math.min(40, (5 / Math.max(1, resolvedRollWidthMm)) * 100);
  const rollPreviewPaddingY = Math.min(40, (5 / Math.max(1, resolvedRollHeightMm)) * 100);
  const rollTemplateSelected = isRollPriceTagTemplate(printTemplate);

  const bulkStorePriceSchema = useMemo(
    () =>
      z.object({
        storeId: z.string().min(1, tErrors("storeRequired")),
        priceKgs: z.coerce.number<number>().min(0, t("priceNonNegative")),
      }),
    [t, tErrors],
  );

  const bulkStorePriceForm = useForm<z.input<typeof bulkStorePriceSchema>, unknown, z.output<typeof bulkStorePriceSchema>>({
    resolver: zodResolver(bulkStorePriceSchema),
    defaultValues: {
      storeId: storeId || "",
      priceKgs: 0,
    },
  });

  const selectedList = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const catalogDiscountVariantsQuery = trpc.storePrices.discountVariants.useQuery(
    { storeId, productIds: selectedList },
    {
      enabled: Boolean(catalogDiscountMode && storeId && selectedList.length),
      keepPreviousData: true,
    },
  );
  const allSelected =
    Boolean(products.length) && products.every((product) => selectedIds.has(product.id));
  const allResultsSelected = productsTotal > 0 && selectedIds.size === productsTotal;
  const selectionPageKey = `${productsPage}:${productsPageSize}`;
  const previousSelectionPage = useRef(selectionPageKey);
  useEffect(() => {
    if (previousSelectionPage.current !== selectionPageKey && !allResultsSelected)
      setSelectedIds(new Set());
    previousSelectionPage.current = selectionPageKey;
  }, [selectionPageKey, allResultsSelected]);

  const arrangeCategoriesProgressPercent = arrangeCategoriesProgress
    ? Math.round(
        (arrangeCategoriesProgress.processedCount /
          Math.max(1, arrangeCategoriesProgress.totalCount)) *
          100,
      )
    : 0;
  const arrangeCategoriesRunning = arrangeCategoriesProgress?.status === "running";
  const descriptionGenerationJob = descriptionGenerationJobQuery.data;
  const bulkDescriptionRunning =
    startDescriptionGenerationJobMutation.isLoading ||
    isDescriptionGenerationJobRunning(descriptionGenerationJob?.status);

  const queueIdsForQuery = useMemo(() => Array.from(new Set(printQueue)).sort(), [printQueue]);
  const queueProductsQuery = trpc.products.byIds.useQuery(
    { ids: queueIdsForQuery },
    { enabled: legacyProductsPrintModalOpen && queueIdsForQuery.length > 0 },
  );
  type QueueProductLite = {
    id: string;
    name: string;
    sku: string;
    isDeleted: boolean;
    barcodes: { value: string }[];
  };
  const productById = useMemo(() => {
    const map = new Map<string, QueueProductLite>();
    products.forEach((product) => {
      map.set(product.id, {
        id: product.id,
        name: product.name,
        sku: product.sku,
        isDeleted: product.isDeleted,
        barcodes: product.barcodes,
      });
    });
    (queueProductsQuery.data ?? []).forEach((product) => {
      map.set(product.id, product);
    });
    return map;
  }, [products, queueProductsQuery.data]);
  const rollPreviewProduct = useMemo(() => {
    const firstId = printQueue[0];
    return firstId ? (productById.get(firstId) ?? null) : null;
  }, [printQueue, productById]);
  const queueMissingBarcodeCount = useMemo(() => {
    if (!rollTemplateSelected) {
      return 0;
    }
    return printQueue.reduce((count, productId) => {
      const product = productById.get(productId);
      if (!product) {
        return count;
      }
      const hasBarcode = Boolean(product?.barcodes.some((entry) => entry.value.trim()));
      return hasBarcode ? count : count + 1;
    }, 0);
  }, [printQueue, productById, rollTemplateSelected]);
  const printLabelCount = printQueue.length * resolvedPrintQuantity;
  const printRequiresBarcodeConfirmation =
    rollTemplateSelected && queueMissingBarcodeCount > 0 && !allowWithoutBarcode;
  const selectedProducts = useMemo(
    () => products.filter((product) => selectedIds.has(product.id)),
    [products, selectedIds],
  );
  const hasOffPageSelected = selectedProducts.length < selectedList.length;
  const hasActiveSelected =
    hasOffPageSelected || selectedProducts.some((product) => !product.isDeleted);
  const hasArchivedSelected =
    hasOffPageSelected || selectedProducts.some((product) => product.isDeleted);
  const bulkCategorySelectValue =
    bulkCategoryMode === "custom"
      ? customCategorySelectValue
      : bulkCategoryMode === "clear"
        ? clearCategorySelectValue
        : bulkCategoryValue || undefined;
  const bulkCategoryCanSubmit =
    bulkCategoryMode === "clear" ||
    (bulkCategoryMode === "custom"
      ? Boolean(bulkCategoryValue.trim())
      : Boolean(bulkCategoryValue));

  const toggleSelectAll = useCallback(() => {
    if (!products.length) {
      return;
    }
    setSelectedIds(() => {
      if (allSelected) {
        return new Set();
      }
      return new Set(products.map((product) => product.id));
    });
  }, [allSelected, products]);

  const selectionScope = JSON.stringify([
    productsTableStorageKey,
    search,
    category,
    productType,
    readiness,
    showArchived,
    storeId,
  ]);
  const selectionScopeRef = useRef(selectionScope);
  selectionScopeRef.current = selectionScope;
  const fetchFilteredProductIds = () =>
    trpcUtils.products.listIds.fetch({
      search: search || undefined,
      category: category || undefined,
      type: productType,
      readiness: readiness === "all" ? undefined : readiness,
      includeArchived: canManageProducts ? showArchived : undefined,
      storeId: storeId || undefined,
    });

  const handleSelectAllResults = async () => {
    const requestScope = selectionScopeRef.current;
    setSelectingAllResults(true);
    try {
      const ids = await fetchFilteredProductIds();
      if (selectionScopeRef.current !== requestScope) return;
      setSelectedIds(new Set(ids));
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
      setSelectingAllResults(false);
    }
  };

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleAssignExistingProduct = (id: string) => {
    setAssignExistingSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const openAssignExistingProducts = () => {
    if (!storeId) {
      toast({ variant: "error", description: t("storeRequired") });
      return;
    }
    setAssignExistingOpen(true);
  };

  const submitAssignExistingProducts = async () => {
    if (!storeId) {
      toast({ variant: "error", description: t("storeRequired") });
      return;
    }
    const productIds = Array.from(assignExistingSelectedIds);
    if (!productIds.length) {
      toast({ variant: "error", description: t("addExistingProductsSelectOne") });
      return;
    }
    await assignProductsToStoreMutation.mutateAsync({ storeId, productIds });
  };

  const applyProductsSavedView = useCallback(
    (viewId: string) => {
      const view = productsSavedViewsState.views.find((item) => item.id === viewId);
      if (!view) {
        return;
      }
      setProductsTableState({ ...view.state, page: 1 });
      setProductsSavedViewsState((current) => ({ ...current, activeViewId: view.id }));
      setSelectedIds(new Set());
    },
    [productsSavedViewsState.views, setProductsTableState, setProductsSavedViewsState],
  );

  const saveProductsView = useCallback(
    (name: string) => {
      const view = createSavedTableView({ name, state: productsTableState });
      setProductsSavedViewsState((current) => ({
        ...current,
        views: [...current.views, view],
        activeViewId: view.id,
      }));
    },
    [productsTableState, setProductsSavedViewsState],
  );

  const renameProductsView = useCallback(
    (viewId: string, nextName: string) => {
      setProductsSavedViewsState((current) => ({
        ...current,
        views: current.views.map((view) =>
          view.id === viewId ? renameSavedTableView(view, nextName) : view,
        ),
      }));
    },
    [setProductsSavedViewsState],
  );

  const overwriteProductsView = useCallback(
    (viewId: string) => {
      setProductsSavedViewsState((current) => ({
        ...current,
        views: current.views.map((view) =>
          view.id === viewId ? overwriteSavedTableView(view, productsTableState) : view,
        ),
        activeViewId: viewId,
      }));
    },
    [productsTableState, setProductsSavedViewsState],
  );

  const deleteProductsView = useCallback(
    (viewId: string) => {
      setProductsSavedViewsState((current) => ({
        ...current,
        views: current.views.filter((view) => view.id !== viewId),
        activeViewId: current.activeViewId === viewId ? null : current.activeViewId,
        defaultViewId: current.defaultViewId === viewId ? null : current.defaultViewId,
      }));
    },
    [setProductsSavedViewsState],
  );

  const setDefaultProductsView = useCallback(
    (viewId: string | null) => {
      setProductsSavedViewsState((current) => ({
        ...current,
        defaultViewId: viewId && current.views.some((view) => view.id === viewId) ? viewId : null,
      }));
    },
    [setProductsSavedViewsState],
  );

  useEffect(() => {
    if (legacyProductsPrintModalOpen) {
      setPrintAdvancedOpen(false);
      setPrintQueue((current) => (current.length ? current : selectedList));
    } else {
      setPrintQueue([]);
    }
  }, [legacyProductsPrintModalOpen, selectedList]);

  useEffect(() => {
    if (!legacyProductsPrintModalEnabled) {
      return;
    }
    const target = window as typeof window & {
      __seedLegacyProductsPrintModalQueue?: (count?: number) => void;
    };
    target.__seedLegacyProductsPrintModalQueue = (count = 500) => {
      const ids = products.slice(0, count).map((product) => product.id);
      setSelectedIds(new Set(ids));
      setPrintQueue(ids);
      setLegacyProductsPrintModalOpen(true);
    };
    return () => {
      delete target.__seedLegacyProductsPrintModalQueue;
    };
  }, [products]);

  useEffect(() => {
    if (!rollTemplateSelected || queueMissingBarcodeCount > 0) {
      return;
    }
    printForm.setValue("allowWithoutBarcode", false);
  }, [printForm, queueMissingBarcodeCount, rollTemplateSelected]);

  useEffect(() => {
    if (bulkStorePriceOpen) {
      bulkStorePriceForm.reset({
        storeId: storeId || "",
        priceKgs: 0,
      });
    }
  }, [bulkStorePriceOpen, bulkStorePriceForm, storeId]);

  const storeNameById = useMemo(
    () => new Map(stores.map((store) => [store.id, store.name])),
    [stores],
  );
  const totalStores = stores.length;
  const getBarcodeSummary = useCallback(
    (barcodes: { value: string }[]) => {
      const values = barcodes.map((barcode) => barcode.value).filter(Boolean);
      if (!values.length) {
        return { label: tCommon("notAvailable"), values };
      }
      if (values.length === 1) {
        return { label: values[0], values };
      }
      return { label: t("barcodesCount", { count: values.length }), values };
    },
    [t, tCommon],
  );
  const getStoreInfo = useCallback(
    (storeIds: string[]) => {
      const uniqueIds = Array.from(new Set(storeIds));
      const names = uniqueIds
        .map((storeId) => storeNameById.get(storeId))
        .filter((name): name is string => Boolean(name))
        .sort((a, b) => a.localeCompare(b));
      const count = uniqueIds.length;
      const summary =
        totalStores > 0 && count === totalStores
          ? t("allStores")
          : count > 0
            ? t("storesCount", { count })
            : tCommon("notAvailable");
      return { summary, names };
    },
    [storeNameById, t, tCommon, totalStores],
  );

  const getProductPreviewUrl = useCallback(
    (product: { photoUrl?: string | null; images?: { url: string }[] }) =>
      product.images?.[0]?.url ?? product.photoUrl ?? null,
    [],
  );
  const hasProductImage = useCallback(
    (product: { photoUrl?: string | null; images?: { url?: string | null }[] }) =>
      [...(product.images ?? []).map((image) => image.url), product.photoUrl].some((url) => {
        const trimmed = url?.trim();
        return Boolean(trimmed && !trimmed.startsWith("data:image/"));
      }),
    [],
  );
  type ProductRow = NonNullable<typeof products>[number];
  const wholesalePriceCell = useCallback(
    (product: ProductRow) => (
    <InlineEditableCell rowId={product.id} row={product} value={product.wholesalePriceKgs}
      definition={inlineEditRegistry.products.wholesalePrice} context={inlineProductsContext}
      role={role} locale={locale} columnLabel={t("wholesalePrice")} tTable={t} tCommon={tCommon}
      editHint={warehousePriceEditHint}
      enabled={inlineEditingEnabled && !product.hiddenInStore} executeMutation={executeInlineProductMutation}
      className="justify-end font-semibold text-foreground" />
  ),
    [
      inlineProductsContext,
      role,
      locale,
      t,
      tCommon,
      inlineEditingEnabled,
      executeInlineProductMutation,
      warehousePriceEditHint,
    ],
  );
  const renderWholesalePrice = (product: ProductRow, className = "flex items-center justify-between gap-2") =>
    visibleProductColumnSet.has("wholesalePrice") ? (
      <div className={className} data-product-wholesale-price>
        <span>{t("wholesalePrice")}</span>
        {wholesalePriceCell(product)}
      </div>
    ) : null;
  const getProductReadiness = useCallback(
    (product: ProductRow) => {
      const price = showEffectivePrice ? product.effectivePriceKgs : product.basePriceKgs;
      const hasImage = hasProductImage(product);
      return {
        missingBarcode: enableBarcode && !product.barcodes.some((barcode) => barcode.value.trim()),
        missingImage: !hasImage,
        missingPrice: price === null || price === undefined,
        negativeStock: product.onHandQty < 0,
        outOfStock: product.onHandQty <= 0,
        lowStock: product.onHandQty <= 0,
      };
    },
    [enableBarcode, hasProductImage, showEffectivePrice],
  );
  const getProductReadinessSummary = useCallback(
    (
      readinessState: ReturnType<typeof getProductReadiness>,
    ): { label: string; variant: ProductReadinessBadgeVariant } => {
      if (readinessState.negativeStock) {
        return { label: t("negativeStock"), variant: "danger" };
      }
      if (readinessState.missingPrice) {
        return { label: t("missingPrice"), variant: "danger" };
      }
      if (readinessState.missingImage) {
        return { label: t("missingImage"), variant: "warning" };
      }
      if (readinessState.missingBarcode) {
        return { label: t("missingBarcode"), variant: "warning" };
      }
      if (readinessState.outOfStock) {
        return { label: t("outOfStock"), variant: "warning" };
      }
      if (readinessState.lowStock) {
        return { label: t("missingStock"), variant: "warning" };
      }
      return { label: t("readyForSale"), variant: "muted" };
    },
    [t],
  );
  const sortCollator = useMemo(
    () =>
      new Intl.Collator(locale, {
        numeric: true,
        sensitivity: "base",
      }),
    [locale],
  );
  const resolveSalePriceForSort = useCallback(
    (product: ProductRow) => {
      const value = showEffectivePrice ? product.effectivePriceKgs : product.basePriceKgs;
      return value ?? Number.NEGATIVE_INFINITY;
    },
    [showEffectivePrice],
  );
  const resolveBarcodeSortValue = useCallback(
    (product: ProductRow) => {
      const values = product.barcodes
        .map((entry) => entry.value.trim())
        .filter(Boolean)
        .sort((left, right) => sortCollator.compare(left, right));
      return values.join(", ");
    },
    [sortCollator],
  );
  const resolveStoreSortValue = useCallback(
    (product: ProductRow) => {
      const names = Array.from(
        new Set(
          product.inventorySnapshots
            .map((snapshot) => storeNameById.get(snapshot.storeId))
            .filter((name): name is string => Boolean(name)),
        ),
      ).sort((left, right) => sortCollator.compare(left, right));
      return names.join(", ");
    },
    [sortCollator, storeNameById],
  );
  const sortedProducts = useMemo(() => {
    const directionMultiplier = productSort.direction === "asc" ? 1 : -1;
    const sorted = [...products];
    sorted.sort((left, right) => {
      if (productSort.key === "updatedAt") {
        const updatedAtResult = left.updatedAt.getTime() - right.updatedAt.getTime();
        if (updatedAtResult !== 0) {
          return updatedAtResult * directionMultiplier;
        }
        const createdAtResult = left.createdAt.getTime() - right.createdAt.getTime();
        if (createdAtResult !== 0) {
          return createdAtResult * directionMultiplier;
        }
        const nameResult = sortCollator.compare(left.name, right.name);
        if (nameResult !== 0) {
          return nameResult;
        }
        const skuResult = sortCollator.compare(left.sku, right.sku);
        if (skuResult !== 0) {
          return skuResult;
        }
        return left.id.localeCompare(right.id);
      }

      let result = 0;
      switch (productSort.key) {
        case "sku":
          result = sortCollator.compare(left.sku, right.sku);
          break;
        case "image":
          result = Number(hasProductImage(left)) - Number(hasProductImage(right));
          break;
        case "name":
          result = sortCollator.compare(left.name, right.name);
          break;
        case "category":
          result = sortCollator.compare(left.category ?? "", right.category ?? "");
          break;
        case "unit":
          result = sortCollator.compare(left.unit ?? "", right.unit ?? "");
          break;
        case "onHandQty":
          result = left.onHandQty - right.onHandQty;
          break;
        case "salePrice":
          result = resolveSalePriceForSort(left) - resolveSalePriceForSort(right);
          break;
        case "avgCost":
          result =
            (left.avgCostKgs ?? Number.NEGATIVE_INFINITY) -
            (right.avgCostKgs ?? Number.NEGATIVE_INFINITY);
          break;
        case "barcodes":
          result = sortCollator.compare(
            resolveBarcodeSortValue(left),
            resolveBarcodeSortValue(right),
          );
          break;
        case "stores":
          result = sortCollator.compare(resolveStoreSortValue(left), resolveStoreSortValue(right));
          break;
        default:
          result = 0;
      }

      if (result === 0) {
        result = sortCollator.compare(left.name, right.name);
      }
      if (result === 0) {
        result = sortCollator.compare(left.sku, right.sku);
      }
      if (result === 0) {
        result = left.id.localeCompare(right.id);
      }

      return result * directionMultiplier;
    });
    return sorted;
  }, [
    productSort.direction,
    productSort.key,
    hasProductImage,
    products,
    resolveBarcodeSortValue,
    resolveSalePriceForSort,
    resolveStoreSortValue,
    sortCollator,
  ]);
  const productSorting = useMemo<SortingState>(
    () => [
      {
        id: productSort.key,
        desc: productSort.direction === "desc",
      },
    ],
    [productSort.direction, productSort.key],
  );
  const handleProductSortingChange = useCallback<OnChangeFn<SortingState>>(
    (updater) => {
      const nextSorting = typeof updater === "function" ? updater(productSorting) : updater;
      const nextColumn = nextSorting[0];
      if (!nextColumn) {
        return;
      }
      const parsedKey = productSortKeySchema.safeParse(nextColumn.id);
      if (!parsedKey.success) {
        return;
      }
      setProductsTableState((current) => ({
        ...current,
        page: 1,
        sort: {
          key: parsedKey.data,
          direction: nextColumn.desc ? "desc" : "asc",
        },
      }));
    },
    [productSorting, setProductsTableState],
  );

  const buildSavedPrintValues = useCallback(
    (quantity?: number): z.infer<typeof printSchema> =>
      buildSavedLabelPrintValues({
        settings: printProfileSettings,
        storeId: defaultPrintStoreId,
        quantity,
      }),
    [defaultPrintStoreId, printProfileSettings],
  );

  const openPrintSettings = useCallback(() => {
    router.push("/settings/printing");
  }, [router]);

  const performPrintTags = useCallback(
    async (queue: string[], values: z.infer<typeof printSchema>, mode: "download" | "print") => {
      if (!queue.length) {
        return false;
      }
      try {
        const settings = printProfileSettings;
        const dispatch = resolveLabelPrintDispatch(settings?.labelPrintProvider);
        if (mode === "print" && dispatch === "unsupportedConnector") {
          toast({
            variant: "error",
            description: tErrors("printerConnectorNotImplemented"),
            actionLabel: t("changePrintSettings"),
            actionHref: "/settings/printing",
          });
          return false;
        }
        const blob = await fetchPdfBlob({
          url: "/api/price-tags/pdf",
          init: {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              template: values.template,
              storeId: values.storeId || undefined,
              allowWithoutBarcode: values.allowWithoutBarcode,
              rollCalibration: isRollPriceTagTemplate(values.template)
                ? {
                    widthMm: values.widthMm,
                    heightMm: values.heightMm,
                    gapMm: settings?.labelRollGapMm,
                    xOffsetMm: settings?.labelRollXOffsetMm,
                    yOffsetMm: settings?.labelRollYOffsetMm,
                  }
                : undefined,
              display: settings
                ? {
                    showProductName: settings.labelShowProductName,
                    showPrice: settings.labelShowPrice,
                    showSku: settings.labelShowSku,
                    showBarcodeText: settings.labelShowBarcodeText,
                    showCurrency: settings.labelShowCurrency,
                    showStoreName: settings.labelShowStoreName,
                    barcodeType: settings.labelBarcodeType,
                    labelLayoutOrder: settings.labelLayoutOrder,
                    barcodeHeightMm: settings.labelBarcodeHeightMm,
                    labelFontSize: settings.labelFontSize,
                  }
                : undefined,
              items: buildBarcodeLabelPrintItems({
                productIds: queue,
                quantity: values.quantity,
              }),
            }),
          },
        });
        const fileName = `price-tags-${values.template}.pdf`;
        if (mode === "print") {
          const printStoreId = values.storeId || defaultPrintStoreId;
          if (dispatch === "qzTray" && printStoreId) {
            const { getQzTrayBinding, printPdfBlobViaQzTray } = await import("@/lib/qzTrayPrint");
            const binding = getQzTrayBinding(printStoreId);
            await printPdfBlobViaQzTray({
              blob,
              printerName: binding.labelPrinterName,
            });
          } else {
            const result = await printPdfBlob(blob);
            if (!result.autoPrintAttempted) {
              toast({ variant: "info", description: t("printFallback") });
            }
          }
        } else {
          downloadPdfBlob(blob, fileName);
        }
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message === tErrors("priceTagsBarcodeConfirmationRequired")) {
          toast({ variant: "error", description: t("printMissingBarcode") });
          return false;
        }
        const qzErrorKey = qzTrayErrorMessageKey(error);
        if (message.startsWith("qz") || qzErrorKey !== "qzPrintFailed") {
          toast({ variant: "error", description: tPrinting(qzErrorKey) });
          return false;
        }
        if (message && message !== "pdfRequestFailed" && message !== "pdfContentTypeInvalid") {
          toast({ variant: "error", description: message });
          return false;
        }
        toast({ variant: "error", description: t("priceTagsFailed") });
        return false;
      }
    },
    [defaultPrintStoreId, printProfileSettings, t, tErrors, tPrinting, toast],
  );

  const openPrintForProducts = useCallback(
    async (ids: string[], quantity?: number, options?: { settings?: boolean }) => {
      if (options?.settings) {
        openPrintSettings();
        return;
      }
      if (quickPrintLoading) {
        return;
      }
      const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
      if (!uniqueIds.length) {
        toast({ variant: "error", description: t("printNoPrintableProducts") });
        return;
      }
      const savedValues = buildSavedPrintValues(quantity);
      printForm.reset(savedValues);
      setPrintQueue(uniqueIds);
      const action = resolveLabelPrintFlowAction({
        settings: printProfileSettings,
        storeId: defaultPrintStoreId,
        isLoading: printProfileQuery.isLoading,
      });
      if (action === "openSettings") {
        openPrintSettings();
        return;
      }
      if (action === "setupRequired") {
        setPrintSetupOpen(true);
        return;
      }
      if (action === "loading") {
        toast({ variant: "info", description: t("printProfileLoading") });
        return;
      }
      setQuickPrintLoading(true);
      try {
        const productsForPrint = await trpcUtils.products.byIds.fetch({ ids: uniqueIds });
        const activeProducts = productsForPrint.filter((product) => !product.isDeleted);
        const activeIds = activeProducts.map((product) => product.id);
        const missingBarcodeCount = activeProducts.filter(
          (product) => !hasPrintableBarcode(product as BarcodePrintProduct),
        ).length;
        if (missingBarcodeCount > 0) {
          toast({
            variant: "error",
            description: t("printMissingBarcodeCount", { count: missingBarcodeCount }),
          });
          return;
        }
        if (!activeIds.length) {
          toast({ variant: "error", description: t("printNoPrintableProducts") });
          return;
        }
        setPrintQueue(activeIds);
        const ok = await performPrintTags(activeIds, savedValues, "print");
        if (ok) {
          toast({
            variant: "success",
            description: t("printQueued", { count: activeIds.length }),
            actionLabel: t("changePrintSettings"),
            actionHref: "/settings/printing",
          });
          setSelectedIds(new Set());
          setPrintQueue([]);
        }
      } catch (error) {
        toast({
          variant: "error",
          description: error instanceof Error ? error.message : t("priceTagsFailed"),
        });
      } finally {
        setQuickPrintLoading(false);
      }
    },
    [
      buildSavedPrintValues,
      defaultPrintStoreId,
      performPrintTags,
      printForm,
      printProfileSettings,
      printProfileQuery.isLoading,
      quickPrintLoading,
      openPrintSettings,
      t,
      toast,
      trpcUtils.products.byIds,
    ],
  );
  const archiveProduct = archiveMutation.mutate;
  const restoreProduct = restoreMutation.mutate;
  const { duplicateProduct, isLoading: duplicatingProduct } = quickDuplicate;
  const getProductActions = useCallback(
    (product: ProductRow) => {
      if (!canManageProducts) {
        return [
          {
            key: "view",
            label: tCommon("view"),
            icon: ViewIcon,
            href: `/products/${product.id}`,
            openInNewTab: false,
          },
        ];
      }

      if (product.hiddenInStore && !product.isDeleted) {
        return [
          {
            key: "show-in-store",
            label: t("showInStore"),
            icon: RestoreIcon,
            disabled: storeVisibilityMutation.isLoading,
            onSelect: () => changeStoreVisibility([product.id], false),
          },
          ...(role === "ADMIN"
            ? [
                {
                  key: "delete-permanent",
                  label: t("deletePermanent"),
                  icon: DeleteIcon,
                  variant: "danger" as const,
                  onSelect: () => setDeleteTarget(product.id),
                },
              ]
            : []),
        ];
      }
      const managementActions = product.isDeleted
        ? [
            {
              key: "restore",
              label: t("restore"),
              icon: RestoreIcon,
              onSelect: async () => {
                if (
                  !(await confirm({ description: t("confirmRestore"), confirmVariant: "danger" }))
                ) {
                  return;
                }
                restoreProduct({ productId: product.id });
              },
            },
          ]
        : [
            {
              key: "edit",
              label: tCommon("edit"),
              icon: EditIcon,
              href: buildProductListLaunchedHref(`/products/${product.id}`),
              openInNewTab: false,
              onSelect: persistProductsReturnState,
            },
            ...(enableBarcode
              ? [
                  {
                    key: "print-labels",
                    label: t("printLabels"),
                    icon: PrintIcon,
                    onSelect: () => {
                      if (!hasPrintableBarcode(product as BarcodePrintProduct)) {
                        toast({ variant: "error", description: t("printMissingBarcode") });
                        return;
                      }
                      void openPrintForProducts([product.id]);
                    },
                  },
                ]
              : []),
            {
              key: "duplicate",
              label: t("duplicate"),
              icon: CopyIcon,
              disabled: duplicatingProduct,
              onSelect: () => {
                if (!storeId) {
                  setDuplicateTarget({ id: product.id, name: product.name });
                  return;
                }
                duplicateProduct(product.id, storeId);
              },
            },
            {
              key: "selective-duplicate",
              label: t("selectiveDuplicate"),
              icon: CopyIcon,
              onSelect: () => {
                setDuplicateTarget({ id: product.id, name: product.name });
              },
            },
            ...(canEditBranchPrices
              ? [
                  {
                    key: "branch-prices",
                    label: t("branchPrices.title"),
                    icon: StoresIcon,
                    disabled: inlineStorePriceMutation.isLoading,
                    onSelect: () =>
                      openBranchPrices(
                        [{ id: product.id, name: product.name }],
                        () => getVisibleProductMoreTrigger(product.id),
                      ),
                  },
                ]
              : []),
            {
              key: "prepare-in-stores",
              label: t("prepareInStores"),
              icon: CopyIcon,
              disabled: inlineProductMutation.isLoading || inlineStorePriceMutation.isLoading,
              onSelect: () => {
                if (inlineProductMutation.isLoading || inlineStorePriceMutation.isLoading) return;
                // Keep the identity through closing, when refreshed rows can remount again.
                storePreparationFocusProductIdRef.current = product.id;
                refreshStorePreparationReturnFocus();
                setStorePreparationTarget({
                  id: product.id,
                  name: product.name,
                  sku: product.sku,
                  sourceStoreId: selectedStore?.id,
                });
              },
            },
            ...(storeId
              ? [
                  {
                    key: "hide-in-store",
                    label: t("hideInStore"),
                    icon: ArchiveIcon,
                    disabled: storeVisibilityMutation.isLoading,
                    onSelect: () => changeStoreVisibility([product.id], true),
                  },
                ]
              : []),
            {
              key: "archive",
              label: t("archiveEverywhere"),
              icon: ArchiveIcon,
              variant: "danger" as const,
              onSelect: async () => {
                if (
                  !(await confirm({ description: t("confirmArchive"), confirmVariant: "danger" }))
                ) {
                  return;
                }
                archiveProduct({ productId: product.id });
              },
            },
          ];

      return role === "ADMIN"
        ? [
            ...managementActions,
            {
              key: "delete-permanent",
              label: t("deletePermanent"),
              icon: DeleteIcon,
              variant: "danger" as const,
              onSelect: () => setDeleteTarget(product.id),
            },
          ]
        : managementActions;
    },
    [
      archiveProduct,
      changeStoreVisibility,
      storeVisibilityMutation.isLoading,
      buildProductListLaunchedHref,
      canManageProducts,
      canEditBranchPrices,
      role,
      confirm,
      enableBarcode,
      getVisibleProductMoreTrigger,
      openPrintForProducts,
      openBranchPrices,
      persistProductsReturnState,
      duplicateProduct,
      duplicatingProduct,
      inlineProductMutation.isLoading,
      inlineStorePriceMutation.isLoading,
      refreshStorePreparationReturnFocus,
      restoreProduct,
      selectedStore?.id,
      storeId,
      t,
      tCommon,
      toast,
    ],
  );

  const productColumns = useMemo<ColumnDef<ProductRow>[]>(() => {
    const sortableColumn = (
      key: ProductSortKey,
      label: string,
      cell: ColumnDef<ProductRow>["cell"],
      options?: {
        accessorFn?: (product: ProductRow) => string | number | boolean | null;
        className?: string;
        headerClassName?: string;
        cellClassName?: string;
      },
    ): ColumnDef<ProductRow> => ({
      id: key,
      header: label,
      accessorFn: options?.accessorFn ?? (() => ""),
      cell,
      sortDescFirst: defaultSortDirectionByKey[key] === "desc",
      meta: {
        className: options?.className,
        headerClassName: options?.headerClassName,
        cellClassName: options?.cellClassName,
      },
    });

    const columns: ColumnDef<ProductRow>[] = [];

    if (canSelectProducts) {
      columns.push({
        id: "select",
        header: () => (
          <Checkbox
            checked={allSelected}
            onCheckedChange={toggleSelectAll}
            aria-label={tWorkspace("selectPage")}
          />
        ),
        cell: ({ row }) => {
          const product = row.original;
          return (
            <Checkbox
              checked={selectedIds.has(product.id)}
              onCheckedChange={() => toggleSelect(product.id)}
              aria-label={t("selectProduct", { name: product.name })}
            />
          );
        },
        enableSorting: false,
        meta: {
          className: "w-11",
        },
      });
    }

    if (visibleProductColumnSet.has("sku")) {
      columns.push(
        sortableColumn(
          "sku",
          t("sku"),
          ({ row }) => (
            <span className="font-mono text-xs text-muted-foreground">{row.original.sku}</span>
          ),
          {
            accessorFn: (product) => product.sku,
            className: "min-w-[8rem]",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("image")) {
      columns.push(
        sortableColumn(
          "image",
          t("imageLabel"),
          ({ row }) => {
            const product = row.original;
            const previewImageUrl = getProductPreviewUrl(product);
            return previewImageUrl ? (
              <ProductListPhoto
                src={previewImageUrl}
                preferredSrc={product.thumbnailUrl}
                alt={product.name}
                className="h-9 w-9 rounded-md border border-border object-cover"
              />
            ) : (
              <div className="flex h-9 w-9 items-center justify-center rounded-md border border-border bg-muted/40">
                <EmptyIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
              </div>
            );
          },
          {
            accessorFn: (product) => hasProductImage(product),
            className: "w-14",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("name")) {
      columns.push(
        sortableColumn(
          "name",
          t("name"),
          ({ row }) => {
            const product = row.original;
            return (
              <div className="min-w-[15rem] space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <InlineEditableCell
                    rowId={product.id}
                    row={product}
                    value={product.name}
                    definition={inlineEditRegistry.products.name}
                    context={inlineProductsContext}
                    role={role}
                    locale={locale}
                    columnLabel={t("name")}
                    tTable={t}
                    tCommon={tCommon}
                    enabled={inlineEditingEnabled && !product.hiddenInStore}
                    executeMutation={executeInlineProductMutation}
                    className="font-semibold text-foreground"
                  />
                  {product.isBundle ? <Badge variant="muted">{t("typeBundle")}</Badge> : null}
                  {product.hiddenInStore ? (
                    <Badge variant="muted">{t("hiddenInStore")}</Badge>
                  ) : null}
                  {product.isDeleted ? <Badge variant="muted">{t("archived")}</Badge> : null}
                </div>
              </div>
            );
          },
          {
            accessorFn: (product) => product.name,
            className: "min-w-[18rem]",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("category")) {
      columns.push(
        sortableColumn(
          "category",
          t("category"),
          ({ row }) => {
            const product = row.original;
            const productCategories = getProductCategories(product);
            return (
              <div className="flex min-w-[12rem] flex-wrap items-center gap-1.5">
                <InlineEditableCell
                  rowId={product.id}
                  row={product}
                  value={product.category}
                  definition={inlineEditRegistry.products.category}
                  context={inlineProductsContext}
                  role={role}
                  locale={locale}
                  columnLabel={t("category")}
                  tTable={t}
                  tCommon={tCommon}
                  enabled={inlineEditingEnabled && !product.hiddenInStore}
                  executeMutation={executeInlineProductMutation}
                />
                {productCategories
                  .filter((value) => value !== product.category)
                  .map((value) => (
                    <Badge key={value} variant="muted">
                      {value}
                    </Badge>
                  ))}
              </div>
            );
          },
          {
            accessorFn: (product) => product.category ?? "",
            className: "min-w-[13rem]",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("unit")) {
      columns.push(
        sortableColumn("unit", t("unit"), ({ row }) => <span>{row.original.unit}</span>, {
          accessorFn: (product) => product.unit ?? "",
          className: "min-w-[7rem]",
        }),
      );
    }

    if (visibleProductColumnSet.has("onHandQty")) {
      columns.push(
        sortableColumn(
          "onHandQty",
          tInventory("onHand"),
          ({ row }) => {
            const product = row.original;
            const readinessState = getProductReadiness(product);
            return (
              <InlineEditableCell
                rowId={product.id}
                row={product}
                value={product.onHandQty}
                definition={inlineEditRegistry.products.onHand}
                stockIdentity={storeId ? {storeId,productId:product.id} : undefined}
                context={inlineProductsContext}
                role={role}
                locale={locale}
                columnLabel={tInventory("onHand")}
                tTable={t}
                tCommon={tCommon}
                enabled={inlineEditingEnabled && !product.hiddenInStore}
                executeMutation={executeInlineProductMutation}
                className={
                  readinessState.negativeStock
                    ? "font-semibold text-danger"
                    : "font-semibold text-foreground"
                }
              />
            );
          },
          {
            accessorFn: (product) => product.onHandQty,
            className: "min-w-[8rem]",
            headerClassName: "text-right",
            cellClassName: "text-right",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("salePrice")) {
      columns.push(
        sortableColumn(
          "salePrice",
          t("salePrice"),
          ({ row }) => {
            const product = row.original;
            return (
              <div className="flex min-w-[8rem] flex-wrap items-center justify-end gap-2">
                <InlineEditableCell
                  rowId={product.id}
                  row={product}
                  value={showEffectivePrice ? product.effectivePriceKgs : product.basePriceKgs}
                  definition={inlineEditRegistry.products.salePrice}
                  context={inlineProductsContext}
                  role={role}
                  locale={locale}
                  columnLabel={t("salePrice")}
                  editHint={warehousePriceEditHint}
                  tTable={t}
                  tCommon={tCommon}
                  enabled={inlineEditingEnabled && !product.hiddenInStore}
                  executeMutation={executeInlineProductMutation}
                  className="font-semibold text-foreground"
                />
              </div>
            );
          },
          {
            accessorFn: resolveSalePriceForSort,
            className: "min-w-[9rem]",
            headerClassName: "text-right",
            cellClassName: "text-right",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("wholesalePrice")) {
      columns.push({
        id: "wholesalePrice",
        header: t("wholesalePrice"),
        enableSorting: false,
        cell: ({ row }) => (
          <div data-product-wholesale-price>{wholesalePriceCell(row.original)}</div>
        ),
        meta: {
          className: "min-w-[9rem]",
          headerClassName: "text-right",
          cellClassName: "text-right",
        },
      });
    }

    if (visibleProductColumnSet.has("avgCost")) {
      columns.push(
        sortableColumn(
          "avgCost",
          t("avgCost"),
          ({ row }) => {
            const product = row.original;
            return (
              <InlineEditableCell
                rowId={product.id}
                row={product}
                value={product.avgCostKgs}
                definition={inlineEditRegistry.products.avgCost}
                context={inlineProductsContext}
                role={role}
                locale={locale}
                columnLabel={t("avgCost")}
                editHint={editableCostHint}
                tTable={t}
                tCommon={tCommon}
                enabled={inlineEditingEnabled && !product.hiddenInStore}
                executeMutation={executeInlineProductMutation}
                className="justify-end font-semibold text-foreground"
              />
            );
          },
          {
            accessorFn: (product) => product.avgCostKgs ?? Number.NEGATIVE_INFINITY,
            className: "min-w-[8rem]",
            headerClassName: "text-right",
            cellClassName: "text-right",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("barcodes")) {
      columns.push(
        sortableColumn(
          "barcodes",
          t("barcodes"),
          ({ row }) => {
            const barcodeSummary = getBarcodeSummary(row.original.barcodes);
            return <span className="text-xs text-muted-foreground">{barcodeSummary.label}</span>;
          },
          {
            accessorFn: resolveBarcodeSortValue,
            className: "min-w-[9rem]",
          },
        ),
      );
    }

    if (visibleProductColumnSet.has("readiness")) {
      columns.push({
        id: "readiness",
        header: t("readinessColumn"),
        cell: ({ row }) => {
          const readinessSummary = getProductReadinessSummary(getProductReadiness(row.original));
          return <Badge variant={readinessSummary.variant}>{readinessSummary.label}</Badge>;
        },
        enableSorting: false,
        meta: {
          className: "min-w-[9rem]",
        },
      });
    }

    if (visibleProductColumnSet.has("stores")) {
      columns.push(
        sortableColumn(
          "stores",
          t("stores"),
          ({ row }) => {
            const storeInfo = getStoreInfo(
              row.original.inventorySnapshots.map((snapshot) => snapshot.storeId),
            );
            return storeInfo.names.length ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-help text-foreground">{storeInfo.summary}</span>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{storeInfo.names.join(", ")}</p>
                </TooltipContent>
              </Tooltip>
            ) : (
              <span className="text-muted-foreground">{storeInfo.summary}</span>
            );
          },
          {
            accessorFn: resolveStoreSortValue,
            className: "min-w-[10rem]",
          },
        ),
      );
    }

    columns.push({
      id: "actions",
      header: tCommon("actions"),
      cell: ({ row }) => (
        <RowActions
          actions={getProductActions(row.original)}
          maxInline={1}
          moreLabel={tCommon("tooltips.moreActions")}
          moreTriggerRef={getProductMoreTriggerRef(row.original.id, "table")}
          className="justify-end"
        />
      ),
      enableSorting: false,
      meta: {
        className: "w-[9rem]",
        headerClassName: "text-right",
        cellClassName: "text-right",
      },
    });

    return columns;
  }, [
    allSelected,
    canSelectProducts,
    editableCostHint,
    executeInlineProductMutation,
    getBarcodeSummary,
    getProductCategories,
    getProductReadiness,
    getProductReadinessSummary,
    getProductActions,
    getProductMoreTriggerRef,
    getProductPreviewUrl,
    getStoreInfo,
    hasProductImage,
    inlineEditingEnabled,
    inlineProductsContext,
    wholesalePriceCell,
    locale,
    resolveBarcodeSortValue,
    resolveSalePriceForSort,
    resolveStoreSortValue,
    role,
    selectedIds,
    storeId,
    showEffectivePrice,
    t,
    tCommon,
    tWorkspace,
    tInventory,
    toggleSelect,
    toggleSelectAll,
    visibleProductColumnSet,
    warehousePriceEditHint,
  ]);

  const handleExportImages = () => {
    const startedAt = Date.now();
    setExportImagesProgress({
      status: "running",
      done: 0,
      total: 0,
      currentName: "",
      elapsedSeconds: 0,
      startedAt,
    });

    const params = new URLSearchParams();
    if (storeId) params.set("storeId", storeId);
    if (selectedStore?.name) params.set("storeName", selectedStore.name);

    const es = new EventSource(`/api/products/export-images?${params.toString()}`);

    const ticker = setInterval(() => {
      setExportImagesProgress((prev) =>
        prev ? { ...prev, elapsedSeconds: Math.floor((Date.now() - prev.startedAt) / 1000) } : prev,
      );
    }, 1000);

    es.onmessage = (event: MessageEvent<string>) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const data = JSON.parse(event.data);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      if (data.type === "total") {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        setExportImagesProgress((prev) => (prev ? { ...prev, total: data.count as number } : prev));
      } else if (data.type === "progress") {
        setExportImagesProgress((prev) =>
          prev
            ? {
                ...prev,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                done: data.done as number,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                total: data.total as number,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                currentName: (data.name as string) || prev.currentName,
              }
            : prev,
        );
      } else if (data.type === "zipping") {
        setExportImagesProgress((prev) => (prev ? { ...prev, status: "zipping" } : prev));
      } else if (data.type === "ready") {
        es.close();
        clearInterval(ticker);
        setExportImagesProgress((prev) =>
          prev
            ? {
                ...prev,
                status: "done",
                elapsedSeconds: Math.floor((Date.now() - prev.startedAt) / 1000),
              }
            : prev,
        );
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        const downloadToken = data.token as string;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        const filename = data.filename as string;
        const link = document.createElement("a");
        link.href = `/api/products/export-images/download?token=${encodeURIComponent(downloadToken)}`;
        link.download = filename;
        link.click();
      } else if (data.type === "error") {
        es.close();
        clearInterval(ticker);
        setExportImagesProgress((prev) => (prev ? { ...prev, status: "error" } : prev));
      }
    };

    es.onerror = () => {
      es.close();
      clearInterval(ticker);
      setExportImagesProgress((prev) => (prev ? { ...prev, status: "error" } : prev));
    };
  };

  const openExportDialog = (format: DownloadFormat = exportFormat) => {
    setExportFormat(format);
    setExportDialogOpen(true);
  };

  const toggleExportColumn = (columnKey: ProductExportColumnKey) => {
    setSelectedExportColumns((current) =>
      current.includes(columnKey)
        ? current.filter((key) => key !== columnKey)
        : productExportColumnKeys.filter((key) => key === columnKey || current.includes(key)),
    );
  };

  const handleExport = async () => {
    const selectedColumns = productExportColumns
      .filter(({ key }) => selectedExportColumnSet.has(key))
      .map(({ key }) => key);
    if (!selectedColumns.length) {
      toast({ variant: "error", description: t("exportSelectColumnsRequired") });
      return;
    }
    // Native form download keeps large exports out of application/browser memory.
    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/api/products/export";
    form.target = "_blank";
    const payload = {
      search: search || undefined,
      category: category || undefined,
      type: productType === "all" ? undefined : productType,
      readiness: readiness === "all" ? undefined : readiness,
      includeArchived: showArchived,
      storeId: storeId || undefined,
      columns: selectedColumns,
      ids: selectedIds.size && !allResultsSelected ? Array.from(selectedIds) : undefined,
    };
    for (const [name, value] of Object.entries({
      payload: JSON.stringify(payload),
      format: exportFormat,
    })) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    form.remove();
    setExportDialogOpen(false);
  };

  const handlePrintTags = async (
    values: z.infer<typeof printSchema>,
    mode: "download" | "print",
  ) => {
    const queue = printQueue;
    const ok = await performPrintTags(queue, values, mode);
    if (ok) {
      setLegacyProductsPrintModalOpen(false);
      setSelectedIds(new Set());
      setPrintQueue([]);
    }
  };

  const handleBulkArchiveState = async (archived: boolean) => {
    if (!selectedList.length || bulkArchiveRunningRef.current) return;
    bulkArchiveRunningRef.current = true;
    setBulkArchiveRunning(true);
    const selection = [...selectedList];
    try {
      if (
        !(await confirm({
          description: t(archived ? "confirmBulkArchive" : "confirmBulkRestore"),
          confirmVariant: "danger",
        }))
      )
        return;
      const result = await updateSelectedProductArchiveState({
        selectedIds: selection,
        archived,
        loadProducts: (ids) => trpcUtils.products.byIds.fetch({ ids }, { staleTime: 0 }),
        updateProduct: (productId) =>
          archived
            ? bulkArchiveMutation.mutateAsync({ productId })
            : bulkRestoreMutation.mutateAsync({ productId }),
      });
      result.succeededIds.forEach((id) => patchProductArchiveState(id, archived));
      await Promise.all([
        productsBootstrapUtils.invalidate(productsBootstrapInput),
        productsListUtils.invalidate(),
        trpcUtils.products.listContext.invalidate(),
        trpcUtils.stores.catalogSettings.invalidate(),
        trpcUtils.products.byIds.invalidate(),
        trpcUtils.inventory.searchProducts.invalidate(),
      ]);
      const completed = new Set([...result.succeededIds, ...result.skippedIds]);
      setSelectedIds((current) => new Set([...current].filter((id) => !completed.has(id))));
      toast({
        variant: result.failedIds.length ? "error" : "success",
        description: result.failedIds.length
          ? t("bulkActionPartial", {
              succeeded: result.succeededIds.length,
              failed: result.failedIds.length,
            })
          : t(archived ? "bulkArchiveSuccess" : "bulkRestoreSuccess", {
              count: result.succeededIds.length,
            }),
      });
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
      bulkArchiveRunningRef.current = false;
      setBulkArchiveRunning(false);
    }
  };

  const handleBulkArchive = () => handleBulkArchiveState(true);
  const handleBulkRestore = () => handleBulkArchiveState(false);

  const handleBulkCategoryApply = () => {
    if (!selectedList.length) {
      return;
    }
    if (bulkCategoryMode === "clear") {
      bulkCategoryMutation.mutate({
        productIds: selectedList,
        category: null,
        mode: "replace",
      });
      return;
    }
    const trimmed = bulkCategoryValue.trim();
    if (!trimmed) {
      return;
    }
    bulkCategoryMutation.mutate({
      productIds: selectedList,
      category: trimmed,
      mode: "add",
    });
  };

  const handleArrangeCategoriesWithAi = async () => {
    if (!canManageProducts || arrangeCategoriesRunning) {
      return;
    }
    const targetIds = selectedList.length ? selectedList : products.map((product) => product.id);
    if (!targetIds.length) {
      toast({ variant: "info", description: t("aiArrangeCategoriesEmpty") });
      return;
    }
    if (
      !(await confirm({
        description: t("aiArrangeCategoriesConfirm", { count: targetIds.length }),
        confirmVariant: "primary",
      }))
    ) {
      return;
    }

    const chunks: string[][] = [];
    for (let index = 0; index < targetIds.length; index += aiArrangeCategoriesBatchSize) {
      chunks.push(targetIds.slice(index, index + aiArrangeCategoriesBatchSize));
    }

    const summary = {
      processedCount: 0,
      scannedCount: 0,
      eligibleCount: 0,
      updatedCount: 0,
      skippedCount: 0,
    };

    setArrangeCategoriesProgress({
      status: "running",
      totalCount: targetIds.length,
      processedCount: 0,
      scannedCount: 0,
      eligibleCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      batchIndex: 0,
      batchCount: chunks.length,
      startedAt: Date.now(),
      errorMessage: null,
    });

    try {
      for (const [batchIndex, chunk] of chunks.entries()) {
        setArrangeCategoriesProgress((current) =>
          current
            ? {
                ...current,
                batchIndex: batchIndex + 1,
              }
            : current,
        );

        const result = await arrangeCategoriesMutation.mutateAsync({ productIds: chunk });
        summary.processedCount += chunk.length;
        summary.scannedCount += result.scanned;
        summary.eligibleCount += result.eligible;
        summary.updatedCount += result.updated;
        summary.skippedCount += result.skipped;

        setArrangeCategoriesProgress((current) =>
          current
            ? {
                ...current,
                processedCount: summary.processedCount,
                scannedCount: summary.scannedCount,
                eligibleCount: summary.eligibleCount,
                updatedCount: summary.updatedCount,
                skippedCount: summary.skippedCount,
                batchIndex: batchIndex + 1,
              }
            : current,
        );
      }

      setArrangeCategoriesProgress((current) =>
        current
          ? {
              ...current,
              status: "done",
              processedCount: targetIds.length,
              scannedCount: summary.scannedCount,
              eligibleCount: summary.eligibleCount,
              updatedCount: summary.updatedCount,
              skippedCount: summary.skippedCount,
              batchIndex: chunks.length,
            }
          : current,
      );

      await productsBootstrapQuery.refetch();
      setSelectedIds(new Set());
      toast({
        variant: "success",
        description: t("aiArrangeCategoriesSuccess", {
          updated: summary.updatedCount,
          skipped: summary.skippedCount,
        }),
      });
    } catch (error) {
      await productsBootstrapQuery.refetch();
      const errorMessage = translateError(tErrors, error as Parameters<typeof translateError>[1]);
      setArrangeCategoriesProgress((current) =>
        current
          ? {
              ...current,
              status: "error",
              errorMessage,
            }
          : current,
      );
      toast({
        variant: "error",
        description: errorMessage,
      });
    }
  };

  const handleCategoryCreate = () => {
    const trimmed = categoryInputValue.trim();
    if (!trimmed) {
      return;
    }
    if (categoryAlreadyExists) {
      toast({ variant: "error", description: t("categoriesManageDuplicate") });
      return;
    }
    createCategoryMutation.mutate({ name: trimmed, storeId: storeId || undefined });
  };

  const handleCategoryRemove = () => {
    if (!categoryToRemove) {
      return;
    }
    removeCategoryMutation.mutate({ name: categoryToRemove, storeId: storeId || undefined });
  };

  const handleBulkStorePriceApply = async (values: z.infer<typeof bulkStorePriceSchema>) => {
    if (!selectedList.length) {
      return;
    }
    try {
      await Promise.all(
        selectedList.map((productId) =>
          bulkStorePriceMutation.mutateAsync({
            storeId: values.storeId,
            productId,
            priceKgs: values.priceKgs,
            variantId: null,
          }),
        ),
      );
      productsBootstrapQuery.refetch();
      toast({
        variant: "success",
        description: t("bulkStorePriceSuccess", { count: selectedList.length }),
      });
      setBulkStorePriceOpen(false);
      setSelectedIds(new Set());
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    }
  };

  const handleBulkGenerateBarcodes = async () => {
    if (!enableBarcode || !selectedList.length || !canManageProducts) {
      return;
    }
    if (
      !(await confirm({
        description: t("confirmBulkGenerateBarcodes", {
          count: selectedList.length,
        }),
      }))
    ) {
      return;
    }
    bulkGenerateBarcodesMutation.mutate({
      mode: "EAN13",
      filter: {
        productIds: selectedList,
        limit: selectedList.length,
      },
    });
  };

  const startDescriptionGenerationForIds = async (
    targetIds: string[],
    options: { overwriteExisting?: boolean } = {},
  ) => {
    if (!targetIds.length || !canManageProducts || bulkDescriptionRunning) {
      return;
    }
    const overwriteExisting = options.overwriteExisting ?? true;
    if (
      !(await confirm({
        description: t(
          overwriteExisting
            ? "confirmBulkGenerateDescriptions"
            : "confirmBulkGenerateMissingDescriptions",
          { count: targetIds.length },
        ),
      }))
    ) {
      return;
    }
    startDescriptionGenerationJobMutation.mutate({
      source: ProductDescriptionGenerationSource.PRODUCTS_PAGE,
      storeId: storeId || undefined,
      productIds: targetIds,
      locale: normalizeLocale(locale) ?? defaultLocale,
      overwriteExisting,
    });
  };

  const handleBulkGenerateDescriptions = async () => {
    await startDescriptionGenerationForIds([...selectedList], { overwriteExisting: true });
  };

  const handleBulkGenerateMissingDescriptions = async () => {
    await startDescriptionGenerationForIds([...selectedList], { overwriteExisting: false });
  };

  const handleBulkGenerateDescriptionsForCurrentFilter = async (
    options: { overwriteExisting?: boolean } = {},
  ) => {
    if (!canManageProducts || bulkDescriptionRunning) {
      return;
    }
    setSelectingAllResults(true);
    try {
      const ids = await fetchFilteredProductIds();
      await startDescriptionGenerationForIds(ids, {
        overwriteExisting: options.overwriteExisting ?? true,
      });
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
      setSelectingAllResults(false);
    }
  };

  const newProductHref = buildProductListLaunchedHref("/products/new");
  const newBundleHref = buildProductListLaunchedHref("/products/new", { type: "bundle" });
  const productCreateStoreQuery = storeId ? `storeId=${encodeURIComponent(storeId)}` : "";
  const importProductsHref = productCreateStoreQuery
    ? `/settings/import?${productCreateStoreQuery}`
    : "/settings/import";

  return (
    <div>
      <PageHeader
        compactMobile
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          canManageProducts ? (
            <TooltipProvider>
              <div className="flex w-full items-center gap-2 md:flex-wrap sm:w-auto">
                <Link
                  href={newProductHref}
                  className="flex-1 sm:flex-none"
                  onClick={persistProductsReturnState}
                >
                  <Button className="w-full sm:w-auto" data-tour="products-create">
                    <AddIcon className="h-4 w-4" aria-hidden />
                    {t("newProduct")}
                  </Button>
                </Link>
                {canConfigureWarehousePrices ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="hidden lg:inline-flex"
                    onClick={(event) => openWarehousePriceLinks(event.currentTarget)}
                  >
                    <StoresIcon className="h-4 w-4" aria-hidden />
                    {t("warehousePrices.title")}
                  </Button>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      ref={productsActionsTriggerRef}
                      type="button"
                      variant="secondary"
                      className="shrink-0 max-md:h-11 max-md:w-11 max-md:p-0"
                      aria-label={tCommon("moreActions")}
                    >
                      <MoreIcon className="h-4 w-4" aria-hidden />
                      <span className="hidden md:inline">{tCommon("actions")}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[240px]">
                    {canConfigureWarehousePrices ? (
                      <DropdownMenuItem
                        className="lg:hidden"
                        onSelect={() => openWarehousePriceLinks(productsActionsTriggerRef.current)}
                      >
                        <StoresIcon className="h-4 w-4" aria-hidden />
                        {t("warehousePrices.title")}
                      </DropdownMenuItem>
                    ) : null}
                    {canUseBundles ? (
                      <DropdownMenuItem asChild>
                        <Link href={newBundleHref} onClick={persistProductsReturnState}>
                          <AddIcon className="h-4 w-4" aria-hidden />
                          {t("newBundle")}
                        </Link>
                      </DropdownMenuItem>
                    ) : null}
                    {isAdmin ? (
                      <DropdownMenuItem asChild>
                        <Link href={importProductsHref}>
                          <DownloadIcon className="h-4 w-4 rotate-180" aria-hidden />
                          {t("importProducts")}
                        </Link>
                      </DropdownMenuItem>
                    ) : null}
                    {isAdmin && storeId && canAssortments ? (
                      <DropdownMenuItem asChild>
                        <Link
                          href={`/settings/store-groups?storeId=${encodeURIComponent(storeId)}`}
                        >
                          {t("configureStoreAssortment")}
                        </Link>
                      </DropdownMenuItem>
                    ) : null}
                    {isAdmin && canBulkProducts ? (
                      <DropdownMenuItem asChild>
                        <Link href="/products/review">
                          <ViewIcon className="h-4 w-4" aria-hidden />
                          {t("reviewDuplicates")}
                        </Link>
                      </DropdownMenuItem>
                    ) : null}
                    {canAssortments ? (
                      <DropdownMenuItem disabled={!storeId} onSelect={openAssignExistingProducts}>
                        <CopyIcon className="h-4 w-4" aria-hidden />
                        {t("addExistingProducts")}
                      </DropdownMenuItem>
                    ) : null}
                    {enableBarcode ? (
                      <DropdownMenuItem onSelect={openPrintSettings}>
                        <PrintIcon className="h-4 w-4" aria-hidden />
                        {t("changePrintSettings")}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    {canBulkPrices ? (
                      <DropdownMenuItem
                        disabled={!stores.length}
                        onSelect={() => setBulkOpen(true)}
                      >
                        <EditIcon className="h-4 w-4" aria-hidden />
                        {t("bulkPriceUpdate")}
                      </DropdownMenuItem>
                    ) : null}
                    {canBulkProducts ? (
                      <DropdownMenuItem
                      disabled={
                        aiFeaturesVisuallyDisabled || !products.length || arrangeCategoriesRunning
                      }
                      onSelect={() => void handleArrangeCategoriesWithAi()}
                    >
                        {arrangeCategoriesRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                        {arrangeCategoriesRunning ? tCommon("loading") : t("aiArrangeCategories")}
                        {aiFeaturesVisuallyDisabled ? (
                          <Badge variant="muted" className="ml-auto">
                            {t("aiUnavailableBadge")}
                          </Badge>
                        ) : null}
                      </DropdownMenuItem>
                    ) : null}
                    {canBulkAi ? (
                      <DropdownMenuItem
                            disabled={
                              aiDescriptionGenerationDisabled ||
                              bulkDescriptionRunning ||
                              selectingAllResults ||
                              productsTotal <= 0
                            }
                            onSelect={() => void handleBulkGenerateDescriptionsForCurrentFilter()}
                          >
                        {selectingAllResults || bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                        {t("bulkGenerateDescriptions")} ({productsTotal})
                        {aiDescriptionGenerationDisabled ? (
                          <Badge variant="muted" className="ml-auto">
                            {t("aiUnavailableBadge")}
                          </Badge>
                        ) : null}
                      </DropdownMenuItem>
                    ) : null}
                    {canBulkAi ? (
                      <DropdownMenuItem
                            disabled={
                              aiDescriptionGenerationDisabled ||
                              bulkDescriptionRunning ||
                              selectingAllResults ||
                              productsTotal <= 0
                            }
                            onSelect={() =>
                              void handleBulkGenerateDescriptionsForCurrentFilter({
                                overwriteExisting: false,
                              })
                            }
                          >
                        {selectingAllResults || bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                        {t("bulkGenerateMissingDescriptions")} ({productsTotal})
                      </DropdownMenuItem>
                    ) : null}
                    {enableBarcode && selectedList.length ? (
                      <>
                        <DropdownMenuItem
                          data-tour="products-print-tags"
                          onSelect={() => void openPrintForProducts(selectedList)}
                        >
                          <PrintIcon className="h-4 w-4" aria-hidden />
                          {t("printPriceTags")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            void openPrintForProducts(selectedList, undefined, { settings: true })
                          }
                        >
                          <MoreIcon className="h-4 w-4" aria-hidden />
                          {t("changePrintSettings")}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    <DropdownMenuSeparator />
                    {canRawExport ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          openExportDialog("csv");
                        }}
                      >
                        <DownloadIcon className="h-4 w-4" aria-hidden />
                        {t("exportCsv")}
                      </DropdownMenuItem>
                    ) : null}
                    {canExpandedExports ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          openExportDialog("xlsx");
                        }}
                      >
                        <DownloadIcon className="h-4 w-4" aria-hidden />
                        {t("exportXlsx")}
                      </DropdownMenuItem>
                    ) : null}
                    {canBulkProducts ? (
                      <DropdownMenuItem
                      disabled={Boolean(
                        exportImagesProgress &&
                        exportImagesProgress.status !== "done" &&
                        exportImagesProgress.status !== "error",
                      )}
                      onSelect={() => {
                        handleExportImages();
                      }}
                    >
                        <DownloadIcon className="h-4 w-4" aria-hidden />
                        {t("exportImagesZip")}
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </TooltipProvider>
          ) : undefined
        }
      />
      {canManageProducts && billing.data ? <SubscriptionFeatureAvailability
        features={["bulkProducts", "bulkAiContent", "priceBooks", "assortments", "bundles"]}
        flags={billing.data.featureFlags} featurePlans={billing.data.featurePlans}
        currentPlan={billing.data.plan} canManage={isAdmin} isTrial={Boolean(billing.data.trialOffer)} /> : null}
      <ListToolbar
        total={productsData && !productsError ? productsTotal : undefined}
        resultCountLabel={resultCountLabel}
        loading={
          !productsTableStateReady ||
          productsBootstrapQuery.isFetching
        }
        filters={[
          ...(search
            ? [
                {
                  key: "search",
                  label: `${tCommon("search")}: ${search}`,
                  onRemove: () => setSearch(""),
                },
              ]
            : []),
          ...(category
            ? [{ key: "category", label: category, onRemove: () => setCategory("") }]
            : []),
          ...(productType !== "all"
            ? [
                {
                  key: "type",
                  label: t(productType === "bundle" ? "typeBundle" : "typeProduct"),
                  onRemove: () => setProductType("all"),
                },
              ]
            : []),
          ...(readiness !== "all"
            ? [{ key: "readiness", label: t(readiness), onRemove: () => setReadiness("all") }]
            : []),
          ...(showArchived
            ? [
                {
                  key: "archived",
                  label: t("showArchived"),
                  onRemove: () => setShowArchived(false),
                },
              ]
            : []),
        ]}
        onReset={() =>
          setProductsTableState((current) => ({
            ...current,
            search: "",
            category: "",
            productType: "all",
            readiness: "all",
            showArchived: false,
            page: 1,
          }))
        }
        extraCount={
          Number(productType !== "all") + Number(readiness !== "all") + Number(showArchived)
        }
        extra={
          <>
            <FilterField id="products-type" label={t("typeLabel")}>
              <Select
                value={productType}
                onValueChange={(value) => setProductType(value as "all" | "product" | "bundle")}
              >
                <SelectTrigger id="products-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("allTypes")}</SelectItem>
                  <SelectItem value="product">{t("typeProduct")}</SelectItem>
                  <SelectItem value="bundle">{t("typeBundle")}</SelectItem>
                </SelectContent>
              </Select>
            </FilterField>
            <FilterField id="products-readiness" label={t("readinessFilter")}>
              <Select
                value={readiness}
                onValueChange={(value) =>
                  setReadiness(value as z.infer<typeof productReadinessFilterSchema>)
                }
              >
                <SelectTrigger id="products-readiness">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("readinessAll")}</SelectItem>
                  {enableBarcode ? (
                    <SelectItem value="missingBarcode">{t("missingBarcode")}</SelectItem>
                  ) : null}
                  <SelectItem value="missingImage">{t("missingImage")}</SelectItem>
                  <SelectItem value="missingPrice">{t("missingPrice")}</SelectItem>
                  {canManageProducts ? (
                    <SelectItem value="missingCost">{t("missingCost")}</SelectItem>
                  ) : null}
                  <SelectItem value="outOfStock">{t("outOfStock")}</SelectItem>
                  <SelectItem value="lowStock">{t("lowStock")}</SelectItem>
                  <SelectItem value="negativeStock">{t("negativeStock")}</SelectItem>
                </SelectContent>
              </Select>
            </FilterField>
            {canManageProducts ? (
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <Switch
                  checked={showArchived}
                  onCheckedChange={setShowArchived}
                  aria-label={t("showArchived")}
                />
                {t("showArchived")}
              </label>
            ) : null}
          </>
        }
        compactMobile={{
          scope: selectedStore?.name ?? (storeId ? tCommon("selectStore") : t("allStores")),
          extraCount:
            Number(Boolean(category)) +
            Number(productType !== "all") +
            Number(readiness !== "all") +
            Number(showArchived),
          search: (
            <>
              <ProductListSearch
                scopeKey={JSON.stringify([
                  productsTableStorageKey,
                  storeId,
                  category,
                  productType,
                  readiness,
                  showArchived,
                  productsPage,
                  productsPageSize,
                  productSort.key,
                  productSort.direction,
                ])}
                className="max-md:basis-0 max-md:[&>label]:sr-only"
                dataTour="products-search"
                id="products-search"
                label={tCommon("search")}
                placeholder={isMobile ? tCommon("search") : productSearchPlaceholder}
                value={search}
                onChange={setSearch}
                disabled={!productsTableStateReady}
                cameraScan={enableBarcode}
              />
              <ProductPhotoSearchButton
                iconOnMobile
                identityKey={`${session?.user?.organizationId ?? ""}:${session?.user?.id ?? ""}`}
                storeId={storeId}
                stores={stores}
                disabled={!productsTableStateReady || !session?.user}
              />
            </>
          ),
        }}
      >
        <FilterField id="products-store" label={tCommon("store")}>
          <Select
            value={storeId || "all"}
            onValueChange={setStoreId}
            onOpenChange={(open) => {
              if (open) void productsBootstrapQuery.refetch({ cancelRefetch: false });
            }}
          >
            <SelectTrigger id="products-store">
              <SelectValue placeholder={tCommon("selectStore")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("allStores")}</SelectItem>
              {stores.map((store) => (
                <SelectItem key={store.id} value={store.id}>
                  {store.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>
        <FilterField id="products-category" label={t("category")}>
          <div className="flex items-center gap-2">
            <Select
              value={category || "all"}
              onValueChange={(value) => setCategory(value === "all" ? "" : value)}
            >
              <SelectTrigger id="products-category" title={category || t("allCategories")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("allCategories")}</SelectItem>
                {categories.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {canManageProducts ? (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                aria-label={t("manageCategories")}
                onClick={() => setCategoryManagerOpen(true)}
              >
                <TagIcon className="h-4 w-4" aria-hidden />
              </Button>
            ) : null}
          </div>
        </FilterField>
      </ListToolbar>

      {canReadWarehousePrices && warehousePriceStatus ? (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
          <StoresIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{warehousePriceStatus}</span>
        </div>
      ) : null}
      <Card className="overflow-hidden max-md:border-0 max-md:bg-transparent">
        <CardHeader className="flex flex-col gap-3 border-b border-border bg-card max-md:border-0 max-md:bg-transparent max-md:px-0 max-md:pb-2 max-md:pt-0 md:flex-row md:items-center md:justify-between">
          <div className="hidden md:block">
            <CardTitle className="tracking-tight">{t("title")}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {tCommon("pagination.items", {
                from: productsTotal ? (productsPage - 1) * productsPageSize + 1 : 0,
                to: productsTotal
                  ? Math.min((productsPage - 1) * productsPageSize + products.length, productsTotal)
                  : 0,
                total: productsTotal,
              })}
            </p>
          </div>
          <ListViewOptions>
            <div className="flex w-full flex-col gap-2 lg:w-auto lg:flex-row lg:flex-wrap lg:items-center lg:justify-end">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <SavedTableViews
                  views={productsSavedViewsState.views}
                  matchingViewId={matchingProductsSavedView?.id ?? null}
                  defaultViewId={productsSavedViewsState.defaultViewId}
                  disabled={!productsSavedViewsReady || !productsTableStateReady}
                  onApplyView={applyProductsSavedView}
                  onSaveView={saveProductsView}
                  onRenameView={renameProductsView}
                  onOverwriteView={overwriteProductsView}
                  onDeleteView={deleteProductsView}
                  onSetDefaultView={setDefaultProductsView}
                />
                {viewMode === "table" ? (
                  <ColumnVisibilityMenu
                    columns={productColumnOptions}
                    visibleColumns={visibleProductColumns}
                    onToggleColumn={(columnKey) =>
                      toggleVisibleProductColumn(columnKey as ProductVisibleColumnKey)
                    }
                  />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-secondary p-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant={viewMode === "table" ? "secondary" : "ghost"}
                  className={cn("flex-1 sm:flex-none", viewMode === "table" && "bg-card shadow-sm")}
                  onClick={() => setViewMode("table")}
                  aria-label={t("viewTable")}
                  aria-pressed={viewMode === "table"}
                >
                  <TableViewIcon className="h-4 w-4" aria-hidden />
                  {t("viewTable")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={viewMode === "grid" ? "secondary" : "ghost"}
                  className={cn("flex-1 sm:flex-none", viewMode === "grid" && "bg-card shadow-sm")}
                  onClick={() => setViewMode("grid")}
                  aria-label={t("viewGrid")}
                  aria-pressed={viewMode === "grid"}
                >
                  <GridViewIcon className="h-4 w-4" aria-hidden />
                  {t("viewGrid")}
                </Button>
              </div>
            </div>
          </ListViewOptions>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          {inlineEditingEnabled && canManageProducts && viewMode === "table" ? (
            <p className="hidden border-b border-border px-4 py-2 text-xs text-muted-foreground md:block">
              {tWorkspace("editQuantityHint")}
            </p>
          ) : null}
          {products.length && canSelectProducts && selectedList.length ? (
            <div className="mb-3 sm:hidden">
              <div className="flex flex-wrap items-center gap-2">
                {!allSelected ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={toggleSelectAll}
                  >
                    {t("selectAll")}
                  </Button>
                ) : null}
                {productsTotal > products.length && !allResultsSelected ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() => void handleSelectAllResults()}
                    disabled={selectingAllResults}
                  >
                    {selectingAllResults ? <Spinner className="h-4 w-4" /> : null}
                    {selectingAllResults
                      ? tCommon("loading")
                      : tCommon("selectAllResults", { count: productsTotal })}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {selectedList.length && canSelectProducts ? (
            <div className="mb-3">
              <TooltipProvider>
                <SelectionToolbar
                  count={selectedList.length}
                  label={tCommon("selectedCount", { count: selectedList.length })}
                  scopeLabel={tWorkspace(allResultsSelected ? "selectionAll" : "selectionPage")}
                  clearLabel={tCommon("clearSelection")}
                  onClear={() => setSelectedIds(new Set())}
                >
                  {productsTotal > products.length && !allResultsSelected ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full sm:w-auto"
                      onClick={() => void handleSelectAllResults()}
                      disabled={selectingAllResults}
                    >
                      {selectingAllResults ? <Spinner className="h-4 w-4" /> : null}
                      {selectingAllResults
                        ? tCommon("loading")
                        : tCommon("selectAllResults", { count: productsTotal })}
                    </Button>
                  ) : null}
                  {enableBarcode ? (
                    <Button
                      data-tour="products-print-tags"
                      type="button"
                      size="sm"
                      className="w-full sm:w-auto"
                      onClick={() => void openPrintForProducts(selectedList)}
                      disabled={quickPrintLoading}
                    >
                      {quickPrintLoading ? (
                        <Spinner className="h-4 w-4" />
                      ) : (
                        <PrintIcon className="h-4 w-4" aria-hidden />
                      )}
                      {quickPrintLoading ? tCommon("loading") : t("printLabels")}
                    </Button>
                  ) : null}
                  {canBulkProducts ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full sm:w-auto"
                      onClick={() => setBulkCategoryOpen(true)}
                    >
                      <TagIcon className="h-4 w-4" aria-hidden />
                      {t("bulkSetCategory")}
                    </Button>
                  ) : null}
                  {canEditBranchPrices && selectedProducts.every((product) => !product.isDeleted && !product.hiddenInStore) ? (
                    <Button
                      id="products-branch-price-selection"
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full sm:w-auto"
                      disabled={inlineStorePriceMutation.isLoading}
                      onClick={() =>
                        openBranchPrices(
                          selectedList.map((id) => ({ id, name: productById.get(id)?.name ?? "" })),
                          () => document.getElementById("products-branch-price-selection"),
                        )
                      }
                    >
                      <StoresIcon className="h-4 w-4" aria-hidden />
                      {t("branchPrices.title")}
                    </Button>
                  ) : null}
                  {canManagePrices ? (
                    <>
                      {canBulkPrices ? (
                        <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full sm:w-auto"
                        onClick={() => setBulkStorePriceOpen(true)}
                      >
                          <PriceIcon className="h-4 w-4" aria-hidden />
                          {t("bulkSetStorePrice")}
                        </Button>
                      ) : null}
                      {canBulkPrices ? (
                        <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full sm:w-auto"
                        disabled={!storeId}
                        onClick={() => setCatalogDiscountMode("APPLY")}
                      >
                          <PriceIcon className="h-4 w-4" aria-hidden />
                          {t("applyCatalogDiscount")}
                        </Button>
                      ) : null}
                      {canBulkPrices ? (
                        <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full sm:w-auto"
                        disabled={!storeId}
                        onClick={() => setCatalogDiscountMode("REMOVE")}
                      >
                          {t("removeCatalogDiscount")}
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full sm:w-auto"
                        aria-label={tCommon("moreActions")}
                      >
                        <MoreIcon className="h-4 w-4" aria-hidden />
                        {tCommon("actions")}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="min-w-[280px]"
                      onCloseAutoFocus={(event) => {
                        const openConfirmation = pendingBulkConfirmationRef.current;
                        if (!openConfirmation) return;
                        event.preventDefault();
                        pendingBulkConfirmationRef.current = null;
                        requestAnimationFrame(openConfirmation);
                      }}
                    >
                      {canRawExport ? (
                        <DropdownMenuItem onSelect={() => openExportDialog("csv")}>
                          <DownloadIcon className="h-4 w-4" aria-hidden />
                          {t("exportCsv")}
                        </DropdownMenuItem>
                      ) : null}
                      {canExpandedExports ? (
                        <DropdownMenuItem onSelect={() => openExportDialog("xlsx")}>
                          <DownloadIcon className="h-4 w-4" aria-hidden />
                          {t("exportXlsx")}
                        </DropdownMenuItem>
                      ) : null}
                      {canManageProducts ? (
                        <>
                          {storeId ? (
                            <>
                              <DropdownMenuItem
                                disabled={
                                  storeVisibilityMutation.isLoading ||
                                  (hasArchivedSelected && !hasOffPageSelected)
                                }
                                onSelect={() => {
                                  pendingBulkConfirmationRef.current = () =>
                                    void changeStoreVisibility(selectedList, true);
                                }}
                              >
                                <ArchiveIcon className="h-4 w-4" aria-hidden />
                                {t("hideInStore")}
                              </DropdownMenuItem>
                              {showArchived ? (
                                <DropdownMenuItem
                                  disabled={storeVisibilityMutation.isLoading}
                                  onSelect={() => {
                                    pendingBulkConfirmationRef.current = () =>
                                      void changeStoreVisibility(selectedList, false);
                                  }}
                                >
                                  <RestoreIcon className="h-4 w-4" aria-hidden />
                                  {t("showInStore")}
                                </DropdownMenuItem>
                              ) : null}
                            </>
                          ) : null}
                          <DropdownMenuSeparator />
                          {canBulkProducts ? (
                            <DropdownMenuItem
                            disabled={aiFeaturesVisuallyDisabled || arrangeCategoriesRunning}
                            onSelect={() => void handleArrangeCategoriesWithAi()}
                          >
                              {arrangeCategoriesRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                              {arrangeCategoriesRunning
                                ? tCommon("loading")
                                : t("aiArrangeCategories")}
                              <Badge variant="muted" className="ml-auto">
                                {t("aiUnavailableBadge")}
                              </Badge>
                            </DropdownMenuItem>
                          ) : null}
                          {canBulkAi ? (
                            <DropdownMenuItem
                            disabled={aiDescriptionGenerationDisabled || bulkDescriptionRunning}
                            onSelect={() => void handleBulkGenerateDescriptions()}
                          >
                              {bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                              {bulkDescriptionRunning
                                ? tCommon("loading")
                                : t("bulkGenerateDescriptions")}
                              {aiDescriptionGenerationDisabled ? (
                                <Badge variant="muted" className="ml-auto">
                                  {t("aiUnavailableBadge")}
                                </Badge>
                              ) : null}
                            </DropdownMenuItem>
                          ) : null}
                          {canBulkAi ? (
                            <DropdownMenuItem
                            disabled={aiDescriptionGenerationDisabled || bulkDescriptionRunning}
                            onSelect={() => void handleBulkGenerateMissingDescriptions()}
                          >
                              {bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                              {bulkDescriptionRunning
                                ? tCommon("loading")
                                : t("bulkGenerateMissingDescriptions")}
                            </DropdownMenuItem>
                          ) : null}
                          {canBulkAi ? (
                            <DropdownMenuItem
                            disabled={
                              aiDescriptionGenerationDisabled ||
                              bulkDescriptionRunning ||
                              selectingAllResults ||
                              productsTotal <= 0
                            }
                            onSelect={() => void handleBulkGenerateDescriptionsForCurrentFilter()}
                          >
                              {selectingAllResults || bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                              {t("bulkGenerateDescriptions")} ({productsTotal})
                            </DropdownMenuItem>
                          ) : null}
                          {canBulkAi ? (
                            <DropdownMenuItem
                            disabled={
                              aiDescriptionGenerationDisabled ||
                              bulkDescriptionRunning ||
                              selectingAllResults ||
                              productsTotal <= 0
                            }
                            onSelect={() =>
                              void handleBulkGenerateDescriptionsForCurrentFilter({
                                overwriteExisting: false,
                              })
                            }
                          >
                              {selectingAllResults || bulkDescriptionRunning ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <SparklesIcon className="h-4 w-4" aria-hidden />
                            )}
                              {t("bulkGenerateMissingDescriptions")} ({productsTotal})
                            </DropdownMenuItem>
                          ) : null}
                          {enableBarcode && canBulkProducts ? (
                            <DropdownMenuItem
                              disabled={
                                bulkGenerateBarcodesMutation.isLoading || bulkDescriptionRunning
                              }
                              onSelect={() => void handleBulkGenerateBarcodes()}
                            >
                              {bulkGenerateBarcodesMutation.isLoading ? (
                                <Spinner className="h-4 w-4" />
                              ) : (
                                <AddIcon className="h-4 w-4" aria-hidden />
                              )}
                              {bulkGenerateBarcodesMutation.isLoading
                                ? tCommon("loading")
                                : t("bulkGenerateBarcodes")}
                            </DropdownMenuItem>
                          ) : null}
                        </>
                      ) : null}
                      {(hasActiveSelected || hasArchivedSelected) && canManageProducts ? (
                        <>
                          <DropdownMenuSeparator />
                          {hasActiveSelected ? (
                            <DropdownMenuItem
                              className="text-danger focus:text-danger"
                              disabled={bulkArchiveRunning}
                              onSelect={() => {
                                pendingBulkConfirmationRef.current = () => void handleBulkArchive();
                              }}
                            >
                              <ArchiveIcon className="h-4 w-4" aria-hidden />
                              {t("bulkArchive")}
                            </DropdownMenuItem>
                          ) : null}
                          {hasArchivedSelected ? (
                            <DropdownMenuItem
                              disabled={bulkArchiveRunning}
                              onSelect={() => {
                                pendingBulkConfirmationRef.current = () => void handleBulkRestore();
                              }}
                            >
                              <RestoreIcon className="h-4 w-4" aria-hidden />
                              {t("bulkRestore")}
                            </DropdownMenuItem>
                          ) : null}
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </SelectionToolbar>
              </TooltipProvider>
            </div>
          ) : null}
          <InlineEditTableProvider key={`${productsTableStorageKey}:${storeId}`}>
            <ResponsiveDataList
              items={sortedProducts}
              getKey={(product) => product.id}
              page={productsPage}
              totalItems={productsTotal}
              onPageChange={setProductsPage}
              onPageSizeChange={setProductsPageSize}
              defaultPageSize={productsPageSize}
              scrollToTopOnPageChange
              mobileItemsClassName="grid grid-cols-1 gap-2"
              renderDesktop={(visibleItems) =>
                viewMode === "table" ? (
                  <TooltipProvider>
                    <DataTable
                      framed={false}
                      columns={productColumns}
                      data={visibleItems}
                      getRowId={(product) => product.id}
                      isLoading={productsLoading}
                      sorting={productSorting}
                      onSortingChange={handleProductSortingChange}
                      manualSorting
                      tableClassName="min-w-[1040px]"
                      rowClassName={(row) => {
                        const selectedClass = selectedIds.has(row.original.id)
                          ? "bg-primary/[0.06] shadow-[inset_3px_0_0_hsl(var(--primary))]"
                          : "";
                        const deletedClass = row.original.isDeleted
                          ? "bg-muted/25 text-muted-foreground"
                          : "";
                        return [selectedClass, deletedClass].filter(Boolean).join(" ") || undefined;
                      }}
                      empty={<></>}
                    />
                  </TooltipProvider>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {visibleItems.map((product) => {
                      const barcodeSummary = getBarcodeSummary(product.barcodes);
                      const previewImageUrl = getProductPreviewUrl(product);
                      const actions = getProductActions(product);
                      const productCategories = getProductCategories(product);
                      const readinessState = getProductReadiness(product);
                      const readinessSummary = getProductReadinessSummary(readinessState);
                      return (
                        <div
                          key={product.id}
                          className="overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-primary/25"
                        >
                          <div className="relative aspect-[4/3] bg-muted/45">
                            {previewImageUrl ? (
                            <ProductListPhoto
                              src={previewImageUrl}
                              preferredSrc={product.previewImageUrl}
                              alt={product.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                              <div className="flex h-full w-full items-center justify-center border-b border-dashed border-border/70 bg-muted/60">
                                <EmptyIcon className="h-8 w-8 text-muted-foreground" aria-hidden />
                              </div>
                            )}
                            {canSelectProducts ? (
                              <label className="absolute right-2 top-2">
                                <input
                                type="checkbox"
                                className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                checked={selectedIds.has(product.id)}
                                onChange={() => toggleSelect(product.id)}
                                aria-label={t("selectProduct", { name: product.name })}
                              />
                              </label>
                            ) : null}
                          </div>
                          <div className="space-y-3 p-4">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="line-clamp-2 text-base font-semibold leading-tight text-foreground">
                                  {product.name}
                                </p>
                                {enableSku ? (
                                  <p className="text-xs text-muted-foreground">{product.sku}</p>
                                ) : null}
                              </div>
                              <RowActions
                                actions={actions}
                                maxInline={2}
                                moreLabel={tCommon("tooltips.moreActions")}
                                moreTriggerRef={getProductMoreTriggerRef(product.id, "grid")}
                                className="shrink-0"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="muted">
                                {product.isBundle ? t("typeBundle") : t("typeProduct")}
                              </Badge>
                              {product.hiddenInStore ? (
                                <Badge variant="muted">{t("hiddenInStore")}</Badge>
                              ) : null}
                              {product.isDeleted ? (
                                <Badge variant="muted">{t("archived")}</Badge>
                              ) : null}
                              <Badge variant={readinessSummary.variant}>
                                {readinessSummary.label}
                              </Badge>
                              {productCategories.map((value) => (
                                <Badge key={value} variant="muted">
                                  {value}
                                </Badge>
                              ))}
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                              <div className="rounded-lg bg-muted/35 p-2">
                                <p className="font-medium">{t("salePrice")}</p>
                                <InlineEditableCell
                                  rowId={product.id}
                                  row={product}
                                  value={
                                    showEffectivePrice
                                      ? product.effectivePriceKgs
                                      : product.basePriceKgs
                                  }
                                  definition={inlineEditRegistry.products.salePrice}
                                  context={inlineProductsContext}
                                  role={role}
                                  locale={locale}
                                  columnLabel={t("salePrice")}
                                  editHint={warehousePriceEditHint}
                                  tTable={t}
                                  tCommon={tCommon}
                                  enabled={inlineEditingEnabled && !product.hiddenInStore}
                                  executeMutation={executeInlineProductMutation}
                                  className="text-sm font-semibold text-foreground"
                                />
                              </div>
                              {renderWholesalePrice(product, "space-y-1 rounded-lg bg-muted/35 p-2")}
                              <div className="rounded-lg bg-muted/35 p-2">
                                <p className="font-medium">{tInventory("onHand")}</p>
                                <InlineEditableCell
                                  rowId={product.id}
                                  row={product}
                                  value={product.onHandQty}
                                  definition={inlineEditRegistry.products.onHand}
                                  stockIdentity={storeId ? {storeId,productId:product.id} : undefined}
                                  context={inlineProductsContext}
                                  role={role}
                                  locale={locale}
                                  columnLabel={tInventory("onHand")}
                                  tTable={t}
                                  tCommon={tCommon}
                                  enabled={inlineEditingEnabled && !product.hiddenInStore}
                                  executeMutation={executeInlineProductMutation}
                                  className="text-sm font-semibold text-foreground"
                                />
                              </div>
                              {canViewCost ? (
                                <div className="rounded-lg bg-muted/35 p-2">
                                  <p className="font-medium">{t("avgCost")}</p>
                                  <InlineEditableCell
                                    rowId={product.id}
                                    row={product}
                                    value={product.avgCostKgs}
                                    definition={inlineEditRegistry.products.avgCost}
                                    context={inlineProductsContext}
                                    role={role}
                                    locale={locale}
                                    columnLabel={t("avgCost")}
                                    editHint={editableCostHint}
                                    tTable={t}
                                    tCommon={tCommon}
                                    enabled={inlineEditingEnabled && !product.hiddenInStore}
                                    executeMutation={executeInlineProductMutation}
                                    className="text-sm font-semibold text-foreground"
                                  />
                                </div>
                              ) : null}
                              {enableBarcode ? (
                                <div className="rounded-lg bg-muted/35 p-2">
                                  <p className="font-medium">{t("barcodes")}</p>
                                  <p className="truncate text-sm font-semibold text-foreground">
                                    {barcodeSummary.label}
                                  </p>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              }
              renderMobile={(product) => {
                const previewImageUrl = getProductPreviewUrl(product);
                const mobileActions = getProductActions(product).map((action) =>
                  action.key === "edit" ? { ...action, openInNewTab: false } : action,
                );
                const readiness = getProductReadinessSummary(getProductReadiness(product));
                const productCategories = getProductCategories(product);
                const stockIdentity = storeId ? { storeId, productId: product.id } : undefined;
                const canInlineEdit = inlineEditingEnabled && !product.hiddenInStore;

                return (
                  <article
                    className={cn(
                      "min-w-0 rounded-lg border border-border bg-card p-2.5",
                      selectedIds.has(product.id) && "border-primary/60",
                    )}
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <div className="relative size-12 shrink-0 overflow-hidden rounded-md border border-border bg-muted/45">
                        {previewImageUrl ? (
                          <ProductListPhoto
                            src={previewImageUrl}
                            preferredSrc={product.thumbnailUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <EmptyIcon className="h-5 w-5 text-muted-foreground" aria-hidden />
                          </div>
                        )}
                        {canSelectProducts ? (
                          <label className="absolute inset-0 flex cursor-pointer items-start p-1">
                            <input
                              type="checkbox"
                              className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                              checked={selectedIds.has(product.id)}
                              onChange={() => toggleSelect(product.id)}
                              aria-label={t("selectProduct", { name: product.name })}
                            />
                          </label>
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p data-product-name className="break-words text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
                          {product.name}
                        </p>
                        {enableSku ? (
                          <p className="mt-0.5 truncate text-xs text-muted-foreground" title={product.sku}>
                            {product.sku}
                          </p>
                        ) : null}
                        {product.hiddenInStore || product.isDeleted || readiness.variant !== "muted" ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {product.hiddenInStore ? <Badge variant="muted">{t("hiddenInStore")}</Badge> : null}
                            {product.isDeleted ? <Badge variant="muted">{t("archived")}</Badge> : null}
                            {readiness.variant !== "muted" ? <Badge variant={readiness.variant}>{readiness.label}</Badge> : null}
                          </div>
                        ) : null}
                      </div>
                      <RowActions
                        actions={mobileActions}
                        maxInline={1}
                        moreLabel={tCommon("tooltips.moreActions")}
                        moreTriggerRef={getProductMoreTriggerRef(product.id, "mobile")}
                        className="-mr-1 -mt-1 shrink-0"
                      />
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                      <div className="min-w-0 rounded-md bg-muted/40 px-2 pt-1">
                        <span>{t("salePrice")}</span>
                        <InlineEditableCell
                          rowId={product.id}
                          row={product}
                          value={showEffectivePrice ? product.effectivePriceKgs : product.basePriceKgs}
                          definition={inlineEditRegistry.products.salePrice}
                          context={inlineProductsContext}
                          role={role}
                          locale={locale}
                          columnLabel={t("salePrice")}
                          editHint={warehousePriceEditHint}
                          tTable={t}
                          tCommon={tCommon}
                          enabled={canInlineEdit}
                          executeMutation={executeInlineProductMutation}
                          className="flex-wrap text-sm font-semibold text-foreground [overflow-wrap:anywhere]"
                        />
                      </div>
                      <div className="min-w-0 rounded-md bg-muted/40 px-2 pt-1">
                        <span>{tInventory("onHand")}</span>
                        <InlineEditableCell
                          rowId={product.id}
                          row={product}
                          value={product.onHandQty}
                          definition={inlineEditRegistry.products.onHand}
                          stockIdentity={stockIdentity}
                          context={inlineProductsContext}
                          role={role}
                          locale={locale}
                          columnLabel={tInventory("onHand")}
                          tTable={t}
                          tCommon={tCommon}
                          enabled={canInlineEdit}
                          executeMutation={executeInlineProductMutation}
                          className="flex-wrap text-sm font-semibold text-foreground [overflow-wrap:anywhere]"
                        />
                      </div>
                    </div>

                    <details className="group">
                      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
                        {tWorkspace("viewDetails")}
                        <ChevronDownIcon className="h-3.5 w-3.5 group-open:rotate-180" aria-hidden />
                      </summary>
                      <div className="space-y-1 border-t border-border/70 pt-2 text-xs text-muted-foreground">
                        {renderWholesalePrice(product)}
                        {canViewCost ? (
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span>{t("avgCost")}</span>
                            <InlineEditableCell
                              rowId={product.id}
                              row={product}
                              value={product.avgCostKgs}
                              definition={inlineEditRegistry.products.avgCost}
                              context={inlineProductsContext}
                              role={role}
                              locale={locale}
                              columnLabel={t("avgCost")}
                              editHint={editableCostHint}
                              tTable={t}
                              tCommon={tCommon}
                              enabled={canInlineEdit}
                              executeMutation={executeInlineProductMutation}
                              className="justify-end text-sm font-semibold text-foreground"
                            />
                          </div>
                        ) : null}
                        {enableBarcode ? (
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span>{t("barcodes")}</span>
                            <span className="min-w-0 break-words text-foreground">{getBarcodeSummary(product.barcodes).label}</span>
                          </div>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                          <Badge variant="muted">{product.isBundle ? t("typeBundle") : t("typeProduct")}</Badge>
                          {readiness.variant === "muted" ? <Badge variant={readiness.variant}>{readiness.label}</Badge> : null}
                          {productCategories.map((category) => <Badge key={category} variant="muted">{category}</Badge>)}
                        </div>
                      </div>
                    </details>
                  </article>
                );
              }}
            />
          </InlineEditTableProvider>
          {productsLoading ? (
            <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : productsTotal === 0 && !productsError ? (
            selectedStore && !hasProductFilters ? (
              <EmptyState
                icon={<EmptyIcon className="h-6 w-6" aria-hidden />}
                title={t("storeEmptyTitle")}
                description={t("storeEmptySubtitle", { store: selectedStore.name })}
                className="mt-4 rounded-lg bg-muted/20"
                action={
                  <div className="flex flex-col gap-2 sm:flex-row">
                    {canManageProducts ? (
                      <>
                        <Link href={newProductHref} className="w-full sm:w-auto">
                          <Button className="w-full sm:w-auto">
                            <AddIcon className="h-4 w-4" aria-hidden />
                            {t("newProduct")}
                          </Button>
                        </Link>
                        <Button
                          type="button"
                          variant="secondary"
                          className="w-full sm:w-auto"
                          onClick={openAssignExistingProducts}
                        >
                          <CopyIcon className="h-4 w-4" aria-hidden />
                          {t("addExistingProducts")}
                        </Button>
                        <Link href={importProductsHref} className="w-full sm:w-auto">
                          <Button type="button" variant="secondary" className="w-full sm:w-auto">
                            <DownloadIcon className="h-4 w-4 rotate-180" aria-hidden />
                            {t("importProducts")}
                          </Button>
                        </Link>
                      </>
                    ) : null}
                  </div>
                }
              />
            ) : (
              <EmptyState
                icon={<EmptyIcon className="h-6 w-6" aria-hidden />}
                title={hasProductFilters ? tWorkspace("emptyFilteredTitle") : t("noProducts")}
                description={hasProductFilters ? tWorkspace("emptyFilteredHint") : undefined}
                action={
                  hasProductFilters ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setProductsTableState((current) => ({
                          ...current,
                          search: "",
                          category: "",
                          readiness: "all",
                          productType: "all",
                          showArchived: false,
                          page: 1,
                        }))
                      }
                    >
                      {tWorkspace("resetFilters")}
                    </Button>
                  ) : canManageProducts ? (
                    <Button asChild>
                      <Link href={newProductHref}>{t("newProduct")}</Link>
                    </Button>
                  ) : undefined
                }
                className="m-4 rounded-lg bg-muted/20"
              />
            )
          ) : null}
          {productsError ? (
            <Alert variant="destructive" className="mt-4 flex flex-wrap items-center gap-2">
              <span>{translateError(tErrors, productsError)}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  void productsBootstrapQuery.refetch();
                }}
              >
                {tErrors("tryAgain")}
              </Button>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Modal
        open={assignExistingOpen}
        onOpenChange={setAssignExistingOpen}
        title={t("addExistingProductsTitle")}
        subtitle={t("addExistingProductsSubtitle")}
        className="max-w-3xl"
      >
        <div className="space-y-4">
          <Input
            value={assignExistingSearch}
            onChange={(event) => setAssignExistingSearch(event.target.value)}
            placeholder={t("addExistingProductsSearch")}
            aria-label={t("addExistingProductsSearch")}
          />
          <div className="border border-border">
            <div className="flex items-center justify-between border-b border-border bg-muted/20 px-4 py-3 text-sm">
              <span className="font-semibold text-foreground">
                {t("addExistingProductsSelected", { count: assignExistingSelectedIds.size })}
              </span>
              <span className="text-muted-foreground">{t("addExistingProductsHint")}</span>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {assignExistingProductsQuery.isLoading ? (
                <div className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground">
                  <Spinner className="h-4 w-4" />
                  {tCommon("loading")}
                </div>
              ) : assignExistingProductsQuery.data?.items.length ? (
                assignExistingProductsQuery.data.items.map((product) => {
                  const productCategories = getProductCategories(product);
                  const previewImageUrl = getProductPreviewUrl(product);
                  const barcodeSummary = getBarcodeSummary(product.barcodes);
                  return (
                    <label
                      key={product.id}
                      className="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-3 last:border-b-0 hover:bg-muted/30"
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 shrink-0 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        checked={assignExistingSelectedIds.has(product.id)}
                        onChange={() => toggleAssignExistingProduct(product.id)}
                        aria-label={t("selectProduct", { name: product.name })}
                      />
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center border border-border bg-muted/20">
                        {previewImageUrl ? (
                          <ProductListPhoto
                            src={previewImageUrl}
                            preferredSrc={product.thumbnailUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <EmptyIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {product.name}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[
                            enableSku ? product.sku : "",
                            productCategories.length ? productCategories.join(", ") : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      {enableBarcode ? (
                        <span className="hidden text-xs text-muted-foreground sm:inline">
                          {barcodeSummary.label}
                        </span>
                      ) : null}
                    </label>
                  );
                })
              ) : (
                <div className="px-4 py-6 text-sm text-muted-foreground">
                  {t("addExistingProductsEmpty")}
                </div>
              )}
            </div>
          </div>
          <ModalFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setAssignExistingOpen(false)}
              disabled={assignProductsToStoreMutation.isLoading}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void submitAssignExistingProducts()}
              disabled={
                assignProductsToStoreMutation.isLoading || assignExistingSelectedIds.size === 0
              }
            >
              {assignProductsToStoreMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
              {t("addExistingProductsConfirm")}
            </Button>
          </ModalFooter>
        </div>
      </Modal>

      <Modal
        open={Boolean(arrangeCategoriesProgress)}
        onOpenChange={(open) => {
          if (!open && !arrangeCategoriesRunning) {
            setArrangeCategoriesProgress(null);
          }
        }}
        title={t("aiArrangeCategoriesProgressTitle")}
        subtitle={
          arrangeCategoriesProgress
            ? arrangeCategoriesProgress.status === "running"
              ? t("aiArrangeCategoriesProgressRunning")
              : arrangeCategoriesProgress.status === "error"
                ? t("aiArrangeCategoriesProgressError")
                : t("aiArrangeCategoriesProgressDone")
            : undefined
        }
      >
        {arrangeCategoriesProgress ? (
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3 text-sm">
                <p className="font-medium text-foreground">
                  {t("aiArrangeCategoriesProgressLabel", {
                    processed: arrangeCategoriesProgress.processedCount,
                    total: arrangeCategoriesProgress.totalCount,
                  })}
                </p>
                <span className="text-sm font-semibold text-foreground">
                  {arrangeCategoriesProgressPercent}%
                </span>
              </div>
              <div className="mt-3 h-2 rounded-md bg-border/70">
                <div
                  className="h-2 rounded-md bg-primary transition-all duration-300"
                  style={{ width: `${arrangeCategoriesProgressPercent}%` }}
                />
              </div>
              <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span>
                  {t("aiArrangeCategoriesProgressBatch", {
                    current:
                      arrangeCategoriesProgress.batchCount > 0
                        ? Math.min(
                            arrangeCategoriesProgress.batchCount,
                            Math.max(1, arrangeCategoriesProgress.batchIndex),
                          )
                        : 0,
                    total: arrangeCategoriesProgress.batchCount,
                  })}
                </span>
                <span>
                  {t("aiArrangeCategoriesProgressElapsed", {
                    seconds: arrangeCategoriesElapsedSeconds,
                  })}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">
                  {t("aiArrangeCategoriesProgressScanned")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {arrangeCategoriesProgress.scannedCount}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">
                  {t("aiArrangeCategoriesProgressEligible")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {arrangeCategoriesProgress.eligibleCount}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">
                  {t("aiArrangeCategoriesProgressUpdated")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {arrangeCategoriesProgress.updatedCount}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-3">
                <p className="text-xs text-muted-foreground">
                  {t("aiArrangeCategoriesProgressSkipped")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {arrangeCategoriesProgress.skippedCount}
                </p>
              </div>
            </div>

            {arrangeCategoriesProgress.errorMessage ? (
              <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
                {arrangeCategoriesProgress.errorMessage}
              </div>
            ) : null}

            {!arrangeCategoriesRunning ? (
              <FormActions>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={() => setArrangeCategoriesProgress(null)}
                >
                  {tCommon("close")}
                </Button>
              </FormActions>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(exportImagesProgress)}
        onOpenChange={(open) => {
          if (
            !open &&
            (exportImagesProgress?.status === "done" || exportImagesProgress?.status === "error")
          ) {
            setExportImagesProgress(null);
          }
        }}
        title={t("exportImagesProgressTitle")}
        subtitle={
          exportImagesProgress?.status === "zipping"
            ? t("exportImagesProgressZipping")
            : exportImagesProgress?.status === "done"
              ? t("exportImagesProgressDone")
              : exportImagesProgress?.status === "error"
                ? t("exportImagesProgressError")
                : exportImagesProgress?.total === 0
                  ? t("exportImagesProgressLoading")
                  : t("exportImagesProgressRunning")
        }
      >
        {exportImagesProgress ? (
          <div className="space-y-4 p-1">
            <div className="rounded-md border border-border bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3 text-sm">
                <p className="min-w-0 truncate font-medium text-foreground">
                  {exportImagesProgress.status === "zipping"
                    ? t("exportImagesProgressZipping")
                    : exportImagesProgress.currentName || t("exportImagesProgressLoading")}
                </p>
                <span className="shrink-0 text-sm font-semibold text-foreground">
                  {exportImagesProgress.total > 0
                    ? `${Math.round((exportImagesProgress.done / exportImagesProgress.total) * 100)}%`
                    : "—"}
                </span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-md bg-border/70">
                {exportImagesProgress.total > 0 ? (
                  <div
                    className="h-2 rounded-md bg-primary transition-all duration-300"
                    style={{
                      width: `${Math.round((exportImagesProgress.done / exportImagesProgress.total) * 100)}%`,
                    }}
                  />
                ) : (
                  <div className="h-2 w-1/3 animate-pulse rounded-md bg-primary/60" />
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span>
                  {t("exportImagesProgressCount", {
                    done: exportImagesProgress.done,
                    total: exportImagesProgress.total,
                  })}
                </span>
                <span>
                  {t("exportImagesProgressElapsed", {
                    seconds: exportImagesProgress.elapsedSeconds,
                  })}
                </span>
              </div>
            </div>
            {exportImagesProgress.status === "error" ? (
              <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
                {tErrors("genericMessage")}
              </div>
            ) : null}
            {exportImagesProgress.status === "done" || exportImagesProgress.status === "error" ? (
              <FormActions>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={() => setExportImagesProgress(null)}
                >
                  {tCommon("close")}
                </Button>
              </FormActions>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(descriptionGenerationJobId)}
        onOpenChange={(open) => {
          if (!open && !bulkDescriptionRunning) {
            setDescriptionGenerationJobId(null);
          }
        }}
        title={t("bulkGenerateDescriptionsProgressTitle")}
        subtitle={
          descriptionGenerationJob
            ? isDescriptionGenerationJobRunning(descriptionGenerationJob.status)
              ? t("bulkGenerateDescriptionsProgressRunning")
              : descriptionGenerationJob.failedCount > 0
                ? t("bulkGenerateDescriptionsProgressPartial")
                : t("bulkGenerateDescriptionsProgressDone")
            : undefined
        }
      >
        {descriptionGenerationJob ? (
          <ProductDescriptionGenerationProgress
            job={descriptionGenerationJob}
            retryDisabled={retryDescriptionGenerationJobMutation.isLoading}
            onRetryFailed={() =>
              retryDescriptionGenerationJobMutation.mutate({
                jobId: descriptionGenerationJob.id,
              })
            }
            onClose={() => setDescriptionGenerationJobId(null)}
          />
        ) : descriptionGenerationJobQuery.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="h-4 w-4" />
            {tCommon("loading")}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={bulkOpen}
        onOpenChange={(open) => {
          if (!open) {
            setBulkOpen(false);
          }
        }}
        title={t("bulkPriceUpdate")}
        subtitle={t("bulkPriceSubtitle")}
      >
        <Form {...bulkForm}>
          <form
            className="space-y-4"
            onSubmit={bulkForm.handleSubmit((values) => {
              const payload = {
                storeId: values.storeId,
                filter: {
                  search: values.search || undefined,
                  category: values.category || undefined,
                  type: productType,
                  includeArchived: canManageProducts ? showArchived : undefined,
                },
                mode: values.mode,
                value: values.value,
              };
              const signature = JSON.stringify(payload);
              const current = bulkPriceOperationRef.current;
              const idempotencyKey =
                current?.signature === signature ? current.key : crypto.randomUUID();
              bulkPriceOperationRef.current = { signature, key: idempotencyKey };
              bulkPriceMutation.mutate({ ...payload, idempotencyKey });
            })}
          >
            <FormField
              control={bulkForm.control}
              name="storeId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{tCommon("store")}</FormLabel>
                  <FormControl>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger>
                        <SelectValue placeholder={tCommon("selectStore")} />
                      </SelectTrigger>
                      <SelectContent>
                        {stores.map((store) => (
                          <SelectItem key={store.id} value={store.id}>
                            {store.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={bulkForm.control}
              name="search"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{productSearchPlaceholder}</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder={productSearchPlaceholder} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={bulkForm.control}
              name="category"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("category")}</FormLabel>
                  <FormControl>
                    <Select
                                value={field.value || "all"}
                                onValueChange={(value) =>
                                  field.onChange(value === "all" ? "" : value)
                                }
                              >
                      <SelectTrigger>
                        <SelectValue placeholder={t("allCategories")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t("allCategories")}</SelectItem>
                        {categories.map((item) => (
                          <SelectItem key={item} value={item}>
                            {item}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={bulkForm.control}
              name="mode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("bulkMode")}</FormLabel>
                  <FormControl>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger>
                        <SelectValue placeholder={t("bulkMode")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="set">{t("bulkModeSet")}</SelectItem>
                        <SelectItem value="increasePct">{t("bulkModePct")}</SelectItem>
                        <SelectItem value="increaseAbs">{t("bulkModeAbs")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={bulkForm.control}
              name="value"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("bulkValue")}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      placeholder={t("pricePlaceholder")}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              {previewQuery.isLoading
                ? tCommon("loading")
                : t("bulkPreview", { count: previewQuery.data?.total ?? 0 })}
            </div>

            <FormActions>
              <Button
                type="button"
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => setBulkOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={bulkPriceMutation.isLoading}
              >
                {bulkPriceMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <EditIcon className="h-4 w-4" aria-hidden />
                )}
                {bulkPriceMutation.isLoading ? tCommon("loading") : t("applyBulkPrice")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <Modal
        open={exportDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setExportDialogOpen(false);
          }
        }}
        title={t("exportModalTitle")}
        subtitle={
          selectedIds.size
            ? t("exportSelected", { count: selectedIds.size })
            : t("exportFiltered", { count: productsTotal })
        }
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground">{t("exportFormatLabel")}</label>
            <Select
              value={exportFormat}
              onValueChange={(value) => setExportFormat(value as DownloadFormat)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="csv">{t("exportCsv")}</SelectItem>
                {canRawExport ? <SelectItem value="xlsx">{t("exportXlsx")}</SelectItem> : null}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{t("exportColumnsTitle")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedExportColumns(productExportColumns.map(({ key }) => key))}
                >
                  {t("selectAll")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedExportColumns([])}
                >
                  {tCommon("clearSelection")}
                </Button>
              </div>
            </div>
            <div className="grid max-h-72 gap-2 overflow-y-auto rounded-md border border-border bg-muted/20 p-3 sm:grid-cols-2">
              {productExportColumns.map((column) => (
                <label
                  key={column.key}
                  className="flex min-h-10 items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary"
                    checked={selectedExportColumnSet.has(column.key)}
                    onChange={() => toggleExportColumn(column.key)}
                  />
                  <span>{column.label}</span>
                </label>
              ))}
            </div>
            {!productExportColumns.some(({ key }) => selectedExportColumnSet.has(key)) ? (
              <p className="text-sm text-danger">{t("exportSelectColumnsRequired")}</p>
            ) : null}
          </div>

          <ModalFooter>
            <Button type="button" variant="secondary" onClick={() => setExportDialogOpen(false)}>
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void handleExport()}
              disabled={!productExportColumns.some(({ key }) => selectedExportColumnSet.has(key))}
            >
              <DownloadIcon className="h-4 w-4" aria-hidden />
              {selectedIds.size
                ? t("exportSelected", { count: selectedIds.size })
                : t("exportFiltered", { count: productsTotal })}
            </Button>
          </ModalFooter>
        </div>
      </Modal>

      <Modal
        open={categoryManagerOpen}
        onOpenChange={(open) => {
          if (!open) {
            setCategoryManagerOpen(false);
          }
        }}
        title={t("categoriesManageTitle")}
        subtitle={t("categoriesManageSubtitle")}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            handleCategoryCreate();
          }}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground">
              {t("categoriesManageCreateLabel")}
            </label>
            <Input
              value={categoryInputValue}
              onChange={(event) => setCategoryInputValue(event.target.value)}
              placeholder={t("categoriesManagePlaceholder")}
            />
            {categoryAlreadyExists ? (
              <p className="text-sm text-danger">{t("categoriesManageDuplicate")}</p>
            ) : null}
          </div>

          <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-foreground">
                {t("categoriesManageExistingTitle")}
              </p>
              {categories.length ? (
                <Badge variant="muted">
                  {t("categoriesManageExistingCount", { count: categories.length })}
                </Badge>
              ) : null}
            </div>
            {productsLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="h-4 w-4" />
                {tCommon("loading")}
              </div>
            ) : productsError ? (
              <p className="text-sm text-danger">{translateError(tErrors, productsError)}</p>
            ) : categories.length ? (
              <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
                {categories.map((item) => (
                  <Badge key={item} variant="default">
                    {item}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("categoriesManageEmpty")}</p>
            )}
          </div>

          <FormActions>
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setCategoryManagerOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={createCategoryMutation.isLoading || categoryAlreadyExists}
            >
              {createCategoryMutation.isLoading ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <AddIcon className="h-4 w-4" aria-hidden />
              )}
              {createCategoryMutation.isLoading ? tCommon("loading") : tCommon("save")}
            </Button>
          </FormActions>
        </form>

        <div className="mt-4 space-y-2">
          {categories.length ? (
            <>
              <label className="text-sm font-medium text-foreground">
                {t("categoriesManageRemoveLabel")}
              </label>
              <Select value={categoryToRemove || undefined} onValueChange={setCategoryToRemove}>
                <SelectTrigger>
                  <SelectValue placeholder={t("categoriesManageRemovePlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="secondary"
                className="w-full justify-center text-danger sm:w-auto"
                onClick={handleCategoryRemove}
                disabled={!categoryToRemove || removeCategoryMutation.isLoading}
              >
                {removeCategoryMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <DeleteIcon className="h-4 w-4" aria-hidden />
                )}
                {removeCategoryMutation.isLoading ? tCommon("loading") : tCommon("delete")}
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("categoriesManageEmpty")}</p>
          )}
        </div>
      </Modal>

      <Modal
        open={bulkCategoryOpen}
        onOpenChange={(open) => {
          if (!open) {
            setBulkCategoryOpen(false);
          }
        }}
        title={t("bulkCategoryTitle")}
        subtitle={t("bulkCategorySubtitle")}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            handleBulkCategoryApply();
          }}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground">{t("category")}</label>
            <Select
              value={bulkCategorySelectValue}
              onValueChange={(value) => {
                if (value === customCategorySelectValue) {
                  setBulkCategoryMode("custom");
                  setBulkCategoryValue("");
                  return;
                }
                if (value === clearCategorySelectValue) {
                  setBulkCategoryMode("clear");
                  setBulkCategoryValue("");
                  return;
                }
                setBulkCategoryMode("existing");
                setBulkCategoryValue(value);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder={t("bulkCategorySelectPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {categories.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
                <SelectItem value={customCategorySelectValue}>
                  {t("bulkCategoryCustomOption")}
                </SelectItem>
                <SelectItem value={clearCategorySelectValue}>
                  {t("bulkCategoryClearOption")}
                </SelectItem>
              </SelectContent>
            </Select>
            {bulkCategoryMode === "custom" ? (
              <Input
                value={bulkCategoryValue}
                onChange={(event) => setBulkCategoryValue(event.target.value)}
                placeholder={t("bulkCategoryPlaceholder")}
              />
            ) : null}
            <p className="text-xs text-muted-foreground">{t("bulkCategoryHint")}</p>
          </div>
          <FormActions>
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setBulkCategoryOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={bulkCategoryMutation.isLoading || !bulkCategoryCanSubmit}
            >
              {bulkCategoryMutation.isLoading ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <TagIcon className="h-4 w-4" aria-hidden />
              )}
              {bulkCategoryMutation.isLoading ? tCommon("loading") : tCommon("save")}
            </Button>
          </FormActions>
        </form>
      </Modal>

      <Modal
        open={bulkStorePriceOpen}
        mobileSheet
        onOpenChange={(open) => {
          if (!open) {
            setBulkStorePriceOpen(false);
          }
        }}
        title={t("bulkStorePriceTitle")}
        subtitle={t("bulkStorePriceSubtitle")}
      >
        <Form {...bulkStorePriceForm}>
          <form
            className="space-y-4"
            onSubmit={bulkStorePriceForm.handleSubmit(handleBulkStorePriceApply)}
          >
            <FormField
              control={bulkStorePriceForm.control}
              name="storeId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{tCommon("store")}</FormLabel>
                  <FormControl>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger>
                        <SelectValue placeholder={tCommon("selectStore")} />
                      </SelectTrigger>
                      <SelectContent>
                        {stores.map((store) => (
                          <SelectItem key={store.id} value={store.id}>
                            {store.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={bulkStorePriceForm.control}
              name="priceKgs"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("effectivePrice")}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      placeholder={t("pricePlaceholder")}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormActions>
              <Button
                type="button"
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => setBulkStorePriceOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={bulkStorePriceMutation.isLoading}
              >
                {bulkStorePriceMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <PriceIcon className="h-4 w-4" aria-hidden />
                )}
                {bulkStorePriceMutation.isLoading ? tCommon("loading") : t("savePrice")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <Modal
        open={printSetupOpen}
        onOpenChange={(open) => {
          if (!open) {
            setPrintSetupOpen(false);
          }
        }}
        title={t("printSetupRequiredTitle")}
        subtitle={t("printSetupRequiredSubtitle")}
      >
        <div className="space-y-4">
          <div className="border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              {t("printSetupSelected", { count: printQueue.length })}
            </p>
            <p className="mt-1">{t("printSetupBody")}</p>
          </div>
          <FormActions>
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setPrintSetupOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="button" className="w-full sm:w-auto" onClick={openPrintSettings}>
              <PrintIcon className="h-4 w-4" aria-hidden />
              {t("openPrintSettings")}
            </Button>
          </FormActions>
        </div>
      </Modal>

      {legacyProductsPrintModalEnabled ? (
        <Modal
          open={legacyProductsPrintModalOpen}
          onOpenChange={(open) => {
            if (!open) {
              setLegacyProductsPrintModalOpen(false);
            }
          }}
          title={t("printSettingsTitle")}
          subtitle={t("printSubtitle", { count: printQueue.length })}
          className="sm:!max-w-6xl"
        >
          <Form {...printForm}>
            <form
              className="space-y-4"
              onSubmit={printForm.handleSubmit((values) => handlePrintTags(values, "download"))}
            >
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(280px,0.9fr)]">
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-md border border-border/70 bg-secondary/20 p-3">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        {tCommon("selectedCount", { count: printQueue.length })}
                      </p>
                      <p className="mt-1 text-lg font-semibold text-foreground">
                        {printQueue.length}
                      </p>
                    </div>
                    <div className="rounded-md border border-border/70 bg-secondary/20 p-3">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        {t("printQty")}
                      </p>
                      <p className="mt-1 text-lg font-semibold text-foreground">
                        {printLabelCount}
                      </p>
                    </div>
                    <div className="rounded-md border border-border/70 bg-secondary/20 p-3">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        {t("template")}
                      </p>
                      <p className="mt-1 truncate text-sm font-semibold text-foreground">
                        {t("templateRollXp365b")}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-md border border-border/70 bg-card p-3">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
                      <FormField
                        control={printForm.control}
                        name="storeId"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{tCommon("store")}</FormLabel>
                            <FormControl>
                              <Select
                                value={field.value || "all"}
                                onValueChange={(value) =>
                                  field.onChange(value === "all" ? "" : value)
                                }
                              >
                                <SelectTrigger>
                                  <SelectValue placeholder={tCommon("selectStore")} />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="all">{t("allStores")}</SelectItem>
                                  {stores.map((store) => (
                                    <SelectItem key={store.id} value={store.id}>
                                      {store.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormControl>
                            <FormDescription>{t("printStoreHint")}</FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={printForm.control}
                        name="quantity"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t("printQty")}</FormLabel>
                            <FormControl>
                              <Input {...field} type="number" inputMode="numeric" min={1} />
                            </FormControl>
                            <div className="flex gap-1.5 pt-1">
                              {priceTagQuickQuantities.map((quantity) => (
                                <Button
                                  key={quantity}
                                  type="button"
                                  variant={
                                    resolvedPrintQuantity === quantity ? "default" : "secondary"
                                  }
                                  size="sm"
                                  className="h-7 flex-1 px-2"
                                  onClick={() =>
                                    printForm.setValue("quantity", quantity, {
                                      shouldDirty: true,
                                      shouldValidate: true,
                                    })
                                  }
                                >
                                  {quantity}
                                </Button>
                              ))}
                            </div>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  </div>

                  {printRequiresBarcodeConfirmation ? (
                    <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-medium">
                          {t("rollMissingBarcodeCount", { count: queueMissingBarcodeCount })}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {t("printWithoutBarcodeHint")}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full sm:w-auto"
                        onClick={() =>
                          printForm.setValue("allowWithoutBarcode", true, {
                            shouldDirty: true,
                            shouldValidate: true,
                          })
                        }
                      >
                        {t("printWithoutBarcode")}
                      </Button>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    className="flex w-full items-center justify-between rounded-md border border-border/70 bg-secondary/20 px-3 py-2 text-sm font-medium text-foreground transition hover:bg-secondary/40"
                    onClick={() => setPrintAdvancedOpen((current) => !current)}
                  >
                    <span>{printAdvancedOpen ? t("hideAdvanced") : t("showAdvanced")}</span>
                    {printAdvancedOpen ? (
                      <ArrowUpIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
                    ) : (
                      <ArrowDownIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
                    )}
                  </button>

                  {printAdvancedOpen ? (
                    <div className="grid gap-3 rounded-md border border-border/70 bg-card p-3 sm:grid-cols-2">
                      <FormField
                        control={printForm.control}
                        name="widthMm"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t("rollWidthMm")}</FormLabel>
                            <FormControl>
                              <Input
                                value={field.value ?? ""}
                                onChange={(event) => field.onChange(event.target.value)}
                                onBlur={(event) => {
                                  const raw = event.target.value.trim();
                                  if (raw === "") {
                                    field.onChange(0);
                                  } else {
                                    const parsed = Number(raw);
                                    field.onChange(Number.isFinite(parsed) ? parsed : 0);
                                  }
                                  field.onBlur();
                                }}
                                type="number"
                                min={PRICE_TAG_ROLL_LIMITS.widthMm.min}
                                max={PRICE_TAG_ROLL_LIMITS.widthMm.max}
                                step={PRICE_TAG_ROLL_LIMITS.widthMm.step}
                              />
                            </FormControl>
                            <FormDescription>{t("rollSizeHint")}</FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={printForm.control}
                        name="heightMm"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t("rollHeightMm")}</FormLabel>
                            <FormControl>
                              <Input
                                value={field.value ?? ""}
                                onChange={(event) => field.onChange(event.target.value)}
                                onBlur={(event) => {
                                  const raw = event.target.value.trim();
                                  if (raw === "") {
                                    field.onChange(0);
                                  } else {
                                    const parsed = Number(raw);
                                    field.onChange(Number.isFinite(parsed) ? parsed : 0);
                                  }
                                  field.onBlur();
                                }}
                                type="number"
                                min={PRICE_TAG_ROLL_LIMITS.heightMm.min}
                                max={PRICE_TAG_ROLL_LIMITS.heightMm.max}
                                step={PRICE_TAG_ROLL_LIMITS.heightMm.step}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={printForm.control}
                        name="allowWithoutBarcode"
                        render={({ field }) => (
                          <FormItem className="sm:col-span-2">
                            <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-secondary/20 p-3">
                              <div>
                                <FormLabel>{t("printWithoutBarcode")}</FormLabel>
                                <FormDescription>{t("printWithoutBarcodeHint")}</FormDescription>
                              </div>
                              <FormControl>
                                <Switch
                                  checked={field.value}
                                  onCheckedChange={field.onChange}
                                  disabled={queueMissingBarcodeCount === 0}
                                />
                              </FormControl>
                            </div>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="space-y-3">
                  {rollTemplateSelected ? (
                    <div className="rounded-md border border-border/70 bg-secondary/20 p-3">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <p className="text-xs font-medium text-foreground">
                          {t("rollTemplatePreviewTitle")}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {t("rollPreviewSize", {
                            width: resolvedRollWidthMm,
                            height: resolvedRollHeightMm,
                          })}
                        </p>
                      </div>
                      <div className="mx-auto w-[210px] max-w-full rounded-md border border-border bg-card p-2">
                        <div
                          className="rounded-md border border-dashed border-border/70"
                          style={{
                            aspectRatio: `${Math.max(1, resolvedRollWidthMm)} / ${Math.max(1, resolvedRollHeightMm)}`,
                          }}
                        >
                          <div
                            className="flex h-full flex-col justify-between"
                            style={{
                              padding: `${rollPreviewPaddingY}% ${rollPreviewPaddingX}%`,
                            }}
                          >
                            <p className="line-clamp-2 text-[10px] font-medium text-foreground">
                              {rollPreviewProduct?.name ?? t("rollPreviewName")}
                            </p>
                            <p className="mt-1 text-[11px] font-semibold text-foreground">
                              {rollPreviewPriceText}
                            </p>
                            {enableSku ? (
                              <p className="mt-1 text-[8px] text-muted-foreground">
                                {rollPreviewProduct?.sku || t("rollPreviewSku")}
                              </p>
                            ) : null}
                            <div className="mt-1 h-4 rounded-md bg-muted" />
                            <p className="mt-1 text-center text-[7px] text-muted-foreground">
                              {t("rollPreviewBarcode")}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
                    <p className="text-xs font-medium text-foreground">{t("printQueueTitle")}</p>
                    {queueProductsQuery.isLoading && queueIdsForQuery.length > 0 ? (
                      <p className="text-xs text-muted-foreground">{tCommon("loading")}</p>
                    ) : null}
                    <div className="max-h-44 space-y-1 overflow-y-auto pr-1 text-xs">
                      {printQueue.map((productId) => {
                        const product = productById.get(productId);
                        return (
                          <div
                            key={productId}
                            className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-card/80 px-2 py-1.5"
                          >
                            <span className="truncate text-foreground">
                              {product?.name ?? productId}
                            </span>
                            {enableSku ? (
                              <span className="shrink-0 text-muted-foreground">
                                {product?.sku ?? tCommon("notAvailable")}
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
              <FormActions>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={() => setLegacyProductsPrintModalOpen(false)}
                >
                  {tCommon("cancel")}
                </Button>
                <Button
                  type="submit"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  disabled={printRequiresBarcodeConfirmation}
                >
                  <DownloadIcon className="h-4 w-4" aria-hidden />
                  {t("printDownload")}
                </Button>
                <Button
                  type="button"
                  className="w-full sm:w-auto"
                  disabled={printRequiresBarcodeConfirmation}
                  onClick={() => {
                    void printForm.handleSubmit((values) => handlePrintTags(values, "print"))();
                  }}
                >
                  <PrintIcon className="h-4 w-4" aria-hidden />
                  {t("printAction")}
                </Button>
              </FormActions>
            </form>
          </Form>
        </Modal>
      ) : null}
      {canEditBranchPrices && selectedStore && branchPriceSelection?.sourceStoreId === selectedStore.id ? (
        <BranchPriceDialog
          open
          onOpenChange={(open) => {
            if (!open) setBranchPriceSelection(null);
          }}
          sourceStoreId={selectedStore.id}
          sourceStoreName={selectedStore.name}
          products={branchPriceSelection.products}
          stores={stores}
          wholesaleEnabled={wholesalePricesEnabled}
          getReturnFocus={branchPriceSelection.getReturnFocus}
          onApplied={() => {
            void productsBootstrapUtils.invalidate(undefined, undefined, liveQueryRefreshOptions);
            void productsListUtils.invalidate(undefined, undefined, liveQueryRefreshOptions);
          }}
        />
      ) : null}
      {canConfigureWarehousePrices && selectedStore && warehousePriceStoreId === selectedStore.id ? (
        <WarehousePriceLinksDialog
          key={selectedStore.id}
          store={selectedStore}
          stores={stores}
          onClose={() => setWarehousePriceStoreId(null)}
          onSelectSource={(sourceId) => {
            setWarehousePriceStoreId(null);
            setStoreId(sourceId);
          }}
          onSaved={() => {
            setWarehousePriceStoreId(null);
            toast({ variant: "success", description: t("warehousePrices.saved") });
          }}
          returnFocusRef={warehousePriceFocusRef}
        />
      ) : null}
      {catalogDiscountMode ? <CatalogDiscountDialog
        open
        mode={catalogDiscountMode}
        productIds={selectedList}
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        variants={catalogDiscountVariantsQuery.data ?? []}
        initialStoreId={storeId || undefined}
        labels={{
          applyTitle: t("catalogDiscountApplyTitle"),
          removeTitle: t("catalogDiscountRemoveTitle"),
          subtitle: t("catalogDiscountSubtitle"),
          store: tCommon("store"),
          percentage: t("catalogDiscountPercentage"),
          startsAt: t("catalogDiscountStartsAt"),
          endsAt: t("catalogDiscountEndsAt"),
          variants: t("catalogDiscountVariants"),
          allVariants: t("catalogDiscountAllVariants"),
          selectedVariants: t("catalogDiscountSelectedVariants"),
          selectedProducts: t("catalogDiscountSelectedProducts"),
          affectedProducts: t("catalogDiscountAffectedProducts"),
          affectedVariants: t("catalogDiscountAffectedVariants"),
          productsWithoutPrice: t("catalogDiscountProductsWithoutPrice"),
          samplePrices: t("catalogDiscountSamplePrices"),
          currentPrice: t("catalogDiscountCurrentPrice"),
          nextPrice: t("catalogDiscountNextPrice"),
          preview: t("catalogDiscountPreview"),
          previewAgain: t("catalogDiscountPreviewAgain"),
          apply: t("applyCatalogDiscount"),
          remove: t("removeCatalogDiscount"),
          cancel: tCommon("cancel"),
          loading: tCommon("loading"),
          previewRequired: t("catalogDiscountPreviewRequired"),
        }}
        adapter={{
          preview: (input) => previewCatalogDiscountMutation.mutateAsync(input),
          apply: (input) => applyCatalogDiscountMutation.mutateAsync(input),
          remove: (input) => removeCatalogDiscountMutation.mutateAsync(input),
        }}
        onOpenChange={(open) => {
          if (!open) setCatalogDiscountMode(null);
        }}
        onCompleted={(result) => {
          void productsBootstrapQuery.refetch();
          setSelectedIds(new Set());
          toast({
            variant: "success",
            description: t("catalogDiscountSuccess", { count: result.affectedPriceRowCount }),
          });
        }}
      /> : null}
      <ProductDuplicateDialog
        open={Boolean(duplicateTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDuplicateTarget(null);
          }
        }}
        productId={duplicateTarget?.id ?? ""}
        productName={duplicateTarget?.name ?? ""}
        storeId={storeId}
      />
      {storePreparationTarget ? (
        <ProductStorePreparationDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              refreshStorePreparationReturnFocus();
              setStorePreparationTarget(null);
            }
          }}
          returnFocusRef={storePreparationReturnFocusRef}
          addToAssortment
          productId={storePreparationTarget.id}
          productName={storePreparationTarget.name}
          productSku={storePreparationTarget.sku}
          sourceStoreId={storePreparationTarget.sourceStoreId}
        />
      ) : null}
      {deleteTarget ? (
        <ProductDeletionDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          productId={deleteTarget}
          onDeleted={() => {
            setSelectedIds(new Set());
            void productsBootstrapQuery.refetch();
            void trpcUtils.stores.catalogSettings.invalidate();
          }}
        />
      ) : null}
      {confirmDialog}
    </div>
  );
};

export default ProductsPage;
