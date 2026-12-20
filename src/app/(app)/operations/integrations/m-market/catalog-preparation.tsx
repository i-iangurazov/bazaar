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
import { MMARKET_INITIAL_CATALOG_PAGE, type CatalogFilter } from "@/lib/mMarketCatalogPage";
import type { WorkspaceSelection } from "@/lib/mMarketWorkspacePage";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Checkbox } from "@/components/ui/checkbox";
import { EditIcon, MinusIcon, AdjustIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { translateError } from "@/lib/translateError";
import { useLocale } from "next-intl";
import { formatKgsMoney } from "@/lib/currencyDisplay";
import { MMarketPhotoPreview } from "./photo-preview";
import { useCatalogReason } from "./draft-preview";
import type { MarketRow } from "@/lib/mMarketBranches";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { BranchDetails, BranchSummaryLink } from "./branch-details";
import { CatalogProgress, projectionInterval, projectionState } from "./catalog-progress";
import { CatalogLocalJobNotice, useCatalogLocalJob } from "./catalog-local-job";
import { CatalogPager } from "./catalog-pager";
import { CatalogReview } from "./catalog-review";

import { CatalogDrafts, Editor } from "./catalog-drafts";
import { DraftPhotoJobNotice, useDraftPhotoJob } from "./draft-photo-job";

type Report = NonNullable<ReturnType<typeof useCatalogWindow>["query"]["data"]>;
type Product = MarketRow & { thumbnailUrl?: string };
const UNAVAILABLE_PAGE_SIZE = 50;
const PAGE_SIZE_OPTIONS = [MMARKET_INITIAL_CATALOG_PAGE.pageSize, 25, 50];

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
function useCatalogWindow() {
  const [workspace, setWorkspace] = useState<{ selection: WorkspaceSelection; failed: boolean }>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<CatalogFilter>({ status: "all" });
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 220);
  const waiting = term !== search.trim();
  const filter: CatalogFilter = { ...filters, search: term || undefined };
  const utils = trpc.useUtils();
  const rebuild = trpc.mMarket.drafts.catalogRefresh.useMutation({
    retry: false,
    onSuccess: () => utils.mMarket.drafts.catalogPage.invalidate(),
  });
  const query = trpc.mMarket.drafts.catalogPage.useQuery(
    { ...filter, page, pageSize },
    {
      enabled: !workspace && !waiting && !rebuild.isLoading,
      keepPreviousData: true,
      refetchOnWindowFocus: false,
      refetchInterval: (report, request) =>
        request.state.status === "error" ? false : projectionInterval(report),
      refetchIntervalInBackground: false,
      retry: false,
      staleTime: 10_000,
      cacheTime: 60_000,
    },
  );
  const changeFilter = (patch: Partial<CatalogFilter>) => {
    setPage(1);
    setFilters((old) => ({ ...old, ...patch }));
  };
  return {
    workspace,
    setWorkspace,
    query,
    filter,
    changeFilter,
    search,
    setSearch,
    filtersOpen,
    setFiltersOpen,
    page,
    setPage,
    pageSize,
    setPageSize,
    pending: waiting || query.isFetching || query.isPreviousData || rebuild.isLoading,
    refresh: () => rebuild.mutate(),
    refreshView: () => void query.refetch(),
    refreshError: rebuild.error,
  };
}

const PreparationResults = ({
  data,
  configure,
  connected,
  allowReview,
  exported,
  busy,
  controls,
}: Props & { data: Report; controls: ReturnType<typeof useCatalogWindow> }) => {
  const {
    search,
    setSearch,
    filter,
    changeFilter,
    setWorkspace,
    filtersOpen,
    setFiltersOpen,
    page,
    setPage,
    pageSize,
    setPageSize,
    refresh,
    refreshView,
    pending,
  } = controls;
  const projection = projectionState(data);
  const live = projection === "BUILDING" || projection === "FAILED";
  const refreshing = projection === "REFRESHING";
  const editorBlocked = busy || live;
  busy = busy || live || refreshing;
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
  const reason = useCatalogReason();
  const selection = trpc.mMarket.updateProducts.useMutation({
    onError: (error) => toast({ variant: "error", description: translateError(errors, error) }),
  });
  const onInclude = (storeId: string, productIds: string[], included = true) =>
    selection.mutate({ storeId, productIds, included }, { onSettled: refresh });
  const resolve = trpc.mMarket.drafts.catalogSelection.useMutation({ retry: false });
  busy = busy || adding || selection.isLoading || create.isLoading || resolve.isLoading;
  const t = useTranslations("mMarketPreparation");

  const { toast } = useToast();
  const searchId = useId();
  const mounted = useRef(false);
  const common = useTranslations("common");
  const draftText = useTranslations("mMarketDrafts");
  const photoJob = useDraftPhotoJob(refresh);
  const localJob = useCatalogLocalJob(!!projection, refreshView);
  busy = busy || localJob.running;
  const [pausedPage, setPausedPage] = useState<{
    id: string;
    offset: number;
    items: Report["unavailableSelections"];
  }>();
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
  const {
    categories,
    issues,
    readyCount: ready,
    includedCount,
    selectedTotal,
    scope,
    snapshotId,
  } = data;
  const { status } = filter;
  const activeStore = data.activeStore ?? "all";
  const category = live ? filter.category : data.activeCategory;
  const activeCategory = category === undefined ? "all" : `category:${category}`;
  const activeReason = live ? filter.reason : data.activeReason;
  const showFilters =
    filtersOpen || activeStore !== "all" || activeCategory !== "all" || !!activeReason;
  const filters = {
    ...filter,
    storeId: data.activeStore,
    category: data.activeCategory,
    reason: activeReason,
  };
  const reportFailure = (error: unknown) => {
    if (!mounted.current) return;
    toast({ variant: "error", description: translateError(errors, error as typeof resolve.error) });
    refresh();
  };
  const openWorkspace = async (failed = false) => {
    if (busy) return;
    try {
      const { scope: selection } = await resolve.mutateAsync({
        snapshotId,
        filters: failed ? { status: "all" } : filters,
        action: "prepare",
      });
      if (!mounted.current) return;
      if (!selection || (!failed && selection.count !== data.total)) throw new Error("conflict");
      setWorkspace({
        failed,
        selection: {
          snapshotId: selection.snapshotId,
          selectionId: selection.selectionId,
          projection: selection.projection,
          filter: selection.filters,
          count: selection.count,
        },
      });
    } catch (error) {
      reportFailure(error);
    }
  };
  const readSelection = async (action: "selectReady" | "photos") => {
    const additions: { storeId: string; productIds: string[] }[] = [];
    const photos: Pick<Product, "sku" | "name" | "barcodes" | "missingPhotos">[] = [];
    let offset: number | null = 0;
    while (offset !== null && mounted.current) {
      const part = await resolve.mutateAsync({ snapshotId, filters, action, offset, limit: 5000 });
      additions.push(...part.additions);
      photos.push(...part.photos);
      offset = part.nextOffset;
    }
    return { additions, photos };
  };
  const loadPaused = async (offset: number) => {
    if (busy) return;
    if (!offset) {
      setPausedPage(undefined);
      return;
    }
    try {
      const result = await resolve.mutateAsync({
        snapshotId,
        filters: { status: "all" },
        action: "unavailable",
        offset,
        limit: UNAVAILABLE_PAGE_SIZE,
      });
      if (mounted.current)
        setPausedPage({ id: snapshotId, offset, items: result.unavailableSelections });
    } catch (error) {
      reportFailure(error);
    }
  };
  const selectReady = async () => {
    if (busy || !scope.toAdd || data.duplicate) return;
    const choice = await confirm({
      title: b("choose", { count: scope.toAdd }),
      description: b("confirm", { stores: scope.storeCount }),
      confirmLabel: b("add"),
    });
    if (!choice || !mounted.current) return;
    setAdding(true);
    let updating = false;
    try {
      // Resolve the complete confirmed snapshot before changing the first branch.
      const { additions } = await readSelection("selectReady");
      if (!mounted.current) return;
      if (additions.reduce((n, row) => n + row.productIds.length, 0) !== scope.toAdd)
        throw new Error("conflict");
      updating = true;
      for (const { storeId, productIds: ids } of additions) {
        for (let offset = 0; offset < ids.length && mounted.current; offset += 5000) {
          await selection.mutateAsync({
            storeId,
            productIds: ids.slice(offset, offset + 5000),
            included: true,
          });
        }
      }
    } catch (error) {
      // The update mutation reports errors once a branch has started.
      if (mounted.current && !updating)
        toast({
          variant: "error",
          description: translateError(errors, error as typeof resolve.error),
        });
    } finally {
      if (mounted.current) {
        setAdding(false);
        refresh();
      }
    }
  };

  const downloadPhotoRequest = async () => {
    if (busy || downloading) return;
    setDownloading(true);
    let resolved = false;
    try {
      const { photos: supplierRows } = await readSelection("photos");
      if (!mounted.current) return;
      resolved = true;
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
    } catch (error) {
      if (!resolved) reportFailure(error);
      else toast({ variant: "error", description: t("downloadError") });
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
  const paused = pausedPage?.id === snapshotId ? pausedPage : undefined;
  const unavailable = paused?.items ?? data.unavailableSelections;
  const pausedOffset = paused?.offset ?? 0;
  const exclusions =
    !live && data.unavailableCount ? (
      <details className="rounded-lg border border-border p-3 text-sm">
        <summary className="cursor-pointer font-medium text-destructive">
          {b("paused", { count: data.unavailableCount })}
        </summary>
        <div key={pausedOffset} className="mt-2 max-h-56 divide-y divide-border overflow-y-auto">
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
        <CatalogPager
          label={b("paused", { count: data.unavailableCount })}
          page={1 + pausedOffset / UNAVAILABLE_PAGE_SIZE}
          pageSize={UNAVAILABLE_PAGE_SIZE}
          total={data.unavailableCount}
          disabled={busy}
          onChange={(index) => void loadPaused((index - 1) * UNAVAILABLE_PAGE_SIZE)}
        />
      </details>
    ) : null;
  if (
    !data.total &&
    !live &&
    !refreshing &&
    !pending &&
    !search &&
    !filter.storeId &&
    filter.category === undefined &&
    !filter.reason &&
    status === "all"
  ) {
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
        disabled={
          editorBlocked || create.isLoading || adding || selection.isLoading || resolve.isLoading
        }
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
          thumbnailUrl: product.thumbnailUrl,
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
  const empty = (
    <div className="flex flex-wrap items-center gap-2 p-4 text-sm text-muted-foreground">
      <span role="status">{t("noMatches")}</span>
      <Button
        variant="ghost"
        onClick={() => {
          changeFilter({
            storeId: undefined,
            category: undefined,
            status: "all",
            reason: undefined,
          });
          setSearch("");
        }}
      >
        {c("clear")}
      </Button>
    </div>
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{c("isolated")}</p>
      <CatalogLocalJobNotice state={localJob} />
      <DraftPhotoJobNotice
        state={photoJob}
        onFailures={busy ? undefined : () => void openWorkspace(true)}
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
      {!live && data.omitted ? <p role="alert">{c("omitted", { count: data.omitted })}</p> : null}
      {editing ? (
        <Editor
          product={editing}
          close={(saved) => {
            setEditing(undefined);
            if (!editing.revision) refresh();
            else if (saved) {
              if (projection) refreshView();
              else refresh();
            }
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
            ["all", data.searchedCount],
            ["ready", ready],
            ["needsData", data.searchedCount - ready],
            ["selected", includedCount],
          ] as const
        ).map(([key, n]) => (
          <Button
            type="button"
            key={key}
            variant="ghost"
            className="shrink-0 gap-1 px-2 aria-pressed:bg-primary/10 aria-pressed:text-primary max-sm:h-12 max-sm:flex-col max-sm:gap-0 max-sm:px-0 max-sm:text-xs"
            aria-pressed={status === key}
            disabled={live}
            onClick={() => {
              changeFilter({ status: key, reason: undefined });
            }}
          >
            {c(key)}
            {!live ? (
              <span className="tabular-nums max-sm:text-base max-sm:font-semibold">{n}</span>
            ) : null}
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
              maxLength={200}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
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
                changeFilter({
                  storeId: undefined,
                  category: undefined,
                  status: "all",
                  reason: undefined,
                });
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
                changeFilter({
                  storeId: value === "all" ? undefined : value,
                  category: undefined,
                  status: "all",
                  reason: undefined,
                });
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
              disabled={live}
              value={activeCategory}
              onValueChange={(v) => {
                changeFilter({ category: v === "all" ? undefined : v.slice(9), reason: undefined });
              }}
            >
              <SelectTrigger aria-label={t("category")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("allCategories")}</SelectItem>
                {(live && category !== undefined ? [category] : categories).map((name) => (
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
              disabled={live}
              value={activeReason ?? "all"}
              onValueChange={(key) => {
                changeFilter({
                  reason: issues.find((issue) => issue === key),
                  status: key === "all" ? status : "needsData",
                });
              }}
            >
              <SelectTrigger aria-label={c("reason")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{c("any")}</SelectItem>
                {(live && activeReason ? [activeReason] : issues).map((key) => (
                  <SelectItem value={key} key={key}>
                    {reason(key)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {!live ? (
          <p className="text-sm font-medium tabular-nums" role="status" aria-busy={pending}>
            {pending && !refreshing ? <Spinner className="mr-2 inline-block" /> : null}
            {b("summary", { products: scope.products, pairs: scope.pairs })}
            {scope.pairs !== scope.available ? (
              <span className="text-muted-foreground">
                {" "}
                · {b("available", { count: scope.available })}
              </span>
            ) : null}
          </p>
        ) : null}
        <CatalogProgress report={data} retry={refresh} busy={pending} />
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:grow">
        {data.total ? (
          <Button
            type="button"
            disabled={busy}
            variant="primary"
            onClick={() => void openWorkspace()}
          >
            {live ? c("preparePending") : c("prepare", { count: data.total })}
          </Button>
        ) : null}
        {!live && scope.toAdd > 0 && !data.duplicate ? (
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
          !live && allowReview && selectedTotal > 0 ? (
            <Button
              variant="secondary"
              disabled={
                busy ||
                data.duplicate ||
                data.limited ||
                !!data.omitted ||
                data.unavailableCount > 0
              }
              onClick={() => setReview(true)}
            >
              {c("review", { count: selectedTotal })}
            </Button>
          ) : null
        ) : (
          <Button onClick={configure}>{c("connection")}</Button>
        )}
        {!live && data.supplierCount ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void downloadPhotoRequest()}
            disabled={busy || downloading}
            className="max-w-full self-stretch whitespace-normal sm:self-auto"
          >
            {downloading ? <Spinner /> : <DownloadIcon className="h-4 w-4" aria-hidden />}
            {t("downloadPhotoRequest")}
          </Button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <ResponsiveDataList
          items={data.rows}
          page={page}
          totalItems={data.total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
          getKey={(item) => item.productId}
          compactPagination
          scrollToTopOnPageChange="instant"
          defaultPageSize={pageSize}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          mobileItemsClassName="divide-y divide-border"
          empty={empty}
          renderDesktop={(items) =>
            items.length ? (
              <Table className="table-fixed" sortable={false}>
                <TableHeader>
                  <TableRow>
                    <TableHead className={live ? "w-[56%]" : "w-[32%]"} wrap>
                      {t("product")}
                    </TableHead>
                    <TableHead className={live ? undefined : "w-[25%]"} wrap>
                      {b("heading")}
                    </TableHead>
                    {!live ? <TableHead wrap>{t("status")}</TableHead> : null}
                    {!live ? (
                      <TableHead className="w-24 text-right" wrap>
                        {c("selection")}
                      </TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((product) => (
                    <TableRow key={product.productId}>
                      <TableCell className="whitespace-normal">{productTitle(product)}</TableCell>
                      <TableCell className="whitespace-normal break-words text-muted-foreground">
                        {storeNames(product)}
                      </TableCell>
                      {!live ? (
                        <TableCell className="whitespace-normal">
                          <ProductIssues product={product} />
                        </TableCell>
                      ) : null}
                      {!live ? <TableCell>{actions(product)}</TableCell> : null}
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
              {!live ? (
                <div className="flex items-center justify-between gap-2">
                  <ProductIssues product={product} />
                  {actions(product)}
                </div>
              ) : null}
            </div>
          )}
        />
      </div>
    </div>
  );
};

export const MMarketCatalogPreparation = (props: Props) => {
  const t = useTranslations("mMarketPreparation");
  const controls = useCatalogWindow();
  const { workspace, setWorkspace, query, pending, refresh, refreshError } = controls;
  if (workspace)
    return (
      <CatalogDrafts
        autoPrepare={!workspace.failed}
        initialFilter={workspace.failed ? "batchFailed" : undefined}
        selection={workspace.selection}
        back={() => {
          setWorkspace(undefined);
          if (workspace.selection.projection) controls.refreshView();
          else refresh();
        }}
      />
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
      {refreshError ? (
        <QueryErrorState error={refreshError} onRetry={refresh} />
      ) : query.isError ? (
        <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      <PreparationResults
        {...props}
        busy={props.busy || pending || query.isError || !!refreshError}
        data={query.data}
        controls={controls}
      />
    </>
  );
};
