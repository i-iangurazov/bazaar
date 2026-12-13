import { directMMarketPhoto, mMarketPhotoSources, MMARKET_REQUIRED_PHOTOS } from "./mMarketPhotoSource";
import { prepareMMarketPhotos } from "./mMarketPhotos";
import { withAiOperationBudget } from "@/server/billing/aiOperationBudget";
import {
  reserveSubscriptionUsageBatch,
  resumeSubscriptionUsage,
  startSubscriptionUsage,
  settleSubscriptionUsageBatch,
} from "@/server/billing/subscriptionUsage";
import {
  assertMarketplaceFeature,
  claimMarketplaceChannel,
  releaseMarketplaceChannelIfUnused,
  authorizeMarketplaceExchange,
} from "./marketplaceSubscription";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

import {
  MMarketEnvironment,
  MMarketExportJobStatus,
  MMarketIntegrationStatus,
  MMarketLastSyncStatus,
  Prisma,
  type PrismaClient,
} from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { assertExternalProviderCallAllowed } from "@/server/config/runtime";
import { AppError } from "@/server/services/errors";
import { runJob, type JobPayload } from "@/server/jobs";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { toJson } from "@/server/services/json";
import { writeAuditLog } from "@/server/services/audit";
import { normalizeProductImageUrl } from "@/server/services/productImageStorage";
import {
  bulkGenerateProductDescriptions,
  bulkUpdateProductCategory,
} from "@/server/services/products";
import {
  inferProductSpecValueFromMetadata,
} from "@/server/services/productContentGeneration";
import { matchProductSpecOption, suggestProductSpecsFromImages } from "@/server/services/productSpecSuggestions";
import { setCategoryTemplate } from "@/server/services/categoryTemplates";
import { resolveStrictStoreSellingPrice } from "@/server/services/storeSellingPrice";
import {
  MMARKET_IMPORT_ENDPOINTS,
  MMARKET_REQUEST_TIMEOUT_MS,
  MMarketRemoteError,
  sendMMarketPayload,
} from "./mMarketProvider";

export { MMARKET_IMPORT_ENDPOINTS } from "./mMarketProvider";

const MMARKET_SPECS_ENDPOINTS: Partial<Record<MMarketEnvironment, string>> = {
  DEV: process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV?.trim() || "",
  PROD: process.env.MMARKET_SPECS_KEYS_ENDPOINT_PROD?.trim() || "",
};

const MMARKET_EXPORT_COOLDOWN_MS = 15 * 60 * 1000;
export const MMARKET_EXPORT_JOB_NAME = "mmarket-export";
const MMARKET_SPEC_REQUEST_TIMEOUT_MS = 5_000;

const parsePositiveIntEnv = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const MMARKET_EXPORT_JOB_TIMEOUT_MS = Math.max(
  MMARKET_REQUEST_TIMEOUT_MS + 30_000,
  parsePositiveIntEnv(process.env.MMARKET_EXPORT_JOB_TIMEOUT_MS, 60 * 60 * 1000),
);

const MMARKET_MIN_NAME_LEN = 7;
const MMARKET_MAX_NAME_LEN = 250;
const MMARKET_MIN_DESCRIPTION_LEN = 50;
const MMARKET_EXPORT_PRICE_MULTIPLIER = 1.1;
const MMARKET_EXPORT_PRICE_SURCHARGE_KGS = 100;
const MMARKET_PRODUCT_SELECTION_AUDIT_ACTION = "MMARKET_PRODUCT_SELECTION_UPDATED";


export type MMarketOverviewStatus = "NOT_CONFIGURED" | "READY" | "ERROR";
export type MMarketProductSelectionFilter = "all" | "included" | "excluded";
export type MMarketProductExportStatus = "EXCLUDED" | "INCLUDED" | "EXPORTED";
export type MMarketExportMode = "ALL_INCLUDED" | "READY_ONLY";

export type MMarketPayloadProduct = {
  sku: string;
  name: string;
  price: number;
  category: string;
  description: string;
  images: string[];
  stock: Array<{ quantity: number; branch_id: string }>;
  specs: Record<string, string>;
  discount?: number | null;
  similar_products_sku?: string[] | null;
};

export type MMarketPayload = {
  products: Array<{
    sku: string;
    name: string;
    price: number;
    category: string;
    description: string;
    images: string[];
    stock: Array<{ quantity: number; branch_id: string }>;
    specs: Record<string, string>;
    discount?: number;
    similar_products_sku?: string[];
  }>;
};

export type MMarketPreflightIssueCode =
  | "NO_PRODUCTS_SELECTED"
  | "MISSING_SKU"
  | "DUPLICATE_SKU"
  | "INVALID_NAME_LENGTH"
  | "MISSING_PRICE"
  | "MISSING_CATEGORY"
  | "SHORT_DESCRIPTION"
  | "INVALID_IMAGES_COUNT"
  | "NON_DIRECT_IMAGE_URL"
  | "MISSING_STOCK_MAPPING"
  | "DUPLICATE_BRANCH_MAPPING"
  | "CONFLICTING_BRANCH_PRICES"
  | "UNSUPPORTED_VARIANT_STOCK"
  | "NO_EXPORTABLE_STOCK"
  | "MISSING_SPECS";

export type MMarketPreflightWarningCode =
  | "SPECS_VALIDATION_SKIPPED"
  | "SPECS_MULTIPLE_VALUES"
  | "SPECS_KEY_UNRECOGNIZED";

export type MMarketPreflightResult = {
  generatedAt: Date;
  canExport: boolean;
  store: {
    storeId: string;
    storeName: string;
    externalStoreId: string | null;
  } | null;
  catalogStores: MMarketStoreMappingContext[];
  summary: {
    mode: "IN_STOCK_ONLY";
    storesTotal: number;
    storesMapped: number;
    productsConsidered: number;
    productsReady: number;
    productsFailed: number;
  };
  blockers: {
    total: number;
    byCode: Partial<Record<MMarketPreflightIssueCode, number>>;
    missingStoreMappings: Array<{ storeId: string; storeName: string }>;
  };
  warnings: {
    total: number;
    byCode: Partial<Record<MMarketPreflightWarningCode, number>>;
    global: MMarketPreflightWarningCode[];
  };
  failedProducts: Array<{
    productId: string;
    sku: string;
    name: string;
    issues: MMarketPreflightIssueCode[];
    warnings: MMarketPreflightWarningCode[];
  }>;
  readyProductIds: string[];
  validationResults: Array<{
    productId: string;
    status: "valid" | "warning" | "invalid";
    errors: MMarketPreflightIssueCode[];
    warnings: MMarketPreflightWarningCode[];
    canExport: boolean;
  }>;
  cooldown: {
    active: boolean;
    remainingSeconds: number;
    nextAllowedAt: Date | null;
  };
  specValidationMode: "REMOTE" | "SEND_AS_IS";
};

type MMarketExportPlan = {
  preflight: MMarketPreflightResult;
  payload: MMarketPayload;
  exportedProductIds: string[];
  payloadStats: Record<string, unknown>;
  errorReport: Record<string, unknown>;
};

type MMarketRemoteErrorResponse = {
  httpStatus: number;
  body: unknown;
  reason: MMarketRemoteError["reason"];
};

type MMarketNetworkErrorDiagnostic = {
  name: string | null;
  message: string | null;
  code: string | null;
};

type MMarketNetworkErrorDetails = {
  error: MMarketNetworkErrorDiagnostic;
  cause: MMarketNetworkErrorDiagnostic | null;
  nested: MMarketNetworkErrorDiagnostic[];
};

type RemoteSpecCatalog = {
  mode: "REMOTE" | "SEND_AS_IS";
  globalWarnings: MMarketPreflightWarningCode[];
  allowedByCategory: Map<string, Set<string>>;
};

type MMarketBulkDescriptionLogger = {
  info: (obj: Record<string, unknown>, msg?: string) => void;
  warn: (obj: Record<string, unknown>, msg?: string) => void;
  error: (obj: Record<string, unknown>, msg?: string) => void;
};

type MMarketBulkSpecsLogger = MMarketBulkDescriptionLogger;

type MMarketBaseTemplateLogger = MMarketBulkDescriptionLogger;

type AutofillSpecKind = "manufacturer" | "model" | "type" | "color";

type AutofillTemplateSpec = {
  attributeKey: string;
  labelRu: string;
  type: "TEXT" | "NUMBER" | "SELECT" | "MULTI_SELECT";
  optionsRu: string[];
  autofillKind: AutofillSpecKind | null;
};

type BulkAutofillSkipReasonCounts = {
  noCategory: number;
  noTemplate: number;
  noSupportedFields: number;
  noResolvedValues: number;
};

type BulkAutofillItemStatus = "success" | "failed" | "skipped";

type BulkAutofillItemResult = {
  productId: string;
  sku: string;
  name: string;
  status: BulkAutofillItemStatus;
  filledValueCount: number;
  errorMessage: string | null;
};

const MMARKET_DEFAULT_MANUFACTURER = process.env.MMARKET_SPECS_DEFAULT_MANUFACTURER?.trim() ?? "";
const MMARKET_DEFAULT_MODEL = process.env.MMARKET_SPECS_DEFAULT_MODEL?.trim() ?? "";
const MMARKET_DEFAULT_UNCATEGORIZED_NAME = "Без категории";
const normalizeSearch = (value?: string | null) => value?.trim() ?? "";
const nonDataImagePattern = /^data:image\//i;
type MMarketDbClient = Prisma.TransactionClient | PrismaClient;

type IntegrationStoreContext = {
  storeId: string;
  storeName: string;
};

type MMarketStoreMappingContext = IntegrationStoreContext & {
  externalStoreId: string;
};

const mMarketListableImageWhere: Prisma.ProductWhereInput = {
  OR: [
    {
      AND: [
        { photoUrl: { not: null } },
        { NOT: { photoUrl: "" } },
        { NOT: { photoUrl: { startsWith: "data:image/" } } },
      ],
    },
    {
      images: {
        some: {
          AND: [{ url: { not: "" } }, { NOT: { url: { startsWith: "data:image/" } } }],
        },
      },
    },
  ],
};

const resolveMMarketListImageUrl = (product: {
  photoUrl: string | null;
  images: Array<{ url: string }>;
}) => {
  for (const candidate of [product.photoUrl, product.images[0]?.url]) {
    const normalized = normalizeProductImageUrl(candidate);
    if (normalized && !nonDataImagePattern.test(normalized)) {
      return normalized;
    }
  }
  return null;
};

const resolveMMarketProductExportStatus = (input: {
  included: boolean;
  lastExportedAt: Date | null;
}): MMarketProductExportStatus => {
  if (!input.included) {
    return "EXCLUDED";
  }
  return input.lastExportedAt ? "EXPORTED" : "INCLUDED";
};

const hasExplicitMMarketProductSelection = async (
  db: MMarketDbClient,
  organizationId: string,
  storeId?: string | null,
) => {
  const scopedSelection = await db.mMarketIncludedProduct.findFirst({
    where: {
      orgId: organizationId,
      storeId: normalizeStoreId(storeId),
    },
    select: { id: true },
  });

  return Boolean(scopedSelection);
};

const MMARKET_BASE_TEMPLATE_DEFINITIONS = [
  {
    key: "mmarket_type",
    labelRu: "Тип",
    labelKg: "Түрү",
    type: "TEXT" as const,
  },
  {
    key: "mmarket_color",
    labelRu: "Цвет",
    labelKg: "Түсү",
    type: "TEXT" as const,
  },
  {
    key: "mmarket_manufacturer",
    labelRu: "Производители",
    labelKg: "Өндүрүүчү",
    type: "TEXT" as const,
  },
  {
    key: "mmarket_model",
    labelRu: "Модель",
    labelKg: "Модели",
    type: "TEXT" as const,
  },
] as const;

const normalizeBranchId = (value?: string | null) => value?.trim() ?? "";

const normalizeStoreId = (value?: string | null) => value?.trim() ?? "";

const resolveIntegrationStoreContext = async (input: {
  organizationId: string;
  storeId?: string | null;
}): Promise<IntegrationStoreContext> => {
  const requestedStoreId = normalizeStoreId(input.storeId);
  if (requestedStoreId) {
    const store = await prisma.store.findFirst({
      where: { id: requestedStoreId, organizationId: input.organizationId },
      select: { id: true, name: true },
    });
    if (!store) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }
    return { storeId: store.id, storeName: store.name };
  }

  const stores = await prisma.store.findMany({
    where: { organizationId: input.organizationId },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 2,
  });
  if (stores.length !== 1) {
    throw new AppError("integrationStoreRequired", "BAD_REQUEST", 400);
  }
  return { storeId: stores[0].id, storeName: stores[0].name };
};

const buildStoreProductWhere = (storeId: string): Prisma.ProductWhereInput => ({
  storeProducts: {
    some: {
      storeId,
      isActive: true,
    },
  },
});

const buildMMarketImageUrls = (inputUrls: string[]) => ({
  nonDirectImageUrls: inputUrls.filter((url) => !directMMarketPhoto(url)),
  exportImageUrls: inputUrls.filter((url) => directMMarketPhoto(url)),
});

const buildMMarketProductListWhere = async (input: {
  organizationId: string;
  storeId: string;
  search?: string;
  selection?: MMarketProductSelectionFilter;
}) => {
  const search = normalizeSearch(input.search);
  const selection = input.selection ?? "all";
  const hasExplicitSelection = await hasExplicitMMarketProductSelection(
    prisma,
    input.organizationId,
    input.storeId,
  );

  const baseWhere: Prisma.ProductWhereInput = {
    organizationId: input.organizationId,
    isDeleted: false,
    ...buildStoreProductWhere(input.storeId),
    ...mMarketListableImageWhere,
  };

  const searchWhere: Prisma.ProductWhereInput = search
    ? {
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { sku: { contains: search, mode: "insensitive" } },
        ],
      }
    : {};

  const selectionWhere: Prisma.ProductWhereInput =
    selection === "excluded"
      ? hasExplicitSelection
        ? {
            mMarketInclusions: {
              none: { orgId: input.organizationId, storeId: input.storeId },
            },
          }
        : {}
      : selection === "included"
        ? hasExplicitSelection
          ? {
              mMarketInclusions: {
                some: { orgId: input.organizationId, storeId: input.storeId },
              },
            }
          : { id: { in: [] } }
        : {};

  return {
    hasExplicitSelection,
    baseWhere,
    where: {
      AND: [baseWhere, searchWhere, selectionWhere],
    } satisfies Prisma.ProductWhereInput,
  };
};

const resolveMMarketExportPrice = (value: number) =>
  Math.round((value * MMARKET_EXPORT_PRICE_MULTIPLIER + MMARKET_EXPORT_PRICE_SURCHARGE_KGS) * 100) /
  100;

const loadMMarketRetailPrices = async (
  db: MMarketDbClient,
  organizationId: string,
  storeIds: string[],
  productIds: string[],
) => {
  const retailPrices = new Map<string, Map<string, Prisma.Decimal>>();
  if (!storeIds.length || !productIds.length) return retailPrices;
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: { retailWholesaleEnabled: true },
  });
  if (!organization?.retailWholesaleEnabled) return retailPrices;
  const rows = await db.storePriceTypes.findMany({
    where: {
      organizationId,
      storeId: { in: storeIds },
      productId: { in: productIds },
      variantKey: "BASE",
      retailPriceKgs: { not: null },
    },
    select: { storeId: true, productId: true, retailPriceKgs: true },
  });
  for (const row of rows) {
    if (row.retailPriceKgs === null) continue;
    const pricesByStore = retailPrices.get(row.productId) ?? new Map<string, Prisma.Decimal>();
    pricesByStore.set(row.storeId, row.retailPriceKgs);
    retailPrices.set(row.productId, pricesByStore);
  }
  return retailPrices;
};

const normalizeSpecLabel = (value?: string | null) =>
  (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

const resolveAutofillKind = (input: {
  labelRu?: string | null;
  attributeKey?: string | null;
}): AutofillSpecKind | null => {
  const values = [normalizeSpecLabel(input.labelRu), normalizeSpecLabel(input.attributeKey)].filter(
    (value) => value.length > 0,
  );

  if (
    values.some(
      (value) =>
        value.includes("производ") ||
        value.includes("бренд") ||
        value.includes("manufacturer") ||
        value.includes("brand") ||
        value.includes("maker"),
    )
  ) {
    return "manufacturer";
  }
  if (values.some((value) => value.includes("модел") || value.includes("model"))) {
    return "model";
  }
  if (
    values.some(
      (value) =>
        value.includes("цвет") ||
        value.includes("расцвет") ||
        value.includes("color") ||
        value.includes("colour"),
    )
  ) {
    return "color";
  }
  if (
    values.some((value) => value.includes("тип") || value.includes("вид") || value.includes("type"))
  ) {
    return "type";
  }
  return null;
};

const parseOptionStrings = (value: Prisma.JsonValue | null) =>
  Array.isArray(value)
    ? value
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0)
    : [];

const toStoredAttributeValue = (type: AutofillTemplateSpec["type"], value: string) => {
  if (type === "MULTI_SELECT") {
    return [value];
  }
  return value;
};

const createBulkAutofillSkipReasonCounts = (): BulkAutofillSkipReasonCounts => ({
  noCategory: 0,
  noTemplate: 0,
  noSupportedFields: 0,
  noResolvedValues: 0,
});

const resolveBulkAutofillFailureReason = (error: unknown) => {
  if (error instanceof AppError) {
    return error.message;
  }
  if (isAbortError(error)) {
    return "aiSpecsTimedOut";
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "aiSpecsGenerationFailed";
};

const normalizeNumber = (value: unknown) => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const toSpecString = (value: unknown): string | null => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const normalized = value
      .map((item) => toSpecString(item))
      .filter((item): item is string => Boolean(item));
    if (!normalized.length) {
      return null;
    }
    return normalized.join(", ");
  }
  return null;
};

const parseJson = (text: string) => {
  try {
    return text.length ? JSON.parse(text) : null;
  } catch {
    return text;
  }
};

const stripSensitiveIntegration = (row: {
  id: string;
  orgId: string;
  status: MMarketIntegrationStatus;
  environment: MMarketEnvironment;
  apiTokenEncrypted: string | null;
  lastSyncAt: Date | null;
  lastSyncStatus: MMarketLastSyncStatus | null;
  lastErrorSummary: string | null;
}) => ({
  id: row.id,
  orgId: row.orgId,
  status: row.status,
  environment: row.environment,
  hasToken: Boolean(row.apiTokenEncrypted),
  lastSyncAt: row.lastSyncAt,
  lastSyncStatus: row.lastSyncStatus,
  lastErrorSummary: row.lastErrorSummary,
});

const toBase64Url = (value: Buffer) => value.toString("base64url");

const fromBase64Url = (value: string) => Buffer.from(value, "base64url");

const resolveTokenSecret = () =>
  process.env.MMARKET_TOKEN_ENCRYPTION_KEY?.trim() || process.env.NEXTAUTH_SECRET?.trim() || "";

const tokenCipherKey = () => {
  const secret = resolveTokenSecret();
  if (!secret) {
    throw new AppError("mMarketTokenSecretMissing", "INTERNAL_SERVER_ERROR", 500);
  }
  return createHash("sha256").update(secret).digest();
};

const encryptToken = (raw: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", tokenCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${toBase64Url(iv)}.${toBase64Url(tag)}.${toBase64Url(encrypted)}`;
};

const decryptToken = (encrypted: string) => {
  const [version, ivPart, tagPart, dataPart] = encrypted.split(".");
  if (version !== "v1" || !ivPart || !tagPart || !dataPart) {
    throw new AppError("mMarketTokenDecryptFailed", "INTERNAL_SERVER_ERROR", 500);
  }
  const decipher = createDecipheriv("aes-256-gcm", tokenCipherKey(), fromBase64Url(ivPart));
  decipher.setAuthTag(fromBase64Url(tagPart));
  const decrypted = Buffer.concat([decipher.update(fromBase64Url(dataPart)), decipher.final()]);
  return decrypted.toString("utf8");
};

const resolveStoredIntegrationStatus = (input: {
  hasToken: boolean;
  hasMappings: boolean;
}) => {
  if (!input.hasToken || !input.hasMappings) {
    return MMarketIntegrationStatus.DISABLED;
  }
  return MMarketIntegrationStatus.READY;
};

const resolveOverviewStatus = (input: {
  integration:
    | {
        status: MMarketIntegrationStatus;
        apiTokenEncrypted: string | null;
      }
    | null
    | undefined;
  hasMappings: boolean;
}) => {
  const hasToken = Boolean(input.integration?.apiTokenEncrypted);
  if (!hasToken || !input.hasMappings) {
    return "NOT_CONFIGURED" as const;
  }
  if (input.integration?.status === MMarketIntegrationStatus.ERROR) {
    return "ERROR" as const;
  }
  return "READY" as const;
};

const addIssue = (issues: MMarketPreflightIssueCode[], issue: MMarketPreflightIssueCode) => {
  if (!issues.includes(issue)) {
    issues.push(issue);
  }
};

const addWarning = (
  warnings: MMarketPreflightWarningCode[],
  warning: MMarketPreflightWarningCode,
) => {
  if (!warnings.includes(warning)) {
    warnings.push(warning);
  }
};

const countByCode = <TCode extends string>(items: Array<{ codes: TCode[] }>) => {
  const counts: Partial<Record<TCode, number>> = {};
  for (const item of items) {
    for (const code of item.codes) {
      counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return counts;
};

const getCooldownSeconds = async (orgId: string, db: MMarketDbClient = prisma) => {
  const runningCutoff = new Date(Date.now() - MMARKET_EXPORT_JOB_TIMEOUT_MS);
  const cooldownCutoff = new Date(Date.now() - MMARKET_EXPORT_COOLDOWN_MS);
  const jobs = await db.mMarketExportJob.findMany({
    where: {
      orgId,
      OR: [
        { status: MMarketExportJobStatus.QUEUED, createdAt: { gte: runningCutoff } },
        {
          status: MMarketExportJobStatus.RUNNING,
          OR: [
            { leaseExpiresAt: { gt: new Date() } },
            {
              leaseExpiresAt: null,
              OR: [{ startedAt: { gte: runningCutoff } }, { startedAt: null, createdAt: { gte: runningCutoff } }],
            },
          ],
        },
        {
          status: { not: MMarketExportJobStatus.RATE_LIMITED },
          finishedAt: { gte: cooldownCutoff },
        },
      ],
    },
    select: { status: true, startedAt: true, finishedAt: true, payloadStatsJson: true },
  });
  let seconds = 0;
  for (const job of jobs) {
    if (!job.finishedAt) {
      seconds = Math.max(seconds, Math.ceil(MMARKET_EXPORT_COOLDOWN_MS / 1_000));
      continue;
    }
    const stats = asRecord(job.payloadStatsJson);
    const sentAt = typeof stats?.dispatchedAt === "string" ? Date.parse(stats.dispatchedAt) : NaN;
    // Jobs from the old browser may have sent stock before this change.
    const legacyTime = stats?.snapshotScope !== "CATALOG" && job.startedAt
      ? (job.status === MMarketExportJobStatus.TIMED_OUT ? job.startedAt : job.finishedAt).getTime()
      : NaN;
    const lastAttempt = Number.isFinite(sentAt) ? sentAt : legacyTime;
    if (Number.isFinite(lastAttempt)) {
      seconds = Math.max(seconds, Math.ceil((lastAttempt + MMARKET_EXPORT_COOLDOWN_MS - Date.now()) / 1_000));
    }
  }
  return seconds;
};

const parseSpecCatalogResponse = (payload: unknown) => {
  const values: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && "results" in payload
      ? Array.isArray((payload as { results?: unknown[] }).results)
        ? ((payload as { results?: unknown[] }).results ?? [])
        : []
      : [];

  const keys = new Set<string>();
  for (const item of values) {
    if (typeof item === "string") {
      const normalized = item.trim();
      if (normalized) {
        keys.add(normalized);
      }
      continue;
    }
    if (!item || typeof item !== "object") {
      continue;
    }
    const candidate = item as { name?: unknown; key?: unknown; label?: unknown };
    const raw =
      (typeof candidate.key === "string" ? candidate.key : undefined) ??
      (typeof candidate.name === "string" ? candidate.name : undefined) ??
      (typeof candidate.label === "string" ? candidate.label : undefined);
    const normalized = raw?.trim() ?? "";
    if (normalized) {
      keys.add(normalized);
    }
  }

  return keys;
};

const loadRemoteSpecCatalog = async (input: {
  environment: MMarketEnvironment;
  token: string | null;
  categories: string[];
}): Promise<RemoteSpecCatalog> => {
  const endpoint = MMARKET_SPECS_ENDPOINTS[input.environment]?.trim() ?? "";
  if (!endpoint || !input.token || !input.categories.length) {
    return {
      mode: "SEND_AS_IS",
      globalWarnings: ["SPECS_VALIDATION_SKIPPED"],
      allowedByCategory: new Map(),
    };
  }

  const origin = new URL(MMARKET_IMPORT_ENDPOINTS[input.environment]).origin;
  const trustedHosts = input.environment === MMarketEnvironment.PROD
    ? [origin, "https://m-market.kg"]
    : [origin];
  let specsUrl: URL;
  try {
    specsUrl = new URL(endpoint);
  } catch {
    return { mode: "SEND_AS_IS", globalWarnings: ["SPECS_VALIDATION_SKIPPED"], allowedByCategory: new Map() };
  }
  if (!trustedHosts.includes(specsUrl.origin) || specsUrl.username || specsUrl.password) {
    return { mode: "SEND_AS_IS", globalWarnings: ["SPECS_VALIDATION_SKIPPED"], allowedByCategory: new Map() };
  }
  const allowedByCategory = new Map<string, Set<string>>();
  assertExternalProviderCallAllowed("m-market");
  for (const category of input.categories) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), MMARKET_SPEC_REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(specsUrl);
      url.searchParams.set("name", category);
      const response = await fetch(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Token ${input.token}`,
        },
        signal: controller.signal,
        redirect: "manual",
      });
      const raw = await response.text();
      const body = parseJson(raw);
      if (!response.ok) {
        return {
          mode: "SEND_AS_IS",
          globalWarnings: ["SPECS_VALIDATION_SKIPPED"],
          allowedByCategory: new Map(),
        };
      }
      allowedByCategory.set(category, parseSpecCatalogResponse(body));
    } catch {
      return {
        mode: "SEND_AS_IS",
        globalWarnings: ["SPECS_VALIDATION_SKIPPED"],
        allowedByCategory: new Map(),
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    mode: "REMOTE",
    globalWarnings: [],
    allowedByCategory,
  };
};

export const buildMMarketPayload = (products: MMarketPayloadProduct[]): MMarketPayload => ({
  products: [...products]
    .sort((a, b) => a.sku.localeCompare(b.sku, "en"))
    .map((product) => {
      const payloadProduct: MMarketPayload["products"][number] = {
        sku: product.sku,
        name: product.name,
        price: product.price,
        category: product.category,
        description: product.description,
        images: [...product.images],
        stock: product.stock.map((entry) => ({
          quantity: Math.max(0, entry.quantity),
          branch_id: entry.branch_id,
        })),
        specs: { ...product.specs },
      };

      const discount = normalizeNumber(product.discount);
      if (discount !== null) {
        payloadProduct.discount = discount;
      }

      const similarSkus = Array.isArray(product.similar_products_sku)
        ? product.similar_products_sku.map((value) => value.trim()).filter(Boolean)
        : [];
      if (similarSkus.length) {
        payloadProduct.similar_products_sku = similarSkus;
      }

      return payloadProduct;
    }),
});

const getPayloadBytes = (payload: MMarketPayload) =>
  Buffer.byteLength(JSON.stringify(payload), "utf8");

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toNullableString = (value: unknown) => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
};

const toNetworkDiagnostic = (value: unknown): MMarketNetworkErrorDiagnostic | null => {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const name = toNullableString(record.name);
  const message = toNullableString(record.message);
  const code = toNullableString(record.code);

  if (!name && !message && !code) {
    return null;
  }

  return {
    name,
    message,
    code,
  };
};

const toNestedDiagnostics = (value: unknown): MMarketNetworkErrorDiagnostic[] => {
  if (value instanceof AggregateError) {
    return Array.from(value.errors)
      .map(toNetworkDiagnostic)
      .filter(Boolean) as MMarketNetworkErrorDiagnostic[];
  }

  const record = asRecord(value);
  if (!record || !Array.isArray(record.errors)) {
    return [];
  }

  return record.errors.map(toNetworkDiagnostic).filter(Boolean) as MMarketNetworkErrorDiagnostic[];
};

const isAbortError = (error: unknown): error is Error =>
  error instanceof Error && error.name === "AbortError";

const resolveMMarketNetworkError = (error: unknown): MMarketNetworkErrorDetails | null => {
  if (
    !(error instanceof Error) ||
    error instanceof AppError ||
    error instanceof MMarketRemoteError ||
    isAbortError(error)
  ) {
    return null;
  }

  const baseError = error as Error & { cause?: unknown };
  const isFetchFailure = baseError.name === "TypeError" && baseError.message === "fetch failed";
  if (!isFetchFailure) {
    return null;
  }

  const errorDiagnostic = toNetworkDiagnostic(baseError);
  const causeValue = baseError.cause;
  const causeDiagnostic = toNetworkDiagnostic(causeValue);
  const nestedDiagnostics = toNestedDiagnostics(causeValue);

  return {
    error: errorDiagnostic ?? {
      name: baseError.name,
      message: baseError.message,
      code: null,
    },
    cause: causeDiagnostic,
    nested: nestedDiagnostics,
  };
};

const formatMMarketNetworkFailureReason = (details: MMarketNetworkErrorDetails) => {
  const preferred = details.cause ?? details.nested[0] ?? details.error;
  const parts = [preferred.code, preferred.message].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );

  if (!parts.length) {
    return "MMarket request failed before receiving a response";
  }

  return `MMarket request failed: ${parts.join(" ")}`;
};

const resolveMMarketExportFailureReason = (
  error: unknown,
  networkError: MMarketNetworkErrorDetails | null = resolveMMarketNetworkError(error),
) => {
  if (error instanceof AppError) {
    return error.message;
  }
  if (isAbortError(error)) {
    return `MMarket request timed out after ${Math.round(MMARKET_REQUEST_TIMEOUT_MS / 1_000)}s`;
  }
  if (networkError) {
    return formatMMarketNetworkFailureReason(networkError);
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "mMarketExportFailed";
};

const buildMMarketErrorReport = (input: {
  environment: MMarketEnvironment;
  requestIdempotencyKey?: string;
  preflight: MMarketPreflightResult;
  payload: MMarketPayload;
  payloadBytes: number;
  payloadStats: Record<string, unknown>;
  reason?: string;
  photoIssue?: Record<string, unknown>;
  remoteResponse?: MMarketRemoteErrorResponse | null;
  networkError?: MMarketNetworkErrorDetails | null;
}) => ({
  generatedAt: input.preflight.generatedAt.toISOString(),
  environment: input.environment,
  endpoint: MMARKET_IMPORT_ENDPOINTS[input.environment],
  requestIdempotencyKey: input.requestIdempotencyKey,
  reason: input.reason,
  ...(input.photoIssue ? { photoIssue: input.photoIssue } : {}),
  store: input.preflight.store,
  payloadBytes: input.payloadBytes,
  summary: input.preflight.summary,
  blockers: input.preflight.blockers,
  warnings: input.preflight.warnings,
  failedProducts: input.preflight.failedProducts,
  payloadStats: input.payloadStats,
  payload: input.payload,
  specValidationMode: input.preflight.specValidationMode,
  remoteResponse: input.remoteResponse ?? null,
  networkError: input.networkError ?? null,
});

const readMMarketCatalog = (organizationId: string, storeId?: string) =>
  prisma.$transaction(async (tx) => {
    const [mappings, included] = await Promise.all([
      tx.mMarketBranchMapping.findMany({
        where: { orgId: organizationId, store: { organizationId }, ...(storeId ? { storeId } : {}) },
        select: { storeId: true, mmarketBranchId: true, store: { select: { name: true } } },
        orderBy: { storeId: "asc" },
      }),
      tx.$queryRaw<Array<{
        productId: string;
        storeId: string;
        storeName: string;
        lastExportedAt: Date | null;
      }>>(Prisma.sql`
        SELECT i."productId", i."storeId", s.name AS "storeName", i."lastExportedAt"
        FROM "MMarketIncludedProduct" i
        JOIN "Store" s ON s.id = i."storeId" AND s."organizationId" = i."orgId"
        JOIN "Product" p ON p.id = i."productId" AND p."organizationId" = i."orgId" AND NOT p."isDeleted"
        JOIN "StoreProduct" a ON a."storeId" = i."storeId" AND a."productId" = i."productId"
          AND a."organizationId" = i."orgId" AND a."isActive"
        WHERE i."orgId" = ${organizationId}
        ${storeId ? Prisma.sql`AND i."storeId" = ${storeId}` : Prisma.empty}
        ORDER BY i."productId", i."storeId"
      `),
    ]);
    const mappedStores = mappings.flatMap(({ storeId, mmarketBranchId, store }) => {
      const externalStoreId = normalizeBranchId(mmarketBranchId);
      return externalStoreId ? [{ storeId, storeName: store.name, externalStoreId }] : [];
    });
    const storeIds = mappedStores.map((store) => store.storeId);
    const mappedStoreIds = new Set(storeIds);
    const missingMappings = new Map<string, { storeId: string; storeName: string }>();
    const includedStoresByProduct = new Map<string, Set<string>>();
    const productIdsToSend = new Set<string>();
    for (const row of included) {
      const includedStores = includedStoresByProduct.get(row.productId) ?? new Set<string>();
      includedStores.add(row.storeId);
      includedStoresByProduct.set(row.productId, includedStores);
      if (!mappedStoreIds.has(row.storeId)) {
        missingMappings.set(row.storeId, { storeId: row.storeId, storeName: row.storeName });
      } else if (row.lastExportedAt) {
        productIdsToSend.add(row.productId);
      }
    }
    const selectedProductIds = Array.from(includedStoresByProduct.keys());
    const stockRows = await tx.inventorySnapshot.findMany({
      where: {
        productId: { in: selectedProductIds },
        storeId: { in: storeIds },
        onHand: { gt: 0 },
        OR: [{ variantKey: "BASE", variantId: null }, { variant: { isActive: true } }],
      },
      select: { productId: true, storeId: true, variantId: true, onHand: true },
    });
    const stockByProductStore = new Map<string, Map<string, number>>();
    const variantStockProductIds = new Set<string>();
    for (const row of stockRows) {
      if (!includedStoresByProduct.get(row.productId)?.has(row.storeId)) continue;
      productIdsToSend.add(row.productId);
      if (row.variantId) {
        variantStockProductIds.add(row.productId);
      } else {
        const perStore = stockByProductStore.get(row.productId) ?? new Map<string, number>();
        perStore.set(row.storeId, row.onHand);
        stockByProductStore.set(row.productId, perStore);
      }
    }
    const productIds = Array.from(productIdsToSend);
    const products = await tx.product.findMany({
      where: { organizationId, id: { in: productIds }, isDeleted: false },
      select: {
        id: true,
        sku: true,
        name: true,
        category: true,
        basePriceKgs: true,
        storePrices: {
          where: { organizationId, storeId: { in: storeIds }, variantKey: "BASE" },
          select: { storeId: true, priceKgs: true },
        },
        description: true,
        photoUrl: true,
        images: {
          select: { url: true, position: true },
          orderBy: [{ position: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [{ sku: "asc" }, { id: "asc" }],
    });
    const categories = Array.from(new Set(
      products.map((product) => product.category?.trim() ?? "").filter(Boolean),
    ));
    const [categoryTemplates, variantValues, retailPrices] = await Promise.all([
      tx.categoryAttributeTemplate.findMany({
        where: { organizationId, category: { in: categories } },
        select: { category: true, attributeKey: true, definition: { select: { labelRu: true } } },
        orderBy: [{ category: "asc" }, { order: "asc" }, { attributeKey: "asc" }],
      }),
      tx.variantAttributeValue.findMany({
        where: { organizationId, productId: { in: productIds } },
        select: { productId: true, key: true, value: true },
        orderBy: [{ productId: "asc" }, { key: "asc" }, { variantId: "asc" }],
      }),
      loadMMarketRetailPrices(tx, organizationId, storeIds, productIds),
    ]);
    return {
      mappedStores,
      missingStoreMappings: Array.from(missingMappings.values()).sort((a, b) => a.storeId.localeCompare(b.storeId)),
      includedStoresByProduct,
      stockByProductStore,
      variantStockProductIds,
      products,
      categories,
      categoryTemplates,
      variantValues,
      retailPrices,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });

const buildMMarketExportPlan = async (input: {
  organizationId: string;
  storeId?: string | null;
  environment: MMarketEnvironment;
  token: string | null;
  catalog?: boolean;
}): Promise<MMarketExportPlan> => {
  const storeContext = input.catalog ? null : await resolveIntegrationStoreContext(input);
  const {
    mappedStores, missingStoreMappings, includedStoresByProduct, stockByProductStore,
    variantStockProductIds, products, categories, categoryTemplates, variantValues, retailPrices,
  } = await readMMarketCatalog(input.organizationId, storeContext?.storeId);
  const activeIncludedCount = includedStoresByProduct.size;
  const duplicateBranchMappings = mappedStores.length !== new Set(mappedStores.map((store) => store.externalStoreId)).size;
  const requiredSpecs = new Map<string, string>(
    MMARKET_BASE_TEMPLATE_DEFINITIONS.map((definition) => [normalizeSpecLabel(definition.labelRu), definition.labelRu]),
  );
  requiredSpecs.set("производитель", "Производители");
  requiredSpecs.set("модели", "Модель");
  const remoteSpecCatalog = await loadRemoteSpecCatalog({
    environment: input.environment,
    token: input.token,
    categories,
  });

  const templateSpecsByCategory = new Map<
    string,
    Array<{ attributeKey: string; specKey: string }>
  >();
  for (const template of categoryTemplates) {
    const label = template.definition?.labelRu?.trim() || template.attributeKey;
    const specKey = requiredSpecs.get(normalizeSpecLabel(label)) ?? label;
    if (!specKey) {
      continue;
    }
    const list = templateSpecsByCategory.get(template.category) ?? [];
    if (!list.some((item) => item.attributeKey === template.attributeKey)) {
      list.push({
        attributeKey: template.attributeKey,
        specKey,
      });
      templateSpecsByCategory.set(template.category, list);
    }
  }

  const specValuesByProduct = new Map<string, Map<string, string[]>>();
  for (const valueRow of variantValues) {
    const value = toSpecString(valueRow.value);
    if (!value) {
      continue;
    }
    const byKey = specValuesByProduct.get(valueRow.productId) ?? new Map<string, string[]>();
    const existing = byKey.get(valueRow.key) ?? [];
    if (!existing.includes(value)) {
      existing.push(value);
      byKey.set(valueRow.key, existing);
      specValuesByProduct.set(valueRow.productId, byKey);
    }
  }

  const seenSkus = new Set<string>();
  const readyProducts: MMarketPayloadProduct[] = [];
  const exportedProductIds: string[] = [];
  const failedProducts: MMarketPreflightResult["failedProducts"] = [];
  const validationResults: MMarketPreflightResult["validationResults"] = [];

  for (const product of products) {
    const sku = product.sku?.trim() ?? "";
    const name = product.name?.trim() ?? "";
    const category = product.category?.trim() ?? "";
    const description = product.description?.trim() ?? "";
    const stockRowsForProduct = stockByProductStore.get(product.id) ?? new Map<string, number>();
    const positiveStoreIds = Array.from(stockRowsForProduct.keys());
    const pricingStoreIds = positiveStoreIds.length
      ? positiveStoreIds
      : Array.from(includedStoresByProduct.get(product.id) ?? []);
    const pricesByStore = new Map(product.storePrices.map((row) => [row.storeId, row.priceKgs]));
    const prices = pricingStoreIds.map((storeId) => {
      const { price } = resolveStrictStoreSellingPrice({
        enabled: true,
        mode: "RETAIL",
        standard: pricesByStore.get(storeId) ?? product.basePriceKgs,
        retail: retailPrices.get(product.id)?.get(storeId),
      });
      return price?.toNumber() ?? null;
    });

    const issues: MMarketPreflightIssueCode[] = [];
    const warnings: MMarketPreflightWarningCode[] = [];

    if (!sku) {
      addIssue(issues, "MISSING_SKU");
    } else {
      const normalizedSku = sku.toUpperCase();
      if (seenSkus.has(normalizedSku)) {
        addIssue(issues, "DUPLICATE_SKU");
      }
      seenSkus.add(normalizedSku);
    }

    if (name.length < MMARKET_MIN_NAME_LEN || name.length > MMARKET_MAX_NAME_LEN) {
      addIssue(issues, "INVALID_NAME_LENGTH");
    }

    if (!prices.length || prices.some((price) => price === null || !Number.isFinite(price) || price < 0)) {
      addIssue(issues, "MISSING_PRICE");
    }
    if (new Set(prices).size > 1) {
      addIssue(issues, "CONFLICTING_BRANCH_PRICES");
    }
    if (variantStockProductIds.has(product.id)) {
      addIssue(issues, "UNSUPPORTED_VARIANT_STOCK");
    }

    if (!category) {
      addIssue(issues, "MISSING_CATEGORY");
    }

    if (description.length < MMARKET_MIN_DESCRIPTION_LEN) {
      addIssue(issues, "SHORT_DESCRIPTION");
    }

    const imageUrls = mMarketPhotoSources(product);
    const { nonDirectImageUrls, exportImageUrls } = buildMMarketImageUrls(imageUrls);
    if (nonDirectImageUrls.length > 0) {
      addIssue(issues, "NON_DIRECT_IMAGE_URL");
    }
    if (exportImageUrls.length < MMARKET_REQUIRED_PHOTOS) {
      addIssue(issues, "INVALID_IMAGES_COUNT");
    }

    if (!mappedStores.length || missingStoreMappings.length > 0) {
      addIssue(issues, "MISSING_STOCK_MAPPING");
    }

    const stockPayload = mappedStores.map(({ storeId, externalStoreId }) => ({
      quantity: Math.max(0, stockRowsForProduct.get(storeId) ?? 0),
      branch_id: externalStoreId,
    }));

    const categoryTemplateSpecs = category ? (templateSpecsByCategory.get(category) ?? []) : [];
    const valueMap = specValuesByProduct.get(product.id) ?? new Map<string, string[]>();
    const specs: Record<string, string> = {};

    if (!categoryTemplateSpecs.length) {
      addIssue(issues, "MISSING_SPECS");
    } else {
      let hasMissingSpecValue = false;
      for (const templateSpec of categoryTemplateSpecs) {
        const values = valueMap.get(templateSpec.attributeKey) ?? [];
        if (!values.length) {
          hasMissingSpecValue = true;
          continue;
        }
        if (!(templateSpec.specKey in specs)) {
          specs[templateSpec.specKey] = values[0] ?? "";
        }
        if (values.length > 1) {
          addWarning(warnings, "SPECS_MULTIPLE_VALUES");
        }
      }
      if (hasMissingSpecValue || !Object.keys(specs).length) {
        addIssue(issues, "MISSING_SPECS");
      }
    }
    if (MMARKET_BASE_TEMPLATE_DEFINITIONS.some((definition) => !specs[definition.labelRu])) {
      addIssue(issues, "MISSING_SPECS");
    }

    if (category && Object.keys(specs).length && remoteSpecCatalog.mode === "REMOTE") {
      const allowedKeys = remoteSpecCatalog.allowedByCategory.get(category);
      if (allowedKeys && allowedKeys.size > 0) {
        const hasUnknownKey = Object.keys(specs).some((key) => !allowedKeys.has(key));
        if (hasUnknownKey) {
          addWarning(warnings, "SPECS_KEY_UNRECOGNIZED");
        }
      }
    }

    if (issues.length > 0) {
      failedProducts.push({
        productId: product.id,
        sku,
        name,
        issues,
        warnings,
      });
      validationResults.push({
        productId: product.id,
        status: "invalid",
        errors: issues,
        warnings,
        canExport: false,
      });
      continue;
    }

    validationResults.push({
      productId: product.id,
      status: warnings.length ? "warning" : "valid",
      errors: [],
      warnings,
      canExport: true,
    });
    readyProducts.push({
      sku,
      name,
      price: resolveMMarketExportPrice(prices[0] ?? 0),
      category,
      description,
      images: exportImageUrls,
      stock: stockPayload,
      specs,
    });
    exportedProductIds.push(product.id);
  }

  const payload = buildMMarketPayload(readyProducts);
  const blockerCounts = countByCode(failedProducts.map((item) => ({ codes: item.issues })));
  if (activeIncludedCount === 0) {
    blockerCounts.NO_PRODUCTS_SELECTED = 1;
  } else if (!products.length) {
    blockerCounts.NO_EXPORTABLE_STOCK = 1;
  }
  if (duplicateBranchMappings) blockerCounts.DUPLICATE_BRANCH_MAPPING = 1;
  if (missingStoreMappings.length > 0) blockerCounts.MISSING_STOCK_MAPPING = missingStoreMappings.length;
  const warningCounts = countByCode(validationResults.map((item) => ({ codes: item.warnings })));
  for (const globalWarning of remoteSpecCatalog.globalWarnings) {
    warningCounts[globalWarning] = (warningCounts[globalWarning] ?? 0) + 1;
  }

  const cooldownSeconds = await getCooldownSeconds(input.organizationId);
  const nextAllowedAt = cooldownSeconds ? new Date(Date.now() + cooldownSeconds * 1_000) : null;
  const canExport = !failedProducts.length && !duplicateBranchMappings &&
    !missingStoreMappings.length && readyProducts.length > 0;
  const storesTotal = mappedStores.length + missingStoreMappings.length;

  const preflight: MMarketPreflightResult = {
    generatedAt: new Date(),
    canExport,
    store: storeContext ? {
      ...storeContext,
      externalStoreId: mappedStores[0]?.externalStoreId ?? null,
    } : null,
    catalogStores: mappedStores,
    summary: {
      mode: "IN_STOCK_ONLY",
      storesTotal,
      storesMapped: mappedStores.length,
      productsConsidered: products.length,
      productsReady: readyProducts.length,
      productsFailed: failedProducts.length,
    },
    blockers: {
      total: failedProducts.length + Number(products.length === 0) +
        Number(duplicateBranchMappings) + missingStoreMappings.length,
      byCode: blockerCounts,
      missingStoreMappings,
    },
    warnings: {
      total: Object.values(warningCounts).reduce((sum, value) => sum + (value ?? 0), 0),
      byCode: warningCounts,
      global: remoteSpecCatalog.globalWarnings,
    },
    failedProducts,
    readyProductIds: exportedProductIds,
    validationResults,
    cooldown: {
      active: cooldownSeconds > 0,
      remainingSeconds: cooldownSeconds,
      nextAllowedAt,
    },
    specValidationMode: remoteSpecCatalog.mode,
  };

  const payloadBytes = getPayloadBytes(payload);
  const payloadStats = {
    exportMode: "ALL_INCLUDED",
    storeId: storeContext?.storeId ?? null,
    storeName: storeContext?.storeName ?? null,
    externalStoreId: mappedStores.length === 1 ? mappedStores[0].externalStoreId : null,
    productCount: payload.products.length,
    selectedProducts: activeIncludedCount,
    storesTotal,
    storesMapped: mappedStores.length,
    failedProducts: failedProducts.length,
    warningCount: preflight.warnings.total,
    consideredProducts: products.length,
    payloadBytes,
  };

  return {
    preflight,
    payload,
    exportedProductIds,
    payloadStats,
    errorReport: buildMMarketErrorReport({
      environment: input.environment,
      preflight,
      payload,
      payloadBytes,
      payloadStats,
    }),
  };
};

const ensureProductOwnership = async (
  organizationId: string,
  productIds: string[],
  storeId?: string | null,
) => {
  const uniqueIds = Array.from(new Set(productIds.map((id) => id.trim()).filter(Boolean)));
  if (!uniqueIds.length) {
    return [];
  }

  const scopedStoreId = normalizeStoreId(storeId);
  const products = await prisma.product.findMany({
    where: {
      organizationId,
      id: { in: uniqueIds },
      ...(scopedStoreId ? buildStoreProductWhere(scopedStoreId) : {}),
    },
    select: { id: true },
  });

  if (products.length !== uniqueIds.length) {
    throw new AppError("productNotFound", "NOT_FOUND", 404);
  }

  return uniqueIds;
};

export const getMMarketOverview = async (
  organizationId: string,
  accessibleStoreIds?: string[] | null,
) => {
  const [integration, mappedStore] = await Promise.all([
    prisma.mMarketIntegration.findUnique({
      where: { orgId: organizationId },
      select: {
        id: true,
        status: true,
        environment: true,
        apiTokenEncrypted: true,
        lastSyncAt: true,
        lastSyncStatus: true,
        lastErrorSummary: true,
      },
    }),
    prisma.mMarketBranchMapping.findFirst({
      where: {
        orgId: organizationId,
        store: { organizationId },
        ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
        mmarketBranchId: { not: "" },
      },
      select: { id: true },
    }),
  ]);

  const hasMappings = Boolean(mappedStore);
  const status = resolveOverviewStatus({ integration, hasMappings });

  return {
    configured: Boolean(integration?.apiTokenEncrypted) && hasMappings,
    status,
    environment: integration?.environment ?? MMarketEnvironment.DEV,
    lastSyncAt: integration?.lastSyncAt ?? null,
    lastSyncStatus: integration?.lastSyncStatus ?? null,
    lastErrorSummary: integration?.lastErrorSummary ?? null,
  };
};

export const getMMarketSettings = async (
  organizationId: string,
  accessibleStoreIds?: string[] | null,
) => {
  const [integration, stores, mappings, cooldownSeconds] = await Promise.all([
    prisma.mMarketIntegration.findUnique({
      where: { orgId: organizationId },
      select: {
        id: true,
        orgId: true,
        status: true,
        environment: true,
        apiTokenEncrypted: true,
        lastSyncAt: true,
        lastSyncStatus: true,
        lastErrorSummary: true,
      },
    }),
    prisma.store.findMany({
      where: {
        organizationId,
        ...(accessibleStoreIds ? { id: { in: accessibleStoreIds } } : {}),
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.mMarketBranchMapping.findMany({
      where: {
        orgId: organizationId,
        ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
      },
      select: { storeId: true, mmarketBranchId: true },
    }),
    getCooldownSeconds(organizationId),
  ]);

  const mappingByStoreId = new Map(
    mappings.map((mapping) => [mapping.storeId, normalizeBranchId(mapping.mmarketBranchId)]),
  );
  const hasMappings = stores.some((store) => Boolean(mappingByStoreId.get(store.id)));
  const status = resolveOverviewStatus({ integration, hasMappings });

  return {
    integration: integration
      ? {
          id: integration.id,
          status,
          rawStatus: integration.status,
          environment: integration.environment,
          hasToken: Boolean(integration.apiTokenEncrypted),
          lastSyncAt: integration.lastSyncAt,
          lastSyncStatus: integration.lastSyncStatus,
          lastErrorSummary: integration.lastErrorSummary,
          configured: Boolean(integration.apiTokenEncrypted) && hasMappings,
        }
      : {
          id: null,
          status: "NOT_CONFIGURED" as const,
          rawStatus: MMarketIntegrationStatus.DISABLED,
          environment: MMarketEnvironment.DEV,
          hasToken: false,
          lastSyncAt: null,
          lastSyncStatus: null,
          lastErrorSummary: null,
          configured: false,
        },
    stores: stores.map((store) => ({
      storeId: store.id,
      storeName: store.name,
      mmarketBranchId: mappingByStoreId.get(store.id) ?? "",
    })),
    cooldown: {
      active: cooldownSeconds > 0,
      remainingSeconds: cooldownSeconds,
      nextAllowedAt: cooldownSeconds ? new Date(Date.now() + cooldownSeconds * 1_000) : null,
    },
    endpoints: MMARKET_IMPORT_ENDPOINTS,
  };
};

export const getMMarketSavedToken = async (organizationId: string) => {
  const integration = await prisma.mMarketIntegration.findUnique({
    where: { orgId: organizationId },
    select: { apiTokenEncrypted: true },
  });

  if (!integration?.apiTokenEncrypted) {
    return { apiToken: "" };
  }

  return {
    apiToken: decryptToken(integration.apiTokenEncrypted),
  };
};

export const previewMMarketPhotos = async (input: {
  organizationId: string;
  storeId: string;
  productId: string;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  const product = await prisma.product.findFirst({
    where: {
      organizationId: input.organizationId,
      id: input.productId,
      isDeleted: false,
      ...buildStoreProductWhere(input.storeId),
    },
    select: {
      sku: true,
      category: true,
      photoUrl: true,
      images: { select: { url: true, position: true }, orderBy: { position: "asc" } },
    },
  });
  if (!product) throw new AppError("productNotFound", "NOT_FOUND", 404);
  const [result] = await prepareMMarketPhotos(
    input.organizationId,
    [{ sku: product.sku, images: mMarketPhotoSources(product) }],
    true,
  );
  return {
    ...result,
    category: product.category?.trim() || null,
    required: MMARKET_REQUIRED_PHOTOS,
  };
};

export const listMMarketProducts = async (input: {
  organizationId: string;
  storeId?: string | null;
  search?: string;
  selection?: MMarketProductSelectionFilter;
  page?: number;
  pageSize?: number;
}) => {
  const storeContext = await resolveIntegrationStoreContext({
    organizationId: input.organizationId,
    storeId: input.storeId,
  });
  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(10, Math.max(1, Math.trunc(input.pageSize ?? 10)));
  const { hasExplicitSelection, baseWhere, where } = await buildMMarketProductListWhere({
    organizationId: input.organizationId,
    storeId: storeContext.storeId,
    search: input.search,
    selection: input.selection,
  });

  const [totalProducts, includedProducts, total, products] = await Promise.all([
    prisma.product.count({ where: baseWhere }),
    hasExplicitSelection
      ? prisma.product.count({
          where: {
            ...baseWhere,
            mMarketInclusions: {
              some: { orgId: input.organizationId, storeId: storeContext.storeId },
            },
          },
        })
      : Promise.resolve(0),
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      select: {
        id: true,
        sku: true,
        name: true,
        category: true,
        basePriceKgs: true,
        storePrices: {
          where: {
            organizationId: input.organizationId,
            storeId: storeContext.storeId,
            variantKey: "BASE",
          },
          select: { priceKgs: true },
          take: 1,
        },
        photoUrl: true,
        images: {
          where: {
            AND: [{ url: { not: "" } }, { NOT: { url: { startsWith: "data:image/" } } }],
          },
          select: { url: true },
          orderBy: { position: "asc" },
          take: 1,
        },
        mMarketInclusions: {
          where: { orgId: input.organizationId, storeId: storeContext.storeId },
          select: { id: true, lastExportedAt: true },
          take: 1,
        },
      },
      orderBy: [{ name: "asc" }, { sku: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const productIds = products.map((product) => product.id);
  const [snapshots, retailPrices] = await Promise.all([
    productIds.length
      ? prisma.inventorySnapshot.findMany({
          where: {
            productId: { in: productIds },
            variantKey: "BASE",
            storeId: storeContext.storeId,
          },
          select: { productId: true, onHand: true },
        })
      : [],
    loadMMarketRetailPrices(prisma, input.organizationId, [storeContext.storeId], productIds),
  ]);

  const onHandByProductId = new Map<string, number>();
  for (const snapshot of snapshots) {
    onHandByProductId.set(
      snapshot.productId,
      (onHandByProductId.get(snapshot.productId) ?? 0) + snapshot.onHand,
    );
  }

  return {
    items: products.map((product) => {
      const included = hasExplicitSelection && product.mMarketInclusions.length > 0;
      const lastExportedAt = product.mMarketInclusions[0]?.lastExportedAt ?? null;
      const { price } = resolveStrictStoreSellingPrice({
        enabled: true,
        mode: "RETAIL",
        standard: product.storePrices[0]?.priceKgs ?? product.basePriceKgs,
        retail: retailPrices.get(product.id)?.get(storeContext.storeId),
      });

      return {
        id: product.id,
        sku: product.sku,
        name: product.name,
        category: product.category?.trim() || null,
        exportPriceKgs: price === null ? null : resolveMMarketExportPrice(price.toNumber()),
        imageUrl: resolveMMarketListImageUrl(product),
        onHandQty: onHandByProductId.get(product.id) ?? 0,
        included,
        lastExportedAt,
        exportStatus: resolveMMarketProductExportStatus({
          included,
          lastExportedAt,
        }),
      };
    }),
    total,
    page,
    pageSize,
    summary: {
      storeId: storeContext.storeId,
      storeName: storeContext.storeName,
      totalProducts,
      includedProducts,
      excludedProducts: Math.max(0, totalProducts - includedProducts),
    },
  };
};

export const listMMarketProductIds = async (input: {
  organizationId: string;
  storeId?: string | null;
  search?: string;
  selection?: MMarketProductSelectionFilter;
}) => {
  const storeContext = await resolveIntegrationStoreContext({
    organizationId: input.organizationId,
    storeId: input.storeId,
  });
  const { where } = await buildMMarketProductListWhere({
    ...input,
    storeId: storeContext.storeId,
  });
  const products = await prisma.product.findMany({
    where,
    select: { id: true },
    orderBy: [{ name: "asc" }, { sku: "asc" }, { id: "asc" }],
  });

  return products.map((product) => product.id);
};

export const updateMMarketProductSelection = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  productIds: string[];
  included: boolean;
}) => {
  const storeContext = await resolveIntegrationStoreContext({
    organizationId: input.organizationId,
    storeId: input.storeId,
  });
  const productIds = await ensureProductOwnership(
    input.organizationId,
    input.productIds,
    storeContext.storeId,
  );
  if (!productIds.length) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }

  await prisma.$transaction(async (tx) => {
    const hasExplicitSelection = await hasExplicitMMarketProductSelection(
      tx,
      input.organizationId,
      storeContext.storeId,
    );

    if (!hasExplicitSelection) {
      // Drop legacy backfilled rows before the first explicit opt-in update.
      await tx.mMarketIncludedProduct.deleteMany({
        where: { orgId: input.organizationId, storeId: null },
      });
    }

    if (input.included) {
      await tx.mMarketIncludedProduct.createMany({
        data: productIds.map((productId) => ({
          orgId: input.organizationId,
          storeId: storeContext.storeId,
          productId,
        })),
        skipDuplicates: true,
      });
    } else {
      await tx.mMarketIncludedProduct.deleteMany({
        where: {
          orgId: input.organizationId,
          storeId: storeContext.storeId,
          productId: { in: productIds },
        },
      });
    }

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: MMARKET_PRODUCT_SELECTION_AUDIT_ACTION,
      entity: "MMarketIntegration",
      entityId: input.organizationId,
      before: null,
      after: toJson({
        included: input.included,
        storeId: storeContext.storeId,
        storeName: storeContext.storeName,
        productIds,
      }),
      requestId: input.requestId,
    });
  });

  return {
    updatedCount: productIds.length,
  };
};

const lockMMarketOrganization = async (tx: Prisma.TransactionClient, organizationId: string) => {
  // Keep credential and branch updates consistent with marketplace-channel changes.
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`;
};

const assertMMarketExportInactive = async (tx: Prisma.TransactionClient, organizationId: string) => {
  const now = new Date();
  const timeoutBefore = new Date(now.getTime() - MMARKET_EXPORT_JOB_TIMEOUT_MS);
  const active = await tx.mMarketExportJob.findFirst({
    where: {
      orgId: organizationId,
      finishedAt: null,
      OR: [
        { status: MMarketExportJobStatus.QUEUED, createdAt: { gte: timeoutBefore } },
        {
          status: MMarketExportJobStatus.RUNNING,
          OR: [
            { leaseExpiresAt: { gte: now } },
            { leaseExpiresAt: null, startedAt: { gte: timeoutBefore } },
            { leaseExpiresAt: null, startedAt: null, createdAt: { gte: timeoutBefore } },
          ],
        },
      ],
    },
    select: { id: true },
  });
  if (active) throw new AppError("mMarketExportInProgress", "CONFLICT", 409);
};

const matchesMMarketToken = (encrypted: string | null, token: string) => {
  if (!encrypted || !token) return false;
  try {
    return decryptToken(encrypted) === token;
  } catch {
    // A credential encrypted with an unavailable key can still be replaced.
    return false;
  }
};

export const updateMMarketConnection = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  environment: MMarketEnvironment;
  apiToken?: string | null;
  clearToken?: boolean;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  return prisma.$transaction(async (tx) => {
    await lockMMarketOrganization(tx, input.organizationId);
    const existing = await tx.mMarketIntegration.findUnique({
      where: { orgId: input.organizationId },
      select: {
        id: true,
        orgId: true,
        status: true,
        environment: true,
        apiTokenEncrypted: true,
        lastSyncAt: true,
        lastSyncStatus: true,
        lastErrorSummary: true,
      },
    });

    const tokenInput = input.apiToken?.trim() ?? "";
    const existingToken = existing?.apiTokenEncrypted ?? null;
    const environmentChanged = input.environment !== existing?.environment;
    if (
      existingToken &&
      environmentChanged &&
      !tokenInput &&
      !input.clearToken
    ) {
      throw new AppError("mMarketEnvironmentTokenRequired", "BAD_REQUEST", 400);
    }
    const replaceToken =
      !input.clearToken && tokenInput.length > 0 &&
      (environmentChanged || !matchesMMarketToken(existingToken, tokenInput));
    const credentialChanged =
      environmentChanged || replaceToken || (input.clearToken && Boolean(existingToken));
    if (existing && !credentialChanged) {
      return stripSensitiveIntegration(existing);
    }
    if (!input.clearToken || environmentChanged) await assertMMarketExportInactive(tx, input.organizationId);

    const nextTokenEncrypted = input.clearToken
      ? null
      : replaceToken
        ? encryptToken(tokenInput)
        : existingToken;

    const mappedStore = await tx.mMarketBranchMapping.findFirst({
      where: {
        orgId: input.organizationId,
        store: { organizationId: input.organizationId },
        mmarketBranchId: { not: "" },
      },
      select: { id: true },
    });

    if (nextTokenEncrypted) await claimMarketplaceChannel(input.organizationId, "MMARKET", tx);
    const nextStatus = resolveStoredIntegrationStatus({
      hasToken: Boolean(nextTokenEncrypted),
      hasMappings: Boolean(mappedStore),
    });

    const saved = await tx.mMarketIntegration.upsert({
      where: { orgId: input.organizationId },
      update: {
        environment: input.environment,
        apiTokenEncrypted: nextTokenEncrypted,
        status: nextStatus,
        lastSyncAt: null,
        lastSyncStatus: null,
        lastErrorSummary: null,
      },
      create: {
        orgId: input.organizationId,
        environment: input.environment,
        apiTokenEncrypted: nextTokenEncrypted,
        status: nextStatus,
      },
      select: {
        id: true,
        orgId: true,
        status: true,
        environment: true,
        apiTokenEncrypted: true,
        lastSyncAt: true,
        lastSyncStatus: true,
        lastErrorSummary: true,
      },
    });

    if (!nextTokenEncrypted)
      await releaseMarketplaceChannelIfUnused(input.organizationId, "MMARKET", tx);
    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "MMARKET_CONFIG_UPDATED",
      entity: "MMarketIntegration",
      entityId: saved.id,
      before: existing ? toJson(stripSensitiveIntegration(existing)) : null,
      after: toJson(stripSensitiveIntegration(saved)),
      requestId: input.requestId,
    });

    return stripSensitiveIntegration(saved);
  });
};

export const updateMMarketBranchMappings = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
  accessibleStoreIds?: string[] | null;
  mappings: Array<{
    storeId: string;
    mmarketBranchId: string;
  }>;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  const visibleStoreIds = input.accessibleStoreIds ? new Set(input.accessibleStoreIds) : null;
  const mappingByStoreId = new Map<string, string>();
  for (const mapping of input.mappings) {
    const storeId = normalizeStoreId(mapping.storeId);
    if (!storeId || mappingByStoreId.has(storeId)) {
      throw new AppError("invalidInput", "BAD_REQUEST", 400);
    }
    if (visibleStoreIds && !visibleStoreIds.has(storeId)) {
      throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
    }
    mappingByStoreId.set(storeId, normalizeBranchId(mapping.mmarketBranchId));
  }

  return prisma.$transaction(async (tx) => {
    await lockMMarketOrganization(tx, input.organizationId);
    const [stores, previousMappings, integrationBefore] = await Promise.all([
      tx.store.findMany({
        where: { organizationId: input.organizationId },
        select: { id: true },
      }),
      tx.mMarketBranchMapping.findMany({
        where: {
          orgId: input.organizationId,
          store: { organizationId: input.organizationId },
        },
        select: { storeId: true, mmarketBranchId: true },
      }),
      tx.mMarketIntegration.findUnique({
        where: { orgId: input.organizationId },
        select: {
          id: true,
          orgId: true,
          status: true,
          environment: true,
          apiTokenEncrypted: true,
          lastSyncAt: true,
          lastSyncStatus: true,
          lastErrorSummary: true,
        },
      }),
    ]);
    const organizationStoreIds = new Set(stores.map(({ id }) => id));
    if (Array.from(mappingByStoreId.keys()).some((storeId) => !organizationStoreIds.has(storeId))) {
      throw new AppError("storeNotFound", "NOT_FOUND", 404);
    }

    const nextMappings = new Map(
      previousMappings.map(({ storeId, mmarketBranchId }) => [
        storeId,
        normalizeBranchId(mmarketBranchId),
      ]),
    );
    const changedMappings = new Map<string, string>();
    const changedBranchIds = new Set<string>();
    for (const [storeId, branchId] of mappingByStoreId) {
      if ((nextMappings.get(storeId) ?? "") === branchId) continue;
      changedMappings.set(storeId, branchId);
      if (branchId) {
        changedBranchIds.add(branchId);
        nextMappings.set(storeId, branchId);
      } else {
        nextMappings.delete(storeId);
      }
    }

    const visibleStores = visibleStoreIds
      ? stores.filter(({ id }) => visibleStoreIds.has(id))
      : stores;
    const summary = {
      mappedStores: visibleStores.filter(({ id }) => nextMappings.get(id)).length,
      totalStores: visibleStores.length,
    };
    if (!changedMappings.size) {
      return { ...summary, status: integrationBefore?.status ?? MMarketIntegrationStatus.DISABLED };
    }
    await assertMMarketExportInactive(tx, input.organizationId);

    const seenBranchIds = new Set<string>();
    for (const branchId of nextMappings.values()) {
      if (seenBranchIds.has(branchId) && changedBranchIds.has(branchId)) {
        throw new AppError("mMarketDuplicateBranchMapping", "CONFLICT", 409);
      }
      seenBranchIds.add(branchId);
    }

    for (const [storeId, branchId] of changedMappings) {
      if (branchId) {
        await tx.mMarketBranchMapping.upsert({
          where: {
            orgId_storeId: {
              orgId: input.organizationId,
              storeId,
            },
          },
          update: {
            mmarketBranchId: branchId,
          },
          create: {
            orgId: input.organizationId,
            storeId,
            mmarketBranchId: branchId,
          },
        });
      } else {
        await tx.mMarketBranchMapping.deleteMany({
          where: {
            orgId: input.organizationId,
            storeId,
          },
        });
      }
    }

    const mappedCount = stores.filter(({ id }) => nextMappings.get(id)).length;
    const localStatus = resolveStoredIntegrationStatus({
      hasToken: Boolean(integrationBefore?.apiTokenEncrypted),
      hasMappings: mappedCount > 0,
    });
    const nextStatus =
      localStatus === MMarketIntegrationStatus.READY &&
      integrationBefore?.status === MMarketIntegrationStatus.ERROR
        ? MMarketIntegrationStatus.ERROR
        : localStatus;

    const integrationAfter = await tx.mMarketIntegration.upsert({
      where: { orgId: input.organizationId },
      update: {
        status: nextStatus,
      },
      create: {
        orgId: input.organizationId,
        status: nextStatus,
        environment: MMarketEnvironment.DEV,
      },
      select: {
        id: true,
        orgId: true,
        status: true,
        environment: true,
        apiTokenEncrypted: true,
        lastSyncAt: true,
        lastSyncStatus: true,
        lastErrorSummary: true,
      },
    });

    await writeAuditLog(tx, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "MMARKET_CONFIG_UPDATED",
      entity: "MMarketIntegration",
      entityId: integrationAfter.id,
      before: integrationBefore ? toJson(stripSensitiveIntegration(integrationBefore)) : null,
      after: toJson({
        ...stripSensitiveIntegration(integrationAfter),
        mappedStores: mappedCount,
        totalStores: stores.length,
      }),
      requestId: input.requestId,
    });

    return {
      ...summary,
      status: integrationAfter.status,
    };
  });
};

export const validateMMarketLocally = async (
  organizationId: string,
  accessibleStoreIds?: string[] | null,
) => {
  const settings = await getMMarketSettings(organizationId, accessibleStoreIds);
  const ready = settings.integration.configured;

  return {
    ready,
    environment: settings.integration.environment,
    endpoint: MMARKET_IMPORT_ENDPOINTS[settings.integration.environment],
    hasToken: settings.integration.hasToken,
    mappedStores: settings.stores.filter((store) => store.mmarketBranchId.trim().length > 0).length,
    totalStores: settings.stores.length,
  };
};

export const runMMarketPreflight = async (organizationId: string, storeId?: string | null) => {
  const integration = await prisma.mMarketIntegration.findUnique({
    where: { orgId: organizationId },
    select: {
      environment: true,
      apiTokenEncrypted: true,
    },
  });

  const token = integration?.apiTokenEncrypted ? decryptToken(integration.apiTokenEncrypted) : null;
  const plan = await buildMMarketExportPlan({
    organizationId,
    storeId,
    environment: integration?.environment ?? MMarketEnvironment.DEV,
    token,
  });

  return plan.preflight;
};

const exportConnectionSelect = {
  environment: true,
  apiTokenEncrypted: true,
} as const;

const readMMarketExportConnection = async (organizationId: string, db: MMarketDbClient = prisma) =>
  db.mMarketIntegration.findUnique({ where: { orgId: organizationId }, select: exportConnectionSelect });

type MMarketExportConnection = NonNullable<Awaited<ReturnType<typeof readMMarketExportConnection>>>;

const exportConnectionRevision = (connection: MMarketExportConnection) =>
  createHash("sha256").update(JSON.stringify([connection.environment, connection.apiTokenEncrypted])).digest("hex");

const buildReviewedMMarketCatalog = async (organizationId: string, connection: MMarketExportConnection) => {
  if (!connection.apiTokenEncrypted) {
    throw new AppError("mMarketNotConfigured", "CONFLICT", 409);
  }
  const token = decryptToken(connection.apiTokenEncrypted);
  const plan = await buildMMarketExportPlan({
    organizationId,
    environment: connection.environment,
    token,
    catalog: true,
  });
  const revision = exportConnectionRevision(connection);
  const reviewKey = createHmac("sha256", tokenCipherKey()).update(JSON.stringify({
    organizationId,
    revision,
    stores: plan.preflight.catalogStores,
    payload: plan.payload,
  })).digest("hex");
  return { plan, token, revision, reviewKey };
};

export const runMMarketCatalogPreflight = async (organizationId: string) => {
  await assertMarketplaceFeature(organizationId);
  const connection = await readMMarketExportConnection(organizationId);
  if (!connection) throw new AppError("mMarketNotConfigured", "CONFLICT", 409);
  const { plan, reviewKey } = await buildReviewedMMarketCatalog(organizationId, connection);
  return { ...plan.preflight, reviewKey };
};

export const bulkGenerateMMarketShortDescriptions = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  locale?: string | null;
  productIds?: string[];
  logger?: MMarketBulkDescriptionLogger;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  const preflight = await runMMarketPreflight(input.organizationId, input.storeId);
  const requestedProductIds = input.productIds?.length
    ? new Set(input.productIds.map((value) => value.trim()).filter(Boolean))
    : null;
  const productIds = Array.from(
    new Set(
      preflight.failedProducts
        .filter((product) => product.issues.includes("SHORT_DESCRIPTION"))
        .map((product) => product.productId),
    ),
  ).filter((productId) => (requestedProductIds ? requestedProductIds.has(productId) : true));

  if (!productIds.length) {
    return {
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      deferredCount: 0,
      rateLimited: false,
      updatedProductIds: [] as string[],
      targetedCount: 0,
    };
  }

  const result = await bulkGenerateProductDescriptions({
    organizationId: input.organizationId,
    actorId: input.actorId,
    requestId: input.requestId,
    productIds,
    locale: input.locale,
    logger: input.logger,
    maxProducts: productIds.length,
  });

  return {
    ...result,
    targetedCount: productIds.length,
  };
};

export const bulkCreateMMarketBaseTemplates = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  logger?: MMarketBaseTemplateLogger;
}) => {
  const preflight = await runMMarketPreflight(input.organizationId, input.storeId);
  const productIds = Array.from(
    new Set(
      preflight.failedProducts
        .filter((product) => product.issues.includes("MISSING_SPECS"))
        .map((product) => product.productId),
    ),
  );

  if (!productIds.length) {
    return {
      targetedCount: 0,
      createdCategoryCount: 0,
      createdAttributeCount: 0,
      reactivatedAttributeCount: 0,
      categories: [] as string[],
      attributeKeys: [] as string[],
    };
  }

  const products = await prisma.product.findMany({
    where: {
      organizationId: input.organizationId,
      id: { in: productIds },
      isDeleted: false,
      category: { not: null },
    },
    select: {
      category: true,
    },
  });

  const categories = Array.from(
    new Set(products.map((product) => product.category?.trim() ?? "").filter(Boolean)),
  );
  if (!categories.length) {
    return {
      targetedCount: 0,
      createdCategoryCount: 0,
      createdAttributeCount: 0,
      reactivatedAttributeCount: 0,
      categories: [] as string[],
      attributeKeys: [] as string[],
    };
  }

  const existingTemplates = await prisma.categoryAttributeTemplate.findMany({
    where: {
      organizationId: input.organizationId,
      category: { in: categories },
    },
    select: {
      category: true,
    },
    distinct: ["category"],
  });

  const templateCategories = new Set(existingTemplates.map((row) => row.category.trim()));
  const missingTemplateCategories = categories.filter(
    (category) => !templateCategories.has(category),
  );

  if (!missingTemplateCategories.length) {
    return {
      targetedCount: 0,
      createdCategoryCount: 0,
      createdAttributeCount: 0,
      reactivatedAttributeCount: 0,
      categories: [] as string[],
      attributeKeys: [] as string[],
    };
  }

  const labelSet = new Set(MMARKET_BASE_TEMPLATE_DEFINITIONS.map((item) => item.labelRu));
  const keySet = new Set(MMARKET_BASE_TEMPLATE_DEFINITIONS.map((item) => item.key));
  const existingDefinitions = await prisma.attributeDefinition.findMany({
    where: {
      organizationId: input.organizationId,
      OR: [{ key: { in: Array.from(keySet) } }, { labelRu: { in: Array.from(labelSet) } }],
    },
    orderBy: { key: "asc" },
  });

  let createdAttributeCount = 0;
  let reactivatedAttributeCount = 0;
  const resolvedAttributeKeys: string[] = [];

  for (const baseDefinition of MMARKET_BASE_TEMPLATE_DEFINITIONS) {
    const existing =
      existingDefinitions.find((definition) => definition.key === baseDefinition.key) ??
      existingDefinitions.find(
        (definition) => definition.labelRu.trim() === baseDefinition.labelRu,
      );

    if (existing) {
      if (!existing.isActive) {
        await prisma.attributeDefinition.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            labelKg: existing.labelKg?.trim() || baseDefinition.labelKg,
          },
        });
        reactivatedAttributeCount += 1;
      }
      resolvedAttributeKeys.push(existing.key);
      continue;
    }

    const created = await prisma.attributeDefinition.create({
      data: {
        organizationId: input.organizationId,
        key: baseDefinition.key,
        labelRu: baseDefinition.labelRu,
        labelKg: baseDefinition.labelKg,
        type: baseDefinition.type,
        required: false,
        isActive: true,
      },
    });
    createdAttributeCount += 1;
    resolvedAttributeKeys.push(created.key);

    await writeAuditLog(prisma, {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: "ATTRIBUTE_CREATE",
      entity: "AttributeDefinition",
      entityId: created.id,
      before: null,
      after: toJson(created),
      requestId: input.requestId,
    });
  }

  for (const category of missingTemplateCategories) {
    await setCategoryTemplate({
      organizationId: input.organizationId,
      actorId: input.actorId,
      requestId: input.requestId,
      category,
      attributeKeys: resolvedAttributeKeys,
    });
  }

  input.logger?.info(
    {
      phase: "create-base-templates",
      categories: missingTemplateCategories,
      createdCategoryCount: missingTemplateCategories.length,
      createdAttributeCount,
      reactivatedAttributeCount,
      attributeKeys: resolvedAttributeKeys,
    },
    "created base MMarket category templates",
  );

  return {
    targetedCount: missingTemplateCategories.length,
    createdCategoryCount: missingTemplateCategories.length,
    createdAttributeCount,
    reactivatedAttributeCount,
    categories: missingTemplateCategories,
    attributeKeys: resolvedAttributeKeys,
  };
};

export const assignDefaultCategoryToMMarketProducts = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  logger?: MMarketBaseTemplateLogger;
}) => {
  const preflight = await runMMarketPreflight(input.organizationId, input.storeId);
  const productIds = Array.from(
    new Set(
      preflight.failedProducts
        .filter((product) => product.issues.includes("MISSING_CATEGORY"))
        .map((product) => product.productId),
    ),
  );

  if (!productIds.length) {
    return {
      targetedCount: 0,
      updatedCount: 0,
      updatedProductIds: [] as string[],
      category: MMARKET_DEFAULT_UNCATEGORIZED_NAME,
    };
  }

  const result = await bulkUpdateProductCategory({
    organizationId: input.organizationId,
    actorId: input.actorId,
    requestId: input.requestId,
    productIds,
    category: MMARKET_DEFAULT_UNCATEGORIZED_NAME,
    mode: "add",
  });

  input.logger?.info(
    {
      phase: "assign-default-category",
      targetedCount: productIds.length,
      updatedCount: result.updated,
      category: MMARKET_DEFAULT_UNCATEGORIZED_NAME,
    },
    "assigned default MMarket category to exported products without category",
  );

  return {
    targetedCount: productIds.length,
    updatedCount: result.updated,
    updatedProductIds: productIds,
    category: MMARKET_DEFAULT_UNCATEGORIZED_NAME,
  };
};

export const bulkAutofillMMarketSpecs = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  productIds?: string[];
  logger?: MMarketBulkSpecsLogger;
}) => {
  const subscription = await assertMarketplaceFeature(input.organizationId);
  const metered = subscription.billingCatalogVersion === "2026-11" && !subscription.lifetimeAccess;
  const preflight = await runMMarketPreflight(input.organizationId, input.storeId);
  const requestedProductIds = input.productIds?.length
    ? new Set(input.productIds.map((value) => value.trim()).filter(Boolean))
    : null;
  const productIds = Array.from(
    new Set(
      preflight.failedProducts
        .filter((product) => product.issues.includes("MISSING_SPECS"))
        .map((product) => product.productId),
    ),
  ).filter((productId) => (requestedProductIds ? requestedProductIds.has(productId) : true));

  if (!productIds.length) {
    return {
      updatedCount: 0,
      filledValueCount: 0,
      skippedCount: 0,
      failedCount: 0,
      deferredCount: 0,
      rateLimited: false,
      updatedProductIds: [] as string[],
      targetedCount: 0,
      skipReasonCounts: createBulkAutofillSkipReasonCounts(),
      items: [] as BulkAutofillItemResult[],
    };
  }

  const products = await prisma.product.findMany({
    where: {
      organizationId: input.organizationId,
      id: { in: productIds },
      isDeleted: false,
    },
    select: {
      id: true,
      sku: true,
      name: true,
      category: true,
      photoUrl: true,
      supplier: {
        select: { name: true },
      },
      images: {
        where: {
          url: {
            not: { startsWith: "data:image/" },
          },
        },
        select: { url: true },
        orderBy: { position: "asc" },
        take: 3,
      },
      variants: {
        where: { isActive: true },
        select: { id: true, attributes: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  const categories = Array.from(
    new Set(
      products
        .map((product) => product.category?.trim() ?? "")
        .filter((category) => category.length > 0),
    ),
  );

  const [categoryTemplates, variantValues] = await Promise.all([
    categories.length
      ? prisma.categoryAttributeTemplate.findMany({
          where: {
            organizationId: input.organizationId,
            category: { in: categories },
          },
          select: {
            category: true,
            attributeKey: true,
            order: true,
            definition: {
              select: {
                labelRu: true,
                type: true,
                optionsRu: true,
              },
            },
          },
          orderBy: [{ category: "asc" }, { order: "asc" }],
        })
      : Promise.resolve([]),
    productIds.length
      ? prisma.variantAttributeValue.findMany({
          where: {
            organizationId: input.organizationId,
            productId: { in: productIds },
          },
          select: {
            productId: true,
            key: true,
            value: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const templatesByCategory = new Map<string, AutofillTemplateSpec[]>();
  for (const template of categoryTemplates) {
    if (!template.definition?.labelRu?.trim()) {
      continue;
    }
    const list = templatesByCategory.get(template.category) ?? [];
    list.push({
      attributeKey: template.attributeKey,
      labelRu: template.definition.labelRu.trim(),
      type: template.definition.type,
      optionsRu: parseOptionStrings(template.definition.optionsRu),
      autofillKind: resolveAutofillKind({
        labelRu: template.definition.labelRu,
        attributeKey: template.attributeKey,
      }),
    });
    templatesByCategory.set(template.category, list);
  }

  const currentValuesByProduct = new Map<string, Map<string, string[]>>();
  for (const valueRow of variantValues) {
    const value = toSpecString(valueRow.value);
    if (!value) {
      continue;
    }
    const byKey = currentValuesByProduct.get(valueRow.productId) ?? new Map<string, string[]>();
    const existing = byKey.get(valueRow.key) ?? [];
    if (!existing.includes(value)) {
      existing.push(value);
      byKey.set(valueRow.key, existing);
      currentValuesByProduct.set(valueRow.productId, byKey);
    }
  }

  const aiOperationKey = (productId: string) => `mmarket-specs:${input.requestId}:${productId}`;
  const aiProductIds = products
    .filter((product) => {
      const hasImage = [product.photoUrl, ...product.images.map((image) => image.url)].some((url) =>
        Boolean(normalizeProductImageUrl(url ?? null)),
      );
      if (!hasImage || !product.category?.trim()) return false;
      const current = currentValuesByProduct.get(product.id);
      return (templatesByCategory.get(product.category.trim()) ?? []).some(
        (spec) =>
          (spec.autofillKind === "type" || spec.autofillKind === "color") &&
          !current?.get(spec.attributeKey)?.length,
      );
    })
    .map((product) => product.id);
  if (metered && aiProductIds.length > (subscription.entitlements.usageLimits.ai ?? Infinity))
    throw new AppError("billingUsageLimitReached", "CONFLICT", 409);
  if (metered && aiProductIds.length)
    await prisma.$transaction((tx) =>
      reserveSubscriptionUsageBatch(
        {
          organizationId: input.organizationId,
          resource: "ai",
          operationKeys: aiProductIds.map(aiOperationKey),
        },
        tx,
      ),
    );

  const productById = new Map(products.map((product) => [product.id, product]));
  let updatedCount = 0;
  let filledValueCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let rateLimited = false;
  const updatedProductIds: string[] = [];
  const skipReasonCounts = createBulkAutofillSkipReasonCounts();
  const items: BulkAutofillItemResult[] = [];

  try {
    for (const productId of productIds) {
      const product = productById.get(productId);
      if (!product || !product.category?.trim()) {
        skippedCount += 1;
        skipReasonCounts.noCategory += 1;
        items.push({
          productId,
          sku: product?.sku ?? "",
          name: product?.name ?? "",
          status: "skipped",
          filledValueCount: 0,
          errorMessage: "missingCategory",
        });
        continue;
      }

      const templateSpecs = templatesByCategory.get(product.category.trim()) ?? [];
      if (!templateSpecs.length) {
        skippedCount += 1;
        skipReasonCounts.noTemplate += 1;
        items.push({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          status: "skipped",
          filledValueCount: 0,
          errorMessage: "missingSpecTemplate",
        });
        continue;
      }

      const currentValues = currentValuesByProduct.get(product.id) ?? new Map<string, string[]>();
      const nextValues = new Map<string, unknown>();
      let stopAfterCurrentProduct = false;
      let supportedFieldCount = 0;
      const aiRequests: Array<{
        attributeKey: string;
        type: AutofillTemplateSpec["type"];
        kind: "type" | "color";
        labelRu: string;
        options?: string[];
      }> = [];
      let aiErrorMessage: string | null = null;
      let aiGenerated = false;

      for (const templateSpec of templateSpecs) {
        const hasValue = (currentValues.get(templateSpec.attributeKey) ?? []).length > 0;
        if (hasValue || !templateSpec.autofillKind) {
          continue;
        }
        supportedFieldCount += 1;

        if (templateSpec.autofillKind === "manufacturer") {
          const manufacturerValue = matchProductSpecOption(
            product.supplier?.name?.trim() || MMARKET_DEFAULT_MANUFACTURER,
            templateSpec.optionsRu,
          );
          if (manufacturerValue) {
            nextValues.set(
              templateSpec.attributeKey,
              toStoredAttributeValue(templateSpec.type, manufacturerValue),
            );
          }
          continue;
        }

        if (templateSpec.autofillKind === "model") {
          const modelValue = matchProductSpecOption(
            MMARKET_DEFAULT_MODEL || product.sku.trim(),
            templateSpec.optionsRu,
          );
          if (modelValue) {
            nextValues.set(
              templateSpec.attributeKey,
              toStoredAttributeValue(templateSpec.type, modelValue),
            );
          }
          continue;
        }

        if (
          (templateSpec.autofillKind === "type" || templateSpec.autofillKind === "color") &&
          !aiRequests.some((entry) => entry.attributeKey === templateSpec.attributeKey)
        ) {
          aiRequests.push({
            attributeKey: templateSpec.attributeKey,
            type: templateSpec.type,
            kind: templateSpec.autofillKind,
            labelRu: templateSpec.labelRu,
            options: templateSpec.optionsRu,
          });
        }
      }

      if (aiRequests.length > 0) {
        const imageUrls = Array.from(
          new Set(
            [product.photoUrl, ...product.images.map((image) => image.url)]
              .map((value) => normalizeProductImageUrl(value ?? null))
              .filter((value): value is string => Boolean(value)),
          ),
        ).slice(0, 3);

        if (imageUrls.length > 0) {
          try {
            const usageLease = metered
              ? await resumeSubscriptionUsage({
                  organizationId: input.organizationId,
                  resource: "ai",
                  operationKey: aiOperationKey(product.id),
                })
              : null;
            await startSubscriptionUsage(usageLease);
            const aiResult = await withAiOperationBudget(
              { organizationId: input.organizationId, enabled: Boolean(usageLease) },
              () =>
                suggestProductSpecsFromImages({
                  imageUrls,
                  requestedSpecs: aiRequests.map((entry) => ({
                    kind: entry.kind,
                    labelRu: entry.labelRu,
                    options: entry.options,
                  })),
                  logger: input.logger,
                }),
            );

            for (const request of aiRequests) {
              const suggestedValue = aiResult.suggestions[request.kind];
              if (!suggestedValue) {
                continue;
              }
              aiGenerated = true;
              nextValues.set(
                request.attributeKey,
                toStoredAttributeValue(request.type, suggestedValue),
              );
            }
          } catch (error) {
            if (error instanceof Error && error.message === "rateLimited") {
              rateLimited = true;
              stopAfterCurrentProduct = true;
            }
            if (error instanceof Error && error.message === "aiSpecNoUsableImages") {
              // Keep rule-based values if any; otherwise this product will be skipped below.
              aiErrorMessage = "aiSpecNoUsableImages";
            } else if (error instanceof Error && error.message === "rateLimited") {
              aiErrorMessage = "rateLimited";
            } else {
              aiErrorMessage = resolveBulkAutofillFailureReason(error);
              input.logger?.warn(
                {
                  phase: "bulk-specs-ai",
                  productId: product.id,
                  error:
                    error instanceof Error ? { message: error.message, name: error.name } : error,
                },
                "bulk MMarket specs AI autofill failed for item",
              );
            }
          }
        }

        for (const request of aiRequests) {
          if (nextValues.has(request.attributeKey)) {
            continue;
          }
          const inferredValue = inferProductSpecValueFromMetadata({
            kind: request.kind,
            product: {
              id: product.id,
              sku: product.sku,
              name: product.name,
              supplier: product.supplier,
            },
            category: product.category,
            options: request.options,
          });
          if (!inferredValue) {
            continue;
          }
          nextValues.set(
            request.attributeKey,
            toStoredAttributeValue(request.type, inferredValue),
          );
        }
      }

      if (!nextValues.size) {
        if (aiErrorMessage && aiErrorMessage !== "aiSpecNoUsableImages") {
          failedCount += 1;
          items.push({
            productId: product.id,
            sku: product.sku,
            name: product.name,
            status: "failed",
            filledValueCount: 0,
            errorMessage: aiErrorMessage,
          });
        } else {
          skippedCount += 1;
          if (supportedFieldCount === 0) {
            skipReasonCounts.noSupportedFields += 1;
          } else {
            skipReasonCounts.noResolvedValues += 1;
          }
          items.push({
            productId: product.id,
            sku: product.sku,
            name: product.name,
            status: "skipped",
            filledValueCount: 0,
            errorMessage:
              supportedFieldCount === 0 ? "noSupportedSpecFields" : "noResolvedSpecValues",
          });
        }
        if (stopAfterCurrentProduct) {
          break;
        }
        continue;
      }

      try {
        const updated = await prisma.$transaction(async (tx) => {
          let targetVariant = product.variants[0];
          if (!targetVariant) {
            targetVariant = await tx.productVariant.create({
              data: {
                productId: product.id,
                attributes: toJson({}),
              },
              select: { id: true, attributes: true },
            });
          }

          const currentAttributes =
            targetVariant.attributes &&
            typeof targetVariant.attributes === "object" &&
            !Array.isArray(targetVariant.attributes)
              ? { ...(targetVariant.attributes as Record<string, unknown>) }
              : {};

          const beforeValues = Array.from(nextValues.keys()).reduce<Record<string, string | null>>(
            (accumulator, key) => {
              accumulator[key] = currentValues.get(key)?.[0] ?? null;
              return accumulator;
            },
            {},
          );

          for (const [key, value] of nextValues.entries()) {
            currentAttributes[key] = value;
          }

          await tx.productVariant.update({
            where: { id: targetVariant.id },
            data: {
              attributes: toJson(currentAttributes),
            },
          });

          for (const [key, value] of nextValues.entries()) {
            await tx.variantAttributeValue.upsert({
              where: {
                variantId_key: {
                  variantId: targetVariant.id,
                  key,
                },
              },
              update: {
                value: toJson(value),
              },
              create: {
                organizationId: input.organizationId,
                productId: product.id,
                variantId: targetVariant.id,
                key,
                value: toJson(value),
              },
            });
          }

          if (metered && aiGenerated)
            await settleSubscriptionUsageBatch(
              {
                organizationId: input.organizationId,
                resource: "ai",
                operationKeys: [aiOperationKey(product.id)],
                success: true,
              },
              tx,
            );
          await writeAuditLog(tx, {
            organizationId: input.organizationId,
            actorId: input.actorId,
            action: "PRODUCT_UPDATE",
            entity: "Product",
            entityId: product.id,
            before: toJson({ specsAutofill: beforeValues }),
            after: toJson({
              specsAutofill: Array.from(nextValues.entries()).reduce<Record<string, unknown>>(
                (accumulator, [key, value]) => {
                  accumulator[key] = value;
                  return accumulator;
                },
                {},
              ),
              generated: true,
            }),
            requestId: input.requestId,
          });

          return nextValues.size;
        });

        updatedCount += 1;
        filledValueCount += updated;
        updatedProductIds.push(product.id);
        items.push({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          status: "success",
          filledValueCount: updated,
          errorMessage: null,
        });
      } catch (error) {
        failedCount += 1;
        items.push({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          status: "failed",
          filledValueCount: 0,
          errorMessage: resolveBulkAutofillFailureReason(error),
        });
        input.logger?.warn(
          {
            phase: "bulk-specs-item",
            productId: product.id,
            error: error instanceof Error ? { message: error.message, name: error.name } : error,
          },
          "bulk MMarket specs autofill failed for item",
        );
      }

      if (stopAfterCurrentProduct) {
        break;
      }
    }
  } finally {
    if (metered && aiProductIds.length)
      await settleSubscriptionUsageBatch({
        organizationId: input.organizationId,
        resource: "ai",
        operationKeys: aiProductIds.map(aiOperationKey),
        success: false,
      });
  }

  const processedCount = updatedCount + skippedCount + failedCount;
  const deferredCount = rateLimited ? Math.max(0, productIds.length - processedCount) : 0;

  return {
    updatedCount,
    filledValueCount,
    skippedCount,
    failedCount,
    deferredCount,
    rateLimited,
    updatedProductIds,
    targetedCount: productIds.length,
    skipReasonCounts,
    items,
  };
};

type MMarketExportJobSummary = {
  id: string;
  storeId: string | null;
  environment: MMarketEnvironment;
  status: MMarketExportJobStatus;
  createdAt: Date;
  finishedAt: Date | null;
  payloadStatsJson: Prisma.JsonValue | null;
  errorReportJson: Prisma.JsonValue | null;
};

export const listMMarketExportJobs = async (
  organizationId: string,
  limit = 50,
  accessibleStoreIds?: string[] | null,
) => {
  const take = Math.max(1, Math.min(200, Math.trunc(limit)));
  if (accessibleStoreIds?.length === 0) return [];
  // Derive small summary objects in the database. Full payloads and remote
  // reports are available through the per-job diagnostics download.
  const storeScope = accessibleStoreIds
    ? Prisma.sql`AND "storeId" IN (${Prisma.join(accessibleStoreIds)})`
    : Prisma.empty;
  return prisma.$queryRaw<MMarketExportJobSummary[]>(Prisma.sql`
    SELECT id, "storeId", environment::text AS environment, status::text AS status,
      "createdAt", "finishedAt",
      CASE WHEN "payloadStatsJson" IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(
        'storeName', "payloadStatsJson"->'storeName',
        'productCount', "payloadStatsJson"->'productCount',
        'remainingSeconds', "payloadStatsJson"->'remainingSeconds',
        'httpStatus', "payloadStatsJson"->'httpStatus'
      )) END AS "payloadStatsJson",
      CASE WHEN "errorReportJson" IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(
        'reason', LEFT(COALESCE("errorReportJson"->>'reason', "errorReportJson"->'error'->>'message'), 160)
      )) END AS "errorReportJson"
    FROM "MMarketExportJob"
    WHERE "orgId" = ${organizationId} ${storeScope}
    ORDER BY "createdAt" DESC, id DESC
    LIMIT ${take}
  `);
};

export const getMMarketExportJob = async (
  organizationId: string,
  jobId: string,
  accessibleStoreIds?: string[] | null,
) => {
  return prisma.mMarketExportJob.findFirst({
    where: {
      id: jobId,
      orgId: organizationId,
      ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
    },
  });
};

const timeoutAbandonedMMarketExportJobs = async (organizationId?: string) => {
  const now = new Date();
  const timeoutBefore = new Date(now.getTime() - MMARKET_EXPORT_JOB_TIMEOUT_MS);
  const expiredJobs: Prisma.MMarketExportJobWhereInput = {
    OR: [
      {
        status: MMarketExportJobStatus.RUNNING,
        OR: [
          { leaseExpiresAt: { lt: now } },
          {
            leaseExpiresAt: null,
            OR: [{ startedAt: { lt: timeoutBefore } }, { startedAt: null, createdAt: { lt: timeoutBefore } }],
          },
        ],
      },
      { status: MMarketExportJobStatus.QUEUED, createdAt: { lt: timeoutBefore } },
    ],
  };
  const jobs = await prisma.mMarketExportJob.findMany({
    where: {
      ...(organizationId ? { orgId: organizationId } : {}),
      finishedAt: null,
      ...expiredJobs,
    },
    select: {
      id: true,
      orgId: true,
      storeId: true,
      requestIdempotencyKey: true,
      status: true,
      createdAt: true,
      startedAt: true,
      payloadStatsJson: true,
      errorReportJson: true,
    },
  });

  if (!jobs.length) {
    return [];
  }

  const finishedAt = new Date();
  const timedOutJobIds: string[] = [];
  for (const job of jobs) {
    const timedOut = await prisma.mMarketExportJob.updateMany({
      where: {
        id: job.id,
        finishedAt: null,
        ...expiredJobs,
      },
      data: {
        status: MMarketExportJobStatus.TIMED_OUT,
        finishedAt,
        leaseToken: null,
        leaseExpiresAt: null,
        errorReportJson: toJson({
          ...(asRecord(job.errorReportJson) ?? {}),
          reason: "mMarketExportJobTimedOut",
          timeout: true,
          timeoutMs: MMARKET_EXPORT_JOB_TIMEOUT_MS,
          outcomeUnknown: typeof asRecord(job.payloadStatsJson)?.dispatchedAt === "string",
          jobId: job.id,
          storeId: job.storeId,
          startedAt: job.startedAt?.toISOString() ?? null,
          finishedAt: finishedAt.toISOString(),
          requestIdempotencyKey: job.requestIdempotencyKey,
          payloadStats: asRecord(job.payloadStatsJson),
        }),
      },
    });
    if (timedOut.count !== 1) {
      continue;
    }
    timedOutJobIds.push(job.id);
    const stats = asRecord(job.payloadStatsJson);
    if (typeof stats?.dispatchedAt !== "string") continue;
    const connection = await readMMarketExportConnection(job.orgId);
    if (!connection || exportConnectionRevision(connection) !== stats.connectionRevision) continue;
    await prisma.mMarketIntegration.updateMany({
      where: { orgId: job.orgId, ...connection },
      data: {
        status: MMarketIntegrationStatus.ERROR,
        lastSyncAt: finishedAt,
        lastSyncStatus: MMarketLastSyncStatus.FAILED,
        lastErrorSummary: "mMarketExportOutcomeUnknown",
      },
    });
  }

  return timedOutJobIds;
};

export const requestMMarketExport = async (input: {
  organizationId: string;
  storeId?: string | null;
  actorId: string;
  requestId: string;
  mode?: MMarketExportMode;
  reviewKey?: string;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  const connection = await readMMarketExportConnection(input.organizationId);
  if (!connection?.apiTokenEncrypted) throw new AppError("mMarketNotConfigured", "CONFLICT", 409);
  if (!input.reviewKey || input.mode === "READY_ONLY") {
    throw new AppError("mMarketFullCatalogReviewRequired", "CONFLICT", 409);
  }
  await timeoutAbandonedMMarketExportJobs(input.organizationId);
  const { plan, reviewKey, revision } = await buildReviewedMMarketCatalog(input.organizationId, connection);
  if (reviewKey !== input.reviewKey) {
    throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
  }
  if (!plan.preflight.canExport) {
    throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
  }

  const requestIdempotencyKey = randomUUID();
  const result = await prisma.$transaction(async (tx) => {
    await lockMMarketOrganization(tx, input.organizationId);
    const current = await readMMarketExportConnection(input.organizationId, tx);
    if (!current || exportConnectionRevision(current) !== revision) {
      throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
    }
    const remainingSeconds = await getCooldownSeconds(input.organizationId, tx);
    const payloadStats = {
      ...plan.payloadStats,
      snapshotScope: "CATALOG",
      connectionRevision: revision,
      reviewKey,
      ...(remainingSeconds ? { rateLimited: true, remainingSeconds } : {}),
    };
    const job = await tx.mMarketExportJob.create({
      data: {
        orgId: input.organizationId,
        environment: connection.environment,
        status: remainingSeconds ? MMarketExportJobStatus.RATE_LIMITED : MMarketExportJobStatus.QUEUED,
        requestedById: input.actorId,
        finishedAt: remainingSeconds ? new Date() : null,
        requestIdempotencyKey,
        payloadStatsJson: toJson(payloadStats),
        errorReportJson: remainingSeconds ? toJson({ reason: "rateLimited", remainingSeconds }) : Prisma.DbNull,
      },
    });
    if (!remainingSeconds) {
      await writeAuditLog(tx, {
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: "MMARKET_EXPORT_STARTED",
        entity: "MMarketExportJob",
        entityId: job.id,
        before: null,
        after: toJson({ id: job.id, status: job.status, environment: job.environment, payloadStats }),
        requestId: input.requestId,
      });
    }
    return { job, remainingSeconds };
  });

  if (!result.remainingSeconds && process.env.NODE_ENV !== "test") {
    keepBackgroundTaskAlive(runJob(MMARKET_EXPORT_JOB_NAME, {
      jobId: result.job.id,
      organizationId: input.organizationId,
      requestId: input.requestId,
    }).catch(() => null));
  }
  return result;
};

export const runMMarketExportJob = async (
  payload?: JobPayload,
): Promise<{ job: string; status: "ok" | "skipped"; details?: Record<string, unknown> }> => {
  await timeoutAbandonedMMarketExportJobs();

  const requestPayload =
    payload && typeof payload === "object" && payload !== null
      ? (payload as Record<string, unknown>)
      : {};
  const jobId = typeof requestPayload.jobId === "string" ? requestPayload.jobId : "";

  const job = jobId
    ? await prisma.mMarketExportJob.findFirst({
        where: { id: jobId, status: MMarketExportJobStatus.QUEUED },
      })
    : await prisma.mMarketExportJob.findFirst({
        where: { status: MMarketExportJobStatus.QUEUED },
        orderBy: { createdAt: "asc" },
      });

  if (!job) {
    return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "empty" } };
  }

  const leaseToken = randomUUID();
  const claim = await prisma.$transaction(async (tx) => {
    await lockMMarketOrganization(tx, job.orgId);
    const claimedAt = new Date();
    return tx.mMarketExportJob.updateMany({
      where: {
        id: job.id,
        status: MMarketExportJobStatus.QUEUED,
        createdAt: { gte: new Date(claimedAt.getTime() - MMARKET_EXPORT_JOB_TIMEOUT_MS) },
      },
      data: {
        status: MMarketExportJobStatus.RUNNING,
        attemptCount: { increment: 1 },
        leaseToken,
        leaseExpiresAt: new Date(claimedAt.getTime() + MMARKET_EXPORT_JOB_TIMEOUT_MS),
        startedAt: claimedAt,
        finishedAt: null,
        errorReportJson: Prisma.DbNull,
        responseJson: Prisma.DbNull,
      },
    });
  });
  if (claim.count !== 1) {
    return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "claimed" } };
  }
  const running = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });

  let plan: MMarketExportPlan | null = null;
  let connection: MMarketExportConnection | null = null;
  let dispatchedAt: string | null = null;
  let providerAcknowledged = false;
  const jobStats = asRecord(job.payloadStatsJson);

  try {
    await assertMarketplaceFeature(job.orgId);
    if (jobStats?.snapshotScope !== "CATALOG" || typeof jobStats.reviewKey !== "string") {
      throw new AppError("mMarketFullCatalogReviewRequired", "CONFLICT", 409);
    }
    connection = await readMMarketExportConnection(job.orgId);
    if (!connection || connection.environment !== job.environment ||
      exportConnectionRevision(connection) !== jobStats.connectionRevision) {
      throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
    }
    const reviewed = await buildReviewedMMarketCatalog(job.orgId, connection);
    plan = reviewed.plan;
    if (reviewed.reviewKey !== jobStats.reviewKey) {
      throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
    }
    if (!plan.preflight.canExport) {
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    }

    const prepared = await prepareMMarketPhotos(job.orgId, plan.payload.products);
    // The catalog can change while we download images. Never send stale stock
    // or prices, even if the connection and worker lease are still valid.
    const current = await readMMarketExportConnection(job.orgId);
    if (!current || exportConnectionRevision(current) !== reviewed.revision) {
      throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
    }
    const checked = await buildReviewedMMarketCatalog(job.orgId, current);
    if (!checked.plan.preflight.canExport || checked.reviewKey !== reviewed.reviewKey) {
      throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
    }
    plan.payload = { products: prepared };
    plan.payloadStats = { ...plan.payloadStats, payloadBytes: getPayloadBytes(plan.payload) };

    await authorizeMarketplaceExchange({
      organizationId: job.orgId,
      channel: "MMARKET",
      jobId: job.id,
      full: true,
    });
    const dispatch = await prisma.$transaction(async (tx) => {
      await lockMMarketOrganization(tx, job.orgId);
      const current = await readMMarketExportConnection(job.orgId, tx);
      if (!current || exportConnectionRevision(current) !== reviewed.revision) {
        throw new AppError("mMarketExportPlanChanged", "CONFLICT", 409);
      }
      const attemptTime = new Date();
      const dispatch = await tx.mMarketExportJob.updateMany({
        where: { id: job.id, status: MMarketExportJobStatus.RUNNING, leaseToken, leaseExpiresAt: { gt: attemptTime } },
        data: {
          payloadStatsJson: toJson({ ...jobStats, ...reviewed.plan.payloadStats, dispatchedAt: attemptTime.toISOString() }),
        },
      });
      return dispatch.count === 1 ? attemptTime.toISOString() : null;
    });
    if (dispatch === null) {
      return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "leaseLost" } };
    }
    dispatchedAt = dispatch;
    const remoteResult = await sendMMarketPayload({
      environment: job.environment,
      token: reviewed.token,
      payload: plan.payload,
    });
    providerAcknowledged = true;

    const exportedAt = new Date();
    const productResults = plan.exportedProductIds.map((productId) => ({
      productId, sku: null, name: null, status: "exported", reason: null,
    }));
    const completedPlan = plan;
    const connectionUsed = connection;
    const finished = await prisma.$transaction(async (tx) => {
      const completion = await tx.mMarketExportJob.updateMany({
        where: {
          id: job.id,
          status: MMarketExportJobStatus.RUNNING,
          leaseToken,
        },
        data: {
          status: MMarketExportJobStatus.DONE,
          finishedAt: exportedAt,
          leaseToken: null,
          leaseExpiresAt: null,
          payloadStatsJson: toJson({
            ...jobStats,
            ...completedPlan.payloadStats,
            dispatchedAt,
            httpStatus: remoteResult.status,
          }),
          errorReportJson: Prisma.DbNull,
          responseJson: toJson({
            httpStatus: remoteResult.status,
            body: remoteResult.body,
            productResults,
          }),
        },
      });
      if (completion.count !== 1) {
        return null;
      }
      const completedJob = await tx.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });
      if (completedPlan.exportedProductIds.length > 0) {
        await tx.mMarketIncludedProduct.updateMany({
          where: {
            orgId: job.orgId,
            storeId: { in: completedPlan.preflight.catalogStores.map((store) => store.storeId) },
            productId: { in: completedPlan.exportedProductIds },
          },
          data: { lastExportedAt: exportedAt },
        });
      }
      await tx.mMarketIntegration.updateMany({
        where: { orgId: job.orgId, ...connectionUsed },
        data: {
          status: MMarketIntegrationStatus.READY,
          lastSyncAt: exportedAt,
          lastSyncStatus: MMarketLastSyncStatus.SUCCESS,
          lastErrorSummary: null,
        },
      });
      await writeAuditLog(tx, {
        organizationId: job.orgId,
        actorId: job.requestedById,
        action: "MMARKET_EXPORT_FINISHED",
        entity: "MMarketExportJob",
        entityId: completedJob.id,
        before: toJson(running),
        after: toJson(completedJob),
        requestId:
          typeof requestPayload.requestId === "string" ? requestPayload.requestId : randomUUID(),
      });
      return completedJob;
    });
    if (!finished) {
      return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "leaseLost" } };
    }

    return {
      job: MMARKET_EXPORT_JOB_NAME,
      status: "ok",
      details: { jobId: finished.id, exportedProducts: plan.payload.products.length },
    };
  } catch (error) {
    const networkError = resolveMMarketNetworkError(error);
    const reason = resolveMMarketExportFailureReason(error, networkError);
    const outcomeUnknown = Boolean(dispatchedAt && (
      providerAcknowledged ||
      networkError ||
      !(error instanceof MMarketRemoteError) ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300)
    ));
    const message = outcomeUnknown ? "mMarketExportOutcomeUnknown" : reason;

    const remoteResponse: MMarketRemoteErrorResponse | null =
      error instanceof MMarketRemoteError
        ? {
            httpStatus: error.status,
            body: error.body,
            reason: error.reason,
          }
        : null;

    const errorReport = toJson({
      ...(plan
        ? buildMMarketErrorReport({
            environment: job.environment,
            requestIdempotencyKey: job.requestIdempotencyKey,
            preflight: plan.preflight,
            payload: plan.payload,
            payloadBytes: getPayloadBytes(plan.payload),
            payloadStats: plan.payloadStats,
            reason: message,
            ...(error instanceof AppError && error.message.startsWith("mMarketPhoto")
              ? { photoIssue: error.details } : {}),
            remoteResponse,
            networkError,
          })
        : {
            environment: job.environment,
            endpoint: MMARKET_IMPORT_ENDPOINTS[job.environment],
            requestIdempotencyKey: job.requestIdempotencyKey,
            reason: message,
            remoteResponse: remoteResponse ?? null,
            networkError: networkError ?? null,
          }),
      outcomeUnknown,
      ...(outcomeUnknown ? { diagnosticReason: reason } : {}),
    });

    const failed = await prisma.$transaction(async (tx) => {
      const failure = await tx.mMarketExportJob.updateMany({
        where: { id: job.id, status: MMarketExportJobStatus.RUNNING, leaseToken },
        data: {
          status: MMarketExportJobStatus.FAILED,
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
          errorReportJson: errorReport,
          responseJson: remoteResponse ? toJson(remoteResponse) : Prisma.DbNull,
        },
      });
      if (failure.count !== 1) {
        return null;
      }
      const failedJob = await tx.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });
      if (connection && dispatchedAt) {
        await tx.mMarketIntegration.updateMany({
          where: { orgId: job.orgId, ...connection },
          data: {
            status: MMarketIntegrationStatus.ERROR,
            lastSyncAt: new Date(),
            lastSyncStatus: MMarketLastSyncStatus.FAILED,
            lastErrorSummary: message,
          },
        });
      }
      await writeAuditLog(tx, {
        organizationId: job.orgId,
        actorId: job.requestedById,
        action: "MMARKET_EXPORT_FAILED",
        entity: "MMarketExportJob",
        entityId: failedJob.id,
        before: toJson(running),
        after: toJson({ ...failedJob, errorReport }),
        requestId:
          typeof requestPayload.requestId === "string" ? requestPayload.requestId : randomUUID(),
      });
      return failedJob;
    });
    if (!failed) {
      return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "leaseLost" } };
    }

    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("mMarketExportFailed", "INTERNAL_SERVER_ERROR", 500);
  }
};

export const __buildMMarketExportPlanForTests = async (
  organizationId: string,
  storeId?: string | null,
) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("testOnly");
  }
  const integration = await prisma.mMarketIntegration.findUnique({
    where: { orgId: organizationId },
    select: {
      environment: true,
      apiTokenEncrypted: true,
    },
  });
  const token = integration?.apiTokenEncrypted ? decryptToken(integration.apiTokenEncrypted) : null;
  return buildMMarketExportPlan({
    organizationId,
    storeId,
    environment: integration?.environment ?? MMarketEnvironment.DEV,
    token,
    catalog: !storeId,
  });
};

export const __resolveMMarketExportFailureReasonForTests = (error: unknown) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("testOnly");
  }
  return resolveMMarketExportFailureReason(error);
};
