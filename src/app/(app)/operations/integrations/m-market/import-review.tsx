"use client";

import { ModerationAssistant, SingleDraft } from "./moderation-assistant";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { QueryErrorState } from "@/components/query-error-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { MMarketCsvError } from "@/lib/mMarketCsv";
import { IconButton } from "@/components/ui/icon-button";
import { SearchIcon, ExternalLinkIcon, UploadIcon } from "@/components/icons";
import { trpc } from "@/lib/trpc";
import type { MMarketImportWarning } from "@/lib/mMarketReceipt";
import {
  compareMMarketModerationCsv,
  compareModerationPaste,
  compareSellerSelection,
  MMARKET_MODERATION_MAX_BYTES,
  type MMarketModerationStatus,
} from "@/lib/mMarketModeration";

function Guide({ jobId, categoryV2Id }: { jobId: string; categoryV2Id: number }) {
  const t = useTranslations("mMarketSettings.review");
  const guide = trpc.mMarket.characteristics.useMutation({ retry: false });
  return (
    <div className="mt-2">
      <Button
        variant="secondary"
        size="sm"
        disabled={guide.isLoading}
        aria-expanded={!!guide.data}
        onClick={() => (guide.data ? guide.reset() : guide.mutate({ jobId, categoryV2Id }))}
      >
        {guide.isLoading ? <Spinner className="h-4 w-4" /> : null}
        {t(guide.data ? "hide" : guide.error ? "retry" : "guide")}
      </Button>
      {guide.error ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {t("unavailable")}
        </p>
      ) : null}
      {guide.data ? (
        <div className="mt-3 space-y-2 rounded-lg bg-secondary p-3 text-sm" role="status">
          <p className="text-muted-foreground">{t(guide.data.partial ? "partial" : "advice")}</p>
          {!guide.data.items.length ? <p>{t("noFields")}</p> : null}
          {guide.data.items.map((field) => (
            <div key={field.name}>
              <span className="font-medium">{field.name}</span>
              {field.values.length ? <p>{field.values.join(" · ")}</p> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Warnings({
  items,
  jobId,
  canLookup,
}: {
  items: MMarketImportWarning[];
  jobId: string;
  canLookup: boolean;
}) {
  const t = useTranslations("mMarketSettings.review");
  const groups = new Map<string, MMarketImportWarning[]>();
  for (const item of items) {
    const key = JSON.stringify([item.categoryId, item.merchantCategory, item.categoryName]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const [active, setActive] = useState<string | null>(
    () =>
      [...groups].find(([, group]) => group.some((w) => w.code !== "NO_CATEGORY_V2"))?.[0] ?? null,
  );
  const [expanded, setExpanded] = useState(false);
  // Present one next step per category, with unmatched groups behind a disclosure.
  const pending = items.filter((w) => w.code === "NO_CATEGORY_V2");
  return (
    <div className="divide-y divide-border text-sm [overflow-wrap:anywhere]">
      {pending.length ? (
        <div className="pb-4">
          <Button
            variant="link"
            className="h-auto w-full justify-between whitespace-normal px-0 py-1 text-left font-medium"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {t("mapping", { count: pending.length })}
            <span aria-hidden>{expanded ? "−" : "+"}</span>
          </Button>
          <p className="text-muted-foreground">{t("mappingHint")}</p>
          {expanded ? (
            <ul className="mt-2 space-y-1">
              {pending.map((w, i) => (
                <li className="flex justify-between gap-3" key={i}>
                  <span>{w.merchantCategory ?? t("other")}</span>
                  <span className="shrink-0 tabular-nums">
                    {t("products", { count: w.products })}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {[...groups].map(([key, all]) => {
        const rows = all.filter((w) => w.code !== "NO_CATEGORY_V2");
        const first = rows[0];
        if (!first) return null;
        const name = first.categoryName ?? first.merchantCategory ?? t("other");
        return (
          <section key={key} className="py-1">
            <h3>
              <Button
                variant="link"
                className="h-auto min-h-10 w-full justify-between whitespace-normal px-0 py-2 text-left font-semibold"
                aria-expanded={key === active}
                onClick={() => setActive(key === active ? null : key)}
              >
                <span>
                  {first.merchantCategory && first.merchantCategory !== name
                    ? first.merchantCategory + " → "
                    : null}
                  {name}
                </span>
                <span aria-hidden>{key === active ? "−" : "+"}</span>
              </Button>
            </h3>
            <div hidden={key !== active}>
              <div className="space-y-2 pb-3">
                {(["CHARACTERISTIC_NOT_FOUND", "VALUE_NOT_FOUND", "OTHER"] as const).map((code) => {
                  const selected = rows.filter((w) => w.code === code);
                  if (!selected.length) return null;
                  return (
                    <div key={code}>
                      <p className="text-muted-foreground">{t(code)}</p>
                      <p>
                        {selected
                          .map(
                            (w) =>
                              [w.characteristic, w.value].filter(Boolean).join(" · ") +
                              (w.products > 1
                                ? " (" + t("products", { count: w.products }) + ")"
                                : ""),
                          )
                          .filter(Boolean)
                          .join(", ")}
                      </p>
                    </div>
                  );
                })}
                {canLookup && first.categoryId ? (
                  <Guide categoryV2Id={first.categoryId} jobId={jobId} />
                ) : null}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}

const states: MMarketModerationStatus[] = [
  "rejected",
  "inactive",
  "conflict",
  "unknown",
  "missing",
  "pending",
  "accepted",
  "extra",
];
export function Moderation({
  skus,
  importLogId,
  jobId,
  onFind,
}: {
  skus: string[] | null;
  jobId?: string;
  importLogId?: number;
  onFind: (sku: string) => void;
}) {
  const t = useTranslations("mMarketSettings.review");
  const picker = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<ReturnType<typeof compareMMarketModerationCsv>>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  const [filter, setFilter] = useState<MMarketModerationStatus>("rejected");
  const [limit, setLimit] = useState(25);
  const [mode, setMode] = useState<"rows" | "rejected" | "inactive">("rows");
  const [reason, setReason] = useState("");
  const [changeSource, setChangeSource] = useState(false);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const [edited, setEdited] = useState<string[]>([]);
  const [single, setSingle] = useState<string>();
  async function read(file?: File) {
    setEdited([]);
    setSingle(undefined);
    setResult(undefined);
    setBusy(true);
    setError(undefined);
    try {
      if (!skus || (file?.size ?? 0) > MMARKET_MODERATION_MAX_BYTES) throw Error();
      const next = file
        ? compareMMarketModerationCsv(await file.text(), skus)
        : mode === "rows"
          ? compareModerationPaste(text, skus)
          : compareSellerSelection(text, skus, mode, reason);
      setText("");
      setReason("");
      setMode("rows");
      setPaste(false);
      setChangeSource(false);
      setFilter(states.find((s) => next.counts[s] > 0) ?? "unknown");
      setLimit(25);
      setResult(next);
    } catch (e) {
      setError(
        e instanceof MMarketCsvError && (e.code === "row" || e.code === "columns")
          ? t(e.code, { row: e.dataRow ?? 0 })
          : t("invalid"),
      );
    } finally {
      setBusy(false);
    }
  }
  const rows = result?.rows.filter((r) => r.status === filter) ?? [];
  const done = new Set(edited);
  const remaining = rows.filter((r) => !done.has(r.sku));
  return (
    <div className="space-y-4 text-sm">
      {result ? (
        <Button
          variant="link"
          size="sm"
          onClick={() => setChangeSource(!changeSource)}
          aria-expanded={changeSource}
        >
          {t("changeSource")}
        </Button>
      ) : null}
      <div hidden={!!result && !changeSource} className="space-y-3">
        <Button asChild variant="link">
          <a href="https://crm.m-market.kg/catalog" target="_blank" rel="noopener noreferrer">
            {t("seller")} <ExternalLinkIcon className="h-4 w-4" />
          </a>
        </Button>
        {skus?.length ? (
          <>
            <div className="space-y-1">
              <p className="font-medium">{t("compare", { count: skus.length })}</p>
              <p className="text-muted-foreground">{t("instructions")}</p>
            </div>
            <Input
              ref={picker}
              className="hidden"
              type="file"
              accept=".csv,.tsv,text/csv,text/tab-separated-values"
              disabled={busy}
              aria-label={t("file")}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void read(f);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => picker.current?.click()}>
                {busy ? <Spinner className="h-4 w-4" /> : <UploadIcon className="h-4 w-4" />}
                {t("file")}
              </Button>
              <Button
                variant="secondary"
                aria-expanded={paste}
                disabled={busy}
                onClick={() => setPaste(!paste)}
              >
                {t("paste")}
              </Button>
            </div>
            {paste ? (
              <div className="space-y-2">
                <Select
                  value={mode}
                  onValueChange={(v) => {
                    setMode(v as typeof mode);
                    setReason("");
                  }}
                >
                  <SelectTrigger aria-label={t("inputType")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["rows", "rejected", "inactive"] as const).map((m) => (
                      <SelectItem key={m} value={m}>
                        {t(
                          m === "rows"
                            ? "rows"
                            : m === "inactive"
                              ? "manualInactive"
                              : "manualRejected",
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Textarea
                  value={text}
                  aria-label={t("paste")}
                  rows={4}
                  placeholder={t(mode === "rows" ? "sample" : "skuLines")}
                  onChange={(e) => setText(e.target.value)}
                />
                {mode !== "rows" ? (
                  <Input
                    maxLength={250}
                    aria-label={t("comment")}
                    placeholder={t("comment")}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                ) : null}
                <Button disabled={!text.trim() || busy} onClick={() => void read()}>
                  {t("comparePaste")}
                </Button>
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="text-danger">
                {error}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      {skus?.length ? (
        <>
          {result ? (
            <div className="space-y-3">
              <p role="status" className="font-medium">
                {result.counts.missing
                  ? t("partialReport", {
                      count: skus.length - result.counts.missing,
                      total: skus.length,
                    })
                  : t("matched", { count: result.counts.accepted, total: skus.length })}
              </p>
              <div className="flex flex-wrap gap-2">
                {states
                  .filter((s) => result.counts[s] > 0)
                  .map((s) => (
                    <Button
                      key={s}
                      size="sm"
                      variant={filter === s ? "primary" : "secondary"}
                      aria-pressed={filter === s}
                      onClick={() => {
                        setFilter(s);
                        setLimit(25);
                      }}
                    >
                      {t(s)} · {result.counts[s]}
                    </Button>
                  ))}
              </div>
              {filter === "inactive" ? (
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer text-primary">{t("ask")}</summary>
                  <p className="my-2">{t("inactiveHint")}</p>
                  <Textarea
                    readOnly
                    aria-label={t("ask")}
                    onFocus={(e) => e.currentTarget.select()}
                    value={t("letter", { skus: rows.map((r) => r.sku).join(", ") })}
                  />
                </details>
              ) : null}
              {edited.length ? (
                <p role="status" className="text-primary">
                  {t("changed", { count: edited.length })}
                </p>
              ) : null}
              {jobId && filter === "rejected" && remaining.length ? (
                <ModerationAssistant
                  rows={remaining}
                  importLogId={importLogId}
                  jobId={jobId}
                  onSaved={(ids) => setEdited((prev) => [...new Set([...prev, ...ids])])}
                />
              ) : null}
              {single && jobId ? (
                <SingleDraft
                  jobId={jobId}
                  sku={single}
                  close={(saved) => {
                    if (saved) setEdited((prev) => [...new Set([...prev, single])]);
                    setSingle(undefined);
                  }}
                />
              ) : null}
              <ul className="divide-y divide-border [overflow-wrap:anywhere]">
                {rows.slice(0, limit).map((r) => (
                  <li key={r.sku} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <span className="font-medium">{r.sku}</span>
                      {done.has(r.sku) ? (
                        <span className="ml-2 text-xs text-primary">{t("edited")}</span>
                      ) : null}
                      {r.reason ? <p className="text-muted-foreground">{r.reason}</p> : null}
                    </div>
                    {r.status !== "extra" && r.status !== "accepted" ? (
                      <IconButton
                        type="button"
                        variant="ghost"
                        icon={SearchIcon}
                        label={t("find", { sku: r.sku })}
                        onClick={() => (jobId ? setSingle(r.sku) : onFind(r.sku))}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {rows.length > limit ? (
                <Button variant="secondary" onClick={() => setLimit(limit + 25)}>
                  {t("more")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p>{t("legacy")}</p>
      )}
    </div>
  );
}

export function ImportReview({
  jobId,
  canLookup,
  onFind,
  onClose,
  initialModeration = false,
}: {
  initialModeration?: boolean;
  jobId: string;
  canLookup: boolean;
  onFind: (sku: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("mMarketSettings.review");
  const [tab, setTab] = useState<"issues" | "moderation">(
    initialModeration ? "moderation" : "issues",
  );
  const receipt = trpc.mMarket.receipt.useQuery(
    { jobId },
    { retry: false, refetchOnWindowFocus: false, cacheTime: 0 },
  );
  const data = receipt.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="md" className="aria-hidden:invisible">
        <DialogHeader>
          <DialogTitle>
            {t("title")}
            {data ? " №" + data.importLogId : ""}
          </DialogTitle>
          <DialogDescription>{t("note")}</DialogDescription>
        </DialogHeader>
        {data ? (
          <TabsList aria-label={t("title")} className="mx-5 shrink-0 sm:mx-6">
            {(["issues", "moderation"] as const).map((s) => (
              <TabsTrigger key={s} active={s === tab} onClick={() => setTab(s)}>
                {t(s)}
              </TabsTrigger>
            ))}
          </TabsList>
        ) : null}
        <DialogBody className="text-sm">
          {receipt.error ? (
            <QueryErrorState error={receipt.error} onRetry={() => void receipt.refetch()} />
          ) : receipt.isLoading ? (
            <div role="status">
              <Spinner className="h-5 w-5" />
              {t("loading")}
            </div>
          ) : (
            <>
              <div hidden={tab !== "issues"}>
                {data?.warningCount != null && data.productsWithWarnings != null ? (
                  <p className="mb-4 font-semibold tabular-nums">
                    {t("summary", {
                      count: data.warningCount,
                      products: data.productsWithWarnings,
                    })}
                  </p>
                ) : (
                  <p>{t("noReport")}</p>
                )}
                {data?.truncated ? (
                  <p role="alert" className="mb-4 text-muted-foreground">
                    {t("truncated")}
                  </p>
                ) : null}
                {data ? (
                  <Warnings items={data.warnings} jobId={jobId} canLookup={canLookup} />
                ) : null}
              </div>
              <div hidden={!!data && tab !== "moderation"}>
                <Moderation
                  jobId={canLookup ? jobId : undefined}
                  key={jobId}
                  onFind={onFind}
                  importLogId={data?.importLogId}
                  skus={data?.exportedSkus ?? null}
                />
              </div>
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
