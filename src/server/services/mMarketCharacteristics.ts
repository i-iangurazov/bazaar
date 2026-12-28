import { createHash } from "node:crypto";

import { mMarketProviderLabel } from "@/lib/mMarketReceipt";
import { assertExternalProviderCallAllowed } from "@/server/config/runtime";
import { prisma } from "@/server/db/prisma";

import { AppError } from "./errors";
import { assertMarketplaceFeature } from "./marketplaceSubscription";
import { decryptMMarketToken, getMMarketImportReceipt } from "./mMarket";
import { MMARKET_IMPORT_ENDPOINTS, readLimitedResponse } from "./mMarketProvider";

type Guide = {
  categoryV2Id: number;
  items: Array<{ name: string; values: string[] }>;
  partial: boolean;
};

const asObject = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

const unavailable = () => new AppError("unexpectedError", "INTERNAL_SERVER_ERROR", 502);

// Advisory only. MMarket allows new keys and values. Never interpret an unrecognized
// response or a partial page as an empty whitelist, or follow a provider's next URL.
function parseGuide(input: unknown, categoryV2Id: number, token: string): Guide {
  const root = asObject(input);
  const checkCategory = (item?: Record<string, unknown>) => {
    if (!item) return;
    const id = item.category_v2_id ?? asObject(item.category_v2)?.id;
    if (id != null && String(id) !== String(categoryV2Id)) throw unavailable();
    if (item.success === false || item.error || item.errors) throw unavailable();
  };
  checkCategory(root);
  const data = asObject(root?.data);
  checkCategory(data);
  const envelope = data ?? root;
  const rows = Array.isArray(input)
    ? input
    : (envelope?.results ?? envelope?.characteristics ?? envelope?.data);
  if (!Array.isArray(rows)) throw unavailable();

  const more = (obj: Record<string, unknown> | undefined, length: number) =>
    Boolean(obj?.next || obj?.has_more || Number(obj?.count) > length);
  let partial = more(root, rows.length) || more(data, rows.length);
  const label = (value: unknown) => {
    const text = mMarketProviderLabel(value);
    if (!text || text.includes(token)) throw unavailable();
    return text;
  };
  const fields = new Map<string, Set<string>>();
  for (const entry of rows) {
    const row = asObject(entry);
    checkCategory(row);
    const name = label(row ? (row.name ?? row.key ?? row.label) : entry);
    const values = fields.get(name) ?? new Set<string>();
    fields.set(name, values);
    const raw = row?.values ?? row?.available_values;
    if (raw == null) {
      partial = true;
      continue;
    }
    const page = asObject(raw);
    const list = page ? page.results : raw;
    if (!Array.isArray(list)) throw unavailable();
    if (more(page, list.length) || Number(row?.values_count) > list.length) partial = true;
    for (const value of list) {
      const item = asObject(value);
      values.add(label(item ? (item.name ?? item.value ?? item.label) : value));
    }
  }
  return {
    categoryV2Id,
    items: Array.from(fields, ([name, values]) => ({ name, values: Array.from(values) })),
    partial,
  };
}

// Only successful lookups are cached. Scope to the encrypted connection revision
// and recheck the caller, receipt and subscription even on hits.
const cache = new Map<string, { until: number; guide: Guide }>();

export async function lookupMMarketCharacteristics(
  organizationId: string,
  input: { jobId: string; categoryV2Id: number },
): Promise<Guide> {
  await assertMarketplaceFeature(organizationId);
  const { categoryV2Id } = input;
  const receipt = await getMMarketImportReceipt(organizationId, input.jobId, null);
  if (
    !Number.isSafeInteger(categoryV2Id) ||
    categoryV2Id <= 0 ||
    !receipt?.warnings.some((warning) => warning.categoryId === categoryV2Id)
  )
    throw new AppError("recordNotFound", "NOT_FOUND", 404);
  const integration = await prisma.mMarketIntegration.findUnique({
    where: { orgId: organizationId },
    select: { apiTokenEncrypted: true, environment: true, status: true },
  });
  if (
    !integration?.apiTokenEncrypted ||
    integration.status === "DISABLED" ||
    receipt.environment !== integration.environment
  )
    throw new AppError("mMarketNotConfigured");

  assertExternalProviderCallAllowed("m-market");
  const { environment, apiTokenEncrypted } = integration;
  const revision = createHash("sha256").update(apiTokenEncrypted).digest("hex");
  const key = JSON.stringify([organizationId, environment, revision, categoryV2Id]);
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.guide;

  // Use only the documented path from the import receipt. Never send the token
  // to a URL or hostname supplied in a warning, a form field or an environment override.
  const url = new URL("/api/crm/products/characteristics/", MMARKET_IMPORT_ENDPOINTS[environment]);
  url.searchParams.set("category_v2_id", String(categoryV2Id));
  try {
    const token = decryptMMarketToken(apiTokenEncrypted).trim();
    if (!token) throw unavailable();
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Token ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
      cache: "no-store",
    });
    if (response.status !== 200 || response.redirected) {
      void response.body?.cancel().catch(() => undefined);
      throw unavailable();
    }
    const raw = await readLimitedResponse(response);
    if (!raw) throw unavailable();
    const guide = parseGuide(JSON.parse(raw), categoryV2Id, token);
    if (cache.size >= 64) {
      const first = cache.keys().next();
      if (!first.done) cache.delete(first.value);
    }
    cache.set(key, { until: Date.now() + 5 * 60_000, guide });
    return guide;
  } catch {
    // Neither provider output nor network exceptions should reach the browser.
    throw unavailable();
  }
}
