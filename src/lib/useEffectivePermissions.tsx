"use client";

import { useSession } from "next-auth/react";
import { createContext, useContext, useMemo, type ReactNode } from "react";

import { hasPermission, type AppPermission, type RoleAccess } from "@/lib/roleAccess";

const EffectivePermissionsContext = createContext<RoleAccess | null>(null);

export const EffectivePermissionsProvider = ({
  access,
  children,
}: {
  access: RoleAccess;
  children: ReactNode;
}) => (
  <EffectivePermissionsContext.Provider value={access}>
    {children}
  </EffectivePermissionsContext.Provider>
);

/**
 * Effective permissions are resolved by the server layout from the current
 * organization policy. Components must not derive business rights from the
 * static role alone.
 */
export const useEffectivePermissions = () => {
  const provided = useContext(EffectivePermissionsContext);
  const { data: session } = useSession();
  const access: RoleAccess = useMemo(
    () =>
      provided ?? {
        role: session?.user?.role,
        isOrgOwner: session?.user?.isOrgOwner,
        isPlatformOwner: session?.user?.isPlatformOwner,
      },
    [provided, session?.user?.isOrgOwner, session?.user?.isPlatformOwner, session?.user?.role],
  );
  const can = useMemo(
    () => (permission: AppPermission) => hasPermission(access, permission),
    [access],
  );
  return { access, can, isLoading: false };
};
