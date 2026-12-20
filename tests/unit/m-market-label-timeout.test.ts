import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  { label: false, configured: undefined, limit: 4_000 },
  { label: true, configured: undefined, limit: 12_000 },
  { label: true, configured: "15000", limit: 15_000 },
])(
  "bounds image waits to $limit ms (MMarket label: $label)",
  async ({ label, configured, limit }) => {
    vi.stubEnv("PRODUCT_IMAGE_FETCH_TIMEOUT_MS", configured);
    const { prepareProductAiImage, prepareProductLabelViews } =
      await import("@/server/services/productAiImages");
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const reply = new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
    const fetch = vi.fn(
      (url: string, { signal }: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          if (url.endsWith("slow.png")) setTimeout(() => resolve(reply), 5_000);
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const prepare = label ? prepareProductLabelViews : prepareProductAiImage;
    const stalled = prepare("https://93.184.216.34/stalled.png");
    const slow = prepare("https://93.184.216.34/slow.png");
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    await expect(stalled).resolves.toEqual(label ? [] : null);
    await expect(slow).resolves.toEqual(
      label ? [expect.stringMatching(/^data:image\/jpeg;base64,/u)] : null,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);
