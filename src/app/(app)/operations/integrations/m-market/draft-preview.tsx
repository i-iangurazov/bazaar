"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { BackIcon, ChevronRightIcon, EditIcon } from "@/components/icons";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { trpc } from "@/lib/trpc";
import type { previewDraftCatalog } from "@/server/services/mMarketDraftPreview";

type Report = Awaited<ReturnType<typeof previewDraftCatalog>>["report"];
type Row = Report["rows"][number];
type Reason = Row["reasons"][number];

export function useCatalogReason() {
  const t = useTranslations("mMarketDrafts");
  const p = useTranslations("mMarketPreparation");
  const reason = (key: Reason) => {
    switch (key) {
      case "unavailable":
        return t("channel.unavailable");
      case "quantity":
      case "incomplete":
      case "busy":
        return t(`preview.${key}`);
      case "absent":
      case "photoCheck":
      case "categoryCheck":
      case "templateCheck":
      case "stale":
        return t(key);
      case "manufacturer":
        return t("preview.missingMaker");
      default:
        return p(`issues.${key}`, { count: 1 });
    }
  };
  return reason;
}
export function DraftPreview({
  open: visibleDialog,
  close,
  edit,
}: {
  open: boolean;
  close: () => void;
  edit: (row: Row) => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const p = useTranslations("mMarketPreparation");
  const query = trpc.mMarket.drafts.preview.useQuery(undefined, {
    enabled: visibleDialog,
    staleTime: 0,
    retry: false,
    cacheTime: 0,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
  });
  const report = query.data;
  const [branch, setBranch] = useState<string>();
  const [filter, setFilter] = useState("all");
  const [term, setTerm] = useState("");
  const selected = report?.stores.find((s) => s.id === branch);
  const reason = useCatalogReason();
  const rows =
    report?.rows.filter(
      (row) =>
        (!selected || row.storeIds.includes(selected.id)) &&
        (row.name + " " + row.sku).toLowerCase().includes(term.toLowerCase().trim()),
    ) ?? [];
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const key of row.reasons.length ? row.reasons : ["pass"])
      counts.set(key, (counts.get(key) ?? 0) + 1);
  const visible = rows.filter(
    (r) =>
      filter === "all" ||
      (filter === "pass" ? !r.reasons.length : r.reasons.some((key) => key === filter)),
  );
  const empty = <p className="py-4 text-sm text-muted-foreground">{t("empty")}</p>;
  const render = (row: Row) => (
    <div className="flex items-center gap-2 py-3 text-sm" key={row.productId}>
      <div className="grid min-w-0 flex-1 gap-1 break-words sm:grid-cols-2 sm:items-center sm:gap-4">
        <div className="font-medium">
          {row.name}
          <span className="block text-xs font-normal text-muted-foreground">{row.sku}</span>
        </div>
        <span className={row.reasons.length ? "text-muted-foreground" : "text-primary"}>
          {row.reasons.length ? row.reasons.map(reason).join(" · ") : t("preview.pass")}
        </span>
      </div>
      {row.reasons.includes("absent") ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={t("edit", { sku: row.sku })}
          aria-label={t("edit", { sku: row.sku })}
          onClick={() => edit(row)}
        >
          <EditIcon className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </div>
  );
  const open = (id: string | undefined) => {
    setTerm("");
    setFilter("all");
    setBranch(id);
  };
  const branchButton = (
    name: string,
    id: string,
    count: number,
    passed: number,
    branchId?: string,
  ) => (
    <div key={id}>
      <Button
        type="button"
        variant="ghost"
        className="h-auto w-full justify-start gap-3 whitespace-normal px-1 py-3 text-left text-foreground"
        onClick={() => open(id)}
      >
        <span className="min-w-0 flex-1 break-words text-foreground">
          {name}
          {branchId ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">{branchId}</span>
          ) : null}
        </span>
        <span
          className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-secondary sm:block"
          aria-hidden
        >
          <span
            className="block h-full rounded-full bg-primary"
            style={{ width: (count ? (passed * 100) / count : 0) + "%" }}
          />
        </span>
        <span className="text-right font-semibold tabular-nums text-foreground sm:w-20">
          {passed} <span className="font-normal text-muted-foreground">/ {count}</span>
        </span>
        <ChevronRightIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
      </Button>
    </div>
  );
  return (
    <Dialog
      open={visibleDialog}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent size={branch ? "lg" : "md"}>
        <DialogHeader>
          <DialogTitle>
            {selected?.name ??
              (branch
                ? report?.limited
                  ? t("preview.accessible")
                  : p("allBranches")
                : t("preview.title"))}
          </DialogTitle>
          <DialogDescription>{t("preview.note")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 py-4">
          {query.isFetching ? (
            <div role="status" className="flex items-center gap-2 text-sm">
              <Spinner />
              {p("loading")}
            </div>
          ) : query.isError || !report ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              {t("loadError")}
              <Button type="button" variant="secondary" onClick={() => void query.refetch()}>
                {t("retry")}
              </Button>
            </div>
          ) : (
            <>
              {report.limited ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("preview.limited")}
                </p>
              ) : null}
              {report.duplicate ? (
                <p role="alert" className="text-sm text-destructive">
                  {p("duplicateBranches")}
                </p>
              ) : null}
              {report.omitted ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("preview.omitted", { count: report.omitted })}
                </p>
              ) : null}
              {!report.stores.length ? (
                <p className="text-sm">{p("noBranches")}</p>
              ) : !branch ? (
                <>
                  <p className="text-sm font-medium">{t("preview.ratio")}</p>
                  <div className="divide-y divide-border">
                    {branchButton(
                      report.limited ? t("preview.accessible") : p("allBranches"),
                      "*",
                      report.rows.length,
                      report.passed,
                    )}
                    {report.stores.map((s) =>
                      branchButton(s.name, s.id, s.count, s.passed, s.branchId),
                    )}
                  </div>
                </>
              ) : (
                <>
                  <Button type="button" size="sm" variant="ghost" onClick={() => open(undefined)}>
                    <BackIcon className="h-4 w-4" aria-hidden />
                    {t("preview.title")}
                  </Button>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      type="search"
                      aria-label={t("search")}
                      placeholder={t("search")}
                      value={term}
                      onChange={(e) => setTerm(e.target.value)}
                    />
                    <Select value={filter} onValueChange={setFilter}>
                      <SelectTrigger aria-label={t("filter")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">
                          {t("all")} · {rows.length}
                        </SelectItem>
                        {Array.from(
                          new Set([
                            "pass",
                            ...counts.keys(),
                            ...(filter === "all" ? [] : [filter]),
                          ]),
                        ).map((key) => (
                          <SelectItem key={key} value={key}>
                            {key === "pass" ? t("preview.pass") : reason(key as Reason)} ·{" "}
                            {counts.get(key) ?? 0}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {visible.length <= 10 ? (
                    visible.length ? (
                      <div className="divide-y divide-border">{visible.map(render)}</div>
                    ) : (
                      empty
                    )
                  ) : (
                    <ResponsiveDataList
                      key={JSON.stringify([term, filter])}
                      items={visible}
                      getKey={(r) => r.productId}
                      compactPagination
                      scrollToTopOnPageChange
                      defaultPageSize={10}
                      empty={empty}
                      renderDesktop={(items) =>
                        items.length ? (
                          <div className="divide-y divide-border">{items.map(render)}</div>
                        ) : (
                          empty
                        )
                      }
                      renderMobile={render}
                      mobileItemsClassName="divide-y divide-border"
                    />
                  )}
                </>
              )}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
