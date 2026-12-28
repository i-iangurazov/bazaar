import { z } from "zod";

export const MMARKET_MIN_DESCRIPTION_LEN = 50;
export const MMARKET_PHOTO_ANALYSIS_VERSION = 12;

// Deliberately disjoint from the product-update and export inputs.
export const draftContent = z
  .object({
    category: z.string().trim().max(250),
    description: z.string().trim().max(5000),
    type: z.string().trim().max(250),
    color: z.string().trim().max(250),
    manufacturer: z.string().trim().max(250),
    model: z.string().trim().max(250),
  })
  .strict();

export type DraftContent = z.infer<typeof draftContent>;
// Optional only on evidence saved before cover screening. Missing is not a clean verdict.
export const coverOverlay = z.enum(["none", "watermark", "overlayLogo", "overlayUnclear"]);
export const draftPhotoObservation = draftContent
  .extend({
    label: z.string().trim().max(1800),
    brand: z.string().trim().max(250),
    makerSource: z.string().trim().max(500),
    rating: z.string().trim().max(250),
    overlay: coverOverlay.optional(),
  })
  .strict();
export const draftFields = Object.keys(draftContent.shape) as (keyof DraftContent)[];
export const missingDraftFields = (draft: DraftContent) =>
  draftFields.filter(
    (key) => draft[key].trim().length < (key === "description" ? MMARKET_MIN_DESCRIPTION_LEN : 1),
  );

export type DraftReference = {
  manufacturer: string;
  sourceUrl: string;
  variant: string;
  color: string;
  colorSources: string[];
};

export type DraftSummary = {
  reference?: DraftReference;
  productId: string;
  revision: number;
  missing: (keyof DraftContent)[];
  stale: boolean;
  aiUsed: boolean;
  photoReanalysis?: boolean;
  canInspectPhoto?: boolean;
  photoCheck: boolean;
  coverKey?: string;
  coverCount?: number;
  observedMark?: string;
  expectedMark?: string;
  photoIssue?: DraftReview["checks"][number]["kind"];
  photoMissing?: boolean;
  thumbnail?: string | null;
  difference: string | null;
  categoryCheck: boolean;
  categoryConflict?: boolean;
  templateCheck: boolean;
  brand: string;
  canConfirmMaker: boolean;
  canMatchCategory: boolean;
  canPrepare?: boolean;
  categoryGroup?: { key: string; label: string };
};

export const draftReview = z
  .object({
    localRevision: z.number().int().positive().optional(),
    aiRevision: z.number().int().positive().optional(),
    analysisVersion: z.number().int().positive().optional(),
    // Keep the scoped recognition facts on this listing so rule improvements can
    // reuse the already paid observation without calling the provider again.
    photoObservation: draftPhotoObservation.optional(),
    // One explicit close reading per photo revision. Local Prepare never spends a credit.
    labelRecheck: z.literal(true).optional(),
    priorObservation: draftPhotoObservation.optional(),
    coverInspection: coverOverlay.optional(),
    filled: z.array(draftContent.keyof()).max(draftFields.length).optional(),
    verified: z.object({ userId: z.string(), at: z.string().datetime() }).strict().optional(),
    brand: z.string().max(250),
    makerSource: z.string().max(500),
    makerKind: z
      .enum(["label-brand", "label-manufacturer", "source-manufacturer", "source-brand"])
      .optional(),
    categoryHint: z.string().max(250),
    checks: z
      .array(
        z
          .object({
            kind: z.enum([
              "rating",
              "model",
              "identity",
              "maker",
              "brand",
              "color",
              "unreadable",
              "watermark",
              "overlayLogo",
              "overlayUnclear",
            ]),
            title: z.string().max(250),
            photo: z.string().max(250),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();
export type DraftReview = z.infer<typeof draftReview>;

export const draftBrandKey = (s: string) =>
  s.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleUpperCase("ru");
export const manufacturerInput = z
  .string()
  .trim()
  .min(2)
  .max(250)
  .refine(
    (v) =>
      /\p{L}/u.test(v) &&
      !/https?:|[<>\u0000-\u001f]|^(?:неизвестно|неизвестен|нет|не указан|китай|россия|china|unknown|n\/a|null)$/iu.test(
        v,
      ),
  );
export const draftReadLimit = 500;
export const draftBatchLimit = 150;

// Channel-only overrides. Blank title / empty images restore inheritance.
export const listingFields = z
  .object({
    listingTitle: z.string().trim().max(250),
    photoUrls: z.array(z.string().trim().url().max(2048)).max(12),
  })
  .strict();
export type ListingFields = z.infer<typeof listingFields>;

export const makerSourceUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname !== "/"
    );
  });
export const evidenceInput = z
  .object({
    sourceUrl: makerSourceUrl,
    confirmed: z.literal(true),
    variant: z.string().trim().min(1).max(250),
  })
  .strict();
