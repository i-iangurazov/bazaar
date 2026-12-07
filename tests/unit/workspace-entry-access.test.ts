import { describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({
  token: vi.fn(),
  headers: vi.fn(),
  impersonating: vi.fn(),
}));
vi.mock("@/server/auth/token", () => ({ getServerAuthToken: request.token }));
vi.mock("next/headers", () => ({
  headers: request.headers,
  cookies: () => ({ has: request.impersonating }),
}));
vi.mock("@/server/db/prisma", () => ({ prisma: {} }));

import { readWorkspaceEntry } from "@/server/trpc/workspaceEntry";

describe("server dashboard entry", () => {
  it.each([
    { role: "ADMIN", userAgent: "Test browser", impersonating: false, allowed: true },
    { role: "MANAGER", userAgent: "Test browser", impersonating: false, allowed: true },
    { role: "CASHIER", userAgent: "Test browser", impersonating: false, allowed: false },
    { role: "STAFF", userAgent: "Test browser", impersonating: false, allowed: false },
    { role: "ADMIN", userAgent: "BazaarNativeIOS/1.0.0", impersonating: false, allowed: false },
    { role: "ADMIN", userAgent: "Test browser", impersonating: true, allowed: false },
  ])("scopes the server read for $role using $userAgent with impersonation $impersonating", async ({
    role, allowed, userAgent, impersonating,
  }) => {
    request.token.mockResolvedValue({ sub: "test-user", organizationId: "test-org", role });
    request.headers.mockResolvedValue(new Headers({ "user-agent": userAgent }));
    request.impersonating.mockReturnValue(impersonating);
    const read = vi.fn(async () => ({ value: "test dashboard" }));

    const entry = await readWorkspaceEntry("/dashboard", read);

    if (allowed) {
      expect(read).toHaveBeenCalledWith(expect.objectContaining({
        user: expect.objectContaining({ id: "test-user", role, organizationId: "test-org" }),
      }));
      expect(entry?.scope).toMatchObject({ id: "test-user", role, organizationId: "test-org" });
    } else {
      expect(read).not.toHaveBeenCalled();
      expect(entry).toBeUndefined();
    }
  });
});
