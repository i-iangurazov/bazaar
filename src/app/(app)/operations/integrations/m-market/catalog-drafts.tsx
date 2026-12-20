"use client";

import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackIcon, EditIcon, SparklesIcon } from "@/components/icons";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { InventoryProductThumbnail } from "@/components/inventory/inventory-line-presentation";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import {
  canFillDraft,
  draftAiOptions,
  draftActions,
  draftCheckpointKey,
  readDraftCheckpoint,
  resumeDrafts,
  runDraftBatch,
  saveDraftCheckpoint,
  type DraftAction,
  type DraftProgress,
  type DraftSlot,
} from "@/lib/mMarketDraftBatch";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { isAiDescriptionGenerationEnabled, isAiFeaturesEnabled } from "@/lib/featureFlags";
import {
  draftFields,
  draftBatchLimit,
  manufacturerInput,
  evidenceInput,
  makerSourceUrl,
  missingDraftFields,
  type ListingFields,
  type DraftContent,
  type DraftSummary,
  draftReadLimit,
  type DraftReview,
} from "@/lib/mMarketDraft";
import { fromSupplier, reviewKeys, referenceColumns, type MatchRecord } from "@/lib/mMarketMatches";
import { downloadTableFile, parseCsvTextRows } from "@/lib/fileExport";
import { trpc } from "@/lib/trpc";
import type { MMarketPreparation } from "@/server/services/mMarketPreparation";

import { DraftPreview } from "./draft-preview";
import { DraftPhotoJobNotice, useDraftPhotoJob } from "./draft-photo-job";
import { translateError } from "@/lib/translateError";

type Product = Pick<MMarketPreparation["rows"][number], "productId" | "name" | "sku"> & {
  reasons?: readonly string[];
  draftSummary?: DraftSummary | null;
};
type RecordView = DraftSummary & {
  listing: ListingFields;
  sourceName: string;
  hash: string;
  content: DraftContent;
  categories: string[];
  makerReference: { href: string; host: string } | null;
  categoryOption: { id: number; name: string; path: string } | null;
  photoUrl: string | null;
  inheritedPhotos: string[];
  review: DraftReview | null;
};

type CategoryOption = NonNullable<RecordView["categoryOption"]>;
const searchKey = (value: string) => value.toLocaleLowerCase("ru").replace(/ё/g, "е").trim();

function CategoryPicker({
  select,
  close,
}: {
  select: (row: CategoryOption) => void;
  close: () => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const [term, setTerm] = useState("");
  const query = trpc.mMarket.drafts.categories.useQuery(undefined, {
    staleTime: 3600000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const words = searchKey(term).split(/\s+/);
  const choices = (query.data ?? []).filter((c) =>
    words.every((word) => searchKey(c.path).includes(word)),
  );
  const render = (c: CategoryOption) => (
    <div key={c.id} className="py-1">
      <Button
        type="button"
        variant="ghost"
        className="h-auto w-full flex-col items-start gap-1 whitespace-normal px-2 py-3 text-left"
        onClick={() => select(c)}
      >
        <span className="text-foreground">{c.name}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {c.path.split(" › ").slice(0, -1).join(" › ")}
        </span>
      </Button>
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("chooseCategory")}</DialogTitle>
          <DialogDescription>{t("tree")}</DialogDescription>
        </DialogHeader>
        <div className="px-5 pt-3">
          <Input
            type="search"
            aria-label={t("findCategory")}
            placeholder={t("findCategory")}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </div>
        <DialogBody>
          {query.isError ? (
            <Button type="button" onClick={() => void query.refetch()}>
              {t("retry")}
            </Button>
          ) : !query.data ? (
            <Spinner />
          ) : !choices.length ? (
            <p role="status" className="py-6 text-sm">
              {t("empty")}
            </p>
          ) : choices.length <= 10 ? (
            <div className="divide-y divide-border">{choices.map(render)}</div>
          ) : (
            <ResponsiveDataList
              key={term}
              items={choices}
              getKey={(c) => String(c.id)}
              compactPagination
              scrollToTopOnPageChange
              defaultPageSize={10}
              renderDesktop={(items) => (
                <div className="divide-y divide-border">{items.map(render)}</div>
              )}
              renderMobile={render}
              mobileItemsClassName="divide-y divide-border"
            />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

type Member = { row: DraftSummary; product: Product };
const asTarget = ({ productId, revision }: DraftSummary) => ({ productId, revision });

// Use the all-branch price snapshot. An AI pass cannot resolve a commercial conflict.
const blockedOffer = (p: Product) =>
  p.reasons?.some((reason) =>
    [
      "missingSku",
      "duplicateSku",
      "invalidName",
      "missingPrice",
      "priceConflict",
      "variantStock",
      "unavailable",
      "quantity",
      "busy",
    ].includes(reason),
  );
const resolvedByReference = (row: DraftSummary) =>
  !!row.reference &&
  !row.categoryCheck &&
  !row.templateCheck &&
  !row.photoMissing &&
  row.missing.every((k) => k === "manufacturer" || (k === "color" && !!row.reference?.color));
const lastDecision = ({ row, product }: Member) =>
  resolvedByReference(row) && !blockedOffer(product);
function BrandConfirmation({
  members,
  close,
}: {
  members: Member[];
  close: (refresh: boolean, productIds?: string[]) => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const mutation = trpc.mMarket.drafts.confirmManufacturer.useMutation();
  const groups = new Map<string, Member[]>();
  for (const member of members) {
    const key = JSON.stringify([
      member.row.brand,
      member.row.reference?.manufacturer ?? null,
      lastDecision(member),
    ]);
    const group = groups.get(key) ?? [];
    group.push(member);
    groups.set(key, group);
  }
  const choices = [...groups].sort(
    ([, a], [, b]) =>
      Number(lastDecision(b[0])) - Number(lastDecision(a[0])) ||
      Number(!!b[0].row.reference) - Number(!!a[0].row.reference) ||
      a[0].row.brand.localeCompare(b[0].row.brand),
  );
  const [selectedGroup, setGroup] = useState(
    () => choices.find(([, members]) => members[0].row.reference)?.[0] ?? "",
  );
  const [manual, setManual] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const group = groups.get(selectedGroup) ?? [];
  const brand = group[0]?.row.brand;
  const suggested = group[0]?.row.reference?.manufacturer;
  const maker = suggested ?? manual;
  const available = group.slice(0, draftBatchLimit);
  const selection = available.filter((m) => checked.includes(m.row.productId));
  const failed = mutation.isError;
  const busy = mutation.isLoading;
  const apply = async () => {
    if (!brand || !selection.length || !manufacturerInput.safeParse(maker).success || busy) return;
    try {
      await mutation.mutateAsync({
        brand,
        manufacturer: maker.trim(),
        confirmed: true,
        targets: selection.map((m) => asTarget(m.row)),
        ...(suggested
          ? {
              references: selection.map(({ row }) => {
                const { sourceUrl, variant, color } = row.reference!;
                return { productId: row.productId, sourceUrl, variant, color };
              }),
            }
          : {}),
      });
      close(
        true,
        selection.map(({ row }) => row.productId),
      );
    } catch {
      /* Keep the form open, including the exact selection. */
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close(failed);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("makers")}</DialogTitle>
          <DialogDescription>{suggested ? t("reviewSources") : t("makerHelp")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 py-4">
          <Select
            value={selectedGroup}
            disabled={busy || failed}
            onValueChange={(v) => {
              setGroup(v);
              setManual("");
              setChecked([]);
            }}
          >
            <SelectTrigger aria-label={t("brand")}>
              <SelectValue placeholder={t("brand")} />
            </SelectTrigger>
            <SelectContent>
              {choices.map(([k, g]) => (
                <SelectItem key={k} value={k}>
                  {g[0].row.brand}
                  {lastDecision(g[0])
                    ? " · " + t("lastCheck")
                    : g[0].row.reference
                      ? " · " + t("sourcesLabel")
                      : ""}{" "}
                  · {g.length}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {brand ? (
            <>
              {suggested ? (
                <p className="text-sm">
                  {t("manufacturer")} · <strong>{suggested}</strong>
                </p>
              ) : (
                <label className="block text-sm">
                  {t("manufacturer")}
                  <Input
                    className="mt-1"
                    value={maker}
                    maxLength={250}
                    disabled={busy || failed}
                    placeholder={t("makerFromLabel")}
                    onChange={(e) => setManual(e.target.value)}
                  />
                </label>
              )}
              {group.length > available.length ? (
                <p className="text-xs text-muted-foreground">
                  {t("limitBatch", { count: available.length, total: group.length })}
                </p>
              ) : null}
              <div className="divide-y divide-border">
                {available.length > 1 ? (
                  <label className="flex items-center gap-3 py-3 text-sm font-medium">
                    <Checkbox
                      disabled={busy || failed}
                      checked={
                        selection.length === available.length
                          ? true
                          : selection.length
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(v) =>
                        setChecked(v === true ? available.map((m) => m.row.productId) : [])
                      }
                    />
                    {t("selectGroup", { count: available.length })}
                  </label>
                ) : null}
                {available.map(({ row, product }) => (
                  <div key={row.productId} className="py-3 text-sm">
                    <label className="flex cursor-pointer items-center gap-3">
                      <Checkbox
                        disabled={busy || failed}
                        checked={checked.includes(row.productId)}
                        onCheckedChange={(v) =>
                          setChecked((s) =>
                            v === true
                              ? [...s, row.productId]
                              : s.filter((id) => id !== row.productId),
                          )
                        }
                      />
                      <span className="min-w-0 break-words">
                        {product.name}
                        <span className="block text-xs text-muted-foreground">{product.sku}</span>
                      </span>
                    </label>
                    {row.reference ? (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-7">
                        <a
                          className="text-primary underline-offset-4 hover:underline"
                          target="_blank"
                          rel="noopener noreferrer"
                          href={row.reference.sourceUrl}
                        >
                          {row.reference.variant} ↗
                        </a>
                        {row.reference.colorSources.map((url) => (
                          <a
                            key={url}
                            className="text-muted-foreground underline underline-offset-4"
                            target="_blank"
                            rel="noopener noreferrer"
                            href={url}
                          >
                            {new URL(url).hostname}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}
          {failed ? (
            <p className="text-sm text-danger" role="alert">
              {t("batchError")}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => close(failed)}>
            {t(failed ? "retry" : "cancel")}
          </Button>
          <Button
            type="button"
            disabled={
              busy || failed || !selection.length || !manufacturerInput.safeParse(maker).success
            }
            onClick={() => void apply()}
          >
            {busy ? <Spinner /> : null}
            {t("applyMaker", { count: selection.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CategoryConfirmation({
  members,
  close,
}: {
  members: Member[];
  close: (refresh: boolean, productIds?: string[]) => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const mutation = trpc.mMarket.drafts.confirmCategory.useMutation();
  const groups = new Map<string, Member[]>();
  for (const member of members) {
    const group = member.row.categoryGroup;
    if (!group) continue;
    const items = groups.get(group.key) ?? [];
    items.push(member);
    groups.set(group.key, items);
  }
  const choices = [...groups].sort(([, a], [, b]) => b.length - a.length);
  const [selectedGroup, setGroup] = useState(() => choices[0]?.[0] ?? "");
  const [category, setCategory] = useState<CategoryOption>();
  const [picking, setPicking] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const group = groups.get(selectedGroup) ?? [];
  const available = group.slice(0, draftBatchLimit);
  const selection = available.filter(({ row }) => checked.includes(row.productId));
  const busy = mutation.isLoading;
  const failed = mutation.isError;
  const apply = async () => {
    if (!category || !selection.length || busy || failed) return;
    try {
      await mutation.mutateAsync({
        groupKey: selectedGroup,
        categoryId: category.id,
        confirmed: true,
        targets: selection.map(({ row }) => asTarget(row)),
      });
      close(
        true,
        selection.map(({ row }) => row.productId),
      );
    } catch {
      // Keep the failed selection visible until the operator refreshes.
    }
  };
  if (picking)
    return (
      <CategoryPicker
        close={() => setPicking(false)}
        select={(choice) => {
          setCategory(choice);
          setPicking(false);
        }}
      />
    );
  const render = ({ row, product }: Member) => (
    <label
      key={row.productId}
      className="flex min-w-0 cursor-pointer items-center gap-3 py-3 text-sm"
    >
      <Checkbox
        disabled={busy || failed}
        checked={checked.includes(row.productId)}
        onCheckedChange={(value) =>
          setChecked((previous) =>
            value === true
              ? [...previous, row.productId]
              : previous.filter((id) => id !== row.productId),
          )
        }
      />
      <InventoryProductThumbnail
        imageUrl={row.thumbnail ?? null}
        className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white text-slate-600 [&>img]:object-contain"
      />
      <span className="min-w-0 break-words">
        {product.name}
        <span className="block text-xs text-muted-foreground">{product.sku}</span>
      </span>
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close(failed);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("categoryGroups")}</DialogTitle>
          <DialogDescription>{t("categoryGroupHelp")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 py-4">
          <Select
            value={selectedGroup}
            disabled={busy || failed}
            onValueChange={(value) => {
              setGroup(value);
              setCategory(undefined);
              setChecked([]);
            }}
          >
            <SelectTrigger aria-label={t("categoryGroup")}>
              <SelectValue placeholder={t("categoryGroup")} />
            </SelectTrigger>
            <SelectContent>
              {choices.map(([key, items]) => (
                <SelectItem key={key} value={key}>
                  {items[0].row.categoryGroup?.label} · {items.length}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="secondary"
            className="h-auto min-h-9 w-full flex-col items-start gap-1 whitespace-normal py-2 text-left"
            disabled={!available.length || busy || failed}
            onClick={() => setPicking(true)}
          >
            {category?.name ?? t("chooseCategory")}
            {category ? (
              <span className="text-xs font-normal text-muted-foreground">
                {category.path.split(" › ").slice(0, -1).join(" › ")}
              </span>
            ) : null}
          </Button>
          {group.length > available.length ? (
            <p className="text-xs text-muted-foreground">
              {t("limitBatch", { count: available.length, total: group.length })}
            </p>
          ) : null}
          {available.length ? (
            <div className="divide-y divide-border">
              <label className="flex items-center gap-3 py-2 text-sm font-medium">
                <Checkbox
                  disabled={busy || failed}
                  checked={
                    selection.length === available.length
                      ? true
                      : selection.length
                        ? "indeterminate"
                        : false
                  }
                  onCheckedChange={(value) =>
                    setChecked(value === true ? available.map(({ row }) => row.productId) : [])
                  }
                />
                {t("selectGroup", { count: available.length })}
              </label>
              {available.length > 5 ? (
                <ResponsiveDataList
                  key={selectedGroup}
                  items={available}
                  getKey={({ row }) => row.productId}
                  compactPagination
                  defaultPageSize={5}
                  pageSizeOptions={[5, 10, 25]}
                  renderDesktop={(items) => (
                    <div className="divide-y divide-border">{items.map(render)}</div>
                  )}
                  renderMobile={render}
                  mobileItemsClassName="divide-y divide-border"
                />
              ) : (
                available.map(render)
              )}
            </div>
          ) : null}
          {failed ? (
            <p className="text-sm text-danger" role="alert">
              {t("batchError")}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => close(failed)}>
            {t(failed ? "retry" : "cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || failed || !selection.length || !category}
            onClick={() => void apply()}
          >
            {busy ? <Spinner /> : null}
            {t("applyCategory", { count: selection.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type EditorProduct = Pick<Product, "productId" | "name" | "sku">;
export function Editor({
  product,
  suggestion,
  close,
}: {
  product: EditorProduct;
  suggestion?: MatchRecord;
  close: (saved: boolean) => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const [draft, setDraft] = useState<RecordView>();
  const [picking, setPicking] = useState(false);
  const [verified, setVerified] = useState(false);
  const [loadedPhoto, setLoadedPhoto] = useState("");
  const [failedPhoto, setFailedPhoto] = useState("");
  const [observed, setObserved] = useState("");
  const [conflict, setConflict] = useState(false);
  const query = trpc.mMarket.drafts.get.useQuery(
    { productId: product.productId },
    { retry: false, refetchOnWindowFocus: false, staleTime: 0 },
  );
  const edit = trpc.mMarket.drafts.edit.useMutation();
  useEffect(() => {
    if (!draft && query.data && !query.isFetching) setDraft(query.data);
  }, [draft, query.data, query.isFetching]);
  const [sourceUrl, setSourceUrl] = useState("");
  const [variant, setVariant] = useState("");
  const [checked, setChecked] = useState(false);
  const original = query.data;
  const match =
    suggestion && draft?.hash === suggestion.hash && draft.revision === suggestion.revision
      ? suggestion
      : undefined;
  const sameItem = !!(
    original &&
    draft &&
    draft.content.model === original.content.model &&
    draft.content.type === original.content.type &&
    draft.content.color === original.content.color &&
    draft.categoryOption?.id === original.categoryOption?.id &&
    draft.listing.listingTitle === original.listing.listingTitle &&
    JSON.stringify(draft.listing.photoUrls) === JSON.stringify(original.listing.photoUrls)
  );
  const canLink = !!(
    sameItem &&
    draft?.canConfirmMaker &&
    draft.categoryOption &&
    draft.content.type &&
    draft.content.model &&
    draft.content.color
  );
  const reference =
    sourceUrl || variant
      ? evidenceInput.safeParse({ sourceUrl, variant, confirmed: checked })
      : null;
  const invalidProof =
    reference &&
    (!canLink ||
      !reference.success ||
      !manufacturerInput.safeParse(draft?.content.manufacturer).success);
  const resetReference = () => {
    if (draft && match?.maker?.manufacturer === draft.content.manufacturer)
      setDraft({ ...draft, content: { ...draft.content, manufacturer: "" } });
    setChecked(false);
    setSourceUrl("");
    setVariant("");
  };
  const save = async () => {
    if (!draft || invalidProof) return;
    try {
      const { productId, revision, content, hash } = draft;
      await edit.mutateAsync({
        productId,
        revision,
        content,
        hash,
        categoryId: draft.categoryOption?.id ?? null,
        listing: {
          ...draft.listing,
          photoUrls: draft.listing.photoUrls.map((v) => v.trim()).filter(Boolean),
        },
        photoVerified: verified,
        reference: reference?.success ? reference.data : undefined,
      });
      close(true);
    } catch (error) {
      setConflict((error as { data?: { code?: string } }).data?.code === "CONFLICT");
    }
  };
  if (picking && draft)
    return (
      <CategoryPicker
        close={() => setPicking(false)}
        select={(choice) => {
          setDraft({
            ...draft,
            categoryOption: choice,
            content: { ...draft.content, category: choice.name },
          });
          setPicking(false);
        }}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !edit.isLoading) close(false);
      }}
    >
      <DialogContent>
        <DialogHeader className="sm:pr-16">
          <DialogTitle className="max-h-24 overflow-y-auto break-words">{product.name}</DialogTitle>
          <DialogDescription>
            {product.sku} · {t("title")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-2 py-4 sm:space-y-3 sm:py-6">
          {query.isError ? (
            <Button type="button" variant="secondary" onClick={() => void query.refetch()}>
              {t("retry")}
            </Button>
          ) : !draft ? (
            <Spinner />
          ) : (
            <>
              <label className="block space-y-1 text-sm font-medium">
                {t("channel.title")}
                <Input
                  value={draft.listing.listingTitle}
                  placeholder={draft.sourceName}
                  maxLength={250}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      listing: { ...draft.listing, listingTitle: e.target.value },
                    })
                  }
                />
              </label>
              <details className="text-sm">
                <summary className="cursor-pointer py-1 text-primary">
                  {draft.photoUrl && !draft.photoCheck ? (
                    <span
                      className="mr-2 inline-flex align-middle"
                      onLoadCapture={() => setObserved(draft.photoUrl ?? "")}
                      onErrorCapture={() => setObserved("")}
                    >
                      <InventoryProductThumbnail
                        imageUrl={draft.photoUrl}
                        className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-md border border-border bg-white [&>img]:object-contain"
                      />
                    </span>
                  ) : null}
                  {t("channel.images")} ·{" "}
                  {draft.listing.photoUrls.filter(Boolean).length || t("channel.inherit")}
                </summary>
                <label className="block space-y-1 text-xs text-muted-foreground">
                  {t("channel.links")}
                  <Textarea
                    rows={3}
                    value={draft.listing.photoUrls.join("\n")}
                    onChange={(e) => {
                      setVerified(false);
                      setDraft({
                        ...draft,
                        listing: { ...draft.listing, photoUrls: e.target.value.split("\n") },
                      });
                    }}
                  />
                </label>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      photoUrl: draft.inheritedPhotos[0] ?? null,
                      listing: { listingTitle: "", photoUrls: [] },
                    })
                  }
                >
                  {t("channel.restore")}
                </Button>
              </details>
              {match?.related && sameItem ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-primary">
                    {t("similar", { model: draft.content.model })}
                  </summary>
                  <ul className="mt-2 divide-y divide-border">
                    {match.related.map((item) => (
                      <li className="break-words py-1.5" key={item.sku}>
                        {item.title}{" "}
                        <span className="text-xs text-muted-foreground">{item.sku}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {match?.photo && sameItem ? (
                <div className="flex items-center gap-3 rounded-lg bg-muted p-3 text-sm">
                  <a
                    href={match.photo.url}
                    onLoadCapture={() => setLoadedPhoto(match.photo?.url ?? "")}
                    onErrorCapture={() => setFailedPhoto(match.photo?.url ?? "")}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("otherPhoto", { sku: match.photo.sku })}
                    className="button-focus-ring shrink-0 rounded-md"
                  >
                    <InventoryProductThumbnail
                      imageUrl={match.photo.url}
                      className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-white [&>img]:object-contain"
                    />
                  </a>
                  <div className="min-w-0 flex-1 break-words">
                    {t("otherPhoto", { sku: match.photo.sku })}
                    {failedPhoto === match.photo.url ? (
                      <span role="status" className="block text-xs text-muted-foreground">
                        {t("unavailablePhoto")}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={
                      edit.isLoading ||
                      loadedPhoto !== match.photo.url ||
                      failedPhoto === match.photo.url
                    }
                    onClick={() => {
                      if (!match.photo) return;
                      const prior = draft.listing.photoUrls.length
                        ? draft.listing.photoUrls
                        : draft.inheritedPhotos;
                      setVerified(false);
                      setDraft({
                        ...draft,
                        photoUrl: match.photo.url,
                        listing: {
                          ...draft.listing,
                          photoUrls: [
                            match.photo.url,
                            ...prior.slice(draft.photoCheck ? 1 : 0),
                          ].slice(0, 12),
                        },
                      });
                    }}
                  >
                    {t("usePhoto")}
                  </Button>
                </div>
              ) : null}
              {draft.stale ? (
                <p role="alert" className="text-sm font-medium">
                  {t("changed")}
                </p>
              ) : null}
              {original &&
              JSON.stringify(draft.listing.photoUrls) !==
                JSON.stringify(original.listing.photoUrls) ? (
                <p role="status" className="text-sm">
                  {t("recheckPhoto")}
                </p>
              ) : draft.photoCheck && !draft.stale && draft.review ? (
                <div className="space-y-2 break-words rounded-lg bg-muted p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium">{t("photoCheck")}</p>
                    {draft.photoUrl ? (
                      <a
                        href={draft.photoUrl}
                        onLoadCapture={() => setObserved(draft.photoUrl ?? "")}
                        onErrorCapture={() => {
                          setObserved("");
                          setVerified(false);
                        }}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button-focus-ring inline-flex items-center gap-2 rounded-md text-xs text-primary"
                      >
                        {t("openPhoto")}
                        <InventoryProductThumbnail
                          imageUrl={draft.photoUrl}
                          className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-md bg-card [&>img]:object-contain"
                        />
                      </a>
                    ) : null}
                  </div>
                  {draft.review.checks
                    .filter((check) => check.photo || check.kind !== "identity")
                    .map((check, index) => (
                      <p key={index}>
                        {t(check.kind === "unreadable" && !check.photo ? "unseen" : "comparison", {
                          title: check.title,
                          photo: check.photo || t("unclear"),
                        })}
                      </p>
                    ))}
                  <label className="flex items-center gap-2">
                    <Checkbox
                      disabled={edit.isLoading || !draft.photoUrl || observed !== draft.photoUrl}
                      checked={verified}
                      onCheckedChange={(v) => setVerified(v === true)}
                    />
                    {t("verified")}
                  </label>
                </div>
              ) : null}
              <div className="grid gap-2 sm:grid-cols-2 sm:gap-3">
                {draftFields.map((key) => (
                  <div
                    className={key === "description" || key === "category" ? "sm:col-span-2" : ""}
                    key={key}
                  >
                    <label className="block">
                      <span className="mb-1 block text-sm">
                        {t(key)}
                        {!draft.stale &&
                        draft.review?.filled?.includes(key) &&
                        !(key === "manufacturer" && draft.review.makerKind === "label-brand") &&
                        draft.content[key] === original?.content[key] ? (
                          <span className="ml-2 text-xs text-primary">{t("batch.auto")}</span>
                        ) : null}
                        {key === "description" ? (
                          <span className="ml-2 text-xs text-muted-foreground">
                            {draft.content.description.trim().length} · {t("minimum")}
                          </span>
                        ) : null}
                      </span>
                      {key === "category" ? (
                        <Button
                          type="button"
                          variant="secondary"
                          aria-label={t("chooseCategory")}
                          className="h-auto min-h-10 w-full justify-between whitespace-normal break-words text-left"
                          disabled={edit.isLoading}
                          onClick={() => setPicking(true)}
                        >
                          {draft.content.category || t("chooseCategory")}
                          <EditIcon className="h-4 w-4 shrink-0" aria-hidden />
                        </Button>
                      ) : key === "description" ? (
                        <Textarea
                          rows={4}
                          disabled={edit.isLoading}
                          value={draft.content[key]}
                          maxLength={5000}
                          onChange={(e) => {
                            setChecked(false);
                            setDraft({
                              ...draft,
                              content: { ...draft.content, [key]: e.target.value },
                            });
                          }}
                        />
                      ) : (
                        <Input
                          disabled={edit.isLoading}
                          value={draft.content[key]}
                          maxLength={250}
                          onChange={(e) => {
                            setChecked(false);
                            setDraft({
                              ...draft,
                              content: { ...draft.content, [key]: e.target.value },
                            });
                          }}
                        />
                      )}
                      {key === "category" ? (
                        <span className="mt-1 block break-words text-xs text-muted-foreground">
                          {draft.categoryOption
                            ? draft.categoryOption.path.split(" › ").slice(0, -1).join(" › ")
                            : draft.review?.categoryHint && !draft.stale
                              ? t("unmatched", { name: draft.review.categoryHint })
                              : t("categoryCheck")}
                          {draft.categoryOption &&
                          !draft.categories.includes(draft.content.category) ? (
                            <span className="mt-1 block font-medium text-foreground">
                              {t("templateCheck")}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </label>
                    {key === "manufacturer" &&
                    canLink &&
                    match?.maker &&
                    !sourceUrl &&
                    !draft.content.manufacturer ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                        <a
                          className="button-focus-ring min-w-0 break-words text-primary hover:underline"
                          target="_blank"
                          rel="noopener noreferrer"
                          href={match.maker.sourceUrl}
                        >
                          {match.maker.manufacturer} · {new URL(match.maker.sourceUrl).host}
                        </a>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            if (!match.maker) return;
                            setDraft({
                              ...draft,
                              content: { ...draft.content, manufacturer: match.maker.manufacturer },
                            });
                            setSourceUrl(match.maker.sourceUrl);
                            setVariant(match.maker.variant);
                            setChecked(false);
                          }}
                        >
                          {t("useMaker")}
                        </Button>
                      </div>
                    ) : null}
                    {key === "manufacturer" && !draft.stale ? (
                      sameItem &&
                      draft.makerReference &&
                      draft.content.manufacturer === query.data?.content.manufacturer &&
                      draft.content.model === query.data?.content.model &&
                      draft.categoryOption?.id === query.data?.categoryOption?.id ? (
                        <a
                          href={draft.makerReference.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="button-focus-ring mt-1 inline-flex rounded-md text-xs text-primary underline-offset-4 hover:underline"
                        >
                          {t("makerReference", { host: draft.makerReference.host })}
                        </a>
                      ) : draft.review?.makerKind === "label-brand" &&
                        draft.content.manufacturer === original?.content.manufacturer ? (
                        <span className="mt-1 block break-words text-xs text-muted-foreground">
                          {t("brandFromPhoto", { name: draft.review.brand })}
                        </span>
                      ) : draft.review &&
                        (draft.review.makerSource ||
                          (!draft.content.manufacturer && draft.review.brand)) ? (
                        <span className="mt-1 block break-words text-xs text-muted-foreground">
                          {draft.review.makerSource ||
                            t("possibleBrand", { name: draft.review.brand })}
                        </span>
                      ) : null
                    ) : null}
                  </div>
                ))}
              </div>
              {match?.ambiguous && canLink ? (
                <p role="alert" className="text-sm text-danger">
                  {t("ambiguous")}
                </p>
              ) : null}
              {canLink || reference ? (
                <details className="text-sm" open={!!reference || undefined}>
                  <summary className="cursor-pointer py-1 text-primary">{t("proof")}</summary>
                  <div className="mt-2 space-y-3">
                    {canLink ? (
                      <>
                        {draft.photoUrl && makerSourceUrl.safeParse(draft.photoUrl).success ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <a
                              className="button-focus-ring rounded text-primary hover:underline"
                              target="_blank"
                              rel="noopener noreferrer"
                              href={draft.photoUrl}
                            >
                              {t("openPhoto")}
                            </a>
                            {!sourceUrl ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={observed !== draft.photoUrl}
                                onClick={() => {
                                  setSourceUrl(draft.photoUrl ?? "");
                                  setVariant(
                                    draft.sourceName.length <= 250 ? draft.sourceName : "",
                                  );
                                  setChecked(false);
                                }}
                              >
                                {t("labelSource")}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                        <label className="block space-y-1">
                          {t("source")}
                          <Input
                            type="url"
                            maxLength={500}
                            value={sourceUrl}
                            onChange={(e) => {
                              setSourceUrl(e.target.value);
                              setChecked(false);
                            }}
                          />
                        </label>
                        <label className="block space-y-1">
                          {t("variant")}
                          <Input
                            maxLength={250}
                            value={variant}
                            onChange={(e) => {
                              setVariant(e.target.value);
                              setChecked(false);
                            }}
                          />
                        </label>
                        <label className="flex items-center gap-2">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) => setChecked(v === true)}
                          />
                          {t(sourceUrl === draft.photoUrl ? "labelAttest" : "attest", {
                            model: draft.content.model,
                          })}
                        </label>
                      </>
                    ) : null}
                    {invalidProof ? (
                      <p className="text-xs text-muted-foreground">
                        {canLink ? t("proofHint") : t("changedIdentity")}
                      </p>
                    ) : null}
                    {reference ? (
                      <Button variant="ghost" size="sm" type="button" onClick={resetReference}>
                        {t("unlink")}
                      </Button>
                    ) : null}
                  </div>
                </details>
              ) : null}
              <p className="text-sm text-muted-foreground">
                {missingDraftFields(draft.content).length ? t("unknown") : t("review")}
              </p>
            </>
          )}
          {edit.isError ? (
            <p className="text-sm text-danger" role="alert">
              {conflict ? t("conflict") : t("failure")}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={edit.isLoading}
            onClick={() => close(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={!draft || edit.isLoading || conflict || query.isError || !!invalidProof}
            onClick={() => void save()}
          >
            {edit.isLoading ? <Spinner /> : null}
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type WorkspaceProps = {
  products: Product[];
  back: () => void;
  autoPrepare?: boolean;
  initialFilter?: string;
};
export function CatalogDrafts(props: WorkspaceProps) {
  const { data, status } = useSession();
  const scope = draftCheckpointKey(data?.user?.organizationId ?? "", data?.user?.id ?? "");
  const t = useTranslations("mMarketDrafts");
  const [openedBy, setOpenedBy] = useState(scope);
  useEffect(() => {
    if (!openedBy && scope) setOpenedBy(scope);
  }, [openedBy, scope]);
  if (!scope && status === "loading") return <Spinner />;
  // Drop the current selection and all unsent confirmations on an account switch.
  if (!openedBy || openedBy !== scope) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        {t("batch.access")}
        <Button type="button" variant="ghost" onClick={props.back}>
          <BackIcon aria-hidden className="h-4 w-4" />
          {t("back")}
        </Button>
      </div>
    );
  }
  return <DraftWorkspace {...props} scope={scope} />;
}

function DraftWorkspace({
  products,
  back,
  autoPrepare,
  initialFilter,
  scope,
}: WorkspaceProps & { scope: string }) {
  const t = useTranslations("mMarketDrafts");
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState(initialFilter ?? "all");
  const [brandsOpen, setBrandsOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const prepare = trpc.mMarket.drafts.prepare.useMutation({ retry: false });
  const [filled, setFilled] = useState<number>();
  const match = trpc.mMarket.drafts.matchCategories.useMutation({ retry: false });
  const create = trpc.mMarket.drafts.create.useMutation({ retry: false });
  const startPhotoJob = trpc.mMarket.drafts.startPhotoJob.useMutation({ retry: false });
  const errors = useTranslations("errors");
  const requestId = useRef<string | undefined>(undefined);
  const initialSummaries = useMemo(() => {
    if (products.some((product) => product.draftSummary === undefined)) return undefined;
    const initial = new Map<string, DraftSummary>();
    for (const product of products) {
      if (product.draftSummary) initial.set(product.productId, product.draftSummary);
    }
    return initial;
  }, [products]);
  const [summaries, setSummaries] = useState<Map<string, DraftSummary> | undefined>(
    initialSummaries,
  );
  const [editor, setEditor] = useState<EditorProduct>();
  const [preview, setPreview] = useState(false);
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState("");
  const [progress, setProgress] = useState<DraftProgress>();
  const [stopping, setStopping] = useState(false);
  const [checkpoint, setCheckpoint] = useState(() => readDraftCheckpoint(scope));
  const started = useRef(false);
  const running = useRef<AbortController | undefined>(undefined);
  const [confirmation, setConfirmation] = useState<DraftSummary[]>();
  const [slice, setSlice] = useState<"sample" | "priority" | "all">("all");
  const options = useMemo(
    () =>
      draftAiOptions(
        confirmation ?? [],
        new Set(products.filter(blockedOffer).map((p) => p.productId)),
      ),
    [confirmation, products],
  );
  const approved = options[slice];
  useEffect(() => {
    requestId.current = undefined;
  }, [confirmation, slice]);
  const [retry, refresh] = useState(0);
  const mounted = useRef(false);
  const summaryEpoch = useRef(0);
  const summarySequence = useRef(0);
  const latestSummary = useRef(new Map<string, number>());
  const [refreshingRows, setRefreshingRows] = useState(new Set<string>());
  const reload = useCallback(() => {
    refresh((n) => n + 1);
    void utils.mMarket.drafts.matches.invalidate();
  }, [utils]);
  const refreshRows = useCallback(
    async (productIds: string[]) => {
      const ids = [...new Set(productIds)];
      if (!ids.length || !mounted.current) return;
      const epoch = summaryEpoch.current;
      const sequence = ++summarySequence.current;
      for (const id of ids) latestSummary.current.set(id, sequence);
      setRefreshingRows((previous) => new Set([...previous, ...ids]));
      // A changed card can also invalidate a matching reference on another card.
      void utils.mMarket.drafts.matches.invalidate();
      try {
        const updated = new Map<string, DraftSummary>();
        for (let start = 0; start < ids.length; start += draftReadLimit) {
          const rows = await utils.client.mMarket.drafts.summaries.mutate({
            productIds: ids.slice(start, start + draftReadLimit),
          });
          for (const row of rows) updated.set(row.productId, row);
        }
        if (!mounted.current || epoch !== summaryEpoch.current) return;
        setSummaries((previous) => {
          const next = new Map(previous);
          for (const id of ids) {
            if (latestSummary.current.get(id) !== sequence) continue;
            const row = updated.get(id);
            if (row) next.set(id, row);
            else next.delete(id);
          }
          return next;
        });
      } catch {
        if (mounted.current && epoch === summaryEpoch.current) setProblem(t("loadError"));
      } finally {
        if (mounted.current && epoch === summaryEpoch.current)
          setRefreshingRows((previous) => {
            const next = new Set(previous);
            for (const id of ids) if (latestSummary.current.get(id) === sequence) next.delete(id);
            return next;
          });
      }
    },
    [t, utils],
  );
  const photoJob = useDraftPhotoJob(reload);
  const startPhotos = async () => {
    if (!approved.length || approved.length > 2000 || !photoJob.canStart || startPhotoJob.isLoading)
      return;
    requestId.current ??= crypto.randomUUID();
    try {
      await startPhotoJob.mutateAsync({
        requestId: requestId.current,
        targets: approved.map(asTarget),
        allowProvider: true,
      });
      // Legacy client-side checkpoints are recovered only with a fresh consent action.
      const ids = new Set(approved.map((row) => row.productId));
      const remaining = checkpoint.filter(
        (slot) => slot.action !== "fill" || !ids.has(slot.productId),
      );
      saveDraftCheckpoint(scope, remaining);
      setCheckpoint(remaining);
      setConfirmation(undefined);
      void photoJob.query.refetch();
    } catch {
      // Preserve the selection and the idempotency key. A lost response may have started a job.
      void photoJob.query.refetch();
    }
  };
  useEffect(() => {
    let active = true;
    mounted.current = true;
    const epoch = ++summaryEpoch.current;
    const sequence = ++summarySequence.current;
    const allIds = products.map((row) => row.productId);
    latestSummary.current = new Map(allIds.map((id) => [id, sequence]));
    setRefreshingRows(new Set());
    const load = async () => {
      const next = new Map<string, DraftSummary>();
      try {
        for (let start = 0; start < products.length; start += draftReadLimit) {
          if (!active) return;
          const productIds = products
            .slice(start, start + draftReadLimit)
            .map((row) => row.productId);
          const rows = await utils.client.mMarket.drafts.summaries.mutate({ productIds });
          for (const row of rows) next.set(row.productId, row);
        }
        if (active && epoch === summaryEpoch.current)
          setSummaries((previous) => {
            const merged = new Map(previous);
            for (const id of allIds) {
              if (latestSummary.current.get(id) !== sequence) continue;
              const row = next.get(id);
              if (row) merged.set(id, row);
              else merged.delete(id);
            }
            return merged;
          });
      } catch {
        if (active) setProblem(t("loadError"));
      }
    };
    if (retry === 0 && initialSummaries) setSummaries(initialSummaries);
    else void Promise.resolve().then(load);
    return () => {
      active = false;
      mounted.current = false;
      running.current?.abort();
    };
  }, [products, retry, t, utils, initialSummaries]);
  const [supplier, setSupplier] = useState<string[][]>();
  const [badFile, setBadFile] = useState(false);
  const [reading, setReading] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const lookup = trpc.mMarket.drafts.matches.useQuery(undefined, {
    enabled: !!summaries,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });
  const local = useMemo(
    () =>
      lookup.isFetching || lookup.isError
        ? []
        : (lookup.data ?? []).filter((r) => summaries?.get(r.productId)?.revision === r.revision),
    [lookup.data, lookup.isFetching, lookup.isError, summaries],
  );
  const imported = useMemo(
    () => (supplier ? fromSupplier(local, supplier) : undefined),
    [supplier, local],
  );
  const found = useMemo(
    () => new Map((imported?.records ?? local).map((r) => [r.productId, r])),
    [imported, local],
  );
  const readFile = async (file: File) => {
    setBadFile(false);
    setReading(true);
    setSupplier(undefined);
    try {
      if (file.size > 2000000) throw Error("limit");
      const rows = parseCsvTextRows(await file.text());
      fromSupplier([], rows);
      setSupplier(rows);
      setFileName(file.name);
    } catch {
      setBadFile(true);
    } finally {
      setReading(false);
    }
  };
  const matches = useMemo(() => {
    const term = search.trim().toLowerCase();
    return products.filter((p) => !term || (p.name + " " + p.sku).toLowerCase().includes(term));
  }, [products, search]);
  const aiEnabled = isAiFeaturesEnabled() && isAiDescriptionGenerationEnabled();
  const recoverable = useMemo(
    () =>
      summaries
        ? resumeDrafts(checkpoint, new Set(matches.map((m) => m.productId)), summaries)
        : [],
    [checkpoint, matches, summaries],
  );
  const failures = useMemo(() => {
    const failed = new Map<string, string>();
    for (const row of photoJob.job?.failures ?? [])
      if (row.errorMessage && summaries?.get(row.productId)?.revision === row.revision)
        failed.set(row.productId, row.errorMessage);
    for (const row of recoverable) if (row.issue) failed.set(row.productId, row.issue);
    return failed;
  }, [recoverable, photoJob.job?.failures, summaries]);
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const p of matches) {
      const row = summaries?.get(p.productId);
      for (const key of reviewKeys(row, found.get(p.productId))) {
        result.set(key, (result.get(key) ?? 0) + 1);
      }
    }
    return result;
  }, [matches, summaries, found]);
  const visible = matches.filter((p) => {
    if (filter === "batchFailed") return failures.has(p.productId);
    const row = summaries?.get(p.productId);
    return filter === "all" || reviewKeys(row, found.get(p.productId)).includes(filter);
  });
  const visibleIds = new Set(visible.map((p) => p.productId));
  const queued = recoverable.filter((slot) => visibleIds.has(slot.productId));
  const waiting = (action: DraftAction) =>
    new Set(queued.filter((slot) => slot.action === action).map((slot) => slot.productId));
  const toCreate = new Set([...waiting("create"), ...waiting("prepare")]);
  const toCategorize = waiting("match");
  const toFill = waiting("fill");
  const members = visible.flatMap((product) => {
    const row = summaries?.get(product.productId);
    return row?.canConfirmMaker && !refreshingRows.has(product.productId) ? [{ row, product }] : [];
  });
  const categoryMembers = visible.flatMap((product) => {
    const row = summaries?.get(product.productId);
    return row?.categoryGroup && !refreshingRows.has(product.productId) ? [{ row, product }] : [];
  });
  const toMatch = visible.flatMap((product) => {
    const row = summaries?.get(product.productId);
    return row?.canMatchCategory &&
      !refreshingRows.has(product.productId) &&
      !toCategorize.has(product.productId)
      ? [asTarget(row)]
      : [];
  });
  const pending = visible
    .filter((p) => !summaries?.has(p.productId) && !toCreate.has(p.productId))
    .map(({ productId }) => ({ productId, revision: 0 }));
  const eligible = visible.flatMap((p) => {
    const row = summaries?.get(p.productId);
    return row &&
      !refreshingRows.has(p.productId) &&
      canFillDraft(row) &&
      !toFill.has(p.productId) &&
      !resolvedByReference(row)
      ? [row]
      : [];
  });
  const run = useCallback(
    async (action: DraftAction, targets: ReturnType<typeof asTarget>[]) => {
      if (action === "fill" || running.current || !targets.length || !scope) return;
      const controller = new AbortController();
      running.current = controller;
      if (action === "prepare") setFilled(0);
      setConfirmation(undefined);
      setStopping(false);
      setProblem("");
      const selected = new Set(targets.map((t) => t.productId));
      const attempted = new Set<string>();
      const preserved = checkpoint.filter(
        (slot) => slot.action !== action || !selected.has(slot.productId),
      );
      try {
        await runDraftBatch({
          action,
          targets,
          signal: controller.signal,
          execute: async (items) => {
            for (const item of items) attempted.add(item.productId);
            if (action === "prepare") {
              const result = await prepare.mutateAsync({ targets: items });
              if (mounted.current && running.current === controller)
                setFilled((n) => (n ?? 0) + result.filled);
              return;
            }
            if (action === "create")
              return create.mutateAsync({ productIds: items.map((i) => i.productId) });
            if (action === "match") return match.mutateAsync({ targets: items });
            throw new Error("Unsupported local action");
          },
          report: (state, remaining) => {
            if (!mounted.current || running.current !== controller) return;
            const next = [...preserved, ...remaining];
            saveDraftCheckpoint(scope, next);
            setCheckpoint(next);
            setProgress(state);
          },
        });
      } finally {
        if (mounted.current && running.current === controller) {
          await refreshRows([...attempted]);
          if (mounted.current && running.current === controller) {
            setProgress(undefined);
            setStopping(false);
          }
        }
        if (running.current === controller) running.current = undefined;
      }
    },
    [scope, checkpoint, prepare, create, match, refreshRows],
  );
  // Only a click on "Prepare" may create missing drafts. Never resume a paid action on mount.
  useEffect(() => {
    if (!autoPrepare || !summaries || !scope || started.current || photoJob.running) return;
    started.current = true;
    const queuedIds = new Set(
      resumeDrafts(checkpoint, new Set(products.map((p) => p.productId)), summaries).map(
        (item) => item.productId,
      ),
    );
    const targets = products.flatMap(({ productId }) => {
      const row = summaries.get(productId);
      if (queuedIds.has(productId) || (row && !row.canPrepare)) return [];
      return [{ productId, revision: row?.revision ?? 0 }];
    });
    if (targets.length) void run("prepare", targets);
  }, [autoPrepare, summaries, scope, checkpoint, products, run, photoJob.running]);
  const resume = (action: DraftAction, slots: DraftSlot[]) => {
    if (action === "fill") {
      setSlice("all");
      setConfirmation(
        slots.flatMap(({ productId }) => {
          const row = summaries?.get(productId);
          return row && canFillDraft(row) ? [row] : [];
        }),
      );
    } else {
      void run(
        action,
        slots.map(({ productId, revision }) => ({ productId, revision })),
      );
    }
  };
  const empty = <p className="py-6 text-sm">{t("empty")}</p>;
  const render = (p: Product) => {
    const row = summaries?.get(p.productId);
    const hint = found.get(p.productId);
    const issue = failures.get(p.productId);
    const label = t("edit", { sku: p.sku });
    return (
      <div className="flex min-w-0 items-center gap-2 py-3" key={p.productId}>
        <InventoryProductThumbnail
          imageUrl={row?.thumbnail ?? null}
          className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white text-slate-600 [&>img]:object-contain"
        />
        <div className="grid min-w-0 flex-1 gap-1 text-sm sm:grid-cols-2 sm:items-center sm:gap-4">
          <div className="min-w-0 break-words font-medium">
            {p.name}
            <span className="block text-xs font-normal text-muted-foreground">{p.sku}</span>
          </div>
          <div className="min-w-0 break-words text-muted-foreground">
            {issue ? (
              <span className="text-danger">{t(`batch.${issue}`)}</span>
            ) : !row ? (
              t("absent")
            ) : row.stale ? (
              t("changed")
            ) : hint?.ambiguous ? (
              t("ambiguous")
            ) : hint?.maker || (hint?.photo && !row.photoCheck) ? (
              <span className="font-medium text-primary">
                {hint.photo
                  ? t("otherPhoto", { sku: hint.photo.sku })
                  : t("candidate", { name: hint.maker?.manufacturer ?? "" })}
              </span>
            ) : row.reference ? (
              <span className="font-medium text-primary">
                {t("candidate", { name: row.reference.manufacturer })}
              </span>
            ) : row.photoMissing ? (
              t("photoMissing")
            ) : row.photoCheck ? (
              <span className="inline-flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium text-foreground">{t("photoCheck")}</span>
                {row.difference ? (
                  <span className="text-xs tabular-nums">{row.difference}</span>
                ) : null}
              </span>
            ) : row.categoryCheck ? (
              t("categoryCheck")
            ) : row.templateCheck ? (
              t("templateCheck")
            ) : row.missing.length === 1 && row.missing[0] === "manufacturer" ? (
              t("preview.missingMaker")
            ) : row.missing.length ? (
              <span
                className="inline-flex flex-wrap items-center gap-x-2"
                title={row.missing.map((key) => t(key)).join(", ")}
              >
                <span className="flex gap-0.5" aria-hidden>
                  {draftFields.map((key, index) => (
                    <span
                      key={key}
                      className={
                        index < draftFields.length - row.missing.length
                          ? "h-1.5 w-3 rounded-full bg-primary"
                          : "h-1.5 w-3 rounded-full bg-border"
                      }
                    />
                  ))}
                </span>
                <span className="text-xs tabular-nums text-foreground">
                  {t("fieldCount", {
                    count: draftFields.length - row.missing.length,
                    total: draftFields.length,
                  })}
                </span>
                <span className="text-xs">
                  {row.missing.length === 1 ? t("missing", { fields: t(row.missing[0]) }) : null}
                </span>
              </span>
            ) : (
              t("review")
            )}
          </div>
        </div>
        {row ? (
          <div className="flex shrink-0 items-center gap-1">
            {aiEnabled && photoJob.canStart && canFillDraft(row) ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={!!progress || refreshingRows.has(p.productId)}
                title={t("one")}
                aria-label={t("one") + " · " + p.sku}
                onClick={() => {
                  setSlice("all");
                  setConfirmation([row]);
                }}
              >
                <SparklesIcon className="h-4 w-4" aria-hidden />
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={!!progress || refreshingRows.has(p.productId)}
              title={label}
              aria-label={label}
              onClick={() => setEditor(p)}
            >
              <EditIcon className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="ghost" disabled={!!progress} onClick={back}>
          <BackIcon className="h-4 w-4" aria-hidden />
          {t("back")}
        </Button>
        {progress ? (
          <div className="flex flex-wrap items-center gap-3">
            <span role="status" className="text-sm tabular-nums">
              {t("progress", { done: progress.done, total: progress.total })}
              {progress.failed ? " · " + t("batch.errors", { count: progress.failed }) : null}
            </span>
            <Button
              type="button"
              variant="secondary"
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                running.current?.abort();
              }}
            >
              {stopping ? t("batch.stopping") : t("stop")}
            </Button>
          </div>
        ) : summaries ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setPreview(true)}>
              {t("preview.title")}
            </Button>
            {toMatch.length ? (
              <Button type="button" onClick={() => void run("match", toMatch)}>
                {t("match", { count: toMatch.length })}
              </Button>
            ) : null}
            {categoryMembers.length ? (
              <Button type="button" variant="secondary" onClick={() => setCategoriesOpen(true)}>
                {t("categoryGroups")}
              </Button>
            ) : null}
            {members.length ? (
              <Button type="button" variant="secondary" onClick={() => setBrandsOpen(true)}>
                {members.some((m) => m.row.reference)
                  ? t("sourcesCount", { count: members.filter((m) => m.row.reference).length })
                  : t("makers")}
              </Button>
            ) : null}
            {pending.length ? (
              <Button type="button" onClick={() => void run("create", pending)}>
                {t("create", { count: pending.length })}
              </Button>
            ) : null}
            {aiEnabled && photoJob.canStart && eligible.length ? (
              <Button
                type="button"
                variant={pending.length ? "secondary" : "primary"}
                onClick={() => {
                  setSlice(eligible.length > 10 ? "sample" : "all");
                  setConfirmation(eligible);
                }}
              >
                <SparklesIcon className="h-4 w-4" aria-hidden />
                {t("fill", { count: eligible.length })}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div>
        <h3 className="text-lg font-semibold tracking-tight">
          {t("title")}
          {summaries
            ? " · " +
              summaries.size +
              (summaries.size === products.length ? "" : " / " + products.length)
            : ""}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground" role="status">
          {filled !== undefined && !progress && summaries
            ? filled
              ? t("localResult", { count: filled })
              : t("unchanged")
            : t("private")}
        </p>
      </div>
      <DraftPhotoJobNotice
        state={photoJob}
        onFailures={() => {
          setFilter("batchFailed");
          setSearch("");
        }}
      />
      {problem ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          {problem}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              setProblem("");
              reload();
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {summaries ? (
        <>
          {!progress
            ? draftActions.map((action) => {
                const remaining = queued.filter((item) => item.action === action);
                if (!remaining.length) return null;
                const tasks = remaining.filter((item) => !item.issue);
                const failed = remaining.filter((item) => !!item.issue);
                return (
                  <div
                    key={action}
                    role="status"
                    className="flex flex-wrap items-center gap-2 text-sm"
                  >
                    <span>{t(`batch.${action}`)}</span>
                    {action === "fill" && (!aiEnabled || !photoJob.canStart) ? (
                      t("batch.unavailable")
                    ) : (
                      <>
                        {failed[0]?.issue ? (
                          <span className="text-danger">{t(`batch.${failed[0].issue}`)}</span>
                        ) : null}
                        {tasks.length ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => resume(action, tasks)}
                          >
                            {t("batch.continue", { count: tasks.length })}
                          </Button>
                        ) : null}
                        {failed.length ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => resume(action, failed)}
                          >
                            {t("batch.retry", { count: failed.length })}
                          </Button>
                        ) : null}
                      </>
                    )}
                  </div>
                );
              })
            : null}
          <div className="grid gap-2 sm:max-w-2xl sm:grid-cols-2">
            <Input
              type="search"
              className="sm:max-w-sm"
              aria-label={t("search")}
              placeholder={t("search")}
              value={search}
              disabled={!!progress}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select value={filter} onValueChange={setFilter} disabled={!!progress}>
              <SelectTrigger aria-label={t("filter")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("all")} · {matches.length}
                </SelectItem>
                {failures.size || filter === "batchFailed" ? (
                  <SelectItem value="batchFailed" disabled={!failures.size}>
                    {t("photoJobReview", { count: failures.size })}
                  </SelectItem>
                ) : null}
                {(
                  [
                    "makerOnly",
                    "exceptions",
                    "suggestions",
                    "photoMissing",
                    "absent",
                    "stale",
                    "photoCheck",
                    "categoryCheck",
                    "templateCheck",
                    "full",
                    ...draftFields,
                  ] as const
                )
                  .filter((key) => filter === key || counts.has(key))
                  .map((key) => (
                    <SelectItem key={key} value={key} disabled={!counts.get(key)}>
                      {key === "makerOnly" ||
                      key === "suggestions" ||
                      key === "exceptions" ||
                      key === "photoMissing" ||
                      key === "absent" ||
                      key === "stale" ||
                      key === "photoCheck" ||
                      key === "categoryCheck" ||
                      key === "templateCheck" ||
                      key === "full"
                        ? t(key)
                        : t("missing", { fields: t(key) })}{" "}
                      · {counts.get(key) ?? 0}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          {lookup.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
              {t("lookupError")}
              <Button type="button" size="sm" variant="ghost" onClick={() => void lookup.refetch()}>
                {t("retry")}
              </Button>
            </div>
          ) : null}
          {lookup.isFetching ? <Spinner /> : null}
          {local.some((x) => x.eligible) || supplier || badFile ? (
            <details className="text-sm">
              <summary className="w-fit cursor-pointer py-1 text-primary">{t("supplier")}</summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!visible.some((p) => found.get(p.productId)?.eligible)}
                  onClick={() =>
                    void downloadTableFile({
                      format: "csv",
                      fileNameBase: "mmarket-sources",
                      header: referenceColumns,
                      rows: visible.flatMap((p) => {
                        const item = found.get(p.productId);
                        return item?.eligible
                          ? [
                              [
                                item.brand,
                                item.model,
                                item.title,
                                item.barcodes.length === 1 ? item.barcodes[0] : "",
                                "",
                                "",
                              ],
                            ]
                          : [];
                      }),
                    })
                  }
                >
                  {t("templateFile")}
                </Button>
                <Input
                  ref={filePicker}
                  className="hidden"
                  aria-label={t("supplier")}
                  type="file"
                  accept=".csv,text/csv"
                  disabled={reading}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void readFile(file);
                  }}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  disabled={reading}
                  onClick={() => filePicker.current?.click()}
                >
                  {t("chooseCsv")}
                </Button>
                {supplier ? (
                  <>
                    <span className="min-w-0 max-w-full break-all">{fileName}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setSupplier(undefined)}
                    >
                      {t("removeFile")}
                    </Button>
                  </>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{t("fileHint")}</p>
              {badFile ? (
                <p className="text-danger" role="alert">
                  {t("fileError")}
                </p>
              ) : supplier ? (
                <p role="status">{t("fileCount", { count: imported?.matched ?? 0 })}</p>
              ) : null}
            </details>
          ) : null}
          <ResponsiveDataList
            key={JSON.stringify([search, filter])}
            items={visible}
            getKey={(p) => p.productId}
            compactPagination
            scrollToTopOnPageChange
            defaultPageSize={10}
            empty={empty}
            renderDesktop={(rows) =>
              rows.length ? <div className="divide-y divide-border">{rows.map(render)}</div> : empty
            }
            mobileItemsClassName="divide-y divide-border"
            renderMobile={render}
          />
        </>
      ) : !problem ? (
        <Spinner />
      ) : null}
      {preview ? (
        <DraftPreview open={!editor} close={() => setPreview(false)} edit={setEditor} />
      ) : null}
      {brandsOpen ? (
        <BrandConfirmation
          members={members}
          close={(refresh, productIds) => {
            setBrandsOpen(false);
            if (refresh) {
              if (productIds) void refreshRows(productIds);
              else reload();
            }
          }}
        />
      ) : null}
      {categoriesOpen ? (
        <CategoryConfirmation
          members={categoryMembers}
          close={(refresh, productIds) => {
            setCategoriesOpen(false);
            if (refresh) {
              if (productIds) void refreshRows(productIds);
              else reload();
            }
          }}
        />
      ) : null}
      {editor ? (
        <Editor
          product={editor}
          suggestion={found.get(editor.productId)}
          close={(saved) => {
            setEditor(undefined);
            if (saved) void refreshRows([editor.productId]);
          }}
        />
      ) : null}
      <Dialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !startPhotoJob.isLoading) setConfirmation(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader className="sm:pr-16">
            <DialogTitle>{t("fill", { count: approved.length })}</DialogTitle>
            <DialogDescription>{t("disclosure", { count: approved.length })}</DialogDescription>
          </DialogHeader>
          {options.all.length > 1 ? (
            <DialogBody className="py-4">
              <Select value={slice} onValueChange={(value) => setSlice(value as typeof slice)}>
                <SelectTrigger aria-label={t("aiScope")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.all.length > 10 ? (
                    <SelectItem value="sample">
                      {t("sample", { count: options.sample.length })}
                    </SelectItem>
                  ) : null}
                  {options.priority.length > 0 && options.priority.length < options.all.length ? (
                    <SelectItem value="priority">
                      {t("priority", { count: options.priority.length })}
                    </SelectItem>
                  ) : null}
                  <SelectItem value="all">{t("aiAll", { count: options.all.length })}</SelectItem>
                </SelectContent>
              </Select>
            </DialogBody>
          ) : null}
          {approved.length > 2000 ? (
            <p role="alert" className="px-5 pb-3 text-sm text-danger">
              {t("photoJobLimit", { count: 2000 })}
            </p>
          ) : null}
          {startPhotoJob.isError ? (
            <p role="alert" className="px-5 pb-3 text-sm text-danger">
              {translateError(errors, startPhotoJob.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={startPhotoJob.isLoading}
              onClick={() => setConfirmation(undefined)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={
                startPhotoJob.isLoading ||
                !photoJob.canStart ||
                !approved.length ||
                approved.length > 2000
              }
              onClick={() => {
                if (confirmation && approved.length) void startPhotos();
              }}
            >
              {startPhotoJob.isLoading ? <Spinner /> : null}
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
