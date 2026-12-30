import { afterEach, expect, it, vi } from "vitest";
import { GET, HEAD } from "@/app/downloads/[filename]/route";
import { installers } from "@/lib/installers";

const request = new Request("https://www.bazaar.kg/downloads/test");
const context = (filename: string) => ({ params: Promise.resolve({ filename }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(Object.values(installers))(
  "checks and redirects $path without proxying the binary",
  async (file) => {
    const filename = file.path.slice("/downloads/".length);
    const url =
      "https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-1.0.2/" + filename;
    const read = vi.fn().mockResolvedValue(
      new Response(null, {
        headers: { "content-length": file.size, "content-type": "application/octet-stream" },
      }),
    );
    vi.stubGlobal("fetch", read);
    const metadata = await HEAD(request, context(filename));
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("x-installer-size")).toBe(file.size);
    expect(metadata.headers.get("content-type")).toBe(file.mime);
    const redirect = await GET(request, context(filename));
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("location")).toBe(url);
    expect(read).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: "HEAD" }));
  },
);

it("refuses unlisted filenames before any network access", async () => {
  const read = vi.fn();
  vi.stubGlobal("fetch", read);
  for (const handler of [HEAD, GET]) {
    expect((await handler(request, context("../other.exe"))).status).toBe(404);
  }
  expect(read).not.toHaveBeenCalled();
});

it("fails closed for incomplete assets, HTML and network failures", async () => {
  const file = context("Bazaar-1.0.2-x64.exe");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          headers: { "content-length": "1", "content-type": "application/octet-stream" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          headers: { "content-length": installers.Windows.size, "content-type": "text/html" },
        }),
      )
      .mockRejectedValueOnce(new Error("offline")),
  );
  for (let i = 0; i < 3; i++) expect((await HEAD(request, file)).status).toBe(503);
});

it("keeps the public update feeds and installer links on the same release", async () => {
  const { default: android } = await import("../../public/updates/android.json");
  const { default: windows } = await import("../../public/updates/windows.json");
  const { default: mac } = await import("../../public/updates/macos.json");
  const version = mac.currentRelease;
  const release = mac.releases.find((item) => item.version === version);
  expect(release?.updateTo.url).toBe(
    "https://github.com/i-iangurazov/bazaar/releases/download/" +
      `bazaar-apps-${version}/Bazaar-${version}-arm64.zip`,
  );
  expect(installers.macOS.path).toBe(`/downloads/Bazaar-${version}-arm64.dmg`);
  expect(windows.version).toBe(version);
  expect(installers.Windows.path).toBe(`/downloads/Bazaar-${version}-x64.exe`);
  expect(installers.Windows.size).toBe(String(windows.size));
  expect(android.version).toBe(version);
  expect(installers.Android.path).toBe(`/downloads/Bazaar-${version}-${android.build}.apk`);
  expect(installers.Android.size).toBe(String(android.size));
});
