// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import superjson from "superjson";

import { useWorkspaceEntry, type WorkspaceEntry } from "@/lib/useWorkspaceEntry";

const { session } = vi.hoisted(() => ({
  session: { status: "loading", data: undefined as { user: WorkspaceEntry["scope"] } | undefined },
}));
vi.mock("next-auth/react", () => ({ useSession: () => session }));

const scope: WorkspaceEntry["scope"] = {
  id: "workspace-qa-user",
  organizationId: "workspace-qa-org",
  role: "ADMIN",
  isOrgOwner: true,
  isPlatformOwner: false,
};
const dashboard = { today: new Date("2026-12-08T00:00:00+06:00"), receipts: 2 };
const initialEntry: WorkspaceEntry = {
  scope,
  payload: superjson.stringify(dashboard),
  fetchedAt: 1796666400000,
};

afterEach(() => {
  cleanup();
  session.status = "loading";
  session.data = undefined;
});

describe("server workspace entry", () => {
  it("paints verified data before session hydration and seeds once for the matching account", () => {
    const seed = vi.fn();
    const { result, rerender } = renderHook(() => useWorkspaceEntry<typeof dashboard>(initialEntry, seed));
    expect(result.current.data).toEqual(dashboard);
    expect(result.current.user?.role).toBe("ADMIN");
    expect(seed).not.toHaveBeenCalled();

    session.status = "authenticated";
    session.data = { user: scope };
    rerender();
    expect(seed).toHaveBeenCalledExactlyOnceWith(dashboard, initialEntry.fetchedAt);
    expect(result.current.data).toBeUndefined();
    rerender();
    expect(seed).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: "different-user" },
    { organizationId: "different-organization" },
    { role: "CASHIER" as const },
    { isOrgOwner: false },
    { isPlatformOwner: true },
  ])("never caches a server snapshot for a changed account or access scope (%o)", (change) => {
    const seed = vi.fn();
    const { result, rerender } = renderHook(() => useWorkspaceEntry<typeof dashboard>(initialEntry, seed));

    session.status = "authenticated";
    session.data = { user: { ...scope, ...change } };
    rerender();
    expect(result.current.data).toBeUndefined();
    expect(seed).not.toHaveBeenCalled();

    session.data = { user: scope };
    rerender();
    expect(result.current.data).toBeUndefined();
    expect(seed).not.toHaveBeenCalled();
  });
});
