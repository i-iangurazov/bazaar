import type { moderationRepair } from "@/lib/baamModeration";
import { createHash } from "node:crypto";
import { corroboratesPhotoAlias } from "./mMarketPhotoIdentity";
import { confirmsPriorMarking } from "./mMarketDraftEvidence";

import { Prisma, type MMarketDraft } from "@prisma/client";
import { z } from "zod";

import {
  draftContent,
  makerSourceUrl,
  evidenceInput,
  listingFields,
  type ListingFields,
  draftBatchLimit,
  draftReadLimit,
  draftBrandKey,
  manufacturerInput,
  draftFields,
  draftReview,
  MMARKET_PHOTO_ANALYSIS_VERSION,
  type DraftReview,
  missingDraftFields,
  type DraftContent,
  type DraftSummary,
} from "@/lib/mMarketDraft";
import { localMatches, type MatchRecord, type MatchSource } from "@/lib/mMarketMatches";
import { prisma } from "@/server/db/prisma";
import { AppError } from "./errors";
import {
  MMARKET_BASE_TEMPLATE_DEFINITIONS,
  normalizeSpecLabel,
  normalizeMMarketSpec,
  toSpecString,
} from "./mMarketCatalogFields";
import {
  catalogCategory,
  catalogCategoryHint,
  categoryConflictsWithProduct,
  draftCategories,
  localCatalogCategory,
  proposeCatalogCategory,
  observedApplianceCategory,
  observedSupplyCategory,
  requiresCategoryContext,
} from "./mMarketDraftCatalog";
import { draftSpecTemplates } from "./mMarketDraftTemplates";
import {
  isDraftVariantDesignation,
  localDraftFacts,
  explicitTitleOption,
  verifiedTitleDesignation,
} from "./mMarketLocalFacts";
import { publicDraftReference } from "./mMarketPublicReferences";
import {
  declaredProductBrand,
  markedOption,
  corroboratedColor,
  sourceSpecifications,
  possibleBrand,
  reconcileDraft,
  sameTransliteratedBrand,
} from "./mMarketDraftEvidence";
import { suggestDraftContent } from "./mMarketDraftAi";
import { normalizeProductImageUrl } from "./productImageStorage";
import { directMMarketPhoto, mMarketPhotoSources } from "./mMarketPhotoSource";
import { resolveProductMediaUrls } from "@/lib/productMedia";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { recordCatalogDraftEdit } from "./mMarketCatalogInvalidation";

type Scope = { organizationId: string; userId: string; storeIds: string[] | null };
const denied = () => new AppError("forbidden", "FORBIDDEN", 403);
const conflict = () => new AppError("conflict", "CONFLICT", 409);

async function mappedProducts(scope: Scope, db: Prisma.TransactionClient) {
  const { organizationId, storeIds } = scope;
  await assertMarketplaceFeature(organizationId, "LIVE", db);
  const branches = await db.mMarketBranchMapping.findMany({
    where: {
      orgId: organizationId,
      store: { organizationId },
      ...(storeIds ? { storeId: { in: storeIds } } : {}),
    },
    select: { storeId: true, mmarketBranchId: true },
  });
  const mapped = branches.filter((b) => b.mmarketBranchId.trim()).map((b) => b.storeId);
  return {
    organizationId,
    isDeleted: false,
    storeProducts: { some: { organizationId, isActive: true, storeId: { in: mapped } } },
  };
}
async function sources(
  scope: Scope,
  ids: string[],
  db: Prisma.TransactionClient = prisma,
  lookup?: Awaited<ReturnType<typeof mappedProducts>>,
) {
  const { organizationId } = scope;
  const products = await db.product.findMany({
    where: { ...(lookup ?? (await mappedProducts(scope, db))), id: { in: ids } },
    select: {
      id: true,
      sku: true,
      name: true,
      category: true,
      description: true,
      photoUrl: true,
      images: {
        where: { organizationId },
        orderBy: [{ position: "asc" }, { id: "asc" }],
        take: 12,
        select: { url: true, position: true },
      },
      attributeValues: {
        where: { organizationId },
        orderBy: [{ key: "asc" }, { id: "asc" }],
        select: { key: true, value: true },
      },
      barcodes: !!lookup && { where: { organizationId }, select: { value: true } },
      variants: !!lookup && { where: { isActive: true }, take: 1, select: { id: true } },
    },
  });
  if (products.length !== ids.length) throw denied();
  // Prisma's nested one-to-one relation expands each composite organization / SKU
  // identity into an OR condition. One authorized organization and an indexed
  // productId IN query has precisely the same scope and a bounded plan.
  const drafts = new Map(
    (await db.mMarketDraft.findMany({ where: { organizationId, productId: { in: ids } } })).map(
      (row) => [row.productId, row],
    ),
  );
  // Older AI jobs stored only the review summary. Establish that their exact
  // saved revision is still current before recovering facts from that summary.
  const legacyIds = lookup
    ? [...drafts.values()]
        .filter((draft) => {
          if (!draft.aiAt || !draft.review) return false;
          const parsed = draftReview.safeParse(draft.review);
          return parsed.success && parsed.data.aiRevision === undefined && !!parsed.data.filled;
        })
        .map((draft) => draft.productId)
    : [];
  const legacyAi = new Set<string>();
  if (legacyIds.length) {
    const items = await db.mMarketDraftJobItem.findMany({
      where: { productId: { in: legacyIds }, status: "SUCCEEDED", job: { organizationId } },
      select: {
        productId: true,
        revision: true,
        completedAt: true,
        job: { select: { createdById: true, startedAt: true } },
      },
    });
    for (const item of items) {
      const draft = drafts.get(item.productId)!;
      if (
        draft.revision === item.revision + 1 &&
        draft.updatedById === item.job.createdById &&
        draft.aiAt &&
        item.job.startedAt &&
        item.completedAt &&
        draft.aiAt >= item.job.startedAt &&
        draft.aiAt <= item.completedAt
      )
        legacyAi.add(item.productId);
    }
  }
  return products.map(({ barcodes, variants, ...source }) => {
    const stored = drafts.get(source.id) ?? null;
    // Legacy creation inferred a leaf ID from the source name alone. A real selection
    // advances the revision. Keep that choice and never silently migrate old data.
    const draft =
      stored &&
      stored.revision === 1 &&
      stored.categoryId != null &&
      stored.category === source.category?.trim() &&
      requiresCategoryContext(stored.category)
        ? { ...stored, categoryId: null }
        : stored;
    // Drafts created before photo verification only hashed the product text.
    // Untouched manual drafts can upgrade on their next save. Legacy AI output needs review.
    const { photoUrl, images, ...text } = source;
    const photo = mMarketPhotoSources({ photoUrl, images: images.slice(0, 1) })[0];
    const digest = (value: object) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const hash = digest({ ...text, photo: photo ?? null });
    const stale =
      !!draft &&
      draft.sourceHash !== hash &&
      (!!draft.aiAt || !!draft.review || draft.sourceHash !== digest(text));
    return {
      source,
      draft,
      hash,
      stale,
      barcodes,
      variants,
      legacyAiRevision: legacyAi.has(source.id),
    };
  });
}

type Source = Awaited<ReturnType<typeof sources>>[number]["source"];

async function templates(organizationId: string, db: Prisma.TransactionClient = prisma) {
  const rows = await db.categoryAttributeTemplate.findMany({
    where: { organizationId },
    select: {
      category: true,
      attributeKey: true,
      definition: { select: { labelRu: true, isActive: true } },
    },
    orderBy: { category: "asc" },
  });
  const labels = new Map<string, Map<string, string>>();
  for (const t of rows) {
    const map = labels.get(t.category) ?? new Map<string, string>();
    labels.set(t.category, map);
    if (t.definition?.isActive)
      map.set(normalizeMMarketSpec(t.definition.labelRu.trim() || t.attributeKey), t.attributeKey);
  }
  // A partial or disabled shop template needs a decision. Never silently complete it.
  const localNames = new Set(labels.keys());
  for (const { category, fields } of draftSpecTemplates) {
    if (!localNames.has(category.name))
      labels.set(category.name, new Map(fields.map((d) => [normalizeSpecLabel(d.labelRu), d.key])));
  }
  const configuredCategories = [...labels]
    .filter(
      ([name, map]) =>
        name.trim() &&
        name.length <= 250 &&
        // An extended template cannot be represented by the four supported fields.
        map.size === MMARKET_BASE_TEMPLATE_DEFINITIONS.length &&
        MMARKET_BASE_TEMPLATE_DEFINITIONS.every((d) => map.has(normalizeSpecLabel(d.labelRu))),
    )
    .map(([name]) => name);
  // The API requires the four base specs for every public category. A Bazaar
  // attribute template only supplies defaults; its absence is not an export error.
  const categories = [
    ...new Set([...configuredCategories, ...draftCategories.map((row) => row.name)]),
  ];
  return {
    labels,
    categories,
    categorySet: new Set(categories),
    localCategories: configuredCategories.filter((name) => localNames.has(name)),
  };
}

function pendingCheck(draft: MMarketDraft) {
  if (!draft.review) return null;
  const evidence = draftReview.parse(draft.review);
  if (evidence.verified) return null;
  // Show the most concrete discrepancy first, keeping every check in the editor.
  return (
    evidence.checks.find((c) => ["watermark", "overlayLogo", "overlayUnclear"].includes(c.kind)) ??
    evidence.checks.find((c) => c.kind === "rating" || c.kind === "model") ??
    evidence.checks.find((c) => c.kind === "brand" || c.kind === "maker" || c.kind === "color") ??
    evidence.checks[0] ??
    null
  );
}

// AI and review must inspect the title that would actually be published.
const listingName = (draft: MMarketDraft, source: Source) =>
  draft.listingTitle || source.name.trim();

function brandOf(draft: MMarketDraft, source: Source) {
  const evidence = draft.review ? draftReview.parse(draft.review) : null;
  const name = listingName(draft, source);
  const titleBrand = possibleBrand(name);
  // Paid observations can retain an old suggestion from a country or product
  // suffix. Suppress the stale hint only, never the label or a declaration.
  if (
    evidence?.brand &&
    !evidence.makerKind &&
    !evidence.makerSource &&
    !evidence.photoObservation?.brand &&
    !evidence.photoObservation?.manufacturer &&
    (/^(?:ИРАН|КАЗАХСТАН|IRAN|KAZAKHSTAN)$/u.test(draftBrandKey(evidence.brand)) ||
      (draftBrandKey(evidence.brand) === "CABLE TIE" && /^хомут пластиковый /iu.test(name)))
  )
    return draftBrandKey(titleBrand);
  return draftBrandKey(
    draft.listingTitle ? titleBrand || evidence?.brand || "" : evidence?.brand || titleBrand,
  );
}
const available = (draft: MMarketDraft) =>
  !draft.aiLeaseUntil || draft.aiLeaseUntil.getTime() < Date.now();
const canConfirm = (draft: MMarketDraft, stale: boolean, brand: string) =>
  !!brand &&
  !stale &&
  !draft.manufacturer &&
  available(draft) &&
  !pendingCheck(draft) &&
  (draft.categoryId != null || !requiresCategoryContext(draft.category));
type DraftTemplates = Awaited<ReturnType<typeof templates>>;
const SNAPSHOT_READ_SIZE = 2000;
// A local label such as "Электрика" can coincide with a leaf in a different industry.
// Only an explicit leaf selection is authoritative for these labels.
const draftCategory = (name: string, id?: number | null) =>
  id == null && requiresCategoryContext(name) ? null : catalogCategory(name, id);

// A local pass may fill a model but leave a broad source category. Keep that
// label replaceable by a later photo match until a human saves a revision.
function untouched(draft: MMarketDraft) {
  return (
    draft.revision === 1 ||
    (!!draft.review && draftReview.parse(draft.review).localRevision === draft.revision)
  );
}

function inheritedCategory(draft: MMarketDraft, source: Source, { labels }: DraftTemplates) {
  const origin = source.category?.trim();
  // Older imports sometimes kept the original label only in the initial revision.
  return (
    untouched(draft) &&
    draft.categoryId == null &&
    (!origin || draft.category === origin) &&
    !draftCategory(draft.category) &&
    !labels.has(draft.category)
  );
}
function proposeFromDraft(draft: MMarketDraft, source: Source, options: DraftTemplates) {
  const prior = draft.review ? draftReview.parse(draft.review) : null;
  // A new category would invalidate a reviewed identity. Only the editor can
  // collect a fresh verification for those listings.
  if (draft.makerConfirmation || prior?.verified) return null;
  const hint = prior?.categoryHint ?? "";
  if (
    (draft.category && !inheritedCategory(draft, source, options)) ||
    !available(draft) ||
    (!draft.type && !hint)
  )
    return null;
  const proposed = proposeCatalogCategory(listingName(draft, source), draft.type, hint);
  return proposed;
}

const categoryGroupText = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("ru");
const genericCategoryGroupText =
  /^(?:товар|товары|изделие|изделия|другое|прочее|разное|неизвестно|не определено|без категории|miscellaneous|other|unknown|n\/a|null|инструмент|инструменты|строительство|стройматериалы|сантехника|электрика|хозтовары|оборудование|аксессуары)$/iu;

// A saved hint is evidence for review, not an authoritative leaf selection.
// Exact normalized pairs prevent a broad family from mixing different types.
function categoryGroupFor(
  draft: MMarketDraft,
  stale: boolean,
  options: DraftTemplates,
  source: Source,
  canMatchCategory = !!proposeFromDraft(draft, source, options),
): DraftSummary["categoryGroup"] {
  if (
    stale ||
    !available(draft) ||
    !draft.review ||
    draft.makerConfirmation ||
    draft.categoryId != null ||
    draftCategory(draft.category) ||
    canMatchCategory ||
    (draft.category && !inheritedCategory(draft, source, options))
  )
    return undefined;
  const review = draftReview.parse(draft.review);
  if (review.verified || review.checks.length) return undefined;
  const hint = categoryGroupText(review.categoryHint);
  const type = categoryGroupText(draft.type);
  if (
    !hint ||
    !type ||
    !/\p{L}/u.test(hint) ||
    !/\p{L}/u.test(type) ||
    genericCategoryGroupText.test(hint) ||
    genericCategoryGroupText.test(type)
  )
    return undefined;
  return {
    key: createHash("sha256")
      .update(JSON.stringify([hint, type]))
      .digest("hex"),
    label: hint === type ? hint : hint + " · " + type,
  };
}

const summary = (
  draft: MMarketDraft,
  stale: boolean,
  options: DraftTemplates,
  source: Source,
): DraftSummary => {
  const brand = brandOf(draft, source);
  const category = draftCategory(draft.category, draft.categoryId);
  const categoryConflict =
    category && categoryConflictsWithProduct(category, listingName(draft, source), draft.type);
  const check = pendingCheck(draft);
  const cover =
    check && !stale ? (draft.photoUrls[0] ?? mMarketPhotoSources(source)[0]) : undefined;
  const canMatchCategory = !stale && !!proposeFromDraft(draft, source, options);
  const categoryGroup = categoryGroupFor(draft, stale, options, source, canMatchCategory);
  return {
    productId: draft.productId,
    revision: draft.revision,
    missing: missingDraftFields(draft),
    aiUsed: !!draft.aiAt,
    stale,
    photoCheck: !!check,
    ...(check ? { photoIssue: check.kind } : {}),
    ...(check?.photo && check.photo.length <= 70 ? { observedMark: check.photo } : {}),
    ...(check?.title &&
    check.title.length <= 35 &&
    ["model", "rating", "brand", "maker", "unreadable"].includes(check.kind)
      ? { expectedMark: check.title }
      : {}),
    ...(cover && directMMarketPhoto(cover)
      ? {
          coverKey: createHash("sha256")
            .update(JSON.stringify([draft.organizationId, cover]))
            .digest("hex"),
        }
      : {}),
    photoMissing: !draft.photoUrls.length && !mMarketPhotoSources(source).some(directMMarketPhoto),
    difference:
      check?.photo && check.title.length + check.photo.length < 49
        ? check.title + " / " + check.photo
        : null,
    categoryCheck: !category || !!categoryConflict,
    ...(categoryConflict ? { categoryConflict: true } : {}),
    templateCheck: !!category && !options.categorySet.has(draft.category),
    brand,
    canConfirmMaker: canConfirm(draft, stale, brand),
    canMatchCategory,
    ...(categoryGroup ? { categoryGroup } : {}),
  };
};

function workspaceSummary(item: CatalogItem, options: DraftTemplates): DraftSummary | undefined {
  const { draft, stale, source } = item;
  if (!draft) return undefined;
  const lead = referenceFor(item);
  const image = draft.photoUrls[0] ?? mMarketPhotoSources(source).find(directMMarketPhoto) ?? null;
  return {
    ...summary(draft, stale, options, source),
    ...(canReanalyzePhoto(item) ? { photoReanalysis: true } : {}),
    ...(canInspectPhoto(item) ? { canInspectPhoto: true } : {}),
    canPrepare: localContent(item, options) !== null,
    ...(lead ? { ...lead, canConfirmMaker: true } : {}),
    thumbnail: resolveProductMediaUrls(image).thumbnailUrl ?? image,
  };
}

export async function readDraftSnapshot(
  scope: Scope,
  ids: string[],
  tx: Prisma.TransactionClient,
  includeWorkspaceSummaries = false,
  collectMatchInputs = false,
) {
  const options = await templates(scope.organizationId, tx);
  const rows = new Map<
    string,
    {
      status: DraftSummary;
      content: DraftContent;
      listing: ListingFields;
      busy: boolean;
      updatedAt: Date;
      categoryId: number | null;
    }
  >() as Map<
    string,
    {
      status: DraftSummary;
      content: DraftContent;
      listing: ListingFields;
      busy: boolean;
      updatedAt: Date;
      categoryId: number | null;
    }
  > & {
    matches?: MatchRecord[];
    matchInputs?: ReturnType<ReturnType<typeof createMatchCollector>["inputs"]>;
  };
  const selected: string[] = [];
  for (let offset = 0; offset < ids.length; offset += 5000) {
    const existing = await tx.mMarketDraft.findMany({
      where: {
        organizationId: scope.organizationId,
        productId: { in: ids.slice(offset, offset + 5000) },
      },
      select: { productId: true },
    });
    selected.push(...existing.map((row) => row.productId));
  }
  if (!selected.length) return rows;
  const matching = includeWorkspaceSummaries ? createMatchCollector() : undefined;
  const mapped = await mappedProducts(scope, tx);
  for (let i = 0; i < selected.length; i += SNAPSHOT_READ_SIZE) {
    const items = await sources(scope, selected.slice(i, i + SNAPSHOT_READ_SIZE), tx, mapped);
    for (const item of items) {
      const { draft, stale, source } = item;
      if (!draft) continue;
      matching?.add(item);
      const status = includeWorkspaceSummaries
        ? workspaceSummary(item, options)!
        : summary(draft, stale, options, source);
      rows.set(source.id, {
        status,
        updatedAt: draft.updatedAt,
        categoryId: draft.categoryId,
        content: contentOf(draft),
        listing: listingOf(draft),
        busy: !available(draft),
      });
    }
  }
  if (matching) {
    if (collectMatchInputs) rows.matchInputs = matching.inputs();
    else rows.matches = matching.result();
  }
  return rows;
}

export async function listDrafts(scope: Scope, ids: string[]) {
  const items = await sources(scope, ids, prisma, await mappedProducts(scope, prisma));
  const options = await templates(scope.organizationId);
  return items.flatMap((item) => {
    const row = workspaceSummary(item, options);
    return row ? [row] : [];
  });
}

export async function readDraft(scope: Scope, id: string) {
  const [{ source, draft, hash, stale }] = await sources(scope, [id]);
  if (!draft) throw conflict();
  const options = await templates(scope.organizationId);
  const photo = normalizeProductImageUrl(draft.photoUrls[0] ?? mMarketPhotoSources(source)[0]);
  const photoUrl =
    photo && /^(?:https?:\/\/|\/uploads\/imported-products\/)/i.test(photo) ? photo : null;
  return {
    ...summary(draft, stale, options, source),
    categoryOption: draftCategory(draft.category, draft.categoryId),
    makerReference: stale ? null : makerReference(draft, hash),
    hash,
    photoUrl,
    inheritedPhotos: mMarketPhotoSources(source)
      .filter((url) => directMMarketPhoto(url)?.startsWith("https://"))
      .slice(0, 12),
    content: contentOf(draft),
    listing: listingOf(draft),
    sourceName: source.name,
    categories: options.categories,
    review:
      draft.review === null
        ? null
        : draftReview
            .omit({
              verified: true,
              photoObservation: true,
              priorObservation: true,
              labelRecheck: true,
            })
            .strip()
            .parse(draft.review),
  };
}

const listingOf = (draft: MMarketDraft): ListingFields => ({
  listingTitle: draft.listingTitle ?? "",
  photoUrls: draft.photoUrls,
});

const contentOf = (draft: MMarketDraft): DraftContent => ({
  category: draft.category,
  description: draft.description,
  type: draft.type,
  color: draft.color,
  manufacturer: draft.manufacturer,
  model: draft.model,
});

const getInitialContent = (source: Source, aliases: Map<string, string> | undefined) => {
  // Multiple variants can carry different colors or models. Never choose one arbitrarily.
  const values = new Map<string, Set<string>>();
  for (const { key, value } of source.attributeValues) {
    const text = toSpecString(value);
    if (!text) continue;
    const options = values.get(key) ?? new Set<string>();
    options.add(text);
    values.set(key, options);
  }
  const result: DraftContent = {
    category: source.category?.trim() ?? "",
    description: source.description?.trim() ?? "",
    type: "",
    color: "",
    manufacturer: "",
    model: "",
  };
  for (const { key, labelRu } of MMARKET_BASE_TEMPLATE_DEFINITIONS) {
    const field = key.slice("mmarket_".length) as keyof DraftContent;
    const options = values.get(aliases?.get(normalizeSpecLabel(labelRu)) ?? key) ?? values.get(key);
    if (options?.size === 1) result[field] = [...options][0];
  }
  for (const key of draftFields) {
    // A long source value should never break an entire batch or be silently truncated.
    if (!draftContent.shape[key].safeParse(result[key]).success) result[key] = "";
  }
  // Never infer the maker from a seller or brand attribute, nor pick one of multiple variants.
  const makers = new Set<string>();
  for (const [key, options] of values) {
    if (
      [
        "manufacturer",
        "manufacturername",
        "производитель",
        "изготовитель",
        "mmarketmanufacturer",
      ].includes(normalizeSpecLabel(key))
    ) {
      for (const v of options) makers.add(v);
    }
  }
  if (result.manufacturer) makers.add(result.manufacturer);
  const maker = makers.size === 1 ? [...makers][0] : "";
  result.manufacturer = draftContent.shape.manufacturer.safeParse(maker).success ? maker : "";
  return result;
};

export async function createDrafts(
  scope: Scope,
  ids: string[],
  transaction?: Prisma.TransactionClient,
) {
  const db = transaction ?? prisma;
  const items = (await sources(scope, ids, db)).filter((item) => !item.draft);
  if (transaction && items.length !== ids.length) throw conflict();
  if (!items.length) return { created: 0 };
  const { organizationId } = scope;
  const { labels } = await templates(organizationId, db);
  const { count } = await db.mMarketDraft.createMany({
    data: items.map(({ source, hash }) => ({
      organizationId,
      productId: source.id,
      updatedById: scope.userId,
      sourceHash: hash,
      categoryId: draftCategory(source.category?.trim() ?? "")?.id,
      ...getInitialContent(source, labels.get(source.category?.trim() ?? "")),
    })),
    skipDuplicates: true,
  });
  if (transaction && count !== ids.length) throw conflict();
  return { created: count };
}

type CatalogItem = Awaited<ReturnType<typeof sources>>[number];

// An optional single-item inspection never repairs, replaces, or reinterprets existing facts.
function canInspectPhoto({ draft, stale, source }: CatalogItem) {
  if (!draft || stale || missingDraftFields(draft).length || pendingCheck(draft)) return false;
  const review = draft.review ? draftReview.parse(draft.review) : null;
  if (review?.coverInspection || review?.photoObservation?.overlay) return false;
  const cover = draft.photoUrls[0] ?? mMarketPhotoSources(source)[0];
  return !!cover && !!directMMarketPhoto(cover);
}

function canReanalyzePhoto(item: CatalogItem) {
  const { draft, source, stale, legacyAiRevision } = item;
  if (!draft?.aiAt || stale || !draft.review) return false;
  const review = draftReview.parse(draft.review);
  const cover = draft.photoUrls[0] ?? mMarketPhotoSources(source)[0];
  if (review.verified || review.labelRecheck || !cover || !directMMarketPhoto(cover)) return false;
  const retryMarking =
    review.checks.length > 0 && review.checks.every((c) => c.kind === "unreadable");
  if (draft.makerConfirmation) return retryMarking && canReplayAfterBrand(draft, review);
  if (review.aiRevision !== draft.revision && !legacyAiRevision) return false;
  return retryMarking || (!review.photoObservation && missingDraftFields(draft).length > 0);
}

// A trade brand confirmed immediately after recognition is not a model- or
// category-bound catalogue attestation. Keep the confirmation and fill only
// blank fields. Any subsequent edit or unresolved check closes this path.
const tradeBrandProof = z
  .object({
    kind: z.literal("confirmed-brand"),
    brand: z.string().min(1),
    manufacturer: manufacturerInput,
    by: z.string(),
    at: z.string().datetime(),
  })
  .strict();

// A selected trade brand is a value supplied by the merchant. It is neither
// a claim about the factory nor a sign-off on the photo or category.
const selectedBrandProof = tradeBrandProof.extend({ kind: z.literal("selected-brand") });
function canReplayAfterBrand(draft: MMarketDraft, previous: DraftReview | null) {
  if (!draft.aiAt || !previous?.photoObservation || previous.aiRevision == null) return false;
  const proof = selectedBrandProof.safeParse(draft.makerConfirmation);
  return (
    proof.success &&
    proof.data.manufacturer === draft.manufacturer &&
    draftBrandKey(draft.manufacturer) === proof.data.brand &&
    (previous.aiRevision === draft.revision ||
      (previous.aiRevision === draft.revision - 1 && proof.data.by === draft.updatedById))
  );
}

// A clearer label can reveal a different trade mark. The selected brand
// remains untouched, but the offer still needs a decision before export.
function checkSelectedBrand(manufacturer: string, review: DraftReview): DraftReview {
  if (review.checks.length) return review;
  for (const observed of [review.photoObservation, review.priorObservation]) {
    const other = [observed?.brand, observed?.manufacturer].find(
      (value) =>
        value &&
        draftBrandKey(value) !== draftBrandKey(manufacturer) &&
        !sameTransliteratedBrand(value, manufacturer),
    );
    if (other) return { ...review, checks: [{ kind: "brand", title: manufacturer, photo: other }] };
  }
  return review;
}

function completeBrandedDraft(item: CatalogItem, review: DraftReview, options: DraftTemplates) {
  const { draft, source, stale, variants } = item;
  if (
    !draft ||
    stale ||
    variants?.length ||
    !available(draft) ||
    !draft.aiAt ||
    draft.photoUrls.length ||
    draft.listingTitle ||
    review.verified ||
    review.checks.length ||
    !review.photoObservation ||
    review.aiRevision !== draft.revision - 1
  )
    return null;
  const proof = tradeBrandProof.safeParse(draft.makerConfirmation);
  if (
    !proof.success ||
    proof.data.by !== draft.updatedById ||
    proof.data.manufacturer !== draft.manufacturer ||
    draftBrandKey(draft.manufacturer) !== proof.data.brand ||
    brandOf(draft, source) !== proof.data.brand
  )
    return null;
  const fresh = reconcileDraft(source.name, options.localCategories, review.photoObservation, true);
  if (
    fresh.review.checks.length ||
    (fresh.content.manufacturer && draftBrandKey(fresh.content.manufacturer) !== proof.data.brand)
  )
    return null;
  const content = contentOf(draft);
  let categoryId = draft.categoryId;
  if (!content.category && categoryId == null && !/[›>]/u.test(source.category ?? "")) {
    const leaf = proposeCatalogCategory(source.name, content.type, review.categoryHint);
    if (leaf && !categoryConflictsWithProduct(leaf, source.name, content.type)) {
      content.category = leaf.name;
      categoryId = leaf.id;
    }
  }
  if (!content.model) content.model = verifiedTitleDesignation(source.name, content, categoryId);
  const filled = draftFields.filter((key) => content[key] !== draft[key]);
  if (!filled.length) return null;
  return {
    content,
    categoryId,
    review: { ...review, filled: [...new Set([...(review.filled ?? []), ...filled])] },
  };
}

// A literal variant can be retained independently of a disputed image. Never
// clear the review or take a value from the disputed photo in its place.
const sourceVariant = (model: string | undefined, checks: DraftReview["checks"]) =>
  model && isDraftVariantDesignation(model) && !checks.some((check) => check.kind === "model")
    ? model
    : undefined;

function normalizeConfirmedWatts(
  title: string,
  model: string,
  photo: NonNullable<DraftReview["photoObservation"]>,
) {
  const watts = title.match(/\b([1-9]\d{1,4})w\b/iu);
  if (
    watts &&
    model &&
    title.includes(model) &&
    photo.label.includes(model) &&
    photo.rating === watts[1] + " ВТ" &&
    photo.label.includes(photo.rating)
  )
    return photo.label.replace(/(\d\s*)ВТ(?!\p{L})/gu, "$1ватт");
  return photo.label;
}

// Local preparation and the paid photo pass are deliberately separate. This path
// has no provider and can only create or fill marketplace listings.
function localContent(item: CatalogItem, options: DraftTemplates) {
  const { source, draft, stale, barcodes, variants, legacyAiRevision } = item;
  const previous = draft?.review ? draftReview.parse(draft.review) : null;
  const selected = !!draft?.makerConfirmation && canReplayAfterBrand(draft, previous);
  if (draft?.makerConfirmation && previous && !selected)
    return completeBrandedDraft(item, previous, options);
  const automaticAi =
    !!draft?.aiAt &&
    !!previous &&
    (previous.aiRevision === draft.revision || legacyAiRevision || selected);
  const automaticLocal =
    !draft?.aiAt &&
    (!previous ? draft?.revision === 1 : previous.localRevision === draft?.revision);
  if (
    draft &&
    (stale ||
      (!automaticAi && !automaticLocal) ||
      previous?.verified ||
      (draft.makerConfirmation && !selected) ||
      !available(draft) ||
      draft.listingTitle ||
      draft.photoUrls.length)
  )
    return null;
  const initial = draft
    ? contentOf(draft)
    : getInitialContent(source, options.labels.get(source.category?.trim() ?? ""));
  const categoryId = draft ? draft.categoryId : (draftCategory(initial.category)?.id ?? null);
  if (variants?.length) return draft ? null : { content: initial, categoryId, review: null };
  // Only repair an automatic parent-device assignment when both the title
  // and the actual part identify the same specific accessory leaf.
  const savedLeaf = draftCategory(initial.category, categoryId);
  const accessory =
    automaticAi &&
    savedLeaf?.id === 3088 &&
    categoryConflictsWithProduct(savedLeaf, source.name, initial.type)
      ? localCatalogCategory(source.name, initial.type)
      : null;
  const content = { ...initial };
  let review = previous;
  let photoType = "";
  if (automaticAi && previous && previous.analysisVersion !== MMARKET_PHOTO_ANALYSIS_VERSION) {
    if (previous.photoObservation) {
      const result = reconcileDraft(
        source.name,
        options.localCategories,
        previous.photoObservation,
        true,
      );
      photoType = result.content.type;
      // Re-analysis cannot erase an earlier, distinct conflict carried over from a paid retry.
      const retained = previous.checks.filter(
        (check) =>
          !(
            check.kind === "identity" &&
            check.title === source.name &&
            (check.photo === previous.photoObservation?.type ||
              (previous.photoObservation &&
                !result.review.checks.length &&
                corroboratesPhotoAlias(
                  source.name,
                  check.photo,
                  previous.photoObservation.type,
                  previous.photoObservation.category,
                  previous.priorObservation ? "" : previous.photoObservation.description,
                  previous.photoObservation.label,
                )))
          ) &&
          !(
            check.kind === "unreadable" &&
            previous.photoObservation &&
            !result.review.checks.length &&
            confirmsPriorMarking(
              source.name,
              check,
              normalizeConfirmedWatts(source.name, initial.model, previous.photoObservation),
            )
          ) &&
          !result.review.checks.some(
            (next) =>
              next.kind === check.kind && next.title === check.title && next.photo === check.photo,
          ),
      );
      // An older, distinct discrepancy still blocks importing visual details,
      // even if the most recent photograph looks consistent in isolation.
      if (!retained.length) {
        for (const key of draftFields) {
          if (!content[key] && result.content[key]) content[key] = result.content[key];
        }
      }
      review = {
        ...previous,
        ...result.review,
        checks: [...result.review.checks, ...retained].slice(0, 12),
        photoObservation: previous.photoObservation,
      };
      if (initial.manufacturer) {
        review.brand = previous.brand;
        review.makerSource = previous.makerSource;
        review.makerKind = previous.makerKind;
      }
    } else {
      // Legacy summaries have the original title and independent recognized
      // product kind, but not the full label. Recheck only that saved identity
      // assertion. Technical/brand/model checks and unknown fields still stand.
      const identity = previous.checks.find(
        (check) => check.kind === "identity" && check.title === source.name && check.photo,
      );
      if (identity) {
        const observation = {
          category: previous.categoryHint,
          type: identity.photo,
          color: "",
          description: "",
          manufacturer: "",
          model: "",
          label: "",
          brand: "",
          makerSource: "",
          rating: "",
        };
        const result = reconcileDraft(source.name, [], observation, true);
        if (!result.review.checks.some((check) => check.kind === "identity")) {
          photoType = identity.photo;
          review = { ...previous, checks: previous.checks.filter((check) => check !== identity) };
        }
      }
    }
  }
  // Older parsers cut the suffix from WNA-157/5. Only reconcile a literal
  // three-way match of the source, saved observation and truncated prefix.
  const serial = /^тэн (WNA-\d{2,4}\/\d{1,2})$/iu.exec(source.name.trim())?.[1];
  if (
    automaticAi &&
    review &&
    serial &&
    (!content.model || content.model.toUpperCase() === serial.toUpperCase())
  ) {
    const checks = review.checks.filter(
      (check) =>
        !(
          check.kind === "model" &&
          check.title.toUpperCase() === serial.split("/")[0].toUpperCase() &&
          check.photo.toUpperCase() === serial.toUpperCase()
        ),
    );
    if (checks.length !== review.checks.length) review = { ...review, checks };
  }
  if (selected && review) review = checkSelectedBrand(initial.manufacturer, review);
  // Earlier automatic passes put threaded caps in the coupling family.
  // Only migrate the exact automatic revision with its own saved observation.
  const plug =
    automaticAi &&
    savedLeaf?.id === 3949 &&
    previous?.filled?.includes("category") &&
    previous.photoObservation?.type.trim().toLowerCase() === "заглушка" &&
    review?.checks.length === 0 &&
    initial.type.trim().toLowerCase() === "заглушка" &&
    /^заглушка [мп] (?:ж[её]лтый|латунь) [1-9]\d{1,2}$/iu.test(source.name.trim()) &&
    !/[›>]/u.test(source.category ?? "")
      ? proposeCatalogCategory(source.name, initial.type, previous.photoObservation.category)
      : null;
  const correctedPlug = plug?.id === 3946 ? plug : null;
  const canClassify =
    !!correctedPlug ||
    !!accessory ||
    !initial.category ||
    (draft
      ? inheritedCategory(draft, source, options) ||
        (automaticAi &&
          !categoryId &&
          initial.category === source.category?.trim() &&
          !draftCategory(initial.category))
      : !categoryId && !options.labels.has(initial.category));
  const facts = localDraftFacts(source.name, canClassify ? { ...content, category: "" } : content);
  const declared =
    !review?.checks.length &&
    (!content.manufacturer || !content.model || !content.color || !content.type)
      ? sourceSpecifications(source, content)
      : undefined;
  const ref = publicDraftReference(source.name, initial, barcodes?.map((b) => b.value) ?? []);
  for (const field of ["type", "model", "description", "color"] as const) {
    if (content[field]) continue;
    if (review?.checks.length && !review.verified) {
      const safe =
        (field === "model" && sourceVariant(facts.model, review.checks)) ||
        review.checks.every(
          ({ kind }) => kind === "unreadable" || kind === "brand" || kind === "maker",
        );
      const value = facts[field];
      if (safe && value && draftContent.shape[field].safeParse(value).success)
        content[field] = value;
      continue;
    }
    // Retailer colors are offered alongside their sources for explicit review.
    const exact = field === "color" && ref?.colorSources ? "" : ref?.[field];
    const literal = field !== "description" ? declared?.[field] : undefined;
    const value = exact || facts[field] || (field === "type" ? photoType : "") || literal;
    if (value && draftContent.shape[field].safeParse(value).success) content[field] = value;
  }
  const observation = automaticAi ? review?.photoObservation : undefined;
  const checks = review?.checks ?? [];
  // Conflicting photos cannot supply identifying fields. Literal options
  // from the title are independent and never dismiss the outstanding check.
  const compatiblePhoto =
    observation &&
    !checks.some((c) => ["identity", "watermark", "overlayLogo", "overlayUnclear"].includes(c.kind))
      ? observation
      : undefined;
  if (!content.color && compatiblePhoto && !checks.some((c) => c.kind === "color"))
    content.color = corroboratedColor(source.name, compatiblePhoto);
  let leaf = null;
  if (canClassify) {
    leaf =
      correctedPlug ||
      accessory ||
      draftCategory(facts.category ?? "") ||
      draftCategory(content.category) ||
      localCatalogCategory(source.name, content.type);
    if (!leaf && ref?.type.endsWith("шланг для стиральной машины"))
      leaf = catalogCategory("Аксессуары и расходники для стиральных и сушильных машин", 3087);
    if (!leaf && (content.type || photoType || review?.categoryHint)) {
      const suggestion = proposeCatalogCategory(
        source.name,
        // Classify with the actual saved type on the first pass and every replay.
        content.type || photoType,
        review?.categoryHint ?? "",
      );
      if (suggestion) leaf = suggestion;
      else if (automaticAi && review?.photoObservation && !review.checks.length)
        leaf = observedApplianceCategory(source.name, review.photoObservation);
    }
    if (
      !leaf &&
      compatiblePhoto &&
      !initial.category &&
      categoryId == null &&
      !/[›>]/u.test(source.category ?? "")
    )
      leaf = observedSupplyCategory(source.name, compatiblePhoto);
    // Full category paths survive homonyms in other departments. A title
    // classification that contradicts the source path needs a human decision.
    const path = source.category?.trim() ?? "";
    const sourceLeaf = /[›>]/u.test(path) ? catalogCategoryHint(path) : null;
    if (sourceLeaf && !review?.checks.length) {
      leaf = !leaf || leaf.id === sourceLeaf.id ? sourceLeaf : null;
    }
    if (leaf && categoryConflictsWithProduct(leaf, source.name, content.type)) leaf = null;
    if (leaf) content.category = leaf.name;
  }
  const resolvedCategoryId = leaf?.id ?? categoryId;
  if (!content.manufacturer && !review?.checks.length && !review?.makerSource) {
    if (declared?.producer && declared.citation) {
      content.manufacturer = declared.producer;
      review = {
        categoryHint: "",
        checks: [],
        brand: "",
        ...review,
        makerSource: declared.citation,
        makerKind: "source-manufacturer",
      };
    }
    const declaration =
      !declared?.makerDeclared &&
      declaredProductBrand(source, content, review?.brand || possibleBrand(source.name));
    if (declaration) {
      content.manufacturer = declaration.brand;
      review = {
        categoryHint: "",
        checks: [],
        ...review,
        brand: declaration.brand,
        makerSource: declaration.citation,
        makerKind: "source-brand",
      };
    }
  }
  if (
    (automaticAi ||
      review?.makerKind === "source-brand" ||
      review?.makerKind === "source-manufacturer") &&
    review &&
    !review.checks.length &&
    !content.model
  ) {
    content.model = verifiedTitleDesignation(source.name, content, resolvedCategoryId);
  }
  if (
    !content.model &&
    (content.type || automaticAi) &&
    !checks.some((c) => ["rating", "model", "color", "unreadable"].includes(c.kind))
  ) {
    const option = explicitTitleOption(source.name);
    if (option) content.model = option;
    else if (compatiblePhoto && !checks.length)
      content.model = markedOption(source.name, compatiblePhoto, content.manufacturer);
  }
  const filled = draftFields.filter((key) => content[key] !== initial[key]);
  if (
    draft &&
    !filled.length &&
    resolvedCategoryId === categoryId &&
    JSON.stringify(review) === JSON.stringify(previous)
  )
    return null;
  if (review || draft) {
    review = {
      ...(review ?? { brand: "", makerSource: "", categoryHint: "", checks: [] }),
      filled: [...new Set([...(previous?.filled ?? []), ...filled])],
      ...(automaticAi && draft
        ? { aiRevision: draft.revision + 1, analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION }
        : { localRevision: (draft?.revision ?? 0) + 1 }),
    };
  }
  return { content, categoryId: resolvedCategoryId, review };
}

export async function prepareDrafts(
  scope: Scope,
  { targets }: DraftBatch,
  transaction?: Prisma.TransactionClient,
) {
  const revisions = new Map(targets.map((t) => [t.productId, t.revision]));
  const { organizationId, userId } = scope;
  const execute = async (tx: Prisma.TransactionClient) => {
    const items = await sources(
      scope,
      targets.map((t) => t.productId),
      tx,
      await mappedProducts(scope, tx),
    );
    const options = await templates(organizationId, tx);
    const creates: Prisma.MMarketDraftCreateManyInput[] = [];
    let updated = 0,
      filled = 0;
    for (const item of items) {
      const { draft, source, hash } = item;
      if ((draft?.revision ?? 0) !== revisions.get(source.id)) throw conflict();
      const result = localContent(item, options);
      if (!result) continue;
      const before =
        draft ?? getInitialContent(source, options.labels.get(source.category?.trim() ?? ""));
      if (draftFields.some((k) => result.content[k] !== before[k])) filled++;
      const data = {
        ...result.content,
        categoryId: result.categoryId,
        sourceHash: hash,
        updatedById: userId,
        ...(result.review ? { review: result.review } : {}),
      };
      if (!draft) {
        creates.push({ ...data, organizationId, productId: source.id });
        continue;
      }
      const saved = await tx.mMarketDraft.updateMany({
        where: {
          organizationId,
          productId: source.id,
          revision: draft.revision,
          sourceHash: draft.sourceHash,
          OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: new Date() } }],
        },
        data: {
          ...data,
          revision: { increment: 1 },
        },
      });
      if (!saved.count) throw conflict();
      updated++;
    }
    if (creates.length) {
      const saved = await tx.mMarketDraft.createMany({ data: creates, skipDuplicates: true });
      if (saved.count !== creates.length) throw conflict();
    }
    return { created: creates.length, updated, filled };
  };
  if (transaction) return execute(transaction);
  return prisma.$transaction(execute, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  });
}

// Never trust a client supplied URL or a brand alone. Reconstruct the exact
// evidence on both list and confirmation, including barcode-locked pack sizes.
function referenceFor({ draft, source, stale, variants, barcodes }: CatalogItem) {
  if (
    !draft ||
    stale ||
    variants?.length ||
    draft.photoUrls.length ||
    draft.listingTitle ||
    draft.makerConfirmation ||
    !draft.model ||
    isDraftVariantDesignation(draft.model)
  )
    return;
  const ref = publicDraftReference(
    source.name,
    contentOf(draft),
    barcodes?.map((b) => b.value) ?? [],
  );
  if (!ref?.manufacturer || !canConfirm(draft, stale, ref.brand)) return;
  const review = draft.review ? draftReview.parse(draft.review) : null;
  if (
    review &&
    (review.checks.length ||
      (review.brand &&
        draftBrandKey(review.brand) !== draftBrandKey(ref.brand) &&
        !sameTransliteratedBrand(review.brand, ref.brand)))
  )
    return;
  const color = !draft.color && ref.colorSources?.length ? ref.color : "";
  return {
    brand: draftBrandKey(ref.brand),
    reference: {
      manufacturer: ref.manufacturer,
      variant: ref.variant,
      sourceUrl: ref.sourceUrl,
      color,
      colorSources: color ? (ref.colorSources ?? []) : [],
    },
  };
}

type Target = { productId: string; revision: number };
async function write(
  scope: Scope,
  target: Target,
  hash: string,
  content: DraftContent,
  lease?: Date,
  review?: DraftReview | null,
  categoryId?: number | null,
  clearConfirmation = false,
  listing?: ListingFields,
  proof?: Prisma.InputJsonObject,
  transaction?: Prisma.TransactionClient,
) {
  const persist = async (tx: Prisma.TransactionClient) => {
    const { count } = await tx.mMarketDraft.updateMany({
      where: {
        organizationId: scope.organizationId,
        productId: target.productId,
        revision: target.revision,
        ...(lease
          ? { aiLeaseUntil: lease }
          : transaction
            ? { OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: new Date() } }] }
            : {}),
      },
      data: {
        ...draftContent.parse(content),
        ...(listing
          ? { listingTitle: listing.listingTitle || null, photoUrls: listing.photoUrls }
          : {}),
        categoryId: draftCategory(content.category, categoryId)?.id ?? null,
        ...(proof
          ? { makerConfirmation: proof }
          : clearConfirmation
            ? { makerConfirmation: Prisma.DbNull }
            : {}),
        sourceHash: hash,
        updatedById: scope.userId,
        revision: { increment: 1 },
        aiLeaseUntil: null,
        ...(lease ? { aiAt: new Date() } : {}),
        ...(review === null ? { review: Prisma.DbNull, aiAt: null } : review ? { review } : {}),
      },
    });
    if (count !== 1) throw conflict();
    await recordCatalogDraftEdit(tx, scope.organizationId, target.productId);
  };
  if (transaction) await persist(transaction);
  else await prisma.$transaction(persist);
  return { revision: target.revision + 1 };
}

const isOverlayCheck = ({ kind }: DraftReview["checks"][number]) =>
  kind === "watermark" || kind === "overlayLogo" || kind === "overlayUnclear";

function freshIdentityReview(
  content: DraftContent,
  pending: DraftReview["checks"],
  filled?: DraftReview["filled"],
): DraftReview {
  return {
    brand: "",
    makerSource: "",
    categoryHint: "",
    ...(filled ? { filled } : {}),
    // Never drop an unresolved label, model or rating discrepancy on save.
    checks: pending.length ? pending : [{ kind: "identity", title: content.model, photo: "" }],
  };
}

export async function editDraft(
  scope: Scope,
  target: Target & {
    hash: string;
    content: DraftContent;
    listing?: ListingFields;
    photoVerified?: boolean;
    reference?: z.infer<typeof evidenceInput>;
    categoryId?: number | null;
  },
  context?: { tx: Prisma.TransactionClient; item: Awaited<ReturnType<typeof sources>>[number] },
) {
  const { hash, draft, stale, source } =
    context?.item ?? (await sources(scope, [target.productId]))[0];
  if (!draft || hash !== target.hash) throw conflict();
  const listing = target.listing && listingFields.parse(target.listing);
  if (listing) {
    listing.photoUrls = listing.photoUrls.map((url) => {
      const direct = directMMarketPhoto(url);
      // Local storage is usable in the development workspace. Production still
      // requires public HTTPS media that the marketplace can retrieve.
      const local =
        direct &&
        process.env.NODE_ENV === "development" &&
        process.env.NEXTAUTH_URL &&
        URL.canParse(process.env.NEXTAUTH_URL) &&
        new URL(direct).origin === new URL(process.env.NEXTAUTH_URL).origin &&
        new URL(direct).pathname.startsWith(
          `/uploads/imported-products/${scope.organizationId}/products/`,
        );
      if (!direct || (!direct.startsWith("https://") && !local))
        throw new AppError("invalidInput", "BAD_REQUEST", 400);
      return direct;
    });
    if (new Set(listing.photoUrls).size !== listing.photoUrls.length)
      throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }
  const changedPhoto =
    !!listing && JSON.stringify(listing.photoUrls) !== JSON.stringify(draft.photoUrls);
  const changedTitle = listing !== undefined && listing.listingTitle !== (draft.listingTitle ?? "");
  const previous = draft.review ? draftReview.parse(draft.review) : null;
  const categoryId =
    target.categoryId === undefined && draft.category === target.content.category
      ? draft.categoryId
      : target.categoryId;
  if (categoryId != null && !draftCategory(target.content.category, categoryId)) throw conflict();
  const changedIdentity =
    changedPhoto ||
    changedTitle ||
    target.content.model !== draft.model ||
    target.content.type !== draft.type ||
    target.content.color !== draft.color ||
    target.content.category !== draft.category ||
    (categoryId ?? null) !== draft.categoryId;
  // Attestation applies only to the exact revision and identity already seen.
  const hasPhoto =
    draft.photoUrls.length > 0 || mMarketPhotoSources(source).some(directMMarketPhoto);
  if (target.photoVerified && (!hasPhoto || stale || changedIdentity || !pendingCheck(draft)))
    throw conflict();
  const reviewed = !!(previous?.verified || draft.makerConfirmation || (draft.aiAt && hasPhoto));
  const reset = changedPhoto || ((stale || changedIdentity) && reviewed);
  const oldCover = draft.photoUrls[0] ?? mMarketPhotoSources(source)[0];
  const replaced =
    changedPhoto &&
    !!oldCover &&
    !(listing.photoUrls.length ? listing.photoUrls : mMarketPhotoSources(source)).includes(
      oldCover,
    );
  const pending =
    previous && !previous.verified
      ? previous.checks.filter((check) => !replaced || !isOverlayCheck(check))
      : [];
  const filled = previous?.filled?.filter((key) => target.content[key] === draft[key]);
  let review: DraftReview | null | undefined;
  if (reset || (stale && pending.length)) {
    review = freshIdentityReview(target.content, pending, filled);
  } else if (stale) {
    review = null;
  } else if (previous) {
    review = {
      ...previous,
      ...(filled ? { filled } : {}),
      ...(changedTitle ? { brand: "", makerSource: "", categoryHint: "" } : {}),
      ...(target.photoVerified
        ? { verified: { userId: scope.userId, at: new Date().toISOString() } }
        : {}),
    };
    if (changedTitle || target.content.manufacturer !== draft.manufacturer) {
      delete review.makerKind;
      review.makerSource = "";
    }
  }
  let proof: Prisma.InputJsonObject | undefined;
  if (target.reference) {
    const { sourceUrl, variant } = evidenceInput.parse(target.reference);
    const brand = brandOf(draft, source);
    if (
      changedIdentity ||
      !canConfirm(draft, stale, brand) ||
      !categoryId ||
      !draft.type ||
      !draft.color
    )
      throw conflict();
    const catalogue = catalogueEntry.parse({
      sourceUrl,
      variant,
      model: draft.model,
      sourceHash: hash,
      categoryId,
    });
    proof = {
      brand,
      manufacturer: manufacturerInput.parse(target.content.manufacturer),
      by: scope.userId,
      at: new Date().toISOString(),
      catalogue,
    };
  }
  return write(
    scope,
    target,
    hash,
    target.content,
    undefined,
    review,
    categoryId,
    stale || changedIdentity || target.content.manufacturer !== draft.manufacturer,
    listing,
    proof,
    context?.tx,
  );
}

export async function fillDraft(scope: Scope, target: Target) {
  const [item] = await sources(
    scope,
    [target.productId],
    prisma,
    await mappedProducts(scope, prisma),
  );
  const { source, draft, hash, stale } = item;
  const reanalysis = canReanalyzePhoto(item);
  const inspectOnly = canInspectPhoto(item);
  if (
    !draft ||
    draft.revision !== target.revision ||
    stale ||
    ((draft.aiAt || pendingCheck(draft)) && !reanalysis && !inspectOnly)
  )
    throw conflict();
  const content = contentOf(draft);
  const previousReview = draft.review ? draftReview.parse(draft.review) : null;
  const missing = missingDraftFields(content);
  if (!missing.length && !inspectOnly && !reanalysis) throw conflict();
  // Built-in templates use strict public-tree matching, not the local template synonym heuristic.
  const options = await templates(scope.organizationId);
  // Claim one revision without holding a transaction open during inference.
  const where = {
    organizationId: scope.organizationId,
    productId: source.id,
    revision: target.revision,
  };
  const lease = new Date(Date.now() + 120_000);
  const claimed = await prisma.mMarketDraft.updateMany({
    where: {
      ...where,
      aiAt: draft.aiAt,
      OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: new Date() } }],
    },
    data: { aiLeaseUntil: lease },
  });
  if (!claimed.count) throw conflict();
  try {
    const name = listingName(draft, source);
    const proposal = await suggestDraftContent({
      organizationId: scope.organizationId,
      operationKey: "mmarket-draft:" + source.id + ":" + target.revision,
      name,
      titleCategory: draft.category || null,
      ...(reanalysis ? { recheckLabel: true } : {}),
      imageUrl: draft.photoUrls[0] ?? mMarketPhotoSources(source)[0],
      categories: options.localCategories.filter((name) => !requiresCategoryContext(name)),
    });
    if (inspectOnly) {
      const overlay = proposal.review.photoObservation?.overlay;
      const [current] = await sources(scope, [target.productId]);
      if (!overlay || current.hash !== hash) throw conflict();
      const review: DraftReview = {
        ...(previousReview ?? { brand: "", makerSource: "", categoryHint: "", checks: [] }),
        coverInspection: overlay,
      };
      if (overlay !== "none") {
        delete review.verified;
        review.checks = [{ kind: overlay, title: "", photo: "" }, ...review.checks].slice(0, 12);
      }
      return await write(scope, target, hash, content, lease, review, draft.categoryId);
    }
    if (reanalysis && previousReview) {
      if (!proposal.review.photoObservation) throw conflict();
      proposal.review.labelRecheck = true;
      if (previousReview.photoObservation)
        proposal.review.priorObservation = previousReview.photoObservation;
      // A new provider attempt can clarify a previously unreadable mark. Keep
      // explicit contradictory observations until the merchant resolves them.
      for (const check of previousReview.checks) {
        if (
          check.kind === "unreadable" ||
          proposal.review.checks.some(
            (current) =>
              current.kind === check.kind &&
              current.title === check.title &&
              current.photo === check.photo,
          )
        )
          continue;
        if (proposal.review.checks.length < 12) proposal.review.checks.push(check);
      }
    }
    if (reanalysis && canReplayAfterBrand(draft, previousReview)) {
      proposal.review.checks = checkSelectedBrand(draft.manufacturer, proposal.review).checks;
    }
    const inheritedLabel = inheritedCategory(draft, source, options);
    const local = localDraftFacts(name, inheritedLabel ? { ...content, category: "" } : content);
    for (const key of missing) {
      // Even an incomplete manual description belongs to the editor.
      if (
        !content[key] ||
        (key === "description" && untouched(draft) && content[key] === source.description?.trim())
      ) {
        const value =
          proposal.content[key] ||
          (key === "model" && sourceVariant(local.model, proposal.review.checks)) ||
          (!proposal.review.checks.length && key !== "manufacturer" && local[key]);
        if (value) content[key] = value;
      }
    }
    if (
      untouched(draft) &&
      isDraftVariantDesignation(content.model) &&
      proposal.content.model &&
      !isDraftVariantDesignation(proposal.content.model) &&
      !proposal.review.checks.length
    ) {
      content.model = proposal.content.model;
    }
    let categoryId = draft.categoryId;
    if (!draft.category || inheritedLabel) {
      const hint = proposal.review.categoryHint;
      const matched =
        draftCategory(proposal.content.category) ||
        draftCategory(local.category ?? "") ||
        proposeCatalogCategory(name, content.type || proposal.content.type, hint) ||
        (!proposal.review.checks.length && proposal.review.photoObservation
          ? observedApplianceCategory(name, proposal.review.photoObservation)
          : null);
      if (matched && !categoryConflictsWithProduct(matched, name, content.type)) {
        content.category = matched.name;
        categoryId = matched.id;
      }
    }
    if (!proposal.review.checks.length && !content.model) {
      content.model = verifiedTitleDesignation(name, content, categoryId);
    }
    const filled = draftFields.filter((key) => content[key] !== draft[key]);
    const { makerKind, ...proposalReview } = proposal.review;
    const verified = previousReview?.verified;
    const keptMaker =
      !!draft.manufacturer && previousReview?.makerKind && !filled.includes("manufacturer");
    if (
      keptMaker &&
      previousReview &&
      makerKind === previousReview.makerKind &&
      proposal.content.manufacturer &&
      draftBrandKey(proposal.content.manufacturer) !== draftBrandKey(draft.manufacturer) &&
      !sameTransliteratedBrand(proposal.content.manufacturer, draft.manufacturer) &&
      !proposalReview.checks.some((check) => check.kind === "brand" || check.kind === "maker") &&
      proposalReview.checks.length < 12
    ) {
      proposalReview.checks.push({
        kind: makerKind === "label-brand" || makerKind === "source-brand" ? "brand" : "maker",
        title: draft.manufacturer,
        photo: proposal.content.manufacturer,
      });
    }
    const reset =
      !(reanalysis && canReplayAfterBrand(draft, previousReview)) &&
      !!(draft.makerConfirmation || verified) &&
      filled.some((key) => key !== "description" && key !== "manufacturer");
    const [current] = await sources(scope, [target.productId]);
    if (current.hash !== hash) throw conflict();
    return await write(
      scope,
      target,
      hash,
      content,
      lease,
      reset
        ? {
            ...freshIdentityReview(content, proposal.review.checks, filled),
            // Invalidate the old verification, not the new independent reading.
            // Do not mark a previously confirmed manual draft as auto-editable.
            photoObservation: proposal.review.photoObservation,
            analysisVersion: proposal.review.analysisVersion,
          }
        : {
            ...proposalReview,
            aiRevision: target.revision + 1,
            ...(reanalysis && previousReview && canReplayAfterBrand(draft, previousReview)
              ? { brand: previousReview.brand, makerSource: previousReview.makerSource }
              : keptMaker && previousReview
                ? {
                    makerKind: previousReview.makerKind,
                    makerSource: previousReview.makerSource,
                    brand: previousReview.brand,
                  }
                : filled.includes("manufacturer") && makerKind
                  ? { makerKind }
                  : {}),
            filled: [...new Set([...(previousReview?.filled ?? []), ...filled])],
            ...(verified && !proposal.review.checks.length ? { verified } : {}),
          },
      categoryId,
      reset,
    );
  } catch (error) {
    await prisma.mMarketDraft.updateMany({
      where: { ...where, aiLeaseUntil: lease },
      data: { aiLeaseUntil: null },
    });
    throw error;
  }
}

// Previously checked by an operator for one exact variant. The URL is an audit
// reference only, never fetched or accepted from AI or the public batch input.
const catalogueEntry = z
  .object({
    sourceUrl: makerSourceUrl,
    sourceHash: z.string().length(64),
    categoryId: z.number().int().positive(),
    model: z.string().trim().min(1).max(250),
    variant: z.string().trim().min(1).max(250),
  })
  .strict();
type ReviewedCatalogueEntry = z.infer<typeof catalogueEntry>;
const confirmedCatalogue = z.object({ manufacturer: manufacturerInput, catalogue: catalogueEntry });
function makerReference(draft: MMarketDraft, hash: string) {
  const parsed = confirmedCatalogue.safeParse(draft.makerConfirmation);
  if (!parsed.success || parsed.data.manufacturer !== draft.manufacturer || pendingCheck(draft))
    return null;
  const { catalogue: entry } = parsed.data;
  if (
    entry.sourceHash !== hash ||
    entry.model !== draft.model ||
    draftCategory(draft.category, draft.categoryId)?.id !== entry.categoryId
  )
    return null;
  const url = new URL(entry.sourceUrl);
  return { href: url.href, host: url.host };
}

// Exact selected revisions only. A new edit or different brand cancels the entire group.
type DraftBatch = { targets: Target[] };
export async function confirmDraftManufacturer(
  scope: Scope,
  input: DraftBatch & {
    brand: string;
    manufacturer: string;
    confirmed: true;
    useBrand?: true;
    references?: { productId: string; sourceUrl: string; variant: string; color: string }[];
  },
  entry?: ReviewedCatalogueEntry,
) {
  if (input.confirmed !== true) throw conflict();
  if (entry) {
    const checked = catalogueEntry.safeParse(entry);
    if (input.targets.length !== 1 || !checked.success) throw conflict();
    entry = checked.data;
  }
  const brand = draftBrandKey(input.brand),
    manufacturer = manufacturerInput.parse(input.manufacturer);
  if (input.useBrand && (entry || input.references || draftBrandKey(manufacturer) !== brand))
    throw conflict();
  const revisions = new Map(input.targets.map((t) => [t.productId, t.revision]));
  return prisma.$transaction(
    async (tx) => {
      const items = await sources(
        scope,
        input.targets.map((t) => t.productId),
        tx,
        input.references ? await mappedProducts(scope, tx) : undefined,
      );
      const refs = new Map(input.references?.map((r) => [r.productId, r]));
      if (
        input.references &&
        (entry || refs.size !== items.length || input.references.length !== items.length)
      )
        throw conflict();
      const at = new Date();
      for (const item of items) {
        const { source, draft, stale, hash } = item;
        if (
          !draft ||
          revisions.get(source.id) !== draft.revision ||
          !canConfirm(draft, stale, brand)
        )
          throw conflict();
        const leaf = draftCategory(draft.category, draft.categoryId);
        if (input.references) {
          const lead = referenceFor(item),
            supplied = refs.get(source.id);
          if (
            !lead ||
            !supplied ||
            lead.brand !== brand ||
            lead.reference.manufacturer !== manufacturer ||
            supplied.sourceUrl !== lead.reference.sourceUrl ||
            supplied.variant !== lead.reference.variant ||
            supplied.color !== lead.reference.color
          )
            throw conflict();
          const proof = {
            sourceUrl: supplied.sourceUrl,
            variant: supplied.variant,
            model: draft.model,
            sourceHash: hash,
          };
          const saved = await tx.mMarketDraft.updateMany({
            where: {
              organizationId: scope.organizationId,
              productId: source.id,
              revision: draft.revision,
              manufacturer: "",
              OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: at } }],
            },
            data: {
              manufacturer,
              updatedById: scope.userId,
              revision: { increment: 1 },
              ...(supplied.color ? { color: supplied.color } : {}),
              makerConfirmation: {
                brand,
                manufacturer,
                by: scope.userId,
                at: at.toISOString(),
                ...(leaf
                  ? { catalogue: catalogueEntry.parse({ ...proof, categoryId: leaf.id }) }
                  : { reference: proof }),
                ...(supplied.color
                  ? { color: supplied.color, colorSources: lead.reference.colorSources }
                  : {}),
              },
            },
          });
          if (saved.count !== 1) throw conflict();
        } else if (
          brandOf(draft, source) !== brand ||
          (entry &&
            (entry.sourceHash !== hash ||
              entry.model !== draft.model ||
              leaf?.id !== entry.categoryId))
        )
          throw conflict();
      }
      if (input.references) return { updated: items.length };

      const result = await tx.mMarketDraft.updateMany({
        where: {
          organizationId: scope.organizationId,
          manufacturer: "",
          AND: [
            { OR: input.targets.map(({ productId, revision }) => ({ productId, revision })) },
            { OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: at } }] },
          ],
        },
        data: {
          manufacturer,
          revision: { increment: 1 },
          updatedById: scope.userId,
          makerConfirmation: {
            brand,
            manufacturer,
            by: scope.userId,
            at: at.toISOString(),
            ...(entry ? { catalogue: entry } : {}),
            ...(input.useBrand ? { kind: "confirmed-brand" } : {}),
          },
        },
      });
      if (result.count !== input.targets.length) throw conflict();
      return { updated: result.count };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function matchDraftCategories(
  scope: Scope,
  input: DraftBatch,
  transaction?: Prisma.TransactionClient,
) {
  const revisions = new Map(input.targets.map((t) => [t.productId, t.revision]));
  const execute = async (tx: Prisma.TransactionClient) => {
    const items = await sources(
      scope,
      input.targets.map((t) => t.productId),
      tx,
    );
    const options = await templates(scope.organizationId, tx);
    const groups = new Map<number, { name: string; targets: (Target & { category: string })[] }>();
    for (const { source, draft, stale } of items) {
      if (!draft || stale || draft.revision !== revisions.get(source.id)) throw conflict();
      const option = proposeFromDraft(draft, source, options);
      if (!option) continue;
      const group = groups.get(option.id) ?? { name: option.name, targets: [] };
      group.targets.push({
        productId: source.id,
        revision: draft.revision,
        category: draft.category,
      });
      groups.set(option.id, group);
    }
    let updated = 0;
    for (const [categoryId, { name, targets }] of groups) {
      const result = await tx.mMarketDraft.updateMany({
        where: { organizationId: scope.organizationId, OR: targets },
        data: {
          categoryId,
          category: name,
          revision: { increment: 1 },
          updatedById: scope.userId,
        },
      });
      if (result.count !== targets.length) throw conflict();
      updated += result.count;
    }
    return { updated };
  };
  if (transaction) return execute(transaction);
  return prisma.$transaction(execute, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  });
}

// Apply only the explicitly selected leaf to exact, unchanged candidate drafts.
export async function confirmDraftCategory(
  scope: Scope,
  input: DraftBatch & { groupKey: string; categoryId: number; confirmed: true },
) {
  const leaf = draftCategories.find((category) => category.id === input.categoryId);
  if (input.confirmed !== true || !leaf || !/^[0-9a-f]{64}$/.test(input.groupKey)) throw conflict();
  const revisions = new Map(input.targets.map((target) => [target.productId, target.revision]));
  if (
    !revisions.size ||
    revisions.size !== input.targets.length ||
    revisions.size > draftBatchLimit
  )
    throw conflict();
  return prisma.$transaction(
    async (tx) => {
      const items = await sources(scope, [...revisions.keys()], tx);
      const options = await templates(scope.organizationId, tx);
      for (const { draft, source, stale } of items) {
        if (
          !draft ||
          draft.revision !== revisions.get(source.id) ||
          categoryGroupFor(draft, stale, options, source)?.key !== input.groupKey
        )
          throw conflict();
      }
      const result = await tx.mMarketDraft.updateMany({
        where: {
          organizationId: scope.organizationId,
          categoryId: null,
          OR: input.targets,
          AND: [{ OR: [{ aiLeaseUntil: null }, { aiLeaseUntil: { lt: new Date() } }] }],
        },
        data: {
          categoryId: leaf.id,
          category: leaf.name,
          updatedById: scope.userId,
          revision: { increment: 1 },
        },
      });
      if (result.count !== input.targets.length) throw conflict();
      return { updated: result.count };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 },
  );
}

// One read of the mapped assortment. No marketplace calls, network lookups or writes.
// Strict variant equality and freshness are required to reuse a catalogue reference.
function createMatchCollector() {
  const targets: Parameters<typeof localMatches>[1] = new Map();
  const rows: MatchSource[] = [];
  const add = ({ source, draft, hash, stale, barcodes, variants }: CatalogItem) => {
    if (stale || variants?.length || (draft && !available(draft))) return;
    // A custom channel title is not evidence that the source SKU still
    // matches another variant. Never let a renamed listing donate or receive proof.
    if (draft?.listingTitle && draft.listingTitle !== source.name.trim()) return;
    const photos = (draft?.photoUrls.length ? draft.photoUrls : mMarketPhotoSources(source)).filter(
      (url) => directMMarketPhoto(url)?.startsWith("https://"),
    );
    const brand = draft ? brandOf(draft, source) : draftBrandKey(possibleBrand(source.name));
    const categoryId = draft ? (draftCategory(draft.category, draft.categoryId)?.id ?? null) : null;
    const check = draft && pendingCheck(draft);
    const exactModel = draft && !isDraftVariantDesignation(draft.model) ? draft.model : "";
    if (draft) {
      const eligible = !!(
        canConfirm(draft, stale, brand) &&
        categoryId &&
        exactModel &&
        draft.type &&
        draft.color
      );
      if (eligible || check || !photos.length)
        targets.set(source.id, {
          hash,
          revision: draft.revision,
          eligible,
          needsPhoto: !!check || !photos.length,
        });
    }
    const reviewed =
      draft && exactModel && makerReference(draft, hash)
        ? confirmedCatalogue.parse(draft.makerConfirmation)
        : null;
    rows.push({
      productId: source.id,
      sku: source.sku,
      title: source.name,
      brand,
      categoryId,
      model: exactModel,
      type: draft?.type ?? "",
      color: draft?.color ?? "",
      barcodes: barcodes?.map((b) => b.value) ?? [],
      photos,
      blocked: !!check,
      listingTitle: draft?.listingTitle ?? "",
      ...(reviewed
        ? {
            proof: {
              manufacturer: reviewed.manufacturer,
              sourceUrl: reviewed.catalogue.sourceUrl,
              variant: reviewed.catalogue.variant,
            },
          }
        : {}),
    });
  };
  return {
    add,
    result: () => localMatches(rows, targets),
    inputs: () => ({ rows, targets: [...targets] }),
  };
}

export async function draftMatches(scope: Scope) {
  const scopeFilter = await mappedProducts(scope, prisma);
  const ids = await prisma.product.findMany({
    where: { ...scopeFilter, mMarketDraft: { isNot: null } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const collector = createMatchCollector();
  for (let offset = 0; offset < ids.length; offset += draftReadLimit) {
    const items = await sources(
      scope,
      ids.slice(offset, offset + draftReadLimit).map((x) => x.id),
      prisma,
      scopeFilter,
    );
    for (const item of items) collector.add(item);
  }
  return collector.result();
}

// Managed copies can live in different upload folders. This is a grouping hint
// only. The operator reviews each variant and we bind the edit to the full URLs.
export function moderationCoverKey(url: string, org: string) {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/");
  const managed =
    parts.length === 6 &&
    parts[1] === "retails" &&
    parts[2] === org &&
    parts[3] === "products" &&
    !!parts[4] &&
    /^[a-f0-9]{40}\.(?:webp|jpe?g|png)$/u.test(parts[5]) &&
    !parsed.search;
  return createHash("sha256")
    .update(JSON.stringify([org, managed ? [parsed.origin, parts[5]] : url]))
    .digest("hex");
}

// Resolve the recorded product ID AND the current seller SKU. Never match by title,
// variant family or a recycled SKU. All proposed edits use the normal editor rules.
export async function reviewModerationDrafts(
  scope: Scope,
  pairs: Map<string, string> | null,
  skus: string[],
  repair?: z.infer<typeof moderationRepair>,
  sentCategories?: ReadonlyMap<string, string>,
) {
  const ids = skus.map((sku) => {
    const id = pairs?.get(sku);
    if (!id) throw denied();
    return id;
  });
  return prisma.$transaction(
    async (tx) => {
      const lookup = await mappedProducts(scope, tx);
      const items = await sources(scope, ids, tx, lookup);
      const byId = new Map(items.map((item) => [item.source.id, item]));
      const output = [];
      let originalCover: string | undefined;
      let originalType: string | undefined;
      for (const [index, id] of ids.entries()) {
        const item = byId.get(id);
        if (!item || item.source.sku !== skus[index]) throw conflict();
        const { draft, hash, source, stale } = item;
        if (!draft) {
          if (repair) throw conflict();
          continue;
        }
        const name = listingName(draft, source);
        const urls = draft.photoUrls.length ? draft.photoUrls : mMarketPhotoSources(source);
        const photos = urls
          .map(directMMarketPhoto)
          .filter((u): u is string => !!u?.startsWith("https://"));
        const locked = stale || !available(draft) || !!item.variants?.length;
        const fingerprint = createHash("sha256")
          .update(JSON.stringify([scope.organizationId, id, hash, urls, draft.revision]))
          .digest("hex");
        const current = draftCategory(draft.category, draft.categoryId);
        const candidate =
          localCatalogCategory(name, draft.type) ?? proposeCatalogCategory(name, draft.type, "");
        const suggestion =
          candidate &&
          candidate.name !== draft.category &&
          !categoryConflictsWithProduct(candidate, name, draft.type)
            ? candidate
            : null;
        const cover =
          photos.length === urls.length && photos.length <= 12 ? (photos[0] ?? null) : null;
        const coverKey = cover ? moderationCoverKey(cover, scope.organizationId) : null;
        output.push({
          kind: draft.type.trim().toLocaleLowerCase("ru") || source.sku,
          coverKey,
          productId: id,
          sku: source.sku,
          name,
          revision: draft.revision,
          fingerprint,
          locked,
          category: current?.path ?? draft.category,
          categoryName: current?.name ?? draft.category,
          categoryConflict: !!current && categoryConflictsWithProduct(current, name, draft.type),
          sentCategory: sentCategories?.get(source.sku) ?? null,
          categoryId: current?.id ?? null,
          suggestion,
          cover,
          alternate: cover ? (photos[1] ?? null) : null,
        });
        if (!repair) continue;
        const target = repair.targets[index];
        if (
          locked ||
          !target ||
          target.sku !== source.sku ||
          target.revision !== draft.revision ||
          target.fingerprint !== fingerprint
        )
          throw conflict();
        const content = contentOf(draft);
        let listing: ListingFields | undefined;
        let categoryId = draft.categoryId;
        if (repair.change.kind === "photo") {
          const url = directMMarketPhoto(repair.change.url);
          if (
            !url ||
            !coverKey ||
            moderationCoverKey(url, scope.organizationId) === coverKey ||
            (originalCover && originalCover !== coverKey)
          )
            throw conflict();
          originalCover = coverKey;
          listing = {
            ...listingOf(draft),
            photoUrls: [
              url,
              ...photos
                .slice(1)
                .filter(
                  (photo) =>
                    photo !== url && moderationCoverKey(photo, scope.organizationId) !== coverKey,
                ),
            ],
          };
        } else {
          const kind = JSON.stringify([
            draft.categoryId,
            draft.category,
            draft.type.trim().toLocaleLowerCase("ru") || source.sku,
          ]);
          if (originalType && originalType !== kind) throw conflict();
          originalType = kind;
          const nextId = repair.change.categoryId;
          const selected = draftCategories.find((c) => c.id === nextId);
          if (
            !selected ||
            selected.id === current?.id ||
            categoryConflictsWithProduct(selected, name, draft.type)
          )
            throw conflict();
          categoryId = selected.id;
          content.category = selected.name;
        }
        await editDraft(
          scope,
          { productId: id, revision: draft.revision, hash, content, categoryId, listing },
          { tx, item },
        );
      }
      return output;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
}
