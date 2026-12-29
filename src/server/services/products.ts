import {
  reserveSubscriptionUsageBatch,
  startSubscriptionUsageBatch,
  resumeSubscriptionUsage,
  startSubscriptionUsage,
  settleSubscriptionUsage,
  settleSubscriptionUsageBatch,
  releaseUnusedSubscriptionUsage,
  type UsageLease,
} from "@/server/billing/subscriptionUsage";
import { assertActorCanWriteProducts } from "@/server/services/productAccess";
import { withAiOperationBudget } from "@/server/billing/aiOperationBudget";
import { resolveTextAiConfig, fetchAiResponse } from "./aiProvider";
import { defaultUnitPrecision, isValidQuantity, roundQuantity } from "@/lib/quantity";
import {
  resolveImportedConnectionPrices,
  saveProductPriceTypes,
  syncExistingRetailPrice,
  type ProductPriceTypeValues,
} from "@/server/services/productPriceTypes";
import { resolveProductFormRetailPrice } from "@/server/services/productFormPricing";
import { createHash, randomUUID } from "node:crypto";
import {
  OperationRequestPrincipalType,
  StockMovementType,
  type AttributeType,
  Prisma,
  type PrismaClient,
} from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { writeAuditLog } from "@/server/services/audit";
import { assertBaamReviewedVersion } from "@/server/services/baamExecutionContext";
import { toJson } from "@/server/services/json";
import {
  resolveUniqueGeneratedBarcode,
  type BarcodeGenerationMode,
} from "@/server/services/barcodes";
import { recordFirstEvent } from "@/server/services/productEvents";
import {
  assertWithinLimits,
  assertCapacity,
  assertFeatureCanBeConfigured,
  assertFeatureEnabled,
  assertTrialActive,
} from "@/server/services/planLimits";
import {
  ensureProductCategory,
  listProductCategoriesFromDb,
  normalizeProductCategoryNames,
  normalizeProductCategoryName,
  resolvePrimaryProductCategory,
} from "@/server/services/productCategories";
import {
  isManagedProductImageUrl,
  normalizeProductImageUrl,
  resolveProductImageUrl,
  type ResolveProductImageUrlResult,
} from "@/server/services/productImageStorage";
import {
  generateProductDescriptionFromImages,
  prepareProductAiImage,
} from "@/server/services/productDescriptions";
import { normalizeScanValue } from "@/lib/scanning/normalize";
import { assignProductToStore } from "@/server/services/storeAccess";
import { resolveProductCatalogStoresForStore } from "@/server/services/productCatalogs";
import { lockAssortment, publishAssortmentChange } from "@/server/services/assortmentPolicy";
import { publishProductChange } from "@/server/services/productChangeEvents";
import { readProductPriceVersion } from "@/server/services/productPriceVersion";
import {
  finishWarehousePriceEdit,
  prepareWarehousePriceEdit,
  publishWarehousePriceUpdates,
  type WarehousePriceEditField,
} from "@/server/services/warehousePriceSync";
import { getLogger } from "@/server/logging";
import { lockStockSnapshot, lockStoreStockReset } from "@/server/services/inventoryLock";
import { applyStockMovement } from "@/server/services/inventory";
import {
  OPERATION_TRANSACTION_TIMEOUT_MAX_MS,
  runOperationRequest,
} from "@/server/services/operationRequests";
import { classifyDatabaseOperationFailure } from "@/server/services/databaseOperationFailure";
import {
  applyArchivedBarcodeTransfers,
  type ProductBarcodeTransfer,
} from "./products/barcodeTransfers";
import { assertProductUnitPrecision } from "./products/unitChange";
import { assertProductDeletionReview } from "./productDeletion";
import { withIdempotency } from "./idempotency";
import {
  canConnectProductImportMatch,
  productImportMatchIsBlocking,
  productImportMatchIsExisting,
  resolveProductImportMatch,
} from "@/server/services/products/importMatching";

export type CreateProductInput = ProductPriceTypeValues & {
  requireRetailPrice?: boolean;
  idempotencyKey?: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  sku?: string | null;
  name: string;
  storeId?: string | null;
  category?: string | null;
  categories?: string[] | null;
  baseUnitId: string;
  basePriceKgs?: number | null;
  purchasePriceKgs?: number | null;
  avgCostKgs?: number | null;
  initialOnHand?: number | null;
  minStock?: number | null;
  description?: string | null;
  photoUrl?: string | null;
  images?: {
    id?: string;
    url: string;
    position?: number;
  }[];
  supplierId?: string;
  barcodes?: string[];
  barcodeTransfers?: ProductBarcodeTransfer[];
  packs?: {
    id?: string;
    packName: string;
    packBarcode?: string | null;
    multiplierToBase: number;
    allowInPurchasing?: boolean | null;
    allowInReceiving?: boolean | null;
  }[];
  variants?: {
    id?: string;
    imageId?: string | null;
    imageUrl?: string | null;
    name?: string | null;
    sku?: string | null;
    attributes?: Record<string, unknown>;
    initialOnHand?: number | null;
    storePriceKgs?: number | null;
    retailPriceKgs?: number | null;
    wholesalePriceKgs?: number | null;
  }[];
  isBundle?: boolean;
  bundleComponents?: {
    componentProductId: string;
    componentVariantId?: string | null;
    qty: number;
  }[];
};

export type AssignExistingProductsToStoreInput = {
  organizationId: string;
  actorId: string;
  requestId: string;
  storeId: string;
  productIds: string[];
};

const GENERATED_SKU_PREFIX = "SKU-";
const GENERATED_SKU_PAD_LENGTH = 6;
const GENERATED_SKU_MAX_PROBES = 10_000;
const GENERATED_SKU_MAX_RETRIES = 5;
const MIN_PRODUCT_BARCODE_LENGTH = 4;
const CATEGORY_ARRANGEMENT_MODEL =
  process.env.PRODUCT_CATEGORY_AI_MODEL?.trim() ||
  process.env.OPENAI_MODEL?.trim() ||
  "gpt-4.1-mini";
const CATEGORY_ARRANGEMENT_BATCH_SIZE = 25;
const CATEGORY_ARRANGEMENT_OPENAI_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.PRODUCT_CATEGORY_AI_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 5_000 ? parsed : 18_000;
})();
const CATEGORY_ARRANGEMENT_MIN_AI_CONFIDENCE = 0.65;
const CATEGORY_ARRANGEMENT_IMAGE_BATCH_SIZE = 8;
const CATEGORY_ARRANGEMENT_MAX_IMAGE_DATA_URL_LENGTH = 900_000;
const PRODUCT_CREATE_TRANSACTION_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.PRODUCT_CREATE_TRANSACTION_TIMEOUT_MS);
  return Number.isFinite(parsed) &&
    parsed >= 5_000 &&
    parsed <= OPERATION_TRANSACTION_TIMEOUT_MAX_MS
    ? parsed
    : 15_000;
})();
const MEN_CATEGORY_NAME = "Мужчины";
const WOMEN_CATEGORY_NAME = "Женщины";

type CategoryArrangementGender = "MEN" | "WOMEN";

type CategoryArrangementProduct = {
  id: string;
  name: string;
  sku?: string | null;
  category: string | null;
  categories: string[];
  description: string | null;
  photoUrl?: string | null;
  images?: Array<{ url: string }>;
  variants?: Array<{
    name: string | null;
    sku: string | null;
    attributes: Prisma.JsonValue;
  }>;
};

type CategoryArrangementDecision = {
  gender: CategoryArrangementGender;
  confidence: number;
  reason: string;
  inferredCategory?: string | null;
};

type CategoryArrangementContext = {
  availableCategories: string[];
};

const resolveNormalizedProductCategories = (input: {
  category?: string | null;
  categories?: Array<string | null | undefined> | null;
}) => {
  if (input.categories !== undefined) {
    return normalizeProductCategoryNames([
      normalizeProductCategoryName(input.category),
      ...(input.categories ?? []),
    ]);
  }
  return normalizeProductCategoryNames([input.category]);
};

const areProductCategoryListsEqual = (left: string[], right: string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const normalizeSearchText = (value: string) =>
  value.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

const includesAnyPattern = (text: string, patterns: RegExp[]) =>
  patterns.some((pattern) => pattern.test(text));

const menCategoryPatterns = [
  /\bmen\b/i,
  /\bman\b/i,
  /\bmale\b/i,
  /муж/i,
  /мальчик/i,
  /парн/i,
  /эркек/i,
  /ул бала/i,
];

const womenCategoryPatterns = [
  /\bwomen\b/i,
  /\bwoman\b/i,
  /\bfemale\b/i,
  /жен/i,
  /девоч/i,
  /девуш/i,
  /дам/i,
  /аял/i,
  /кыз/i,
];

const womenClothingPatterns = [
  /плать/i,
  /юбк/i,
  /сарафан/i,
  /блуз/i,
  /топ\b/i,
  /боди\b/i,
  /бра\b/i,
  /лиф/i,
  /корсет/i,
  /туника/i,
  /колгот/i,
];

const adultClothingPatterns = [
  /одежд/i,
  /брюк/i,
  /джинс/i,
  /штан/i,
  /костюм/i,
  /пиджак/i,
  /рубаш/i,
  /футбол/i,
  /свитер/i,
  /джемпер/i,
  /куртк/i,
  /пальто/i,
  /толстов/i,
  /худи/i,
  /майк/i,
  /кофт/i,
  /clothes?/i,
  /apparel/i,
  /pants?/i,
  /jeans?/i,
  /suits?/i,
  /jackets?/i,
  /shirts?/i,
  /hoodies?/i,
];

const footwearPatterns = [
  /обув/i,
  /кроссов/i,
  /кед/i,
  /ботин/i,
  /сапог/i,
  /туфл/i,
  /босонож/i,
  /shoes?/i,
  /sneakers?/i,
  /boots?/i,
];

const categoryInferenceRules: Array<{ category: string; patterns: RegExp[] }> = [
  { category: "Платья", patterns: [/плать/i, /сарафан/i, /\bdress(?:es)?\b/i] },
  { category: "Юбки", patterns: [/юбк/i, /\bskirts?\b/i] },
  { category: "Блузки", patterns: [/блуз/i, /\bblouses?\b/i] },
  { category: "Топы", patterns: [/\bтоп\b/i, /\btops?\b/i] },
  { category: "Футболки", patterns: [/футбол/i, /майк/i, /\bt-?shirts?\b/i, /\btees?\b/i] },
  { category: "Рубашки", patterns: [/рубаш/i, /\bshirts?\b/i] },
  { category: "Джинсы", patterns: [/джинс/i, /\bjeans?\b/i] },
  { category: "Брюки", patterns: [/брюк/i, /штан/i, /\bpants?\b/i, /\btrousers?\b/i] },
  { category: "Костюмы", patterns: [/костюм/i, /\bsuits?\b/i] },
  {
    category: "Худи и толстовки",
    patterns: [/худи/i, /толстов/i, /\bhoodies?\b/i, /\bsweatshirts?\b/i],
  },
  { category: "Свитеры", patterns: [/свитер/i, /джемпер/i, /\bsweaters?\b/i, /\bjumpers?\b/i] },
  { category: "Куртки", patterns: [/куртк/i, /\bjackets?\b/i] },
  { category: "Пальто", patterns: [/пальто/i, /\bcoats?\b/i] },
  { category: "Обувь", patterns: footwearPatterns },
  {
    category: "Нижнее белье",
    patterns: [/бель/i, /\bбра\b/i, /лиф/i, /трус/i, /\bunderwear\b/i, /\blingerie\b/i],
  },
  { category: "Сумки", patterns: [/сумк/i, /\bbags?\b/i, /\bhandbags?\b/i] },
  {
    category: "Аксессуары",
    patterns: [
      /аксессуар/i,
      /ремень/i,
      /шарф/i,
      /шапк/i,
      /перчат/i,
      /\bbelt\b/i,
      /\bscarves?\b/i,
      /\bgloves?\b/i,
    ],
  },
  { category: "Спортивная одежда", patterns: [/спорт/i, /\bsportswear\b/i, /\btraining\b/i] },
];

const genderCategoryNameSet = new Set(
  [
    MEN_CATEGORY_NAME,
    WOMEN_CATEGORY_NAME,
    "men",
    "women",
    "мужской",
    "мужская",
    "мужские",
    "женский",
    "женская",
    "женские",
  ].map((value) => normalizeSearchText(value)),
);

const categoryNameForGender = (gender: CategoryArrangementGender) =>
  gender === "MEN" ? MEN_CATEGORY_NAME : WOMEN_CATEGORY_NAME;

const isGenderCategoryName = (category: string) =>
  genderCategoryNameSet.has(normalizeSearchText(category));

const categoryMatchKey = (value?: string | null) =>
  normalizeSearchText(value ?? "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();

const resolveExactExistingArrangementCategory = (
  candidate: string | null | undefined,
  availableCategories: string[],
) => {
  const normalizedCandidate = normalizeProductCategoryName(candidate);
  if (!normalizedCandidate) {
    return null;
  }
  const candidateKey = categoryMatchKey(normalizedCandidate);
  if (!candidateKey) {
    return null;
  }
  return (
    availableCategories.find((category) => categoryMatchKey(category) === candidateKey) ?? null
  );
};

const resolveExistingArrangementCategory = (
  candidate: string | null | undefined,
  availableCategories: string[],
) => {
  const normalizedCandidate = normalizeProductCategoryName(candidate);
  if (!normalizedCandidate) {
    return null;
  }
  const candidateKey = categoryMatchKey(normalizedCandidate);
  if (!candidateKey) {
    return null;
  }
  const exactMatch = resolveExactExistingArrangementCategory(
    normalizedCandidate,
    availableCategories,
  );
  if (exactMatch) {
    return exactMatch;
  }
  const candidateText = normalizeSearchText(normalizedCandidate);
  for (const rule of categoryInferenceRules) {
    const ruleKey = categoryMatchKey(rule.category);
    if (ruleKey === candidateKey || includesAnyPattern(candidateText, rule.patterns)) {
      const existingMatch = resolveRuleMatchedExistingCategory(rule, availableCategories);
      if (existingMatch) {
        return existingMatch;
      }
    }
  }
  return null;
};

const resolveRuleMatchedExistingCategory = (
  rule: { category: string; patterns: RegExp[] },
  availableCategories: string[],
) =>
  resolveExactExistingArrangementCategory(rule.category, availableCategories) ??
  availableCategories.find((category) =>
    includesAnyPattern(normalizeSearchText(category), rule.patterns),
  ) ??
  null;

const stringifyArrangementValue = (value: unknown, depth = 0): string[] => {
  if (value === null || value === undefined || depth > 3) {
    return [];
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => stringifyArrangementValue(item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => [
      key,
      ...stringifyArrangementValue(item, depth + 1),
    ]);
  }
  return [];
};

const variantEvidenceForCategoryArrangement = (product: CategoryArrangementProduct) =>
  (product.variants ?? []).flatMap((variant) => [
    variant.name,
    variant.sku,
    ...stringifyArrangementValue(variant.attributes),
  ]);

const categoryArrangementText = (product: CategoryArrangementProduct) =>
  normalizeSearchText(
    [
      product.name,
      product.sku,
      product.category,
      ...product.categories,
      product.description,
      ...variantEvidenceForCategoryArrangement(product),
    ]
      .filter(Boolean)
      .join(" "),
  );

const inferProductCategoryLocally = (
  product: CategoryArrangementProduct,
  context: CategoryArrangementContext,
) => {
  const text = categoryArrangementText(product);
  for (const rule of categoryInferenceRules) {
    if (includesAnyPattern(text, rule.patterns)) {
      return resolveRuleMatchedExistingCategory(rule, context.availableCategories);
    }
  }
  return null;
};

const extractLikelyAdultSizes = (text: string) => {
  const matches = Array.from(text.matchAll(/(?:^|[^\d])([3-6][0-9])(?:[^\d]|$)/g))
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value) && value >= 34 && value <= 64);
  return Array.from(new Set(matches));
};

const classifyProductGenderBySizeSignals = (text: string): CategoryArrangementDecision | null => {
  const sizes = extractLikelyAdultSizes(text);
  if (!sizes.length) {
    return null;
  }

  const hasFootwearSignal = includesAnyPattern(text, footwearPatterns);
  const hasClothingSignal =
    hasFootwearSignal ||
    includesAnyPattern(text, adultClothingPatterns) ||
    includesAnyPattern(text, womenClothingPatterns);
  if (!hasClothingSignal) {
    return null;
  }

  const min = Math.min(...sizes);
  const max = Math.max(...sizes);
  if (hasFootwearSignal) {
    if (max <= 39) {
      return {
        gender: "WOMEN",
        confidence: 0.72,
        reason: "footwear_size_range",
        inferredCategory: "Обувь",
      };
    }
    if (min >= 41) {
      return {
        gender: "MEN",
        confidence: 0.72,
        reason: "footwear_size_range",
        inferredCategory: "Обувь",
      };
    }
    return null;
  }

  if (max <= 46) {
    return { gender: "WOMEN", confidence: 0.7, reason: "apparel_size_range" };
  }
  if (min >= 48) {
    return { gender: "MEN", confidence: 0.7, reason: "apparel_size_range" };
  }
  return null;
};

const classifyProductGenderLocally = (
  product: CategoryArrangementProduct,
  context: CategoryArrangementContext,
): CategoryArrangementDecision | null => {
  const text = categoryArrangementText(product);
  const inferredCategory = inferProductCategoryLocally(product, context);
  const menMatched = includesAnyPattern(text, menCategoryPatterns);
  const womenMatched = includesAnyPattern(text, womenCategoryPatterns);

  if (menMatched && !womenMatched) {
    return { gender: "MEN", confidence: 0.9, reason: "gender_keyword", inferredCategory };
  }
  if (womenMatched && !menMatched) {
    return { gender: "WOMEN", confidence: 0.9, reason: "gender_keyword", inferredCategory };
  }
  if (!menMatched && !womenMatched && includesAnyPattern(text, womenClothingPatterns)) {
    return {
      gender: "WOMEN",
      confidence: 0.82,
      reason: "women_clothing_keyword",
      inferredCategory,
    };
  }
  if (!menMatched && !womenMatched) {
    const sizeDecision = classifyProductGenderBySizeSignals(text);
    return sizeDecision
      ? {
          ...sizeDecision,
          inferredCategory:
            resolveExistingArrangementCategory(
              sizeDecision.inferredCategory,
              context.availableCategories,
            ) ?? inferredCategory,
        }
      : null;
  }
  return null;
};

const extractOpenAiText = (body: unknown) => {
  if (!body || typeof body !== "object") {
    return "";
  }
  const record = body as {
    output_text?: unknown;
    output?: Array<{
      content?: Array<{
        text?: unknown;
      }>;
    }>;
  };
  if (typeof record.output_text === "string") {
    return record.output_text;
  }
  return (
    record.output
      ?.flatMap((item) => item.content ?? [])
      .map((content) => {
        if (typeof content.text === "string") {
          return content.text;
        }
        if (
          content.text &&
          typeof content.text === "object" &&
          "value" in content.text &&
          typeof content.text.value === "string"
        ) {
          return content.text.value;
        }
        return "";
      })
      .join("\n") ?? ""
  );
};

const parseAiCategoryArrangementJson = (text: string, context: CategoryArrangementContext) => {
  const trimmed = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const parsed = JSON.parse(trimmed) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as {
      id?: unknown;
      gender?: unknown;
      confidence?: unknown;
      reason?: unknown;
      category?: unknown;
    };
    const gender = record.gender === "MEN" || record.gender === "WOMEN" ? record.gender : null;
    const confidence =
      typeof record.confidence === "number" && Number.isFinite(record.confidence)
        ? record.confidence
        : 0;
    if (
      typeof record.id !== "string" ||
      !gender ||
      confidence < CATEGORY_ARRANGEMENT_MIN_AI_CONFIDENCE
    ) {
      return [];
    }
    return [
      [
        record.id,
        {
          gender,
          confidence,
          reason: typeof record.reason === "string" ? record.reason : "ai",
          inferredCategory:
            typeof record.category === "string"
              ? resolveExistingArrangementCategory(record.category, context.availableCategories)
              : null,
        },
      ] as const,
    ];
  });
};

const resolveCategoryArrangementImageUrl = (value?: string | null) => {
  const normalized = normalizeProductImageUrl(value);
  if (!normalized) {
    return null;
  }
  if (normalized.startsWith("data:image/")) {
    return normalized.length <= CATEGORY_ARRANGEMENT_MAX_IMAGE_DATA_URL_LENGTH ? normalized : null;
  }
  if (normalized.startsWith("/uploads/imported-products/")) return normalized;
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? normalized : null;
  } catch {
    const baseUrl = process.env.NEXTAUTH_URL?.trim();
    if (!baseUrl || !normalized.startsWith("/uploads/")) {
      return null;
    }
    try {
      const resolved = new URL(normalized, baseUrl);
      return resolved.protocol === "https:" ? resolved.toString() : null;
    } catch {
      return null;
    }
  }
};

const imageUrlsForCategoryArrangement = (product: CategoryArrangementProduct) =>
  Array.from(
    new Set(
      [product.photoUrl, ...(product.images ?? []).map((image) => image.url)]
        .map(resolveCategoryArrangementImageUrl)
        .filter((value): value is string => Boolean(value)),
    ),
  ).slice(0, 1);

const buildCategoryArrangementEvidence = (
  products: CategoryArrangementProduct[],
  context: CategoryArrangementContext,
) =>
  products.map((product) => ({
    id: product.id,
    name: product.name,
    sku: product.sku ?? null,
    categories: normalizeProductCategoryNames([product.category, ...product.categories]),
    description: product.description?.slice(0, 360) ?? null,
    variants: (product.variants ?? []).slice(0, 12).map((variant) => ({
      name: variant.name,
      sku: variant.sku,
      attributes: stringifyArrangementValue(variant.attributes).slice(0, 24),
    })),
    suggestedCategory: inferProductCategoryLocally(product, context),
    imageCount: imageUrlsForCategoryArrangement(product).length,
  }));

const buildCategoryArrangementUserContent = async (
  products: CategoryArrangementProduct[],
  context: CategoryArrangementContext,
) => {
  const content: Array<
    | {
        type: "input_text";
        text: string;
      }
    | {
        type: "input_image";
        image_url: string;
        detail: "low";
      }
  > = [
    {
      type: "input_text",
      text: JSON.stringify({
        allowedOrdinaryCategories: context.availableCategories,
        products: buildCategoryArrangementEvidence(products, context),
      }),
    },
    {
      type: "input_text",
      text: 'JSON shape: [{"id":"product id","gender":"MEN|WOMEN|SKIP","category":"ordinary category in Russian or null","confidence":0.0-1.0,"reason":"short reason"}].',
    },
  ];

  for (const product of products) {
    const source = imageUrlsForCategoryArrangement(product)[0];
    const imageUrl = source?.startsWith("/uploads/")
      ? await prepareProductAiImage(source).catch(() => null)
      : source;
    if (!imageUrl) {
      continue;
    }
    content.push({
      type: "input_text",
      text: `Image for product ${product.id}`,
    });
    content.push({
      type: "input_image",
      image_url: imageUrl,
      detail: "low",
    });
  }

  return content;
};

const callCategoryArrangementAi = async (
  products: CategoryArrangementProduct[],
  context: CategoryArrangementContext,
) => {
  const config = resolveTextAiConfig("vision", CATEGORY_ARRANGEMENT_MODEL);
  if (!config || !products.length) {
    return new Map<string, CategoryArrangementDecision>();
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CATEGORY_ARRANGEMENT_OPENAI_TIMEOUT_MS);
  let response: Response;
  try {
    const requestBody: Record<string, unknown> = {
      model: CATEGORY_ARRANGEMENT_MODEL,
      max_output_tokens: 4000,
      input: [
        {
          role: "system",
          content: [
            {
              type: "input_text",
              text: "Classify retail apparel, footwear, and fashion accessories into MEN or WOMEN using all evidence: name, SKU, categories, description, variant names/SKUs/attributes, adult size ranges, and product images. Adult women's apparel sizes often include 34-46 and shoes 35-39; adult men's apparel often includes 48-64 and shoes 41-47. Decide from a clear image when text is weak. For the ordinary product category, choose only one exact value from allowedOrdinaryCategories. If no allowed category clearly fits, return category null. Return SKIP only for kids, clearly unisex items, non-fashion products, or genuinely ambiguous evidence. Never invent categories or extra hierarchy. Return only a JSON array.",
            },
          ],
        },
        {
          role: "user",
          content: await buildCategoryArrangementUserContent(products, context),
        },
      ],
    };
    if (/^(?:gpt-5|o[1-9]|o\d|o-mini|o-preview)/i.test(CATEGORY_ARRANGEMENT_MODEL)) {
      requestBody.reasoning = { effort: "minimal" };
    }

    response = await fetchAiResponse(config, requestBody, controller.signal, { feature: "catalog_category" });
  } catch {
    return new Map<string, CategoryArrangementDecision>();
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    return new Map<string, CategoryArrangementDecision>();
  }
  const body = await response.json().catch(() => null);
  const text = extractOpenAiText(body);
  if (!text) {
    return new Map<string, CategoryArrangementDecision>();
  }

  try {
    return new Map(parseAiCategoryArrangementJson(text, context));
  } catch {
    return new Map<string, CategoryArrangementDecision>();
  }
};

const resolveNextArrangedCategories = (
  currentCategories: string[],
  gender: CategoryArrangementGender,
  inferredCategory?: string | null,
) => {
  const currentNonGenderCategories = currentCategories.filter(
    (category) => !isGenderCategoryName(category),
  );
  const fallbackCategory = normalizeProductCategoryName(inferredCategory);
  return normalizeProductCategoryNames([
    categoryNameForGender(gender),
    ...(currentNonGenderCategories.length
      ? currentNonGenderCategories
      : fallbackCategory
        ? [fallbackCategory]
        : []),
  ]);
};

const formatGeneratedSku = (sequence: number) =>
  `${GENERATED_SKU_PREFIX}${String(sequence).padStart(GENERATED_SKU_PAD_LENGTH, "0")}`;

const resolveCreateSku = async (
  tx: Prisma.TransactionClient,
  input: { organizationId: string; requestedSku?: string | null },
) => {
  const requested = input.requestedSku?.trim();
  if (requested) {
    return requested;
  }

  const existingCount = await tx.product.count({
    where: { organizationId: input.organizationId },
  });

  const nextSequence = Math.max(existingCount, 0) + 1;
  for (let probe = 0; probe < GENERATED_SKU_MAX_PROBES; probe += 1) {
    const candidate = formatGeneratedSku(nextSequence + probe);
    const existing = await tx.product.findUnique({
      where: {
        organizationId_sku: {
          organizationId: input.organizationId,
          sku: candidate,
        },
      },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
  }

  throw new AppError("unexpectedError", "INTERNAL_SERVER_ERROR", 500);
};

export const suggestNextProductSku = async (organizationId: string) =>
  prisma.$transaction((tx) =>
    resolveCreateSku(tx, {
      organizationId,
    }),
  );

const isOrganizationSkuUniqueConstraintError = (error: unknown) => {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as { code?: string; meta?: { target?: unknown } };
  if (candidate.code !== "P2002") {
    return false;
  }

  const target = candidate.meta?.target;
  if (Array.isArray(target)) {
    return target.includes("organizationId") && target.includes("sku");
  }
  if (typeof target === "string") {
    return target.includes("organizationId") && target.includes("sku");
  }
  return false;
};

const upsertBaseProductCost = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    productId: string;
    avgCostKgs: number;
  },
) => {
  const existing = await tx.productCost.findUnique({
    where: {
      organizationId_productId_variantKey: {
        organizationId: input.organizationId,
        productId: input.productId,
        variantKey: "BASE",
      },
    },
    select: { id: true, costBasisQty: true },
  });

  if (existing) {
    await tx.productCost.update({
      where: { id: existing.id },
      data: {
        avgCostKgs: input.avgCostKgs,
        costBasisQty: Math.max(existing.costBasisQty, 1),
      },
    });
    return;
  }

  await tx.productCost.create({
    data: {
      organizationId: input.organizationId,
      productId: input.productId,
      variantKey: "BASE",
      avgCostKgs: input.avgCostKgs,
      costBasisQty: 1,
    },
  });
};

const upsertStoreVariantPrices = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    actorId: string;
    storeId?: string | null;
    productId: string;
    variants: Array<{ id: string; storePriceKgs?: number | null }>;
  },
) => {
  const variantsWithPrice = input.variants.filter(
    (variant) => variant.storePriceKgs !== undefined && variant.storePriceKgs !== null,
  );
  if (!variantsWithPrice.length) {
    return;
  }
  if (!input.storeId) {
    throw new AppError("storeRequired", "BAD_REQUEST", 400);
  }

  for (const variant of variantsWithPrice) {
    const priceKgs = variant.storePriceKgs ?? 0;
    if (!Number.isFinite(priceKgs) || priceKgs < 0) {
      throw new AppError("invalidInput", "BAD_REQUEST", 400);
    }

    await tx.storePrice.upsert({
      where: {
        organizationId_storeId_productId_variantKey: {
          organizationId: input.organizationId,
          storeId: input.storeId,
          productId: input.productId,
          variantKey: variant.id,
        },
      },
      create: {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: input.productId,
        variantKey: variant.id,
        priceKgs,
        updatedById: input.actorId,
      },
      update: {
        priceKgs,
        updatedById: input.actorId,
      },
    });
    await syncExistingRetailPrice(tx, {
      organizationId: input.organizationId,
      storeId: input.storeId,
      productId: input.productId,
      variantKey: variant.id,
      priceKgs,
      actorId: input.actorId,
    });
  }
};

const normalizeBarcodes = (barcodes?: string[]) => {
  if (!barcodes) {
    return [];
  }
  const cleaned = barcodes.map((value) => normalizeScanValue(value)).filter(Boolean);
  if (cleaned.some((value) => value.length < MIN_PRODUCT_BARCODE_LENGTH)) {
    throw new AppError("barcodeTooShort", "BAD_REQUEST", 400);
  }
  const unique = new Set(cleaned);
  if (unique.size !== cleaned.length) {
    throw new AppError("duplicateBarcode", "CONFLICT", 409);
  }
  return Array.from(unique);
};

const ensureBarcodesAvailable = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  barcodes: string[],
  excludeProductId?: string,
) => {
  if (!barcodes.length) {
    return;
  }
  const existing = await tx.productBarcode.findMany({
    where: {
      organizationId,
      value: { in: barcodes },
      ...(excludeProductId ? { productId: { not: excludeProductId } } : {}),
    },
    select: { value: true },
  });
  if (existing.length) {
    throw new AppError("barcodeExists", "CONFLICT", 409);
  }
};

const generateUniqueBarcodeValue = async (input: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  mode: BarcodeGenerationMode;
}) => {
  try {
    return await resolveUniqueGeneratedBarcode({
      organizationId: input.organizationId,
      mode: input.mode,
      isTaken: async (value) => {
        const existing = await input.tx.productBarcode.findUnique({
          where: {
            organizationId_value: {
              organizationId: input.organizationId,
              value,
            },
          },
          select: { id: true },
        });
        return Boolean(existing);
      },
    });
  } catch {
    throw new AppError("barcodeGenerationFailed", "INTERNAL_SERVER_ERROR", 500);
  }
};

const ensureSupplier = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  supplierId?: string,
) => {
  if (!supplierId) {
    return;
  }
  const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
  if (!supplier || supplier.organizationId !== organizationId) {
    throw new AppError("supplierNotFound", "NOT_FOUND", 404);
  }
};

const ensureUnit = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  baseUnitId: string,
) => {
  const unit = await tx.unit.findUnique({ where: { id: baseUnitId } });
  if (!unit || unit.organizationId !== organizationId) {
    throw new AppError("unitNotFound", "NOT_FOUND", 404);
  }
  return unit;
};

const ensureUnitByCode = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  code: string,
) =>
  tx.unit.upsert({
    where: { organizationId_code: { organizationId, code } },
    update: { labelRu: code, labelKg: code },
    create: {
      organizationId,
      code,
      labelRu: code,
      labelKg: code,
      quantityPrecision: defaultUnitPrecision(code),
    },
  });

const normalizeImportPhotoUrl = normalizeProductImageUrl;

const resolveRemoteImportPhotoUrl = async (
  value: string,
  organizationId: string | undefined,
  cache: Map<string, ResolveProductImageUrlResult>,
) => {
  if (!organizationId) {
    return value;
  }

  const resolved = await resolveProductImageUrl({
    value,
    organizationId,
    cache,
    fallbackToSource: false,
  });

  if (!resolved.url || !resolved.managed) {
    return value;
  }

  return resolved.url;
};

const normalizePacks = (packs?: CreateProductInput["packs"]) => {
  if (!packs) {
    return [];
  }
  const cleaned = packs
    .map((pack) => ({
      id: pack.id,
      packName: pack.packName.trim(),
      packBarcode: pack.packBarcode?.trim() || null,
      multiplierToBase: Math.trunc(pack.multiplierToBase),
      allowInPurchasing: pack.allowInPurchasing ?? true,
      allowInReceiving: pack.allowInReceiving ?? true,
    }))
    .filter((pack) => pack.packName.length > 0);

  const names = cleaned.map((pack) => pack.packName);
  if (new Set(names).size !== names.length) {
    throw new AppError("packNameDuplicate", "CONFLICT", 409);
  }

  const barcodes = cleaned.map((pack) => pack.packBarcode).filter(Boolean) as string[];
  if (new Set(barcodes).size !== barcodes.length) {
    throw new AppError("packBarcodeDuplicate", "CONFLICT", 409);
  }

  cleaned.forEach((pack) => {
    if (!Number.isFinite(pack.multiplierToBase) || pack.multiplierToBase <= 0) {
      throw new AppError("packMultiplierInvalid", "BAD_REQUEST", 400);
    }
  });

  return cleaned;
};

const normalizeBundleComponents = (components?: CreateProductInput["bundleComponents"]) => {
  if (!components) {
    return [];
  }
  const normalized = components
    .map((component) => ({
      componentProductId: component.componentProductId.trim(),
      componentVariantId: component.componentVariantId?.trim() || null,
      qty: component.qty,
    }))
    .filter((component) => component.componentProductId.length > 0);

  const keys = normalized.map(
    (component) => `${component.componentProductId}:${component.componentVariantId ?? "BASE"}`,
  );
  if (new Set(keys).size !== keys.length) {
    throw new AppError("bundleComponentDuplicate", "CONFLICT", 409);
  }
  for (const component of normalized) {
    if (!Number.isFinite(component.qty) || component.qty <= 0) {
      throw new AppError("bundleQtyPositive", "BAD_REQUEST", 400);
    }
  }
  return normalized;
};

const syncBundleComponents = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    productId: string;
    components?: CreateProductInput["bundleComponents"];
    mode: "replace" | "create-only";
  },
) => {
  const normalized = normalizeBundleComponents(input.components);
  if (!normalized.length) {
    if (input.mode === "replace") {
      await tx.productBundleComponent.deleteMany({ where: { bundleProductId: input.productId } });
    }
    return;
  }

  const componentProductIds = Array.from(
    new Set(normalized.map((component) => component.componentProductId)),
  );
  const products = await tx.product.findMany({
    where: {
      id: { in: componentProductIds },
      organizationId: input.organizationId,
      isDeleted: false,
    },
    select: { id: true, baseUnit: { select: { quantityPrecision: true } } },
  });
  const validIds = new Set(products.map((product) => product.id));
  const precisionByProduct = new Map(
    products.map((product) => [product.id, product.baseUnit.quantityPrecision]),
  );
  for (const component of normalized) {
    if (!validIds.has(component.componentProductId)) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }
    if (!isValidQuantity(component.qty, precisionByProduct.get(component.componentProductId) ?? 0)) {
      throw new AppError("invalidQuantity", "BAD_REQUEST", 400);
    }
    if (component.componentProductId === input.productId) {
      throw new AppError("bundleComponentInvalid", "BAD_REQUEST", 400);
    }
  }

  const componentVariantIds = normalized
    .map((component) => component.componentVariantId)
    .filter((value): value is string => Boolean(value));
  if (componentVariantIds.length) {
    const variants = await tx.productVariant.findMany({
      where: { id: { in: componentVariantIds }, isActive: true },
      select: { id: true, productId: true },
    });
    const variantMap = new Map(variants.map((variant) => [variant.id, variant]));
    for (const component of normalized) {
      if (!component.componentVariantId) {
        continue;
      }
      const variant = variantMap.get(component.componentVariantId);
      if (!variant || variant.productId !== component.componentProductId) {
        throw new AppError("variantNotFound", "NOT_FOUND", 404);
      }
    }
  }

  if (input.mode === "replace") {
    await tx.productBundleComponent.deleteMany({ where: { bundleProductId: input.productId } });
  }

  await tx.productBundleComponent.createMany({
    data: normalized.map((component) => ({
      organizationId: input.organizationId,
      bundleProductId: input.productId,
      componentProductId: component.componentProductId,
      componentVariantId: component.componentVariantId,
      qty: component.qty,
    })),
  });
};

type NormalizedImage = {
  id?: string;
  url: string;
  sourceUrl?: string;
  position: number;
};

const normalizeImages = (images?: CreateProductInput["images"]): NormalizedImage[] => {
  if (!images) {
    return [];
  }
  const cleaned = images
    .map((image, index) => ({
      id: image.id?.trim() || undefined,
      url: image.url.trim(),
      sourceUrl: image.url.trim(),
      position:
        typeof image.position === "number" && Number.isFinite(image.position)
          ? Math.trunc(image.position)
          : index,
    }))
    .filter((image) => image.url.length > 0)
    .sort((a, b) => a.position - b.position)
    .map((image, index) => ({ ...image, position: index }));
  return cleaned;
};

const withStableProductImageIds = (
  images: NormalizedImage[],
  options?: { preserveIds?: Set<string> },
) =>
  images.map((image) => ({
    ...image,
    id: image.id && options?.preserveIds?.has(image.id) ? image.id : randomUUID(),
  }));

const buildProductImageReferenceMap = (images: NormalizedImage[]) => {
  const byId = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const image of images) {
    if (!image.id) {
      continue;
    }
    byId.set(image.id, image.id);
    byUrl.set(image.url, image.id);
    if (image.sourceUrl) {
      byUrl.set(image.sourceUrl, image.id);
    }
  }
  return { byId, byUrl };
};

const resolveVariantImageId = (
  variant: { imageId?: string | null; imageUrl?: string | null },
  imageReferences: ReturnType<typeof buildProductImageReferenceMap>,
) => {
  const imageId = variant.imageId?.trim();
  if (imageId && imageReferences.byId.has(imageId)) {
    return imageId;
  }
  const imageUrl = variant.imageUrl?.trim();
  if (!imageUrl) {
    return null;
  }
  return imageReferences.byUrl.get(imageUrl) ?? null;
};

const ensurePackBarcodesAvailable = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  packBarcodes: string[],
  excludeProductId?: string,
) => {
  if (!packBarcodes.length) {
    return;
  }
  const [existingPacks, existingBarcodes] = await Promise.all([
    tx.productPack.findMany({
      where: {
        organizationId,
        packBarcode: { in: packBarcodes },
        ...(excludeProductId ? { productId: { not: excludeProductId } } : {}),
      },
      select: { packBarcode: true },
    }),
    tx.productBarcode.findMany({
      where: {
        organizationId,
        value: { in: packBarcodes },
        ...(excludeProductId ? { productId: { not: excludeProductId } } : {}),
      },
      select: { value: true },
    }),
  ]);
  if (existingPacks.length || existingBarcodes.length) {
    throw new AppError("packBarcodeExists", "CONFLICT", 409);
  }
};

const syncProductPacks = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
  packs?: CreateProductInput["packs"],
) => {
  if (!packs) {
    return;
  }
  const normalized = normalizePacks(packs);
  const packBarcodes = normalized.map((pack) => pack.packBarcode).filter(Boolean) as string[];
  await ensurePackBarcodesAvailable(tx, organizationId, packBarcodes, productId);

  await tx.productPack.deleteMany({ where: { productId } });
  if (!normalized.length) {
    return;
  }
  await tx.productPack.createMany({
    data: normalized.map((pack) => ({
      organizationId,
      productId,
      packName: pack.packName,
      packBarcode: pack.packBarcode,
      multiplierToBase: pack.multiplierToBase,
      allowInPurchasing: pack.allowInPurchasing ?? true,
      allowInReceiving: pack.allowInReceiving ?? true,
    })),
  });
};

type AttributeDefinitionRow = {
  key: string;
  type: AttributeType;
  required: boolean;
  optionsRu: Prisma.JsonValue | null;
  optionsKg: Prisma.JsonValue | null;
};

const loadAttributeDefinitions = async (tx: Prisma.TransactionClient, organizationId: string) =>
  tx.attributeDefinition.findMany({
    where: { organizationId, isActive: true },
    select: { key: true, type: true, required: true, optionsRu: true, optionsKg: true },
  });

const hasAttributeValue = (value: unknown, type: AttributeType) => {
  if (value === null || value === undefined) {
    return false;
  }
  if (type === "MULTI_SELECT") {
    return Array.isArray(value) && value.length > 0;
  }
  if (type === "NUMBER") {
    return Number.isFinite(typeof value === "number" ? value : Number(value));
  }
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return true;
};

const ensureRequiredAttributes = (
  variants: CreateProductInput["variants"],
  definitions: AttributeDefinitionRow[],
) => {
  if (!variants?.length) {
    return;
  }
  const required = definitions.filter((definition) => definition.required);
  if (!required.length) {
    return;
  }
  for (const variant of variants) {
    const attributes = variant.attributes ?? {};
    for (const definition of required) {
      if (!hasAttributeValue(attributes[definition.key], definition.type)) {
        throw new AppError("attributeRequired", "BAD_REQUEST", 400);
      }
    }
  }
};

const syncVariantAttributeValues = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    productId: string;
    variantId: string;
    attributes?: Record<string, unknown>;
  },
  definitionMap: Map<string, AttributeDefinitionRow>,
) => {
  const entries = Object.entries(input.attributes ?? {}).filter(([key, value]) => {
    if (!definitionMap.has(key)) {
      return false;
    }
    if (value === null || value === undefined) {
      return false;
    }
    if (typeof value === "string") {
      return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
      return value.length > 0;
    }
    return true;
  });

  if (!entries.length) {
    return;
  }

  await tx.variantAttributeValue.createMany({
    data: entries.map(([key, value]) => ({
      organizationId: input.organizationId,
      productId: input.productId,
      variantId: input.variantId,
      key,
      value: toJson(value),
    })),
    skipDuplicates: true,
  });
};

const createVariants = async (
  tx: Prisma.TransactionClient,
  productId: string,
  variants: CreateProductInput["variants"],
  organizationId: string,
  definitions: AttributeDefinitionRow[],
  imageReferences: ReturnType<typeof buildProductImageReferenceMap>,
) => {
  if (!variants?.length) {
    return [];
  }
  const definitionMap = new Map<string, AttributeDefinitionRow>(
    definitions.map((definition: AttributeDefinitionRow) => [definition.key, definition]),
  );
  return Promise.all(
    variants.map(async (variant) => {
      const created = await tx.productVariant.create({
        data: {
          productId,
          imageId: resolveVariantImageId(variant, imageReferences),
          name: variant.name ?? null,
          sku: variant.sku ?? null,
          attributes: toJson(variant.attributes ?? {}),
        },
      });

      await syncVariantAttributeValues(
        tx,
        {
          organizationId,
          productId,
          variantId: created.id,
          attributes: variant.attributes ?? {},
        },
        definitionMap,
      );

      return created;
    }),
  );
};

const ensureBaseSnapshots = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
  stores?: { id: string; allowNegativeStock: boolean }[],
) => {
  const resolvedStores =
    stores ??
    (await tx.store.findMany({
      where: { organizationId },
      select: { id: true, allowNegativeStock: true },
    }));

  if (!resolvedStores.length) {
    return;
  }

  await tx.inventorySnapshot.createMany({
    data: resolvedStores.map((store) => ({
      storeId: store.id,
      productId,
      variantKey: "BASE",
      onHand: 0,
      onOrder: 0,
      allowNegativeStock: store.allowNegativeStock,
    })),
    skipDuplicates: true,
  });
};

const ensureVariantSnapshots = async (
  tx: Prisma.TransactionClient,
  input: {
    store: { id: string; allowNegativeStock: boolean };
    productId: string;
    variants: Array<{ id: string }>;
  },
) => {
  if (!input.variants.length) {
    return;
  }

  await tx.inventorySnapshot.createMany({
    data: input.variants.map((variant) => ({
      storeId: input.store.id,
      productId: input.productId,
      variantId: variant.id,
      variantKey: variant.id,
      onHand: 0,
      onOrder: 0,
      allowNegativeStock: input.store.allowNegativeStock,
    })),
    skipDuplicates: true,
  });
};

const applyInitialVariantInventory = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    actorId: string;
    store?: { id: string; allowNegativeStock: boolean } | null;
    productId: string;
    variants?: Array<{ id: string; initialOnHand?: number | null }>;
  },
) => {
  const variantsWithStock =
    input.variants
      ?.map((variant) => ({
        id: variant.id,
        initialOnHand:
          variant.initialOnHand === undefined || variant.initialOnHand === null
            ? null
            : variant.initialOnHand,
      }))
      .filter((variant) => variant.initialOnHand !== null) ?? [];

  if (!variantsWithStock.length) {
    return;
  }
  if (!input.store) {
    throw new AppError("storeRequired", "BAD_REQUEST", 400);
  }
  if (variantsWithStock.some((variant) => (variant.initialOnHand ?? 0) < 0)) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }

  await ensureVariantSnapshots(tx, {
    store: input.store,
    productId: input.productId,
    variants: variantsWithStock,
  });

  for (const variant of variantsWithStock) {
    const initialOnHand = variant.initialOnHand ?? 0;
    if (initialOnHand <= 0) {
      continue;
    }
    await applyStockMovement(tx, {
      storeId: input.store.id,
      productId: input.productId,
      variantId: variant.id,
      qtyDelta: initialOnHand,
      type: StockMovementType.ADJUSTMENT,
      referenceType: "ProductVariant",
      referenceId: variant.id,
      note: "Initial variant stock",
      actorId: input.actorId,
      organizationId: input.organizationId,
    });
  }
};

const defaultReorderPolicy = {
  leadTimeDays: 7,
  reviewPeriodDays: 7,
  safetyStockDays: 3,
  minOrderQty: 0,
};

const applyInitialInventorySettings = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    actorId: string;
    requestId: string;
    store?: { id: string; allowNegativeStock: boolean } | null;
    productId: string;
    initialOnHand?: number | null;
    minStock?: number | null;
  },
) => {
  const hasInitialOnHand = input.initialOnHand !== undefined && input.initialOnHand !== null;
  const hasMinStock = input.minStock !== undefined && input.minStock !== null;
  if (!hasInitialOnHand && !hasMinStock) {
    return;
  }
  if (!input.store) {
    throw new AppError("storeRequired", "BAD_REQUEST", 400);
  }

  const initialOnHand = hasInitialOnHand ? (input.initialOnHand ?? 0) : undefined;
  const minStock = hasMinStock ? (input.minStock ?? 0) : undefined;
  if (
    (initialOnHand !== undefined && initialOnHand < 0) ||
    (minStock !== undefined && minStock < 0)
  ) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }

  if (initialOnHand && initialOnHand > 0) {
    await applyStockMovement(tx, {
      storeId: input.store.id,
      productId: input.productId,
      qtyDelta: initialOnHand,
      type: StockMovementType.ADJUSTMENT,
      referenceType: "Product",
      referenceId: input.productId,
      note: "Initial stock",
      actorId: input.actorId,
      organizationId: input.organizationId,
    });
  }

  if (minStock !== undefined) {
    const before = await tx.reorderPolicy.findUnique({
      where: { storeId_productId: { storeId: input.store.id, productId: input.productId } },
    });
    const policy = await tx.reorderPolicy.upsert({
      where: { storeId_productId: { storeId: input.store.id, productId: input.productId } },
      update: { minStock },
      create: {
        storeId: input.store.id,
        productId: input.productId,
        minStock,
        ...defaultReorderPolicy,
      },
    });
    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "REORDER_POLICY_UPDATE",
      entity: "ReorderPolicy",
      entityId: policy.id,
      before: before ? toJson(before) : null,
      after: toJson(policy),
      requestId: input.requestId,
    });
  }
};

const createInitialStoreAssignments = async (
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    actorId: string;
    productId: string;
    stores: { id: string }[];
    sourceStoreId?: string | null;
  },
) => {
  if (!input.stores.length) {
    return;
  }
  await tx.storeProduct.createMany({
    data: input.stores.map((store) => ({
      organizationId: input.organizationId,
      storeId: store.id,
      productId: input.productId,
      assignedById: input.actorId,
      isActive: true,
      isDirect: store.id === input.sourceStoreId,
      isHistorical: store.id !== input.sourceStoreId,
    })),
    skipDuplicates: true,
  });
};

const resolveProductCreateStores = async (
  client: PrismaClient | Prisma.TransactionClient,
  input: {
    organizationId: string;
    storeId?: string | null;
  },
) => {
  if (input.storeId) {
    return resolveProductCatalogStoresForStore(client, {
      organizationId: input.organizationId,
      storeId: input.storeId,
    });
  }

  const stores = await client.store.findMany({
    where: { organizationId: input.organizationId },
    select: { id: true, allowNegativeStock: true },
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  return stores.length === 1 ? stores : [];
};

const syncProductImages = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
  normalizedImages: NormalizedImage[],
) => {
  await tx.productImage.deleteMany({ where: { productId } });
  if (!normalizedImages.length) {
    return;
  }
  await tx.productImage.createMany({
    data: normalizedImages.map((image) => ({
      id: image.id,
      organizationId,
      productId,
      url: image.url,
      position: image.position,
    })),
  });
};

const resolveIncomingProductImages = async (input: {
  organizationId: string;
  productId?: string | null;
  photoUrl?: string | null;
  images?: CreateProductInput["images"];
}) => {
  const cache = new Map<string, ResolveProductImageUrlResult>();
  if (input.productId) {
    const existing = await prisma.product.findFirst({
      where: { id: input.productId, organizationId: input.organizationId },
      select: { photoUrl: true, images: { select: { url: true } } },
    });
    for (const value of [
      existing?.photoUrl,
      ...(existing?.images.map((image) => image.url) ?? []),
    ]) {
      const url = normalizeProductImageUrl(value);
      // Already saved remote photos must not be downloaded again on every edit.
      if (url && !url.startsWith("data:")) {
        cache.set(url, { url, managed: isManagedProductImageUrl(url) });
      }
    }
  }
  const normalizedImages = normalizeImages(input.images);
  const resolvedImages: NormalizedImage[] = [];

  for (const image of normalizedImages) {
    const resolved = await resolveProductImageUrl({
      value: image.url,
      organizationId: input.organizationId,
      productId: input.productId,
      cache,
    });
    if (!resolved.url) {
      continue;
    }
    resolvedImages.push({ ...image, sourceUrl: image.sourceUrl ?? image.url, url: resolved.url });
  }

  const explicitPhotoResolved =
    input.photoUrl !== undefined
      ? await resolveProductImageUrl({
          value: input.photoUrl,
          organizationId: input.organizationId,
          productId: input.productId,
          cache,
        })
      : undefined;

  const resolvedPhotoUrl =
    explicitPhotoResolved?.url ?? (resolvedImages.length ? resolvedImages[0].url : null);

  if (!resolvedImages.length && resolvedPhotoUrl) {
    resolvedImages.push({ id: undefined, url: resolvedPhotoUrl, position: 0 });
  }

  return {
    images: resolvedImages,
    photoUrl: resolvedPhotoUrl,
  };
};

export const createProduct = async (input: CreateProductInput) => {
  const productId = randomUUID();
  await assertWithinLimits({ organizationId: input.organizationId, kind: "products" });
  const resolvedMedia = await resolveIncomingProductImages({
    organizationId: input.organizationId,
    productId,
    photoUrl: input.photoUrl,
    images: input.images,
  });
  const normalizedBundleComponents = normalizeBundleComponents(input.bundleComponents);
  const resolvedBaseCost =
    input.avgCostKgs !== undefined && input.avgCostKgs !== null
      ? input.avgCostKgs
      : input.purchasePriceKgs !== undefined && input.purchasePriceKgs !== null
        ? input.purchasePriceKgs
        : undefined;

  const requestedSku = input.sku?.trim();
  const shouldGenerateSku = !requestedSku;

  const runCreateTransaction = async () => {
    const executeCreate = async (tx: Prisma.TransactionClient) => {
      const assignmentStores = await resolveProductCreateStores(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
      });
      const retailPriceKgs = input.requireRetailPrice
        ? await resolveProductFormRetailPrice(tx, {
            ...input,
            storeId:
              input.storeId ??
              (assignmentStores.length === 1 ? assignmentStores[0]?.id : undefined),
          })
        : input.retailPriceKgs;
      await ensureSupplier(tx, input.organizationId, input.supplierId);
      const baseUnit = await ensureUnit(tx, input.organizationId, input.baseUnitId);
      const attributeDefinitions = await loadAttributeDefinitions(tx, input.organizationId);
      ensureRequiredAttributes(input.variants, attributeDefinitions);
      const barcodes = normalizeBarcodes(input.barcodes);
      await applyArchivedBarcodeTransfers(tx, {
        ...input,
        targetProductId: productId,
        barcodes,
        transfers: input.barcodeTransfers,
      });
      await ensureBarcodesAvailable(tx, input.organizationId, barcodes);
      const normalizedPacks = normalizePacks(input.packs);
      const packBarcodes = normalizedPacks
        .map((pack) => pack.packBarcode)
        .filter(Boolean) as string[];
      await ensurePackBarcodesAvailable(tx, input.organizationId, packBarcodes);
      const normalizedImages = withStableProductImageIds(resolvedMedia.images);
      const imageReferences = buildProductImageReferenceMap(normalizedImages);
      const normalizedCategories = resolveNormalizedProductCategories({
        category: input.category,
        categories: input.categories,
      });
      for (const category of normalizedCategories) {
      await ensureProductCategory(tx, {
        organizationId: input.organizationId,
        name: category,
      });
    }
      if (input.isBundle && normalizedBundleComponents.length < 1) {
        throw new AppError("bundleEmpty", "BAD_REQUEST", 400);
      }
      if (input.isBundle) await assertFeatureCanBeConfigured(input.organizationId, "bundles", tx);

      const resolvedSku = await resolveCreateSku(tx, {
        organizationId: input.organizationId,
        requestedSku,
      });

      const product = await tx.product.create({
          data: {
            id: productId,
            organizationId: input.organizationId,
            sku: resolvedSku,
            name: input.name,
            category: resolvePrimaryProductCategory(normalizedCategories),
            categories: normalizedCategories,
            unit: baseUnit.code,
            baseUnitId: baseUnit.id,
            basePriceKgs: input.basePriceKgs ?? null,
            description: input.description ?? null,
            photoUrl: resolvedMedia.photoUrl,
            supplierId: input.supplierId,
            isBundle: Boolean(input.isBundle),
            barcodes: barcodes.length
              ? {
                  create: barcodes.map((value) => ({
                    organizationId: input.organizationId,
                    value,
                  })),
                }
              : undefined,
          },
        });

      if (normalizedPacks.length) {
          await tx.productPack.createMany({
            data: normalizedPacks.map((pack) => ({
              organizationId: input.organizationId,
              productId: product.id,
              packName: pack.packName,
              packBarcode: pack.packBarcode,
              multiplierToBase: pack.multiplierToBase,
              allowInPurchasing: pack.allowInPurchasing ?? true,
              allowInReceiving: pack.allowInReceiving ?? true,
            })),
          });
        }

      if (normalizedImages.length) {
          await tx.productImage.createMany({
            data: normalizedImages.map((image) => ({
              id: image.id,
              organizationId: input.organizationId,
              productId: product.id,
              url: image.url,
              position: image.position,
            })),
          });
        }

      const createdVariants = await createVariants(
          tx,
          product.id,
          input.variants,
          input.organizationId,
          attributeDefinitions,
          imageReferences,
        );
      if (normalizedBundleComponents.length) {
          await syncBundleComponents(tx, {
            organizationId: input.organizationId,
            productId: product.id,
            components: normalizedBundleComponents,
            mode: "create-only",
          });
        }
      await createInitialStoreAssignments(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          productId: product.id,
          stores: assignmentStores,
          sourceStoreId: input.storeId ?? (assignmentStores.length === 1 ? assignmentStores[0].id : null),
        });
      await ensureBaseSnapshots(tx, input.organizationId, product.id, assignmentStores);
      await applyInitialInventorySettings(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          requestId: input.requestId,
          store: assignmentStores[0] ?? null,
          productId: product.id,
          initialOnHand: input.initialOnHand,
          minStock: input.minStock,
        });
      await applyInitialVariantInventory(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          store: assignmentStores[0] ?? null,
          productId: product.id,
          variants: createdVariants.map((variant, index) => ({
            id: variant.id,
            initialOnHand: input.variants?.[index]?.initialOnHand,
          })),
        });
      await upsertStoreVariantPrices(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          storeId: assignmentStores[0]?.id ?? input.storeId,
          productId: product.id,
          variants: createdVariants.map((variant, index) => ({
            id: variant.id,
            storePriceKgs: input.variants?.[index]?.storePriceKgs,
          })),
        });
      await saveProductPriceTypes(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        requestId: input.requestId,
        storeId:
          input.storeId ?? (assignmentStores.length === 1 ? assignmentStores[0]?.id : undefined),
        productId: product.id,
        prices: [
            { retailPriceKgs, wholesalePriceKgs: input.wholesalePriceKgs },
            ...createdVariants.map((variant, index) => ({
              variantId: variant.id,
              retailPriceKgs: input.variants?.[index]?.retailPriceKgs,
              wholesalePriceKgs: input.variants?.[index]?.wholesalePriceKgs,
            })),
          ],
      });
      if (resolvedBaseCost !== undefined) {
          await upsertBaseProductCost(tx, {
            organizationId: input.organizationId,
            productId: product.id,
            avgCostKgs: resolvedBaseCost,
          });
        }

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_CREATE",
        entity: "Product",
        entityId: product.id,
        before: null,
        after: toJson(product),
        requestId: input.requestId,
      });

      return {
        response: { productId: product.id },
        responseStatus: 201,
        resource: { type: "Product", id: product.id },
      };
    };
    const operation = await runOperationRequest(
      {
        organizationId: input.organizationId,
        storeId: input.storeId ?? null,
        scope: "products.create",
        principal: {
          type: OperationRequestPrincipalType.AUTHENTICATED_USER,
          id: input.actorId,
        },
        idempotencyKey: input.idempotencyKey ?? input.requestId,
        payload: {
          version: "products.create.v1",
          value: toJson({
            sku: input.sku ?? null,
            name: input.name,
            storeId: input.storeId ?? null,
            category: input.category ?? null,
            categories: input.categories ?? [],
            baseUnitId: input.baseUnitId,
            basePriceKgs: input.basePriceKgs ?? null,
            purchasePriceKgs: input.purchasePriceKgs ?? null,
            avgCostKgs: input.avgCostKgs ?? null,
            initialOnHand: input.initialOnHand ?? null,
            minStock: input.minStock ?? null,
            description: input.description ?? null,
            photoUrl: input.photoUrl ?? null,
            images: input.images ?? [],
            supplierId: input.supplierId ?? null,
            barcodes: input.barcodes ?? [],
            ...(input.barcodeTransfers?.length ? { barcodeTransfers: input.barcodeTransfers } : {}),
            packs: input.packs ?? [],
            variants: input.variants ?? [],
            isBundle: input.isBundle ?? false,
            bundleComponents: input.bundleComponents ?? [],
          }),
        },
        allowedResponsePaths: ["productId"],
        transactionOptions: {
          maxWait: 10_000,
          timeout: PRODUCT_CREATE_TRANSACTION_TIMEOUT_MS,
        },
        classifyFailure: (error) =>
          classifyDatabaseOperationFailure(error, "productsCreateFailed"),
      },
      executeCreate,
    );
    const product = await prisma.product.findFirst({
      where: { id: operation.response.productId, organizationId: input.organizationId },
    });
    if (!product) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }
    return { product, replayed: operation.replayed };
  };

  const recordFirstProductCreated = async (productIdForEvent: string) => {
    try {
      await recordFirstEvent({
        organizationId: input.organizationId,
        actorId: input.actorId,
        type: "first_product_created",
        metadata: { productId: productIdForEvent },
      });
    } catch (error) {
      getLogger(input.requestId).warn(
        { err: error, productId: productIdForEvent },
        "failed to record first product event",
      );
    }
  };

  if (!shouldGenerateSku) {
      const { product, replayed } = await runCreateTransaction();
      await publishAssortmentChange(input.organizationId);
      if (!replayed) {
        await recordFirstProductCreated(product.id);
      }
      return product;
    }

  for (let attempt = 0; attempt < GENERATED_SKU_MAX_RETRIES; attempt += 1) {
    try {
      const { product, replayed } = await runCreateTransaction();
      await publishAssortmentChange(input.organizationId);
      if (!replayed) {
        await recordFirstProductCreated(product.id);
      }
      return product;
    } catch (error) {
      if (
        !isOrganizationSkuUniqueConstraintError(error) ||
        attempt === GENERATED_SKU_MAX_RETRIES - 1
      ) {
        throw error;
      }
    }
  }

  throw new AppError("unexpectedError", "INTERNAL_SERVER_ERROR", 500);
};

export const assignExistingProductsToStore = async (input: AssignExistingProductsToStoreInput) => {
  await assertFeatureEnabled({ organizationId: input.organizationId, feature: "assortments" });
  const productIds = Array.from(
    new Set(input.productIds.map((value) => value.trim()).filter(Boolean)),
  );
  if (!productIds.length) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }

  return prisma
    .$transaction(async (tx) => {
      const [store, products] = await Promise.all([
      tx.store.findFirst({
        where: { id: input.storeId, organizationId: input.organizationId },
        select: { id: true, allowNegativeStock: true, catalogSourcesConfigured: true },
      }),
      tx.product.findMany({
        where: {
          id: { in: productIds },
          organizationId: input.organizationId,
          isDeleted: false,
        },
        select: { id: true },
      }),
    ]);

      if (!store) {
        throw new AppError("storeNotFound", "NOT_FOUND", 404);
      }

      const ownedProductIds = products.map((product) => product.id);
      if (!ownedProductIds.length) {
        throw new AppError("productNotFound", "NOT_FOUND", 404);
      }

      const existingAssignments = await tx.storeProduct.findMany({
      where: {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: { in: ownedProductIds },
      },
      select: { productId: true, isActive: true, isDirect: true },
    });
      if (
        store.catalogSourcesConfigured &&
        existingAssignments.some((a) => !a.isActive && !a.isDirect)
      ) {
        throw new AppError("assortmentUseSourceEditor", "CONFLICT", 409);
      }
      const activeIds = new Set(
      existingAssignments
        .filter((assignment) => assignment.isActive)
        .map((assignment) => assignment.productId),
    );
      const inactiveIds = new Set(
      existingAssignments
        .filter((assignment) => !assignment.isActive)
        .map((assignment) => assignment.productId),
    );
      const existingIds = new Set(existingAssignments.map((assignment) => assignment.productId));
      const createIds = ownedProductIds.filter((productId) => !existingIds.has(productId));
      const reactivateIds = ownedProductIds.filter((productId) => inactiveIds.has(productId));

      const [created, reactivated] = await Promise.all([
      createIds.length
        ? tx.storeProduct.createMany({
            data: createIds.map((productId) => ({
              organizationId: input.organizationId,
              storeId: input.storeId,
              productId,
              assignedById: input.actorId,
              isActive: true,
              isDirect: true,
              isHistorical: false,
            })),
            skipDuplicates: true,
          })
        : Promise.resolve({ count: 0 }),
      reactivateIds.length
        ? tx.storeProduct.updateMany({
            where: {
              organizationId: input.organizationId,
              storeId: input.storeId,
              productId: { in: reactivateIds },
            },
            data: {
              isActive: true,
              assignedById: input.actorId,
            },
          })
        : Promise.resolve({ count: 0 }),
    ]);

      const assignedCount = created.count + reactivated.count;
      if (assignedCount > 0) {
      for (const productId of [...createIds, ...reactivateIds]) {
        await ensureBaseSnapshots(tx, input.organizationId, productId, [store]);
      }
    }
      const result = {
      requestedCount: productIds.length,
      eligibleCount: ownedProductIds.length,
      assignedCount,
      skippedCount: activeIds.size,
      missingCount: Math.max(0, productIds.length - ownedProductIds.length),
    };

      await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_STORE_ASSIGN",
      entity: "StoreProduct",
      entityId: input.storeId,
      before: null,
      after: toJson({
        storeId: input.storeId,
        productIds: ownedProductIds,
        ...result,
      }),
      requestId: input.requestId,
    });

      return result;
    })
    .then(async (result) => {
      await publishAssortmentChange(input.organizationId);
      return result;
    });
};

export type UpdateProductInput = ProductPriceTypeValues & {
  expectedUpdatedAt?: string;
  expectedStorePriceVersion?: string;
  requireRetailPrice?: boolean;
  productId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  storeId?: string | null;
  sku: string;
  name: string;
  category?: string | null;
  categories?: string[] | null;
  baseUnitId: string;
  basePriceKgs?: number | null;
  storePriceKgs?: number;
  purchasePriceKgs?: number | null;
  avgCostKgs?: number | null;
  minStock?: number | null;
  description?: string | null;
  photoUrl?: string | null;
  images?: CreateProductInput["images"];
  supplierId?: string | null;
  barcodes?: string[];
  barcodeTransfers?: ProductBarcodeTransfer[];
  packs?: CreateProductInput["packs"];
  variants?: {
    id?: string;
    imageId?: string | null;
    imageUrl?: string | null;
    name?: string | null;
    sku?: string | null;
    attributes?: Record<string, unknown>;
    storePriceKgs?: number | null;
    retailPriceKgs?: number | null;
    wholesalePriceKgs?: number | null;
  }[];
  isBundle?: boolean;
  bundleComponents?: CreateProductInput["bundleComponents"];
};

type ProductStorePriceEdit = ProductPriceTypeValues & {
  storePriceKgs?: number | null;
  variantId?: string;
};

const warehousePriceEditField = (price: ProductStorePriceEdit): WarehousePriceEditField | null => {
  const retail = price.storePriceKgs != null || price.retailPriceKgs !== undefined;
  const wholesale = price.wholesalePriceKgs !== undefined;
  return retail || wholesale
    ? { variantKey: price.variantId ?? "BASE", retail: retail || undefined, wholesale: wholesale || undefined }
    : null;
};

export const updateProduct = async (input: UpdateProductInput) => {
  const resolvedMedia = await resolveIncomingProductImages({
    organizationId: input.organizationId,
    productId: input.productId,
    photoUrl: input.photoUrl,
    images: input.images,
  });
  const normalizedBundleComponents =
    input.bundleComponents !== undefined
      ? normalizeBundleComponents(input.bundleComponents)
      : undefined;
  const resolvedBaseCost =
    input.avgCostKgs !== undefined && input.avgCostKgs !== null
      ? input.avgCostKgs
      : input.purchasePriceKgs !== undefined && input.purchasePriceKgs !== null
        ? input.purchasePriceKgs
        : undefined;
  const hasStorePriceEdits = Boolean(input.storeId && (
    warehousePriceEditField(input) || input.variants?.some(warehousePriceEditField)
  ));
  const guarded = input.expectedUpdatedAt || input.expectedStorePriceVersion || hasStorePriceEdits;

  return prisma
    .$transaction(
      async (tx) => {
        const warehouseEdit = input.storeId && hasStorePriceEdits
          ? await prepareWarehousePriceEdit(tx, {
              organizationId: input.organizationId,
              storeId: input.storeId,
              productId: input.productId,
            })
          : null;
        await assertBaamReviewedVersion(tx, "Product", input.productId);
        if (input.expectedUpdatedAt) {
      await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id"=${input.productId} AND "organizationId"=${input.organizationId} FOR UPDATE`;
    }
        // Serialize a unit correction with inventory movements, then read the current unit.
        await tx.$queryRaw`
      SELECT "id" FROM "Product"
      WHERE "id" = ${input.productId} AND "organizationId" = ${input.organizationId}
        AND "baseUnitId" <> ${input.baseUnitId}
      FOR UPDATE
    `;
        const before = await tx.product.findUnique({ where: { id: input.productId } });
        if (!before || before.organizationId !== input.organizationId) {
          throw new AppError("productNotFound", "NOT_FOUND", 404);
        }
        if (input.expectedUpdatedAt && before.updatedAt.toISOString() !== input.expectedUpdatedAt)
          throw new AppError("productChangedElsewhere", "CONFLICT", 409);
        if (
          input.expectedStorePriceVersion &&
          (!input.storeId ||
            input.expectedStorePriceVersion !==
              (await readProductPriceVersion(
                tx,
                input.organizationId,
                input.storeId,
                input.productId,
              )))
        )
          throw new AppError("productChangedElsewhere", "CONFLICT", 409);

        const validatedRetailPriceKgs = input.requireRetailPrice
          ? await resolveProductFormRetailPrice(tx, input)
          : input.retailPriceKgs;
        // Validation may read the current shared price. A metadata-only save must
        // not turn that fallback into an individual store price.
        const retailPriceKgs =
          input.retailPriceKgs !== undefined || input.storePriceKgs !== undefined
            ? validatedRetailPriceKgs
            : undefined;

        const selectedStore = input.storeId
      ? await tx.store.findFirst({
          where: { id: input.storeId, organizationId: input.organizationId },
          select: { id: true, allowNegativeStock: true },
        })
      : null;

        await ensureSupplier(tx, input.organizationId, input.supplierId ?? undefined);
        const baseUnit = await ensureUnit(tx, input.organizationId, input.baseUnitId);
        const attributeDefinitions = await loadAttributeDefinitions(tx, input.organizationId);
        ensureRequiredAttributes(input.variants, attributeDefinitions);
        const barcodes = normalizeBarcodes(input.barcodes);
        await applyArchivedBarcodeTransfers(tx, {
          ...input,
          targetProductId: input.productId,
          barcodes,
          transfers: input.barcodeTransfers,
        });
        await ensureBarcodesAvailable(tx, input.organizationId, barcodes, input.productId);
        if (before.baseUnitId !== baseUnit.id) {
          if (
            await tx.priceBookEntry.count({
              where: { organizationId: input.organizationId, productId: input.productId },
            })
          ) {
            throw new AppError("priceBookUnitConflict", "CONFLICT", 409);
          }
          const previousUnit = await ensureUnit(tx, input.organizationId, before.baseUnitId);
          if (baseUnit.quantityPrecision < previousUnit.quantityPrecision) {
        await assertProductUnitPrecision(tx, input.productId, baseUnit.quantityPrecision);
      }
        }

        const existingImages = await tx.productImage.findMany({
      where: { productId: input.productId },
      select: { id: true, url: true, position: true },
      orderBy: { position: "asc" },
    });
        const existingImageIds = new Set(existingImages.map((image) => image.id));
        const normalizedImages = input.images
          ? withStableProductImageIds(resolvedMedia.images, { preserveIds: existingImageIds })
          : undefined;
        const imageReferences = buildProductImageReferenceMap(
      normalizedImages ??
        existingImages.map((image) => ({
          id: image.id,
          url: image.url,
          sourceUrl: image.url,
          position: image.position,
        })),
    );
        const normalizedCategories = resolveNormalizedProductCategories({
          category: input.category,
          categories: input.categories,
        });
        for (const category of normalizedCategories) {
      await ensureProductCategory(tx, {
        organizationId: input.organizationId,
        name: category,
      });
    }
        const nextIsBundle = input.isBundle ?? before.isBundle;
        if (nextIsBundle && (!before.isBundle || normalizedBundleComponents !== undefined))
          await assertFeatureCanBeConfigured(input.organizationId, "bundles", tx);
        if (
      nextIsBundle &&
      !before.isBundle &&
      normalizedBundleComponents !== undefined &&
      normalizedBundleComponents.length < 1
    ) {
      throw new AppError("bundleEmpty", "BAD_REQUEST", 400);
    }
        const product = await tx.product.update({
      where: { id: input.productId },
      data: {
        sku: input.sku,
        name: input.name,
        category: resolvePrimaryProductCategory(normalizedCategories),
        categories: normalizedCategories,
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
        basePriceKgs: input.basePriceKgs,
        description: input.description ?? null,
        photoUrl:
          resolvedMedia.photoUrl ?? (normalizedImages?.length ? normalizedImages[0].url : null),
        supplierId: input.supplierId ?? null,
        isBundle: nextIsBundle,
      },
    });

        if (input.storePriceKgs !== undefined) {
          if (!selectedStore) throw new AppError("storeRequired", "BAD_REQUEST", 400);
          const assignment = await tx.storeProduct.findUnique({
            where: { storeId_productId: { storeId: selectedStore.id, productId: input.productId } },
          });
          if (!assignment?.isActive) throw new AppError("productNotFound", "NOT_FOUND", 404);
          await upsertStoreVariantPrices(tx, {
            organizationId: input.organizationId,
            actorId: input.actorId,
            storeId: selectedStore.id,
            productId: input.productId,
            variants: [{ id: "BASE", storePriceKgs: input.storePriceKgs }],
          });
        }

        await tx.productBarcode.deleteMany({ where: { productId: input.productId } });
        if (barcodes.length) {
      await tx.productBarcode.createMany({
        data: barcodes.map((value) => ({
          organizationId: input.organizationId,
          productId: input.productId,
          value,
        })),
      });
    }

        await syncProductPacks(tx, input.organizationId, input.productId, input.packs);
        if (normalizedImages) {
          await syncProductImages(tx, input.organizationId, input.productId, normalizedImages);
        }

        const additionalPrices: ProductStorePriceEdit[] = [
          { storePriceKgs: input.storePriceKgs, retailPriceKgs, wholesalePriceKgs: input.wholesalePriceKgs },
        ];
        if (input.variants) {
          const incomingIds = new Set(
            input.variants.map((variant) => variant.id).filter(Boolean) as string[],
          );
          const existingVariants = await tx.productVariant.findMany({
        where: { productId: input.productId, isActive: true },
        select: { id: true },
      });
          const removedIds = existingVariants
            .map((variant) => variant.id)
            .filter((id) => !incomingIds.has(id));

          if (removedIds.length) {
        const [movementCount, snapshotCount, lineCount] = await Promise.all([
          tx.stockMovement.count({ where: { variantId: { in: removedIds } } }),
          tx.inventorySnapshot.count({
            where: {
              variantId: { in: removedIds },
              OR: [{ onHand: { not: 0 } }, { onOrder: { not: 0 } }],
            },
          }),
          tx.purchaseOrderLine.count({ where: { variantId: { in: removedIds } } }),
        ]);

        if (movementCount > 0 || snapshotCount > 0 || lineCount > 0) {
          throw new AppError("variantInUse", "CONFLICT", 409);
        }

        await tx.productVariant.updateMany({
          where: { id: { in: removedIds } },
          data: { isActive: false },
        });
        await tx.variantAttributeValue.deleteMany({
          where: { variantId: { in: removedIds } },
        });
      }

          const definitionMap = new Map<string, AttributeDefinitionRow>(
      attributeDefinitions.map((definition: AttributeDefinitionRow) => [
        definition.key,
        definition,
      ]),
    );
          const variantPriceInputs: Array<{ id: string; storePriceKgs?: number | null }> = [];
          for (const variant of input.variants) {
            if (variant.id) {
              const updateResult = await tx.productVariant.updateMany({
            where: { id: variant.id, productId: input.productId },
            data: {
              imageId: resolveVariantImageId(variant, imageReferences),
              name: variant.name ?? null,
              sku: variant.sku ?? null,
              attributes: toJson(variant.attributes ?? {}),
              isActive: true,
            },
          });
              if (updateResult.count < 1) {
                continue;
              }
              await tx.variantAttributeValue.deleteMany({
                where: { variantId: variant.id },
              });
              await syncVariantAttributeValues(
            tx,
            {
              organizationId: input.organizationId,
              productId: input.productId,
              variantId: variant.id,
              attributes: variant.attributes ?? {},
            },
            definitionMap,
          );
              additionalPrices.push({
                variantId: variant.id,
                storePriceKgs: variant.storePriceKgs,
                retailPriceKgs: variant.retailPriceKgs,
                wholesalePriceKgs: variant.wholesalePriceKgs,
              });
              variantPriceInputs.push({ id: variant.id, storePriceKgs: variant.storePriceKgs });
            } else {
              const createdVariant = await tx.productVariant.create({
            data: {
              productId: input.productId,
              imageId: resolveVariantImageId(variant, imageReferences),
              name: variant.name ?? null,
              sku: variant.sku ?? null,
              attributes: toJson(variant.attributes ?? {}),
            },
          });
              await syncVariantAttributeValues(
            tx,
            {
              organizationId: input.organizationId,
              productId: input.productId,
              variantId: createdVariant.id,
              attributes: variant.attributes ?? {},
            },
            definitionMap,
          );
              additionalPrices.push({
                variantId: createdVariant.id,
                storePriceKgs: variant.storePriceKgs,
                retailPriceKgs: variant.retailPriceKgs,
                wholesalePriceKgs: variant.wholesalePriceKgs,
              });
              variantPriceInputs.push({
                id: createdVariant.id,
                storePriceKgs: variant.storePriceKgs,
              });
            }
          }
          await upsertStoreVariantPrices(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        storeId: input.storeId,
        productId: input.productId,
        variants: variantPriceInputs,
      });
        }

        await saveProductPriceTypes(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          requestId: input.requestId,
          storeId: input.storeId,
          productId: input.productId,
          prices: additionalPrices,
        });
        const updatedStoreIds = warehouseEdit
          ? await finishWarehousePriceEdit(tx, warehouseEdit, {
              actorId: input.actorId,
              requestId: input.requestId,
              fields: additionalPrices
                .map(warehousePriceEditField)
                .filter((field): field is WarehousePriceEditField => field !== null),
            })
          : [];

        if (!nextIsBundle) {
          await tx.productBundleComponent.deleteMany({
            where: { bundleProductId: input.productId },
          });
        } else if (normalizedBundleComponents !== undefined) {
      if (normalizedBundleComponents.length < 1) {
        throw new AppError("bundleEmpty", "BAD_REQUEST", 400);
      }
      await syncBundleComponents(tx, {
        organizationId: input.organizationId,
        productId: input.productId,
        components: normalizedBundleComponents,
        mode: "replace",
      });
    }

        if (resolvedBaseCost !== undefined) {
      await upsertBaseProductCost(tx, {
        organizationId: input.organizationId,
        productId: input.productId,
        avgCostKgs: resolvedBaseCost,
      });
    }

        if (input.minStock !== undefined && input.minStock !== null) {
      await applyInitialInventorySettings(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        requestId: input.requestId,
        store: selectedStore,
        productId: input.productId,
        minStock: input.minStock,
      });
    }

        await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_UPDATE",
      entity: "Product",
      entityId: product.id,
      before: toJson(before),
      after: toJson(product),
      requestId: input.requestId,
    });

        return { product, updatedStoreIds };
      },
      guarded
        ? { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 }
        : undefined,
    )
    .catch((error) => {
      if (
        guarded &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" ||
          (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))))
      )
        throw new AppError("productChangedElsewhere", "CONFLICT", 409);
      throw error;
    })
    .then(async ({ product, updatedStoreIds }) => {
      await Promise.all([
        publishProductChange(input.organizationId, product.id),
        publishWarehousePriceUpdates(input.organizationId, updatedStoreIds),
      ]);
      return product;
    });
};

// Shared assortment managers may maintain photos without editing source prices or details.
export const updateProductImages = async (input: {
  expectedUpdatedAt?: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  productId: string;
  images: NonNullable<CreateProductInput["images"]>;
  variants?: Array<{ id?: string; imageId?: string | null; imageUrl?: string | null }>;
}) => {
  const media = await resolveIncomingProductImages(input);
  return prisma
    .$transaction(
      async (tx) => {
        await assertBaamReviewedVersion(tx, "Product", input.productId);
        if (input.expectedUpdatedAt)
      await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id"=${input.productId} AND "organizationId"=${input.organizationId} FOR UPDATE`;
        const before = await tx.product.findFirst({
      where: { id: input.productId, organizationId: input.organizationId, isDeleted: false },
      include: { images: true, variants: { where: { isActive: true } } },
    });
        if (!before) throw new AppError("productNotFound", "NOT_FOUND", 404);
        if (input.expectedUpdatedAt && before.updatedAt.toISOString() !== input.expectedUpdatedAt)
          throw new AppError("productChangedElsewhere", "CONFLICT", 409);
        const images = withStableProductImageIds(media.images, {
          preserveIds: new Set(before.images.map((image) => image.id)),
        });
        const references = buildProductImageReferenceMap(images);
        const variants = input.variants ?? before.variants;
        if (variants.some((variant) => !before.variants.some((row) => row.id === variant.id))) {
          throw new AppError("variantNotFound", "NOT_FOUND", 404);
        }
        await syncProductImages(tx, input.organizationId, input.productId, images);
        for (const variant of variants) {
      await tx.productVariant.update({
        where: { id: variant.id! },
        data: { imageId: resolveVariantImageId(variant, references) },
      });
    }
        const product = await tx.product.update({
          where: { id: input.productId },
          data: { photoUrl: images[0]?.url ?? null },
        });
        await writeAuditLog(tx, {
          organizationId: input.organizationId,
          actorId: input.actorId,
          requestId: input.requestId,
          action: "PRODUCT_UPDATE",
          entity: "Product",
          entityId: product.id,
          before: toJson({ photoUrl: before.photoUrl, images: before.images }),
          after: toJson({ photoUrl: product.photoUrl, images }),
        });
        return product;
      },
      input.expectedUpdatedAt
        ? { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 }
        : undefined,
    )
    .catch((error) => {
      if (
        input.expectedUpdatedAt &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" ||
          (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))))
      )
        throw new AppError("productChangedElsewhere", "CONFLICT", 409);
      throw error;
    })
    .then(async (product) => {
      await publishProductChange(input.organizationId, product.id);
      return product;
    });
};

export const duplicateProduct = async (input: {
  idempotencyKey?: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  productId: string;
  name?: string | null;
  sku?: string | null;
  status?: "ACTIVE" | "ARCHIVED";
  copyImages?: boolean;
  copyInventory?: boolean;
  copyDescription?: boolean;
  copyCategory?: boolean;
  copyOtherDetails?: boolean;
  copyPrice?: boolean;
  copyCost?: boolean;
  copyVariants?: boolean;
  copyCharacteristics?: boolean;
  copySku?: boolean;
  storeId?: string | null;
}) => {
  const executeDuplicate = async (tx: Prisma.TransactionClient) => {
    await assertWithinLimits({ organizationId: input.organizationId, kind: "products", db: tx });

    const source = await tx.product.findUnique({
      where: { id: input.productId },
      include: {
        packs: true,
        barcodes: { select: { value: true } },
        images: true,
        complianceFlags: true,
        variants: {
          where: { isActive: true },
          select: {
            id: true,
            imageId: true,
            name: true,
            sku: true,
            attributes: true,
          },
        },
        storeProducts: {
          where: { isActive: true },
          select: {
            store: {
              select: {
                id: true,
                allowNegativeStock: true,
                directedAssortment: true,
              },
            },
          },
        },
        storePrices: {
          select: {
            storeId: true,
            variantId: true,
            variantKey: true,
            priceKgs: true,
          },
        },
        productCosts: {
          select: {
            variantId: true,
            variantKey: true,
            avgCostKgs: true,
            costBasisQty: true,
          },
        },
        inventorySnapshots: {
          select: {
            storeId: true,
            variantId: true,
            variantKey: true,
            onHand: true,
          },
        },
        reorderPolicies: {
          select: {
            storeId: true,
            minStock: true,
            leadTimeDays: true,
            reviewPeriodDays: true,
            safetyStockDays: true,
            minOrderQty: true,
          },
        },
        bundleComponents: {
          select: {
            componentProductId: true,
            componentVariantId: true,
            qty: true,
          },
        },
      },
    });

    if (!source || source.organizationId !== input.organizationId) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }

    const copyImages = input.copyImages ?? true;
    const copyInventory = input.copyInventory ?? false;
    const copyMinimumStock = input.copyInventory === undefined ? true : copyInventory;
    const copyDescription = input.copyDescription ?? true;
    const copyCategory = input.copyCategory ?? true;
    const copyOtherDetails = input.copyOtherDetails ?? true;
    const copyPrice = input.copyPrice ?? true;
    const copyCost = input.copyCost ?? false;
    const copyVariants = input.copyVariants ?? true;
    const copyCharacteristics = input.copyCharacteristics ?? true;
    if (copyInventory && !copyVariants && source.variants.length) {
      throw new AppError("duplicateInventoryRequiresVariants", "BAD_REQUEST", 400);
    }

    const requestedStoreId = input.storeId?.trim() || null;
    if (!requestedStoreId && source.storeProducts.some((row) => row.store.directedAssortment)) {
      throw new AppError("storeRequired", "BAD_REQUEST", 400);
    }
    const assignmentStores = requestedStoreId
      ? await resolveProductCatalogStoresForStore(tx, {
          organizationId: input.organizationId,
          storeId: requestedStoreId,
        })
      : source.storeProducts.map((row) => row.store);

    const nextSku = await resolveCreateSku(tx, {
      organizationId: input.organizationId,
      requestedSku: input.sku,
    });
    const duplicateName = input.name?.trim() || source.name;

    const duplicate = await tx.product.create({
      data: {
        organizationId: input.organizationId,
        supplierId: copyOtherDetails ? source.supplierId : null,
        sku: nextSku,
        name: duplicateName,
        category: copyCategory ? source.category : null,
        categories: copyCategory
          ? source.categories.length
            ? source.categories
            : source.category
              ? [source.category]
              : []
          : [],
        unit: source.unit,
        baseUnitId: source.baseUnitId,
        basePriceKgs: copyPrice ? source.basePriceKgs : null,
        description: copyDescription ? source.description : null,
        photoUrl: copyImages ? source.photoUrl : null,
        isDeleted: input.status === "ARCHIVED",
        isBundle: copyOtherDetails ? source.isBundle : false,
      },
    });

    const copiedImageIdBySourceId = new Map<string, string>();
    if (copyImages && source.images.length) {
      const copiedImages = source.images.map((image) => {
        const nextId = randomUUID();
        copiedImageIdBySourceId.set(image.id, nextId);
        return {
          id: nextId,
          organizationId: input.organizationId,
          productId: duplicate.id,
          url: image.url,
          position: image.position,
          isAiGenerated: image.isAiGenerated,
        };
      });
      await tx.productImage.createMany({
        data: copiedImages,
      });
    }

    if (copyOtherDetails && source.packs.length) {
      await tx.productPack.createMany({
        data: source.packs.map((pack) => ({
          organizationId: input.organizationId,
          productId: duplicate.id,
          packName: pack.packName,
          packBarcode: null,
          multiplierToBase: pack.multiplierToBase,
          allowInPurchasing: pack.allowInPurchasing,
          allowInReceiving: pack.allowInReceiving,
        })),
      });
    }

    const attributeDefinitions = await loadAttributeDefinitions(tx, input.organizationId);
    const copiedVariants =
      copyVariants && source.variants.length
        ? await createVariants(
            tx,
            duplicate.id,
            source.variants.map((variant, index) => ({
              imageId: copyImages ? copiedImageIdBySourceId.get(variant.imageId ?? "") : null,
              name: variant.name,
              sku: `${nextSku}-${String(index + 1).padStart(2, "0")}`,
              attributes:
                copyCharacteristics && variant.attributes && typeof variant.attributes === "object"
                  ? (variant.attributes as Record<string, unknown>)
                  : {},
            })),
            input.organizationId,
            attributeDefinitions,
            buildProductImageReferenceMap(
              source.images.flatMap((image) => {
                const copiedId = copiedImageIdBySourceId.get(image.id);
                return copiedId
                  ? [
                      {
                        id: copiedId,
                        url: image.url,
                        sourceUrl: image.url,
                        position: image.position,
                      },
                    ]
                  : [];
              }),
            ),
          )
        : [];
    const copiedVariantIdBySourceId = new Map(
      source.variants
        .map((variant, index) => [variant.id, copiedVariants[index]?.id])
        .filter((entry): entry is [string, string] => Boolean(entry[1])),
    );

    await createInitialStoreAssignments(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      productId: duplicate.id,
      stores: assignmentStores,
      sourceStoreId: requestedStoreId ?? (assignmentStores.length === 1 ? assignmentStores[0].id : null),
    });

    const assignedStoreIds = new Set(assignmentStores.map((store) => store.id));
    const copiedStorePrices = copyPrice
      ? source.storePrices.filter(
          (price) =>
            assignedStoreIds.has(price.storeId) &&
            (price.variantKey === "BASE" || copiedVariantIdBySourceId.has(price.variantKey)),
        )
      : [];
    if (copiedStorePrices.length) {
      await tx.storePrice.createMany({
        data: copiedStorePrices.map((price) => {
          const copiedVariantId =
            price.variantKey === "BASE"
              ? null
              : (copiedVariantIdBySourceId.get(price.variantKey) ?? null);
          return {
            organizationId: input.organizationId,
            storeId: price.storeId,
            productId: duplicate.id,
            variantId: copiedVariantId,
            variantKey: copiedVariantId ?? "BASE",
            priceKgs: price.priceKgs,
            updatedById: input.actorId,
          };
        }),
        skipDuplicates: true,
      });
    }

    if (copyPrice) {
      const priceTypes = await tx.storePriceTypes.findMany({
        where: {
          organizationId: input.organizationId,
          productId: source.id,
          storeId: { in: [...assignedStoreIds] },
        },
      });
      const copiedPriceTypes = priceTypes.filter(
        (price) => price.variantKey === "BASE" || copiedVariantIdBySourceId.has(price.variantKey),
      );
      if (copiedPriceTypes.length) {
        await tx.storePriceTypes.createMany({
          data: copiedPriceTypes.map((price) => {
            const variantId = copiedVariantIdBySourceId.get(price.variantKey) ?? null;
            return {
              organizationId: input.organizationId,
              storeId: price.storeId,
              productId: duplicate.id,
              variantId,
              variantKey: variantId ?? "BASE",
              retailPriceKgs: price.retailPriceKgs,
              wholesalePriceKgs: price.wholesalePriceKgs,
              updatedById: input.actorId,
            };
          }),
        });
      }
    }

    const copiedReorderPolicies = copyMinimumStock
      ? source.reorderPolicies.filter((policy) => assignedStoreIds.has(policy.storeId))
      : [];
    if (copiedReorderPolicies.length) {
      await tx.reorderPolicy.createMany({
        data: copiedReorderPolicies.map((policy) => ({
          storeId: policy.storeId,
          productId: duplicate.id,
          minStock: policy.minStock,
          leadTimeDays: policy.leadTimeDays,
          reviewPeriodDays: policy.reviewPeriodDays,
          safetyStockDays: policy.safetyStockDays,
          minOrderQty: policy.minOrderQty,
        })),
        skipDuplicates: true,
      });
    }

    if (copyOtherDetails && source.complianceFlags) {
      await tx.productComplianceFlags.create({
        data: {
          organizationId: input.organizationId,
          productId: duplicate.id,
          requiresMarking: source.complianceFlags.requiresMarking,
          requiresEttn: source.complianceFlags.requiresEttn,
          markingType: source.complianceFlags.markingType,
        },
      });
    }

    if (copyOtherDetails && source.isBundle && source.bundleComponents.length) {
      await syncBundleComponents(tx, {
        organizationId: input.organizationId,
        productId: duplicate.id,
        components: source.bundleComponents.map((component) => ({
          componentProductId: component.componentProductId,
          componentVariantId: component.componentVariantId,
          qty: component.qty,
        })),
        mode: "create-only",
      });
    }

    await ensureBaseSnapshots(tx, input.organizationId, duplicate.id, assignmentStores);
    for (const store of assignmentStores) {
      await ensureVariantSnapshots(tx, {
        store,
        productId: duplicate.id,
        variants: copiedVariants,
      });
    }

    if (copyCost && source.productCosts.length) {
      const copiedCosts = source.productCosts.flatMap((cost) => {
        const copiedVariantId =
          cost.variantKey === "BASE"
            ? null
            : (copiedVariantIdBySourceId.get(cost.variantKey) ?? null);
        if (cost.variantKey !== "BASE" && !copiedVariantId) {
          return [];
        }
        return [
          {
            organizationId: input.organizationId,
            productId: duplicate.id,
            variantId: copiedVariantId,
            variantKey: copiedVariantId ?? "BASE",
            avgCostKgs: cost.avgCostKgs,
            costBasisQty: copyInventory ? cost.costBasisQty : 0,
          },
        ];
      });
      if (copiedCosts.length) {
        await tx.productCost.createMany({ data: copiedCosts, skipDuplicates: true });
      }
    }

    let copiedInventoryRows = 0;
    if (copyInventory) {
      for (const snapshot of source.inventorySnapshots) {
        if (!assignedStoreIds.has(snapshot.storeId)) {
          continue;
        }
        const copiedVariantId = snapshot.variantId
          ? (copiedVariantIdBySourceId.get(snapshot.variantId) ?? null)
          : null;
        if (snapshot.variantId && !copiedVariantId) {
          continue;
        }
        copiedInventoryRows += 1;
        if (snapshot.onHand !== 0) {
          await applyStockMovement(tx, {
            storeId: snapshot.storeId,
            productId: duplicate.id,
            variantId: copiedVariantId,
            qtyDelta: snapshot.onHand,
            type: StockMovementType.ADJUSTMENT,
            referenceType: "PRODUCT_DUPLICATE",
            referenceId: duplicate.id,
            note: `Copied inventory from ${source.sku}`,
            actorId: input.actorId,
            organizationId: input.organizationId,
            allowNegativeStock: true,
          });
        }
      }
    }

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_CREATE",
      entity: "Product",
      entityId: duplicate.id,
      before: toJson({ sourceProductId: source.id }),
      after: toJson(duplicate),
      requestId: input.requestId,
    });

    const response = {
      productId: duplicate.id,
      sku: duplicate.sku,
      status: input.status ?? "ACTIVE",
      copiedBarcodes: false,
      omittedBarcodesCount: source.barcodes.length,
      copiedVariantsCount: copiedVariants.length,
      copiedInventoryRows,
    };
    return {
      response,
      responseStatus: 201,
      resource: { type: "Product", id: duplicate.id },
    };
  };
  const runDuplicate = () => runOperationRequest(
    {
      organizationId: input.organizationId,
      storeId: input.storeId ?? null,
      scope: "products.duplicate",
      principal: {
        type: OperationRequestPrincipalType.AUTHENTICATED_USER,
        id: input.actorId,
      },
      idempotencyKey: input.idempotencyKey ?? input.requestId,
      payload: {
        version: "products.duplicate.v1",
        value: toJson({
          productId: input.productId,
          name: input.name ?? null,
          sku: input.sku ?? null,
          status: input.status ?? "ACTIVE",
          copyImages: input.copyImages ?? true,
          copyInventory: input.copyInventory ?? false,
          copyDescription: input.copyDescription ?? true,
          copyCategory: input.copyCategory ?? true,
          copyOtherDetails: input.copyOtherDetails ?? true,
          copyPrice: input.copyPrice ?? true,
          copyCost: input.copyCost ?? false,
          copyVariants: input.copyVariants ?? true,
          copyCharacteristics: input.copyCharacteristics ?? true,
          copySku: input.copySku ?? true,
          storeId: input.storeId ?? null,
        }),
      },
      allowedResponsePaths: [
        "productId",
        "sku",
        "status",
        "copiedBarcodes",
        "omittedBarcodesCount",
        "copiedVariantsCount",
        "copiedInventoryRows",
      ],
      classifyFailure: (error) =>
        classifyDatabaseOperationFailure(error, "productsDuplicateFailed"),
    },
    executeDuplicate,
  );
  for (let attempt = 0; attempt < GENERATED_SKU_MAX_RETRIES; attempt += 1) {
    try {
      const result = (await runDuplicate()).response;
      await publishAssortmentChange(input.organizationId);
      return result;
    } catch (error) {
      if (
        input.sku?.trim() ||
        !isOrganizationSkuUniqueConstraintError(error) ||
        attempt === GENERATED_SKU_MAX_RETRIES - 1
      )
        throw error;
    }
  }
  throw new AppError("unexpectedError", "INTERNAL_SERVER_ERROR", 500);
};

export const generateProductBarcode = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  productId: string;
  mode: BarcodeGenerationMode;
  force?: boolean;
}) =>
  prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id: input.productId },
      select: {
        id: true,
        organizationId: true,
        isDeleted: true,
        barcodes: {
          orderBy: { createdAt: "asc" },
          select: { value: true },
        },
      },
    });
    if (!product || product.organizationId !== input.organizationId || product.isDeleted) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }

    const beforeValues = product.barcodes.map((barcode) => barcode.value);
    if (beforeValues.length > 0 && !input.force) {
      throw new AppError("productBarcodeExists", "CONFLICT", 409);
    }
    if (beforeValues.length > 0 && input.force) {
      await tx.productBarcode.deleteMany({
        where: {
          organizationId: input.organizationId,
          productId: input.productId,
        },
      });
    }

    const value = await generateUniqueBarcodeValue({
      tx,
      organizationId: input.organizationId,
      mode: input.mode,
    });
    await tx.productBarcode.create({
      data: {
        organizationId: input.organizationId,
        productId: input.productId,
        value,
      },
    });

    const barcodes = [value];
    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_UPDATE",
      entity: "Product",
      entityId: product.id,
      before: toJson({ barcodes: beforeValues }),
      after: toJson({ barcodes, generated: true, mode: input.mode }),
      requestId: input.requestId,
    });

    return {
      productId: product.id,
      value,
      mode: input.mode,
      barcodes,
    };
  });

type ProductBulkGenerationFilter = {
  productIds?: string[];
  search?: string;
  category?: string | null;
  type?: "all" | "product" | "bundle";
  includeArchived?: boolean;
  storeId?: string | null;
  limit?: number;
};

type ProductBulkDescriptionLogger = {
  info: (obj: Record<string, unknown>, msg?: string) => void;
  warn: (obj: Record<string, unknown>, msg?: string) => void;
  error: (obj: Record<string, unknown>, msg?: string) => void;
};

const MAX_BULK_DESCRIPTION_PRODUCTS = 25;

export const bulkGenerateProductBarcodes = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  mode: BarcodeGenerationMode;
  filter?: ProductBulkGenerationFilter;
  accessibleStoreIds?: string[];
}) => {
  await assertFeatureEnabled({ organizationId: input.organizationId, feature: "bulkProducts" });
  return prisma.$transaction(async (tx) => {
    const productIds = input.filter?.productIds?.map((value) => value.trim()).filter(Boolean) ?? [];
    const uniqueProductIds = Array.from(new Set(productIds));
    const search = input.filter?.search?.trim();
    const category = input.filter?.category?.trim();
    const limit = Math.min(Math.max(input.filter?.limit ?? 500, 1), 5_000);

    if (input.filter?.storeId) {
      const store = await tx.store.findUnique({
        where: { id: input.filter.storeId },
        select: { id: true, organizationId: true },
      });
      if (!store || store.organizationId !== input.organizationId) {
        throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
      }
    }

    const filters: Prisma.ProductWhereInput[] = [];
    if (search) {
      filters.push({
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { sku: { contains: search, mode: "insensitive" } },
        ],
      });
    }
    if (category) {
      filters.push({ OR: [{ category }, { categories: { has: category } }] });
    }
    if (input.filter?.type === "product") {
      filters.push({ isBundle: false });
    } else if (input.filter?.type === "bundle") {
      filters.push({ isBundle: true });
    }
    if (input.filter?.storeId) {
      filters.push({
        storeProducts: { some: { storeId: input.filter.storeId, isActive: true } },
      });
    }

    const where: Prisma.ProductWhereInput = {
      organizationId: input.organizationId,
      ...(input.filter?.includeArchived ? {} : { isDeleted: false }),
      ...(uniqueProductIds.length ? { id: { in: uniqueProductIds } } : {}),
      ...(input.accessibleStoreIds
        ? {
            storeProducts: {
              some: {
                storeId: { in: input.accessibleStoreIds },
                isActive: true,
                OR: [{ isDirect: true }, { isHistorical: true }],
              },
            },
          }
        : {}),
      ...(filters.length ? { AND: filters } : {}),
    };

    const products = await tx.product.findMany({
      where,
      select: {
        id: true,
        barcodes: {
          orderBy: { createdAt: "asc" },
          select: { value: true },
        },
      },
      orderBy: { name: "asc" },
      take: limit,
    });

    let generatedCount = 0;
    let skippedCount = 0;
    const updatedProductIds: string[] = [];

    for (const product of products) {
      if (product.barcodes.length > 0) {
        skippedCount += 1;
        continue;
      }

      const value = await generateUniqueBarcodeValue({
        tx,
        organizationId: input.organizationId,
        mode: input.mode,
      });
      await tx.productBarcode.create({
          data: {
            organizationId: input.organizationId,
            productId: product.id,
            value,
          },
        });
      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_UPDATE",
        entity: "Product",
        entityId: product.id,
        before: toJson({ barcodes: [] }),
        after: toJson({ barcodes: [value], generated: true, mode: input.mode }),
        requestId: input.requestId,
      });
      generatedCount += 1;
      updatedProductIds.push(product.id);
    }

    return {
      scannedCount: products.length,
      generatedCount,
      skippedCount,
      updatedProductIds,
    };
  });
};

export const bulkGenerateProductDescriptions = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  productIds: string[];
  locale?: string | null;
  logger?: ProductBulkDescriptionLogger;
  maxProducts?: number;
}) => {
  const billing = await assertFeatureEnabled({
    organizationId: input.organizationId,
    feature: "bulkAiContent",
  });
  const uniqueProductIds = Array.from(
    new Set(input.productIds.map((value) => value.trim()).filter(Boolean)),
  );
  if (!uniqueProductIds.length) throw new AppError("invalidInput", "BAD_REQUEST", 400);
  const maxProducts = Math.max(1, Math.trunc(input.maxProducts ?? MAX_BULK_DESCRIPTION_PRODUCTS));
  if (uniqueProductIds.length > maxProducts)
    throw new AppError("bulkGenerateDescriptionsLimitExceeded", "BAD_REQUEST", 400);
  const products = await prisma.product.findMany({
    where: { organizationId: input.organizationId, id: { in: uniqueProductIds }, isDeleted: false },
    select: {
      id: true,
      name: true,
      category: true,
      isBundle: true,
      description: true,
      photoUrl: true,
      updatedAt: true,
      images: {
        where: { url: { not: { startsWith: "data:image/" } } },
        select: { url: true },
        orderBy: { position: "asc" },
        take: 3,
      },
    },
  });
  const productById = new Map(products.map((product) => [product.id, product]));
  const imagesFor = (product: (typeof products)[number]) =>
    Array.from(
      new Set(
        [product.photoUrl, ...product.images.map((image) => image.url)]
          .map((value) => normalizeProductImageUrl(value ?? null))
          .filter((value): value is string => Boolean(value)),
      ),
    ).slice(0, 3);
  const eligible = products.filter(
    (product) => !product.description?.trim() && imagesFor(product).length > 0,
  );
  const metered = !billing.lifetimeAccess && billing.entitlements.usageLimits.ai !== null;
  const keyFor = (id: string) => `bulk-description:${input.actorId}:${input.requestId}:${id}`;
  const operationKeys = eligible.map((product) => keyFor(product.id));
  if (metered && operationKeys.length)
    await prisma.$transaction((tx) =>
      reserveSubscriptionUsageBatch(
        {
          organizationId: input.organizationId,
          resource: "ai",
          operationKeys,
        },
        tx,
      ),
    );
  let updatedCount = 0,
    skippedCount = 0,
    failedCount = 0;
  let rateLimited = false;
  const updatedProductIds: string[] = [];
  try {
    for (const productId of uniqueProductIds) {
      const product = productById.get(productId);
      if (!product || product.description?.trim() || !imagesFor(product).length) {
        skippedCount++;
        continue;
      }
      let usageLease: UsageLease = null;
      let succeeded = false;
      try {
        await assertActorCanWriteProducts(prisma, input.organizationId, input.actorId, [
          product.id,
        ]);
        if (metered) {
          usageLease = await resumeSubscriptionUsage({
            organizationId: input.organizationId,
            resource: "ai",
            operationKey: keyFor(product.id),
          });
          await startSubscriptionUsage(usageLease);
        }
        const result = await withAiOperationBudget(
          {
            organizationId: input.organizationId,
            operationKey: keyFor(product.id),
            enabled: Boolean(usageLease),
          },
          () =>
            generateProductDescriptionFromImages({
              name: product.name,
              category: product.category,
              isBundle: product.isBundle,
              locale: input.locale,
              imageUrls: imagesFor(product),
              logger: input.logger,
            }),
        );
        const nextDescription = result.description.trim();
        const previousDescription = product.description?.trim() ?? "";
        if (!nextDescription || nextDescription === previousDescription) {
          skippedCount++;
          continue;
        }
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${input.organizationId} FOR UPDATE`;
          await assertActorCanWriteProducts(tx, input.organizationId, input.actorId, [product.id]);
          if (usageLease) {
            const ownsUsage = await tx.subscriptionUsageReservation.findFirst({
              where: {
                id: usageLease.id,
                organizationId: input.organizationId,
                leaseToken: usageLease.token,
                state: "RESERVED",
                expiresAt: { gt: new Date() },
              },
              select: { id: true },
            });
            if (!ownsUsage) throw new AppError("billingUsageExpired", "CONFLICT", 409);
          }
          await tx.product.update({
            where: { id: product.id, updatedAt: product.updatedAt },
            data: { description: nextDescription },
          });
          await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_UPDATE",
        entity: "Product",
        entityId: product.id,
        before: toJson({ description: previousDescription || null }),
        after: toJson({ description: nextDescription, generated: true }),
        requestId: input.requestId,
      });
          if (metered)
            await settleSubscriptionUsageBatch(
              {
                organizationId: input.organizationId,
                resource: "ai",
                operationKeys: [keyFor(product.id)],
                success: true,
              },
              tx,
            );
        });
        succeeded = true;
        updatedCount++;
        updatedProductIds.push(product.id);
      } catch (error) {
        if (error instanceof Error && error.message === "rateLimited") {
          rateLimited = true;
          break;
        }
        if (
          error instanceof Error &&
          ["aiDescriptionNoUsableImages", "aiDescriptionImageRequired"].includes(error.message)
        ) {
          skippedCount++;
          continue;
        }
        failedCount++;
        input.logger?.warn(
        {
          phase: "bulk-description-item",
          productId: product.id,
          error: error instanceof Error ? { message: error.message, name: error.name } : error,
        },
        "bulk product description generation failed for item",
      );
      } finally {
        if (usageLease && !succeeded) await settleSubscriptionUsage(usageLease, false);
      }
    }
  } finally {
    if (metered && operationKeys.length)
      await releaseUnusedSubscriptionUsage({
        organizationId: input.organizationId,
        resource: "ai",
        operationKeys,
      });
  }
  const processedCount = updatedCount + skippedCount + failedCount;
  return {
    updatedCount,
    skippedCount,
    failedCount,
    deferredCount: rateLimited ? Math.max(0, uniqueProductIds.length - processedCount) : 0,
    rateLimited,
    updatedProductIds,
  };
};

export const bulkUpdateProductCategory = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  productIds: string[];
  category?: string | null;
  mode?: "add" | "setPrimary" | "replace";
}) => {
  if (new Set(input.productIds).size > 1)
    await assertFeatureEnabled({ organizationId: input.organizationId, feature: "bulkProducts" });
  else await assertTrialActive(input.organizationId);
  return prisma.$transaction(async (tx) => {
    if (!input.productIds.length) {
      return { updated: 0 };
    }

    const products = await tx.product.findMany({
      where: { organizationId: input.organizationId, id: { in: input.productIds } },
      select: { id: true, category: true, categories: true },
    });

    if (!products.length) {
      return { updated: 0 };
    }

    const nextCategory = normalizeProductCategoryName(input.category);
    if (nextCategory) {
      await ensureProductCategory(tx, {
        organizationId: input.organizationId,
        name: nextCategory,
      });
    }
    const mode = input.mode ?? "add";
    let updated = 0;

    for (const product of products) {
      const currentCategories = normalizeProductCategoryNames([
        product.category,
        ...product.categories,
      ]);
      let nextCategories: string[];

      if (!nextCategory) {
        nextCategories = [];
      } else if (mode === "replace") {
        nextCategories = [nextCategory];
      } else if (mode === "setPrimary") {
        nextCategories = [
          nextCategory,
          ...currentCategories.filter((category) => category !== nextCategory),
        ];
      } else {
        nextCategories = currentCategories.includes(nextCategory)
          ? currentCategories
          : [...currentCategories, nextCategory];
      }

      const nextPrimaryCategory = resolvePrimaryProductCategory(nextCategories);
      if (
        product.category === nextPrimaryCategory &&
        areProductCategoryListsEqual(product.categories, nextCategories)
      ) {
        continue;
      }

      await tx.product.update({
        where: { id: product.id },
        data: {
          category: nextPrimaryCategory,
          categories: nextCategories,
        },
      });

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_UPDATE",
        entity: "Product",
        entityId: product.id,
        before: toJson({
          id: product.id,
          category: product.category,
          categories: product.categories,
        }),
        after: toJson({
          id: product.id,
          category: nextPrimaryCategory,
          categories: nextCategories,
        }),
        requestId: input.requestId,
      });

      updated += 1;
    }

    return { updated };
  });
};

export const arrangeClothingCategoriesWithAi = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  productIds: string[];
}) => {
  const billing = await assertFeatureEnabled({
    organizationId: input.organizationId,
    feature: "bulkProducts",
  });
  const uniqueProductIds = Array.from(
    new Set(input.productIds.map((id) => id.trim()).filter(Boolean)),
  );
  if (!uniqueProductIds.length) {
    return { scanned: 0, eligible: 0, proposed: 0, updated: 0, skipped: 0, aiUsed: false };
  }

  const products = await prisma.product.findMany({
    where: {
      organizationId: input.organizationId,
      id: { in: uniqueProductIds },
      isDeleted: false,
    },
    select: {
      id: true,
      name: true,
      sku: true,
      category: true,
      categories: true,
      description: true,
      photoUrl: true,
      images: {
        where: {
          url: {
            not: { startsWith: "data:image/" },
          },
        },
        select: { url: true },
        orderBy: { position: "asc" },
        take: 2,
      },
      variants: {
        where: { isActive: true },
        select: {
          name: true,
          sku: true,
          attributes: true,
        },
        take: 20,
      },
    },
  });

  const availableCategories = (await listProductCategoriesFromDb(prisma, input.organizationId))
    .map((category) => normalizeProductCategoryName(category))
    .filter((category): category is string => Boolean(category))
    .filter((category) => !isGenderCategoryName(category));
  const context: CategoryArrangementContext = { availableCategories };
  const eligibleProducts = products;
  if (eligibleProducts.length)
    await assertActorCanWriteProducts(
      prisma,
      input.organizationId,
      input.actorId,
      eligibleProducts.map((product) => product.id),
    );
  const decisions = new Map<string, CategoryArrangementDecision>();
  const uncertainProducts: CategoryArrangementProduct[] = [];

  for (const product of eligibleProducts) {
    const localDecision = classifyProductGenderLocally(product, context);
    if (localDecision) {
      decisions.set(product.id, localDecision);
    } else {
      uncertainProducts.push(product);
    }
  }

  let aiUsed = false;
  const aiBatches: CategoryArrangementProduct[][] = [];
  for (let index = 0; index < uncertainProducts.length; ) {
    const nextTextBatch = uncertainProducts.slice(index, index + CATEGORY_ARRANGEMENT_BATCH_SIZE);
    const batchSize = nextTextBatch.some(
      (product) => imageUrlsForCategoryArrangement(product).length,
    )
      ? CATEGORY_ARRANGEMENT_IMAGE_BATCH_SIZE
      : CATEGORY_ARRANGEMENT_BATCH_SIZE;
    const batch = uncertainProducts.slice(index, index + batchSize);
    index += batchSize;
    aiBatches.push(batch);
  }

  const metered = !billing.lifetimeAccess && billing.entitlements.usageLimits.ai !== null;
  const keyFor = (id: string) => `category-arrange:${input.actorId}:${input.requestId}:${id}`;
  const operationKeys = uncertainProducts.map((product) => keyFor(product.id));
  if (metered && operationKeys.length) {
    await prisma.$transaction((tx) =>
      reserveSubscriptionUsageBatch(
        { organizationId: input.organizationId, resource: "ai", operationKeys },
        tx,
      ),
    );
    await startSubscriptionUsageBatch({
      organizationId: input.organizationId,
      resource: "ai",
      operationKeys,
    });
  }
  try {
    const aiDecisionResults: Map<string, CategoryArrangementDecision>[] = [];
    // Bound model/image preparation concurrency instead of opening every batch at once.
    for (let index = 0; index < aiBatches.length; index += 2) {
      aiDecisionResults.push(
        ...(await Promise.all(
          aiBatches.slice(index, index + 2).map(async (batch) => {
            const allowedIds = new Set(batch.map((product) => product.id));
            const result = await withAiOperationBudget(
              {
                organizationId: input.organizationId,
                enabled: metered && operationKeys.length > 0,
                units: batch.length,
                operationKey: keyFor(batch[0].id),
              },
              () => callCategoryArrangementAi(batch, context),
            );
            return new Map(Array.from(result).filter(([id]) => allowedIds.has(id)));
          }),
        )),
      );
    }
    const completedAiKeys = Array.from(
      new Set(aiDecisionResults.flatMap((result) => Array.from(result.keys()))),
    ).map(keyFor);
    for (const aiDecisions of aiDecisionResults) {
    if (aiDecisions.size > 0) {
      aiUsed = true;
    }
    for (const [productId, decision] of aiDecisions) {
      decisions.set(productId, decision);
    }
  }

    let proposed = 0;
    let updated = 0;

    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${input.organizationId} FOR UPDATE`;
      await assertActorCanWriteProducts(
        tx,
        input.organizationId,
        input.actorId,
        eligibleProducts.map((product) => product.id),
      );
      if (metered && completedAiKeys.length) {
        const ownsUsage = await tx.subscriptionUsageReservation.count({
          where: {
            organizationId: input.organizationId,
            resource: "ai",
            state: "RESERVED",
            operationKey: {
              in: completedAiKeys.map((key) => createHash("sha256").update(key).digest("hex")),
            },
            expiresAt: { gt: new Date() },
          },
        });
        if (ownsUsage !== completedAiKeys.length)
          throw new AppError("billingUsageExpired", "CONFLICT", 409);
      }
      await ensureProductCategory(tx, {
        organizationId: input.organizationId,
        name: MEN_CATEGORY_NAME,
      });
      await ensureProductCategory(tx, {
        organizationId: input.organizationId,
        name: WOMEN_CATEGORY_NAME,
      });

      for (const product of eligibleProducts) {
      const decision = decisions.get(product.id);
      if (!decision) {
        continue;
      }

      const currentCategories = normalizeProductCategoryNames([
        product.category,
        ...product.categories,
      ]);
      const nextCategories = resolveNextArrangedCategories(
        currentCategories,
        decision.gender,
        decision.inferredCategory,
      );
      const nextPrimaryCategory = resolvePrimaryProductCategory(nextCategories);
      if (
        product.category === nextPrimaryCategory &&
        areProductCategoryListsEqual(product.categories, nextCategories)
      ) {
        proposed += 1;
        continue;
      }

      await tx.product.update({
        where: { id: product.id },
        data: {
          category: nextPrimaryCategory,
          categories: nextCategories,
        },
      });

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_CATEGORY_AI_ARRANGE",
        entity: "Product",
        entityId: product.id,
        before: toJson({
          id: product.id,
          category: product.category,
          categories: product.categories,
        }),
        after: toJson({
          id: product.id,
          category: nextPrimaryCategory,
          categories: nextCategories,
          decision,
        }),
        requestId: input.requestId,
      });

      proposed += 1;
      updated += 1;
    }
      if (metered && completedAiKeys.length)
        await settleSubscriptionUsageBatch(
          {
            organizationId: input.organizationId,
            resource: "ai",
            operationKeys: completedAiKeys,
            success: true,
          },
          tx,
        );
    });

    return {
    scanned: products.length,
    eligible: eligibleProducts.length,
    proposed,
    updated,
    skipped: Math.max(0, eligibleProducts.length - proposed),
    aiUsed,
  };
  } finally {
    if (metered && operationKeys.length)
      await settleSubscriptionUsageBatch({
        organizationId: input.organizationId,
        resource: "ai",
        operationKeys,
        success: false,
      });
  }
};

export type ImportProductRow = {
  sku: string;
  name?: string;
  category?: string | null;
  categories?: string[] | null;
  color?: string | null;
  unit?: string;
  description?: string | null;
  photoUrl?: string | null;
  images?: {
    url: string;
    position?: number;
  }[];
  variants?: CreateProductInput["variants"];
  barcodes?: string[];
  basePriceKgs?: number;
  wholesalePriceKgs?: number;
  purchasePriceKgs?: number;
  avgCostKgs?: number;
  minStock?: number;
  stockQty?: number;
  sourceRowNumber?: number;
};

export type ImportUpdateField =
  | "name"
  | "unit"
  | "category"
  | "color"
  | "description"
  | "photoUrl"
  | "variants"
  | "barcodes"
  | "basePriceKgs"
  | "wholesalePriceKgs"
  | "purchasePriceKgs"
  | "avgCostKgs"
  | "minStock"
  | "stockQty";

export type ProductExistingImportBehavior = "update" | "skip";
export type ProductEmptyValueImportBehavior = "keep" | "overwrite";
export type ProductStockImportBehavior = "ignore" | "set" | "add";
export type ProductImportRowDecision = {
  sourceRowNumber: number;
  action: "create" | "update" | "skip" | "connect";
  existingProductId?: string;
};

export type ImportPhotoResolutionSummary = {
  downloaded: number;
  fallback: number;
  missing: number;
};

const normalizeImportImages = (row: Pick<ImportProductRow, "photoUrl" | "images">) => {
  const sourceImages =
    row.images?.length || !row.photoUrl ? row.images : [{ url: row.photoUrl, position: 0 }];
  const seen = new Set<string>();
  const normalized = normalizeImages(sourceImages)
    .map((image) => ({
      ...image,
      url: normalizeImportPhotoUrl(image.url) ?? "",
    }))
    .filter((image) => {
      if (!image.url || seen.has(image.url)) {
        return false;
      }
      seen.add(image.url);
      return true;
    })
    .map((image, index) => ({ ...image, position: index }));

  return normalized;
};

const withResolvedImportImages = (row: ImportProductRow, images: NormalizedImage[]) => ({
  ...row,
  photoUrl: images[0]?.url,
  images: images.length ? images.map(({ url, position }) => ({ url, position })) : undefined,
});

const normalizeImportVariantAttributeValue = (value: unknown): unknown => {
  if (typeof value === "string") {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeImportVariantAttributeValue(item))
      .filter((item) => item !== "");
  }
  return value;
};

const normalizeImportVariants = (variants?: CreateProductInput["variants"]) => {
  if (!variants?.length) {
    return [];
  }

  const seenNames = new Set<string>();
  const normalized: NonNullable<CreateProductInput["variants"]> = [];
  for (const variant of variants) {
    const name = variant.name?.trim().replace(/\s+/g, " ") ?? "";
    if (!name) {
      continue;
    }
    const nameKey = name.toLocaleLowerCase();
    if (seenNames.has(nameKey)) {
      continue;
    }
    seenNames.add(nameKey);
    const sku = variant.sku?.trim() || null;
    const attributes = Object.fromEntries(
      Object.entries(variant.attributes ?? {})
        .map(([key, value]) => [key.trim(), normalizeImportVariantAttributeValue(value)])
        .filter(([key, value]) => key && value !== ""),
    );

    normalized.push({
      name,
      sku,
      attributes: Object.keys(attributes).length ? attributes : {},
    });
  }

  return normalized;
};

const splitImportCategoryHierarchy = (value?: string | null) =>
  (value ?? "")
    .split(/[|,]/)
    .map((item) => item.trim())
    .filter(Boolean);

const normalizeImportRowCategories = (row: Pick<ImportProductRow, "category" | "categories">) => {
  if (row.categories?.length) {
    return normalizeProductCategoryNames(row.categories.flatMap(splitImportCategoryHierarchy));
  }
  return normalizeProductCategoryNames(splitImportCategoryHierarchy(row.category));
};

const normalizeImportText = (value?: string | null) => {
  const normalized = value?.trim().replace(/\s+/g, " ");
  return normalized ? normalized : null;
};

const mergeImportColorIntoVariants = (
  variants: NonNullable<CreateProductInput["variants"]>,
  color: string | null,
) => {
  if (!color || !variants.length) {
    return variants;
  }
  return variants.map((variant) => ({
    ...variant,
    attributes: {
      color,
      ...(variant.attributes ?? {}),
    },
  }));
};

const resolveImportImageWorkerCount = (rowsCount: number) => {
  const parsed = Number(process.env.IMPORT_IMAGE_WORKERS);
  if (Number.isFinite(parsed) && parsed >= 1) {
    return Math.max(1, Math.min(24, Math.trunc(parsed), rowsCount));
  }
  return Math.max(1, Math.min(12, rowsCount));
};

const resolveImportImageBudgetMs = () => {
  const parsed = Number(process.env.IMPORT_IMAGE_RESOLVE_BUDGET_MS);
  if (Number.isFinite(parsed) && parsed >= 5_000) {
    return parsed;
  }
  return 120_000;
};

export const resolveImportRowsPhotoUrls = async (rows: ImportProductRow[]) => {
  const cache = new Map<string, ResolveProductImageUrlResult>();
  const resolvedRows: ImportProductRow[] = new Array(rows.length);
  let cursor = 0;
  const workerCount = resolveImportImageWorkerCount(rows.length);
  const deadline = Date.now() + resolveImportImageBudgetMs();

  const runWorker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= rows.length) {
        return;
      }

      const row = rows[index];
      const normalizedImages = normalizeImportImages(row);
      if (!normalizedImages.length) {
        resolvedRows[index] = withResolvedImportImages(row, []);
        continue;
      }

      if (Date.now() > deadline) {
        resolvedRows[index] = withResolvedImportImages(row, normalizedImages);
        continue;
      }

      const resolvedImages: NormalizedImage[] = [];
      for (const image of normalizedImages) {
        const resolvedPhotoUrl = await resolveRemoteImportPhotoUrl(image.url, undefined, cache);
        resolvedImages.push({ ...image, url: resolvedPhotoUrl });
      }
      resolvedRows[index] = withResolvedImportImages(row, resolvedImages);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return resolvedRows;
};

export const resolveImportRowsPhotoUrlsForOrganization = async (
  rows: ImportProductRow[],
  organizationId: string,
) => {
  const cache = new Map<string, ResolveProductImageUrlResult>();
  const resolvedRows: ImportProductRow[] = new Array(rows.length);
  const summary: ImportPhotoResolutionSummary = {
    downloaded: 0,
    fallback: 0,
    missing: 0,
  };
  let cursor = 0;
  const workerCount = resolveImportImageWorkerCount(rows.length);
  const deadline = Date.now() + resolveImportImageBudgetMs();

  const runWorker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= rows.length) {
        return;
      }

      const row = rows[index];
      const normalizedImages = normalizeImportImages(row);
      if (!normalizedImages.length) {
        summary.missing += 1;
        resolvedRows[index] = withResolvedImportImages(row, []);
        continue;
      }

      if (Date.now() > deadline) {
        summary.fallback += normalizedImages.length;
        resolvedRows[index] = withResolvedImportImages(row, []);
        continue;
      }

      const resolvedImages: NormalizedImage[] = [];
      for (const image of normalizedImages) {
        if (Date.now() > deadline) {
          summary.fallback += 1;
          continue;
        }
        const resolved = await resolveProductImageUrl({
          value: image.url,
          organizationId,
          cache,
          fallbackToSource: false,
        });
        if (resolved.url && resolved.managed && isManagedProductImageUrl(resolved.url)) {
          summary.downloaded += 1;
          resolvedImages.push({ ...image, url: resolved.url });
        } else {
          summary.fallback += 1;
        }
      }
      resolvedRows[index] = withResolvedImportImages(row, resolvedImages);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return { rows: resolvedRows, summary };
};

export type ImportProductsInput = {
  organizationId: string;
  actorId: string;
  requestId: string;
  rows: ImportProductRow[];
  storeId?: string;
  batchId?: string;
  mode?: "full" | "update_selected";
  updateMask?: ImportUpdateField[];
  existingBehavior?: ProductExistingImportBehavior;
  emptyValueBehavior?: ProductEmptyValueImportBehavior;
  stockBehavior?: ProductStockImportBehavior;
  rowActions?: ProductImportRowDecision[];
};

const resolveImportTransactionTimeout = () => {
  const parsed = Number(process.env.IMPORT_TRANSACTION_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed >= 5_000) {
    return parsed;
  }
  return 120_000;
};

export const importProductsTx = async (
  tx: Prisma.TransactionClient,
  input: ImportProductsInput,
) => {
  const results: { sku: string; action: "created" | "updated" | "skipped" | "connected" }[] = [];
  const isUpdateSelectedMode = input.mode === "update_selected";
  const updateMask = new Set<ImportUpdateField>(input.updateMask ?? []);
  const shouldApplyField = (field: ImportUpdateField) =>
    !isUpdateSelectedMode || updateMask.has(field);
  const existingBehavior = input.existingBehavior ?? "update";
  const emptyValueBehavior = input.emptyValueBehavior ?? "keep";
  const stockBehavior =
    input.stockBehavior ??
    (input.rows.some((row) => row.stockQty !== undefined) ? "set" : "ignore");
  if (input.storeId && stockBehavior === "set" && shouldApplyField("stockQty") &&
      input.rows.some((row) => row.stockQty !== undefined)) {
    await lockStoreStockReset(tx, input.storeId);
  }
  const overwriteEmptyValues = emptyValueBehavior === "overwrite";
  const rowDecisionByNumber = new Map(
    (input.rowActions ?? []).map((decision) => [decision.sourceRowNumber, decision]),
  );
  let retailWholesaleEnabled: boolean | undefined;
  const priceTypesEnabled = async () =>
    (retailWholesaleEnabled ??= (
      await tx.organization.findUniqueOrThrow({
        where: { id: input.organizationId },
        select: { retailWholesaleEnabled: true },
      })
    ).retailWholesaleEnabled);
  if (shouldApplyField("wholesalePriceKgs") && input.rows.some((row) => row.wholesalePriceKgs !== undefined)) {
    if (!input.storeId) throw new AppError("storeRequired", "BAD_REQUEST", 400);
    if (!(await priceTypesEnabled())) throw new AppError("retailWholesaleDisabled", "CONFLICT", 409);
  }
  const orgStores = input.storeId
    ? []
    : await tx.store.findMany({
        where: { organizationId: input.organizationId },
        select: { id: true, allowNegativeStock: true },
        orderBy: { createdAt: "asc" },
      });
  const stores = input.storeId
    ? await resolveProductCatalogStoresForStore(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
      })
    : orgStores.length === 1
      ? orgStores
      : [];
  const matchingStoreId = input.storeId ?? (stores.length === 1 ? stores[0]?.id : undefined);

  const recordImportedEntity = async (entityType: string, entityId: string) => {
    if (!input.batchId) {
      return;
    }
    await tx.importedEntity.create({
      data: {
        batchId: input.batchId,
        entityType,
        entityId,
      },
    });
  };

  const resolveOptionalPrice = (value?: number) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!Number.isFinite(value) || value < 0) {
      throw new AppError("unitCostInvalid", "BAD_REQUEST", 400);
    }
    return value;
  };

  const resolveOptionalInteger = (value?: number) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!Number.isFinite(value) || value < 0 || !isValidQuantity(value)) {
      throw new AppError("invalidInput", "BAD_REQUEST", 400);
    }
    return value;
  };

  const setBaseCost = async (productId: string, avgCostKgs: number) => {
    const existing = await tx.productCost.findUnique({
      where: {
        organizationId_productId_variantKey: {
          organizationId: input.organizationId,
          productId,
          variantKey: "BASE",
        },
      },
      select: { id: true, costBasisQty: true },
    });

    if (existing) {
      await tx.productCost.update({
        where: { id: existing.id },
        data: {
          avgCostKgs,
          costBasisQty: Math.max(existing.costBasisQty, 1),
        },
      });
      return;
    }

    await tx.productCost.create({
      data: {
        organizationId: input.organizationId,
        productId,
        variantKey: "BASE",
        avgCostKgs,
        costBasisQty: 1,
      },
    });
  };

  const upsertStoreBasePrice = async (productId: string, priceKgs: number) => {
    if (!input.storeId) {
      return;
    }

    await tx.storePrice.upsert({
      where: {
        organizationId_storeId_productId_variantKey: {
          organizationId: input.organizationId,
          storeId: input.storeId,
          productId,
          variantKey: "BASE",
        },
      },
      create: {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId,
        variantKey: "BASE",
        priceKgs,
        updatedById: input.actorId,
      },
      update: {
        priceKgs,
        updatedById: input.actorId,
      },
    });
    await syncExistingRetailPrice(tx, {
      organizationId: input.organizationId,
      storeId: input.storeId,
      productId,
      variantKey: "BASE",
      priceKgs,
      actorId: input.actorId,
    });
  };

  const saveImportedStorePrices = async (
    productId: string,
    values: { retailPriceKgs?: number; wholesalePriceKgs?: number },
    connect = false,
  ) => {
    if (values.retailPriceKgs === undefined && values.wholesalePriceKgs === undefined) return;
    if (values.wholesalePriceKgs !== undefined || (connect && (await priceTypesEnabled()))) {
      await saveProductPriceTypes(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
        actorId: input.actorId,
        requestId: input.requestId,
        productId,
        prices: [values],
      });
    } else if (values.retailPriceKgs !== undefined) {
      await upsertStoreBasePrice(productId, values.retailPriceKgs);
    }
  };

  const upsertMinStock = async (productId: string, minStock?: number) => {
    if (minStock === undefined) {
      return;
    }
    if (!input.storeId) {
      throw new AppError("storeRequired", "BAD_REQUEST", 400);
    }
    const existing = await tx.reorderPolicy.findUnique({
      where: { storeId_productId: { storeId: input.storeId, productId } },
      select: { id: true },
    });

    const policy = await tx.reorderPolicy.upsert({
      where: { storeId_productId: { storeId: input.storeId, productId } },
      update: { minStock },
      create: {
        storeId: input.storeId,
        productId,
        minStock,
        leadTimeDays: 7,
        reviewPeriodDays: 7,
        safetyStockDays: 3,
        minOrderQty: 0,
      },
    });

    if (!existing) {
      await recordImportedEntity("ReorderPolicy", policy.id);
    }
  };

  const applyImportedStock = async (productId: string, stockQty?: number) => {
    if (stockBehavior === "ignore" || stockQty === undefined) {
      return;
    }
    if (!input.storeId) {
      throw new AppError("storeRequired", "BAD_REQUEST", 400);
    }
    if (!Number.isFinite(stockQty) || stockQty < 0 || !isValidQuantity(stockQty)) {
      throw new AppError("invalidInput", "BAD_REQUEST", 400);
    }

    const currentSnapshot = await lockStockSnapshot(tx, {
      storeId: input.storeId,
      productId,
      organizationId: input.organizationId,
    });
    const qtyDelta = stockBehavior === "set" ? roundQuantity(stockQty - currentSnapshot.onHand) : stockQty;
    let snapshot = currentSnapshot;
    if (qtyDelta !== 0) {
      ({ snapshot } = await applyStockMovement(tx, {
        storeId: input.storeId,
        productId,
        qtyDelta,
        type: stockBehavior === "add" ? StockMovementType.RECEIVE : StockMovementType.ADJUSTMENT,
        referenceType: "IMPORT",
        referenceId: input.batchId,
        note: stockBehavior === "add" ? "importStockAdd" : "importStockSet",
        actorId: input.actorId,
        organizationId: input.organizationId,
      }));
    }

    if (stockBehavior === "set") {
      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "INVENTORY_IMPORT_SET_ON_HAND",
        entity: "InventorySnapshot",
        entityId: snapshot.id,
        before: toJson(currentSnapshot),
        after: toJson(snapshot),
        requestId: input.requestId,
      });
    }
  };

  let attributeDefinitionsCache: AttributeDefinitionRow[] | null = null;
  const resolveAttributeDefinitions = async () => {
    if (!attributeDefinitionsCache) {
      attributeDefinitionsCache = await loadAttributeDefinitions(tx, input.organizationId);
    }
    return attributeDefinitionsCache;
  };

  const upsertImportVariants = async (
    productId: string,
    variants: NonNullable<CreateProductInput["variants"]>,
  ) => {
    if (!variants.length) {
      return;
    }

    const attributeDefinitions = await resolveAttributeDefinitions();
    ensureRequiredAttributes(variants, attributeDefinitions);
    const definitionMap = new Map<string, AttributeDefinitionRow>(
      attributeDefinitions.map((definition: AttributeDefinitionRow) => [
        definition.key,
        definition,
      ]),
    );
    const existingVariants = await tx.productVariant.findMany({
      where: { productId, isActive: true },
      select: { id: true, name: true },
    });
    const existingByName = new Map(
      existingVariants
        .map((variant) => [variant.name?.trim().toLocaleLowerCase() ?? "", variant] as const)
        .filter(([name]) => name.length > 0),
    );

    for (const variant of variants) {
      const name = variant.name?.trim() ?? "";
      const existingVariant = existingByName.get(name.toLocaleLowerCase());
      if (existingVariant) {
        await tx.productVariant.update({
          where: { id: existingVariant.id },
          data: {
            name,
            sku: variant.sku ?? null,
            attributes: toJson(variant.attributes ?? {}),
            isActive: true,
          },
        });
        await tx.variantAttributeValue.deleteMany({
          where: { variantId: existingVariant.id },
        });
        await syncVariantAttributeValues(
          tx,
          {
            organizationId: input.organizationId,
            productId,
            variantId: existingVariant.id,
            attributes: variant.attributes ?? {},
          },
          definitionMap,
        );
        continue;
      }

      const createdVariant = await tx.productVariant.create({
        data: {
          productId,
          name,
          sku: variant.sku ?? null,
          attributes: toJson(variant.attributes ?? {}),
        },
      });
      await recordImportedEntity("ProductVariant", createdVariant.id);
      await syncVariantAttributeValues(
        tx,
        {
          organizationId: input.organizationId,
          productId,
          variantId: createdVariant.id,
          attributes: variant.attributes ?? {},
        },
        definitionMap,
      );
    }
  };

  const applyImportColorToExistingVariants = async (productId: string, color: string) => {
    const existingVariants = await tx.productVariant.findMany({
      where: { productId, isActive: true },
      select: { id: true, attributes: true },
    });
    if (!existingVariants.length) {
      return;
    }

    const attributeDefinitions = await resolveAttributeDefinitions();
    const definitionMap = new Map<string, AttributeDefinitionRow>(
      attributeDefinitions.map((definition: AttributeDefinitionRow) => [
        definition.key,
        definition,
      ]),
    );

    for (const variant of existingVariants) {
      const currentAttributes =
        variant.attributes &&
        typeof variant.attributes === "object" &&
        !Array.isArray(variant.attributes)
          ? (variant.attributes as Record<string, unknown>)
          : {};
      const nextAttributes = { ...currentAttributes, color };
      await tx.productVariant.update({
        where: { id: variant.id },
        data: { attributes: toJson(nextAttributes) },
      });
      await tx.variantAttributeValue.deleteMany({
        where: { variantId: variant.id, key: "color" },
      });
      await syncVariantAttributeValues(
        tx,
        {
          organizationId: input.organizationId,
          productId,
          variantId: variant.id,
          attributes: { color },
        },
        definitionMap,
      );
    }
  };

  for (const row of input.rows) {
    const sku = row.sku.trim();
    const sourceRowNumber = row.sourceRowNumber ?? results.length + 1;
    const rowDecision = rowDecisionByNumber.get(sourceRowNumber);
    if (!sku) {
      throw new AppError("skuRequired", "BAD_REQUEST", 400);
    }

    const barcodes = shouldApplyField("barcodes") ? normalizeBarcodes(row.barcodes) : [];
    const images = shouldApplyField("photoUrl") ? normalizeImportImages(row) : [];
    const photoUrl = images[0]?.url ?? null;
    const rowColor = shouldApplyField("color") ? normalizeImportText(row.color) : null;
    const variants = mergeImportColorIntoVariants(
      shouldApplyField("variants") ? normalizeImportVariants(row.variants) : [],
      rowColor,
    );
    const basePriceKgs = shouldApplyField("basePriceKgs")
      ? resolveOptionalPrice(row.basePriceKgs)
      : undefined;
    const wholesalePriceKgs = shouldApplyField("wholesalePriceKgs")
      ? resolveOptionalPrice(row.wholesalePriceKgs)
      : undefined;
    const avgCostKgs = shouldApplyField("avgCostKgs")
      ? resolveOptionalPrice(row.avgCostKgs)
      : undefined;
    const purchasePriceKgs = shouldApplyField("purchasePriceKgs")
      ? resolveOptionalPrice(row.purchasePriceKgs)
      : undefined;
    const minStock = shouldApplyField("minStock")
      ? resolveOptionalInteger(row.minStock)
      : undefined;
    const stockQty =
      shouldApplyField("stockQty") && stockBehavior !== "ignore"
        ? resolveOptionalInteger(row.stockQty)
        : undefined;
    const resolvedBaseCost = avgCostKgs ?? purchasePriceKgs;
    const normalizedRowCategories = normalizeImportRowCategories(row);
    const unitCode = row.unit?.trim() ?? "";
    const importMatch = matchingStoreId
      ? await resolveProductImportMatch({
          prisma: tx,
          organizationId: input.organizationId,
          storeId: matchingStoreId,
          sku,
          barcodes,
          name: row.name,
          categories: normalizedRowCategories,
          basePriceKgs,
        })
      : ({ reason: "none", product: null } as const);
    if (rowDecision?.action === "connect") {
      if (
        !input.storeId ||
        !importMatch.product ||
        importMatch.product.id !== rowDecision.existingProductId ||
        !(await canConnectProductImportMatch({
          prisma: tx,
          organizationId: input.organizationId,
          match: importMatch,
          sku,
          barcodes,
        }))
      ) {
        throw new AppError("importProductMatchChanged", "CONFLICT", 409);
      }
      const product = importMatch.product;
      if (product.isDeleted) {
        await tx.product.update({ where: { id: product.id }, data: { isDeleted: false } });
      }
      // Reuse the card without importing its common fields or assigning legacy catalog peers.
      const assignment = await assignProductToStore(tx, {
        organizationId: input.organizationId,
        storeId: input.storeId,
        productId: product.id,
        actorId: input.actorId,
        direct: true,
      });
      await tx.storeProduct.update({
        where: { id: assignment.id },
        data: { isDirect: true, isHistorical: false },
      });
      await ensureBaseSnapshots(
        tx,
        input.organizationId,
        product.id,
        stores.filter((store) => store.id === input.storeId),
      );
      const importedPrices = { retailPriceKgs: basePriceKgs, wholesalePriceKgs };
      if (basePriceKgs !== undefined || wholesalePriceKgs !== undefined) {
        const prices = existingBehavior === "skip"
          ? await resolveImportedConnectionPrices(
              tx,
              { organizationId: input.organizationId, storeId: input.storeId, productId: product.id },
              importedPrices,
              true,
              await priceTypesEnabled(),
            )
          : importedPrices;
        await saveImportedStorePrices(product.id, prices, true);
      }
      if (minStock !== undefined) {
        const hasPolicy = existingBehavior === "skip" && await tx.reorderPolicy.findUnique({
          where: { storeId_productId: { storeId: input.storeId, productId: product.id } },
          select: { id: true },
        });
        if (!hasPolicy) await upsertMinStock(product.id, minStock);
      }
      await applyImportedStock(product.id, stockQty);
      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_UPDATE",
        entity: "Product",
        entityId: product.id,
        before: toJson({ isDeleted: product.isDeleted }),
        after: toJson({
          isDeleted: false,
          connectedStoreId: input.storeId,
          importBatchId: input.batchId ?? null,
          preservedProductFields: true,
        }),
        requestId: input.requestId,
      });
      results.push({ sku, action: "connected" });
      continue;
    }
    const rowRequestsSkip = rowDecision?.action === "skip";
    const rowRequestsCreate = rowDecision?.action === "create";
    const rowRequestsUpdate = rowDecision?.action === "update";
    const shouldUseMatchedExisting =
      productImportMatchIsExisting(importMatch) &&
      existingBehavior !== "skip" &&
      !rowRequestsCreate;
    const decisionExistingId =
      rowRequestsUpdate && rowDecision?.existingProductId ? rowDecision.existingProductId : null;
    const matchedExistingId = shouldUseMatchedExisting ? (importMatch.product?.id ?? null) : null;
    const existingId = decisionExistingId ?? matchedExistingId;
    const existing = existingId
      ? await tx.product.findFirst({
          where: {
            id: existingId,
            organizationId: input.organizationId,
            ...(matchingStoreId
              ? {
                  storeProducts: {
                    some: {
                      storeId: matchingStoreId,
                      isActive: true,
                    },
                  },
                }
              : {}),
          },
        })
      : null;

    if (
      rowRequestsSkip ||
      productImportMatchIsBlocking(importMatch) ||
      (importMatch.reason === "possible_duplicate" && !rowRequestsUpdate && !rowRequestsCreate) ||
      (productImportMatchIsExisting(importMatch) &&
        existingBehavior === "skip" &&
        !rowRequestsUpdate)
    ) {
      results.push({ sku, action: "skipped" });
      continue;
    }

    const baseUnit =
      shouldApplyField("unit") && unitCode
        ? await ensureUnitByCode(tx, input.organizationId, unitCode)
        : null;
    if (shouldApplyField("barcodes")) {
      await ensureBarcodesAvailable(tx, input.organizationId, barcodes, existing?.id);
    }
    if (shouldApplyField("category")) {
      for (const category of normalizedRowCategories) {
        await ensureProductCategory(tx, {
          organizationId: input.organizationId,
          name: category,
        });
      }
    }

    if (existing) {
      const updateData: Prisma.ProductUpdateInput = {};
      const name = row.name?.trim();
      if (shouldApplyField("name") && name) {
        updateData.name = name;
      }
      if (
        shouldApplyField("category") &&
        (normalizedRowCategories.length || overwriteEmptyValues)
      ) {
        updateData.category = resolvePrimaryProductCategory(normalizedRowCategories);
        updateData.categories = normalizedRowCategories;
      }
      if (shouldApplyField("description")) {
        const description = normalizeImportText(row.description);
        if (description || (overwriteEmptyValues && row.description !== undefined)) {
          updateData.description = description;
        }
      }
      if (shouldApplyField("unit") && unitCode) {
        if (!baseUnit) {
          throw new AppError("unitRequired", "BAD_REQUEST", 400);
        }
        updateData.unit = baseUnit.code;
        updateData.baseUnit = { connect: { id: baseUnit.id } };
      }
      if (shouldApplyField("basePriceKgs") && basePriceKgs !== undefined) {
        updateData.basePriceKgs = basePriceKgs;
      }
      if (shouldApplyField("photoUrl") && (images.length || overwriteEmptyValues)) {
        updateData.photoUrl = photoUrl;
      }
      if (!isUpdateSelectedMode) {
        updateData.isDeleted = false;
      }

      if (Object.keys(updateData).length > 0) {
        await tx.product.update({
          where: { id: existing.id },
          data: updateData,
        });
      }

      if (shouldApplyField("photoUrl") && (images.length || overwriteEmptyValues)) {
        await syncProductImages(tx, input.organizationId, existing.id, images);
      }

      if (shouldApplyField("variants") && variants.length) {
        await upsertImportVariants(existing.id, variants);
      } else if (rowColor) {
        await applyImportColorToExistingVariants(existing.id, rowColor);
      }

      if (shouldApplyField("barcodes") && (barcodes.length || overwriteEmptyValues)) {
        const existingBarcodes = await tx.productBarcode.findMany({
          where: { productId: existing.id },
          select: { id: true, value: true },
        });
        const existingValues = new Map(
          existingBarcodes.map((barcode) => [barcode.value, barcode.id]),
        );
        const nextValues = new Set(barcodes);
        const toRemove = existingBarcodes.filter((barcode) => !nextValues.has(barcode.value));
        const toAdd = barcodes.filter((value) => !existingValues.has(value));

        if (toRemove.length) {
          await tx.productBarcode.deleteMany({
            where: { id: { in: toRemove.map((barcode) => barcode.id) } },
          });
        }
        for (const value of toAdd) {
          const barcode = await tx.productBarcode.create({
            data: {
              organizationId: input.organizationId,
              productId: existing.id,
              value,
            },
          });
          await recordImportedEntity("ProductBarcode", barcode.id);
        }
      }

      for (const store of stores) {
        await assignProductToStore(tx, {
          organizationId: input.organizationId,
          storeId: store.id,
          productId: existing.id,
          actorId: input.actorId,
        });
      }
      await ensureBaseSnapshots(tx, input.organizationId, existing.id, stores);
      await saveImportedStorePrices(existing.id, { retailPriceKgs: basePriceKgs, wholesalePriceKgs });
      if (
        (shouldApplyField("avgCostKgs") || shouldApplyField("purchasePriceKgs")) &&
        resolvedBaseCost !== undefined
      ) {
        await setBaseCost(existing.id, resolvedBaseCost);
      }
      if (shouldApplyField("minStock")) {
        await upsertMinStock(existing.id, minStock);
      }
      await applyImportedStock(existing.id, stockQty);

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_UPDATE",
        entity: "Product",
        entityId: existing.id,
        before: toJson(existing),
        after: toJson({ ...existing, ...row }),
        requestId: input.requestId,
      });

      results.push({ sku, action: "updated" });
    } else {
      if (isUpdateSelectedMode) {
        results.push({ sku, action: "skipped" });
        continue;
      }
      const name = row.name?.trim();
      if (!name) {
        throw new AppError("nameRequired", "BAD_REQUEST", 400);
      }
      if (!unitCode) {
        throw new AppError("unitRequired", "BAD_REQUEST", 400);
      }
      const resolvedBaseUnit =
        baseUnit ?? (await ensureUnitByCode(tx, input.organizationId, unitCode));

      const product = await tx.product.create({
        data: {
          organizationId: input.organizationId,
          sku,
          name,
          category: resolvePrimaryProductCategory(normalizedRowCategories),
          categories: normalizedRowCategories,
          unit: resolvedBaseUnit.code,
          baseUnitId: resolvedBaseUnit.id,
          basePriceKgs: basePriceKgs ?? null,
          description: row.description ?? null,
          photoUrl: photoUrl ?? null,
        },
      });

      await recordImportedEntity("Product", product.id);

      if (images.length) {
        await tx.productImage.createMany({
          data: images.map((image) => ({
            organizationId: input.organizationId,
            productId: product.id,
            url: image.url,
            position: image.position,
          })),
        });
      }

      for (const value of barcodes) {
        const barcode = await tx.productBarcode.create({
          data: {
            organizationId: input.organizationId,
            productId: product.id,
            value,
          },
        });
        await recordImportedEntity("ProductBarcode", barcode.id);
      }

      for (const store of stores) {
        await assignProductToStore(tx, {
          organizationId: input.organizationId,
          storeId: store.id,
          productId: product.id,
          actorId: input.actorId,
          direct: store.id === matchingStoreId,
        });
      }
      await ensureBaseSnapshots(tx, input.organizationId, product.id, stores);
      await saveImportedStorePrices(product.id, { retailPriceKgs: basePriceKgs, wholesalePriceKgs });
      if (resolvedBaseCost !== undefined) {
        await setBaseCost(product.id, resolvedBaseCost);
      }
      if (shouldApplyField("minStock")) {
        await upsertMinStock(product.id, minStock);
      }
      if (shouldApplyField("variants") && variants.length) {
        await upsertImportVariants(product.id, variants);
      }
      await applyImportedStock(product.id, stockQty);

      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "PRODUCT_CREATE",
        entity: "Product",
        entityId: product.id,
        before: null,
        after: toJson(product),
        requestId: input.requestId,
      });

      results.push({ sku, action: "created" });
    }
  }

  return results;
};

export const importProducts = async (input: ImportProductsInput) =>
  prisma
    .$transaction(async (tx) => importProductsTx(tx, input), {
      maxWait: 10_000,
      timeout: resolveImportTransactionTimeout(),
    })
    .then(async (result) => {
      await publishAssortmentChange(input.organizationId);
      return result;
    });

export type ArchiveProductInput = {
  productId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
};

export const archiveProduct = async (input: ArchiveProductInput) =>
  prisma.$transaction(async (tx) => {
    const before = await tx.product.findUnique({ where: { id: input.productId } });
    if (!before || before.organizationId !== input.organizationId) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }

    const product = await tx.product.update({
      where: { id: input.productId },
      data: { isDeleted: true },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_ARCHIVE",
      entity: "Product",
      entityId: product.id,
      before: toJson(before),
      after: toJson(product),
      requestId: input.requestId,
    });

    return product;
  });

export type RestoreProductInput = {
  productId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
};

export const restoreProduct = async (input: RestoreProductInput) =>
  prisma.$transaction(async (tx) => {
    const before = await tx.product.findUnique({ where: { id: input.productId } });
    if (!before || before.organizationId !== input.organizationId) {
      throw new AppError("productNotFound", "NOT_FOUND", 404);
    }

    if (before.isDeleted) {
      if (before.isBundle) await assertFeatureCanBeConfigured(input.organizationId, "bundles", tx);
      await assertCapacity({
        organizationId: input.organizationId,
        kind: "products",
        add: 1,
        db: tx,
      });
    }

    const product = await tx.product.update({
      where: { id: input.productId },
      data: { isDeleted: false },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_RESTORE",
      entity: "Product",
      entityId: product.id,
      before: toJson(before),
      after: toJson(product),
      requestId: input.requestId,
    });

    return product;
  });

export type DeleteProductInput = {
  productId: string;
  organizationId: string;
  actorId: string;
  requestId: string;
  reviewToken?: string;
  idempotencyKey?: string;
};

export const deleteProduct = async (input: DeleteProductInput) => {
  const result = await prisma.$transaction(
    async (tx) => {
      const run = () => deleteProductRecords(tx, input);
      if (!input.idempotencyKey) return run();
      const actor = await tx.user.findFirst({
        where: {
          id: input.actorId,
          organizationId: input.organizationId,
          isActive: true,
          role: "ADMIN",
        },
        select: { id: true },
      });
      if (!actor) throw new AppError("forbidden", "FORBIDDEN", 403);
      return (
        await withIdempotency(
          tx,
          {
            key: input.idempotencyKey,
            route: "products.deletePermanent",
            userId: input.actorId,
            request: toJson({
              organizationId: input.organizationId,
              productId: input.productId,
              reviewToken: input.reviewToken,
            }),
          },
          run,
        )
      ).result;
    },
    { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 },
  );
  await publishProductChange(input.organizationId, input.productId, result.storeIds);
  return { id: result.id };
};

const deleteProductRecords = async (tx: Prisma.TransactionClient, input: DeleteProductInput) => {
  await lockAssortment(tx, input.organizationId);
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${input.productId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const corrections = input.reviewToken && input.idempotencyKey
    ? await assertProductDeletionReview(tx, input, input.reviewToken)
    : [];
  const before = await tx.product.findUnique({
    where: { id: input.productId },
    include: { storeProducts: true, catalogMemberships: true, assortmentGrants: true },
  });
  if (!before || before.organizationId !== input.organizationId) {
    throw new AppError("productNotFound", "NOT_FOUND", 404);
  }

  const affectedStores = await tx.storeProduct.findMany({
    where: { organizationId: input.organizationId, productId: input.productId },
    select: { storeId: true },
  });

  if (
    (await tx.priceBookEntry.count({
      where: { organizationId: input.organizationId, productId: input.productId },
    })) ||
    (await tx.priceBookStoreItem.count({
      where: { organizationId: input.organizationId, productId: input.productId },
    }))
  ) {
    throw new AppError("priceBookProductInUse", "CONFLICT", 409);
  }

  const [
      stockMovementsCount,
      purchaseOrderLinesCount,
      customerOrderLinesCount,
      saleReturnLinesCount,
      stockCountLinesCount,
      stockLotsCount,
      nonZeroSnapshotsCount,
      bundleParentsCount,
    ] = await Promise.all([
      tx.stockMovement.count({ where: { productId: input.productId } }),
      tx.purchaseOrderLine.count({ where: { productId: input.productId } }),
      tx.customerOrderLine.count({ where: { productId: input.productId } }),
      tx.saleReturnLine.count({ where: { productId: input.productId } }),
      tx.stockCountLine.count({ where: { productId: input.productId } }),
      tx.stockLot.count({ where: { productId: input.productId } }),
      tx.inventorySnapshot.count({
        where: {
          productId: input.productId,
          OR: [{ onHand: { not: 0 } }, { onOrder: { not: 0 } }],
        },
      }),
      tx.productBundleComponent.count({
        where: {
          organizationId: input.organizationId,
          componentProductId: input.productId,
        },
      }),
    ]);

  if (
      stockMovementsCount !== corrections.length ||
      purchaseOrderLinesCount > 0 ||
      customerOrderLinesCount > 0 ||
      saleReturnLinesCount > 0 ||
      stockCountLinesCount > 0 ||
      stockLotsCount > 0 ||
      nonZeroSnapshotsCount > 0 ||
      bundleParentsCount > 0
    ) {
      throw new AppError("productDeleteBlockedByHistory", "CONFLICT", 409);
    }

  const [catalogSelections, ruleSelections] = await Promise.all([
    tx.storeCatalog.findMany({
      where: {
        store: { organizationId: input.organizationId },
        selectedProductIds: { has: input.productId },
      },
      select: { storeId: true, catalogId: true, selectedProductIds: true },
    }),
    tx.assortmentRule.findMany({
      where: { organizationId: input.organizationId, selectedProductIds: { has: input.productId } },
      select: { id: true, selectedProductIds: true },
    }),
  ]);
  // Keep the exact signed rows in PRODUCT_DELETE. A stale review or a failed
  // audit rolls back the entire removal, including the idempotency receipt.
  if (corrections.length) {
    const removed = await tx.stockMovement.deleteMany({
      where: {
        productId: input.productId,
        store: { organizationId: input.organizationId },
        type: "ADJUSTMENT",
        id: { in: corrections.map((row) => row.id) },
      },
    });
    if (removed.count !== corrections.length) {
      throw new AppError("productDeletionStale", "CONFLICT", 409);
    }
  }
  await tx.$executeRaw`UPDATE "StoreCatalog" sc SET "selectedProductIds" = array_remove(sc."selectedProductIds", ${input.productId}), "updatedAt" = NOW() FROM "Store" s WHERE sc."storeId" = s.id AND s."organizationId" = ${input.organizationId} AND ${input.productId} = ANY(sc."selectedProductIds")`;
  await tx.$executeRaw`UPDATE "AssortmentRule" SET "selectedProductIds" = array_remove("selectedProductIds", ${input.productId}), "updatedAt" = NOW() WHERE "organizationId" = ${input.organizationId} AND ${input.productId} = ANY("selectedProductIds")`;
  await tx.assortmentGrant.deleteMany({
    where: { productId: input.productId, rule: { organizationId: input.organizationId } },
  });
  await tx.productCatalogProduct.deleteMany({
    where: { productId: input.productId, catalog: { organizationId: input.organizationId } },
  });
  await tx.productImageStudioJob.updateMany({
      where: { organizationId: input.organizationId, productId: input.productId },
      data: { productId: null },
    });
  await tx.productBundleComponent.deleteMany({
    where: { organizationId: input.organizationId, bundleProductId: input.productId },
  });
  await tx.variantAttributeValue.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.storePrice.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productCost.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.reorderPolicy.deleteMany({ where: { productId: input.productId } });
  await tx.forecastSnapshot.deleteMany({ where: { productId: input.productId } });
  await tx.inventorySnapshot.deleteMany({ where: { productId: input.productId } });
  await tx.storeProduct.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productComplianceFlags.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.mMarketIncludedProduct.deleteMany({
    where: { orgId: input.organizationId, productId: input.productId },
  });
  await tx.bakaiStoreIncludedProduct.deleteMany({
    where: { orgId: input.organizationId, productId: input.productId },
  });
  await tx.bakaiStoreProductSyncState.deleteMany({
    where: { orgId: input.organizationId, productId: input.productId },
  });
  await tx.oMarketIncludedProduct.deleteMany({
    where: { orgId: input.organizationId, productId: input.productId },
  });
  await tx.oMarketProductSyncState.deleteMany({
    where: { orgId: input.organizationId, productId: input.productId },
  });
  await tx.bazaarCatalogHiddenProduct.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productImage.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productBarcode.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productPack.deleteMany({
    where: { organizationId: input.organizationId, productId: input.productId },
  });
  await tx.productVariant.deleteMany({ where: { productId: input.productId } });
  await tx.product.delete({ where: { id: input.productId } });

  await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "PRODUCT_DELETE",
      entity: "Product",
      entityId: input.productId,
      before: toJson({ ...before, catalogSelections, ruleSelections, stockMovements: corrections }),
      after: null,
      requestId: input.requestId,
    });

  return { id: input.productId, storeIds: affectedStores.map((s) => s.storeId) };
};
