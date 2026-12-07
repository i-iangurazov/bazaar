"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import superjson from "superjson";

import type { AuthUser } from "@/server/trpc/trpc";

export type WorkspaceEntry = {
  scope: Omit<AuthUser, "email">;
  fetchedAt: number;
  payload: string;
};

export function useWorkspaceEntry<Data>(
  entry: WorkspaceEntry | undefined,
  seedCache: (data: Data, fetchedAt: number) => void,
) {
  const { data: session, status } = useSession();
  const user = session?.user;
  const [checkedEntry, setCheckedEntry] = useState<WorkspaceEntry>();
  const scope = entry?.scope;
  const matches = Boolean(
    status === "authenticated" && scope && user &&
    scope.id === user.id && scope.organizationId === user.organizationId &&
    scope.role === user.role && scope.isOrgOwner === Boolean(user.isOrgOwner) &&
    scope.isPlatformOwner === Boolean(user.isPlatformOwner),
  );
  const visibleEntry = entry && entry !== checkedEntry &&
    ((!user && status === "loading") || matches)
    ? entry
    : undefined;
  const data = useMemo(
    () => visibleEntry ? superjson.parse<Data>(visibleEntry.payload) : undefined,
    [visibleEntry],
  );

  useEffect(() => {
    if (!entry || checkedEntry === entry || status === "loading") return;
    // The server can paint verified data while NextAuth loads. Only the matching
    // authenticated account can transfer that data into the shared cache.
    if (matches && data !== undefined) seedCache(data, entry.fetchedAt);
    setCheckedEntry(entry);
  }, [entry, checkedEntry, status, matches, data, seedCache]);

  return { data, user: user ?? visibleEntry?.scope, session };
}
