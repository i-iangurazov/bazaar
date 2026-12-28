import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as batch } from "@/app/api/products/export-images/batch/route";
import { collectProductImages } from "@/lib/imageExportClient";
import JSZip from "jszip";
import { mockProductImageHttpResponse } from "../helpers/product-image-http";

const { mockGetServerAuthToken, mockExportProductImagesData, lookupMock, requestMock } = vi.hoisted(
  () => ({
    mockGetServerAuthToken: vi.fn(),
    mockExportProductImagesData: vi.fn(),
    lookupMock: vi.fn(),
    requestMock: vi.fn(),
  }),
);
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("node:http", () => ({ request: requestMock }));
vi.mock("node:https", () => ({ request: requestMock }));

vi.mock("@/server/auth/token", () => ({
  getServerAuthToken: mockGetServerAuthToken,
}));

vi.mock("@/server/services/products/read", () => ({
  exportProductImagesData: mockExportProductImagesData,
}));

import { GET as exportImagesGet } from "@/app/api/products/export-images/route";
import { GET as downloadImagesGet } from "@/app/api/products/export-images/download/route";
import { clearImageExportStorageForTests } from "@/lib/imageExportStore";

describe("image export HTTP workflow", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("IMAGE_STORAGE_PROVIDER", "local");
    await clearImageExportStorageForTests();
    mockGetServerAuthToken.mockResolvedValue({
      sub: "image-export-user",
      organizationId: "image-export-org",
      role: "ADMIN",
    });
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    requestMock.mockImplementation((url, _options, callback) =>
      mockProductImageHttpResponse(callback, { body: `image:${String(url)}` }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function installClient(
    handler?: (items: { id: string; index: number }[]) => Response | undefined,
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path: string, init: RequestInit) => {
        const { items } = JSON.parse(String(init.body)) as {
          items?: { id: string; index: number }[];
        };
        const response = items && handler?.(items);
        return (
          response ??
          batch(new Request("https://local.test/api/products/export-images/batch", init))
        );
      }),
    );
  }

  it("recovers from interruption after product 203 of 736 and combines the exact files once", async () => {
    const rows = Array.from({ length: 736 }, (_, i) => ({
      id: String(i),
      name: "Зажигалка телефон",
      images: Array.from(
        { length: i === 0 ? 6 : 1 },
        (_, j) => `https://images.test/${i}-${j}.jpg`,
      ),
    }));
    mockExportProductImagesData.mockImplementation(({ productIds }: { productIds?: string[] }) =>
      Promise.resolve(productIds ? rows.filter((row) => productIds.includes(row.id)) : rows),
    );
    let retries = 0;
    let done = 0;
    let paused = 0;
    installClient((items) => {
      expect(items.length).toBeLessThanOrEqual(8);
      if (items[0]?.id === "203" && retries++ < 3) {
        expect(done).toBe(203);
        return new Response(null, { status: 503 });
      }
    });
    const result = await collectProductImages(
      "store",
      new AbortController().signal,
      (state) => {
        done = state.done;
      },
      async () => {
        paused++;
      },
    );
    expect({ done, paused, retries }).toEqual({ done: 736, paused: 1, retries: 4 });
    expect(result.missing).toEqual([]);
    expect(result.archives).toHaveLength(1);
    const zip = await JSZip.loadAsync(await result.archives[0]!.arrayBuffer(), {
      checkCRC32: true,
    });
    expect(Object.keys(zip.files)).toHaveLength(741);
    expect(requestMock).toHaveBeenCalledTimes(741);
    for (const [ordinal, row] of rows.entries()) {
      for (const [i, url] of row.images.entries()) {
        expect(
          await zip.file(`${ordinal + 1} - ${row.name}/image-${i + 1}.jpg`)?.async("string"),
        ).toBe("image:" + url);
      }
    }
  }, 15000);

  it("reports unreachable images, skips unsafe URLs and avoids empty ZIP downloads", async () => {
    const row = {
      id: "1",
      name: "../Test",
      images: ["https://images.test/1.png", "http://127.0.0.1/x"],
    };
    mockExportProductImagesData.mockResolvedValue([row]);
    installClient();
    const result = await collectProductImages(undefined, new AbortController().signal, vi.fn());
    expect(result.missing).toEqual(["1 - ../Test (#2)"]);
    const zip = await JSZip.loadAsync(await result.archives[0]!.arrayBuffer());
    expect(Object.keys(zip.files)).toEqual(["1 - _Test/image-1.jpg"]);
    expect(requestMock).toHaveBeenCalledTimes(1);
    mockExportProductImagesData.mockResolvedValue([{ ...row, images: row.images.slice(1) }]);
    await expect(
      collectProductImages(undefined, new AbortController().signal, vi.fn()),
    ).rejects.toMatchObject({ reason: "unavailable" });
    mockExportProductImagesData.mockResolvedValue([]);
    await expect(
      collectProductImages(undefined, new AbortController().signal, vi.fn()),
    ).rejects.toMatchObject({ reason: "empty" });
  });

  it("stops on catalog drift and rejects a changed viewer or missing store membership", async () => {
    const row = { id: "one", name: "Test", images: ["https://images.test/1.jpg"] };
    for (const change of ["identity", "missing", "photo"]) {
      mockGetServerAuthToken
        .mockResolvedValueOnce({ sub: "original", organizationId: "org" })
        .mockResolvedValueOnce({
          sub: change === "identity" ? "other" : "original",
          organizationId: "org",
        });
      mockExportProductImagesData
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce(
          change === "missing"
            ? []
            : change === "photo"
              ? [{ ...row, images: ["https://images.test/2.jpg"] }]
              : [row],
        );
      installClient();
      await expect(
        collectProductImages("store", new AbortController().signal, vi.fn()),
      ).rejects.toMatchObject({ reason: "changed" });
    }
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("rejects arbitrary sources, overlarge batches and unauthenticated callers", async () => {
    const post = (body: unknown) =>
      batch(
        new Request("https://local.test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    expect((await post({ url: "https://images.test/x" })).status).toBe(400);
    expect(
      (
        await post({
          items: Array(9).fill({ id: "a", ordinal: 1, index: 0, version: "a".repeat(43) }),
        })
      ).status,
    ).toBe(400);
    mockGetServerAuthToken.mockResolvedValue(null);
    expect((await post({})).status).toBe(401);
    expect(mockExportProductImagesData).not.toHaveBeenCalled();
  });

  it("splits oversized parts into separate valid downloads and honors cancellation", async () => {
    mockExportProductImagesData.mockResolvedValue([
      { id: "1", name: "A", images: ["https://images.test/1.jpg", "https://images.test/2.jpg"] },
    ]);
    const call = vi.fn(async (_path: string, init: RequestInit) => {
      const { items } = JSON.parse(String(init.body)) as { items?: unknown[] };
      if (items && items.length > 1) return new Response(null, { status: 413 });
      const res = await batch(new Request("https://local.test", init));
      if (items) return res;
      return Response.json({ ...((await res.json()) as object), maxZipBytes: 210 });
    });
    vi.stubGlobal("fetch", call);
    const controller = new AbortController();
    const result = await collectProductImages("store", controller.signal, vi.fn());
    expect(result.archives).toHaveLength(2);
    for (const [index, archive] of result.archives.entries()) {
      const zip = await JSZip.loadAsync(await archive.arrayBuffer(), { checkCRC32: true });
      expect(Object.keys(zip.files)).toEqual([`1 - A/image-${index + 1}.jpg`]);
    }
    controller.abort();
    await expect(collectProductImages("store", controller.signal, vi.fn())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it("builds a bounded archive, persists it between requests, and downloads once", async () => {
    mockExportProductImagesData.mockResolvedValue([
      {
        id: "product-1",
        name: "First/Product",
        images: Array.from({ length: 40 }, (_, index) => `https://images.test/${index}.jpg`),
      },
    ]);

    const exportResponse = await exportImagesGet(
      new Request("http://localhost/api/products/export-images?storeName=Бишкек"),
    );
    const events = (await exportResponse.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; token?: string });
    const ready = events.find((event) => event.type === "ready");

    expect(exportResponse.status).toBe(200);
    expect(requestMock).toHaveBeenCalledTimes(40);
    expect(ready?.token).toEqual(expect.any(String));
    expect(events.some((event) => event.type === "error")).toBe(false);

    const downloadUrl = `http://localhost/api/products/export-images/download?token=${ready?.token}`;
    const downloadResponse = await downloadImagesGet(new Request(downloadUrl));
    const bytes = await downloadResponse.arrayBuffer();
    const archive = await JSZip.loadAsync(bytes);

    expect(downloadResponse.status).toBe(200);
    expect(downloadResponse.headers.get("Content-Disposition")).toContain(
      encodeURIComponent("Бишкек"),
    );
    expect(Object.keys(archive.files)).toHaveLength(40);
    expect(await archive.file("First_Product/image-40.jpg")?.async("string")).toContain("/39.jpg");
    expect((await downloadImagesGet(new Request(downloadUrl))).status).toBe(404);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1/uploads/imported-products/secret.jpg",
    "http://[::ffff:169.254.169.254]/secret.jpg",
  ])("does not fetch private URLs retained in product records: %s", async (imageUrl) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockExportProductImagesData.mockResolvedValue([{ name: "Stored image", images: [imageUrl] }]);
    const response = await exportImagesGet(
      new Request("http://localhost/api/products/export-images"),
    );
    const events = await response.text();
    expect(events).toContain('"type":"ready"');
    expect(events).not.toContain('"type":"error"');
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("does not follow stored public image redirects to private services", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockExportProductImagesData.mockResolvedValue([
      { name: "Redirect", images: ["https://images.test/photo.jpg"] },
    ]);
    requestMock.mockImplementationOnce((_url, _options, callback) =>
      mockProductImageHttpResponse(callback, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );
    const response = await exportImagesGet(
      new Request("http://localhost/api/products/export-images"),
    );
    expect(await response.text()).toContain('"type":"ready"');
    expect(requestMock).toHaveBeenCalledTimes(1);
  });
});
