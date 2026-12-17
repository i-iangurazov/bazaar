"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ClipboardIcon, DownloadIcon } from "@/components/icons";
import { QueryErrorState } from "@/components/query-error-state";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import type { MMarketPreparation } from "@/server/services/mMarketPreparation";

type Product = MMarketPreparation["rows"][number];
type StatusFilter = "all" | "withPhotos" | "ready" | "needsData" | "needsPhotos";

const STATUS_OPTIONS: StatusFilter[] = ["all", "withPhotos", "ready", "needsData", "needsPhotos"];
const PAGE_SIZE_OPTIONS = [10, 25, 50];

const ProductIssues = ({ product }: { product: Product }) => {
  const t = useTranslations("mMarketPreparation");
  if (!product.issues.length) {
    return <Badge variant="success">{t("readyRow")}</Badge>;
  }
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t("status")}>
      {product.issues.map((issue) => (
        <li key={issue} className="min-w-0">
          <Badge variant="muted" className="whitespace-normal text-start">
            {t(`issues.${issue}`, { count: product.missingPhotos })}
          </Badge>
        </li>
      ))}
    </ul>
  );
};

type SelectionProps = {
  onInclude?: (storeId: string, productIds: string[]) => void;
  busy?: boolean;
};

const PreparationResults = ({ data, onInclude, busy }: SelectionProps & { data: MMarketPreparation }) => {
  const t = useTranslations("mMarketPreparation");
  const format = useFormatter();
  const { toast } = useToast();
  const searchId = useId();
  const mounted = useRef(false);
  const [search, setSearch] = useState("");
  const [storeId, setStoreId] = useState("all");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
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
        : data.rows.filter((row) => row.storeIds.includes(activeStore)),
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
  const ready = group.filter((row) => !row.issues.length).length;
  const photoRequests = group.filter((row) => row.missingPhotos > 0).length;
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filtered = group.filter((row) => {
    if (status === "withPhotos" && row.missingPhotos > 0) return false;
    if (status === "ready" && row.issues.length) return false;
    if (status === "needsData" && !row.issues.length) return false;
    if (status === "needsPhotos" && !row.missingPhotos && !row.issues.includes("invalidPhotoLinks"))
      return false;
    return (
      !normalizedSearch ||
      [row.name, row.sku, ...row.barcodes].some((value) =>
        value.toLocaleLowerCase().includes(normalizedSearch),
      )
    );
  });
  const readyIds = filtered.filter((row) => !row.issues.length).map((row) => row.productId);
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
          ...Array.from({ length: data.requiredPhotos }, (_, index) =>
            t("photoColumn", { number: index + 1 }),
          ),
        ],
        rows: supplierRows.map((row) => [
          row.sku,
          row.barcodes.join(", "),
          row.name,
          String(row.missingPhotos),
          ...Array<string>(data.requiredPhotos).fill(""),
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
        <Button asChild variant="secondary">
          <a href="#m-market-branches">{t("mapBranches")}</a>
        </Button>
      </div>
    );
  }
  if (!data.rows.length) {
    return (
      <p
        role="status"
        className="rounded-lg border border-border p-4 text-sm text-muted-foreground"
      >
        {t("noStock")}
      </p>
    );
  }

  const productTitle = (product: Product) => (
    <div className="min-w-0">
      <p className="break-words font-medium">{product.name || t("unnamedProduct")}</p>
      {product.sku ? (
        <p className="mt-0.5 break-all text-xs text-muted-foreground">{product.sku}</p>
      ) : null}
    </div>
  );
  const storeNames = (product: Product) => product.storeIds.map((id) => stores.get(id)).join(", ");
  const empty = (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      {t("noMatches")}
    </p>
  );

  return (
    <div className="space-y-4">
      {data.hasDuplicateBranches ? (
        <p role="status" className="rounded-lg border border-border bg-secondary p-3 text-sm">
          {t("duplicateBranches")}
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        {(
          [
            ["checked", group.length],
            ["ready", ready],
            ["needsData", group.length - ready],
            ["withPhotos", group.length - photoRequests],
          ] as const
        ).map(([label, count]) => (
          <div
            key={label}
            className="flex min-w-0 flex-col-reverse justify-end gap-1 rounded-lg border border-border bg-muted/25 p-3"
          >
            <dt className="text-xs text-muted-foreground">{t(`counts.${label}`)}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{format.number(count)}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="col-span-2 min-w-0 space-y-1.5 xl:col-span-1">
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
        <div className="min-w-0 space-y-1.5">
          <p className="text-xs font-medium">{t("branch")}</p>
          <Select
            value={activeStore}
            onValueChange={(value) => {
              setStoreId(value);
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
          <Select value={activeCategory} onValueChange={setCategory}>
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
          <p className="text-xs font-medium">{t("status")}</p>
          <Select value={status} onValueChange={(value) => setStatus(value as StatusFilter)}>
            <SelectTrigger aria-label={t("status")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  {t(`filters.${option}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">
          {activeStore === "all" && readyIds.length > 0 && onInclude ? t("chooseBranch") : t("moderation")}
        </p>
        {onInclude && activeStore !== "all" && readyIds.length > 0 && !data.hasDuplicateBranches ? (
          readyIds.length > 5_000 ? (
            <p role="status" className="text-sm">{t("narrowSelection")}</p>
          ) : (
            <Button
              type="button"
              disabled={busy}
              className="w-full sm:w-auto"
              onClick={() => onInclude(activeStore, readyIds)}
            >
              {t("includeReady", { count: readyIds.length })}
            </Button>
          )
        ) : null}
        {supplierRows.length ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void downloadPhotoRequest()}
            disabled={downloading}
            className="shrink-0 self-stretch sm:self-auto"
          >
            {downloading ? <Spinner /> : <DownloadIcon className="h-4 w-4" aria-hidden />}
            {t("downloadPhotoRequest")}
          </Button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <ResponsiveDataList
          key={JSON.stringify([activeStore, activeCategory, status, normalizedSearch])}
          items={filtered}
          getKey={(item) => item.productId}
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
                      {t("inStockAt")}
                    </TableHead>
                    <TableHead wrap>{t("status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((product) => (
                    <TableRow key={product.productId}>
                      <TableCell className="whitespace-normal align-top">
                        {productTitle(product)}
                      </TableCell>
                      <TableCell className="whitespace-normal break-words align-top text-muted-foreground">
                        {storeNames(product)}
                      </TableCell>
                      <TableCell className="whitespace-normal align-top">
                        <ProductIssues product={product} />
                      </TableCell>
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
              <p className="break-words text-xs text-muted-foreground">{storeNames(product)}</p>
              <ProductIssues product={product} />
            </div>
          )}
        />
      </div>
    </div>
  );
};

export const MMarketCatalogPreparation = ({ onInclude, busy }: SelectionProps) => {
  const t = useTranslations("mMarketPreparation");
  const [started, setStarted] = useState(false);
  const panelId = useId();
  const query = trpc.mMarket.preparation.useQuery(undefined, {
    enabled: started,
    retry: false,
    refetchOnWindowFocus: false,
  });

  return (
    <Card id="m-market-preparation" className="bazaar-admin-surface scroll-mt-24">
      <CardHeader className="bazaar-admin-section-header flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2 text-lg">
            <ClipboardIcon className="h-5 w-5 shrink-0 text-primary" aria-hidden />
            {t("title")}
          </CardTitle>
          <p className="text-sm text-muted-foreground">{t("description")}</p>
        </div>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {started ? (
            <Button
              type="button"
              variant="secondary"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {query.isFetching ? <Spinner /> : null}
              {t("refresh")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant={started ? "ghost" : "primary"}
            className={started ? "" : "w-full sm:w-auto"}
            aria-expanded={started}
            aria-controls={panelId}
            onClick={() => setStarted(!started)}
          >
            {t(started ? "collapse" : "start")}
          </Button>
        </div>
      </CardHeader>
      {started ? (
        <CardContent id={panelId} aria-busy={query.isFetching}>
          {query.isError ? (
            <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : query.data ? (
            <PreparationResults data={query.data} onInclude={onInclude} busy={busy || query.isFetching} />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("loading")}
            </p>
          )}
        </CardContent>
      ) : (
        <div id={panelId} hidden />
      )}
    </Card>
  );
};
