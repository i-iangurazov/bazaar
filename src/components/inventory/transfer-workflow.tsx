"use client";

import { isValidQuantity, parseQuantity, roundQuantity } from "@/lib/quantity";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { useSse } from "@/lib/useSse";
import { Modal, ModalFooter } from "@/components/ui/modal";
import {
  readTransferDraft,
  writeTransferDraft,
  removeTransferDraft,
  type TransferDraftLine,
} from "./transfer-draft-storage";
import { useTransferLineContext } from "./use-transfer-line-context";
import { useInventoryLinePresentation } from "./use-inventory-line-presentation";
import { InventoryLinePresentationNotice, InventoryProductThumbnail } from "./inventory-line-presentation";
import { inventoryProductImageUrl } from "@/lib/inventoryProductPresentation";
import { ProductStorePreparationDialog } from "@/components/products/product-store-preparation-dialog";
import { TransferAssortmentDialog } from "./transfer-assortment-dialog";
import { ProductStockCandidates } from "./product-stock-candidates";
import { Checkbox } from "@/components/ui/checkbox";

import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";
import { QueryErrorState } from "@/components/query-error-state";
import {
  BackIcon,
  CopyIcon,
  DeleteIcon,
  EmptyIcon,
  StatusDangerIcon,
  StatusSuccessIcon,
  TransferIcon,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/search-input";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { formatStoreMoney } from "@/lib/currencyDisplay";
import { formatNumber } from "@/lib/i18nFormat";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";

type TransferLine = TransferDraftLine & {
  duplicateHint?: boolean;
  unavailable?: boolean;
  destinationInAssortment?: boolean;
  destinationRequiresAssortment?: boolean;
  destinationHidden?: boolean;
  destinationCandidates?: Array<{
    id: string;
    sku: string;
    unit: string;
    onHand: number;
    inAssortment: boolean;
  }>;
};

type TransferInputViewport = "desktop" | "mobile";

const parseDecimalInput = (value: string) => Number(value.replace(",", "."));
const lineKey = (productId: string, variantId?: string | null) =>
  `${productId}:${variantId ?? "BASE"}`;
const transferInputRefKey = (key: string, viewport: TransferInputViewport) =>
  `${key}:quantity:${viewport}`;
const transferProductSearchFields: ["name"] = ["name"];

const focusInputElement = (input: HTMLInputElement | null | undefined, selectContents = false) => {
  if (!input || input.disabled || input.readOnly) {
    return;
  }
  input.focus();
  if (!selectContents) {
    return;
  }
  const selectFocusedInput = () => {
    if (document.activeElement !== input || input.disabled || input.readOnly) {
      return;
    }
    try {
      input.select();
    } catch {
      // Some mobile/browser input types may reject text selection.
    }
  };
  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(selectFocusedInput);
  } else {
    window.setTimeout(selectFocusedInput, 0);
  }
};

type InventoryTransfersPageProps = {
  editDocumentKey?: string;
  editBackHref?: string;
};

export const InventoryTransfersPage = ({
  editDocumentKey,
  editBackHref = "/inventory/movements",
}: InventoryTransfersPageProps = {}) => {
  const t = useTranslations("inventory");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const tSafety = useTranslations("inventory.transferSafety");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, status: sessionStatus } = useSession();
  const { toast } = useToast();
  const trpcUtils = trpc.useUtils();
  const canManageStock = session?.user?.role === "ADMIN" || session?.user?.role === "MANAGER";
  const isEditMode = Boolean(editDocumentKey);
  const loadedEditDocumentRef = useRef("");

  const storesQuery = trpc.stores.list.useQuery();
  type StoreRow = NonNullable<typeof storesQuery.data>[number];
  const stores: StoreRow[] = useMemo(() => storesQuery.data ?? [], [storesQuery.data]);
  const editableDocumentQuery = trpc.inventory.editableProductMovementDocument.useQuery(
    { documentKey: editDocumentKey ?? "" },
    {
      enabled: Boolean(editDocumentKey && canManageStock),
      staleTime: 0,
      retry: false,
      trpc: { abortOnUnmount: true },
    },
  );
  const editableDocument = editableDocumentQuery.data ?? null;
  const [originalTransfer, setOriginalTransfer] = useState<typeof editableDocument>(null);
  const initialFromStoreId =
    searchParams?.get("fromStoreId")?.trim() || searchParams?.get("storeId")?.trim() || "";
  const initialToStoreId = searchParams?.get("toStoreId")?.trim() || "";
  const requestedProductId = searchParams?.get("productId")?.trim() ?? "";
  const requestedVariantId = searchParams?.get("variantId")?.trim() ?? "";

  const [fromStoreId, setFromStoreId] = useState("");
  const [toStoreId, setToStoreId] = useState("");
  const [note, setNote] = useState("");
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<TransferLine[]>([]);
  const [preparingProduct, setPreparingProduct] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [connectingAssortment, setConnectingAssortment] = useState<string[] | null>(null);
  const [inventoryOnlyApproval, setInventoryOnlyApproval] = useState("");
  const [postingError, setPostingError] = useState<string | null>(null);
  const transferInputRefs = useRef(new Map<string, HTMLInputElement>());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const handledPrefillRef = useRef("");
  const postingOperationRef = useRef<{ signature: string; key: string; pending?: boolean } | null>(
    null,
  );
  const completedRef = useRef(false);
  const uncertainRef = useRef(false);
  const [postingUncertain, setPostingUncertain] = useState(false);
  const postingInFlightRef = useRef(false);
  const selectedStoresRef = useRef({ fromStoreId, toStoreId });
  selectedStoresRef.current = { fromStoreId, toStoreId };
  const loadedDraftIdentity = useRef("");
  const [draftReady, setDraftReady] = useState(isEditMode);
  const [draftNotice, setDraftNotice] = useState("");
  const [storageWarning, setStorageWarning] = useState(false);
  const [clearRequested, setClearRequested] = useState(false);
  const [cancelTransferRequested, setCancelTransferRequested] = useState(false);
  const draftIdentity = useMemo(
    () =>
      session?.user?.id && session.user.organizationId
        ? { userId: session.user.id, organizationId: session.user.organizationId }
        : null,
    [session?.user?.id, session?.user?.organizationId],
  );

  useEffect(() => {
    if (isEditMode || !draftIdentity || !canManageStock || !storesQuery.isSuccess) return;
    const identityKey = JSON.stringify(draftIdentity);
    if (loadedDraftIdentity.current === identityKey) return;
    loadedDraftIdentity.current = identityKey;
    const stored = readTransferDraft(draftIdentity);
    // Explicit deep links start their own workflow instead of restoring unrelated work.
    if (stored && !requestedProductId && !initialFromStoreId && !initialToStoreId) {
      if (
        stores.some((store) => store.id === stored.fromStoreId) &&
        stores.some((store) => store.id === stored.toStoreId)
      ) {
        setFromStoreId(stored.fromStoreId);
        setToStoreId(stored.toStoreId);
        setLines(stored.lines);
        setNote(stored.note);
        setSearch(stored.search);
        postingOperationRef.current = stored.operation;
        uncertainRef.current = Boolean(stored.operation && stored.operation.pending !== false);
        postingInFlightRef.current = uncertainRef.current;
        setPostingUncertain(uncertainRef.current);
        setDraftNotice(t("transferDraftRestored"));
      } else {
        removeTransferDraft(draftIdentity);
        setDraftNotice(t("transferDraftAccessChanged"));
      }
    }
    setDraftReady(true);
  }, [
    isEditMode,
    draftIdentity,
    canManageStock,
    storesQuery.isSuccess,
    stores,
    requestedProductId,
    initialFromStoreId,
    initialToStoreId,
    t,
  ]);

  const persistDraft = useCallback(() => {
    if (
      isEditMode ||
      !draftReady ||
      !draftIdentity ||
      completedRef.current ||
      !fromStoreId ||
      !toStoreId
    )
      return true;
    if (!lines.length && !note.trim()) {
      removeTransferDraft(draftIdentity);
      return true;
    }
    return writeTransferDraft(draftIdentity, {
      fromStoreId,
      toStoreId,
      note,
      search,
      lines,
      operation: postingOperationRef.current,
    });
  }, [isEditMode, draftReady, draftIdentity, fromStoreId, toStoreId, note, search, lines]);
  useEffect(() => {
    setStorageWarning(!persistDraft());
  }, [persistDraft]);
  useEffect(() => {
    const flush = () => {
      persistDraft();
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [persistDraft]);

  const fromStore = stores.find((store) => store.id === fromStoreId) ?? null;
  const toStore = stores.find((store) => store.id === toStoreId) ?? null;
  const enableSku = fromStore?.enableSku ?? true;
  const enableBarcode = fromStore?.enableBarcode ?? true;
  const storesAreSame = Boolean(fromStoreId && toStoreId && fromStoreId === toStoreId);
  const canSearch = Boolean(fromStoreId && toStoreId && !storesAreSame && canManageStock);
  const presentation = useInventoryLinePresentation(
    { storeId: fromStoreId, productIds: lines.map((line) => line.productId), documentKey: editDocumentKey },
    Boolean(canManageStock && fromStoreId && lines.length),
  );
  const { refetch: refetchPresentation } = presentation;
  const formatMoney = useCallback(
    (value: number) => formatStoreMoney(value, locale, fromStore),
    [fromStore, locale],
  );

  const debouncedSearch = useDebouncedValue(search.trim());
  const searchPending = debouncedSearch !== search.trim();
  const searchQuery = trpc.inventory.searchProducts.useQuery(
    {
      storeId: fromStoreId,
      search: debouncedSearch || undefined,
      searchFields: transferProductSearchFields,
      limit: 100,
    },
    {
      enabled: canSearch,
      keepPreviousData: false,
      staleTime: 0,
      refetchOnWindowFocus: "always",
    },
  );
  type SearchResult = NonNullable<typeof searchQuery.data>[number];
  const selectedLineIds = useMemo(
    () => lines.map(({ productId, variantId }) => ({ productId, variantId })),
    [lines],
  );
  const lineContextQuery = useTransferLineContext(
    { fromStoreId, toStoreId, lines: selectedLineIds },
    draftReady && canSearch && selectedLineIds.length > 0,
  );
  const lineContextByKey = useMemo(
    () => new Map(lineContextQuery.data?.map((item) => [item.key, item]) ?? []),
    [lineContextQuery.data],
  );
  useEffect(() => {
    if (!lineContextQuery.data || isEditMode) return;
    const contexts = new Map(lineContextQuery.data.map((item) => [item.key, item]));
    setLines((current) => {
      const next = current.map((line) => {
        const context = contexts.get(line.key);
        if (!context) return line;
        if (!context.available) return { ...line, unavailable: true };
        return {
          ...line,
          unavailable: false,
          sourceStock: context.sourceStock,
          destinationStock: context.destinationStock,
          productName: context.productName,
          variantName: context.variantName,
          quantityPrecision: context.quantityPrecision,
          destinationInAssortment: context.destinationInAssortment,
          destinationRequiresAssortment: context.destinationRequiresAssortment,
          destinationHidden: context.destinationHidden,
          destinationCandidates: context.destinationCandidates,
          unitCostKgs: context.unitCostKgs,
        };
      });
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  }, [lineContextQuery.data, isEditMode]);
  const { refetch: refetchLineContext } = lineContextQuery;
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshTransferData = useCallback(() => {
    clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      void trpcUtils.inventory.searchProducts.invalidate();
      refetchLineContext();
      refetchPresentation();
    }, 150);
  }, [trpcUtils, refetchLineContext, refetchPresentation]);
  useEffect(() => () => clearTimeout(refreshTimerRef.current), []);
  useSse({
    "products.updated": refreshTransferData,
    "assortment.updated": refreshTransferData,
    "inventory.updated": refreshTransferData,
  });

  useEffect(() => {
    if (!stores.length || isEditMode || !draftReady) {
      return;
    }
    if (!fromStoreId) {
      const queryStore = stores.find((store) => store.id === initialFromStoreId);
      setFromStoreId(initialFromStoreId ? (queryStore?.id ?? "") : (stores[0]?.id ?? ""));
    }
    if (!toStoreId) {
      const queryStore = stores.find((store) => store.id === initialToStoreId);
      const fallbackStore = stores.find(
        (store) => store.id !== (initialFromStoreId || stores[0]?.id),
      );
      setToStoreId(initialToStoreId ? (queryStore?.id ?? "") : (fallbackStore?.id ?? ""));
    }
  }, [
    fromStoreId,
    initialFromStoreId,
    initialToStoreId,
    isEditMode,
    stores,
    toStoreId,
    draftReady,
  ]);

  useEffect(() => {
    if (
      !editableDocument ||
      !editDocumentKey ||
      loadedEditDocumentRef.current === editDocumentKey
    ) {
      return;
    }
    loadedEditDocumentRef.current = editDocumentKey;
    setOriginalTransfer(editableDocument);
    setFromStoreId(editableDocument.sourceStoreId ?? editableDocument.storeId);
    setToStoreId(editableDocument.destinationStoreId ?? "");
    setNote(editableDocument.notes ?? "");
    setSearch("");
    setLines(
      editableDocument.lines.map((line) => ({
        key: lineKey(line.productId, line.variantId),
        productId: line.productId,
        variantId: line.variantId,
        productName: line.productName,
        variantName: line.variantName,
        sku: "",
        barcode: null,
        imageUrl: null,
        unitLabel: t("unit"),
        sourceStock: 0,
        destinationStock: 0,
        unitCostKgs: line.unitCostKgs,
        quantityInput: String(line.quantity),
      })),
    );
  }, [editDocumentKey, editableDocument, t]);

  const getPreviewUrl = useCallback((result: SearchResult) => {
    return inventoryProductImageUrl(result.product);
  }, []);

  const getDisplayName = (result: SearchResult) =>
    result.variant?.name ? `${result.product.name} • ${result.variant.name}` : result.product.name;

  const getBaseUnitLabel = useCallback(
    (result: SearchResult) => {
      const unit = result.product.baseUnit;
      if (!unit) {
        return t("unit");
      }
      if (locale === "kg") {
        return unit.labelKg || unit.code;
      }
      if (locale === "ru") {
        return unit.labelRu || unit.code;
      }
      return unit.code || unit.labelRu || t("unit");
    },
    [locale, t],
  );

  const setTransferInputRef = (
    key: string,
    viewport: TransferInputViewport,
    node: HTMLInputElement | null,
  ) => {
    const refKey = transferInputRefKey(key, viewport);
    if (node) {
      transferInputRefs.current.set(refKey, node);
    } else {
      transferInputRefs.current.delete(refKey);
    }
  };

  const focusTransferQuantity = useCallback(
    (key: string, viewport?: TransferInputViewport, options?: { selectContents?: boolean }) => {
      window.setTimeout(() => {
        const viewportKey =
          viewport ?? (window.matchMedia("(min-width: 1024px)").matches ? "desktop" : "mobile");
        const input =
          transferInputRefs.current.get(transferInputRefKey(key, viewportKey)) ??
          transferInputRefs.current.get(transferInputRefKey(key, "desktop")) ??
          transferInputRefs.current.get(transferInputRefKey(key, "mobile"));
        focusInputElement(input, options?.selectContents ?? false);
      }, 0);
    },
    [],
  );

  const clearDuplicateHint = useCallback((key: string) => {
    window.setTimeout(() => {
      setLines((current) =>
        current.map((line) => (line.key === key ? { ...line, duplicateHint: false } : line)),
      );
    }, 1800);
  }, []);

  const handleFromStoreChange = (nextStoreId: string) => {
    if (postingInFlightRef.current || nextStoreId === fromStoreId) {
      return;
    }
    setFromStoreId(nextStoreId);
    if (postingInFlightRef.current || nextStoreId === toStoreId) {
      setToStoreId(stores.find((store) => store.id !== nextStoreId)?.id ?? "");
    }
    setSearch("");
  };

  const handleToStoreChange = (nextStoreId: string) => {
    if (nextStoreId === toStoreId) {
      return;
    }
    setToStoreId(nextStoreId);
  };

  const addSearchResult = useCallback(
    async (
      result: SearchResult,
      mode: "manual" | "scan",
      options?: { selectQuantity?: boolean },
    ) => {
      if (postingInFlightRef.current) return;
      if (!toStoreId) {
        toast({ variant: "error", description: t("transferValidationNoDestinationStore") });
        return;
      }
      if (fromStoreId === toStoreId) {
        toast({ variant: "error", description: t("transferValidationSameStore") });
        return;
      }

      const key = lineKey(result.product.id, result.snapshot.variantId);
      let destinationStock = 0;
      try {
        const destinationResults = await trpcUtils.inventory.searchProducts.fetch({
          storeId: toStoreId,
          productId: result.product.id,
          limit: 100,
        });
        const destination = destinationResults.find(
          (item) => lineKey(item.product.id, item.snapshot.variantId) === key,
        );
        destinationStock = destination?.snapshot.onHand ?? 0;
        if (
          selectedStoresRef.current.fromStoreId !== fromStoreId ||
          selectedStoresRef.current.toStoreId !== toStoreId ||
          postingInFlightRef.current
        )
          return;
      } catch (error) {
        toast({
          variant: "error",
          description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
        });
        return;
      }
      setLines((current) => {
        const existing = current.find((line) => line.key === key);
        if (existing) {
          return current.map((line) => {
            if (line.key !== key) {
              return line;
            }
            const currentQty = parseDecimalInput(line.quantityInput);
            const nextQty =
              mode === "scan" && isValidQuantity(currentQty) && currentQty > 0
                ? currentQty + 1
                : currentQty;
            return {
              ...line,
              quantityInput: Number.isFinite(nextQty) ? String(nextQty) : line.quantityInput,
              duplicateHint: true,
            };
          });
        }
        return [
          ...current,
          {
            key,
            productId: result.product.id,
            variantId: result.snapshot.variantId ?? null,
            productName: result.product.name,
            variantName: result.variant?.name ?? null,
            sku: enableSku ? result.product.sku : "",
            barcode: enableBarcode ? result.primaryBarcode : null,
            imageUrl: getPreviewUrl(result),
            unitLabel: getBaseUnitLabel(result),
            quantityPrecision: result.product.baseUnit.quantityPrecision,
            sourceStock: result.snapshot.onHand,
            destinationStock,
            unitCostKgs: result.unitCostKgs,
            quantityInput: "1",
          },
        ];
      });
      focusTransferQuantity(key, undefined, { selectContents: options?.selectQuantity ?? false });
      clearDuplicateHint(key);
    },
    [
      clearDuplicateHint,
      enableBarcode,
      enableSku,
      focusTransferQuantity,
      fromStoreId,
      getBaseUnitLabel,
      getPreviewUrl,
      t,
      tErrors,
      toStoreId,
      toast,
      trpcUtils.inventory.searchProducts,
    ],
  );

  useEffect(() => {
    if (!requestedProductId || !fromStoreId || !toStoreId || !canSearch) {
      return;
    }
    const handledKey = `${fromStoreId}:${toStoreId}:${requestedProductId}:${requestedVariantId}`;
    if (handledPrefillRef.current === handledKey) {
      return;
    }
    handledPrefillRef.current = handledKey;

    const prefillLine = async () => {
      try {
        const results = await trpcUtils.inventory.searchProducts.fetch({
          storeId: fromStoreId,
          productId: requestedProductId,
          limit: 100,
        });
        const result =
          results.find(
            (item) =>
              item.product.id === requestedProductId &&
              (item.snapshot.variantId ?? "") === requestedVariantId,
          ) ??
          results.find((item) => item.product.id === requestedProductId) ??
          results[0];
        if (result) {
          await addSearchResult(result, "manual", { selectQuantity: true });
        }
      } catch (error) {
        toast({
          variant: "error",
          description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
        });
      }
    };

    void prefillLine();
  }, [
    addSearchResult,
    canSearch,
    fromStoreId,
    requestedProductId,
    requestedVariantId,
    tErrors,
    toStoreId,
    toast,
    trpcUtils.inventory.searchProducts,
  ]);

  const handleSearchSubmit = async () => {
    if (!canSearch || !search.trim()) {
      return;
    }
    try {
      const results = await trpcUtils.inventory.searchProducts.fetch({
        storeId: fromStoreId,
        search: search.trim(),
        searchFields: transferProductSearchFields,
        limit: 100,
      });
      if (!results.length) {
        toast({ variant: "error", description: t("transferProductUnavailableSource") });
      }
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") {
      return;
    }
    event.preventDefault();
    void handleSearchSubmit();
  };

  const handleQuantityKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    key: string,
    viewport: TransferInputViewport,
  ) => {
    if (event.key !== "Enter") {
      return;
    }
    event.preventDefault();
    const currentRow = event.currentTarget.closest("[data-transfer-line-row]");
    const nextRow = event.shiftKey
      ? currentRow?.previousElementSibling
      : currentRow?.nextElementSibling;
    const nextInput = nextRow?.querySelector<HTMLInputElement>(
      'input[data-transfer-input="quantity"]',
    );
    if (nextInput) {
      window.setTimeout(() => focusInputElement(nextInput, true), 0);
      return;
    }

    const currentIndex = lines.findIndex((line) => line.key === key);
    if (currentIndex === -1) {
      return;
    }
    const nextLine = lines[currentIndex + (event.shiftKey ? -1 : 1)];
    if (nextLine) {
      focusTransferQuantity(nextLine.key, viewport, { selectContents: true });
    }
  };

  const updateLine = (key: string, patch: Partial<TransferLine>) => {
    if (postingInFlightRef.current) return;
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const removeLine = (key: string) => {
    if (postingInFlightRef.current) return;
    setLines((current) => current.filter((line) => line.key !== key));
  };

  const originalQuantityByKey = useMemo(() => {
    const quantities = new Map<string, number>();
    for (const line of originalTransfer?.lines ?? []) {
      const key = lineKey(line.productId, line.variantId);
      quantities.set(key, (quantities.get(key) ?? 0) + line.quantity);
    }
    return quantities;
  }, [originalTransfer]);
  const originalSource = originalTransfer?.sourceStoreId ?? originalTransfer?.storeId;
  const originalDestination = originalTransfer?.destinationStoreId;
  const lineMetrics = useMemo(
    () =>
      lines.map((line) => {
        const quantity = parseDecimalInput(line.quantityInput);
        const context = lineContextByKey.get(line.key);
        const precision = context?.available ? context.quantityPrecision : line.quantityPrecision;
        const removing = isEditMode && quantity === 0 && parseQuantity(line.quantityInput) === 0;
        const quantityValid =
          isValidQuantity(quantity, precision ?? 3) && (quantity > 0 || removing);
        const lineTotal =
          quantityValid && typeof line.unitCostKgs === "number"
            ? quantity * line.unitCostKgs
            : null;
        const originalQuantity = originalQuantityByKey.get(line.key) ?? 0;
        // Live balances already include the posted transfer. Reverse its effect
        // at each selected store before applying the edited quantity.
        const projectStock = (stock: number | null, storeId: string, change: number) =>
          stock === null || !quantityValid
            ? stock
            : roundQuantity(
                stock + change +
                (storeId === originalSource ? originalQuantity : 0) -
                (storeId === originalDestination ? originalQuantity : 0),
              );
        const sourceStock = context?.available ? context.sourceStock : isEditMode ? null : line.sourceStock;
        const destinationStock = context?.available ? context.destinationStock : isEditMode ? null : line.destinationStock;
        const sourceAfter = projectStock(sourceStock, fromStoreId, -quantity);
        const destinationAfter = projectStock(destinationStock, toStoreId, quantity);
        const shortfall = fromStore?.allowNegativeStock === false &&
          sourceStock !== null && sourceAfter !== null && sourceAfter < Math.min(sourceStock, 0)
          ? { store: fromStore.name, quantity: -sourceAfter }
          : toStore?.allowNegativeStock === false &&
            destinationStock !== null && destinationAfter !== null && destinationAfter < Math.min(destinationStock, 0)
            ? { store: toStore.name, quantity: -destinationAfter }
            : null;
        return {
          key: line.key,
          quantity,
          quantityValid,
          removing,
          sourceStock,
          destinationStock,
          sourceAfter,
          destinationAfter,
          shortfall,
          unit: context?.available ? context.unit : undefined,
          availableQuantity: !isEditMode && sourceStock !== null && sourceStock > 0 &&
            isValidQuantity(sourceStock, precision ?? 3) ? sourceStock : null,
          lineTotal,
        };
      }),
    [
      lines, isEditMode, lineContextByKey, originalQuantityByKey,
      originalSource, originalDestination, fromStoreId, toStoreId, fromStore, toStore,
    ],
  );
  const metricByKey = useMemo(
    () => new Map(lineMetrics.map((metric) => [metric.key, metric])),
    [lineMetrics],
  );
  const invalidQuantity = lineMetrics.some((metric) => !metric.quantityValid);
  const hasStockShortage = lineMetrics.some((metric) => metric.shortfall);
  const retainedLines = lines.filter((line) => !metricByKey.get(line.key)?.removing);
  const cancellationRevision =
    loadedEditDocumentRef.current === editDocumentKey &&
    originalTransfer &&
    "revision" in originalTransfer &&
    originalQuantityByKey.size > 0 &&
    retainedLines.length === 0
      ? originalTransfer.revision
      : undefined;
  const isCancelingTransfer = Boolean(cancellationRevision);
  const showStockProjection =
    !isCancelingTransfer || (fromStoreId === originalSource && toStoreId === originalDestination);
  const summarySourceStore = isCancelingTransfer
    ? stores.find((store) => store.id === originalSource)
    : fromStore;
  const summaryDestinationStore = isCancelingTransfer
    ? stores.find((store) => store.id === originalDestination)
    : toStore;
  const lineUnavailable = (line: TransferLine) =>
    line.unavailable || lineContextByKey.get(line.key)?.available === false;
  const restrictedProductIds = [
    ...new Set(lines.filter((l) => l.destinationRequiresAssortment).map((l) => l.productId)),
  ];
  // Approval is tied to the actual destination, lines, quantities and reviewed availability.
  const availabilitySignature = JSON.stringify([
    fromStoreId,
    toStoreId,
    lines.map((l) => [
      l.key,
      l.quantityInput,
      l.destinationRequiresAssortment,
      l.destinationHidden,
    ]),
  ]);
  const inventoryOnlyApproved = inventoryOnlyApproval === availabilitySignature;
  const canConfigureAssortment = Boolean(
    session?.user?.role === "ADMIN" || session?.user?.isOrgOwner,
  );
  const hasTotalCost =
    isCancelingTransfer || retainedLines.some((line) => typeof line.unitCostKgs === "number");
  const summary = useMemo(
    () => ({
      products: retainedLines.length,
      totalQuantity: lineMetrics.reduce(
        (sum, metric) => sum + (metric.quantityValid ? metric.quantity : 0),
        0,
      ),
      totalCost: hasTotalCost
        ? lineMetrics.reduce((sum, metric) => sum + (metric.lineTotal ?? 0), 0)
        : null,
    }),
    [hasTotalCost, lineMetrics, retainedLines.length],
  );
  const firstUnit = metricByKey.get(retainedLines[0]?.key ?? "")?.unit;
  const summaryUnit = firstUnit && retainedLines.every((line) => metricByKey.get(line.key)?.unit === firstUnit)
    ? firstUnit
    : undefined;
  const validationMessage = isCancelingTransfer
    ? ""
    : !fromStoreId
      ? t("transferValidationNoSourceStore")
      : !toStoreId
        ? t("transferValidationNoDestinationStore")
        : storesAreSame
          ? t("transferValidationSameStore")
          : !retainedLines.length
            ? t("transferValidationNoProducts")
            : lineContextQuery.isError
              ? t("transferCheckFailed")
              : !lineContextQuery.data || lineContextQuery.isFetching
                ? t("transferCheckingLines")
                : retainedLines.some(lineUnavailable)
                  ? t("transferUnavailableLine")
                  : invalidQuantity
                    ? t(isEditMode ? "transferEditInvalidQuantity" : "transferValidationInvalidQuantity")
                    : hasStockShortage
                      ? t("transferStockBlocked")
                      : !isEditMode && restrictedProductIds.length > 0 && !inventoryOnlyApproved
                      ? tSafety("approvalRequired")
                      : "";
  const transferStatusMessage =
    validationMessage ||
    t(isCancelingTransfer ? "transferCancelPostedHint" : "transferValidationReady");
  const transferStatusNeedsAttention = Boolean(validationMessage || isCancelingTransfer);

  const finishPostedTransfer = async (transferId: string) => {
    postingInFlightRef.current = false;
    uncertainRef.current = false;
    setPostingUncertain(false);
    completedRef.current = true;
    if (draftIdentity) removeTransferDraft(draftIdentity);
    setPostingError(null);
    await trpcUtils.products.invalidate();
    await trpcUtils.inventory.list.invalidate();
    await trpcUtils.inventory.searchProducts.invalidate();
    await trpcUtils.inventory.productMovements.invalidate();
    await trpcUtils.inventory.productMovementDocument.invalidate();
    toast({ variant: "success", description: t("transferSuccess") });
    router.push(`/inventory/movements/${encodeURIComponent(`TRANSFER:TRANSFER:${transferId}`)}`);
  };
  const formatStockRejection = (details: Record<string, unknown> | undefined) => {
    if (!details || typeof details.onHand !== "number" || typeof details.quantity !== "number") {
      return tErrors("insufficientTransferStock");
    }
    const line = lines.find((item) => item.productId === details.productId && item.variantId === details.variantId);
    const store = stores.find((item) => item.id === details.storeId);
    if (!line || !store) return tErrors("insufficientTransferStock");
    return t("transferStockConflict", {
      product: line.variantName ? `${line.productName} · ${line.variantName}` : line.productName,
      store: store.name,
      available: formatNumber(Math.max(details.onHand, 0), locale),
      required: formatNumber(details.quantity, locale),
    });
  };
  const transferMutation = trpc.inventory.transfer.useMutation({
    onSuccess: (result) => finishPostedTransfer(result.transferId),
    onError: (error) => {
      const unknown =
        uncertainRef.current || !error.data || error.data.code === "INTERNAL_SERVER_ERROR";
      uncertainRef.current = unknown;
      postingInFlightRef.current = unknown;
      setPostingUncertain(unknown);
      if (postingOperationRef.current) postingOperationRef.current.pending = unknown;
      persistDraft();
      setPostingError(unknown ? t("transferPostFailed")
        : error.message === "insufficientTransferStock" ? formatStockRejection(error.data?.details)
        : translateError(tErrors, error));
      if (error.message === "insufficientTransferStock") {
        void refetchLineContext();
        void storesQuery.refetch();
      }
      if (error.message === "transferDestinationNotSellable") {
        setInventoryOnlyApproval("");
        refetchLineContext();
      }
    },
  });
  const reconcileMutation = trpc.inventory.reconcileTransferAttempt.useMutation({
    onSuccess: async (result) => {
      if (result.status === "POSTED" && result.transferId)
        return finishPostedTransfer(result.transferId);
      postingInFlightRef.current = false;
      uncertainRef.current = false;
      postingOperationRef.current = null;
      setPostingUncertain(false);
      setPostingError(null);
      persistDraft();
      refreshTransferData();
      toast({ variant: "success", description: t("transferAttemptNotPosted") });
    },
    onError: (error) => {
      setPostingError(translateError(tErrors, error));
    },
  });
  const editMutation = trpc.inventory.editProductMovementDocument.useMutation({
    onSuccess: async (_result, input) => {
      setPostingError(null);
      await trpcUtils.inventory.list.invalidate();
      await trpcUtils.inventory.searchProducts.invalidate();
      await trpcUtils.inventory.productMovements.invalidate();
      await trpcUtils.inventory.productMovementDocument.invalidate();
      await trpcUtils.inventory.editableProductMovementDocument.invalidate(
        undefined,
        input.cancelTransfer ? { refetchType: "none" } : undefined,
      );
      toast({
        variant: "success",
        description: t(input.cancelTransfer ? "transferCancelPostedSuccess" : "transferEditSuccess"),
      });
      const params = new URLSearchParams({ from: "movements", returnTo: editBackHref });
      router.push(
        `/inventory/movements/${encodeURIComponent(editDocumentKey ?? "")}?${params.toString()}`,
      );
    },
    onError: (error) => {
      postingInFlightRef.current = false;
      setPostingError(
        !error.data || error.data.code === "INTERNAL_SERVER_ERROR"
          ? t("transferPostFailed")
          : error.message === "insufficientTransferStock" ? formatStockRejection(error.data.details)
          : translateError(tErrors, error),
      );
      if (error.message === "insufficientTransferStock") {
        void refetchLineContext();
        void storesQuery.refetch();
      }
    },
  });

  const submitTransfer = (confirmCancellation: boolean) => {
    // A new transfer keeps its fields locked after a lost response so it can replay the same request.
    if (
      validationMessage ||
      (isEditMode && postingInFlightRef.current) ||
      transferMutation.isLoading ||
      editMutation.isLoading ||
      isCancelingTransfer !== confirmCancellation
    ) {
      if (validationMessage) {
        toast({ variant: "error", description: validationMessage });
      }
      return;
    }
    const normalizedLines = retainedLines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      quantity: metricByKey.get(line.key)?.quantity ?? 0,
      unitCostKgs: line.unitCostKgs,
    }));
    setPostingError(null);
    // A lost response must replay the same operation, even after the button is enabled again.
    const signature = JSON.stringify({
      editDocumentKey: editDocumentKey ?? null,
      fromStoreId: isCancelingTransfer ? originalSource : fromStoreId,
      toStoreId: isCancelingTransfer ? originalDestination : toStoreId,
      note: note.trim() || null,
      ...(cancellationRevision
        ? { cancelTransfer: true, expectedRevision: cancellationRevision }
        : {}),
      ...(!isEditMode
        ? { destinationAssortment: inventoryOnlyApproved ? "INVENTORY_ONLY" : "REQUIRE_SALE" }
        : {}),
      lines: isEditMode
        ? normalizedLines
        : normalizedLines.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            qty: line.quantity,
          })),
    });
    if (postingOperationRef.current?.signature !== signature) {
      postingOperationRef.current = { signature, key: crypto.randomUUID() };
    }
    postingOperationRef.current.pending = true;
    const idempotencyKey = postingOperationRef.current.key;
    setStorageWarning(!persistDraft());
    postingInFlightRef.current = true;

    if (isEditMode && editDocumentKey) {
      editMutation.mutate({
        documentKey: editDocumentKey,
        ...(cancellationRevision
          ? { cancelTransfer: true, expectedRevision: cancellationRevision }
          : { sourceStoreId: fromStoreId, destinationStoreId: toStoreId }),
        notes: note.trim() || undefined,
        reason: isCancelingTransfer
          ? t("transferCancelPostedReason")
          : note.trim() || t("transferEditReason"),
        lines: normalizedLines,
        idempotencyKey,
      });
      return;
    }

    transferMutation.mutate({
      fromStoreId,
      toStoreId,
      note: note.trim() || undefined,
      destinationAssortment: inventoryOnlyApproved ? "INVENTORY_ONLY" : "REQUIRE_SALE",
      lines: normalizedLines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        qty: line.quantity,
      })),
      idempotencyKey,
    });
  };
  const handlePost = () => {
    if (isCancelingTransfer) {
      if (!postingInFlightRef.current) setCancelTransferRequested(true);
      return;
    }
    submitTransfer(false);
  };

  const formatOptionalMoney = (value: number | null) =>
    typeof value === "number" ? formatMoney(value) : t("transferCostNotSpecified");
  const formatStock = (value?: number | null) =>
    typeof value === "number" ? formatNumber(value, locale) : tCommon("notAvailable");
  const pageTitle = isEditMode ? t("transferEditTitle") : t("transferStock");
  const pageSubtitle = isEditMode ? t("transferEditSubtitle") : t("transferStockSubtitle");
  const backHref = isEditMode ? editBackHref : "/inventory";
  const saving =
    transferMutation.isLoading || editMutation.isLoading || reconcileMutation.isLoading;
  const fieldsLocked = saving || postingUncertain;
  const submitLabel = isEditMode ? t("saveChanges") : t("transferPost");
  const submitShortLabel = isEditMode ? t("saveChangesShort") : t("transferPostShort");

  if (
    sessionStatus === "loading" ||
    (canManageStock && !isEditMode && !draftReady && !storesQuery.isError)
  ) {
    return <PageLoading />;
  }

  if (!canManageStock) {
    return (
      <div>
        <PageHeader
          title={pageTitle}
          subtitle={pageSubtitle}
          action={
            <Button asChild variant="secondary">
              <Link href={backHref}>
                <BackIcon className="h-4 w-4" aria-hidden />
                {isEditMode ? t("backToMovements") : tCommon("back")}
              </Link>
            </Button>
          }
        />
        <div className="rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
          {t("transferPermissionDenied")}
        </div>
      </div>
    );
  }

  const needsDocument = !originalTransfer || loadedEditDocumentRef.current !== editDocumentKey;
  const needsStores = !storesQuery.data;
  const loadError = editableDocumentQuery.error ?? (needsStores ? storesQuery.error : null);
  const loadPaused =
    (needsDocument && editableDocumentQuery.isPaused) || (needsStores && storesQuery.isPaused);
  if (isEditMode && (needsDocument || needsStores || loadError)) {
    const errorCode = loadError?.data?.code;
    const terminalError =
      errorCode === "BAD_REQUEST" ||
      errorCode === "UNAUTHORIZED" ||
      errorCode === "FORBIDDEN" ||
      errorCode === "NOT_FOUND" ||
      errorCode === "CONFLICT";
    return (
      <div>
        <PageHeader
          title={pageTitle}
          subtitle={pageSubtitle}
          action={
            <Button asChild variant="secondary">
              <Link href={backHref}>
                <BackIcon className="h-4 w-4" aria-hidden />
                {t("backToMovements")}
              </Link>
            </Button>
          }
        />
        {terminalError ? (
          <div
            role="alert"
            className="rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm text-danger"
          >
            {translateError(tErrors, loadError)}
          </div>
        ) : loadError || loadPaused ? (
          <QueryErrorState
            error={loadError}
            description={loadPaused && !loadError ? tErrors("nativeOffline") : undefined}
            onRetry={() => {
              if (needsDocument || editableDocumentQuery.isError) {
                void editableDocumentQuery.refetch({ cancelRefetch: false });
              }
              if (needsStores) void storesQuery.refetch({ cancelRefetch: false });
            }}
          />
        ) : (
          <PageLoading />
        )}
      </div>
    );
  }

  return (
    <div className="overflow-x-hidden pb-[15rem] md:pb-0">
      <PageHeader
        title={pageTitle}
        subtitle={pageSubtitle}
        action={
          <Button asChild variant="secondary">
            <Link href={backHref}>
              <BackIcon className="h-4 w-4" aria-hidden />
              {isEditMode ? t("backToMovements") : tCommon("back")}
            </Link>
          </Button>
        }
        actionClassName="hidden md:flex"
      />

      {!isEditMode && postingUncertain ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm"
        >
          <p>{t("transferPendingLocked")}</p>
          <Button
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => {
              if (postingOperationRef.current)
                reconcileMutation.mutate({
                  fromStoreId,
                  toStoreId,
                  idempotencyKey: postingOperationRef.current.key,
                });
            }}
          >
            {reconcileMutation.isLoading ? tCommon("loading") : t("transferCheckAttempt")}
          </Button>
        </div>
      ) : null}
      {!isEditMode && (lines.length > 0 || draftNotice || storageWarning) ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 p-3 text-sm">
          <p role="status" className={storageWarning ? "text-warning" : "text-muted-foreground"}>
            {storageWarning ? t("transferDraftSaveFailed") : draftNotice || t("transferDraftSaved")}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={fieldsLocked}
            onClick={() => setClearRequested(true)}
          >
            <DeleteIcon className="h-4 w-4" aria-hidden />
            {t("transferClearDraft")}
          </Button>
        </div>
      ) : null}
      {!isCancelingTransfer && lineContextQuery.isError ? (
        <div role="alert" className="mb-4 rounded-md border border-danger/30 p-3 text-sm">
          {t("transferCheckFailed")}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => lineContextQuery.refetch()}
          >
            {tCommon("tryAgain")}
          </Button>
        </div>
      ) : null}
      {!isEditMode && restrictedProductIds.length > 0 ? (
        <div
          className="mb-4 space-y-3 rounded-md border border-warning/30 bg-warning/5 p-3 text-sm"
          data-transfer-assortment-warning
        >
          <p>
            {tSafety("restrictedSummary", {
              count: restrictedProductIds.length,
              store: toStore?.name ?? "",
            })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {canConfigureAssortment ? (
              <Button
                type="button"
                variant="secondary"
                disabled={fieldsLocked || lineContextQuery.isFetching}
                onClick={() => setConnectingAssortment([...restrictedProductIds])}
              >
                {tSafety("connectTitle")}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">{tSafety("adminRequired")}</p>
            )}
            <Label className="flex items-start gap-2">
              <Checkbox
                checked={inventoryOnlyApproved}
                disabled={fieldsLocked || lineContextQuery.isFetching}
                onCheckedChange={(checked) =>
                  setInventoryOnlyApproval(checked ? availabilitySignature : "")
                }
              />
              <span>{tSafety("inventoryOnly")}</span>
            </Label>
          </div>
        </div>
      ) : null}
      {connectingAssortment && toStoreId ? (
        <TransferAssortmentDialog
          open
          onOpenChange={(open) => {
            if (!open) setConnectingAssortment(null);
          }}
          storeId={toStoreId}
          fromStoreId={fromStoreId}
          productIds={connectingAssortment}
          lines={lines
            .filter((line) => connectingAssortment.includes(line.productId))
            .map((line) => ({ productId: line.productId, variantId: line.variantId }))}
          onApplied={() => {
            setInventoryOnlyApproval("");
            refreshTransferData();
          }}
        />
      ) : null}
      {preparingProduct && fromStoreId && toStoreId ? (
        <ProductStorePreparationDialog
          open
          onOpenChange={(open) => {
            if (!open) setPreparingProduct(null);
          }}
          productId={preparingProduct.id}
          productName={preparingProduct.name}
          sourceStoreId={fromStoreId}
          targetStoreIds={[toStoreId]}
          onPrepared={() => {
            refreshTransferData();
          }}
        />
      ) : null}
      <Modal open={clearRequested} onOpenChange={setClearRequested} title={t("transferClearDraft")}>
        <p className="text-sm text-muted-foreground">{t("transferClearDraftConfirm")}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setClearRequested(false)}>
            {tCommon("cancel")}
          </Button>
          <Button
            onClick={() => {
              setLines([]);
              setNote("");
              setSearch("");
              setDraftNotice("");
              postingOperationRef.current = null;
              if (draftIdentity) removeTransferDraft(draftIdentity);
              setClearRequested(false);
            }}
          >
            {t("transferClearDraft")}
          </Button>
        </div>
      </Modal>
      <Modal
        open={cancelTransferRequested}
        onOpenChange={setCancelTransferRequested}
        title={t("transferCancelPostedTitle")}
        subtitle={t("transferCancelPostedDescription")}
      >
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div className="min-w-0">
            <dt className="text-muted-foreground">{t("transferSourceStore")}</dt>
            <dd className="break-words font-medium">
              {summarySourceStore?.name ?? tCommon("notAvailable")}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{t("transferDestinationStore")}</dt>
            <dd className="break-words font-medium">
              {summaryDestinationStore?.name ?? tCommon("notAvailable")}
            </dd>
          </div>
        </dl>
        <ModalFooter className="mt-4">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setCancelTransferRequested(false)}
          >
            {tCommon("back")}
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={!isCancelingTransfer || saving}
            onClick={() => {
              setCancelTransferRequested(false);
              submitTransfer(true);
            }}
          >
            {t("transferCancelPostedSubmit")}
          </Button>
        </ModalFooter>
      </Modal>
      <div className="space-y-6">
        <section className="bazaar-doc-surface min-w-0 p-4">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-foreground">{t("transferDetailsTitle")}</h3>
            <Button asChild variant="ghost" size="sm" className="shrink-0 md:hidden">
              <Link href={backHref} title={isEditMode ? t("backToMovements") : undefined}>
                <BackIcon className="h-4 w-4" aria-hidden />
                {tCommon("back")}
              </Link>
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="transfer-source">{t("transferSourceStore")}</Label>
              <Select
                disabled={fieldsLocked}
                value={fromStoreId}
                onValueChange={handleFromStoreChange}
              >
                <SelectTrigger id="transfer-source">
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
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="transfer-destination">{t("transferDestinationStore")}</Label>
              <Select disabled={fieldsLocked} value={toStoreId} onValueChange={handleToStoreChange}>
                <SelectTrigger id="transfer-destination">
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
            </div>
            <div className="min-w-0 space-y-2 lg:col-span-2">
              <Label htmlFor="transfer-note">{t("transferNote")}</Label>
              <Textarea
                id="transfer-note"
                disabled={fieldsLocked}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder={t("notePlaceholder")}
                rows={3}
              />
            </div>
          </div>
        </section>

        <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section className="bazaar-doc-surface min-w-0 p-4">
            <div className="mb-4 flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <h3 className="text-base font-semibold text-foreground">
                {t("transferSearchTitle")}
              </h3>
              {fromStore && toStore ? (
                <Badge variant={storesAreSame ? "warning" : "muted"} className="min-w-0 max-w-full">
                  <span className="min-w-0 truncate">
                    {fromStore.name} → {toStore.name}
                  </span>
                </Badge>
              ) : null}
            </div>
            <div className="relative">
              <SearchInput
                ref={searchInputRef}
                value={search}
                onValueChange={setSearch}
                onKeyDown={handleSearchKeyDown}
                placeholder={t("transferSearchPlaceholderShort")}
                aria-label={t("transferSearchPlaceholderShort")}
                disabled={!canSearch || fieldsLocked}
              />
            </div>
            <div className="bazaar-doc-search-list">
              {searchPending || searchQuery.isFetching ? (
                <div className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
                  <Spinner className="h-4 w-4" />
                  {tCommon("loading")}
                </div>
              ) : (searchQuery.data ?? []).length ? (
                (searchQuery.data ?? []).map((result) => {
                  const key = lineKey(result.product.id, result.snapshot.variantId);
                  const added = lines.some((line) => line.key === key);
                  return (
                    <div key={key} className="bazaar-doc-search-row">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-sm disabled:cursor-wait disabled:opacity-60"
                        onClick={() => void addSearchResult(result, "manual")}
                        disabled={!canSearch || fieldsLocked}
                      >
                        <InventoryProductThumbnail imageUrl={getPreviewUrl(result)} className="bazaar-doc-thumb" />
                        <span className="min-w-0 flex-1">
                          <span className="block whitespace-normal break-words font-medium leading-snug text-foreground">
                            {getDisplayName(result)}
                          </span>
                          <span className="block whitespace-normal break-words text-xs leading-snug text-muted-foreground">
                            {[
                              enableSku ? result.product.sku : "",
                              enableBarcode ? result.primaryBarcode : "",
                            ]
                              .filter(Boolean)
                              .join(" • ") || tCommon("notAvailable")}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {t("transferSourceStock")}:{" "}
                            {formatNumber(result.snapshot.onHand, locale)}
                            {result.unitCostKgs !== null
                              ? ` • ${t("unitCost")}: ${formatMoney(result.unitCostKgs)}`
                              : ""}
                          </span>
                        </span>
                        {added ? <Badge variant="success">{t("transferAdded")}</Badge> : null}
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="px-3 py-3 text-sm text-muted-foreground">
                  {canSearch
                    ? t("productSearchEmpty")
                    : validationMessage || t("transferEmptyState")}
                </div>
              )}
            </div>
          </section>

          <section className="bazaar-doc-surface min-w-0 p-4">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-foreground">{t("transferTableTitle")}</h3>
              <Badge
                variant={transferStatusNeedsAttention ? "warning" : "success"}
                className="h-auto max-w-full whitespace-normal break-words py-1 text-left leading-4"
              >
                {transferStatusMessage}
              </Badge>
            </div>

            {lines.length ? (
              <div className="space-y-3 overflow-x-auto">
                <InventoryLinePresentationNotice isError={presentation.isError} onRetry={presentation.refetch} />
                <div className="hidden px-3 text-[11px] font-medium text-muted-foreground [overflow-wrap:anywhere] lg:grid lg:min-w-[40rem] lg:grid-cols-[minmax(0,1fr)_3.75rem_4rem_4rem_4.25rem_4.25rem_2rem] lg:gap-1.5">
                  <span>{tCommon("product")}</span>
                  <span>
                    <abbr title={t("transferQty")} className="no-underline">{t("transferQtyShort")}</abbr>
                  </span>
                  <span>{t("transferSourceAfter")}</span>
                  <span>{t("transferDestinationAfter")}</span>
                  <span>
                    <abbr title={t("unitCost")} className="no-underline">{t("transferUnitCostShort")}</abbr>
                  </span>
                  <span>{t("receivingLineTotal")}</span>
                  <span />
                </div>
                {lines.map((line, index) => {
                  const details = presentation.getPresentation(line);
                  const metric = metricByKey.get(line.key);
                  const stockMetric = showStockProjection ? metric : undefined;
                  const lineNumber = index + 1;
                  const shortfall = stockMetric?.shortfall;
                  const availableQuantity = stockMetric?.availableQuantity;
                  const shortfallId = `transfer-stock-shortfall-${lineNumber}`;
                  const formatLineQuantity = (value: number) =>
                    [formatStock(value), stockMetric?.unit].filter(Boolean).join(" ");
                  return (
                    <div
                      key={line.key}
                      data-transfer-line-row
                      className="bazaar-doc-line-row grid grid-cols-3 gap-3 lg:min-w-[40rem] lg:grid-cols-[minmax(0,1fr)_3.75rem_4rem_4rem_4.25rem_4.25rem_2rem] lg:items-center lg:gap-1.5"
                    >
                      <div className="col-span-3 flex min-w-0 items-center gap-2.5 lg:col-span-1">
                        <span className="bazaar-doc-line-index">{lineNumber}</span>
                        <InventoryProductThumbnail imageUrl={details.imageUrl} className="bazaar-doc-line-thumb" />
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-normal break-words text-sm font-semibold leading-snug text-foreground">
                            {line.variantName
                              ? `${line.productName} • ${line.variantName}`
                              : line.productName}
                          </p>
                          <p className="whitespace-normal break-words text-xs leading-snug text-muted-foreground">
                            {[enableSku ? details.sku : "", enableBarcode ? details.barcode : ""]
                              .filter(Boolean)
                              .join(" • ") || tCommon("notAvailable")}
                          </p>
                          <p className="whitespace-normal break-words text-xs leading-snug text-muted-foreground lg:hidden">
                            {t("transferSourceStock")}: {formatStock(stockMetric?.sourceStock)}
                            <span className="px-1 text-muted-foreground/60">·</span>
                            {t("transferDestinationStock")}:{" "}
                            {formatStock(stockMetric?.destinationStock)}
                          </p>
                          {metric?.removing && !isCancelingTransfer ? (
                            <p className="text-xs text-muted-foreground">{t("transferEditRemoveAtZero")}</p>
                          ) : null}
                          {!metric?.removing && lineUnavailable(line) ? (
                            <p className="text-xs text-danger">{t("transferUnavailableLine")}</p>
                          ) : null}
                          {!metric?.removing && line.destinationRequiresAssortment ? (
                            <p className="text-xs text-warning">
                              {tSafety(line.destinationHidden ? "hiddenHint" : "unavailableHint")}
                            </p>
                          ) : null}
                          {!metric?.removing && line.destinationCandidates?.length ? (
                            <ProductStockCandidates
                              storeId={toStoreId}
                              candidates={line.destinationCandidates}
                            />
                          ) : null}
                          {line.duplicateHint ? (
                            <p className="whitespace-normal break-words text-xs leading-snug text-warning">
                              {t("transferDuplicateHint")}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="min-w-0 space-y-1 lg:space-y-0">
                        <Label className="block text-[11px] leading-4 lg:hidden">
                          {t("transferQty")}
                        </Label>
                        <Input
                          ref={(node) => {
                            setTransferInputRef(line.key, "desktop", node);
                          }}
                          value={line.quantityInput}
                          onChange={(event) =>
                            updateLine(line.key, { quantityInput: event.target.value })
                          }
                          onKeyDown={(event) => handleQuantityKeyDown(event, line.key, "desktop")}
                          type="number"
                          inputMode="decimal"
                          min={isEditMode ? 0 : 0.001}
                          step={0.001}
                          aria-label={t("transferQty")}
                          aria-invalid={metric?.quantityValid === false || Boolean(shortfall)}
                          aria-describedby={shortfall ? shortfallId : undefined}
                          data-transfer-input="quantity"
                          disabled={fieldsLocked}
                          className={cn("h-8 px-2", (!metric?.quantityValid || shortfall) && "border-danger/60")}
                        />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] leading-4 text-muted-foreground lg:hidden">
                          {t("transferSourceAfter")}
                        </p>
                        <p
                          className={cn(
                            "flex min-h-8 items-center text-sm font-semibold [overflow-wrap:anywhere]",
                            (stockMetric?.sourceAfter ?? 0) < 0
                              ? "text-danger"
                              : "text-foreground",
                          )}
                        >
                          {formatStock(stockMetric?.sourceAfter)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] leading-4 text-muted-foreground lg:hidden">
                          {t("transferDestinationAfter")}
                        </p>
                        <p
                          className={cn(
                            "flex min-h-8 items-center text-sm font-semibold [overflow-wrap:anywhere]",
                            (stockMetric?.destinationAfter ?? 0) < 0
                              ? "text-danger"
                              : "text-foreground",
                          )}
                        >
                          {formatStock(stockMetric?.destinationAfter)}
                        </p>
                      </div>
                      {shortfall ? (
                        <div
                          id={shortfallId}
                          role="alert"
                          className="col-span-full grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-2 rounded-md border border-danger/25 bg-danger/5 px-3 py-2 text-sm text-danger lg:order-last lg:mt-1 lg:grid-cols-[auto_minmax(0,1fr)_auto]"
                        >
                          <StatusDangerIcon className="mt-0.5 h-4 w-4" aria-hidden />
                          <div className="min-w-0">
                            <p className="font-medium">{t("transferStockShortage", { quantity: formatLineQuantity(shortfall.quantity) })}</p>
                            <p className="text-xs">{t("transferStockStorePolicy", { store: shortfall.store })}</p>
                          </div>
                          {typeof availableQuantity === "number" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="col-start-2 justify-self-start lg:col-start-3 lg:row-start-1"
                              disabled={fieldsLocked}
                              onClick={() => {
                                updateLine(line.key, { quantityInput: String(availableQuantity) });
                                focusTransferQuantity(line.key);
                              }}
                            >
                              {t("transferStockUseAvailable", { quantity: formatLineQuantity(availableQuantity) })}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="min-w-0">
                        <p className="text-[11px] leading-4 text-muted-foreground lg:hidden">
                          {t("unitCost")}
                        </p>
                        <p className="flex min-h-8 items-center text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
                          {formatOptionalMoney(line.unitCostKgs)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] leading-4 text-muted-foreground lg:hidden">
                          {t("receivingLineTotal")}
                        </p>
                        <p className="flex min-h-8 items-center text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
                          {formatOptionalMoney(metric?.lineTotal ?? null)}
                        </p>
                      </div>
                      <div className="flex items-end justify-end gap-1 lg:sticky lg:right-0 lg:z-10 lg:flex-col lg:rounded-md lg:bg-card">
                        <IconButton
                          type="button"
                          variant="ghost"
                          icon={CopyIcon}
                          label={t("transferPrepareProduct")}
                          disabled={fieldsLocked}
                          onClick={() =>
                            setPreparingProduct({ id: line.productId, name: line.productName })
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="self-start lg:h-8 lg:w-8 lg:self-center lg:justify-self-end"
                          aria-label={t("transferRemoveLine")}
                          disabled={fieldsLocked}
                          onClick={() => removeLine(line.key)}
                        >
                          <DeleteIcon className="h-4 w-4" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="bazaar-doc-empty">
                <EmptyIcon className="mx-auto mb-3 h-8 w-8" aria-hidden />
                {t(isCancelingTransfer ? "transferCancelPostedEmpty" : "transferEmptyState")}
              </div>
            )}
          </section>
        </div>

        <section className="hidden md:block">
          <div className="bazaar-doc-summary">
            {postingError ? (
              <p
                role="alert"
                className="mb-3 rounded-md border border-danger/30 bg-danger/5 p-3 text-sm text-danger"
              >
                {postingError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h3 className="text-base font-semibold text-foreground">
                {t("transferSummaryTitle")}
              </h3>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="secondary">
                  <Link href={backHref}>{tCommon("cancel")}</Link>
                </Button>
                <Button
                  type="button"
                  data-baam-obstacle="action"
                  onClick={handlePost}
                  disabled={saving || Boolean(validationMessage)}
                >
                  {saving ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <TransferIcon className="h-4 w-4" aria-hidden />
                  )}
                  {saving ? tCommon("saving") : submitLabel}
                </Button>
              </div>
            </div>
            <dl className="mt-4 grid gap-3 text-sm lg:grid-cols-4">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">{t("transferSourceStore")}</dt>
                <dd className="text-right font-medium text-foreground">
                  {summarySourceStore?.name ?? tCommon("notAvailable")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">{t("transferDestinationStore")}</dt>
                <dd className="text-right font-medium text-foreground">
                  {summaryDestinationStore?.name ?? tCommon("notAvailable")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">{t("transferTotalQuantity")}</dt>
                <dd className="font-medium text-foreground">
                  {[formatNumber(summary.totalQuantity, locale), summaryUnit].filter(Boolean).join(" ")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">{t("receivingTotalCost")}</dt>
                <dd className="font-medium text-foreground">
                  {formatOptionalMoney(summary.totalCost)}
                </dd>
              </div>
            </dl>
            <div
              className={cn(
                "bazaar-doc-validation",
                transferStatusNeedsAttention
                  ? "border-warning/30 bg-warning/10 text-warning"
                  : "border-success/30 bg-success/10 text-success",
              )}
            >
              {transferStatusNeedsAttention ? (
                <StatusDangerIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              ) : (
                <StatusSuccessIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              )}
              <span>{transferStatusMessage}</span>
            </div>
          </div>
        </section>
      </div>

      <div className="bazaar-doc-mobile-actions bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:hidden">
        <div className="mx-auto max-w-screen-sm space-y-2 pb-[env(safe-area-inset-bottom)]">
          {postingError ? (
            <p
              role="alert"
              className="rounded-md border border-danger/30 bg-danger/5 p-2 text-xs text-danger"
            >
              {postingError}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <div className="min-w-0">
              <span className="font-semibold text-foreground">
                {t("transferProductsCountShort", { count: summary.products })}
              </span>
              <span className="px-1 text-muted-foreground/60">·</span>
              <span className="font-semibold text-foreground">
                {formatNumber(summary.totalQuantity, locale)}
              </span>{" "}
              {summaryUnit ?? t("transferTotalQuantityShort")}
            </div>
            <div className="shrink-0 text-sm font-semibold text-foreground">
              {formatOptionalMoney(summary.totalCost)}
            </div>
          </div>
          <div className="grid grid-cols-[0.8fr_1.2fr] gap-2">
            <Button asChild variant="secondary" className="min-h-11">
              <Link href={backHref}>{tCommon("cancel")}</Link>
            </Button>
            <Button
              type="button"
              className="min-h-11"
              data-baam-obstacle="action"
              onClick={handlePost}
              disabled={saving || Boolean(validationMessage)}
            >
              {saving ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <TransferIcon className="h-4 w-4" aria-hidden />
              )}
              <span className="sm:hidden">{saving ? tCommon("saving") : submitShortLabel}</span>
              <span className="hidden sm:inline">{saving ? tCommon("saving") : submitLabel}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default InventoryTransfersPage;
