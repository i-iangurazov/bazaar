import { MMARKET_MODERATION_MAX_ROWS, validMMarketReceiptSku } from "@/lib/mMarketModeration";
import { mMarketProviderLabel, projectMMarketReceipt, receiptCount } from "@/lib/mMarketReceipt";
import type { MMarketSellerSnapshot } from "@/lib/mMarketSeller";
import {
  compareSellerCoverage,
  readSellerProof,
  type MMarketCoverage,
  type SellerProof,
} from "./mMarketSellerCoverage";
import { assertCommercePermission, resolveCommerceAccessibleStoreIds } from "./commerceAccess";
import {
  previewDraftCatalog,
  type CatalogReason,
  type UnavailableSelection,
} from "./mMarketDraftPreview";
import { catalogUtcTimestamp } from "./mMarketCatalogProjection";
import { mMarketSellingPrices } from "./mMarketSellingPrice";
import {
  fingerprintMMarketPlan,
  mMarketPayloadBytes as getPayloadBytes,
} from "./mMarketExportFootprint";
import { mMarketPhotoSources, MMARKET_REQUIRED_PHOTOS } from "./mMarketPhotoSource";
import { prepareMMarketPhotos } from "./mMarketPhotos";
import {
  assertMarketplaceFeature,
  claimMarketplaceChannel,
  releaseMarketplaceChannelIfUnused,
  authorizeMarketplaceExchange,
} from "./marketplaceSubscription";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";

import {
  MMarketEnvironment,
  MMarketExportJobStatus,
  MMarketIntegrationStatus,
  MMarketLastSyncStatus,
  Prisma,
  type PrismaClient,
  type MMarketExportJob,
} from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { assertExternalProviderCallAllowed } from "@/server/config/runtime";
import { AppError } from "@/server/services/errors";
import { getRedisPublisher } from "@/server/redis";
import { runJob, type JobPayload } from "@/server/jobs";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { toJson } from "@/server/services/json";
import { writeAuditLog } from "@/server/services/audit";
import { normalizeProductImageUrl } from "@/server/services/productImageStorage";
import {
  MMARKET_IMPORT_ENDPOINTS,
  MMARKET_REQUEST_TIMEOUT_MS,
  MMarketRemoteError,
  sendMMarketPayload,
  isMMarketAcceptance,
  readLimitedResponse,
} from "./mMarketProvider";
import { loadEffectivePermissionSnapshot } from "./permissions";
import { userHasAllStoreAccess } from "./storeAccess";
export { MMARKET_IMPORT_ENDPOINTS, isMMarketAcceptance } from "./mMarketProvider";

const MMARKET_EXPORT_LOCK_PREFIX = "mmarket:export:";
const MMARKET_EXPORT_COOLDOWN_MS = 15 * 60 * 1000;
export const MMARKET_EXPORT_JOB_NAME = "mmarket-export";
const MMARKET_SPEC_REQUEST_TIMEOUT_MS = 5_000;

const parsePositiveIntEnv = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const MMARKET_EXPORT_JOB_TIMEOUT_MS = parsePositiveIntEnv(
  process.env.MMARKET_EXPORT_JOB_TIMEOUT_MS,
  60 * 60 * 1000,
);

const MMARKET_PRODUCT_SELECTION_AUDIT_ACTION = "MMARKET_PRODUCT_SELECTION_UPDATED";

const memoryCooldownStore = new Map<string, number>();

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
  | "CATALOG_INCOMPLETE"
  | "REVIEW_LISTING"
  | "PRICE_CONFLICT"
  | "INVALID_QUANTITY"
  | "NO_PRODUCTS_SELECTED"
  | "MISSING_SKU"
  | "DUPLICATE_SKU"
  | "INVALID_NAME_LENGTH"
  | "MISSING_PRICE"
  | "SUSPICIOUS_PRICE"
  | "MISSING_CATEGORY"
  | "SHORT_DESCRIPTION"
  | "INVALID_IMAGES_COUNT"
  | "NON_DIRECT_IMAGE_URL"
  | "MISSING_STOCK_MAPPING"
  | "MISSING_SPECS";

export type MMarketPreflightWarningCode =
  "SPECS_VALIDATION_SKIPPED" | "SPECS_MULTIPLE_VALUES" | "SPECS_KEY_UNRECOGNIZED";

export type MMarketPreflightResult = {
  coverage: MMarketCoverage;
  fingerprint: string;
  canExportReady: boolean;
  omitted: number;
  unavailableSelections: UnavailableSelection[];
  branches: { id: string; branchId: string; name: string; count: number; passed: number }[];
  listings: {
    sku: string;
    name: string;
    price: number;
    retainedCategory?: string;
    stock: { branch_id: string; quantity: number }[];
  }[];
  generatedAt: Date;
  canExport: boolean;
  store: {
    storeId: string;
    storeName: string;
    externalStoreId: string | null;
  } | null;
  summary: {
    mode: "IN_STOCK_ONLY" | "INCLUDES_PREVIOUS_ZERO";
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
  identities: Awaited<ReturnType<typeof previewDraftCatalog>>["identities"];
  mode: MMarketExportMode;
  preflight: MMarketPreflightResult;
  payload: MMarketPayload;
  exportedProductIds: string[];
  payloadStats: Record<string, unknown>;
  errorReport: Record<string, unknown>;
};

type MMarketRemoteErrorResponse = {
  httpStatus: number;
  body: unknown;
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
    { mMarketDraft: { photoUrls: { isEmpty: false } } },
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

const resolveMMarketStoreMappingContext = async (input: {
  organizationId: string;
  storeId?: string | null;
}): Promise<MMarketStoreMappingContext> => {
  const store = await resolveIntegrationStoreContext(input);
  const mapping = await prisma.mMarketBranchMapping.findUnique({
    where: {
      orgId_storeId: {
        orgId: input.organizationId,
        storeId: store.storeId,
      },
    },
    select: { mmarketBranchId: true },
  });
  const externalStoreId = normalizeBranchId(mapping?.mmarketBranchId);
  if (!externalStoreId) {
    throw new AppError("integrationStoreMappingRequired", "CONFLICT", 409);
  }
  return { ...store, externalStoreId };
};

const buildStoreProductWhere = (storeId: string): Prisma.ProductWhereInput => ({
  storeProducts: {
    some: {
      storeId,
      isActive: true,
    },
  },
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

export { decryptToken as decryptMMarketToken };

const resolveStoredIntegrationStatus = (input: {
  hasToken: boolean;
  mappingsComplete: boolean;
}) => {
  if (!input.hasToken || !input.mappingsComplete) {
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
  mappingsComplete: boolean;
}) => {
  const hasToken = Boolean(input.integration?.apiTokenEncrypted);
  if (!hasToken || !input.mappingsComplete) {
    return "NOT_CONFIGURED" as const;
  }
  if (input.integration?.status === MMarketIntegrationStatus.ERROR) {
    return "ERROR" as const;
  }
  return "READY" as const;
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

const normalizeCooldownSeconds = (ttlMs: number) => {
  if (ttlMs <= 0) {
    return 0;
  }
  return Math.ceil(ttlMs / 1000);
};

const getMemoryCooldownSeconds = (key: string) => {
  const expiresAt = memoryCooldownStore.get(key) ?? 0;
  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) {
    memoryCooldownStore.delete(key);
    return 0;
  }
  return normalizeCooldownSeconds(remainingMs);
};

const getCooldownSeconds = async (orgId: string) => {
  const key = `${MMARKET_EXPORT_LOCK_PREFIX}${orgId}`;
  const redis = getRedisPublisher();
  if (redis) {
    try {
      const ttlMs = await redis.pttl(key);
      if (ttlMs > 0) {
        return normalizeCooldownSeconds(ttlMs);
      }
      if (ttlMs === -2) {
        return 0;
      }
    } catch {
      // Fallback to memory cooldown in non-redis environments.
    }
  }
  return getMemoryCooldownSeconds(key);
};

const acquireCooldownLock = async (orgId: string) => {
  const key = `${MMARKET_EXPORT_LOCK_PREFIX}${orgId}`;
  const redis = getRedisPublisher();
  if (redis) {
    try {
      const result = await redis.set(
        key,
        String(Date.now() + MMARKET_EXPORT_COOLDOWN_MS),
        "PX",
        MMARKET_EXPORT_COOLDOWN_MS,
        "NX",
      );
      if (result === "OK") {
        return {
          acquired: true as const,
          remainingSeconds: normalizeCooldownSeconds(MMARKET_EXPORT_COOLDOWN_MS),
        };
      }
      const remainingSeconds = await getCooldownSeconds(orgId);
      return { acquired: false as const, remainingSeconds };
    } catch {
      // Fallback to memory lock in non-redis environments.
    }
  }

  const remainingSeconds = getMemoryCooldownSeconds(key);
  if (remainingSeconds > 0) {
    return { acquired: false as const, remainingSeconds };
  }

  memoryCooldownStore.set(key, Date.now() + MMARKET_EXPORT_COOLDOWN_MS);
  return {
    acquired: true as const,
    remainingSeconds: normalizeCooldownSeconds(MMARKET_EXPORT_COOLDOWN_MS),
  };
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
  const endpoint = process.env[`MMARKET_SPECS_KEYS_ENDPOINT_${input.environment}`]?.trim() ?? "";
  if (!endpoint || !input.token || !input.categories.length) {
    return {
      mode: "SEND_AS_IS",
      globalWarnings: ["SPECS_VALIDATION_SKIPPED"],
      allowedByCategory: new Map(),
    };
  }

  const allowedByCategory = new Map<string, Set<string>>();
  assertExternalProviderCallAllowed("m-market");
  for (const category of input.categories) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), MMARKET_SPEC_REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(endpoint);
      if (
        url.origin !== new URL(MMARKET_IMPORT_ENDPOINTS[input.environment]).origin ||
        url.username ||
        url.password
      )
        throw new Error("invalid_specs_endpoint");
      url.searchParams.set("name", category);
      const response = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        headers: {
          Authorization: `Token ${input.token}`,
        },
        signal: controller.signal,
      });
      const raw = await readLimitedResponse(response);
      if (raw === null) throw new Error("response_too_large");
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
          quantity: entry.quantity,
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

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const normalizeMMarketExportMode = (value: unknown): MMarketExportMode =>
  value === "READY_ONLY" ? "READY_ONLY" : "ALL_INCLUDED";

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

// A failed import may already have changed stock remotely. Only a newer,
// complete seller statement can supersede an uncertain delivery. A failure
// before the worker reached the provider has no such effect.
const latestMMarketReceipt = async (
  db: MMarketDbClient,
  orgId: string,
  environment: MMarketEnvironment,
) => {
  const [receipt] = await db.$queryRaw<{ id: string; finishedAt: Date; uncertain: boolean }[]>`
    SELECT id, "finishedAt", status IN ('TIMED_OUT','FAILED') AS uncertain
    FROM "MMarketExportJob"
    WHERE "orgId"=${orgId} AND environment::text=${environment} AND "finishedAt" IS NOT NULL
      AND (status IN ('DONE','COMPLETED_WITH_ERRORS')
        OR (status IN ('FAILED','TIMED_OUT') AND "startedAt" IS NOT NULL
          AND ("payloadStatsJson"->>'providerAttempted') IS DISTINCT FROM 'false'))
    ORDER BY "finishedAt" DESC, id DESC LIMIT 1`;
  return receipt ?? null;
};
const buildMMarketExportPlan = async (input: {
  snapshot?: MMarketSellerSnapshot;
  queuedProof?: SellerProof;
  validatedSpecs?: RemoteSpecCatalog;
  organizationId: string;
  storeId?: string | null;
  environment: MMarketEnvironment;
  token: string | null;
  mode?: MMarketExportMode;
}): Promise<MMarketExportPlan> => {
  const exportMode = normalizeMMarketExportMode(input.mode);
  const storeContext = await resolveMMarketStoreMappingContext({
    organizationId: input.organizationId,
    storeId: input.storeId,
  });
  const { report, candidate, identities, history } = await previewDraftCatalog(
    { organizationId: input.organizationId, storeIds: null, userId: "" },
    true,
  );
  const products = report.rows;
  const payload = buildMMarketPayload(candidate?.products ?? []);
  const retained = new Set(products.filter((r) => r.retainedCategory).map((r) => r.sku));
  const latest = await latestMMarketReceipt(prisma, input.organizationId, input.environment);
  const { coverage, proof } = compareSellerCoverage({
    history,
    identities,
    latest,
    snapshot: input.snapshot,
    queuedProof: input.queuedProof,
    listings: products
      .filter((r) => !r.reasons.length && r.price !== null)
      .map((r) => ({
        sku: r.sku,
        price: r.price!,
        stock: r.stock,
      })),
    now: Date.now(),
  });
  // Local previews and enqueue never send category names or tokens anywhere.
  const remoteSpecCatalog: RemoteSpecCatalog = input.validatedSpecs ?? {
    mode: "SEND_AS_IS",
    globalWarnings: ["SPECS_VALIDATION_SKIPPED"],
    allowedByCategory: new Map(),
  };
  const issueMap: Record<CatalogReason, MMarketPreflightIssueCode> = {
    missingSku: "MISSING_SKU",
    duplicateSku: "DUPLICATE_SKU",
    invalidName: "INVALID_NAME_LENGTH",
    missingPrice: "MISSING_PRICE",
    suspiciousPrice: "SUSPICIOUS_PRICE",
    priceConflict: "PRICE_CONFLICT",
    quantity: "INVALID_QUANTITY",
    variantStock: "INVALID_QUANTITY",
    unavailable: "INVALID_QUANTITY",
    categoryCheck: "MISSING_CATEGORY",
    shortDescription: "SHORT_DESCRIPTION",
    missingPhotos: "INVALID_IMAGES_COUNT",
    invalidPhotoLinks: "NON_DIRECT_IMAGE_URL",
    templateCheck: "MISSING_SPECS",
    photoCheck: "REVIEW_LISTING",
    busy: "REVIEW_LISTING",
    absent: "REVIEW_LISTING",
    stale: "REVIEW_LISTING",
    incomplete: "MISSING_SPECS",
    manufacturer: "MISSING_SPECS",
  };
  const validationResults = products.map((r) => {
    const errors = Array.from(new Set(r.reasons.map((reason) => issueMap[reason])));
    const warnings: MMarketPreflightWarningCode[] = [];
    const allowed = remoteSpecCatalog.allowedByCategory.get(r.category);
    if (allowed && ["Тип", "Цвет", "Производители", "Модель"].some((key) => !allowed.has(key)))
      warnings.push("SPECS_KEY_UNRECOGNIZED");
    return {
      productId: r.productId,
      status: errors.length
        ? ("invalid" as const)
        : warnings.length
          ? ("warning" as const)
          : ("valid" as const),
      errors,
      warnings,
      canExport: errors.length === 0 && !!candidate && !!proof && !!input.token,
    };
  });
  const failedProducts = products.flatMap(({ productId, sku, name }, i) => {
    const { errors: issues, warnings } = validationResults[i];
    return issues.length ? [{ productId, sku, name, issues, warnings }] : [];
  });
  const exportedProductIds = validationResults.filter((r) => r.canExport).map((r) => r.productId);
  const activeIncludedCount = new Set([
    ...products.map((item) => item.productId),
    ...report.unavailableSelections.map((item) => item.productId),
  ]).size;
  const mappedStores = report.stores;
  const blockerCounts = countByCode(failedProducts.map((item) => ({ codes: item.issues })));
  if (!activeIncludedCount) blockerCounts.NO_PRODUCTS_SELECTED = 1;
  if (
    report.duplicate ||
    report.omitted ||
    report.limited ||
    !proof ||
    report.unavailableSelections.length
  )
    blockerCounts.CATALOG_INCOMPLETE = Math.max(
      (report.omitted ?? 0) +
        report.unavailableSelections.filter((item) => !item.wasExported).length,
      coverage.omitted.length,
      1,
    );
  const warningCounts = countByCode(validationResults.map((r) => ({ codes: r.warnings })));
  for (const key of remoteSpecCatalog.globalWarnings)
    warningCounts[key] = (warningCounts[key] ?? 0) + 1;
  const cooldownSeconds = await getCooldownSeconds(input.organizationId);
  const nextAllowedAt = cooldownSeconds ? new Date(Date.now() + cooldownSeconds * 1000) : null;
  const remoteMismatch =
    input.validatedSpecs &&
    process.env[`MMARKET_SPECS_KEYS_ENDPOINT_${input.environment}`]?.trim() &&
    (remoteSpecCatalog.mode !== "REMOTE" || !!warningCounts.SPECS_KEY_UNRECOGNIZED);
  const canExportReady =
    !remoteMismatch && !!candidate && !!proof && !!input.token && payload.products.length > 0;
  const canExport = canExportReady && (exportMode === "READY_ONLY" || !failedProducts.length);
  const fingerprint = fingerprintMMarketPlan({
    organizationId: input.organizationId,
    environment: input.environment,
    token: input.token,
    storeId: storeContext.storeId,
    report,
    proof: proof && [proof.capturedAt, proof.digest, proof.count],
    receiptId: latest?.id ?? null,
    history: history
      .map((h) =>
        JSON.stringify([h.productId, h.storeId, h.sentBranchId, h.sentSku, h.lastExportedAt]),
      )
      .sort(),
    identities,
    payload,
  });
  const preflight: MMarketPreflightResult = {
    coverage,
    fingerprint,
    canExportReady,
    omitted: report.omitted ?? 0,
    unavailableSelections: report.unavailableSelections,
    branches: report.stores,
    listings: payload.products.map(({ sku, name, price, stock, category }) => ({
      sku,
      name,
      price,
      stock,
      ...(retained.has(sku) ? { retainedCategory: category } : {}),
    })),
    generatedAt: new Date(),
    canExport,
    store: {
      storeId: storeContext.storeId,
      storeName: storeContext.storeName,
      externalStoreId: storeContext.externalStoreId,
    },
    summary: {
      mode: payload.products.some((p) => p.stock.some((s) => s.quantity === 0))
        ? "INCLUDES_PREVIOUS_ZERO"
        : "IN_STOCK_ONLY",
      storesTotal: mappedStores.length,
      storesMapped: mappedStores.length,
      productsConsidered: activeIncludedCount,
      productsReady: payload.products.length,
      productsFailed: failedProducts.length,
    },
    blockers: {
      total:
        failedProducts.length +
        (activeIncludedCount === 0 ? 1 : 0) +
        (blockerCounts.CATALOG_INCOMPLETE ?? 0),
      byCode: blockerCounts,
      missingStoreMappings: [],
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
    fingerprint,
    sellerProof: proof,
    previousReceiptId: latest?.id ?? null,
    providerAttempted: false,
    exportMode,
    branchNames: mappedStores
      .filter((s) => s.passed)
      .map((s) => s.name)
      .join(", "),
    catalogStoreIds: mappedStores.map((s) => s.id),
    storeId: storeContext.storeId,
    storeName: storeContext.storeName,
    externalStoreId: storeContext.externalStoreId,
    productCount: payload.products.length,
    selectedProducts: activeIncludedCount,
    storesTotal: mappedStores.length,
    storesMapped: mappedStores.length,
    failedProducts: failedProducts.length,
    warningCount: preflight.warnings.total,
    consideredProducts: activeIncludedCount,
    payloadBytes,
  };

  return {
    identities,
    mode: exportMode,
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
  storeId: string,
  removing: boolean,
) => {
  const uniqueIds = Array.from(new Set(productIds.map((id) => id.trim()).filter(Boolean)));
  if (!uniqueIds.length) {
    return [];
  }

  const membership = buildStoreProductWhere(storeId);
  const products = await prisma.product.findMany({
    where: {
      organizationId,
      id: { in: uniqueIds },
      // Permit removing an existing orphan selection only in this exact store.
      ...(removing
        ? { OR: [membership, { mMarketInclusions: { some: { orgId: organizationId, storeId } } }] }
        : membership),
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
  const [integration, stores, mappings] = await Promise.all([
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
    prisma.store.count({
      where: {
        organizationId,
        ...(accessibleStoreIds ? { id: { in: accessibleStoreIds } } : {}),
      },
    }),
    prisma.mMarketBranchMapping.count({
      where: {
        orgId: organizationId,
        ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
        mmarketBranchId: { not: "" },
      },
    }),
  ]);

  const mappingsComplete = stores > 0 && mappings > 0;
  const status = resolveOverviewStatus({ integration, mappingsComplete });

  return {
    configured: Boolean(integration?.apiTokenEncrypted) && mappingsComplete,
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
  const [integration, stores, mappings, cooldownSeconds, hiddenStore] = await Promise.all([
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
    accessibleStoreIds
      ? prisma.store.findFirst({
          where: { organizationId, id: { notIn: accessibleStoreIds } },
          select: { id: true },
        })
      : null,
  ]);

  const mappingByStoreId = new Map(
    mappings.map((mapping) => [mapping.storeId, normalizeBranchId(mapping.mmarketBranchId)]),
  );
  const mappedCount = stores.filter(
    (store) => (mappingByStoreId.get(store.id) ?? "").length > 0,
  ).length;
  const branchIds = stores.map((s) => mappingByStoreId.get(s.id)).filter(Boolean);
  const mappingsComplete = mappedCount > 0 && new Set(branchIds).size === mappedCount;
  const status = resolveOverviewStatus({ integration, mappingsComplete });

  return {
    canConfigure: !hiddenStore,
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
          configured: Boolean(integration.apiTokenEncrypted) && mappingsComplete,
        }
      : {
          id: null,
          status: "NOT_CONFIGURED" as const,
          rawStatus: MMarketIntegrationStatus.DISABLED,
          environment: MMarketEnvironment.PROD,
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
      mMarketDraft: { select: { category: true, photoUrls: true } },
      sku: true,
      category: true,
      photoUrl: true,
      images: { select: { url: true, position: true }, orderBy: { position: "asc" } },
    },
  });
  if (!product) throw new AppError("productNotFound", "NOT_FOUND", 404);
  const [result] = await prepareMMarketPhotos(
    input.organizationId,
    [
      {
        sku: product.sku,
        images: product.mMarketDraft?.photoUrls.length
          ? product.mMarketDraft.photoUrls
          : mMarketPhotoSources(product),
      },
    ],
    true,
  );
  return {
    ...result,
    category: product.mMarketDraft?.category.trim() || null,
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
        mMarketDraft: { select: { category: true, listingTitle: true, photoUrls: true } },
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
  const [snapshots, sellingPrice] = await Promise.all([
    productIds.length
      ? prisma.inventorySnapshot.findMany({
          where: {
            productId: { in: productIds },
            variantKey: "BASE",
            storeId: storeContext.storeId,
          },
          select: { productId: true, onHand: true },
        })
      : Promise.resolve([]),
    mMarketSellingPrices(prisma, input.organizationId, [storeContext.storeId], productIds),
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

      return {
        id: product.id,
        sku: product.sku,
        name: product.mMarketDraft?.listingTitle || product.name,
        category: product.mMarketDraft?.category.trim() || null,
        exportPriceKgs: sellingPrice(
          product.id,
          storeContext.storeId,
          product.storePrices[0]?.priceKgs ?? product.basePriceKgs,
        ),
        imageUrl: product.mMarketDraft?.photoUrls[0] ?? resolveMMarketListImageUrl(product),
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
    !input.included,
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
        where: { orgId: input.organizationId, storeId: null, lastExportedAt: null },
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
      if (
        await tx.mMarketIncludedProduct.findFirst({
          where: {
            orgId: input.organizationId,
            storeId: storeContext.storeId,
            productId: { in: productIds },
            lastExportedAt: { not: null },
          },
          select: { id: true },
        })
      )
        throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
      await tx.mMarketIncludedProduct.deleteMany({
        where: {
          orgId: input.organizationId,
          storeId: storeContext.storeId,
          productId: { in: productIds },
          lastExportedAt: null,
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
    if (input.clearToken && tokenInput) throw new AppError("invalidInput", "BAD_REQUEST", 400);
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
      mappingsComplete: Boolean(mappedStore),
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
    expectedBranchId?: string;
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
    // Compare inside the same organization lock as the write. A settings
    // refresh must never let one operator silently replace another's changes.
    for (const {storeId, expectedBranchId} of input.mappings) {
      if (expectedBranchId !== undefined &&
          (nextMappings.get(normalizeStoreId(storeId)) ?? "") !== normalizeBranchId(expectedBranchId)) {
        throw new AppError("conflict", "CONFLICT", 409);
      }
    }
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

    // Preserve every previously sent identity, even if no active job holds a lease.
    const historicalMapping = await tx.mMarketIncludedProduct.findFirst({
      where: {
        orgId: input.organizationId,
        lastExportedAt: { not: null },
        OR: [
          { storeId: { in: [...changedMappings.keys()] } },
          { sentBranchId: { in: [...changedBranchIds] } },
        ],
      },
      select: { id: true },
    });
    if (historicalMapping) throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);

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
      mappingsComplete: mappedCount > 0,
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
        environment: MMarketEnvironment.PROD,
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

export const runMMarketPreflight = async (
  organizationId: string,
  storeId?: string | null,
  snapshot?: MMarketSellerSnapshot,
) => {
  await assertMarketplaceFeature(organizationId);
  const integration = await prisma.mMarketIntegration.findUnique({
    where: { orgId: organizationId },
    select: {
      environment: true,
      apiTokenEncrypted: true,
    },
  });

  const token = integration?.apiTokenEncrypted ? decryptToken(integration.apiTokenEncrypted) : null;
  const plan = await buildMMarketExportPlan({
    snapshot,
    organizationId,
    storeId,
    environment: integration?.environment ?? MMarketEnvironment.DEV,
    token,
  });

  return plan.preflight;
};

const historyScope = (accessibleStoreIds?: string[] | null) =>
  accessibleStoreIds
    ? Prisma.sql`AND "storeId" IN (${Prisma.join(accessibleStoreIds)})
        AND jsonb_typeof("payloadStatsJson"->'catalogStoreIds') = 'array'
        AND ("payloadStatsJson"->'catalogStoreIds') <> '[]'::jsonb
        AND ("payloadStatsJson"->'catalogStoreIds') <@ ${JSON.stringify(accessibleStoreIds)}::jsonb`
    : Prisma.empty;

export const listMMarketExportJobs = async (
  organizationId: string,
  limit = 50,
  accessibleStoreIds?: string[] | null,
) => {
  const take = Math.max(1, Math.min(200, Math.trunc(limit)));
  if (accessibleStoreIds && !accessibleStoreIds.length) return [];
  type HistoryEntry = Pick<
    MMarketExportJob,
    | "id"
    | "storeId"
    | "environment"
    | "createdAt"
    | "finishedAt"
    | "startedAt"
    | "status"
    | "payloadStatsJson"
    | "errorReportJson"
  >;
  // The polling list needs counters, warnings and actionable errors only. Never
  // load the full catalog, worker lease or raw provider response into memory.
  // Enforce the same complete-scope rule as report download before pagination.
  const scope = historyScope(accessibleStoreIds);
  const jobs = await prisma.$queryRaw<(HistoryEntry & { providerWarningCount: unknown })[]>`
    SELECT id, "storeId", environment::text AS environment, "createdAt", "finishedAt", "startedAt", status::text AS status,
      CASE WHEN jsonb_typeof("payloadStatsJson")='object' THEN
        jsonb_strip_nulls(jsonb_build_object(
          'storeName', "payloadStatsJson"->'storeName',
          'productCount', "payloadStatsJson"->'productCount',
          'remainingSeconds', "payloadStatsJson"->'remainingSeconds',
          'httpStatus', "payloadStatsJson"->'httpStatus',
          'warningCount', "payloadStatsJson"->'warningCount',
          'providerAttempted', "payloadStatsJson"->'providerAttempted',
          'branchNames', "payloadStatsJson"->'branchNames',
          'catalogStoreIds', "payloadStatsJson"->'catalogStoreIds'
        )) END AS "payloadStatsJson",
      "payloadStatsJson"->'providerWarningCount' AS "providerWarningCount",
      CASE WHEN "errorReportJson" IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object(
        'reason', LEFT(COALESCE("errorReportJson"->>'reason',"errorReportJson"#>>'{error,message}'),160),
        'photoIssue', "errorReportJson"->'photoIssue',
        'warnings', "errorReportJson"->'warnings'
      )) END AS "errorReportJson"
    FROM "MMarketExportJob" WHERE "orgId"=${organizationId} ${scope}
    ORDER BY "createdAt" DESC, id DESC LIMIT ${take}`;
  return jobs
    .filter((job) => canReadMMarketReport(job.payloadStatsJson, accessibleStoreIds))
    .map((job) => ({ ...job, providerWarningCount: receiptCount(job.providerWarningCount) }));
};
export function canReadMMarketReport(stats: unknown, allowed?: string[] | null) {
  const ids = asRecord(stats)?.catalogStoreIds;
  return (
    !allowed ||
    (Array.isArray(ids) &&
      ids.length > 0 &&
      ids.every((id) => typeof id === "string" && allowed.includes(id)))
  );
}

// Never substitute the current product SKU. Older jobs recorded only product IDs,
// so require every one to match the exact branch ledger timestamp of this import.
async function getExportedPairs(
  organizationId: string,
  row: { exported: unknown; productCount: unknown; finishedAt: Date | null; storeIds: unknown },
) {
  const count = receiptCount(row.productCount);
  if (
    !count ||
    count > MMARKET_MODERATION_MAX_ROWS ||
    !Array.isArray(row.exported) ||
    row.exported.length !== count
  )
    return null;
  const byProduct = new Map<string, string | null>();
  for (const pair of row.exported) {
    if (!Array.isArray(pair)) return null;
    const [id, sku] = pair;
    if (
      typeof id !== "string" ||
      !id ||
      byProduct.has(id) ||
      (sku !== null && !validMMarketReceiptSku(sku))
    )
      return null;
    byProduct.set(id, sku);
  }
  const legacy = [...byProduct].filter(([, sku]) => sku === null).map(([id]) => id);
  if (legacy.length) {
    if (
      legacy.length !== count ||
      !row.finishedAt ||
      !Array.isArray(row.storeIds) ||
      !row.storeIds.every((id) => typeof id === "string" && !!id)
    )
      return null;
    const entries = await prisma.mMarketIncludedProduct.findMany({
      where: {
        orgId: organizationId,
        productId: { in: legacy },
        storeId: { in: row.storeIds },
        lastExportedAt: row.finishedAt,
        sentBranchId: { not: null },
      },
      select: { productId: true, sentSku: true, sentBranchId: true },
    });
    for (const { productId, sentSku, sentBranchId } of entries) {
      const previous = byProduct.get(productId);
      if (
        !sentBranchId?.trim() ||
        !validMMarketReceiptSku(sentSku) ||
        (previous !== null && previous !== sentSku)
      )
        return null;
      byProduct.set(productId, sentSku);
    }
  }
  const skus = [...byProduct.values()].filter(validMMarketReceiptSku);
  return new Set(skus).size === count
    ? new Map([...byProduct].map(([id, sku]) => [sku!, id]))
    : null;
}

// Read one receipt on demand. Keep the full product-results array off the
// application server, and apply the very same multi-store scope as history.
export async function readMMarketImportIdentity(
  organizationId: string,
  jobId: string,
  accessibleStoreIds?: string[] | null,
  reviewSkus: readonly string[] = [],
) {
  if (accessibleStoreIds && !accessibleStoreIds.length) return null;
  const scope = historyScope(accessibleStoreIds);
  const [row] = await prisma.$queryRaw<
    {
      environment: MMarketEnvironment;
      body: unknown;
      storeIds: unknown;
      productCount: unknown;
      finishedAt: Date | null;
      exported: unknown;
    }[]
  >`
    SELECT environment::text AS environment, "responseJson"->'body' AS body, "finishedAt",
      "payloadStatsJson"->'catalogStoreIds' AS "storeIds",
      "payloadStatsJson"->'productCount' AS "productCount",
      CASE WHEN jsonb_typeof("responseJson"->'productResults') = 'array' THEN (
        SELECT jsonb_agg(jsonb_build_array(items.item->'productId', items.item->'sku',
          CASE WHEN items.item->>'sku' = ANY(${reviewSkus}::text[]) THEN items.item->'sentCategory' END))
        FROM (
          SELECT item FROM jsonb_array_elements("responseJson"->'productResults') AS entries(item)
          WHERE item->>'status' = 'exported' LIMIT ${MMARKET_MODERATION_MAX_ROWS + 1}
        ) items
      ) END AS exported
    FROM "MMarketExportJob"
    WHERE "orgId" = ${organizationId} AND id = ${jobId}
      AND status IN ('DONE', 'COMPLETED_WITH_ERRORS') ${scope}
    LIMIT 1`;
  if (
    !row ||
    !canReadMMarketReport({ catalogStoreIds: row.storeIds }, accessibleStoreIds) ||
    !isMMarketAcceptance(row.body)
  )
    return null;
  const receipt = projectMMarketReceipt(row.body, row.environment);
  if (!receipt) return null;
  const pairs = await getExportedPairs(organizationId, row);
  const sentCategories = new Map<string, string>();
  if (pairs && reviewSkus.length && Array.isArray(row.exported)) {
    for (const [id, sku, raw] of row.exported) {
      const label = typeof raw === "string" ? mMarketProviderLabel(raw) : null;
      if (label && pairs.get(sku) === id) sentCategories.set(sku, label);
    }
  }
  return { receipt, pairs, sentCategories };
}

export async function getMMarketImportReceipt(
  organizationId: string,
  jobId: string,
  accessibleStoreIds?: string[] | null,
) {
  const result = await readMMarketImportIdentity(organizationId, jobId, accessibleStoreIds);
  return result
    ? { ...result.receipt, exportedSkus: result.pairs ? [...result.pairs.keys()] : null }
    : null;
}

export const getMMarketExportJob = async (
  organizationId: string,
  jobId: string,
  accessibleStoreIds?: string[] | null,
) => {
  const job = await prisma.mMarketExportJob.findFirst({
    where: {
      id: jobId,
      orgId: organizationId,
      ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
    },
  });
  return job && canReadMMarketReport(job.payloadStatsJson, accessibleStoreIds) ? job : null;
};

const timeoutAbandonedMMarketExportJobs = async (organizationId?: string) => {
  const timeoutBefore = new Date(Date.now() - MMARKET_EXPORT_JOB_TIMEOUT_MS);
  const jobs = await prisma.mMarketExportJob.findMany({
    where: {
      ...(organizationId ? { orgId: organizationId } : {}),
      finishedAt: null,
      OR: [
        {
          status: MMarketExportJobStatus.RUNNING,
          OR: [
            { leaseExpiresAt: { lt: new Date() } },
            { leaseExpiresAt: null, startedAt: { lt: timeoutBefore } },
          ],
        },
        { status: MMarketExportJobStatus.QUEUED, createdAt: { lt: timeoutBefore } },
      ],
    },
    select: {
      id: true,
      orgId: true,
      storeId: true,
      environment: true,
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
        OR: [
          {
            status: MMarketExportJobStatus.RUNNING,
            OR: [
              { leaseExpiresAt: { lt: new Date() } },
              { leaseExpiresAt: null, startedAt: { lt: timeoutBefore } },
            ],
          },
          { status: MMarketExportJobStatus.QUEUED, createdAt: { lt: timeoutBefore } },
        ],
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
    await prisma.mMarketIntegration.updateMany({
      where: { orgId: job.orgId, environment: job.environment, apiTokenEncrypted: { not: null } },
      data: {
        status: MMarketIntegrationStatus.ERROR,
        lastSyncAt: finishedAt,
        lastSyncStatus: MMarketLastSyncStatus.FAILED,
        lastErrorSummary: "mMarketExportJobTimedOut",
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
  fingerprint?: string;
  retainPreviousCategory?: boolean;
  snapshot?: MMarketSellerSnapshot;
}) => {
  await assertMarketplaceFeature(input.organizationId);
  await timeoutAbandonedMMarketExportJobs(input.organizationId);

  const integration = await prisma.mMarketIntegration.findUnique({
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

  if (!integration?.apiTokenEncrypted) {
    throw new AppError("mMarketNotConfigured", "CONFLICT", 409);
  }

  const token = decryptToken(integration.apiTokenEncrypted);
  const exportMode = normalizeMMarketExportMode(input.mode);
  const plan = await buildMMarketExportPlan({
    snapshot: input.snapshot,
    organizationId: input.organizationId,
    storeId: input.storeId,
    environment: integration.environment,
    token,
    mode: exportMode,
  });

  if (
    !plan.preflight.canExport ||
    (plan.preflight.listings.some((l) => l.retainedCategory) &&
      input.retainPreviousCategory !== true) ||
    !input.fingerprint ||
    input.fingerprint !== plan.preflight.fingerprint
  ) {
    throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
  }

  const requestIdempotencyKey = randomUUID();
  const storeId = String(plan.payloadStats.storeId);
  const cooldown = await acquireCooldownLock(input.organizationId);

  if (!cooldown.acquired) {
    const rateLimitedJob = await prisma.mMarketExportJob.create({
      data: {
        orgId: input.organizationId,
        storeId,
        environment: integration.environment,
        status: MMarketExportJobStatus.RATE_LIMITED,
        requestedById: input.actorId,
        finishedAt: new Date(),
        requestIdempotencyKey,
        payloadStatsJson: toJson({
          ...plan.payloadStats,
          rateLimited: true,
          remainingSeconds: cooldown.remainingSeconds,
        }),
        errorReportJson: toJson({
          reason: "rateLimited",
          remainingSeconds: cooldown.remainingSeconds,
        }),
      },
    });

    return {
      job: rateLimitedJob,
      remainingSeconds: cooldown.remainingSeconds,
    };
  }

  // Redis may be unavailable, and an in-process cooldown cannot protect other
  // application instances. Serialize the final admission decision in PostgreSQL.
  const queuedJob = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "MMarketIntegration" WHERE id=${integration.id} FOR UPDATE`;
    const pending = await tx.mMarketExportJob.findFirst({
      where: {
        orgId: input.organizationId,
        OR: [
          { status: { in: ["QUEUED", "RUNNING"] } },
          {
            status: { not: "RATE_LIMITED" },
            createdAt: { gt: new Date(Date.now() - MMARKET_EXPORT_COOLDOWN_MS) },
          },
        ],
      },
      select: { id: true },
    });
    const previous = await latestMMarketReceipt(tx, input.organizationId, integration.environment);
    if (pending || (previous?.id ?? null) !== plan.payloadStats.previousReceiptId)
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    return tx.mMarketExportJob.create({
      data: {
        orgId: input.organizationId,
        storeId,
        environment: integration.environment,
        status: MMarketExportJobStatus.QUEUED,
        requestedById: input.actorId,
        requestIdempotencyKey,
        payloadStatsJson: toJson(plan.payloadStats),
      },
    });
  });

  await writeAuditLog(prisma, {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: "MMARKET_EXPORT_STARTED",
    entity: "MMarketExportJob",
    entityId: queuedJob.id,
    before: null,
    after: toJson({
      id: queuedJob.id,
      status: queuedJob.status,
      environment: queuedJob.environment,
      createdAt: queuedJob.createdAt,
      payloadStats: plan.payloadStats,
    }),
    requestId: input.requestId,
  });

  if (process.env.NODE_ENV !== "test") {
    keepBackgroundTaskAlive(
      runJob(MMARKET_EXPORT_JOB_NAME, {
        jobId: queuedJob.id,
        organizationId: input.organizationId,
        requestId: input.requestId,
        storeId,
        mode: exportMode,
      }).catch(() => null),
    );
  }

  return {
    job: queuedJob,
    remainingSeconds: 0,
  };
};

async function assertCurrentMMarketActor(
  actorId: string,
  orgId: string,
  branches: MMarketPreflightResult["branches"],
) {
  const user = await prisma.user.findFirst({
    where: { id: actorId, organizationId: orgId, isActive: true, deletedAt: null },
    select: { id: true, role: true, isOrgOwner: true },
  });
  if (!user) throw new AppError("forbidden", "FORBIDDEN", 403);
  const snapshot = await loadEffectivePermissionSnapshot(prisma, { id: user.id, organizationId: orgId });
  const actor = { ...user, ...snapshot, organizationId: orgId };
  if (!userHasAllStoreAccess(actor)) throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
  assertCommercePermission(actor, "manageProducts");
  assertCommercePermission(actor, "manageIntegrations");
  const allowed = await resolveCommerceAccessibleStoreIds(prisma, actor);
  if (allowed && branches.some((b) => !allowed.includes(b.id)))
    throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
}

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

  const startedAt = new Date();
  const leaseToken = randomUUID();
  const claim = await prisma.mMarketExportJob.updateMany({
    where: { id: job.id, status: MMarketExportJobStatus.QUEUED },
    data: {
      status: MMarketExportJobStatus.RUNNING,
      attemptCount: { increment: 1 },
      leaseToken,
      leaseExpiresAt: new Date(startedAt.getTime() + MMARKET_EXPORT_JOB_TIMEOUT_MS),
      startedAt,
      finishedAt: null,
      errorReportJson: Prisma.DbNull,
      responseJson: Prisma.DbNull,
    },
  });
  if (claim.count !== 1) {
    return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "claimed" } };
  }
  const running = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });

  let plan: MMarketExportPlan | null = null;

  try {
    await assertMarketplaceFeature(job.orgId);
    const integration = await prisma.mMarketIntegration.findUnique({
      where: { orgId: job.orgId },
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

    if (!integration?.apiTokenEncrypted) {
      throw new AppError("mMarketNotConfigured", "CONFLICT", 409);
    }

    const token = decryptToken(integration.apiTokenEncrypted);
    const exportMode = normalizeMMarketExportMode(asRecord(job.payloadStatsJson)?.exportMode);
    const queuedProof = readSellerProof(asRecord(job.payloadStatsJson)?.sellerProof);
    if (!queuedProof || integration.environment !== job.environment)
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    plan = await buildMMarketExportPlan({
      queuedProof,
      organizationId: job.orgId,
      storeId: job.storeId,
      environment: job.environment,
      token,
      mode: exportMode,
    });

    if (
      !plan.preflight.canExport ||
      asRecord(job.payloadStatsJson)?.fingerprint !== plan.preflight.fingerprint
    ) {
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    }

    await assertCurrentMMarketActor(job.requestedById, job.orgId, plan.preflight.branches);
    const prepared = await prepareMMarketPhotos(job.orgId, plan.payload.products);
    // Image processing may outlive a worker lease or a change to the listing.
    const stillOwned = await prisma.mMarketExportJob.findFirst({
      where: {
        id: job.id,
        orgId: job.orgId,
        leaseToken,
        organization: {
          mMarketIntegrations: {
            some: {
              environment: job.environment,
              apiTokenEncrypted: integration.apiTokenEncrypted,
            },
          },
        },
        status: MMarketExportJobStatus.RUNNING,
        leaseExpiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!stillOwned) {
      return { job: MMARKET_EXPORT_JOB_NAME, status: "skipped", details: { reason: "leaseLost" } };
    }
    const credentials = await prisma.mMarketIntegration.findUnique({
      where: { orgId: job.orgId },
      select: { apiTokenEncrypted: true, environment: true },
    });
    if (
      credentials?.environment !== job.environment ||
      integration.apiTokenEncrypted !== credentials.apiTokenEncrypted
    )
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    // Only a confirmed job may read remote specs. Complete network operations
    // before re-reading stock, permissions and the original selection.
    const validatedSpecs = await loadRemoteSpecCatalog({
      environment: job.environment,
      token,
      categories: [...new Set(plan.payload.products.map((p) => p.category))],
    });
    const current = await buildMMarketExportPlan({
      queuedProof,
      validatedSpecs,
      organizationId: job.orgId,
      storeId: job.storeId,
      environment: job.environment,
      token,
      mode: exportMode,
    });
    if (
      !current.preflight.canExport ||
      current.preflight.fingerprint !== plan.preflight.fingerprint ||
      JSON.stringify(current.payload) !== JSON.stringify(plan.payload)
    ) {
      throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    }
    await assertCurrentMMarketActor(job.requestedById, job.orgId, current.preflight.branches);
    plan = current;
    plan.payload = { products: prepared };
    plan.payloadStats = { ...plan.payloadStats, payloadBytes: getPayloadBytes(plan.payload) };
    await authorizeMarketplaceExchange({
      organizationId: job.orgId,
      channel: "MMARKET",
      jobId: job.id,
      full: true,
    });
    // Persist intent before the one outbound request. A lost process or a
    // timeout after this point requires a seller reconciliation before retry.
    plan.payloadStats.providerAttempted = true;
    plan.payloadStats.specValidationMode = plan.preflight.specValidationMode;
    const dispatch = await prisma.mMarketExportJob.updateMany({
      where: {
        id: job.id,
        status: "RUNNING",
        leaseToken,
        leaseExpiresAt: { gt: new Date() },
        organization: {
          mMarketIntegrations: {
            some: {
              environment: job.environment,
              apiTokenEncrypted: integration.apiTokenEncrypted,
            },
          },
        },
      },
      data: { payloadStatsJson: toJson(plan.payloadStats) },
    });
    if (!dispatch.count) throw new AppError("mMarketPreflightFailed", "CONFLICT", 409);
    const remoteResult = await sendMMarketPayload({
      environment: job.environment,
      token,
      payload: plan.payload,
    });

    const exportedAt = new Date();
    // Snapshot the actual wire value. A later draft or seller assignment may differ.
    const categories = new Map(plan.payload.products.map(({ sku, category }) => [sku, category]));
    const sentSkus = new Map(plan.identities.map(({ productId, sku }) => [productId, sku]));
    const productResults = [
      ...plan.preflight.failedProducts.map((product) => ({
        productId: product.productId,
        sku: product.sku,
        name: product.name,
        status: "skipped",
        reason: product.issues.join(", "),
      })),
      ...plan.exportedProductIds.map((productId) => ({
        productId,
        sku: sentSkus.get(productId) ?? null,
        sentCategory: categories.get(sentSkus.get(productId) ?? "") ?? null,
        name: null,
        status: "exported",
        reason: null,
      })),
    ];
    const completedWithErrors =
      plan.mode === "READY_ONLY" && plan.preflight.failedProducts.length > 0;
    const completedPlan = plan;
    const finished = await prisma.$transaction(async (tx) => {
      const completion = await tx.mMarketExportJob.updateMany({
        where: {
          id: job.id,
          status: MMarketExportJobStatus.RUNNING,
          leaseToken,
        },
        data: {
          status: completedWithErrors
            ? MMarketExportJobStatus.COMPLETED_WITH_ERRORS
            : MMarketExportJobStatus.DONE,
          finishedAt: exportedAt,
          leaseToken: null,
          leaseExpiresAt: null,
          payloadStatsJson: toJson({
            ...completedPlan.payloadStats,
            httpStatus: remoteResult.status,
            providerWarningCount:
              projectMMarketReceipt(remoteResult.body, job.environment)?.warningCount ?? null,
          }),
          errorReportJson: completedWithErrors
            ? toJson({ ...completedPlan.errorReport, productResults })
            : Prisma.DbNull,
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
      // Keep the exact product / branch identities even if the selection changed in flight.
      for (let offset = 0; offset < completedPlan.identities.length; offset += 500) {
        const entries = completedPlan.identities.slice(offset, offset + 500);
        await tx.mMarketIncludedProduct.createMany({
          data: entries.map(({ productId, storeId }) => ({ orgId: job.orgId, storeId, productId })),
          skipDuplicates: true,
        });
        await tx.$executeRaw`UPDATE "MMarketIncludedProduct" AS i
          SET "lastExportedAt"=${catalogUtcTimestamp(exportedAt)},"sentSku"=x.sku,
              "sentBranchId"=x."branchId","updatedAt"=${catalogUtcTimestamp(exportedAt)}
          FROM jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) AS x("storeId" text,"productId" text,sku text,"branchId" text)
          WHERE i."orgId"=${job.orgId} AND i."storeId"=x."storeId" AND i."productId"=x."productId"`;
      }
      await tx.mMarketIntegration.updateMany({
        where: {
          orgId: job.orgId,
          environment: job.environment,
          apiTokenEncrypted: integration.apiTokenEncrypted,
        },
        data: {
          status: MMarketIntegrationStatus.READY,
          lastSyncAt: exportedAt,
          lastSyncStatus: completedWithErrors
            ? MMarketLastSyncStatus.COMPLETED_WITH_ERRORS
            : MMarketLastSyncStatus.SUCCESS,
          lastErrorSummary: completedWithErrors ? "MMARKET_EXPORT_COMPLETED_WITH_ERRORS" : null,
        },
      });
      await writeAuditLog(tx, {
        organizationId: job.orgId,
        actorId: job.requestedById,
        action: completedWithErrors
          ? "MMARKET_EXPORT_COMPLETED_WITH_ERRORS"
          : "MMARKET_EXPORT_FINISHED",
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
    const message = resolveMMarketExportFailureReason(error, networkError);

    const remoteResponse: MMarketRemoteErrorResponse | null =
      error instanceof MMarketRemoteError
        ? {
            httpStatus: error.status,
            body: error.body,
          }
        : null;

    const errorReport = toJson(
      plan
        ? buildMMarketErrorReport({
            environment: job.environment,
            requestIdempotencyKey: job.requestIdempotencyKey,
            preflight: plan.preflight,
            payload: plan.payload,
            payloadBytes: getPayloadBytes(plan.payload),
            payloadStats: plan.payloadStats,
            reason: message,
            ...(error instanceof AppError && error.message.startsWith("mMarketPhoto")
              ? { photoIssue: error.details }
              : {}),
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
          },
    );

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
      await tx.mMarketIntegration.updateMany({
        where: { orgId: job.orgId, environment: job.environment, apiTokenEncrypted: { not: null } },
        data: {
          status: MMarketIntegrationStatus.ERROR,
          lastSyncAt: new Date(),
          lastSyncStatus: MMarketLastSyncStatus.FAILED,
          lastErrorSummary: message,
        },
      });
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

export const __resetMMarketCooldownForTests = () => {
  if (process.env.NODE_ENV !== "test") {
    return;
  }
  memoryCooldownStore.clear();
};

export const __buildMMarketExportPlanForTests = async (
  organizationId: string,
  mode: MMarketExportMode = "ALL_INCLUDED",
  storeId?: string | null,
  snapshot?: MMarketSellerSnapshot,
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
    snapshot,
    organizationId,
    storeId,
    environment: integration?.environment ?? MMarketEnvironment.DEV,
    token,
    mode,
  });
};

export const __resolveMMarketExportFailureReasonForTests = (error: unknown) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("testOnly");
  }
  return resolveMMarketExportFailureReason(error);
};
