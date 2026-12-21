import type { MMarketEnvironment } from "@prisma/client";

import { assertExternalProviderCallAllowed } from "@/server/config/runtime";

import type { MMarketPayload } from "./mMarket";

export const MMARKET_IMPORT_ENDPOINTS: Record<MMarketEnvironment, string> = {
  DEV: "https://dev.m-market.kg/api/crm/products/import_products/",
  PROD: "https://market.mbank.kg/api/crm/products/import_products/",
};

export const MMARKET_REQUEST_TIMEOUT_MS = 90_000;

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_DIAGNOSTIC_DEPTH = 16;
const REDACTED = "[redacted]";
const credentialKey = /(?:authorization|tokens?|apikey|secret|password|credentials?|privatekey)$/i;
const credentialAssignment =
  /\b(?:authorization|api[\s_-]?key|(?:access[\s_-]?|refresh[\s_-]?|api[\s_-]?)?token|client[\s_-]?secret|password|credentials?)["']?\s*[:=]/i;

export type RemoteApiResult = {
  status: number;
  body: unknown;
};

export class MMarketRemoteError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    public readonly reason:
      | "HTTP_ERROR"
      | "REDIRECT"
      | "RESPONSE_TOO_LARGE"
      | "UNEXPECTED_RESPONSE"
      | "REJECTED" = "HTTP_ERROR",
  ) {
    super("mMarketRemoteRequestFailed");
  }
}

const redactToken = (value: string, token: string) => value.split(token).join(REDACTED);

const sanitizeBody = (value: unknown, token: string, depth = 0): unknown => {
  if (typeof value === "string") {
    return credentialAssignment.test(value) ? REDACTED : redactToken(value, token);
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DIAGNOSTIC_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeBody(entry, token, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      redactToken(key, token),
      credentialKey.test(key.replace(/[^a-z0-9]/gi, ""))
        ? REDACTED
        : sanitizeBody(entry, token, depth + 1),
    ]),
  );
};

const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// The newer import API returns a receipt and advisory characteristic warnings.
// A receipt acknowledges submission; moderation takes place separately.
function isImportReceipt(result: Record<string, unknown>) {
  const id = result.import_log_id;
  if (
    result.success !== true ||
    !nonnegativeInteger(id) || id === 0 ||
    result.import_status_url !== `/api/crm/products/import-logs/${id}/`
  ) return false;

  if (result.characteristics === undefined) return true;
  const value = result.characteristics;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const diagnostics = value as Record<string, unknown>;
  return (
    Object.keys(diagnostics).every((key) =>
      ["summary", "warnings_count", "products_with_warnings"].includes(key),
    ) &&
    nonnegativeInteger(diagnostics.warnings_count) &&
    nonnegativeInteger(diagnostics.products_with_warnings) &&
    Array.isArray(diagnostics.summary) &&
    diagnostics.summary.every((warning) =>
      warning && typeof warning === "object" && !Array.isArray(warning) &&
      typeof warning.code === "string" && nonnegativeInteger(warning.products),
    )
  );
}

// A successful HTTP exchange is not proof of acceptance. Unknown and partial
// responses require checking the seller portal, never a blind retry.
export function isMMarketAcceptance(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  const flags = [result.ok, result.success, result.accepted].filter((v) => v !== undefined);
  if (flags.some((v) => v !== true)) return false;
  if (
    result.status !== undefined &&
    (typeof result.status !== "string" ||
      !["ok", "success", "accepted"].includes(result.status.trim().toLowerCase()))
  )
    return false;
  if (!flags.length && !result.status) return false;
  const supported = new Set([
    "ok",
    "success",
    "accepted",
    "status",
    "error",
    "errors",
    "failed",
    "rejected",
    "partial",
  ]);
  if (["import_log_id", "import_status_url", "characteristics"].some((key) => key in result)) {
    if (!isImportReceipt(result)) return false;
    for (const key of ["import_log_id", "import_status_url", "characteristics"]) supported.add(key);
  }
  if (Object.keys(result).some((k) => !supported.has(k))) return false;
  return [result.error, result.errors, result.failed, result.rejected, result.partial].every(
    (v) => !v || (typeof v === "object" && !Object.keys(v).length),
  );
}

const clearlyRejected = (body: unknown) => {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
  const fields = body as Record<string, unknown>;
  const status = typeof fields.status === "string" ? fields.status.trim().toLowerCase() : "";
  const errors = fields.errors;
  return (
    fields.ok === false ||
    fields.success === false ||
    ["error", "failed", "rejected"].includes(status) ||
    (errors !== null && typeof errors === "object" && Object.keys(errors).length > 0)
  );
};

export const readLimitedResponse = async (response: Response): Promise<string | null> => {
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return content + decoder.decode();
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      content += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
};

export const sendMMarketPayload = async (input: {
  environment: MMarketEnvironment;
  token: string;
  payload: MMarketPayload;
}): Promise<RemoteApiResult> => {
  assertExternalProviderCallAllowed("m-market");
  const token = input.token.trim();
  let headers: Headers;
  try {
    if (!token) throw new Error();
    headers = new Headers({ Authorization: `Token ${token}`, "Content-Type": "application/json" });
  } catch {
    throw new Error("mMarketInvalidToken");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MMARKET_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(MMARKET_IMPORT_ENDPOINTS[input.environment], {
      method: "POST",
      headers,
      body: JSON.stringify(input.payload),
      signal: controller.signal,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => undefined);
      throw new MMarketRemoteError(response.status, null, "REDIRECT");
    }

    const raw = await readLimitedResponse(response);
    if (raw === null) {
      throw new MMarketRemoteError(response.status, null, "RESPONSE_TOO_LARGE");
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (/text\/html\b/i.test(contentType) || /^\s*</.test(raw)) {
      throw new MMarketRemoteError(response.status, null, "UNEXPECTED_RESPONSE");
    }

    let body: unknown = null;
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch {
        if (response.ok && /(?:\/|\+)json\b/i.test(contentType)) {
          throw new MMarketRemoteError(response.status, null, "UNEXPECTED_RESPONSE");
        }
        body = raw;
      }
    }
    const safeBody = sanitizeBody(body, token);
    if (!response.ok) throw new MMarketRemoteError(response.status, safeBody);
    if (clearlyRejected(body)) throw new MMarketRemoteError(response.status, safeBody, "REJECTED");

    if (!isMMarketAcceptance(body))
      throw new MMarketRemoteError(response.status, safeBody, "UNEXPECTED_RESPONSE");
    // Acknowledgement is not moderation. Never retry an ambiguous import automatically.
    return { status: response.status, body: safeBody };
  } finally {
    clearTimeout(timeout);
  }
};
