"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { BaamIcon } from "@/components/baam-icon";
import { EditIcon, UploadIcon, ArrowRightIcon, ChevronRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { IconButton } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { InventoryProductThumbnail } from "@/components/inventory/inventory-line-presentation";
import {
  moderationTopic,
  moderationBatchSize,
  categoryAdvice,
  categoryMismatch,
} from "@/lib/baamModeration";
import { productPhotoAccept } from "@/lib/productImageUpload";
import { trpc } from "@/lib/trpc";
import type { reviewModerationDrafts } from "@/server/services/mMarketDrafts";
import type { DraftCategory } from "@/server/services/mMarketDraftCatalog";
import { CategoryPicker, Editor, uploadChannelPhoto } from "./catalog-drafts";

type Item = Awaited<ReturnType<typeof reviewModerationDrafts>>[number];
type Decision = { sku: string; reason: string | null; category?: string };
type Topic = ReturnType<typeof moderationTopic>;
type Group = { topic: Topic; items: Item[] };
type Props = {
  importLogId?: number;
  jobId: string;
  rows: Decision[];
  onSaved: (skus: string[]) => void;
};

function thumb(url: string | null) {
  return (
    <InventoryProductThumbnail
      imageUrl={url}
      className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white text-slate-600 [&>img]:object-contain"
    />
  );
}
export function ModerationAssistant({ jobId, importLogId, rows, onSaved }: Props) {
  const t = useTranslations("mMarketSettings.repair");
  const [page, setPage] = useState(0);
  const [group, setGroup] = useState<Group>();
  const review = trpc.mMarket.drafts.reviewModeration.useMutation({ retry: false });
  const decisions = new Map(rows.map((r) => [r.sku, r]));
  const groups = new Map<string, Group>();
  for (const item of review.data ?? []) {
    const row = decisions.get(item.sku);
    if (!row) continue;
    const topic = moderationTopic(row.reason);
    const key =
      topic === "photo"
        ? "photo:" + (item.coverKey ?? item.sku)
        : topic === "category"
          ? JSON.stringify([
              topic,
              item.kind,
              item.category,
              item.categoryConflict,
              item.sentCategory,
              item.suggestion?.id,
              row.category,
            ])
          : topic;
    if (!groups.has(key)) groups.set(key, { topic, items: [] });
    groups.get(key)!.items.push(item);
  }
  const pages = Math.ceil(rows.length / moderationBatchSize);
  const load = (index: number, source = rows) => {
    setPage(index);
    review.mutate({
      jobId,
      skus: source
        .slice(index * moderationBatchSize, (index + 1) * moderationBatchSize)
        .map((r) => r.sku),
    });
  };
  return (
    <div className="space-y-2">
      {!review.data ? (
        <Button
          variant="secondary"
          disabled={review.isLoading}
          onClick={() => load(Math.min(page, pages - 1))}
        >
          {review.isLoading ? <Spinner className="h-4 w-4" /> : <BaamIcon size={18} />}
          {t("analyze", { count: Math.min(rows.length, moderationBatchSize) })}
        </Button>
      ) : (
        <div className="rounded-xl bg-muted/50 px-3 py-2">
          <div className="flex items-center gap-2 py-1 font-medium text-primary">
            <BaamIcon size={18} />
            {t("groups", { count: groups.size })}
          </div>
          {[...groups.entries()]
            .sort((a, b) => b[1].items.length - a[1].items.length)
            .map(([key, g]) => {
              const first = g.items[0];
              return (
                <Button
                  key={key}
                  className="h-auto w-full justify-start whitespace-normal px-0 py-2 text-left text-foreground"
                  variant="ghost"
                  onClick={() => setGroup(g)}
                >
                  {thumb(first.cover)}
                  <span className="min-w-0 flex-1">
                    <span className="block">
                      {t(g.topic)} · {g.items.length}
                    </span>
                    <span className="block truncate font-normal text-muted-foreground">
                      {first.name}
                    </span>
                  </span>
                  <ChevronRightIcon className="h-4 w-4 shrink-0" />
                </Button>
              );
            })}
          {review.data.length <
          Math.min(rows.length - page * moderationBatchSize, moderationBatchSize) ? (
            <p role="status">{t("missing")}</p>
          ) : null}
          {pages > 1 ? (
            <div className="flex items-center justify-between">
              <Button variant="ghost" size="sm" disabled={!page} onClick={() => load(page - 1)}>
                {t("prev")}
              </Button>
              {page + 1} / {pages}
              <Button
                size="sm"
                variant="ghost"
                disabled={page + 1 >= pages}
                onClick={() => load(page + 1)}
              >
                {t("next")}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {review.error ? (
        <p role="alert" className="text-danger">
          {t("failed")}
        </p>
      ) : null}
      {group ? (
        <RepairGroup
          group={group}
          importLogId={importLogId}
          jobId={jobId}
          decisions={decisions}
          close={(retry) => {
            setGroup(undefined);
            if (retry) load(page);
          }}
          saved={(ids) => {
            setGroup(undefined);
            onSaved(ids);
            const next = rows.filter((r) => !ids.includes(r.sku));
            if (next.length > 0 && rows.length > moderationBatchSize)
              load(Math.min(page, Math.ceil(next.length / moderationBatchSize) - 1), next);
          }}
        />
      ) : null}
    </div>
  );
}
function RepairGroup({
  group,
  importLogId,
  jobId,
  decisions,
  close,
  saved,
}: {
  group: Group;
  importLogId?: number;
  jobId: string;
  decisions: Map<string, Decision>;
  close: (retry?: boolean) => void;
  saved: (ids: string[]) => void;
}) {
  const { items, topic } = group;
  const t = useTranslations("mMarketSettings.repair");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<Item>();
  const [picking, setPicking] = useState(false);
  const [category, setCategory] = useState<DraftCategory>();
  const [photo, setPhoto] = useState("");
  const [loaded, setLoaded] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [preview]);
  const file = useRef<HTMLInputElement>(null);
  const repair = trpc.mMarket.drafts.repairModeration.useMutation({ retry: false });
  const busy = uploading || repair.isLoading;
  const first = items[0];
  const remote = decisions.get(first.sku)?.category;
  const sent = first.sentCategory || t("unrecorded");
  const targets = items.filter((item) => selected.includes(item.sku));
  const differences = new Map<string, { origin: string; reported: string; skus: string[] }>();
  let differenceCount = 0;
  if (topic !== "category") {
    for (const item of preview ? targets : items) {
      const reported = decisions.get(item.sku)?.category;
      if (!reported || !categoryMismatch(item, reported)) continue;
      const origin = t(item.sentCategory ? "sent" : "current", {
        value: item.sentCategory || item.categoryName,
      });
      const key = JSON.stringify([origin, reported]);
      const group = differences.get(key) ?? { origin, reported, skus: [] };
      group.skus.push(item.sku);
      differences.set(key, group);
      differenceCount++;
    }
  }
  const canChoose = (item: Item) =>
    !item.locked &&
    (topic === "photo" ? !!item.cover : topic === "category" && item.categoryId !== category?.id);
  const eligible = items.filter(canChoose);
  const alternate =
    first.alternate && items.every((row) => row.alternate === first.alternate)
      ? first.alternate
      : null;
  const action =
    topic === "photo" && photo && loaded === photo
      ? { kind: "photo" as const, url: photo }
      : topic === "category" && category
        ? { kind: "category" as const, categoryId: category.id }
        : null;
  async function apply() {
    if (!action || !targets.length || !targets.every(canChoose) || busy || !preview) return;
    try {
      const result = await repair.mutateAsync({
        jobId,
        confirmed: true,
        targets: targets.map(({ sku, revision, fingerprint }) => ({ sku, revision, fingerprint })),
        change: action,
      });
      saved(result.saved);
    } catch {
      setPreview(false);
    }
  }
  async function upload(f: File) {
    setUploading(true);
    setPhoto("");
    setLoaded("");
    setError(false);
    try {
      setPhoto(await uploadChannelPhoto(f));
    } catch {
      setError(true);
    } finally {
      setUploading(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close(!!repair.error);
      }}
    >
      <DialogContent size="md" showClose={!busy} className="aria-hidden:invisible">
        <DialogHeader>
          <DialogTitle>
            {t(topic)} · {preview ? targets.length : items.length}
          </DialogTitle>
          <DialogDescription>
            {t(
              preview
                ? "only"
                : topic === "photo"
                  ? "photoHint"
                  : topic === "category"
                    ? categoryAdvice(first, remote)
                    : "otherHint",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody ref={panel} className="space-y-3 text-sm [overflow-wrap:anywhere]">
          {topic === "photo" && first.cover ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                {thumb(first.cover)}
                <ArrowRightIcon className="h-4 w-4 text-muted-foreground" />
                {photo ? (
                  <a
                    href={photo}
                    target="_blank"
                    rel="noopener noreferrer"
                    onLoadCapture={() => setLoaded(photo)}
                    onErrorCapture={() => {
                      setLoaded("");
                      setError(true);
                    }}
                    aria-label={t("newPhoto")}
                  >
                    {thumb(photo)}
                  </a>
                ) : null}
                {!preview ? (
                  <>
                    <input
                      ref={file}
                      type="file"
                      className="hidden"
                      accept={productPhotoAccept}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void upload(f);
                      }}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => file.current?.click()}
                    >
                      {uploading ? (
                        <Spinner className="h-4 w-4" />
                      ) : (
                        <UploadIcon className="h-4 w-4" />
                      )}
                      {t("upload")}
                    </Button>
                  </>
                ) : null}
              </div>
              {!preview && alternate ? (
                <Button
                  variant="link"
                  onClick={() => {
                    setLoaded("");
                    setPhoto(alternate);
                    setError(false);
                  }}
                  disabled={busy}
                >
                  {t("alternate")}
                </Button>
              ) : null}
              {error ? (
                <p role="alert" className="text-danger">
                  {t("photoError")}
                </p>
              ) : null}
            </div>
          ) : null}
          {topic === "category" ? (
            <div className="space-y-2">
              <p>{t("current", { value: first.category || "…" })}</p>
              <p className="text-muted-foreground">{t("sent", { value: sent })}</p>
              {remote ? <p>{t("remote", { value: remote })}</p> : null}
              {category ? (
                <p className="font-medium text-primary">
                  {t("proposed", { value: category.path })}
                </p>
              ) : null}
              {!preview ? (
                <>
                  {first.suggestion && !category ? (
                    <Button
                      className="h-auto whitespace-normal text-left"
                      variant="secondary"
                      onClick={() => {
                        setSelected([]);
                        setCategory(first.suggestion!);
                      }}
                    >
                      {t("suggest", { value: first.suggestion.path })}
                    </Button>
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-primary">{t("request")}</summary>
                    <Textarea
                      className="mt-2"
                      rows={5}
                      readOnly
                      onFocus={(e) => e.currentTarget.select()}
                      aria-label={t("request")}
                      value={t("categoryRequest", {
                        items: items.map((i) => i.sku + " (" + i.name + ")").join(", "),
                        path: first.category || "…",
                        remote: remote || "—",
                        sent,
                        receipt: String(importLogId ?? "—"),
                      })}
                    />
                  </details>
                  <Button variant="secondary" onClick={() => setPicking(true)}>
                    {t("pick")}
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
          {preview ? (
            <p className="font-medium">{t(topic === "photo" ? "checkPhoto" : "checkCategory")}</p>
          ) : eligible.length > 1 ? (
            <label className="flex items-center gap-3 py-1">
              <Checkbox
                checked={
                  targets.length === eligible.length
                    ? true
                    : targets.length
                      ? "indeterminate"
                      : false
                }
                onCheckedChange={(v) => setSelected(v === true ? eligible.map((x) => x.sku) : [])}
              />
              {t("select", { count: eligible.length })}
            </label>
          ) : null}
          {differenceCount ? (
            <details>
              <summary className="cursor-pointer text-primary">
                {t("alsoCheck", { count: differenceCount })}
              </summary>
              <ul className="divide-y divide-border">
                {[...differences.entries()].map(([key, difference]) => (
                  <li key={key} className="py-2">
                    <p>{difference.origin}</p>
                    <p>{t("remote", { value: difference.reported })}</p>
                    <p className="text-xs text-muted-foreground">{difference.skus.join(", ")}</p>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <ul className="divide-y divide-border">
            {(preview ? targets : items).map((item) => (
              <li className="flex items-center gap-2 py-2" key={item.sku}>
                <label className="flex min-w-0 flex-1 items-center gap-3">
                  {!preview && canChoose(item) ? (
                    <Checkbox
                      aria-label={item.sku}
                      checked={selected.includes(item.sku)}
                      onCheckedChange={(v) =>
                        setSelected((prev) =>
                          v === true ? [...prev, item.sku] : prev.filter((s) => s !== item.sku),
                        )
                      }
                    />
                  ) : null}
                  <span className="min-w-0">
                    <span className="block font-medium">{item.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.sku} · {decisions.get(item.sku)?.reason || t("unspecified")}
                    </span>
                    {item.locked ? <span className="block text-danger">{t("locked")}</span> : null}
                  </span>
                </label>
                {!preview ? (
                  <IconButton
                    variant="ghost"
                    icon={EditIcon}
                    label={t("edit", { sku: item.sku })}
                    disabled={busy}
                    onClick={() => setEditing(item)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
          {repair.error ? (
            <p role="alert" className="text-danger">
              {t("conflict")}
            </p>
          ) : null}
        </DialogBody>
        {eligible.length || preview ? (
          <DialogFooter>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => (preview ? setPreview(false) : close(!!repair.error))}
            >
              {t("back")}
            </Button>
            <Button
              disabled={busy || !targets.length || !action || !!repair.error}
              onClick={() => (preview ? void apply() : setPreview(true))}
            >
              {busy ? <Spinner className="h-4 w-4" /> : null}
              {t(preview ? "apply" : "preview", { count: targets.length })}
            </Button>
          </DialogFooter>
        ) : null}
        {picking ? (
          <CategoryPicker
            select={(c) => {
              setCategory(c);
              setSelected([]);
              setPicking(false);
            }}
            close={() => setPicking(false)}
          />
        ) : null}
        {editing ? (
          <Editor
            product={editing}
            close={(changed) => {
              setEditing(undefined);
              if (changed) saved([editing.sku]);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function SingleDraft({
  jobId,
  sku,
  close,
}: {
  jobId: string;
  sku: string;
  close: (saved: boolean) => void;
}) {
  const t = useTranslations("mMarketSettings.repair");
  const { mutate, data, isLoading, error } = trpc.mMarket.drafts.reviewModeration.useMutation({
    retry: false,
  });
  useEffect(() => {
    mutate({ jobId, skus: [sku] });
  }, [mutate, jobId, sku]);
  if (data?.[0]) return <Editor product={data[0]} close={close} />;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{sku}</DialogTitle>
          <DialogDescription>
            {isLoading ? <Spinner className="h-4 w-4" /> : t(error ? "failed" : "missing")}
          </DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}
