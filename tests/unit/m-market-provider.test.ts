import { afterEach, describe, expect, it, vi } from "vitest";

import { assertExternalProviderCallAllowed } from "@/server/config/runtime";
import {
  isMMarketAcceptance,
  MMARKET_IMPORT_ENDPOINTS,
  MMARKET_REQUEST_TIMEOUT_MS,
  MMarketRemoteError,
  sendMMarketPayload,
} from "@/server/services/mMarketProvider";

vi.mock("@/server/config/runtime", () => ({
  assertExternalProviderCallAllowed: vi.fn(),
}));

const token = "fixture-mmarket-key";
const payload = {
  products: [
    {
      sku: "TOOL-1",
      name: "Набор инструментов",
      category: "Инструменты",
      description: "Набор для ремонта с ручными инструментами в прочном кейсе.",
      price: 490,
      images: [
        "https://example.com/a.jpg",
        "https://example.com/b.png",
        "https://example.com/c.webp",
      ],
      stock: [{ branch_id: "019", quantity: 2 }],
      specs: { Тип: "Набор", Производители: "Example", Модель: "01", Цвет: "Чёрный" },
    },
  ],
};
const request = { environment: "DEV" as const, token, payload };
const importReceipt = {
  success: true,
  import_log_id: 12345,
  import_status_url: "/api/crm/products/import-logs/12345/",
  characteristics: {
    summary: [
      { code: "NO_CATEGORY_V2", products: 1, merchant_category: "Инструменты" },
      { code: "VALUE_NOT_FOUND", products: 1, characteristic: "Цвет", value: "Чёрный" },
    ],
    warnings_count: 2,
    products_with_warnings: 1,
  },
};

const mockResponse = (response: Response) => {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("MMarket import transport", () => {
  it("accepts a shortened warning summary without resending the import", async () => {
    const summary = [...importReceipt.characteristics.summary, { truncated_groups: 120 }];
    const body = {
      ...importReceipt,
      characteristics: { summary, warnings_count: 724, products_with_warnings: 530 },
    };
    const send = mockResponse(Response.json(body));
    await expect(sendMMarketPayload(request)).resolves.toEqual({ status: 200, body });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(
    [
      [{ truncated_groups: 1 }],
      [{ truncated_groups: 1 }, { code: "OTHER", products: 1 }],
      [{ code: "OTHER", products: 1 }, { truncated_groups: -1 }],
      [
        { code: "OTHER", products: 1 },
        { truncated_groups: 1, error: true },
      ],
      [{ code: "OTHER", products: 1 }, { truncated_groups: 1 }, { truncated_groups: 1 }],
    ].map((summary) => ({ summary })),
  )("rejects malformed truncation markers", ({ summary }) => {
    expect(
      isMMarketAcceptance({
        ...importReceipt,
        characteristics: { ...importReceipt.characteristics, summary },
      }),
    ).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("sends the whole payload once with Token authentication and returns the provider acknowledgement", async () => {
    const fetchMock = mockResponse(Response.json({ accepted: true }, { status: 202 }));

    await expect(sendMMarketPayload({ ...request, environment: "PROD" })).resolves.toEqual({
      status: 202,
      body: { accepted: true },
    });

    expect(assertExternalProviderCallAllowed).toHaveBeenCalledWith("m-market");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe(MMARKET_IMPORT_ENDPOINTS.PROD);
    expect(options).toMatchObject({
      method: "POST",
      redirect: "manual",
      body: JSON.stringify(payload),
    });
    expect(options.headers.get("authorization")).toBe(`Token ${token}`);
    expect(options.headers.get("content-type")).toBe("application/json");
  });

  it("keeps a signed-out redirect distinct from an acknowledgement", async () => {
    const fetchMock = mockResponse(Response.redirect("https://example.com/login", 302));

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 302,
      reason: "REDIRECT",
      body: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(MMARKET_IMPORT_ENDPOINTS.DEV);
  });

  it("accepts the new import receipt and preserves characteristic warnings", async () => {
    const fetchMock = mockResponse(Response.json(importReceipt));
    await expect(sendMMarketPayload(request)).resolves.toEqual({
      status: 200,
      body: importReceipt,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...importReceipt, import_log_id: 0 },
    { ...importReceipt, import_status_url: "/api/crm/products/import-logs/42/" },
    { ...importReceipt, import_status_url: "https://example.com/import/12345/" },
    { success: true, characteristics: importReceipt.characteristics },
    { ...importReceipt, characteristics: { ...importReceipt.characteristics, warnings_count: -1 } },
    { ...importReceipt, characteristics: { ...importReceipt.characteristics, errors: ["failed"] } },
    { ...importReceipt, partial: true },
    { ...importReceipt, failed: 1 },
    { ...importReceipt, unrecognized: true },
  ])("keeps malformed or mixed receipts uncertain without retrying", async (body) => {
    const fetchMock = mockResponse(Response.json(body));
    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 200,
      reason: "UNEXPECTED_RESPONSE",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Response("<!doctype html><title>Sign in</title>", { status: 200 }),
    new Response("Sign in", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
    new Response("{incomplete", { status: 200, headers: { "content-type": "application/json" } }),
  ])("rejects obvious non-API success pages or malformed JSON", async (response) => {
    mockResponse(response);

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 200,
      reason: "UNEXPECTED_RESPONSE",
      body: null,
    });
  });

  it.each([
    { ok: false },
    { success: false },
    { status: "FAILED" },
    { errors: [{ sku: "TOOL-1" }] },
  ])("recognizes an explicit provider error even on a successful HTTP status", async (body) => {
    mockResponse(Response.json(body));

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 200,
      reason: "REJECTED",
      body,
    });
  });

  it("redacts exact token echoes and credential fields in both error and acknowledgement bodies", async () => {
    const body = {
      ApiToken: "another-key",
      errors: [{ message: `Provider could not use ${token}.`, authorization: "other-value" }],
      nested: { "access-key-info": { client_secret: "other-secret" } },
    };
    const safeBody = {
      ApiToken: "[redacted]",
      errors: [{ message: "Provider could not use [redacted].", authorization: "[redacted]" }],
      nested: { "access-key-info": { client_secret: "[redacted]" } },
    };
    const fetchMock = mockResponse(Response.json(body, { status: 401 }));

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 401,
      body: safeBody,
    });

    fetchMock.mockResolvedValueOnce(Response.json({ result: { refresh_token: "secret" } }));
    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 200,
      reason: "UNEXPECTED_RESPONSE",
      body: { result: { refresh_token: "[redacted]" } },
    });
  });

  it("treats an empty 204 as uncertain without retrying", async () => {
    const fetchMock = mockResponse(new Response(null, { status: 204 }));

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 204,
      body: null,
      reason: "UNEXPECTED_RESPONSE",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels an oversized provider body and does not record a successful import", async () => {
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(40 * 1024));
        },
        cancel,
      }),
    );
    mockResponse(response);

    await expect(sendMMarketPayload(request)).rejects.toMatchObject({
      status: 200,
      reason: "RESPONSE_TOO_LARGE",
      body: null,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("times out once without retrying an import that may already have been processed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const outcome = expect(sendMMarketPayload(request)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(MMARKET_REQUEST_TIMEOUT_MS);
    await outcome;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("handles malformed authorization without attempting an import or exposing the supplied value", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendMMarketPayload({ ...request, token: "fixture\ninvalid" })).rejects.toThrow(
      "mMarketInvalidToken",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retains the typed error for ordinary HTTP failures", async () => {
    mockResponse(new Response("Try again later", { status: 429 }));

    await expect(sendMMarketPayload(request)).rejects.toBeInstanceOf(MMarketRemoteError);
  });
});
