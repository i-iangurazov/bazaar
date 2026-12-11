"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { useEffectivePermissions } from "@/lib/useEffectivePermissions";

import { PageHeader } from "@/components/page-header";
import {
  ProductEditorCard,
  ProductEditorGrid,
  ProductEditorHeader,
  ProductEditorPage,
  ProductEditorSaveBar,
} from "@/components/product-editor-layout";
import { ProductForm } from "@/components/product-form";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusSuccessIcon } from "@/components/icons";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { useToast } from "@/components/ui/toast";

const productCreateReceivingReturnSource = "stockReceiving";

const resolveSafeReturnTo = (value?: string | null) => {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  return trimmed;
};

const buildReturnPath = (input: {
  returnTo: string;
  productId?: string;
  storeId?: string;
  returnSource?: string;
  receivingDraftKey?: string;
}) => {
  const url = new URL(input.returnTo, "https://local.invalid");
  if (input.productId) {
    url.searchParams.set("createdProductId", input.productId);
  }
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

const NewProductPage = () => {
  const t = useTranslations("products");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const searchParams = useSearchParams();
  const barcode = searchParams?.get("barcode")?.trim() ?? "";
  const requestedStoreId = searchParams?.get("storeId")?.trim() ?? "";
  const requestedType = searchParams?.get("type")?.trim() ?? "";
  const duplicateFromProductId = searchParams?.get("duplicateFrom")?.trim() ?? "";
  const duplicateCopyImagesParam = searchParams?.get("copyImages")?.trim().toLowerCase() ?? "";
  const duplicateCopyImages =
    duplicateCopyImagesParam !== "0" &&
    duplicateCopyImagesParam !== "false" &&
    duplicateCopyImagesParam !== "no";
  const returnTo = resolveSafeReturnTo(searchParams?.get("returnTo"));
  const returnSource = searchParams?.get("returnSource")?.trim() ?? "";
  const receivingDraftKey = searchParams?.get("receivingDraftKey")?.trim() ?? "";
  const isReceivingReturnFlow =
    Boolean(returnTo) &&
    returnSource === productCreateReceivingReturnSource &&
    Boolean(receivingDraftKey);
  const isDuplicateFlow = Boolean(duplicateFromProductId);
  const isBundleDefault = requestedType === "bundle";
  const pageTitle = isDuplicateFlow
    ? t("duplicateDialogTitle")
    : isBundleDefault
      ? t("newBundle")
      : t("newTitle");
  const pageSubtitle = isDuplicateFlow
    ? t("duplicateCreateSubtitle")
    : isBundleDefault
      ? t("newBundleSubtitle")
      : t("newSubtitle");
  const { data: session, status } = useSession();
  const effectivePermissions = useEffectivePermissions();
  const canManageProducts = effectivePermissions.can("manageProducts");
  const canEditInitialStock = session?.user?.role === "ADMIN";
  const { toast } = useToast();
  const trpcUtils = trpc.useUtils();
  const attributesQuery = trpc.attributes.list.useQuery();
  const unitsQuery = trpc.units.list.useQuery();
  const storesQuery = trpc.stores.list.useQuery(undefined, {
    enabled: status === "authenticated" && canManageProducts,
  });
  const suggestedSkuQuery = trpc.products.suggestSku.useQuery(undefined, {
    enabled: status === "authenticated" && canManageProducts,
  });
  const duplicateProductQuery = trpc.products.getById.useQuery(
    { productId: duplicateFromProductId },
    { enabled: status === "authenticated" && canManageProducts && isDuplicateFlow },
  );
  const duplicateBundleComponentsQuery = trpc.bundles.listComponents.useQuery(
    { bundleProductId: duplicateFromProductId },
    {
      enabled:
        status === "authenticated" &&
        canManageProducts &&
        Boolean(duplicateProductQuery.data?.isBundle),
    },
  );
  const createOperationRef = useRef<{ signature: string; key: string } | null>(null);

  const createMutation = trpc.products.create.useMutation({
    onSuccess: async (product) => {
      createOperationRef.current = null;
      await Promise.all([
        trpcUtils.products.suggestSku.invalidate(),
        trpcUtils.products.bootstrap.invalidate(),
        trpcUtils.products.list.invalidate(),
        trpcUtils.inventory.searchProducts.invalidate(),
      ]);
      toast({ variant: "success", description: t("createSuccess") });
      if (returnTo) {
        router.push(
          buildReturnPath({
            returnTo,
            productId: isReceivingReturnFlow && !isDuplicateFlow ? product.id : undefined,
            storeId: selectedStoreId,
            returnSource,
            receivingDraftKey,
          }),
        );
        return;
      }
      router.push("/products");
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const storeOptions = useMemo(() => storesQuery.data ?? [], [storesQuery.data]);
  const requestedStore = useMemo(
    () => storeOptions.find((store) => store.id === requestedStoreId) ?? null,
    [requestedStoreId, storeOptions],
  );
  const [selectedStoreId, setSelectedStoreId] = useState("");
  const [productFormDirty, setProductFormDirty] = useState(false);

  useEffect(() => {
    if (!storeOptions.length) {
      setSelectedStoreId("");
      return;
    }

    setSelectedStoreId((currentStoreId) => {
      if (currentStoreId && storeOptions.some((store) => store.id === currentStoreId)) {
        return currentStoreId;
      }

      return requestedStore?.id ?? storeOptions[0]?.id ?? "";
    });
  }, [requestedStore?.id, storeOptions]);

  const selectedStore = storeOptions.find((store) => store.id === selectedStoreId) ?? null;
  const selectedCurrencyRate = Number(selectedStore?.currencyRateKgsPerUnit ?? 1);
  const enableSku = selectedStore?.enableSku ?? true;
  const enableBarcode = selectedStore?.enableBarcode ?? true;
  const enableSimilarProductCheck = selectedStore?.enableSimilarProductCheck ?? true;
  const storeSelectDisabled =
    storesQuery.isLoading || storeOptions.length <= 1 || isReceivingReturnFlow;
  const productCreateFormId = "product-create-form";
  const productCreateBackHref = returnTo
    ? buildReturnPath({
        returnTo,
        storeId: selectedStoreId || requestedStoreId,
        returnSource,
        receivingDraftKey,
      })
    : "/products";
  const duplicateStorePricingQuery = trpc.products.storePricing.useQuery(
    { productId: duplicateFromProductId },
    { enabled: status === "authenticated" && canManageProducts && isDuplicateFlow },
  );

  if (session && !canManageProducts) {
    return (
      <div>
        <PageHeader title={pageTitle} subtitle={pageSubtitle} />
        <p className="mt-4 text-sm text-danger">{tErrors("forbidden")}</p>
      </div>
    );
  }

  if (status === "loading") {
    return (
      <div>
        <PageHeader title={pageTitle} subtitle={pageSubtitle} />
        <p className="mt-4 text-sm text-muted-foreground">{tCommon("loading")}</p>
      </div>
    );
  }

  const duplicateSourceLoading =
    isDuplicateFlow &&
    (duplicateProductQuery.isLoading ||
      duplicateStorePricingQuery.isLoading ||
      (Boolean(duplicateProductQuery.data?.isBundle) && duplicateBundleComponentsQuery.isLoading));

  if (
    canManageProducts &&
    (suggestedSkuQuery.isLoading || storesQuery.isLoading || duplicateSourceLoading)
  ) {
    return (
      <div>
        <PageHeader title={pageTitle} subtitle={pageSubtitle} />
        <p className="mt-4 text-sm text-muted-foreground">{tCommon("loading")}</p>
      </div>
    );
  }

  if (isDuplicateFlow && duplicateProductQuery.isSuccess && !duplicateProductQuery.data) {
    return (
      <div>
        <PageHeader title={pageTitle} subtitle={pageSubtitle} />
        <p className="mt-4 text-sm text-danger">{tErrors("productNotFound")}</p>
      </div>
    );
  }

  const suggestedSku = suggestedSkuQuery.data ?? "";
  const duplicateProduct = duplicateProductQuery.data ?? null;
  const duplicateSourceStore =
    duplicateStorePricingQuery.data?.stores.find((store) => store.storeId === selectedStoreId) ??
    duplicateStorePricingQuery.data?.stores[0] ??
    null;
  const initialProductValues = duplicateProduct
    ? {
        sku: suggestedSku,
        name: duplicateProduct.name,
        isBundle: duplicateProduct.isBundle,
        category: duplicateProduct.category ?? "",
        categories: duplicateProduct.categories?.length
          ? duplicateProduct.categories
          : duplicateProduct.category
            ? [duplicateProduct.category]
            : [],
        baseUnitId: duplicateProduct.baseUnitId,
        basePriceKgs: duplicateProduct.basePriceKgs ?? undefined,
        retailPriceKgs: duplicateSourceStore?.storeId === selectedStoreId ? duplicateSourceStore.retailPriceKgs : null,
        wholesalePriceKgs: duplicateSourceStore?.storeId === selectedStoreId ? duplicateSourceStore.wholesalePriceKgs : null,
        purchasePriceKgs: duplicateProduct.purchasePriceKgs ?? undefined,
        avgCostKgs: duplicateProduct.avgCostKgs ?? undefined,
        initialOnHand: undefined,
        minStock: duplicateSourceStore?.minStock,
        description: duplicateProduct.description ?? "",
        photoUrl: duplicateCopyImages ? (duplicateProduct.photoUrl ?? "") : "",
        images: duplicateCopyImages
          ? (duplicateProduct.images?.length
              ? duplicateProduct.images
              : duplicateProduct.photoUrl
                ? [{ url: duplicateProduct.photoUrl, position: 0 }]
                : []
            ).map((image, index) => ({
              id: undefined,
              url: image.url,
              position: image.position ?? index,
            }))
          : [],
        barcodes: [],
        packs: (duplicateProduct.packs ?? []).map((pack) => ({
          id: undefined,
          packName: pack.packName,
          packBarcode: "",
          multiplierToBase: pack.multiplierToBase,
          allowInPurchasing: pack.allowInPurchasing,
          allowInReceiving: pack.allowInReceiving,
        })),
        variants: duplicateProduct.variants.map((variant) => ({
          id: undefined,
          imageId: null,
          imageUrl: duplicateCopyImages ? (variant.image?.url ?? "") : "",
          image: null,
          name: variant.name ?? "",
          sku: "",
          initialOnHand: undefined,
          storePriceKgs: undefined,
          retailPriceKgs: duplicateSourceStore?.storeId === selectedStoreId
            ? duplicateSourceStore.variants.find((row) => row.variantId === variant.id)?.retailPriceKgs ?? null : null,
          wholesalePriceKgs: duplicateSourceStore?.storeId === selectedStoreId
            ? duplicateSourceStore.variants.find((row) => row.variantId === variant.id)?.wholesalePriceKgs ?? null : null,
          attributes: (variant.attributes as Record<string, unknown>) ?? {},
          canDelete: true,
        })),
        bundleComponents:
          duplicateBundleComponentsQuery.data?.map((component) => ({
            componentProductId: component.componentProductId,
            componentVariantId: component.componentVariantId ?? null,
            qty: component.qty,
            componentName: component.componentProduct.name,
            componentSku: component.componentProduct.sku,
          })) ?? [],
      }
    : {
        sku: suggestedSku,
        name: "",
        isBundle: isBundleDefault,
        category: "",
        categories: [],
        baseUnitId: "",
        basePriceKgs: undefined,
        purchasePriceKgs: undefined,
        avgCostKgs: undefined,
        initialOnHand: undefined,
        minStock: undefined,
        description: "",
        photoUrl: "",
        images: [],
        barcodes: enableBarcode && barcode ? [barcode] : [],
        packs: [],
        variants: [],
        bundleComponents: [],
      };

  const storePicker = (
    <ProductEditorCard title={t("productAvailabilityTitle")} description={t("createStoreHint")}>
      <div className="space-y-2">
        <Select
          value={selectedStoreId}
          onValueChange={setSelectedStoreId}
          disabled={storeSelectDisabled}
        >
          <SelectTrigger aria-label={t("createStoreTitle")}>
            <SelectValue placeholder={t("createStorePlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {storeOptions.map((store) => (
              <SelectItem key={store.id} value={store.id}>
                {store.name}
                {store.code ? ` (${store.code})` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedStore ? (
          <p className="text-xs text-muted-foreground">
            {t("productAvailabilitySelected", { store: selectedStore.name })}
          </p>
        ) : null}
      </div>
    </ProductEditorCard>
  );

  const sidebar = (
    <>
      {storePicker}
      <ProductEditorCard title={t("productOrganizationTitle")}>
        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("typeLabel")}</span>
            <span className="font-medium text-foreground">
              {isBundleDefault ? t("typeBundle") : t("typeProduct")}
            </span>
          </div>
          {selectedStore?.currencyCode ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{t("currency")}</span>
              <span className="font-medium text-foreground">{selectedStore.currencyCode}</span>
            </div>
          ) : null}
        </div>
      </ProductEditorCard>
      <ProductEditorCard title={t("additionalSettingsTitle")}>
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>{t(enableSku ? "skuEnabledHint" : "skuDisabledHint")}</p>
          <p>{t(enableBarcode ? "barcodeEnabledHint" : "barcodeDisabledHint")}</p>
        </div>
      </ProductEditorCard>
    </>
  );

  return (
    <ProductEditorPage>
      <ProductEditorHeader
        eyebrow={
          <Link
            href={productCreateBackHref}
            prefetch={productCreateBackHref === "/products" ? false : undefined}
            className="text-muted-foreground hover:text-foreground"
          >
            {tCommon("back")}
          </Link>
        }
        title={pageTitle}
        saveBar={
          <ProductEditorSaveBar
            label={
              createMutation.isLoading
                ? t("saveBarSaving")
                : productFormDirty
                  ? t("saveBarUnsavedProduct")
                  : t("saveBarNewProduct")
            }
            actions={
              <Button
                type="submit"
                form={productCreateFormId}
                className="min-w-24"
                disabled={!selectedStore || createMutation.isLoading}
              >
                {createMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <StatusSuccessIcon className="h-4 w-4" aria-hidden />
                )}
                {createMutation.isLoading ? t("saving") : t("save")}
              </Button>
            }
          />
        }
      />
      <ProductEditorGrid
        main={
          !selectedStore ? (
            <ProductEditorCard>
              <p className="text-sm text-muted-foreground">{t("createStoreEmpty")}</p>
            </ProductEditorCard>
          ) : (
            <ProductForm
              key={`new:${duplicateFromProductId || "blank"}:${duplicateCopyImages ? "photos" : "no-photos"}:${selectedStore.id}:${selectedStore.currencyCode ?? "KGS"}:${selectedCurrencyRate}:${suggestedSku}:${enableSku}:${enableBarcode}:${enableSimilarProductCheck}`}
              formId={productCreateFormId}
              hideActions
              initialValues={initialProductValues}
              attributeDefinitions={attributesQuery.data ?? []}
              units={unitsQuery.data ?? []}
              onDirtyChange={setProductFormDirty}
              onSubmit={(values) => {
                const payload = {
                  ...values,
                  storeId: selectedStore.id,
                  sku:
                    !enableSku || (suggestedSku && values.sku.trim() === suggestedSku)
                      ? ""
                      : values.sku,
                };
                const signature = JSON.stringify(payload);
                const current = createOperationRef.current;
                const idempotencyKey =
                  current?.signature === signature ? current.key : crypto.randomUUID();
                createOperationRef.current = { signature, key: idempotencyKey };
                createMutation.mutate({ ...payload, idempotencyKey });
              }}
              isSubmitting={createMutation.isLoading}
              currencyCode={selectedStore.currencyCode ?? null}
              currencyRateKgsPerUnit={selectedCurrencyRate}
              retailWholesaleEnabled={selectedStore.organization.retailWholesaleEnabled}
              shopifyEditorLayout
              quickCreateMode
              canEditInitialStock={canEditInitialStock}
              enableSku={enableSku}
              enableBarcode={enableBarcode}
              enableSimilarProductCheck={enableSimilarProductCheck}
              categoryStoreId={selectedStore.id}
            />
          )
        }
        sidebar={sidebar}
      />
      {createMutation.error ? (
        <p className="mt-3 text-sm text-danger">{translateError(tErrors, createMutation.error)}</p>
      ) : null}
    </ProductEditorPage>
  );
};

export default NewProductPage;
