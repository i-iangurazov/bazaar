import type { Prisma, PrismaClient, Role } from "@prisma/client";

import {
  allAppPermissions,
  delegablePermissions,
  hasPermission,
  isDelegablePermission,
  isKnownPermission,
  isSystemOnlyPermission,
  normalizeAppRole,
  permissionDependsOn,
  type AppPermission,
  type DelegablePermission,
  type RoleAccess,
} from "@/lib/roleAccess";
import { isPlatformOwnerEmail } from "@/server/auth/platformOwner";
import { AppError } from "@/server/services/errors";

type PermissionDb = PrismaClient | Prisma.TransactionClient;

export type PermissionSource = "SYSTEM" | "ROLE" | "USER" | "DEFAULT" | "DEPENDENCY";

export type PermissionSnapshot = {
  organizationId: string;
  revision: number;
  role: Role;
  isOrgOwner: boolean;
  isPlatformOwner: boolean;
  canTransferStock: boolean;
  permissions: Set<AppPermission>;
  sources: Partial<Record<AppPermission, PermissionSource>>;
};

type ActorIdentity = {
  id: string;
  organizationId: string;
  role?: Role | string | null;
  isOrgOwner?: boolean | null;
  isPlatformOwner?: boolean | null;
  suppressPlatformOwner?: boolean;
};

const roleDefaultAccess = (role: Role, isOrgOwner: boolean, isPlatformOwner: boolean,
  canTransferStock: boolean): RoleAccess => ({
  role,
  isOrgOwner,
  isPlatformOwner,
  canTransferStock,
});

export const resolveEffectivePermissions = (input: {
  role: Role;
  isOrgOwner: boolean;
  isPlatformOwner: boolean;
  canTransferStock: boolean;
  roleOverrides: ReadonlyArray<{ permission: string; allowed: boolean }>;
  userOverrides: ReadonlyArray<{ permission: string; allowed: boolean }>;
}): { permissions: Set<AppPermission>; sources: Partial<Record<AppPermission, PermissionSource>> } => {
  const access = roleDefaultAccess(
    input.role,
    input.isOrgOwner,
    input.isPlatformOwner,
    input.canTransferStock,
  );
  const sources: Partial<Record<AppPermission, PermissionSource>> = {};
  const permissions = new Set<AppPermission>();

  // An owner or administrator cannot be locked out of business operations by
  // a stale or malicious policy row. Platform-owner identity alone does not
  // grant organization business rights.
  const fullBusinessAccess = input.role === "ADMIN" || input.isOrgOwner;
  const roleOverrides = new Map(
    input.roleOverrides
      .filter((row) => isDelegablePermission(row.permission as AppPermission) &&
        isKnownPermission(row.permission))
      .map((row) => [row.permission as DelegablePermission, row.allowed]),
  );
  const userOverrides = new Map(
    input.userOverrides
      .filter((row) => isDelegablePermission(row.permission as AppPermission) &&
        isKnownPermission(row.permission))
      .map((row) => [row.permission as DelegablePermission, row.allowed]),
  );

  for (const permission of allAppPermissions) {
    if (isSystemOnlyPermission(permission)) {
      permissions.add(permission);
      sources[permission] = "SYSTEM";
      continue;
    }
    if (fullBusinessAccess) {
      if (hasPermission(access, permission)) {
        permissions.add(permission);
        sources[permission] = "SYSTEM";
      }
      continue;
    }
    let allowed = hasPermission(access, permission);
    let source: PermissionSource = "DEFAULT";
    if (isDelegablePermission(permission)) {
      if (roleOverrides.has(permission)) {
        allowed = roleOverrides.get(permission)!;
        source = "ROLE";
      }
      if (userOverrides.has(permission)) {
        allowed = userOverrides.get(permission)!;
        source = "USER";
      }
    }
    if (allowed) permissions.add(permission);
    sources[permission] = source;
  }

  // Derived permissions must never outlive the cost read right they depend on.
  for (const permission of allAppPermissions) {
    if (!permissions.has(permission)) continue;
    const dependencies = permissionDependsOn(permission);
    if (dependencies.some((dependency) => !permissions.has(dependency))) {
      permissions.delete(permission);
      sources[permission] = "DEPENDENCY";
    }
  }

  // The narrow completion right was added after role lifecycle overrides were
  // already in use. A manager whose lifecycle was denied must not silently
  // regain completion from the new default; an explicit completion grant does
  // reopen it, while cashiers can receive completion without lifecycle.
  if (
    permissions.has("completeCustomerOrder") &&
    !permissions.has("manageSalesOrderLifecycle") &&
    sources.completeCustomerOrder === "DEFAULT"
  ) {
    permissions.delete("completeCustomerOrder");
    sources.completeCustomerOrder = "DEPENDENCY";
  }

  // System-only entries are defaults, not a policy grant. Remove any that the
  // actor would not receive from the immutable matrix.
  for (const permission of allAppPermissions) {
    if (!isSystemOnlyPermission(permission)) continue;
    if (!hasPermission(access, permission)) {
      permissions.delete(permission);
      sources[permission] = "SYSTEM";
    }
  }

  return { permissions, sources };
};

const staticTestSnapshot = (actor: ActorIdentity): PermissionSnapshot | null => {
  if (process.env.NODE_ENV !== "test" || !actor.role) return null;
  const role = normalizeAppRole(actor.role) as Role;
  const isOrgOwner = Boolean(actor.isOrgOwner);
  const isPlatformOwner = actor.suppressPlatformOwner
    ? false
    : Boolean(actor.isPlatformOwner);
  const { permissions, sources } = resolveEffectivePermissions({
    role,
    isOrgOwner,
    isPlatformOwner,
    canTransferStock: false,
    roleOverrides: [],
    userOverrides: [],
  });
  if (actor.suppressPlatformOwner) permissions.delete("viewPlatform");
  return {
    organizationId: actor.organizationId,
    revision: 0,
    role,
    isOrgOwner,
    isPlatformOwner,
    canTransferStock: false,
    permissions,
    sources,
  };
};

export type FreshPermissionActor = {
  id: string;
  organizationId: string;
  role: Role;
  isOrgOwner: boolean;
  isPlatformOwner: boolean;
  canTransferStock: boolean;
};

/** Loads the organization policy for an actor whose fresh user row is already known. */
export const loadPolicySnapshotForFreshActor = async (
  db: PermissionDb,
  actor: FreshPermissionActor,
): Promise<PermissionSnapshot> => {
  const organization = await db.organization.findUnique({
    where: { id: actor.organizationId },
    select: {
      id: true,
      permissionRevision: true,
      rolePermissions: {
        select: { role: true, permission: true, allowed: true },
      },
      permissionOverrides: {
        where: { userId: actor.id },
        select: { permission: true, allowed: true },
      },
    },
  });
  if (!organization) {
    throw new AppError("forbidden", "FORBIDDEN", 403);
  }
  const { permissions, sources } = resolveEffectivePermissions({
    role: actor.role,
    isOrgOwner: actor.isOrgOwner,
    isPlatformOwner: actor.isPlatformOwner,
    canTransferStock: actor.canTransferStock,
    roleOverrides: (organization.rolePermissions ?? [])
      .filter((row) => row.role === actor.role),
    userOverrides: organization.permissionOverrides ?? [],
  });
  if (!actor.isPlatformOwner) permissions.delete("viewPlatform");
  return {
    organizationId: organization.id,
    revision: organization.permissionRevision ?? 0,
    role: actor.role,
    isOrgOwner: actor.isOrgOwner,
    isPlatformOwner: actor.isPlatformOwner,
    canTransferStock: actor.canTransferStock,
    permissions,
    sources,
  };
};

export const loadEffectivePermissionSnapshot = async (
  db: PermissionDb,
  actor: ActorIdentity,
): Promise<PermissionSnapshot> => {
  if (!actor.id || !actor.organizationId) {
    throw new AppError("unauthorized", "UNAUTHORIZED", 401);
  }
  const testSnapshot = staticTestSnapshot(actor);
  const hasUserReader =
    typeof (db as { user?: { findUnique?: unknown } }).user?.findUnique === "function";
  const hasOrganizationReader =
    typeof (db as { organization?: { findUnique?: unknown } }).organization?.findUnique === "function";
  if (!hasUserReader || !hasOrganizationReader) {
    if (testSnapshot) return testSnapshot;
    throw new AppError("unauthorized", "UNAUTHORIZED", 401);
  }
  const freshUser = await db.user.findUnique({
    where: { id: actor.id },
    select: {
      id: true,
      email: true,
      role: true,
      organizationId: true,
      isOrgOwner: true,
      canTransferStock: true,
      isActive: true,
      deletedAt: true,
    },
  });
  if (!freshUser) {
    // Unit callers use synthetic identities that are intentionally absent from
    // the database. Production never reaches this fallback.
    if (testSnapshot) return testSnapshot;
    throw new AppError("unauthorized", "UNAUTHORIZED", 401);
  }
  if (!freshUser.isActive || freshUser.deletedAt) {
    throw new AppError("unauthorized", "UNAUTHORIZED", 401);
  }
  if (freshUser.organizationId !== actor.organizationId) {
    throw new AppError("forbidden", "FORBIDDEN", 403);
  }
  return loadPolicySnapshotForFreshActor(db, {
    id: freshUser.id,
    organizationId: freshUser.organizationId,
    role: freshUser.role,
    isOrgOwner: Boolean(freshUser.isOrgOwner),
    isPlatformOwner: actor.suppressPlatformOwner
      ? false
      : isPlatformOwnerEmail(freshUser.email) || Boolean(actor.isPlatformOwner),
    canTransferStock: Boolean(freshUser.canTransferStock),
  });
};

export const snapshotAccess = (snapshot: PermissionSnapshot): RoleAccess => ({
  role: snapshot.role,
  isOrgOwner: snapshot.isOrgOwner,
  isPlatformOwner: snapshot.isPlatformOwner,
  canTransferStock: snapshot.canTransferStock,
  permissions: snapshot.permissions,
});

export const assertEffectivePermission = async (
  db: PermissionDb,
  actor: ActorIdentity,
  permission: AppPermission,
): Promise<PermissionSnapshot> => {
  const snapshot = await loadEffectivePermissionSnapshot(db, actor);
  if (!snapshot.permissions.has(permission)) {
    throw new AppError("forbidden", "FORBIDDEN", 403);
  }
  return snapshot;
};

export type RolePermissionPolicy = {
  revision: number;
  roles: Record<"MANAGER" | "STAFF" | "CASHIER", {
    defaults: Record<DelegablePermission, boolean>;
    overrides: Partial<Record<DelegablePermission, boolean>>;
    effective: Record<DelegablePermission, boolean>;
    employeeCount: number;
  }>;
};

export const editableRoles = ["MANAGER", "STAFF", "CASHIER"] as const;
export type EditableRole = (typeof editableRoles)[number];

export const loadRolePermissionPolicy = async (
  db: PermissionDb,
  organizationId: string,
): Promise<RolePermissionPolicy> => {
  const [organization, counts] = await Promise.all([
    db.organization.findUnique({
      where: { id: organizationId },
      select: {
        permissionRevision: true,
        rolePermissions: {
          where: { role: { in: [...editableRoles] } },
          select: { role: true, permission: true, allowed: true },
        },
      },
    }),
    db.user.groupBy({
      by: ["role"],
      where: {
        organizationId,
        deletedAt: null,
        isActive: true,
        role: { in: [...editableRoles] },
      },
      _count: { _all: true },
    }),
  ]);
  if (!organization) throw new AppError("forbidden", "FORBIDDEN", 403);
  const countsByRole = new Map(counts.map((row) => [row.role, row._count._all]));
  const roles = {} as RolePermissionPolicy["roles"];
  for (const role of editableRoles) {
    const defaults = {} as Record<DelegablePermission, boolean>;
    for (const permission of delegablePermissions) {
      defaults[permission] = hasPermission(
        roleDefaultAccess(role, false, false, false),
        permission,
      );
    }
    const overrides: Partial<Record<DelegablePermission, boolean>> = {};
    const roleRows = organization.rolePermissions.filter((row) => row.role === role);
    for (const row of roleRows) {
      if (isDelegablePermission(row.permission as AppPermission)) {
        overrides[row.permission as DelegablePermission] = row.allowed;
      }
    }
    const { permissions: effectivePermissions } = resolveEffectivePermissions({
      role,
      isOrgOwner: false,
      isPlatformOwner: false,
      canTransferStock: false,
      roleOverrides: roleRows,
      userOverrides: [],
    });
    const effective = {} as Record<DelegablePermission, boolean>;
    for (const permission of delegablePermissions) {
      effective[permission] = effectivePermissions.has(permission);
    }
    roles[role] = {
      defaults,
      overrides,
      effective,
      employeeCount: countsByRole.get(role) ?? 0,
    };
  }
  return { revision: organization.permissionRevision, roles };
};

export const loadUserPermissionOverrides = async (
  db: PermissionDb,
  organizationId: string,
  userId: string,
) => {
  const user = await db.user.findFirst({
    where: { id: userId, organizationId, deletedAt: null },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isOrgOwner: true,
    },
  });
  if (!user) throw new AppError("userNotFound", "NOT_FOUND", 404);
  const overrides = await db.userPermissionOverride.findMany({
    where: { organizationId, userId },
    select: { permission: true, allowed: true },
  });
  const result: Partial<Record<DelegablePermission, boolean>> = {};
  for (const row of overrides) {
    if (isDelegablePermission(row.permission as AppPermission)) {
      result[row.permission as DelegablePermission] = row.allowed;
    }
  }
  return { user, overrides: result };
};

export const normalizeEditableRole = (role: string): EditableRole => {
  const normalized = normalizeAppRole(role);
  if (normalized === "ADMIN" || !editableRoles.includes(normalized as EditableRole)) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }
  return normalized as EditableRole;
};

export const normalizeDelegablePermission = (permission: string): DelegablePermission => {
  if (!isDelegablePermission(permission as AppPermission)) {
    throw new AppError("invalidInput", "BAD_REQUEST", 400);
  }
  return permission as DelegablePermission;
};
