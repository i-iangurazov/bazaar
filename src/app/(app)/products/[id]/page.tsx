"use client";
import type { PriceAutosaveHandle } from "@/components/products/product-price-autosave";
import { StoreExtraPrices } from "@/components/products/store-extra-prices";
import { ProductStorePreparationDialog } from "@/components/products/product-store-preparation-dialog";
import { ProductDeletionDialog } from "@/components/products/product-deletion-dialog";

import { StockQuantityCell } from "@/components/inventory/stock-quantity-cell";
import { useSse } from "@/lib/useSse";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { PageHeader } from "@/components/page-header";
import {
  ProductEditorCard,
  ProductEditorGrid,
  ProductEditorHeader,
  ProductEditorPage,
  ProductEditorSaveBar,
} from "@/components/product-editor-layout";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { ProductDuplicateDialog } from "@/components/products/product-duplicate-dialog";
import { useQuickProductDuplicate } from "@/components/products/use-quick-product-duplicate";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { FormActions } from "@/components/form-layout";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ProductForm } from "@/components/product-form";
import { ProductSearchResultItem } from "@/components/product-search-result-item";
import {
  AddIcon,
  ArchiveIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EmptyIcon,
  MoreIcon,
  PrintIcon,
  StatusSuccessIcon,
  ViewIcon,
} from "@/components/icons";
import { formatCurrency, formatDateTime, formatNumber } from "@/lib/i18nFormat";
import {
  convertFromKgs,
  convertToKgs,
  normalizeCurrencyCode,
  normalizeCurrencyRateKgsPerUnit,
} from "@/lib/currency";
import { formatMovementNote } from "@/lib/i18n/movementNote";
import { buildBarcodeLabelPrintItems, hasPrintableBarcode } from "@/lib/barcodePrint";
import { downloadPdfBlob, fetchPdfBlob, printPdfBlob } from "@/lib/pdfClient";
import { getQzTrayBinding, printPdfBlobViaQzTray, qzTrayErrorMessageKey } from "@/lib/qzTrayPrint";
import {
  buildSavedLabelPrintValues,
  resolveLabelPrintDispatch,
  resolveLabelPrintFlowAction,
  resolveSavedLabelCopies,
  resolveSavedLabelTemplate,
} from "@/lib/labelPrintFlow";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { useToast } from "@/components/ui/toast";
import { RowActions } from "@/components/row-actions";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";

const showProductExpiryLotsSection = false;
const productEditReceivingReturnSource = "stockReceiving";

const resolveSafeReturnTo = (value?: string | null) => {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  return trimmed;
};

const buildReturnPath = (input: {
  returnTo: string;
  storeId?: string;
  returnSource?: string;
  receivingDraftKey?: string;
}) => {
  const url = new URL(input.returnTo, "https://local.invalid");
  if (input.storeId) {
    url.searchParams.set("storeId", input.storeId);
  }
  if (input.returnSource) {
    url.searchParams.set("returnSource", input.returnSource);
  }
  if (input.receivingDraftKey) {
    url.searchParams.set("receivingDraftKey", input.receivingDraftKey);
  }
  return `${url.pathname}${url.search}${url.hash}`;
};

const formatVariantAttributeDisplayValue = (value: unknown, depth = 0): string => {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => formatVariantAttributeDisplayValue(item, depth + 1))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value !== "object" || depth > 2) {
    return "";
  }

  const record = value as Record<string, unknown>;
  for (const key of ["name", "label", "title", "value", "code", "sku"]) {
    const formatted = formatVariantAttributeDisplayValue(record[key], depth + 1);
    if (formatted) {
      return formatted;
    }
  }
  return Object.entries(record)
    .map(([key, entryValue]) => {
      const formatted = formatVariantAttributeDisplayValue(entryValue, depth + 1);
      return formatted ? `${key}: ${formatted}` : "";
    })
    .filter(Boolean)
    .slice(0, 3)
    .join(" / ");
};

const ProductDetailPage = () => {
  const params = useParams();
  const productId = String(params?.id ?? "");
  const productEditFormId = "product-edit-form";
  const t = useTranslations("products");
  const tInventory = useTranslations("inventory");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const tPrinting = useTranslations("printingSettings");
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = resolveSafeReturnTo(searchParams?.get("returnTo"));
  const returnSource = searchParams?.get("returnSource")?.trim() ?? "";
  const receivingDraftKey = searchParams?.get("receivingDraftKey")?.trim() ?? "";
  const returnStoreId = searchParams?.get("storeId")?.trim() ?? "";
  const locale = useLocale();
  const { data: session } = useSession();
  const trpcUtils = trpc.useUtils();
  const role = session?.user?.role;
  const canManageProducts = role === "ADMIN" || role === "MANAGER";
  const canManageBundles = role === "ADMIN" || role === "MANAGER";
  const canAssembleBundles = role === "ADMIN";
  const canManageStorePrices = role === "ADMIN" || role === "MANAGER";
  const canManageInventory = role === "ADMIN" || role === "MANAGER";
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [movementsOpen, setMovementsOpen] = useState(false);
  const [movementStoreId, setMovementStoreId] = useState("");
  const [pricingStoreId, setPricingStoreId] = useState("");
  const [showLots, setShowLots] = useState(false);
  const [showBundle, setShowBundle] = useState(false);
  const [componentDialogOpen, setComponentDialogOpen] = useState(false);
  const [componentSearch, setComponentSearch] = useState("");
  const [storePriceDrafts, setStorePriceDrafts] = useState<Record<string, string>>({});
  const [variantPriceDrafts, setVariantPriceDrafts] = useState<Record<string, string>>({});
  const [productFormDirty, setProductFormDirty] = useState(false);
  const autoPriceControl = useRef<PriceAutosaveHandle | null>(null);
  const [autoPriceState, setAutoPriceState] = useState({ blocked: false, pending: false });
  const autoPricePendingRef = useRef(false);
  const priceEditVersionRef = useRef<{ storeId: string; version: string } | null>(null);
  const priceFeatures = trpc.billing.features.useQuery(undefined, { enabled: canManageProducts });
  const [storePreparationOpen, setStorePreparationOpen] = useState(false);
  const [deletionOpen, setDeletionOpen] = useState(false);
  const [externalProductChange, setExternalProductChange] = useState(false);
  const [cardVersion, setCardVersion] = useState<string | undefined>();
  const [, setPriceEditVersion] = useState<{ storeId: string; version: string } | null>(null);
  const [editorReloadRevision, setEditorReloadRevision] = useState(0);
  const updateMutationPendingRef = useRef(false);
  const [productFormSavedRevision, setProductFormSavedRevision] = useState(0);
  const [selectedComponent, setSelectedComponent] = useState<{
    id: string;
    name: string;
    sku: string;
  } | null>(null);
  const [assembleOpen, setAssembleOpen] = useState(false);
  const [savingStorePriceId, setSavingStorePriceId] = useState<string | null>(null);
  const [savingVariantPriceKey, setSavingVariantPriceKey] = useState<string | null>(null);
  const [labelSetupOpen, setLabelSetupOpen] = useState(false);
  const [labelAction, setLabelAction] = useState<"print" | "download" | null>(null);
  const [duplicateDialogOpen, setDuplicateDialogOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionAfterMenuCloseRef = useRef<(() => void) | null>(null);
  const quickDuplicate = useQuickProductDuplicate();

  const handleActionsMenuOpenChange = (open: boolean) => {
    setActionsMenuOpen(open);
    if (open || !actionAfterMenuCloseRef.current) return;
    const action = actionAfterMenuCloseRef.current;
    actionAfterMenuCloseRef.current = null;
    queueMicrotask(action);
  };

  const productQuery = trpc.products.getById.useQuery(
    { productId },
    { enabled: Boolean(productId) },
  );
  useEffect(() => {
    const version = productQuery.data?.updatedAt.toISOString();
    if (!version || updateMutationPendingRef.current) return;
    if (productFormDirty) {
      if (cardVersion && version !== cardVersion) setExternalProductChange(true);
    } else setCardVersion(version);
  }, [productQuery.data?.updatedAt, productFormDirty, cardVersion]);
  const bundleComponentsQuery = trpc.bundles.listComponents.useQuery(
    { bundleProductId: productId },
    { enabled: Boolean(productId) && Boolean(productQuery.data?.isBundle || showBundle || componentDialogOpen || assembleOpen) },
  );
  const pricingQuery = trpc.products.pricing.useQuery(
    { productId, storeId: pricingStoreId || undefined },
    { enabled: Boolean(productId) },
  );
  const storePricingQuery = trpc.products.storePricing.useQuery(
    { productId },
    { enabled: Boolean(productId) },
  );
  const storesQuery = trpc.stores.list.useQuery(undefined, {
    enabled: Boolean(returnStoreId),
  });
  const attributesQuery = trpc.attributes.list.useQuery();
  const unitsQuery = trpc.units.list.useQuery();
  const movementsQuery = trpc.inventory.movements.useQuery(
    movementStoreId ? { storeId: movementStoreId, productId } : { storeId: "", productId: "" },
    { enabled: movementsOpen && Boolean(movementStoreId) && Boolean(productId) },
  );
  const componentSearchQuery = trpc.products.searchQuick.useQuery(
    { q: componentSearch, storeId: pricingStoreId || undefined },
    { enabled: componentDialogOpen && componentSearch.trim().length >= 2 },
  );
  const componentDetailQuery = trpc.products.getById.useQuery(
    { productId: selectedComponent?.id ?? "" },
    { enabled: Boolean(selectedComponent?.id) },
  );
  const assignedStoreRows = useMemo(
    () => storePricingQuery.data?.stores ?? [],
    [storePricingQuery.data?.stores],
  );
  const selectedPricingStore =
    assignedStoreRows.find((store) => store.storeId === pricingStoreId) ??
    assignedStoreRows.find((store) => store.storeId === returnStoreId) ??
    assignedStoreRows[0];
  const requestedStore = storesQuery.data?.find((store) => store.id === returnStoreId) ?? null;
  const requestedStoreNotAssigned = Boolean(
    returnStoreId &&
    storePricingQuery.isSuccess &&
    !assignedStoreRows.some((store) => store.storeId === returnStoreId),
  );
  const requestedStoreName = requestedStore?.name ?? returnStoreId;
  const selectedSettingsStore = selectedPricingStore ?? assignedStoreRows[0] ?? null;
  useEffect(() => {
    if (productFormDirty || updateMutationPendingRef.current || !selectedSettingsStore) return;
    const next = { storeId: selectedSettingsStore.storeId, version: selectedSettingsStore.priceVersion };
    priceEditVersionRef.current = next;
    setPriceEditVersion(old => old?.storeId === next.storeId && old.version === next.version ? old : next);
  }, [productFormDirty, selectedSettingsStore]);
  useEffect(() => {
    setAutoPriceState({ blocked: false, pending: false });
    autoPricePendingRef.current = false;
  }, [selectedSettingsStore?.storeId]);
  const productSettingsLoaded = storePricingQuery.isSuccess;
  const enableSku = productSettingsLoaded ? (selectedSettingsStore?.enableSku ?? true) : false;
  const enableBarcode = productSettingsLoaded
    ? (selectedSettingsStore?.enableBarcode ?? true)
    : false;
  const enableSimilarProductCheck = productSettingsLoaded
    ? (selectedSettingsStore?.enableSimilarProductCheck ?? true)
    : true;
  const selectedPricingCurrencyCode = normalizeCurrencyCode(selectedPricingStore?.currencyCode);
  const selectedPricingCurrencyRateKgsPerUnit = normalizeCurrencyRateKgsPerUnit(
    Number(selectedPricingStore?.currencyRateKgsPerUnit ?? 1),
    selectedPricingCurrencyCode,
  );
  const formatDraftMoneyAmount = useCallback(
    (value: number) => (Number.isFinite(value) ? Number(value.toFixed(6)).toString() : ""),
    [],
  );
  const parseDraftMoney = useCallback((raw: string) => {
    const normalized = raw.replace(/\s+/g, "").replace(",", ".");
    if (!normalized.length) {
      return null;
    }
    const value = Number(normalized);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }, []);
  const convertSelectedMoneyFromKgs = useCallback(
    (valueKgs: number) =>
      convertFromKgs(valueKgs, selectedPricingCurrencyRateKgsPerUnit, selectedPricingCurrencyCode),
    [selectedPricingCurrencyCode, selectedPricingCurrencyRateKgsPerUnit],
  );
  const formatSelectedMoney = useCallback(
    (valueKgs: number) =>
      formatCurrency(convertSelectedMoneyFromKgs(valueKgs), locale, selectedPricingCurrencyCode),
    [convertSelectedMoneyFromKgs, locale, selectedPricingCurrencyCode],
  );
  const resolveStoreCurrency = useCallback(
    (store: { currencyCode?: string | null; currencyRateKgsPerUnit?: number | string | null }) => {
      const currencyCode = normalizeCurrencyCode(store.currencyCode);
      return {
        currencyCode,
        currencyRateKgsPerUnit: normalizeCurrencyRateKgsPerUnit(
          store.currencyRateKgsPerUnit,
          currencyCode,
        ),
      };
    },
    [],
  );
  const convertStoreMoneyFromKgs = useCallback(
    (
      valueKgs: number,
      store: { currencyCode?: string | null; currencyRateKgsPerUnit?: number | string | null },
    ) => {
      const { currencyCode, currencyRateKgsPerUnit } = resolveStoreCurrency(store);
      return convertFromKgs(valueKgs, currencyRateKgsPerUnit, currencyCode);
    },
    [resolveStoreCurrency],
  );
  const convertStoreMoneyToKgs = useCallback(
    (
      value: number,
      store: { currencyCode?: string | null; currencyRateKgsPerUnit?: number | string | null },
    ) => {
      const { currencyCode, currencyRateKgsPerUnit } = resolveStoreCurrency(store);
      return convertToKgs(value, currencyRateKgsPerUnit, currencyCode);
    },
    [resolveStoreCurrency],
  );
  const formatStoreMoney = useCallback(
    (
      valueKgs: number,
      store: { currencyCode?: string | null; currencyRateKgsPerUnit?: number | string | null },
    ) => {
      const { currencyCode, currencyRateKgsPerUnit } = resolveStoreCurrency(store);
      return formatCurrency(
        convertFromKgs(valueKgs, currencyRateKgsPerUnit, currencyCode),
        locale,
        currencyCode,
      );
    },
    [locale, resolveStoreCurrency],
  );
  const lotsEnabled = Boolean(selectedPricingStore?.trackExpiryLots);
  const lotsQuery = trpc.stockLots.byProduct.useQuery(
    pricingStoreId ? { storeId: pricingStoreId, productId } : { storeId: "", productId: "" },
    { enabled: Boolean(pricingStoreId && showLots && lotsEnabled) },
  );
  const isReceivingReturnFlow =
    Boolean(returnTo) &&
    returnSource === productEditReceivingReturnSource &&
    Boolean(receivingDraftKey);
  const productEditReturnPath = returnTo
    ? buildReturnPath({
        returnTo,
        storeId: returnStoreId || selectedSettingsStore?.storeId,
        returnSource,
        receivingDraftKey,
      })
    : "/products";
  const updateMutation = trpc.products.update.useMutation({
    onSuccess: async () => {
      const refreshes: Promise<unknown>[] = [
        productQuery.refetch(),
        storePricingQuery.refetch(),
        pricingQuery.refetch(),
        trpcUtils.products.bootstrap.invalidate(),
        trpcUtils.products.list.invalidate(),
      ];
      if (isReceivingReturnFlow) {
        refreshes.push(trpcUtils.inventory.searchProducts.invalidate());
      }
      await Promise.all(refreshes);
      setProductFormSavedRevision((revision) => revision + 1);
      setProductFormDirty(false);
      setExternalProductChange(false);
      toast({ variant: "success", description: t("saveSuccess") });
      router.push(productEditReturnPath);
    },
    onError: (error) => {
      if (error.message === "productChangedElsewhere") setExternalProductChange(true);
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  updateMutationPendingRef.current = updateMutation.isLoading;
  const storePriceMutation = trpc.storePrices.upsert.useMutation({
    onSuccess: async () => {
      await Promise.all([
        storePricingQuery.refetch(),
        pricingQuery.refetch(),
        trpcUtils.products.bootstrap.invalidate(),
        trpcUtils.products.list.invalidate(),
      ]);
      toast({ variant: "success", description: t("priceSaved") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const addComponentMutation = trpc.bundles.addComponent.useMutation({
    onSuccess: () => {
      bundleComponentsQuery.refetch();
      toast({ variant: "success", description: t("bundleComponentAdded") });
      setComponentDialogOpen(false);
      setSelectedComponent(null);
      setComponentSearch("");
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const removeComponentMutation = trpc.bundles.removeComponent.useMutation({
    onSuccess: () => {
      bundleComponentsQuery.refetch();
      toast({ variant: "success", description: t("bundleComponentRemoved") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const assembleMutation = trpc.bundles.assemble.useMutation({
    onSuccess: () => {
      toast({ variant: "success", description: t("bundleAssembled") });
      setAssembleOpen(false);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  useSse({
    "products.updated": (payload) => {
      if (!payload || typeof payload !== "object" || !("productId" in payload) || payload.productId !== productId) return;
      if (updateMutation.isLoading || autoPricePendingRef.current) return;
      if (productFormDirty) setExternalProductChange(true);
      else void Promise.all([productQuery.refetch({ cancelRefetch: false }), storePricingQuery.refetch({ cancelRefetch: false }), pricingQuery.refetch({ cancelRefetch: false })]);
    },
    "pricing.updated": () => { void storePricingQuery.refetch({ cancelRefetch: false }); },
    "inventory.updated": () => {
      void Promise.all([storePricingQuery.refetch({ cancelRefetch: false }), productQuery.refetch({ cancelRefetch: false })]);
    },
  });
  const storeVisibilityMutation = trpc.products.setStoreVisibility.useMutation({
    onSuccess: async (_result, input) => {
      await Promise.all([trpcUtils.products.bootstrap.invalidate(), trpcUtils.products.list.invalidate()]);
      toast({ variant: "success", description: t("hiddenInStoreSuccess") });
      router.push(`/products?storeId=${encodeURIComponent(input.storeId)}`);
    },
    onError: (error) => toast({ variant: "error", description: translateError(tErrors, error) }),
  });
  const archiveMutation = trpc.products.archive.useMutation({
    onSuccess: async () => {
      await Promise.all([
        trpcUtils.products.bootstrap.invalidate(),
        trpcUtils.products.list.invalidate(),
        trpcUtils.inventory.searchProducts.invalidate(),
      ]);
      toast({ variant: "success", description: t("archiveSuccess") });
      router.push("/products");
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  useEffect(() => {
    if (!assignedStoreRows.length) {
      return;
    }
    if (movementStoreId && assignedStoreRows.some((store) => store.storeId === movementStoreId)) {
      return;
    }
    setMovementStoreId(assignedStoreRows[0]?.storeId ?? "");
  }, [assignedStoreRows, movementStoreId]);

  useEffect(() => {
    if (!assignedStoreRows.length) {
      return;
    }
    if (returnStoreId && assignedStoreRows.some((store) => store.storeId === returnStoreId)) {
      if (pricingStoreId !== returnStoreId) {
        setPricingStoreId(returnStoreId);
      }
      return;
    }
    if (pricingStoreId && assignedStoreRows.some((store) => store.storeId === pricingStoreId)) {
      return;
    }
    setPricingStoreId(assignedStoreRows[0]?.storeId ?? "");
  }, [assignedStoreRows, pricingStoreId, returnStoreId]);

  useEffect(() => {
    if (!storePricingQuery.data) {
      return;
    }
    const priceDrafts = Object.fromEntries(
      storePricingQuery.data.stores.map((storeRow) => [
        storeRow.storeId,
        storeRow.effectivePriceKgs !== null
          ? formatDraftMoneyAmount(convertStoreMoneyFromKgs(storeRow.effectivePriceKgs, storeRow))
          : "",
      ]),
    );
    const variantPriceDrafts = Object.fromEntries(
      storePricingQuery.data.stores.flatMap((storeRow) =>
        storeRow.variants.map((variant) => [
          `${storeRow.storeId}:${variant.variantId}`,
          variant.effectivePriceKgs !== null
            ? formatDraftMoneyAmount(convertStoreMoneyFromKgs(variant.effectivePriceKgs, storeRow))
            : "",
        ]),
      ),
    );
    setStorePriceDrafts(priceDrafts);
    setVariantPriceDrafts(variantPriceDrafts);
  }, [convertStoreMoneyFromKgs, formatDraftMoneyAmount, storePricingQuery.data]);

  const movementTypeLabel = (type: string) => {
    switch (type) {
      case "RECEIVE":
        return tInventory("movementType.receive");
      case "SALE":
        return tInventory("movementType.sale");
      case "RETURN":
        return tInventory("movementType.return");
      case "ADJUSTMENT":
        return tInventory("movementType.adjustment");
      case "TRANSFER_IN":
        return tInventory("movementType.transferIn");
      case "TRANSFER_OUT":
        return tInventory("movementType.transferOut");
      case "WRITE_OFF":
        return tInventory("movementType.writeOff");
      default:
        return type;
    }
  };

  const movementBadgeVariant = (type: string) => {
    switch (type) {
      case "RECEIVE":
      case "TRANSFER_IN":
        return "success";
      case "TRANSFER_OUT":
      case "WRITE_OFF":
        return "warning";
      case "SALE":
        return "danger";
      case "RETURN":
        return "success";
      default:
        return "default";
    }
  };

  const formValues = useMemo(() => {
    if (!productQuery.data) {
      return null;
    }
    const selectedVariantPriceById = new Map(
      (selectedSettingsStore?.variants ?? []).map((variant) => [
        variant.variantId,
        variant.overridePriceKgs ?? undefined,
      ]),
    );
    return {
      sku: productQuery.data.sku,
      name: productQuery.data.name,
      isBundle: productQuery.data.isBundle,
      category: productQuery.data.category ?? "",
      categories: productQuery.data.categories?.length
        ? productQuery.data.categories
        : productQuery.data.category
          ? [productQuery.data.category]
          : [],
      baseUnitId: productQuery.data.baseUnitId,
      basePriceKgs: productQuery.data.basePriceKgs ?? undefined,
      storePriceKgs: selectedSettingsStore?.overridePriceKgs ?? productQuery.data.basePriceKgs ?? undefined,
      retailPriceKgs: selectedSettingsStore?.retailPriceKgs ?? null,
      wholesalePriceKgs: selectedSettingsStore?.wholesalePriceKgs ?? null,
      purchasePriceKgs: productQuery.data.purchasePriceKgs ?? undefined,
      avgCostKgs: productQuery.data.avgCostKgs ?? undefined,
      minStock: selectedSettingsStore?.minStock,
      description: productQuery.data.description ?? "",
      photoUrl: productQuery.data.photoUrl ?? "",
      images: (productQuery.data.images?.length
        ? productQuery.data.images
        : productQuery.data.photoUrl
          ? [{ id: undefined, url: productQuery.data.photoUrl, position: 0 }]
          : []
      ).map((image) => ({
        id: image.id,
        url: image.url,
        position: image.position ?? 0,
      })),
      barcodes: productQuery.data.barcodes ?? [],
      packs: (productQuery.data.packs ?? []).map((pack) => ({
        id: pack.id,
        packName: pack.packName,
        packBarcode: pack.packBarcode ?? "",
        multiplierToBase: pack.multiplierToBase,
        allowInPurchasing: pack.allowInPurchasing,
        allowInReceiving: pack.allowInReceiving,
      })),
      variants: productQuery.data.variants.map((variant) => ({
        id: variant.id,
        imageId: variant.imageId ?? variant.image?.id ?? null,
        imageUrl: variant.image?.url ?? "",
        image: variant.image ?? null,
        name: variant.name ?? "",
        sku: variant.sku ?? "",
        storePriceKgs: selectedVariantPriceById.get(variant.id),
        retailPriceKgs: selectedSettingsStore?.variants.find((row) => row.variantId === variant.id)?.retailPriceKgs ?? null,
        wholesalePriceKgs: selectedSettingsStore?.variants.find((row) => row.variantId === variant.id)?.wholesalePriceKgs ?? null,
        attributes: (variant.attributes as Record<string, unknown>) ?? {},
        canDelete: variant.canDelete ?? true,
      })),
      bundleComponents: (bundleComponentsQuery.data ?? []).map((component) => ({
        componentProductId: component.componentProductId,
        componentVariantId: component.componentVariantId ?? null,
        qty: component.qty,
        componentName: component.componentProduct.name,
        componentSku: component.componentProduct.sku,
      })),
    };
  }, [
    productQuery.data,
    selectedSettingsStore?.minStock,
    selectedSettingsStore?.overridePriceKgs,
    selectedSettingsStore?.retailPriceKgs,
    selectedSettingsStore?.wholesalePriceKgs,
    selectedSettingsStore?.variants,
    bundleComponentsQuery.data,
  ]);

  type BundleComponent = NonNullable<typeof bundleComponentsQuery.data>[number];
  type LotRow = NonNullable<typeof lotsQuery.data>[number];
  const bundleComponents: BundleComponent[] = bundleComponentsQuery.data ?? [];
  const lots: LotRow[] = lotsQuery.data ?? [];
  const labelStoreId =
    pricingStoreId || (assignedStoreRows.length === 1 ? (assignedStoreRows[0]?.storeId ?? "") : "");
  const labelPrintProfileQuery = trpc.stores.hardware.useQuery(
    { storeId: labelStoreId },
    { enabled: Boolean(labelStoreId) },
  );

  useEffect(() => {
    if (productQuery.data?.isBundle || bundleComponentsQuery.data?.length) {
      setShowBundle(true);
    }
  }, [productQuery.data, bundleComponentsQuery.data]);

  const componentSchema = useMemo(
    () =>
      z.object({
        qty: z.coerce.number<number>().multipleOf(0.001).positive(t("bundleQtyPositive")),
        variantId: z.string().optional().nullable(),
      }),
    [t],
  );

  const componentForm = useForm<z.input<typeof componentSchema>, unknown, z.output<typeof componentSchema>>({
    resolver: zodResolver(componentSchema),
    defaultValues: { qty: 1, variantId: null },
  });

  const assembleSchema = useMemo(
    () =>
      z.object({
        qty: z.coerce.number<number>().multipleOf(0.001).positive(t("bundleQtyPositive")),
      }),
    [t],
  );

  const assembleForm = useForm<z.input<typeof assembleSchema>, unknown, z.output<typeof assembleSchema>>({
    resolver: zodResolver(assembleSchema),
    defaultValues: { qty: 1 },
  });

  useEffect(() => {
    if (componentDialogOpen) {
      componentForm.reset({ qty: 1, variantId: null });
    }
  }, [componentDialogOpen, componentForm]);

  useEffect(() => {
    if (assembleOpen) {
      assembleForm.reset({ qty: 1 });
    }
  }, [assembleOpen, assembleForm]);

  const effectivePrice = pricingQuery.data?.effectivePriceKgs ?? null;
  const avgCost = pricingQuery.data?.avgCostKgs ?? null;
  const productEditorDirty = productFormDirty;
  const previewImageUrl = productQuery.data?.images[0]?.url ?? productQuery.data?.photoUrl ?? null;
  const markupPct =
    avgCost && avgCost > 0 && effectivePrice !== null
      ? ((effectivePrice - avgCost) / avgCost) * 100
      : null;
  const marginPct =
    effectivePrice && effectivePrice > 0 && avgCost !== null
      ? ((effectivePrice - avgCost) / effectivePrice) * 100
      : null;

  const handleSaveStorePrice = async (storeId: string) => {
    const raw = storePriceDrafts[storeId]?.trim() ?? "";
    const parsedValue = parseDraftMoney(raw);
    if (!raw.length || parsedValue === null) {
      toast({ variant: "error", description: t("priceNonNegative") });
      return;
    }
    const storeRow = storePricingQuery.data?.stores.find((store) => store.storeId === storeId);
    const value = storeRow ? convertStoreMoneyToKgs(parsedValue, storeRow) : parsedValue;
    const currentValue = storeRow?.effectivePriceKgs ?? null;
    if (currentValue !== null && Math.abs(value - currentValue) < 0.01) {
      return;
    }
    setSavingStorePriceId(storeId);
    try {
      await storePriceMutation.mutateAsync({
        storeId,
        productId,
        priceKgs: value,
      });
    } finally {
      setSavingStorePriceId(null);
    }
  };

  const handleSaveStoreVariantPrice = async (
    storeId: string,
    variantId: string,
    currentPriceKgs: number | null,
  ) => {
    const key = `${storeId}:${variantId}`;
    const raw = variantPriceDrafts[key]?.trim() ?? "";
    const parsedValue = parseDraftMoney(raw);
    if (!raw.length || parsedValue === null) {
      toast({ variant: "error", description: t("priceNonNegative") });
      return;
    }
    const storeRow = storePricingQuery.data?.stores.find((store) => store.storeId === storeId);
    const value = storeRow ? convertStoreMoneyToKgs(parsedValue, storeRow) : parsedValue;
    if (currentPriceKgs !== null && Math.abs(value - currentPriceKgs) < 0.01) {
      return;
    }
    setSavingVariantPriceKey(key);
    try {
      await storePriceMutation.mutateAsync({
        storeId,
        productId,
        variantId,
        priceKgs: value,
      });
    } finally {
      setSavingVariantPriceKey(null);
    }
  };

  const resolveVariantLabel = (variant: {
    variantName?: string | null;
    variantSku?: string | null;
    attributes?: unknown;
  }) => {
    if (variant.variantName?.trim()) {
      return variant.variantName;
    }
    if (enableSku && variant.variantSku?.trim()) {
      return variant.variantSku;
    }
    if (variant.attributes && typeof variant.attributes === "object") {
      const values = Object.values(variant.attributes as Record<string, unknown>)
        .map((value) => formatVariantAttributeDisplayValue(value))
        .filter(Boolean);
      if (values.length) {
        return values.join(" / ");
      }
    }
    return t("variantName");
  };

  const handleProductLabelPdf = async (mode: "print" | "download") => {
    const product = productQuery.data;
    if (!product || labelAction) {
      return;
    }
    if (!enableBarcode) {
      return;
    }
    const settings = labelPrintProfileQuery.data?.settings;
    const action = resolveLabelPrintFlowAction({
      settings,
      storeId: labelStoreId,
      isLoading: labelPrintProfileQuery.isLoading,
    });
    if (action === "setupRequired") {
      setLabelSetupOpen(true);
      return;
    }
    if (action === "loading") {
      toast({ variant: "info", description: t("printProfileLoading") });
      return;
    }
    if (!hasPrintableBarcode({ id: product.id, barcodes: product.barcodes })) {
      toast({ variant: "error", description: t("printMissingBarcode") });
      return;
    }

    setLabelAction(mode);
    try {
      const printValues = buildSavedLabelPrintValues({
        settings,
        storeId: labelStoreId,
      });
      const dispatch = resolveLabelPrintDispatch(settings?.labelPrintProvider);
      if (mode === "print" && dispatch === "unsupportedConnector") {
        toast({
          variant: "error",
          description: tErrors("printerConnectorNotImplemented"),
          actionLabel: t("changePrintSettings"),
          actionHref: "/settings/printing",
        });
        return;
      }
      const template = resolveSavedLabelTemplate(settings?.labelTemplate);
      const quantity = resolveSavedLabelCopies(settings?.labelDefaultCopies);
      const blob = await fetchPdfBlob({
        url: "/api/price-tags/pdf",
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            template,
            storeId: printValues.storeId || undefined,
            allowWithoutBarcode: false,
            rollCalibration: {
              widthMm: printValues.widthMm,
              heightMm: printValues.heightMm,
              gapMm: settings?.labelRollGapMm,
              xOffsetMm: settings?.labelRollXOffsetMm,
              yOffsetMm: settings?.labelRollYOffsetMm,
            },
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
              productIds: [product.id],
              quantity,
            }),
          }),
        },
      });
      if (mode === "print") {
        const printStoreId = printValues.storeId || labelStoreId;
        if (dispatch === "qzTray" && printStoreId) {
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
        toast({ variant: "success", description: t("printQueued", { count: quantity }) });
      } else {
        downloadPdfBlob(blob, `price-tags-${product.sku}.pdf`);
        toast({ variant: "success", description: t("printDownloadSuccess") });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const qzErrorKey = qzTrayErrorMessageKey(error);
      if (message.startsWith("qz") || qzErrorKey !== "qzPrintFailed") {
        toast({ variant: "error", description: tPrinting(qzErrorKey) });
        return;
      }
      if (message && message !== "pdfRequestFailed" && message !== "pdfContentTypeInvalid") {
        toast({ variant: "error", description: message });
        return;
      }
      toast({ variant: "error", description: t("priceTagsFailed") });
    } finally {
      setLabelAction(null);
    }
  };

  if (productQuery.error || storePricingQuery.error) {
    return (
      <div>
        <PageHeader title={t("editTitle")} subtitle={tErrors("genericTitle")} />
        <p className="text-danger">
          {translateError(tErrors, productQuery.error ?? storePricingQuery.error)}
        </p>
        <Button
          onClick={() => void Promise.all([productQuery.refetch(), storePricingQuery.refetch()])}
        >
          {tCommon("tryAgain")}
        </Button>
      </div>
    );
  }
  if (
    productQuery.isLoading ||
    storePricingQuery.isLoading ||
    (productQuery.data?.isBundle && bundleComponentsQuery.isLoading)
  ) {
    return <PageHeader title={t("editTitle")} subtitle={tCommon("loading")} />;
  }

  if (!productQuery.data || !formValues) {
    return (
      <div>
        <PageHeader title={t("editTitle")} subtitle={t("notFound")} />
      </div>
    );
  }

  const productCategories = productQuery.data.categories?.length
    ? productQuery.data.categories
    : productQuery.data.category
      ? [productQuery.data.category]
      : [];
  const totalOnHand =
    storePricingQuery.data?.stores.reduce((sum, store) => sum + store.onHand, 0) ?? 0;
  const productActions = canManageProducts ? (
    <>
      {enableBarcode ? (
        <Button
          variant="secondary"
          onClick={() => void handleProductLabelPdf("print")}
          disabled={Boolean(labelAction)}
        >
          {labelAction === "print" ? (
            <Spinner className="h-4 w-4" />
          ) : (
            <PrintIcon className="h-4 w-4" aria-hidden />
          )}
          {t("printLabels")}
        </Button>
      ) : null}
      <DropdownMenu open={actionsMenuOpen} onOpenChange={handleActionsMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="secondary">
            <MoreIcon className="h-4 w-4" aria-hidden />
            {tCommon("actions")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[240px]">
          {enableBarcode ? (
            <>
              <DropdownMenuItem
                disabled={Boolean(labelAction)}
                onSelect={() => void handleProductLabelPdf("download")}
              >
                {labelAction === "download" ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <DownloadIcon className="h-4 w-4" aria-hidden />
                )}
                {t("printDownload")}
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/settings/printing">
                  <PrintIcon className="h-4 w-4" aria-hidden />
                  {t("changePrintSettings")}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem onSelect={() => setMovementsOpen(true)}>
            <ViewIcon className="h-4 w-4" aria-hidden />
            {tInventory("viewMovements")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              actionAfterMenuCloseRef.current = () => {
                const storeId = returnStoreId || selectedSettingsStore?.storeId;
                if (!storeId) {
                  setDuplicateDialogOpen(true);
                  return;
                }
                quickDuplicate.duplicateProduct(productId, storeId);
              };
            }}
            disabled={quickDuplicate.isLoading}
          >
            <CopyIcon className="h-4 w-4" aria-hidden />
            {t("duplicate")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              actionAfterMenuCloseRef.current = () => setDuplicateDialogOpen(true);
            }}
          >
            <CopyIcon className="h-4 w-4" aria-hidden />
            {t("selectiveDuplicate")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={productFormDirty || updateMutation.isLoading || autoPriceState.blocked} onSelect={() => {
            actionAfterMenuCloseRef.current = () => {
              void (async () => {
                if (autoPriceControl.current && !(await autoPriceControl.current.flush())) return;
                setStorePreparationOpen(true);
              })();
            };
          }}><CopyIcon className="h-4 w-4" aria-hidden />{t("prepareInStores")}</DropdownMenuItem>
          {selectedSettingsStore ? <DropdownMenuItem disabled={storeVisibilityMutation.isLoading}
            onSelect={() => {
              const store = selectedSettingsStore;
              actionAfterMenuCloseRef.current = () => {
                void (async () => {
                  if (await confirm({ description: t("confirmHideInStore", { store: store.storeName, count: 1 }) }))
                    storeVisibilityMutation.mutate({ storeId: store.storeId, productIds: [productId], hidden: true });
                })();
              };
            }}>
            <ArchiveIcon className="h-4 w-4" aria-hidden />{t("hideInStore")}
          </DropdownMenuItem> : null}
          <DropdownMenuItem
            className="text-danger focus:text-danger"
            disabled={archiveMutation.isLoading}
            onSelect={async () => {
              if (
                !(await confirm({
                  description: t("confirmArchive"),
                  confirmVariant: "danger",
                }))
              ) {
                return;
              }
              archiveMutation.mutate({ productId });
            }}
          >
            {archiveMutation.isLoading ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <ArchiveIcon className="h-4 w-4" aria-hidden />
            )}
            {archiveMutation.isLoading ? tCommon("loading") : t("archiveEverywhere")}
          </DropdownMenuItem>
          {role === "ADMIN" ? <DropdownMenuItem className="text-danger focus:text-danger" disabled={productFormDirty || updateMutation.isLoading} onSelect={() => { actionAfterMenuCloseRef.current = () => setDeletionOpen(true); }}><DeleteIcon className="h-4 w-4" aria-hidden />{t("deletePermanent")}</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  ) : undefined;
  const sidebar = (
    <>
      <ProductEditorCard title={tCommon("status")}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-muted-foreground">{t("statusActive")}</span>
          <Badge variant="success">{t("statusActive")}</Badge>
        </div>
      </ProductEditorCard>
      <ProductEditorCard title={t("productAvailabilityTitle")}>
        <div className="space-y-2">
          <Select
            value={pricingStoreId}
            onValueChange={(value) => setPricingStoreId(value)}
            disabled={productFormDirty || updateMutation.isLoading}
          >
            <SelectTrigger>
              <SelectValue placeholder={tCommon("selectStore")} />
            </SelectTrigger>
            <SelectContent>
              {assignedStoreRows.map((store) => (
                <SelectItem key={store.storeId} value={store.storeId}>
                  {store.storeName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {selectedPricingStore
              ? t("productAvailabilityEditing", { store: selectedPricingStore.storeName })
              : t("storesCount", { count: assignedStoreRows.length })}
          </p>
        </div>
      </ProductEditorCard>
      <ProductEditorCard title={t("productOrganizationTitle")}>
        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("typeLabel")}</span>
            <span className="font-medium text-foreground">
              {productQuery.data.isBundle ? t("typeBundle") : t("typeProduct")}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("category")}</span>
            <span className="truncate text-right font-medium text-foreground">
              {productCategories[0] ?? tCommon("notAvailable")}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("unit")}</span>
            <span className="font-medium text-foreground">{productQuery.data.baseUnit.code}</span>
          </div>
        </div>
      </ProductEditorCard>
      <ProductEditorCard title={t("productSummaryTitle")}>
        <div className="space-y-3 text-sm">
          {previewImageUrl ? (
            <div className="overflow-hidden rounded-md border border-border bg-muted/20">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewImageUrl}
                alt={productQuery.data.name}
                className="aspect-square w-full object-cover"
              />
            </div>
          ) : null}
          {enableSku ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{t("sku")}</span>
              <span className="truncate font-medium text-foreground">{productQuery.data.sku}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("salePrice")}</span>
            <span className="font-medium text-foreground">
              {effectivePrice !== null
                ? formatSelectedMoney(effectivePrice)
                : tCommon("notAvailable")}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{tInventory("onHand")}</span>
            <span className="font-medium text-foreground">{formatNumber(totalOnHand, locale)}</span>
          </div>
          {selectedPricingStore?.currencyCode ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{t("currency")}</span>
              <span className="font-medium text-foreground">
                {normalizeCurrencyCode(selectedPricingStore.currencyCode)}
              </span>
            </div>
          ) : null}
        </div>
      </ProductEditorCard>
    </>
  );

  return (
    <ProductEditorPage>
      <ProductEditorHeader
        eyebrow={
          <Link
            href={productEditReturnPath}
            prefetch={productEditReturnPath === "/products" ? false : undefined}
            className="text-muted-foreground hover:text-foreground"
          >
            {tCommon("back")}
          </Link>
        }
        title={
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate">{productQuery.data.name}</span>
            <Badge variant="success">{t("statusActive")}</Badge>
          </span>
        }
        actions={productActions}
        saveBar={
          canManageProducts ? (
            <ProductEditorSaveBar
              label={
                (updateMutation.isLoading || autoPriceState.pending)
                  ? t("saveBarSaving")
                  : productEditorDirty
                    ? t("saveBarUnsavedChanges")
                    : t("saveBarSaved")
              }
              actions={
                <Button
                  type="submit"
                  form={productEditFormId}
                  className="min-w-24"
                  disabled={updateMutation.isLoading || autoPriceState.pending}
                >
                  {updateMutation.isLoading ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <StatusSuccessIcon className="h-4 w-4" aria-hidden />
                  )}
                  {updateMutation.isLoading ? t("saving") : t("save")}
                </Button>
              }
            />
          ) : null
        }
      />

      <ProductEditorGrid
        main={
          <>
            {externalProductChange ? <div role="status" className="space-y-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
              <p>{t("externalProductChange")}</p>
              <Button variant="secondary" size="sm" disabled={updateMutation.isLoading} onClick={() => {
                void (async () => {
                  if (productFormDirty && !(await confirm({ description: t("discardAndRefreshConfirm") }))) return;
                  try {
                    const results = await Promise.all([productQuery.refetch(), storePricingQuery.refetch(), pricingQuery.refetch()]);
                    const failed = results.find(result => result.error)?.error;
                    if (failed) throw failed;
                    if (!results[0].data) return;
                    updateMutation.reset();
                    setCardVersion(results[0].data.updatedAt.toISOString());
                    setEditorReloadRevision(v => v + 1);
                    setProductFormDirty(false);
                    setExternalProductChange(false);
                  } catch (error) {
                    toast({ variant: "error", description: translateError(tErrors, error as Parameters<typeof translateError>[1]) });
                  }
                })();
              }}>{t("discardAndRefresh")}</Button>
            </div> : null}
            <p className="px-4 pt-3 text-xs text-muted-foreground">{t("sharedProductFieldsHint")}</p>
            <ProductForm
              key={`${productId}:${selectedSettingsStore?.storeId ?? "store"}:${cardVersion ?? productQuery.data.updatedAt.toISOString()}:${editorReloadRevision}`}
              initialValues={formValues}
              onSubmit={(values) =>
                updateMutation.mutate({
                  productId,
                  expectedUpdatedAt: cardVersion ?? productQuery.data?.updatedAt.toISOString(),
                  expectedStorePriceVersion: priceEditVersionRef.current?.storeId === selectedSettingsStore?.storeId
                    ? priceEditVersionRef.current?.version
                    : selectedSettingsStore?.priceVersion,
                  storeId: selectedSettingsStore?.storeId ?? undefined,
                  ...values,
                })
              }
              attributeDefinitions={attributesQuery.data ?? []}
              units={unitsQuery.data ?? []}
              onDirtyChange={setProductFormDirty}
              savedRevision={productFormSavedRevision}
              priceAutosave={
                canManageProducts && session?.user?.organizationId &&
                selectedSettingsStore?.retailWholesaleEnabled && priceFeatures.data?.featureFlags.storePrices
                  ? {
                      organizationId: session.user.organizationId,
                      userId: session.user.id,
                      storeId: selectedSettingsStore.storeId,
                      version: selectedSettingsStore.priceVersion,
                      controlRef: autoPriceControl,
                      onSaved: version => {
                        const value = { storeId: selectedSettingsStore.storeId, version };
                        priceEditVersionRef.current = value;
                        setPriceEditVersion(value);
                      },
                      onState: state => {
                        autoPricePendingRef.current = state.pending;
                        setAutoPriceState(old => old.blocked === state.blocked && old.pending === state.pending ? old : state);
                      },
                    }
                  : undefined
              }
              isSubmitting={updateMutation.isLoading}
              readOnly={!canManageProducts}
              productId={productId}
              priceStoreName={selectedSettingsStore?.storeName}
              retailWholesaleEnabled={selectedSettingsStore?.retailWholesaleEnabled ?? false}
              currencyCode={selectedPricingCurrencyCode}
              currencyRateKgsPerUnit={selectedPricingCurrencyRateKgsPerUnit}
              formId={productEditFormId}
              hideActions
              canEditInitialStock={false}
              enableSku={enableSku}
              enableBarcode={enableBarcode}
              enableSimilarProductCheck={enableSimilarProductCheck}
              categoryStoreId={selectedSettingsStore?.storeId ?? null}
              shopifyEditorLayout
            />

            <Card className="product-editor-card-form rounded-none border-x-0 border-t-0 shadow-none last:border-b-0">
              <CardHeader className="border-b-0 pb-0 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="font-medium">{t("currentStoreStockTitle")}</CardTitle>
                {selectedPricingStore ? (
                  <p className="text-xs text-muted-foreground">
                    {t("currentStoreStockHint", { store: selectedPricingStore.storeName })}
                  </p>
                ) : null}
              </CardHeader>
              <CardContent>
                {storePricingQuery.isLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner className="h-4 w-4" />
                    {tCommon("loading")}
                  </div>
                ) : requestedStoreNotAssigned ? (
                  <div className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning-foreground">
                    {t("currentStoreStockUnavailable", { store: requestedStoreName })}
                  </div>
                ) : selectedPricingStore ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <Label htmlFor="current-store-on-hand">
                        {t("currentStoreStockLabel", {
                          store: selectedPricingStore.storeName,
                        })}
                      </Label>
                      <StockQuantityCell
                        storeId={selectedPricingStore.storeId}
                        productId={productId}
                        onHand={selectedPricingStore.onHand}
                        version={selectedPricingStore.stockVersion}
                      />
                    </div>
                    <div className="flex min-h-10 items-center gap-2 text-xs text-muted-foreground">
                      {t("currentStoreStockCurrent", {
                        qty: formatNumber(selectedPricingStore.onHand, locale),
                      })}
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{tCommon("notAvailable")}</p>
                )}
              </CardContent>
            </Card>

            <Card className="product-editor-card-form rounded-none border-x-0 border-t-0 shadow-none last:border-b-0">
              <CardHeader className="border-b-0 pb-0 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="font-medium">{t("storePricingTitle")}</CardTitle>
                <p className="text-xs text-muted-foreground">{t(selectedSettingsStore?.retailWholesaleEnabled ? "storePriceModesHint" : "storePricingHint")}</p>
              </CardHeader>
              <CardContent>
                {storePricingQuery.isLoading ? (
                  <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner className="h-4 w-4" />
                    {tCommon("loading")}
                  </div>
                ) : storePricingQuery.data ? (
                  <div className="space-y-3">
                    {storePricingQuery.data.stores.map((storeRow) => (
                      <div
                        key={storeRow.storeId}
                        className="rounded-md border border-border bg-card p-3"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">
                              {storeRow.storeName}
                            </p>
                            <div className="mt-1 flex items-center gap-2">
                              <Badge variant="muted">
                                {storeRow.priceOverridden
                                  ? t("priceOverridden")
                                  : t("priceInherited")}
                              </Badge>
                              <span className="text-xs text-muted-foreground">
                                {storeRow.effectivePriceKgs !== null
                                  ? formatStoreMoney(storeRow.effectivePriceKgs, storeRow)
                                  : tCommon("notAvailable")}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {tInventory("onHand")}: {formatNumber(storeRow.onHand, locale)}
                              </span>
                            </div>
                          </div>
                          {canManageStorePrices || canManageInventory ? (
                            <div className="flex w-full flex-col gap-2 sm:w-auto">
                              {canManageStorePrices && !storeRow.retailWholesaleEnabled ? (
                                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                                  <Input
                                    type="number"
                                    inputMode="decimal"
                                    step="0.01"
                                    className="w-full sm:w-[160px]"
                                    value={storePriceDrafts[storeRow.storeId] ?? ""}
                                    onChange={(event) =>
                                      setStorePriceDrafts((prev) => ({
                                        ...prev,
                                        [storeRow.storeId]: event.target.value,
                                      }))
                                    }
                                    onBlur={() => void handleSaveStorePrice(storeRow.storeId)}
                                    onKeyDown={(event) => {
                                      if (event.key === "Enter") {
                                        event.preventDefault();
                                        event.currentTarget.blur();
                                      }
                                    }}
                                    placeholder={t("pricePlaceholder")}
                                    disabled={storePriceMutation.isLoading}
                                  />
                                  {savingStorePriceId === storeRow.storeId ? (
                                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                      <Spinner className="h-4 w-4" />
                                      {tCommon("saving")}
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                              {canManageInventory ? (
                                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                                  <StockQuantityCell
                                    storeId={storeRow.storeId}
                                    productId={productId}
                                    onHand={storeRow.onHand}
                                    version={storeRow.stockVersion}
                                  />
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <div className="text-xs text-muted-foreground">
                              {t("storePriceReadOnly")}
                            </div>
                          )}
                        </div>
                        {canManageStorePrices && storeRow.retailWholesaleEnabled && storeRow.storeId !== selectedSettingsStore?.storeId ? <StoreExtraPrices storeId={storeRow.storeId} productId={productId} currencyCode={storeRow.currencyCode} currencyRateKgsPerUnit={Number(storeRow.currencyRateKgsPerUnit)} retail={storeRow.retailPriceKgs ?? storeRow.overridePriceKgs ?? productQuery.data?.basePriceKgs ?? null} wholesale={storeRow.wholesalePriceKgs} onSaved={() => { void storePricingQuery.refetch(); }} /> : null}
                        {storeRow.variants.length ? (
                          <div className="mt-3 border-t border-border/70 pt-3">
                            <p className="mb-2 text-xs font-medium text-muted-foreground">
                              {t("variantStock")}
                            </p>
                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                              {storeRow.variants.map((variant) => {
                                const key = `${storeRow.storeId}:${variant.variantId}`;
                                return (
                                  <div
                                    key={key}
                                    className="rounded-md border border-border/70 bg-muted/20 p-2"
                                  >
                                    <p className="truncate text-xs font-medium text-foreground">
                                      {resolveVariantLabel(variant)}
                                    </p>
                                    {canManageStorePrices && storeRow.retailWholesaleEnabled && storeRow.storeId !== selectedSettingsStore?.storeId ? <StoreExtraPrices storeId={storeRow.storeId} productId={productId} variantId={variant.variantId} currencyCode={storeRow.currencyCode} currencyRateKgsPerUnit={Number(storeRow.currencyRateKgsPerUnit)} retail={variant.retailPriceKgs ?? variant.overridePriceKgs} wholesale={variant.wholesalePriceKgs} onSaved={() => { void storePricingQuery.refetch(); }} /> : null}
                                    <div className="mt-2 grid gap-2">
                                      {canManageStorePrices && !storeRow.retailWholesaleEnabled ? (
                                        <div className="flex items-center gap-2">
                                          <Input
                                            type="number"
                                            inputMode="decimal"
                                            step="0.01"
                                            className="h-9"
                                            value={variantPriceDrafts[key] ?? ""}
                                            onChange={(event) =>
                                              setVariantPriceDrafts((prev) => ({
                                                ...prev,
                                                [key]: event.target.value,
                                              }))
                                            }
                                            onBlur={() =>
                                              void handleSaveStoreVariantPrice(
                                                storeRow.storeId,
                                                variant.variantId,
                                                variant.effectivePriceKgs,
                                              )
                                            }
                                            onKeyDown={(event) => {
                                              if (event.key === "Enter") {
                                                event.preventDefault();
                                                event.currentTarget.blur();
                                              }
                                            }}
                                            aria-label={t("salePrice")}
                                            placeholder={t("pricePlaceholder")}
                                            disabled={storePriceMutation.isLoading}
                                          />
                                          {savingVariantPriceKey === key ? (
                                            <Spinner className="h-4 w-4 text-muted-foreground" />
                                          ) : null}
                                        </div>
                                      ) : (
                                        <p className="text-xs text-muted-foreground">
                                          {t("salePrice")}:{" "}
                                          {variant.effectivePriceKgs !== null
                                            ? formatStoreMoney(variant.effectivePriceKgs, storeRow)
                                            : tCommon("notAvailable")}
                                        </p>
                                      )}
                                      {canManageInventory ? (
                                        <div className="flex items-center gap-2">
                                          <StockQuantityCell
                                            storeId={storeRow.storeId}
                                            productId={productId}
                                            onHand={variant.onHand}
                                            version={variant.stockVersion}
                                            variantId={variant.variantId}
                                          />
                                        </div>
                                      ) : (
                                        <p className="text-xs text-muted-foreground">
                                          {tInventory("onHand")}:{" "}
                                          {formatNumber(variant.onHand, locale)}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{tCommon("notAvailable")}</p>
                )}
              </CardContent>
            </Card>

            <Card className="product-editor-card-form rounded-none border-x-0 border-t-0 shadow-none last:border-b-0">
              <CardHeader className="border-b-0 pb-0 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="font-medium">{t("profitabilityTitle")}</CardTitle>
                <div className="w-full sm:max-w-xs">
                  <Select
                    value={pricingStoreId}
                    disabled={productFormDirty || updateMutation.isLoading}
                    onValueChange={(value) => setPricingStoreId(value)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={tCommon("selectStore")} />
                    </SelectTrigger>
                    <SelectContent>
                      {assignedStoreRows.map((store) => (
                        <SelectItem key={store.storeId} value={store.storeId}>
                          {store.storeName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="rounded-md border border-border/70 bg-card p-3">
                  <div className="flex items-center gap-2">
                    <p className="text-xs text-muted-foreground">{t("salePrice")}</p>
                  </div>
                  <p className="text-sm font-semibold">
                    {effectivePrice !== null
                      ? formatSelectedMoney(effectivePrice)
                      : tCommon("notAvailable")}
                  </p>
                </div>
                <div className="rounded-md border border-border/70 bg-card p-3">
                  <p className="text-xs text-muted-foreground">{t("avgCost")}</p>
                  <p className="text-sm font-semibold">
                    {avgCost !== null ? formatSelectedMoney(avgCost) : tCommon("notAvailable")}
                  </p>
                </div>
                <div className="rounded-md border border-border/70 bg-card p-3">
                  <p className="text-xs text-muted-foreground">{t("markupMargin")}</p>
                  <p className="text-sm font-semibold">
                    {markupPct !== null
                      ? `${formatNumber(markupPct, locale)}%`
                      : tCommon("notAvailable")}
                    {" · "}
                    {marginPct !== null
                      ? `${formatNumber(marginPct, locale)}%`
                      : tCommon("notAvailable")}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground/80">{t("profitabilityHint")}</p>
                </div>
              </CardContent>
            </Card>

            <Card className="product-editor-card-form rounded-none border-x-0 border-t-0 shadow-none last:border-b-0">
              <CardHeader className="border-b-0 pb-0 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="font-medium">{t("bundleTitle")}</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  {canManageBundles ? (
                    <Button
                      variant="secondary"
                      className="w-full sm:w-auto"
                      onClick={() => setComponentDialogOpen(true)}
                    >
                      <AddIcon className="h-4 w-4" aria-hidden />
                      {t("bundleAddComponent")}
                    </Button>
                  ) : null}
                  {canAssembleBundles && bundleComponentsQuery.data?.length ? (
                    <Button className="w-full sm:w-auto" onClick={() => setAssembleOpen(true)}>
                      <AddIcon className="h-4 w-4" aria-hidden />
                      {t("bundleAssemble")}
                    </Button>
                  ) : null}
                  <Button variant="ghost" size="sm" onClick={() => setShowBundle((prev) => !prev)}>
                    {showBundle ? t("hideBundle") : t("showBundle")}
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {showBundle ? (
                  bundleComponentsQuery.isLoading ? (
                    <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                      <Spinner className="h-4 w-4" />
                      {tCommon("loading")}
                    </div>
                  ) : bundleComponents.length ? (
                    <ResponsiveDataList
                      items={bundleComponents}
                      getKey={(component) => component.id}
                      renderDesktop={(visibleItems) => (
                        <div className="overflow-x-auto">
                          <Table className="min-w-[520px]">
                            <TableHeader>
                              <TableRow>
                                <TableHead>{tCommon("product")}</TableHead>
                                <TableHead>{t("variant")}</TableHead>
                                <TableHead>{t("bundleQty")}</TableHead>
                                <TableHead>{tCommon("actions")}</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {visibleItems.map((component) => {
                                const actions = [
                                  {
                                    key: "remove",
                                    label: t("bundleRemoveComponent"),
                                    icon: DeleteIcon,
                                    variant: "danger" as const,
                                    onSelect: async () => {
                                      if (
                                        !(await confirm({
                                          description: t("bundleRemoveConfirm"),
                                          confirmVariant: "danger",
                                        }))
                                      ) {
                                        return;
                                      }
                                      removeComponentMutation.mutate({ componentId: component.id });
                                    },
                                    disabled: !canManageBundles,
                                  },
                                ];

                                return (
                                  <TableRow key={component.id}>
                                    <TableCell>{component.componentProduct.name}</TableCell>
                                    <TableCell>
                                      {component.componentVariant?.name ?? tCommon("notAvailable")}
                                    </TableCell>
                                    <TableCell>{formatNumber(component.qty, locale)}</TableCell>
                                    <TableCell>
                                      {canManageBundles ? (
                                        <RowActions
                                          actions={actions}
                                          maxInline={1}
                                          moreLabel={tCommon("tooltips.moreActions")}
                                        />
                                      ) : (
                                        <span className="text-xs text-muted-foreground/80">
                                          {tCommon("notAvailable")}
                                        </span>
                                      )}
                                    </TableCell>
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                      renderMobile={(component) => {
                        const actions = [
                          {
                            key: "remove",
                            label: t("bundleRemoveComponent"),
                            icon: DeleteIcon,
                            variant: "danger" as const,
                            onSelect: async () => {
                              if (
                                !(await confirm({
                                  description: t("bundleRemoveConfirm"),
                                  confirmVariant: "danger",
                                }))
                              ) {
                                return;
                              }
                              removeComponentMutation.mutate({ componentId: component.id });
                            },
                            disabled: !canManageBundles,
                          },
                        ];

                        return (
                          <div className="rounded-md border border-border bg-card p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-foreground">
                                  {component.componentProduct.name}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {component.componentVariant?.name ?? tCommon("notAvailable")}
                                </p>
                              </div>
                              <div className="text-sm font-semibold text-foreground">
                                {formatNumber(component.qty, locale)}
                              </div>
                            </div>
                            <div className="mt-3 flex items-center justify-end">
                              {canManageBundles ? (
                                <RowActions
                                  actions={actions}
                                  maxInline={1}
                                  moreLabel={tCommon("tooltips.moreActions")}
                                />
                              ) : (
                                <span className="text-xs text-muted-foreground/80">
                                  {tCommon("notAvailable")}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      }}
                    />
                  ) : (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <EmptyIcon className="h-4 w-4" aria-hidden />
                      {t("bundleEmpty")}
                    </div>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">{t("bundleHiddenHint")}</p>
                )}
              </CardContent>
            </Card>

            {showProductExpiryLotsSection ? (
              <Card className="product-editor-card-form rounded-none border-x-0 border-t-0 shadow-none last:border-b-0">
                <CardHeader className="border-b-0 pb-0 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <CardTitle className="font-medium">{t("expiryLotsTitle")}</CardTitle>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowLots((prev) => !prev)}
                    disabled={!lotsEnabled}
                  >
                    {showLots ? t("hideLots") : t("showLots")}
                  </Button>
                </CardHeader>
                <CardContent>
                  {!lotsEnabled ? (
                    <p className="text-sm text-muted-foreground">{t("expiryLotsDisabled")}</p>
                  ) : showLots ? (
                    lotsQuery.isLoading ? (
                      <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                        <Spinner className="h-4 w-4" />
                        {tCommon("loading")}
                      </div>
                    ) : lots.length ? (
                      <ResponsiveDataList
                        items={lots}
                        getKey={(lot) => lot.id}
                        renderDesktop={(visibleItems) => (
                          <div className="overflow-x-auto">
                            <Table className="min-w-[420px]">
                              <TableHeader>
                                <TableRow>
                                  <TableHead>{t("expiryDate")}</TableHead>
                                  <TableHead>{tInventory("onHand")}</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {visibleItems.map((lot) => (
                                  <TableRow key={lot.id}>
                                    <TableCell>
                                      {lot.expiryDate
                                        ? formatDateTime(lot.expiryDate, locale)
                                        : t("noExpiry")}
                                    </TableCell>
                                    <TableCell>{formatNumber(lot.onHandQty, locale)}</TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        )}
                        renderMobile={(lot) => (
                          <div className="rounded-md border border-border bg-card p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs text-muted-foreground">{t("expiryDate")}</p>
                                <p className="text-sm font-medium text-foreground">
                                  {lot.expiryDate
                                    ? formatDateTime(lot.expiryDate, locale)
                                    : t("noExpiry")}
                                </p>
                              </div>
                              <div className="text-right">
                                <p className="text-xs text-muted-foreground">
                                  {tInventory("onHand")}
                                </p>
                                <p className="text-sm font-semibold text-foreground">
                                  {formatNumber(lot.onHandQty, locale)}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                      />
                    ) : (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <EmptyIcon className="h-4 w-4" aria-hidden />
                        {t("noLots")}
                      </div>
                    )
                  ) : (
                    <p className="text-sm text-muted-foreground">{t("lotsHiddenHint")}</p>
                  )}
                </CardContent>
              </Card>
            ) : null}
          </>
        }
        sidebar={sidebar}
      />

      {updateMutation.error ? (
        <p className="mx-auto mt-3 max-w-[1120px] text-sm text-danger">
          {translateError(tErrors, updateMutation.error)}
        </p>
      ) : null}

      <Modal
        open={componentDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setComponentDialogOpen(false);
            setSelectedComponent(null);
            setComponentSearch("");
          }
        }}
        title={t("bundleAddComponent")}
        subtitle={productQuery.data.name}
      >
        <Form {...componentForm}>
          <form
            className="space-y-4"
            onSubmit={componentForm.handleSubmit((values) => {
              if (!selectedComponent) {
                toast({ variant: "error", description: t("bundleSelectComponent") });
                return;
              }
              addComponentMutation.mutate({
                bundleProductId: productId,
                componentProductId: selectedComponent.id,
                componentVariantId: values.variantId ?? undefined,
                qty: values.qty,
              });
            })}
          >
            <div>
              <Label>{t("bundleSearch")}</Label>
              <div className="relative mt-2">
                <Input
                  value={componentSearch}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setComponentSearch(nextValue);
                    if (selectedComponent && nextValue !== selectedComponent.name) {
                      setSelectedComponent(null);
                      componentForm.setValue("variantId", null);
                    }
                  }}
                  placeholder={t("bundleSearchPlaceholder")}
                />
                {componentSearch.trim().length >= 2 ? (
                  <div className="absolute z-[90] mt-2 w-full rounded-md border border-border bg-card shadow-lg">
                    <div className="max-h-56 overflow-y-auto py-1">
                      {componentSearchQuery.isLoading ? (
                        <div className="px-3 py-3 text-sm text-muted-foreground">
                          {tCommon("loading")}
                        </div>
                      ) : componentSearchQuery.data?.length ? (
                        componentSearchQuery.data.map((product) => (
                          <ProductSearchResultItem
                            key={product.id}
                            product={product}
                            currencySource={selectedPricingStore}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              setSelectedComponent({
                                id: product.id,
                                name: product.name,
                                sku: product.sku,
                              });
                              setComponentSearch(product.name);
                            }}
                          />
                        ))
                      ) : (
                        <div className="px-3 py-3 text-sm text-muted-foreground">
                          {tCommon("nothingFound")}
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
              {selectedComponent ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("bundleSelected")}: {selectedComponent.name}
                </p>
              ) : null}
            </div>

            <FormField
              control={componentForm.control}
              name="variantId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("variant")}</FormLabel>
                  <FormControl>
                    <Select
                      value={field.value ?? "BASE"}
                      onValueChange={(value) => field.onChange(value === "BASE" ? null : value)}
                      disabled={!selectedComponent}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t("variant")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="BASE">{t("variantBase")}</SelectItem>
                        {componentDetailQuery.data?.variants.map((variant) => (
                          <SelectItem key={variant.id} value={variant.id}>
                            {variant.name ?? tCommon("notAvailable")}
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
              control={componentForm.control}
              name="qty"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("bundleQty")}</FormLabel>
                  <FormControl>
                    <Input {...field} type="number" inputMode="numeric" min={1} />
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
                onClick={() => setComponentDialogOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={addComponentMutation.isLoading}
              >
                {addComponentMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <AddIcon className="h-4 w-4" aria-hidden />
                )}
                {addComponentMutation.isLoading ? tCommon("loading") : t("bundleAddComponent")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <Modal
        open={assembleOpen}
        onOpenChange={(open) => {
          if (!open) {
            setAssembleOpen(false);
          }
        }}
        title={t("bundleAssemble")}
        subtitle={productQuery.data.name}
      >
        <Form {...assembleForm}>
          <form
            className="space-y-4"
            onSubmit={assembleForm.handleSubmit((values) => {
              const targetStoreId = pricingStoreId || movementStoreId;
              if (!targetStoreId) {
                toast({ variant: "error", description: tErrors("storeRequired") });
                return;
              }
              assembleMutation.mutate({
                storeId: targetStoreId,
                bundleProductId: productId,
                qty: values.qty,
                idempotencyKey: crypto.randomUUID(),
              });
            })}
          >
            <FormField
              control={assembleForm.control}
              name="qty"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("bundleQty")}</FormLabel>
                  <FormControl>
                    <Input {...field} type="number" inputMode="numeric" min={1} />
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
                onClick={() => setAssembleOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={assembleMutation.isLoading}
              >
                {assembleMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <AddIcon className="h-4 w-4" aria-hidden />
                )}
                {assembleMutation.isLoading ? tCommon("loading") : t("bundleAssembleConfirm")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <Modal
        open={movementsOpen}
        onOpenChange={setMovementsOpen}
        title={tInventory("movementsTitle")}
        subtitle={productQuery.data.name}
        className="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="w-full sm:max-w-xs">
            <Select value={movementStoreId} onValueChange={(value) => setMovementStoreId(value)}>
              <SelectTrigger>
                <SelectValue placeholder={tCommon("selectStore")} />
              </SelectTrigger>
              <SelectContent>
                {assignedStoreRows.map((store) => (
                  <SelectItem key={store.storeId} value={store.storeId}>
                    {store.storeName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {movementsQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : movementsQuery.error ? (
            <div className="flex flex-wrap items-center gap-3 text-sm text-danger">
              <span>{translateError(tErrors, movementsQuery.error)}</span>
              <Button
                type="button"
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => movementsQuery.refetch()}
              >
                {tCommon("tryAgain")}
              </Button>
            </div>
          ) : movementsQuery.data?.length ? (
            <ResponsiveDataList
              items={movementsQuery.data}
              getKey={(movement) => movement.id}
              renderDesktop={(visibleItems) => (
                <div className="overflow-x-auto">
                  <Table className="min-w-[520px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{tInventory("movementDate")}</TableHead>
                        <TableHead>{tInventory("movementTypeLabel")}</TableHead>
                        <TableHead>{tInventory("movementQty")}</TableHead>
                        <TableHead className="hidden md:table-cell">
                          {tInventory("movementUser")}
                        </TableHead>
                        <TableHead className="hidden md:table-cell">
                          {tInventory("movementNote")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleItems.map((movement) => (
                        <TableRow key={movement.id}>
                          <TableCell className="text-xs text-muted-foreground">
                            {formatDateTime(movement.createdAt, locale)}
                          </TableCell>
                          <TableCell>
                            <Badge variant={movementBadgeVariant(movement.type)}>
                              {movementTypeLabel(movement.type)}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-medium">
                            {movement.qtyDelta > 0 ? "+" : ""}
                            {formatNumber(movement.qtyDelta, locale)}
                          </TableCell>
                          <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                            {movement.createdBy?.name ??
                              movement.createdBy?.email ??
                              tCommon("notAvailable")}
                          </TableCell>
                          <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                            {formatMovementNote(tInventory, movement.note) ||
                              tCommon("notAvailable")}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              renderMobile={(movement) => (
                <div className="rounded-md border border-border bg-card p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(movement.createdAt, locale)}
                      </p>
                      <div className="mt-1">
                        <Badge variant={movementBadgeVariant(movement.type)}>
                          {movementTypeLabel(movement.type)}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-sm font-semibold text-foreground">
                      {movement.qtyDelta > 0 ? "+" : ""}
                      {formatNumber(movement.qtyDelta, locale)}
                    </p>
                  </div>
                  <div className="mt-2 grid gap-2 text-xs text-muted-foreground">
                    <div>
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80">
                        {tInventory("movementUser")}
                      </p>
                      <p className="text-foreground/90">
                        {movement.createdBy?.name ??
                          movement.createdBy?.email ??
                          tCommon("notAvailable")}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80">
                        {tInventory("movementNote")}
                      </p>
                      <p className="text-foreground/90">
                        {formatMovementNote(tInventory, movement.note) || tCommon("notAvailable")}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            />
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <EmptyIcon className="h-4 w-4" aria-hidden />
              {tInventory("noMovements")}
            </div>
          )}
        </div>
      </Modal>
      <Modal
        open={labelSetupOpen}
        onOpenChange={(open) => {
          if (!open) {
            setLabelSetupOpen(false);
          }
        }}
        title={t("printSetupRequiredTitle")}
        subtitle={t("printSetupRequiredSubtitle")}
      >
        <div className="space-y-4">
          <div className="border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">{t("printSetupSelected", { count: 1 })}</p>
            <p className="mt-1">{t("printSetupBody")}</p>
          </div>
          <FormActions>
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setLabelSetupOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button asChild className="w-full sm:w-auto">
              <Link href="/settings/printing">
                <PrintIcon className="h-4 w-4" aria-hidden />
                {t("openPrintSettings")}
              </Link>
            </Button>
          </FormActions>
        </div>
      </Modal>
      <ProductStorePreparationDialog open={storePreparationOpen} onOpenChange={setStorePreparationOpen}
        addToAssortment
        productId={productId} productName={productQuery.data?.name ?? ""} productSku={productQuery.data?.sku} sourceStoreId={selectedSettingsStore?.storeId}
        onPrepared={() => { void Promise.all([productQuery.refetch(), storePricingQuery.refetch(), pricingQuery.refetch()]); }} />
      <ProductDuplicateDialog
        open={duplicateDialogOpen}
        onOpenChange={setDuplicateDialogOpen}
        productId={productId}
        productName={productQuery.data.name}
        storeId={returnStoreId || selectedSettingsStore?.storeId}
      />
      <ProductDeletionDialog open={deletionOpen} onOpenChange={setDeletionOpen} productId={productId} onDeleted={() => router.push("/products")} />
      {confirmDialog}
    </ProductEditorPage>
  );
};

export default ProductDetailPage;
