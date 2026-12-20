import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  token: vi.fn(),
  cookies: vi.fn(),
  headers: vi.fn(),
  catalogPage: vi.fn(),
  createCaller: vi.fn(),
  tasks: [] as Promise<unknown>[],
}));
vi.mock("next/headers", () => ({ cookies: mocks.cookies, headers: mocks.headers }));
vi.mock("@/server/auth/token", () => ({ getServerAuthToken: mocks.token }));
vi.mock("@/server/db/prisma", () => ({ prisma: {} }));
vi.mock("@/server/jobs/background", () => ({
  keepBackgroundTaskAlive: (task: Promise<unknown>) => mocks.tasks.push(task),
}));
vi.mock("@/server/trpc/routers/mMarketDrafts", () => ({
  mMarketDraftRouter: { createCaller: mocks.createCaller },
}));
vi.mock("@/server/logging", () => ({ getLogger: () => ({ warn: vi.fn() }) }));
vi.mock("@/server/middleware/requestContext", () => ({ ensureRequestId: () => "qa-request" }));

import MMarketLayout from "@/app/(app)/operations/integrations/m-market/layout";

describe("MMarket cold route read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tasks.length = 0;
    mocks.token.mockResolvedValue({ sub: "owner", organizationId: "org", role: "ADMIN" });
    mocks.cookies.mockResolvedValue({ has: () => false });
    mocks.headers.mockResolvedValue(new Headers());
    mocks.createCaller.mockReturnValue({ catalogPage: mocks.catalogPage });
    mocks.catalogPage.mockResolvedValue({});
  });

  it("starts the identical scoped first-page read without waiting to return the layout", async () => {
    expect(MMarketLayout({ children: "catalog" })).toBe("catalog");
    await Promise.all(mocks.tasks);
    expect(mocks.createCaller).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ id: "owner", organizationId: "org", role: "ADMIN" }),
        impersonator: null,
      }),
    );
    expect(mocks.catalogPage).toHaveBeenCalledOnce();
    expect(mocks.catalogPage).toHaveBeenCalledWith({ status: "all", page: 1, pageSize: 10 });
  });

  it.each(["staff", "impersonation", "native", "speculative"])(
    "skips the %s route",
    async (kind) => {
      if (kind === "staff")
        mocks.token.mockResolvedValue({ sub: "staff", organizationId: "org", role: "STAFF" });
      if (kind === "impersonation") mocks.cookies.mockResolvedValue({ has: () => true });
      if (kind === "native")
        mocks.headers.mockResolvedValue(new Headers({ "user-agent": "BazaarNativeIOS/1.0.0" }));
      if (kind === "speculative")
        mocks.headers.mockResolvedValue(new Headers({ "next-router-prefetch": "1" }));
      MMarketLayout({ children: "catalog" });
      await Promise.all(mocks.tasks);
      expect(mocks.createCaller).not.toHaveBeenCalled();
    },
  );
});
