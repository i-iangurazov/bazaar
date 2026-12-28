"use client";

import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiPrivacyConsent } from "@/components/ai-privacy-consent";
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
  MMARKET_DRAFT_JOB_LIMIT,
  draftCheckpointKey,
  readDraftCheckpoint,
  runDraftBatch,
  saveDraftCheckpoint,
  type DraftAction,
  type DraftProgress,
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
  type DraftReview,
} from "@/lib/mMarketDraft";
import { fromSupplier, referenceColumns, type MatchRecord } from "@/lib/mMarketMatches";
import { downloadTableFile, parseCsvTextRows } from "@/lib/fileExport";
import {
  fetchProductImageDirectUploadTarget,
  fetchProductImageUpload,
  productPhotoAccept,
  putProductImageDirectUpload,
  resolveProductImageUploadMimeType,
  type ProductImageDirectUploadTarget,
} from "@/lib/productImageUpload";
import { trpc } from "@/lib/trpc";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  workspaceFilterKeys,
  type WorkspaceSelection,
  type WorkspacePageInput,
  type WorkspaceActionInput,
} from "@/lib/mMarketWorkspacePage";
import type {
  readWorkspacePage,
  readWorkspaceAction,
} from "@/server/services/mMarketWorkspacePage";
import type { MMarketPreparation } from "@/server/services/mMarketPreparation";

import { DraftPreview } from "./draft-preview";
import { DraftPhotoJobNotice, useDraftPhotoJob } from "./draft-photo-job";
import { CatalogProgress, projectionInterval, projectionState } from "./catalog-progress";
import { CatalogLocalJobNotice, useCatalogLocalJob } from "./catalog-local-job";
import { translateError } from "@/lib/translateError";

type Product = Pick<MMarketPreparation["rows"][number], "productId" | "name" | "sku"> & {
  reasons?: readonly string[];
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
  initialTerm = "",
}: {
  select: (row: CategoryOption) => void;
  close: () => void;
  initialTerm?: string;
}) {
  const t = useTranslations("mMarketDrafts");
  const [term, setTerm] = useState(initialTerm);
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
              scrollToTopOnPageChange="instant"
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
  (resolvedByReference(row) ||
    (!row.reference &&
      row.canConfirmMaker &&
      !row.categoryCheck &&
      !row.templateCheck &&
      !row.photoMissing &&
      !row.photoCheck &&
      !row.difference &&
      row.missing.length === 1 &&
      row.missing[0] === "manufacturer")) &&
  !blockedOffer(product);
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
      b.length - a.length ||
      a[0].row.brand.localeCompare(b[0].row.brand),
  );
  const [selectedGroup, setGroup] = useState(() => choices[0]?.[0] ?? "");
  const [manual, setManual] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const group = groups.get(selectedGroup) ?? [];
  const brand = group[0]?.row.brand;
  const suggested = group[0]?.row.reference?.manufacturer;
  const [useBrand, setUseBrand] = useState(false);
  const maker = suggested ?? (useBrand ? (brand ?? "") : manual);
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
        ...(useBrand ? { useBrand: true as const } : {}),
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
              setUseBrand(false);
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
                <>
                  <label className="flex items-center gap-3 text-sm">
                    <Checkbox
                      disabled={busy || failed || !manufacturerInput.safeParse(brand).success}
                      checked={useBrand}
                      onCheckedChange={(value) => setUseBrand(value === true)}
                    />
                    {t("useBrand", { brand })}
                  </label>
                  {!useBrand ? (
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
                  ) : null}
                </>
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
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);
  const uploadErrors = useTranslations("errors");
  const query = trpc.mMarket.drafts.get.useQuery(
    { productId: product.productId },
    { retry: false, refetchOnWindowFocus: false, staleTime: 0 },
  );
  const edit = trpc.mMarket.drafts.edit.useMutation();
  async function uploadPhoto(file: File) {
    setUploading(true);
    setUploadError("");
    try {
      let url: string | undefined;
      if (resolveProductImageUploadMimeType(file)) {
        const response = await fetchProductImageDirectUploadTarget({ file });
        const target = (await response.json()) as Partial<ProductImageDirectUploadTarget> & {
          message?: string;
        };
        if (!response.ok) throw new Error(target.message ?? "genericMessage");
        if (target.method === "PUT" && target.uploadUrl && target.url) {
          const result = await putProductImageDirectUpload({
            target: target as ProductImageDirectUploadTarget,
            file,
          });
          if (!result.ok) throw new Error("genericMessage");
          url = target.url;
        }
      }
      if (!url) {
        const body = new FormData();
        body.set("file", file);
        const response = await fetchProductImageUpload({
          url: "/api/product-images/upload",
          formData: body,
        });
        const result = (await response.json()) as { url?: string; message?: string };
        if (!response.ok || !result.url) throw new Error(result.message ?? "genericMessage");
        url = result.url;
      }
      const uploaded = new URL(url, window.location.origin).href;
      setVerified(false);
      setDraft((current) => {
        if (!current) return current;
        const inherited = current.inheritedPhotos.filter((photo) => photo.startsWith("https://"));
        const existing = current.listing.photoUrls.length ? current.listing.photoUrls : inherited;
        const photoUrls = [...new Set([...existing, uploaded])];
        return {
          ...current,
          photoUrl: photoUrls[0] ?? null,
          listing: { ...current.listing, photoUrls },
        };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "genericMessage";
      setUploadError(
        uploadErrors.has(message) ? uploadErrors(message) : uploadErrors("genericMessage"),
      );
    } finally {
      setUploading(false);
    }
  }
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
        initialTerm={draft.categoryOption ? "" : draft.content.category}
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
        if (!open && !edit.isLoading && !uploading) close(false);
      }}
    >
      <DialogContent>
        <DialogHeader className="sm:pr-16">
          <DialogTitle className="max-h-24 overflow-y-auto break-words">{product.name}</DialogTitle>
          <DialogDescription>
            {product.sku} · {t("title")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="scroll-py-4 space-y-2 py-4 sm:space-y-3 sm:py-6">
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
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={photoInput}
                  type="file"
                  accept={productPhotoAccept}
                  className="sr-only"
                  tabIndex={-1}
                  aria-label={t("channel.uploadPhoto")}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void uploadPhoto(file);
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={
                    uploading ||
                    edit.isLoading ||
                    (draft.listing.photoUrls.length ||
                      draft.inheritedPhotos.filter((photo) => photo.startsWith("https://"))
                        .length) >= 12
                  }
                  onClick={() => photoInput.current?.click()}
                >
                  {uploading ? <Spinner /> : null}
                  {t("channel.uploadPhoto")}
                </Button>
                {uploadError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {uploadError}
                  </p>
                ) : null}
              </div>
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
                  {draft.review.checks.map((check, index) => (
                    <p key={index}>
                      {check.kind === "identity" && !check.photo
                        ? t("photoIssues.identity")
                        : check.kind === "watermark" ||
                            check.kind === "overlayLogo" ||
                            check.kind === "overlayUnclear"
                          ? t(check.kind)
                          : t(
                              check.kind === "unreadable" && !check.photo ? "unseen" : "comparison",
                              {
                                title: check.title,
                                photo: check.photo || t("unclear"),
                              },
                            )}
                    </p>
                  ))}
                  <label className="flex items-center gap-2">
                    <Checkbox
                      disabled={edit.isLoading || !draft.photoUrl || observed !== draft.photoUrl}
                      checked={verified}
                      onCheckedChange={(v) => setVerified(v === true)}
                    />
                    {t(
                      draft.review.checks.some(
                        (c) =>
                          c.kind === "watermark" ||
                          c.kind === "overlayLogo" ||
                          c.kind === "overlayUnclear",
                      )
                        ? "verifiedOverlay"
                        : "verified",
                    )}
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
                          {draft.categoryOption?.name || t("chooseCategory")}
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
                          {draft.categoryConflict &&
                          draft.categoryOption?.id === original?.categoryOption?.id ? (
                            <span role="alert" className="text-destructive">
                              {t("categoryConflict")}
                            </span>
                          ) : draft.categoryOption ? (
                            draft.categoryOption.path.split(" › ").slice(0, -1).join(" › ")
                          ) : (draft.review?.categoryHint && !draft.stale) ||
                            draft.content.category ? (
                            t("unmatched", {
                              name:
                                draft.review?.categoryHint && !draft.stale
                                  ? draft.review.categoryHint
                                  : draft.content.category,
                            })
                          ) : (
                            t("categoryCheck")
                          )}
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
            disabled={edit.isLoading || uploading}
            onClick={() => close(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={
              !draft || edit.isLoading || uploading || conflict || query.isError || !!invalidProof
            }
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
  selection: WorkspaceSelection;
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
  selection,
  back,
  autoPrepare,
  initialFilter,
  scope,
}: WorkspaceProps & { scope: string }) {
  const t = useTranslations("mMarketDrafts");
  const utils = trpc.useUtils();
  const [filter, setFilterValue] = useState<WorkspacePageInput["filter"]>(
    (initialFilter as WorkspacePageInput["filter"]) ?? "all",
  );
  const [brands, setBrands] = useState<Member[]>();
  const [categories, setCategories] = useState<Member[]>();
  const prepare = trpc.mMarket.drafts.prepare.useMutation({ retry: false });
  const [prepared, setPrepared] = useState<{ filled: number; updated: number }>();
  const match = trpc.mMarket.drafts.matchCategories.useMutation({ retry: false });
  const create = trpc.mMarket.drafts.create.useMutation({ retry: false });
  const startPhotoJob = trpc.mMarket.drafts.startPhotoJob.useMutation({ retry: false });
  const errors = useTranslations("errors");
  const requestId = useRef<string | undefined>(undefined);
  const [data, setData] = useState<Awaited<ReturnType<typeof readWorkspacePage>>>();
  const localEdits = useRef(new Map<string, DraftSummary>());
  const [loadedFilter, setLoadedFilter] = useState<{
    search: string;
    filter: string;
    page: number;
    pageSize: number;
  }>();
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [editor, setEditor] = useState<EditorProduct>();
  const [preview, setPreview] = useState(false);
  const [search, setSearchValue] = useState("");
  const settledSearch = useDebouncedValue(search);
  const projection = projectionState(data);
  const selectionReady =
    data &&
    !loading &&
    search === settledSearch &&
    loadedFilter?.search === settledSearch &&
    loadedFilter.filter === filter &&
    loadedFilter.page === page &&
    loadedFilter.pageSize === pageSize &&
    (!projection || projection === "READY");
  const [problem, setProblem] = useState("");
  const [progress, setProgress] = useState<DraftProgress>();
  const [stopping, setStopping] = useState(false);
  const [checkpoint, setCheckpoint] = useState(() => readDraftCheckpoint(scope));
  const started = useRef(false);
  const running = useRef<AbortController | undefined>(undefined);
  const [confirmation, setConfirmation] = useState<Member[]>();
  const consent = trpc.userSettings.aiConsent.useQuery(undefined, {
    enabled: !!confirmation,
    retry: false,
  });
  const { reset: resetStartPhotoJob } = startPhotoJob;
  const [slice, setSlice] = useState<keyof ReturnType<typeof draftAiOptions>>("all");
  const options = useMemo(
    () =>
      draftAiOptions(
        (confirmation ?? []).map(({ row }) => row),
        new Set(
          (confirmation ?? [])
            .filter(({ product }) => blockedOffer(product))
            .map(({ row }) => row.productId),
        ),
      ),
    [confirmation],
  );
  const approved = options[slice];
  const repeatCount = approved.filter((row) => row.photoReanalysis && !row.canInspectPhoto).length;
  const photosOnly = approved.length > 0 && approved.every((row) => row.photoMissing === false);
  useEffect(() => {
    requestId.current = undefined;
    resetStartPhotoJob();
  }, [confirmation, slice, resetStartPhotoJob]);
  const [retry, refresh] = useState(0);
  const mounted = useRef(false);
  const snapshotId = useRef(selection.snapshotId);
  const forceRefresh = useRef(false);
  const [refreshingRows, setRefreshingRows] = useState(new Set<string>());
  const reload = useCallback(() => {
    forceRefresh.current = true;
    refresh((n) => n + 1);
  }, []);
  const refreshView = useCallback(() => refresh((n) => n + 1), []);
  const refreshRows = useCallback(
    async (productIds: string[], singleSave = false) => {
      if (!productIds.length || !mounted.current) return;
      // Keep the page and edit controls responsive. Only the visible changed rows
      // need detail requests; counts are reconciled against a new server snapshot.
      const ids = productIds.filter((id) =>
        data?.rows.some(({ product }) => product.productId === id),
      );
      setRefreshingRows(new Set(ids));
      try {
        if (ids.length) {
          const rows = await utils.client.mMarket.drafts.summaries.mutate({
            productIds: [...new Set(ids)],
          });
          if (!mounted.current) return;
          const updated = new Map(rows.map((row) => [row.productId, row]));
          for (const row of rows) {
            if ((localEdits.current.get(row.productId)?.revision ?? 0) <= row.revision)
              localEdits.current.set(row.productId, row);
          }
          setData(
            (previous) =>
              previous && {
                ...previous,
                rows: previous.rows.map((item) => {
                  if (!updated.has(item.product.productId)) return item;
                  return {
                    ...item,
                    row: updated.get(item.product.productId)!,
                    hint: null,
                    issue: null,
                  };
                }),
              },
          );
        }
      } catch {
        if (mounted.current) setProblem(t("loadError"));
      } finally {
        if (mounted.current) {
          setRefreshingRows(new Set());
          if (singleSave && selection.projection) refreshView();
          else reload();
        }
      }
    },
    [data?.rows, t, utils, reload, refreshView, selection.projection],
  );
  const photoJob = useDraftPhotoJob(reload);
  const localJob = useCatalogLocalJob(!!selection.projection, refreshView, selection.selectionId);
  const startLocalJob = trpc.mMarket.drafts.local.start.useMutation({ retry: false });
  const localRequestId = useRef<string | undefined>(undefined);
  const localActionRequests = useRef(new Map<string, string>());
  const [supplier, setSupplier] = useState<string[][]>();
  const [badFile, setBadFile] = useState(false);
  const [reading, setReading] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const failuresInput = useMemo(
    () =>
      (photoJob.job?.failures ?? []).map(({ productId, revision, errorMessage }) => ({
        productId,
        revision,
        errorMessage,
      })),
    [photoJob.job?.failures],
  );
  const filters = useMemo(
    () => ({
      selection,
      search: settledSearch,
      filter,
      checkpoint,
      supplier,
      failures: failuresInput,
    }),
    [selection, settledSearch, filter, checkpoint, supplier, failuresInput],
  );
  const setFilter = (value: string) => {
    setFilterValue(value as WorkspacePageInput["filter"]);
    setPage(1);
  };
  const setSearch = (value: string) => {
    setSearchValue(value);
    setPage(1);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      running.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (progress) return;
    let active = true;
    const controller = new AbortController();
    const refreshSnapshot = forceRefresh.current;
    forceRefresh.current = false;
    setLoading(true);
    void utils.client.mMarket.drafts.workspacePage
      .mutate(
        {
          ...filters,
          snapshotId: snapshotId.current,
          page,
          pageSize,
          refresh: refreshSnapshot,
        },
        { signal: controller.signal },
      )
      .then((result) => {
        if (!active) return;
        snapshotId.current = result.snapshotId;
        setLoadedFilter({ search: settledSearch, filter, page: result.page, pageSize });
        setData({
          ...result,
          rows: result.rows.map((item) => {
            const local = localEdits.current.get(item.product.productId);
            if (!local) return item;
            if (item.row && item.row.revision >= local.revision) {
              localEdits.current.delete(item.product.productId);
              return item;
            }
            return { ...item, row: local, hint: null, issue: null };
          }),
        });
        if (result.page !== page) setPage(result.page);
        setProblem("");
      })
      .catch(() => {
        if (active) setProblem(t("loadError"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [filters, page, pageSize, retry, progress, t, utils, settledSearch, filter]);
  const projectionPollInterval = projectionInterval(data);
  useEffect(() => {
    if (progress || !projectionPollInterval) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh((n) => n + 1);
    }, projectionPollInterval);
    return () => window.clearInterval(timer);
  }, [projectionPollInterval, progress]);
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
      setPage(1);
    } catch {
      setBadFile(true);
    } finally {
      setReading(false);
    }
  };
  const visible = useMemo(() => data?.rows.map(({ product }) => product) ?? [], [data]);
  const summaries = useMemo(
    () =>
      data && new Map(data.rows.flatMap(({ row }) => (row ? [[row.productId, row] as const] : []))),
    [data],
  );
  const found = useMemo(
    () =>
      new Map(
        (data?.rows ?? []).flatMap(({ hint }) => (hint ? [[hint.productId, hint] as const] : [])),
      ),
    [data],
  );
  const failures = useMemo(
    () =>
      new Map(
        (data?.rows ?? []).flatMap(({ issue, product }) =>
          issue ? [[product.productId, issue] as const] : [],
        ),
      ),
    [data],
  );
  const counts = data?.counts ?? {};
  const aiEnabled = isAiFeaturesEnabled() && isAiDescriptionGenerationEnabled();
  const loadAction = useCallback(
    async (
      action: WorkspaceActionInput["action"],
      extra: Partial<Pick<WorkspaceActionInput, "resumeAction" | "failed">> = {},
    ) => {
      if (
        actionLoading ||
        localJob.running ||
        startLocalJob.isLoading ||
        !data ||
        !selectionReady ||
        problem
      )
        return undefined;
      setActionLoading(true);
      try {
        let offset: number | null = 0;
        const result: Awaited<ReturnType<typeof readWorkspaceAction>> = {
          targets: [],
          members: [],
          slots: [],
          suppliers: [],
          nextOffset: null,
        };
        do {
          const batch: Awaited<ReturnType<typeof readWorkspaceAction>> =
            await utils.client.mMarket.drafts.workspaceAction.mutate({
              ...filters,
              ...extra,
              action,
              snapshotId: data.snapshotId,
              offset,
            });
          result.targets.push(...batch.targets);
          result.members.push(...batch.members);
          result.slots.push(...batch.slots);
          result.suppliers.push(...batch.suppliers);
          offset = batch.nextOffset;
        } while (offset !== null && mounted.current);
        return mounted.current ? result : undefined;
      } catch {
        if (mounted.current) setProblem(t("loadError"));
        return undefined;
      } finally {
        if (mounted.current) setActionLoading(false);
      }
    },
    [
      actionLoading,
      localJob.running,
      startLocalJob.isLoading,
      data,
      selectionReady,
      problem,
      utils,
      filters,
      t,
    ],
  );
  const startPhotos = async () => {
    if (
      !approved.length ||
      approved.length > MMARKET_DRAFT_JOB_LIMIT ||
      !photoJob.canStart ||
      startPhotoJob.isLoading
    )
      return;
    requestId.current ??= crypto.randomUUID();
    try {
      await startPhotoJob.mutateAsync({
        requestId: requestId.current,
        targets: approved.map(asTarget),
        allowProvider: true,
      });
      const ids = new Set(approved.map((row) => row.productId));
      const remaining = checkpoint.filter(
        (slot) => slot.action !== "fill" || !ids.has(slot.productId),
      );
      saveDraftCheckpoint(scope, remaining);
      setCheckpoint(remaining);
      setConfirmation(undefined);
      void photoJob.query.refetch();
    } catch {
      void photoJob.query.refetch();
    }
  };
  const run = useCallback(
    async (action: DraftAction, targets: ReturnType<typeof asTarget>[]) => {
      if (action === "fill" || running.current || !targets.length || !scope) return;
      const controller = new AbortController();
      running.current = controller;
      setPrepared(action === "prepare" ? { filled: 0, updated: 0 } : undefined);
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
                setPrepared((n) => ({
                  filled: (n?.filled ?? 0) + result.filled,
                  updated: (n?.updated ?? 0) + result.updated,
                }));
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
  // Opening this workspace through Prepare can start local-only preparation for
  // the confirmed selection. Ordinary navigation and paid AI never start work.
  useEffect(() => {
    if (
      !autoPrepare ||
      !data ||
      !selectionReady ||
      actionLoading ||
      !scope ||
      started.current ||
      photoJob.running ||
      localJob.running ||
      (selection.projection && !localJob.query.isSuccess) ||
      problem
    )
      return;
    started.current = true;
    if (!data.prepareCount) return;
    if (selection.projection) {
      localRequestId.current ??= crypto.randomUUID();
      void startLocalJob
        .mutateAsync({
          selection,
          snapshotId: data.snapshotId,
          action: "prepare",
          requestId: localRequestId.current,
          checkpoint,
        })
        .then(() => localJob.query.refetch())
        .catch(() => {
          if (mounted.current) {
            started.current = false;
            setProblem(t("loadError"));
          }
        });
    } else
      void loadAction("prepare").then((result) => {
        if (result?.targets.length) void run("prepare", result.targets);
      });
  }, [
    autoPrepare,
    data,
    selectionReady,
    actionLoading,
    scope,
    photoJob.running,
    localJob.running,
    localJob.query.isSuccess,
    selection,
    checkpoint,
    startLocalJob,
    localJob.query,
    t,
    problem,
    loadAction,
    run,
  ]);
  const resume = async (action: DraftAction, failed: boolean) => {
    const result = await loadAction("resume", { resumeAction: action, failed });
    if (!result) return;
    if (action === "fill") {
      setSlice("all");
      setConfirmation(result.members);
    } else
      void run(
        action,
        result.slots.map(({ productId, revision }) => ({ productId, revision })),
      );
  };
  const runSelection = async (action: "create" | "match") => {
    if (selection.projection && data && selectionReady) {
      const key = JSON.stringify([action, data.snapshotId, settledSearch, filter]);
      const requestId = localActionRequests.current.get(key) ?? crypto.randomUUID();
      localActionRequests.current.set(key, requestId);
      try {
        await startLocalJob.mutateAsync({
          ...filters,
          action,
          snapshotId: data.snapshotId,
          requestId,
        });
        localActionRequests.current.delete(key);
        void localJob.query.refetch();
      } catch {
        if (mounted.current) setProblem(t("loadError"));
      }
      return;
    }
    const result = await loadAction(action);
    if (result?.targets.length) void run(action, result.targets);
  };
  const openMembers = async (action: "brands" | "categories" | "fill") => {
    const result = await loadAction(action);
    if (!result) return;
    if (action === "brands") setBrands(result.members);
    else if (action === "categories") setCategories(result.members);
    else {
      setSlice(result.members.length > 10 ? "sample" : "all");
      setConfirmation(result.members);
    }
  };
  const downloadSupplier = async () => {
    const result = await loadAction("supplier");
    if (result)
      await downloadTableFile({
        format: "csv",
        fileNameBase: "mmarket-sources",
        header: referenceColumns,
        rows: result.suppliers.map((item) => [
          item.brand,
          item.model,
          item.title,
          item.barcodes.length === 1 ? item.barcodes[0] : "",
          "",
          "",
        ]),
      });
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
            <span className="block text-xs font-normal text-muted-foreground">
              {p.sku}
              {row?.coverCount ? " · " + t("sharedCover", { count: row.coverCount }) : null}
            </span>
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
              <span className="flex min-w-0 flex-col">
                <span className="font-medium text-foreground">
                  {row.photoIssue ? t(`photoIssues.${row.photoIssue}`) : t("photoCheck")}
                </span>
                {row.observedMark ? (
                  <span className="text-xs tabular-nums">
                    {row.expectedMark
                      ? t("marks", { expected: row.expectedMark, observed: row.observedMark })
                      : t("seen", { observed: row.observedMark })}
                  </span>
                ) : row.expectedMark || row.difference ? (
                  <span className="text-xs tabular-nums">{row.expectedMark || row.difference}</span>
                ) : null}
              </span>
            ) : row.categoryCheck ? (
              t(row.categoryConflict ? "categoryConflict" : "categoryCheck")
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
            {aiEnabled && photoJob.canStart && (canFillDraft(row) || row.canInspectPhoto) ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={
                  !!progress || actionLoading || !selectionReady || refreshingRows.has(p.productId)
                }
                title={t(
                  row.canInspectPhoto
                    ? "inspectPhoto"
                    : row.photoReanalysis
                      ? "recheckPhoto"
                      : "one",
                )}
                aria-label={
                  t(
                    row.canInspectPhoto
                      ? "inspectPhoto"
                      : row.photoReanalysis
                        ? "recheckPhoto"
                        : "one",
                  ) +
                  " · " +
                  p.sku
                }
                onClick={() => {
                  setSlice("all");
                  setConfirmation([{ row, product: p }]);
                }}
              >
                <SparklesIcon className="h-4 w-4" aria-hidden />
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={!!progress || actionLoading || refreshingRows.has(p.productId)}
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
        ) : data ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={actionLoading}
              onClick={() => setPreview(true)}
            >
              {t("preview.title")}
            </Button>
            {data.actions.match ? (
              <Button
                type="button"
                disabled={
                  !selectionReady ||
                  localJob.running ||
                  startLocalJob.isLoading ||
                  actionLoading ||
                  !!problem
                }
                onClick={() => void runSelection("match")}
              >
                {t("match", { count: data.actions.match })}
              </Button>
            ) : null}
            {data.actions.categories ? (
              <Button
                type="button"
                variant="secondary"
                disabled={
                  !selectionReady ||
                  localJob.running ||
                  startLocalJob.isLoading ||
                  actionLoading ||
                  !!problem
                }
                onClick={() => void openMembers("categories")}
              >
                {t("categoryGroups")}
              </Button>
            ) : null}
            {data.actions.brands ? (
              <Button
                type="button"
                variant="secondary"
                disabled={
                  !selectionReady ||
                  localJob.running ||
                  startLocalJob.isLoading ||
                  actionLoading ||
                  !!problem
                }
                onClick={() => void openMembers("brands")}
              >
                {data.actions.references
                  ? t("sourcesCount", { count: data.actions.references })
                  : t("makers")}
              </Button>
            ) : null}
            {data.actions.create ? (
              <Button
                type="button"
                disabled={
                  !selectionReady ||
                  localJob.running ||
                  startLocalJob.isLoading ||
                  actionLoading ||
                  !!problem
                }
                onClick={() => void runSelection("create")}
              >
                {t("create", { count: data.actions.create })}
              </Button>
            ) : null}
            {aiEnabled && photoJob.canStart && data.actions.fill ? (
              <Button
                type="button"
                variant={data.actions.create ? "secondary" : "primary"}
                disabled={
                  !selectionReady ||
                  localJob.running ||
                  startLocalJob.isLoading ||
                  actionLoading ||
                  !!problem
                }
                onClick={() => void openMembers("fill")}
              >
                <SparklesIcon className="h-4 w-4" aria-hidden />
                {t("fill", { count: data.actions.fill })}
              </Button>
            ) : null}
            {actionLoading ? <Spinner /> : null}
          </div>
        ) : null}
      </div>
      <div>
        <h3 className="text-lg font-semibold tracking-tight">
          {t("title")}
          {data
            ? " · " +
              data.draftCount +
              (data.draftCount === data.catalogCount ? "" : " / " + data.catalogCount)
            : ""}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground" role="status">
          {prepared && !progress && data
            ? prepared.updated > prepared.filled
              ? t("localJob.updated", { count: prepared.updated })
              : prepared.filled
                ? t("localResult", { count: prepared.filled })
                : t("unchanged")
            : t("private")}
        </p>
      </div>
      <CatalogLocalJobNotice state={localJob} />
      {data?.projectionStatus ? (
        <CatalogProgress
          report={data}
          retry={reload}
          busy={loading || actionLoading || !!progress}
        />
      ) : null}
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
      {data ? (
        <>
          {!progress
            ? data.queue.map(({ action, pending, failed, issue }) =>
                pending || failed ? (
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
                        {issue ? <span className="text-danger">{t(`batch.${issue}`)}</span> : null}
                        {pending ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={
                              !selectionReady ||
                              localJob.running ||
                              startLocalJob.isLoading ||
                              actionLoading ||
                              !!problem
                            }
                            onClick={() => void resume(action, false)}
                          >
                            {t("batch.continue", { count: pending })}
                          </Button>
                        ) : null}
                        {failed ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={
                              !selectionReady ||
                              localJob.running ||
                              startLocalJob.isLoading ||
                              actionLoading ||
                              !!problem
                            }
                            onClick={() => void resume(action, true)}
                          >
                            {t("batch.retry", { count: failed })}
                          </Button>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null,
              )
            : null}
          <div className="grid gap-2 sm:max-w-2xl sm:grid-cols-2">
            <Input
              type="search"
              className="sm:max-w-sm"
              aria-label={t("search")}
              placeholder={t("search")}
              value={search}
              disabled={!!progress || actionLoading}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select value={filter} onValueChange={setFilter} disabled={!!progress || actionLoading}>
              <SelectTrigger aria-label={t("filter")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("all")} · {data.searchedCount}
                </SelectItem>
                {data.failureCount || filter === "batchFailed" ? (
                  <SelectItem value="batchFailed" disabled={!data.failureCount}>
                    {t("photoJobReview", { count: data.failureCount })}
                  </SelectItem>
                ) : null}
                {workspaceFilterKeys
                  .filter((key) => filter === key || !!counts[key])
                  .map((key) => (
                    <SelectItem key={key} value={key} disabled={!counts[key]}>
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
                      · {counts[key] ?? 0}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          {loading ? <Spinner /> : null}
          {data.supplierAvailable || supplier || badFile ? (
            <details className="text-sm">
              <summary className="w-fit cursor-pointer py-1 text-primary">{t("supplier")}</summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!data.actions.supplier || actionLoading || !selectionReady || !!problem}
                  onClick={() => void downloadSupplier()}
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
                <p role="status">{t("fileCount", { count: data.supplierMatched })}</p>
              ) : null}
            </details>
          ) : null}
          <ResponsiveDataList
            items={visible}
            page={data.page}
            totalItems={data.total}
            onPageChange={(next) => {
              if (!actionLoading && !progress) setPage(next);
            }}
            onPageSizeChange={(next) => {
              if (!actionLoading && !progress) {
                setPageSize(next);
                setPage(1);
              }
            }}
            getKey={(p) => p.productId}
            compactPagination
            scrollToTopOnPageChange="instant"
            defaultPageSize={pageSize}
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
        <DraftPreview
          open={!editor}
          close={() => setPreview(false)}
          edit={setEditor}
          snapshotId={data?.snapshotId}
        />
      ) : null}
      {brands ? (
        <BrandConfirmation
          members={brands}
          close={(refresh, productIds) => {
            setBrands(undefined);
            if (refresh) {
              if (productIds) void refreshRows(productIds);
              else reload();
            }
          }}
        />
      ) : null}
      {categories ? (
        <CategoryConfirmation
          members={categories}
          close={(refresh, productIds) => {
            setCategories(undefined);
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
            if (saved) void refreshRows([editor.productId], true);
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
            <DialogTitle>
              {approved[0]?.canInspectPhoto ? t("inspectPhoto") : t("batch.fill")}
            </DialogTitle>
            <DialogDescription>
              {t(photosOnly ? "photosDisclosure" : "disclosure", { count: approved.length })}
              {repeatCount > 0 ? " " + t("aiRepeatCount", { count: repeatCount }) : null}
            </DialogDescription>
          </DialogHeader>
          {confirmation ? (
            <DialogBody className="py-4">
              <AiPrivacyConsent>
                {options.all.length > 1 ? (
                  <Select
                    value={slice}
                    disabled={startPhotoJob.isLoading}
                    onValueChange={(value) => setSlice(value as typeof slice)}
                  >
                    <SelectTrigger aria-label={t("aiScope")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {options.all.length > 10 ? (
                        <SelectItem value="sample">
                          {t("sample", { count: options.sample.length })}
                        </SelectItem>
                      ) : null}
                      {options.priority.length > 0 &&
                      options.priority.length < options.photos.length ? (
                        <SelectItem value="priority">
                          {t("priority", { count: options.priority.length })}
                        </SelectItem>
                      ) : null}
                      {options.photos.length > 0 && options.photos.length < options.all.length ? (
                        <SelectItem value="photos">
                          {t("aiPhotos", { count: options.photos.length })}
                        </SelectItem>
                      ) : null}
                      <SelectItem value="all">
                        {t("aiAll", { count: options.all.length })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                ) : null}
              </AiPrivacyConsent>
            </DialogBody>
          ) : null}
          {approved.length > MMARKET_DRAFT_JOB_LIMIT ? (
            <p role="alert" className="px-5 pb-3 text-sm text-danger">
              {t("photoJobLimit", { count: MMARKET_DRAFT_JOB_LIMIT })}
            </p>
          ) : null}
          {startPhotoJob.isError ? (
            <p role="alert" className="px-5 pb-3 text-sm text-danger">
              {startPhotoJob.error.message === "aiDescriptionNotConfigured"
                ? t("aiUnavailable")
                : translateError(errors, startPhotoJob.error)}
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
                !consent.data?.granted ||
                !approved.length ||
                approved.length > MMARKET_DRAFT_JOB_LIMIT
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
