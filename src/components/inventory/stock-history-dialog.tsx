"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatNumber } from "@/lib/i18nFormat";
import { formatMovementNote } from "@/lib/i18n/movementNote";
import { getStockMovementLabel } from "@/lib/i18n/status";
import { addBusinessDays, businessDateKey } from "@/lib/timezone";
import { translateError } from "@/lib/translateError";
import { trpc } from "@/lib/trpc";

const operations = ["transfer", "sale", "return", "receiving", "count", "adjustment", "writeOff"] as const;
const periods = ["all", "today", "lastThree", "custom"] as const;

export function StockHistoryDialog({
  productId, variantId, label, sku, initialStoreId, stores, onStoreChange, onOpenChange,
}: {
  productId: string;
  variantId?: string | null;
  label: string;
  sku?: string | null;
  initialStoreId: string;
  stores: readonly { id: string; name: string }[];
  onStoreChange?: (storeId: string) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("inventory");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const fieldId = useId();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [storeId, setStoreId] = useState(initialStoreId);
  const [operation, setOperation] = useState<"all" | (typeof operations)[number]>("all");
  const [period, setPeriod] = useState<(typeof periods)[number]>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const today = businessDateKey(new Date());
  const dateFrom = period === "today" ? today
    : period === "lastThree" ? addBusinessDays(today, -2) : period === "custom" ? from || undefined : undefined;
  const dateTo = period === "today" || period === "lastThree" ? today
    : period === "custom" ? to || undefined : undefined;
  const validDates = !(dateFrom && dateTo && dateFrom > dateTo);
  const history = trpc.inventory.stockHistory.useInfiniteQuery({
    productId, storeId, variantId, dateFrom, dateTo,
    operation: operation === "all" ? undefined : operation,
  }, {
    enabled: Boolean(storeId) && validDates,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
  const pages = history.data?.pages;
  const items = pages?.flatMap((page) => page.items) ?? [];
  const unit = pages?.[0]?.unit;
  const latestBalance = pages?.[0]?.onHand;
  const returnTo = search ? `${pathname}?${search}` : pathname;
  const changeStore = (nextStoreId: string) => {
    setStoreId(nextStoreId);
    onStoreChange?.(nextStoreId);
  };
  const number = (value: number | null) => value === null ? tCommon("notAvailable")
    : formatNumber(value, locale, { maximumFractionDigits: 3 });
  const quantity = (value: number | null) => value === null ? number(value)
    : [number(value), unit].filter(Boolean).join(" ");
  const deltaLabel = (value: number) => `${value > 0 ? "+" : ""}${number(value)}`;
  const unitTitle = (title: string) => unit ? `${title}, ${unit}` : title;

  const movementDescription = (row: (typeof items)[number]) => (
    <div className="min-w-0 space-y-0.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-medium">
          {row.documentType === "STOCK_COUNT"
            ? t("stockHistory.operation.count") : getStockMovementLabel(t, row.movementType)}
        </span>
        <Link
          href={`${row.documentHref}?${new URLSearchParams({ returnTo }).toString()}`}
          className="max-w-full break-all text-sm font-medium text-primary underline-offset-2 hover:underline"
        >
          {row.documentNumber}
        </Link>
      </div>
      {row.variantName ? <p className="break-words text-xs text-muted-foreground">{row.variantName}</p> : null}
      {row.note ? <p className="break-words text-xs text-muted-foreground">{formatMovementNote(t, row.note)}</p> : null}
      {!row.recorded ? (
        <p className="text-xs text-muted-foreground">
          {t(row.onHandAfter === null ? "stockHistory.balanceUnavailable" : "stockHistory.calculated")}
        </p>
      ) : businessDateKey(row.createdAt) !== businessDateKey(row.eventAt) ? (
        <p className="text-xs text-muted-foreground">
          {t("stockHistory.documentDate", { date: formatDateTime(row.createdAt, locale) })}
        </p>
      ) : null}
    </div>
  );

  return (
    <Modal
      open
      mobileSheet
      onOpenChange={onOpenChange}
      title={t("stockHistory.title")}
      subtitle={[label, sku].filter(Boolean).join(" · ")}
      className="sm:max-w-5xl"
      bodyClassName="p-0 sm:p-0"
    >
      <div className="grid grid-cols-2 items-end gap-3 border-b border-border px-4 py-4 sm:grid-cols-4 sm:px-5">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${fieldId}-store`}>{t("stockHistory.store")}</Label>
          {stores.length > 1 ? (
            <Select value={storeId} onValueChange={changeStore}>
              <SelectTrigger id={`${fieldId}-store`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : (
            <div id={`${fieldId}-store`} className="flex min-h-10 items-center break-words text-sm font-medium">
              {stores.find((store) => store.id === storeId)?.name ?? tCommon("notAvailable")}
            </div>
          )}
        </div>
        <div className="col-start-2 row-start-1 min-w-0 sm:col-start-4 sm:text-end">
          <p className="text-xs text-muted-foreground">{t("stockHistory.current")}</p>
          <p className="text-2xl font-semibold tabular-nums text-primary">
            {latestBalance === undefined ? tCommon("notAvailable") : quantity(latestBalance)}
          </p>
        </div>
        <div className="min-w-0 space-y-1 sm:col-start-2 sm:row-start-1">
          <Label htmlFor={`${fieldId}-period`}>{t("stockHistory.periodLabel")}</Label>
          <Select value={period} onValueChange={(value: (typeof periods)[number]) => setPeriod(value)}>
            <SelectTrigger id={`${fieldId}-period`} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {periods.map((value) => <SelectItem key={value} value={value}>{t(`stockHistory.period.${value}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1 sm:col-start-3 sm:row-start-1">
          <Label htmlFor={`${fieldId}-operation`}>{t("stockHistory.operationLabel")}</Label>
          <Select value={operation} onValueChange={(value: typeof operation) => setOperation(value)}>
            <SelectTrigger id={`${fieldId}-operation`} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("stockHistory.operation.all")}</SelectItem>
              {operations.map((value) => <SelectItem key={value} value={value}>{t(`stockHistory.operation.${value}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {period === "custom" ? (
          <>
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${fieldId}-from`}>{t("stockHistory.dateFrom")}</Label>
              <Input id={`${fieldId}-from`} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${fieldId}-to`}>{t("stockHistory.dateTo")}</Label>
              <Input id={`${fieldId}-to`} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
          </>
        ) : null}
      </div>

      {!validDates ? (
        <p role="alert" className="p-4 text-sm text-danger">{t("stockHistory.invalidDates")}</p>
      ) : history.isLoading ? (
        <div role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner className="h-4 w-4" />{tCommon("loading")}
        </div>
      ) : history.error && !items.length ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-4">
          <span className="text-sm text-danger">{translateError(tErrors, history.error)}</span>
          <Button type="button" variant="secondary" onClick={() => void history.refetch()}>{tCommon("tryAgain")}</Button>
        </div>
      ) : !items.length ? (
        <p className="p-4 text-sm text-muted-foreground">{t("noMovements")}</p>
      ) : (
        <>
          <div className="hidden md:block">
            <Table className="table-fixed" sortable={false}>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead className="w-[18%] pl-5">{t("stockHistory.posted")}</TableHead>
                  <TableHead className="w-[29%]">{t("stockHistory.document")}</TableHead>
                  <TableHead className="w-[17%]">{t("stockHistory.author")}</TableHead>
                  <TableHead className="text-end" wrap>{unitTitle(t("stockHistory.before"))}</TableHead>
                  <TableHead className="text-end" wrap>{unitTitle(t("stockHistory.change"))}</TableHead>
                  <TableHead className="pr-5 text-end" wrap>{unitTitle(t("stockHistory.after"))}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-normal pl-5 text-xs text-muted-foreground">{formatDateTime(row.eventAt, locale)}</TableCell>
                    <TableCell className="whitespace-normal">{movementDescription(row)}</TableCell>
                    <TableCell className="whitespace-normal break-words">{row.authorName ?? tCommon("notAvailable")}</TableCell>
                    <TableCell className="text-end tabular-nums">{number(row.onHandBefore)}</TableCell>
                    <TableCell className={`text-end tabular-nums ${row.qtyDelta > 0 ? "font-medium text-success" : ""}`}>{deltaLabel(row.qtyDelta)}</TableCell>
                    <TableCell className="bg-muted/40 pr-5 text-end font-semibold tabular-nums">{number(row.onHandAfter)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y divide-border md:hidden">
            {items.map((row) => (
              <li key={row.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  {movementDescription(row)}
                  <time dateTime={row.eventAt.toISOString()} className="text-xs text-muted-foreground">
                    {formatDateTime(row.eventAt, locale)}
                  </time>
                </div>
                <p className="break-words text-xs text-muted-foreground">{row.authorName ?? tCommon("notAvailable")}</p>
                <dl className="grid grid-cols-3 divide-x divide-border rounded-md bg-muted/60">
                  <div className="min-w-0 px-2 py-1.5"><dt className="text-xs text-muted-foreground">{t("stockHistory.before")}</dt><dd className="break-words tabular-nums">{quantity(row.onHandBefore)}</dd></div>
                  <div className="min-w-0 px-2 py-1.5"><dt className="text-xs text-muted-foreground">{t("stockHistory.change")}</dt><dd className={`break-words tabular-nums ${row.qtyDelta > 0 ? "text-success" : ""}`}>{[deltaLabel(row.qtyDelta), unit].filter(Boolean).join(" ")}</dd></div>
                  <div className="min-w-0 px-2 py-1.5"><dt className="text-xs text-muted-foreground">{t("stockHistory.after")}</dt><dd className="break-words font-semibold tabular-nums">{quantity(row.onHandAfter)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
            <p className="text-xs text-muted-foreground" aria-live="polite">{t("stockHistory.loaded", { count: items.length })}</p>
            {history.error ? <p role="alert" className="text-xs text-danger">{translateError(tErrors, history.error)}</p> : null}
            {history.hasNextPage || history.error ? (
              <Button
                type="button"
                variant="secondary"
                disabled={history.isFetching}
                onClick={() => void (history.hasNextPage ? history.fetchNextPage() : history.refetch())}
              >
                {history.isFetchingNextPage ? <Spinner className="h-4 w-4" /> : null}
                {t(history.error ? "stockHistory.retry" : "stockHistory.more")}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </Modal>
  );
}
