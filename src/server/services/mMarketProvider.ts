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
const credentialAssignment = /\b(?:authorization|api[\s_-]?key|(?:access[\s_-]?|refresh[\s_-]?|api[\s_-]?)?token|client[\s_-]?secret|password|credentials?)["']?\s*[:=]/i;

export type RemoteApiResult = {
  status: number;
  body: unknown;
};

export class MMarketRemoteError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    public readonly reason: "HTTP_ERROR" | "REDIRECT" | "RESPONSE_TOO_LARGE" | "UNEXPECTED_RESPONSE" | "REJECTED" = "HTTP_ERROR",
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

const readLimitedResponse = async (response: Response): Promise<string | null> => {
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

    // The documented import accepts a snapshot. Its response does not establish publication.
    return { status: response.status, body: safeBody };
  } finally {
    clearTimeout(timeout);
  }
};
