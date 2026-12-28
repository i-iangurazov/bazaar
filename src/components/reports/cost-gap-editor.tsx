"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ProductEditorSaveBar } from "@/components/product-editor-layout";
import { PriceInput } from "@/components/ui/price-input";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { formatDate, formatNumber } from "@/lib/i18nFormat";
import { baseAccountingCurrency, formatKgsMoney } from "@/lib/currencyDisplay";
import { manualUnitCost } from "@/lib/manualSalesCosts";
import { trpc } from "@/lib/trpc";
import { reportError } from "@/lib/reporting";
import type { SalesReportInput, SalesReportRow } from "@/server/services/reporting/sales";

type Draft = { row: SalesReportRow; value: string };
type Scope = Omit<
  SalesReportInput,
  "organizationId" | "storeIds" | "inventoryScope" | "groupCostGaps"
> & { storeId?: string };

export function CostGapEditor({
  rows,
  scope,
  store,
  disabled,
  onSaved,
  onRefresh,
}: {
  rows: SalesReportRow[];
  scope: Scope;
  store: string;
  disabled: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => void;
}) {
  const t = useTranslations("reporting");
  const common = useTranslations("common");
  const errors = useTranslations("errors");
  const locale = useLocale();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState<number>();
  const mutation = trpc.reports.enterMissingSalesCosts.useMutation({
    retry: false,
    onSuccess: async (result) => {
      setDrafts({});
      setConfirm(false);
      setSaved(result.updatedLines);
      await onSaved();
    },
  });
  const entries = Object.values(drafts);
  const valid =
    entries.length > 0 && entries.every((entry) => manualUnitCost.safeParse(entry.value).success);
  const busy = disabled || mutation.isLoading;
  const conflict = mutation.error?.data?.code === "CONFLICT";
  const lines = entries.reduce((total, entry) => total + entry.row.lineCount, 0);
  const change = (row: SalesReportRow, value: string) => {
    setSaved(undefined);
    setDrafts((previous) => {
      const next = { ...previous };
      if (value.trim()) next[row.key] = { row, value };
      else delete next[row.key];
      return next;
    });
  };
  const submit = () => {
    if (!valid || busy || conflict) return;
    mutation.mutate({
      scope,
      costs: entries.map(({ row, value }) => ({
        productId: row.productId!,
        variantKey: row.variantKey!,
        revision: row.costRevision!,
        lines: row.lineCount,
        unitCost: value,
      })),
    });
  };
  return (
    <>
      {saved !== undefined && (
        <p role="status" className="px-4 pt-4 text-sm font-medium text-primary sm:px-5">
          {t("filledMissingCosts", { count: saved })}
        </p>
      )}
      <div className="divide-y divide-border px-4 sm:px-5">
        {rows.map((row) => {
          const value = drafts[row.key]?.value ?? "";
          const invalid = !!value && !manualUnitCost.safeParse(value).success;
          const name = row.productId ? row.name : t("special.__unallocated__");
          return (
            <div
              key={row.key}
              className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-3 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto_10rem] sm:gap-x-6"
            >
              <div className="min-w-0">
                <div className="break-words text-sm font-medium">{name}</div>
                <div className="mt-0.5 break-words text-xs text-muted-foreground">{row.sku}</div>
              </div>
              {row.costRevision ? (
                <>
                  <div className="col-start-1 text-xs tabular-nums text-muted-foreground sm:col-start-2 sm:row-start-1">
                    {t("saleLines", { count: row.lineCount })} ·{" "}
                    {formatNumber(row.quantitySold, locale, {maximumFractionDigits: 6})}{" "}
                    {row.unit === "each" ? t("pieceUnit") : row.unit}
                  </div>
                  <div className="col-start-2 row-span-2 row-start-1 sm:col-start-3 sm:row-span-1">
                    <PriceInput
                      maxLength={32}
                      className="scroll-my-36 text-right tabular-nums sm:scroll-my-24"
                      aria-label={`${t("gapUnitCost")} · ${name} · ${row.sku ?? ""}`}
                      aria-invalid={invalid}
                      value={value}
                      disabled={busy || (!value && entries.length >= 100)}
                      onChange={(event) => change(row, event.target.value)}
                    />
                  </div>
                  {invalid && (
                    <p role="alert" className="col-span-full text-sm text-danger">
                      {t("invalidGapCost")}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  {row.kind === "return" ? t("gapReturn") : t("gapConflict")}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {entries.length > 0 && (
        <div className="border-t border-border px-4 py-3 pb-24 md:pb-3 sm:px-5">
          <ProductEditorSaveBar
            label={entries.length >= 100 ? t("costBatchLimit") : t("gapSelection", { count: entries.length, lines })}
            actions={
              <Button disabled={busy || !valid} onClick={() => {
                mutation.reset();
                setConfirm(true);
              }}>
                {t("checkCosts")}
              </Button>
            }
          />
        </div>
      )}
      <Modal
        open={confirm}
        title={t("checkCosts")}
        onOpenChange={(open) => {
          if (!mutation.isLoading) setConfirm(open);
        }}
        subtitle={`${store} · ${formatDate(scope.dateFrom, locale)} – ${formatDate(scope.dateTo, locale)}`}
      >
        <p className="text-sm">{t("gapWarning", { lines })}</p>
        <div className="my-3 divide-y divide-border">
          {entries.map(({ row, value }) => (
            <div key={row.key} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0 break-words">
                {row.name}
                <div className="text-xs text-muted-foreground">
                  {row.sku} · {t("saleLines", { count: row.lineCount })}
                </div>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">
                {valid
                  ? formatKgsMoney(manualUnitCost.parse(value), locale, baseAccountingCurrency)
                  : "—"}
              </span>
            </div>
          ))}
        </div>
        {mutation.error && (
          <p role="alert" className="mb-3 text-sm text-danger">
            {conflict ? t("costsChanged") : reportError(errors, mutation.error)}
          </p>
        )}
        <ModalFooter>
          <Button variant="ghost" disabled={mutation.isLoading} onClick={() => setConfirm(false)}>
            {common("cancel")}
          </Button>
          {conflict ? (
            <Button
              onClick={() => {
                setDrafts({});
                setConfirm(false);
                mutation.reset();
                onRefresh();
              }}
            >
              {t("refresh")}
            </Button>
          ) : (
            <Button disabled={!valid || busy} onClick={submit}>
              {mutation.isLoading ? common("loading") : t("fillMissingCostsConfirm")}
            </Button>
          )}
        </ModalFooter>
      </Modal>
    </>
  );
}
