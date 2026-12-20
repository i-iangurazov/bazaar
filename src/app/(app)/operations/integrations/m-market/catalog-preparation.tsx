"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { DownloadIcon } from "@/components/icons";
import { QueryErrorState } from "@/components/query-error-state";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { downloadTableFile } from "@/lib/fileExport";
import { trpc } from "@/lib/trpc";
import type { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";
import { Checkbox } from "@/components/ui/checkbox";
import { EditIcon, MinusIcon, AdjustIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { translateError } from "@/lib/translateError";
import { useLocale } from "next-intl";
import { formatKgsMoney } from "@/lib/currencyDisplay";
import { MMarketPhotoPreview } from "./photo-preview";
import { useCatalogReason } from "./draft-preview";
import { branchSummary } from "@/lib/mMarketBranches";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { BranchDetails, BranchSummaryLink } from "./branch-details";
import { CatalogReview } from "./catalog-review";
type Report = Awaited<ReturnType<typeof previewDraftCatalog>>["report"];

import { CatalogDrafts, Editor } from "./catalog-drafts";
import { DraftPhotoJobNotice, useDraftPhotoJob } from "./draft-photo-job";

type Product = Report["rows"][number];
type StatusFilter = "all" | "ready" | "needsData" | "selected";

const PAGE_SIZE_OPTIONS = [10, 25, 50];

const ProductIssues = ({ product }: { product: Product }) => {
  const t = useTranslations("mMarketPreparation");
  const reason = useCatalogReason();
  if (!product.reasons.length) return <Badge variant="success">{t("readyRow")}</Badge>;
  return product.reasons.length === 1 ? (
    <span className="text-sm text-muted-foreground">{reason(product.reasons[0])}</span>
  ) : (
    <details className="text-sm text-muted-foreground">
      <summary className="cursor-pointer">
        {reason(product.reasons[0])} · +{product.reasons.length - 1}
      </summary>
      {product.reasons.slice(1).map((r) => (
        <div key={r}>{reason(r)}</div>
      ))}
    </details>
  );
};
type Props = {
  busy: boolean;
  connected: boolean;
  allowReview: boolean;
  configure: () => void;
  exported: () => void;
};
const PreparationResults = ({
  data,
  configure,
  connected,
  allowReview,
  exported,
  busy,
  refresh,
}: Props & { data: Report; refresh: () => void }) => {
  const c = useTranslations("mMarketDrafts.channel");
  const errors = useTranslations("errors");
  const locale = useLocale();
  const [editing, setEditing] = useState<Product>();
  const [review, setReview] = useState(false);
  const [branchProduct, setBranchProduct] = useState<string>();
  const branchRow = branchProduct
    ? data.rows.find((r) => r.productId === branchProduct)
    : undefined;
  const b = useTranslations("mMarketDrafts.branches");
  const { confirm, confirmDialog } = useConfirmDialog();
  const [adding, setAdding] = useState(false);
  const create = trpc.mMarket.drafts.create.useMutation({ retry: false });
  const openEditor = async (item: Product) => {
    try {
      if (!item.revision) await create.mutateAsync({ productIds: [item.productId] });
      if (mounted.current) setEditing(item);
    } catch (e) {
      if (!mounted.current) return;
      toast({ variant: "error", description: translateError(errors, e as typeof create.error) });
      refresh();
    }
  };
  const [reasonKey, setReasonKey] = useState("all");
  const reason = useCatalogReason();
  const selection = trpc.mMarket.updateProducts.useMutation({
    onError: (error) => toast({ variant: "error", description: translateError(errors, error) }),
  });
  const onInclude = (storeId: string, productIds: string[], included = true) =>
    selection.mutate({ storeId, productIds, included }, { onSettled: refresh });
  busy = busy || adding || selection.isLoading || create.isLoading;
  const t = useTranslations("mMarketPreparation");

  const { toast } = useToast();
  const searchId = useId();
  const mounted = useRef(false);
  const common = useTranslations("common");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [storeId, setStoreId] = useState("all");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const draftText = useTranslations("mMarketDrafts");
  const [draftRows, setDraftRows] = useState<Product[]>();
  const photoJob = useDraftPhotoJob(refresh);
  const [showFailedDrafts, setShowFailedDrafts] = useState(false);
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const stores = useMemo(
    () => new Map(data.stores.map(({ id, name }) => [id, name])),
    [data.stores],
  );
  const activeStore = stores.has(storeId) ? storeId : "all";
  const storeRows = useMemo(
    () =>
      activeStore === "all"
        ? data.rows
        : data.rows.flatMap((row): Product[] => {
            if (row.storeIds.includes(activeStore)) return [row];
            if (!row.unavailable.some((s) => s.storeId === activeStore)) return [];
            return [
              {
                ...row,
                price: null,
                reasons: ["unavailable", ...row.reasons.filter((k) => k !== "unavailable")],
              },
            ];
          }),
    [activeStore, data.rows],
  );
  const categories = useMemo(
    () => [...new Set(storeRows.map((row) => row.category))].sort(),
    [storeRows],
  );
  const activeCategory =
    category.startsWith("category:") && categories.includes(category.slice(9)) ? category : "all";
  const group = useMemo(
    () =>
      activeCategory === "all"
        ? storeRows
        : storeRows.filter((row) => row.category === activeCategory.slice(9)),
    [activeCategory, storeRows],
  );
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const searched = group.filter(
    (row) =>
      !normalizedSearch ||
      [row.name, row.sku, ...row.barcodes].some((v) =>
        v.toLocaleLowerCase().includes(normalizedSearch),
      ),
  );
  const ready = searched.filter((row) => !row.reasons.length).length;
  const issues = Array.from(new Set(searched.flatMap((r) => r.reasons)));
  const activeReason = issues.find((key) => key === reasonKey);
  const showFilters =
    filtersOpen || activeStore !== "all" || activeCategory !== "all" || !!activeReason;
  const includedCount = searched.filter((r) =>
    activeStore === "all" ? r.selectedStores.length : r.selectedStores.includes(activeStore),
  ).length;
  const filtered = searched.filter((row) => {
    if (activeReason && !row.reasons.includes(activeReason)) return false;
    if (
      status === "selected" &&
      !(activeStore === "all"
        ? row.selectedStores.length
        : row.selectedStores.includes(activeStore))
    )
      return false;

    if (status === "ready" && row.reasons.length) return false;
    if (status === "needsData" && !row.reasons.length) return false;
    return true;
  });
  const selectedTotal = data.rows.reduce((n, row) => n + row.selectedStores.length, 0);
  const scope = branchSummary(filtered, activeStore === "all" ? null : activeStore);
  const selectReady = async () => {
    if (busy || !scope.toAdd || data.duplicate) return;
    const choice = await confirm({
      title: b("choose", { count: scope.toAdd }),
      description: b("confirm", { stores: scope.additions.size }),
      confirmLabel: b("add"),
    });
    if (!choice || !mounted.current) return;
    setAdding(true);
    try {
      for (const [storeId, ids] of scope.additions) {
        for (let offset = 0; offset < ids.length && mounted.current; offset += 5000) {
          await selection.mutateAsync({
            storeId,
            productIds: ids.slice(offset, offset + 5000),
            included: true,
          });
        }
      }
    } catch {
      // The mutation reports the error. Refresh completed branches before retry.
    } finally {
      if (mounted.current) {
        setAdding(false);
        refresh();
      }
    }
  };
  const supplierRows = filtered.filter((row) => row.missingPhotos > 0);

  const downloadPhotoRequest = async () => {
    setDownloading(true);
    try {
      await downloadTableFile({
        format: "xlsx",
        fileNameBase: "bazaar-mmarket-photo-request",
        header: [
          t("sku"),
          t("barcode"),
          t("product"),
          t("missingPhotoCount"),
          ...Array.from({ length: 1 }, (_, index) => t("photoColumn", { number: index + 1 })),
        ],
        rows: supplierRows.map((row) => [
          row.sku,
          row.barcodes.join(", "),
          row.name,
          String(row.missingPhotos),
          ...Array<string>(1).fill(""),
        ]),
        shouldDownload: () => mounted.current,
      });
    } catch {
      toast({ variant: "error", description: t("downloadError") });
    } finally {
      setDownloading(false);
    }
  };

  if (!data.stores.length) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
        <p className="text-sm text-muted-foreground">{t("noBranches")}</p>
        <Button onClick={configure} variant="secondary">
          {t("mapBranches")}
        </Button>
      </div>
    );
  }
  const unavailable = data.unavailableSelections;
  const exclusions = unavailable.length ? (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium text-destructive">
        {b("paused", { count: unavailable.length })}
      </summary>
      <div className="mt-2 max-h-56 divide-y divide-border overflow-y-auto">
        {unavailable.map((item) => (
          <div
            key={JSON.stringify([item.productId, item.storeId])}
            className="flex flex-wrap items-center justify-between gap-1 py-2"
          >
            <div className="min-w-0 flex-1 break-words">
              <p>
                {item.sku} · {stores.get(item.storeId)}
              </p>
              <p className="text-xs text-muted-foreground">
                {item.outsideAssortment
                  ? b("outside")
                  : item.quantity == null
                    ? b("unknown")
                    : b("balance") + " · " + item.quantity}
                {item.wasExported ? " · " + b("prior") : ""}
              </p>
            </div>
            {item.wasExported ? null : (
              <IconButton
                variant="ghost"
                icon={MinusIcon}
                label={b("unselect", { sku: item.sku, store: stores.get(item.storeId) ?? "" })}
                disabled={busy}
                onClick={() => onInclude(item.storeId, [item.productId], false)}
              />
            )}
          </div>
        ))}
      </div>
    </details>
  ) : null;
  if (!data.rows.length) {
    if (exclusions) return exclusions;
    return (
      <p
        role="status"
        className="rounded-lg border border-border p-4 text-sm text-muted-foreground"
      >
        {t("noStock")}
      </p>
    );
  }

  const actions = (row: Product) => (
    <div className="flex items-center justify-end gap-2">
      {activeStore !== "all" ? (
        <Checkbox
          disabled={
            busy ||
            row.exportedStores.includes(activeStore) ||
            (!row.selectedStores.includes(activeStore) && !!row.reasons.length)
          }
          checked={row.selectedStores.includes(activeStore)}
          aria-label={c("include", { name: row.name })}
          onCheckedChange={(v) => onInclude(activeStore, [row.productId], v === true)}
        />
      ) : row.selectedStores.length ? (
        <span className="text-xs text-primary">
          {row.selectedStores.length}/{row.branchOffers.length}
        </span>
      ) : null}
      <IconButton
        variant="ghost"
        icon={EditIcon}
        label={draftText("edit", { sku: row.sku })}
        disabled={busy}
        onClick={() => void openEditor(row)}
      />
    </div>
  );
  const productTitle = (product: Product) => (
    <div className="flex min-w-0 items-center gap-3">
      <MMarketPhotoPreview
        storeId={
          activeStore === "all"
            ? (product.storeIds[0] ?? product.unavailable[0].storeId)
            : activeStore
        }
        product={{
          id: product.productId,
          name: product.name,
          sku: product.sku,
          imageUrl: product.image,
          lastExportedAt: product.lastExportedAt,
        }}
      />
      <div className="min-w-0">
        <p className="break-words font-medium">{product.name || t("unnamedProduct")}</p>
        {product.sku ? (
          <p className="mt-0.5 break-all text-xs text-muted-foreground">
            {product.sku}
            {product.price !== null &&
            !product.reasons.includes("priceConflict") &&
            !product.reasons.includes("missingPrice")
              ? " · " + formatKgsMoney(product.price, locale, null)
              : ""}
          </p>
        ) : null}
      </div>
    </div>
  );
  const storeNames = (product: Product) => (
    <BranchSummaryLink
      product={product}
      stores={stores}
      storeId={activeStore}
      open={() => setBranchProduct(product.productId)}
    />
  );
  if (draftRows) {
    return (
      <CatalogDrafts
        autoPrepare={!showFailedDrafts}
        initialFilter={showFailedDrafts ? "batchFailed" : undefined}
        products={draftRows}
        back={() => {
          setDraftRows(undefined);
          setShowFailedDrafts(false);
          refresh();
        }}
      />
    );
  }

  const empty = (
    <div className="flex flex-wrap items-center gap-2 p-4 text-sm text-muted-foreground">
      <span role="status">{t("noMatches")}</span>
      <Button
        variant="ghost"
        onClick={() => {
          setCategory("all");
          setSearch("");
          setReasonKey("all");
          setStatus("all");
          setStoreId("all");
        }}
      >
        {c("clear")}
      </Button>
    </div>
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{c("isolated")}</p>
      <DraftPhotoJobNotice
        state={photoJob}
        onFailures={() => {
          setShowFailedDrafts(true);
          setDraftRows(data.rows);
        }}
      />
      {confirmDialog}
      {branchRow ? (
        <BranchDetails
          stores={data.stores}
          product={branchRow}
          close={() => setBranchProduct(undefined)}
        />
      ) : null}
      {exclusions}
      {data.limited || !allowReview ? <p role="alert">{c("limited")}</p> : null}
      {data.omitted ? <p role="alert">{c("omitted", { count: data.omitted })}</p> : null}
      {editing ? (
        <Editor
          product={editing}
          close={(saved) => {
            setEditing(undefined);
            if (saved || !editing.revision) refresh();
          }}
        />
      ) : null}
      {review ? (
        <CatalogReview
          storeId={data.stores[0].id}
          close={() => setReview(false)}
          exported={exported}
        />
      ) : null}
      {data.duplicate ? (
        <p role="status" className="rounded-lg border border-border bg-secondary p-3 text-sm">
          {t("duplicateBranches")}
        </p>
      ) : null}

      <div
        role="group"
        aria-label={t("status")}
        className="grid grid-cols-4 items-center gap-1 max-[359px]:grid-cols-2 sm:flex sm:flex-wrap"
      >
        {(
          [
            ["all", searched.length],
            ["ready", ready],
            ["needsData", searched.length - ready],
            ["selected", includedCount],
          ] as const
        ).map(([key, n]) => (
          <Button
            type="button"
            key={key}
            variant="ghost"
            className="shrink-0 gap-1 px-2 aria-pressed:bg-primary/10 aria-pressed:text-primary max-sm:h-12 max-sm:flex-col max-sm:gap-0 max-sm:px-0 max-sm:text-xs"
            aria-pressed={status === key}
            onClick={() => {
              setStatus(key);
              setReasonKey("all");
            }}
          >
            {c(key)}
            <span className="tabular-nums max-sm:text-base max-sm:font-semibold">{n}</span>
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="col-span-2 flex min-w-0 items-end gap-2 xl:col-span-1">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label htmlFor={searchId} className="block text-xs font-medium">
              {t("search")}
            </label>
            <Input
              id={searchId}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("searchPlaceholder")}
            />
          </div>
          {activeStore === "all" && activeCategory === "all" && !activeReason ? (
            <Button
              variant="secondary"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((old) => !old)}
              className="h-10 gap-1.5 sm:hidden"
            >
              <AdjustIcon className="h-4 w-4" aria-hidden />
              {common("filters")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              className="h-10 sm:hidden"
              aria-label={c("clear")}
              onClick={() => {
                setStoreId("all");
                setCategory("all");
                setReasonKey("all");
                setStatus("all");
                setFiltersOpen(false);
              }}
            >
              {b("reset")}
            </Button>
          )}
        </div>
        <div className={showFilters ? "contents" : "hidden sm:contents"}>
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-medium">{t("branch")}</p>
            <Select
              value={activeStore}
              onValueChange={(value) => {
                setStoreId(value);
                setReasonKey("all");
                setStatus("all");
                setCategory("all");
              }}
            >
              <SelectTrigger aria-label={t("branch")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("allBranches")}</SelectItem>
                {data.stores.map(({ id, name }) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-medium">{t("category")}</p>
            <Select
              value={activeCategory}
              onValueChange={(v) => {
                setCategory(v);
                setReasonKey("all");
              }}
            >
              <SelectTrigger aria-label={t("category")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("allCategories")}</SelectItem>
                {categories.map((name) => (
                  <SelectItem key={name} value={`category:${name}`}>
                    {name || t("uncategorized")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2 min-w-0 space-y-1.5 xl:col-span-1">
            <p className="text-xs font-medium">{c("reason")}</p>
            <Select
              value={activeReason ?? "all"}
              onValueChange={(key) => {
                setReasonKey(key);
                if (key !== "all") setStatus("needsData");
              }}
            >
              <SelectTrigger aria-label={c("reason")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{c("any")}</SelectItem>
                {issues.map((key) => (
                  <SelectItem value={key} key={key}>
                    {reason(key)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <p className="text-sm font-medium tabular-nums" role="status">
        {b("summary", { products: scope.products, pairs: scope.pairs })}
        {scope.pairs !== scope.available ? (
          <span className="text-muted-foreground">
            {" "}
            · {b("available", { count: scope.available })}
          </span>
        ) : null}
      </p>
      <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:grow">
        {filtered.length ? (
          <Button
            type="button"
            disabled={busy}
            variant="primary"
            onClick={() => setDraftRows(filtered)}
          >
            {c("prepare", { count: filtered.length })}
          </Button>
        ) : null}
        {scope.toAdd > 0 && !data.duplicate ? (
          <Button
            type="button"
            disabled={busy}
            variant="secondary"
            onClick={() => void selectReady()}
          >
            {adding ? <Spinner /> : null}
            {b("choose", { count: scope.toAdd })}
          </Button>
        ) : null}
        {connected ? (
          allowReview && selectedTotal > 0 ? (
            <Button
              variant="secondary"
              disabled={
                busy || data.duplicate || data.limited || !!data.omitted || unavailable.length > 0
              }
              onClick={() => setReview(true)}
            >
              {c("review", { count: selectedTotal })}
            </Button>
          ) : null
        ) : (
          <Button onClick={configure}>{c("connection")}</Button>
        )}
        {supplierRows.length ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void downloadPhotoRequest()}
            disabled={downloading}
            className="max-w-full self-stretch whitespace-normal sm:self-auto"
          >
            {downloading ? <Spinner /> : <DownloadIcon className="h-4 w-4" aria-hidden />}
            {t("downloadPhotoRequest")}
          </Button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <ResponsiveDataList
          key={JSON.stringify([
            activeStore,
            activeCategory,
            status,
            activeReason,
            normalizedSearch,
          ])}
          items={filtered}
          getKey={(item) => item.productId}
          compactPagination
          scrollToTopOnPageChange
          defaultPageSize={10}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          mobileItemsClassName="divide-y divide-border"
          empty={empty}
          renderDesktop={(items) =>
            items.length ? (
              <Table className="table-fixed" sortable={false}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[32%]" wrap>
                      {t("product")}
                    </TableHead>
                    <TableHead className="w-[25%]" wrap>
                      {b("heading")}
                    </TableHead>
                    <TableHead wrap>{t("status")}</TableHead>
                    <TableHead className="w-24 text-right" wrap>
                      {c("selection")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((product) => (
                    <TableRow key={product.productId}>
                      <TableCell className="whitespace-normal">{productTitle(product)}</TableCell>
                      <TableCell className="whitespace-normal break-words text-muted-foreground">
                        {storeNames(product)}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <ProductIssues product={product} />
                      </TableCell>
                      <TableCell>{actions(product)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              empty
            )
          }
          renderMobile={(product) => (
            <div className="space-y-2.5 p-3 text-sm">
              {productTitle(product)}
              {storeNames(product)}
              <div className="flex items-center justify-between gap-2">
                <ProductIssues product={product} />
                {actions(product)}
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
};

export const MMarketCatalogPreparation = (props: Props) => {
  const t = useTranslations("mMarketPreparation");
  const query = trpc.mMarket.drafts.preview.useQuery(
    { includeUnavailable: true },
    { retry: false, refetchOnWindowFocus: false, staleTime: 0 },
  );
  if (query.isError && !query.data)
    return <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data)
    return (
      <p role="status" className="flex items-center gap-2">
        <Spinner />
        {t("loading")}
      </p>
    );
  return (
    <>
      {query.isError ? (
        <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      <PreparationResults
        {...props}
        busy={props.busy || query.isFetching || query.isError}
        data={query.data}
        refresh={() => void query.refetch()}
      />
    </>
  );
};
