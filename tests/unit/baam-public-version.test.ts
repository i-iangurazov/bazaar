import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dynamic, GET, revalidate } from "@/app/api/version/route";

describe("public deployment identity", () => {
  beforeEach(() => { vi.stubEnv("BAZAAR_RELEASE_SHA", undefined); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("exposes only the normalized40hex deployment SHA and prevents caching", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "A".repeat(40));
    vi.stubEnv("DATABASE_URL", "synthetic-not-for-public-output");
    const response = await GET();
    expect(await response.json()).toEqual({ sha: "a".repeat(40) });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(response.headers.get("Vercel-CDN-Cache-Control")).toBe("no-store");
    expect(dynamic).toBe("force-dynamic");
    expect(revalidate).toBe(0);
  });
  it("reports the SHA of a CLI upload without Git integration", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);
    vi.stubEnv("BAZAAR_RELEASE_SHA", "B".repeat(40));
    expect(await (await GET()).json()).toEqual({ sha: "b".repeat(40) });
  });
  it("never exposes a malformed release override or substitutes another revision", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    vi.stubEnv("BAZAAR_RELEASE_SHA", "invalid");
    expect(await (await GET()).json()).toEqual({ sha: null });
  });
  it.each([undefined, "", "main", "unsafe-value", "a".repeat(40) + "\n"])("returns null for absent/invalid local release identity: %s", async value => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", value);
    expect(await (await GET()).json()).toEqual({ sha: null });
  });
});
