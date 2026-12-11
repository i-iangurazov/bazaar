import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { delegablePermissions, type AppPermission } from "@/lib/roleAccess";
import { writeAuditLog } from "@/server/services/audit";
import { AppError } from "@/server/services/errors";
import {
  editableRoles,
  loadEffectivePermissionSnapshot,
  loadRolePermissionPolicy,
  loadUserPermissionOverrides,
  normalizeDelegablePermission,
  normalizeEditableRole,
  type EditableRole,
} from "@/server/services/permissions";
import { adminProcedure, protectedProcedure, router } from "@/server/trpc/trpc";
import { toTRPCError } from "@/server/trpc/errors";

const permissionSchema = z.string().min(1).max(64);
const changesSchema = z
  .array(
    z.object({
      permission: permissionSchema,
      allowed: z.boolean().nullable(),
    }),
  )
  .min(1)
  .max(delegablePermissions.length);

const revisionSchema = z.number().int().min(0);

const bumpRevision = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  expectedRevision: number,
) => {
  const updated = await tx.organization.updateMany({
    where: { id: organizationId, permissionRevision: expectedRevision },
    data: { permissionRevision: { increment: 1 } },
  });
  if (updated.count !== 1) {
    throw new AppError("permissionPolicyStale", "CONFLICT", 409);
  }
  return expectedRevision + 1;
};

export const permissionsRouter = router({
  mine: protectedProcedure.query(({ ctx }) => ({
    revision: ctx.permissionSnapshot?.revision ?? 0,
    role: ctx.user.role,
    isOrgOwner: ctx.user.isOrgOwner,
    isPlatformOwner: ctx.user.isPlatformOwner,
    canTransferStock: Boolean(ctx.user.canTransferStock),
    permissions: [...(ctx.user.permissions ?? [])],
    sources: ctx.user.permissionSources ?? {},
  })),

  policy: adminProcedure.query(async ({ ctx }) => {
    const policy = await loadRolePermissionPolicy(ctx.prisma, ctx.user.organizationId);
    return {
      ...policy,
      editableRoles,
      delegablePermissions,
    };
  }),

  user: adminProcedure
    .input(z.object({ userId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const target = await ctx.prisma.user.findFirst({
        where: {
          id: input.userId,
          organizationId: ctx.user.organizationId,
          deletedAt: null,
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
          isOrgOwner: true,
        },
      });
      if (!target) throw new AppError("userNotFound", "NOT_FOUND", 404);
      const { overrides } = await loadUserPermissionOverrides(
        ctx.prisma,
        ctx.user.organizationId,
        input.userId,
      );
      const snapshot = await loadEffectivePermissionSnapshot(ctx.prisma, {
        id: input.userId,
        organizationId: ctx.user.organizationId,
      });
      return {
        user: target,
        overrides,
        effective: [...snapshot.permissions],
        sources: snapshot.sources,
        role: snapshot.role,
        revision: snapshot.revision,
        editable: target.role !== "ADMIN" && !target.isOrgOwner,
      };
    }),

  updateRolePermissions: adminProcedure
    .input(
      z.object({
        role: z.enum(editableRoles),
        changes: changesSchema,
        expectedRevision: revisionSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const role = normalizeEditableRole(input.role);
        const changes = new Map<AppPermission, boolean | null>();
        for (const change of input.changes) {
          changes.set(normalizeDelegablePermission(change.permission), change.allowed);
        }
        const revision = await ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.user.organizationId} FOR UPDATE`;
          const before = await tx.organizationRolePermission.findMany({
            where: { organizationId: ctx.user.organizationId, role },
            select: { permission: true, allowed: true },
          });
          const nextRevision = await bumpRevision(
            tx,
            ctx.user.organizationId,
            input.expectedRevision,
          );
          for (const [permission, allowed] of changes) {
            if (allowed === null) {
              await tx.organizationRolePermission.deleteMany({
                where: { organizationId: ctx.user.organizationId, role, permission },
              });
            } else {
              await tx.organizationRolePermission.upsert({
                where: {
                  organizationId_role_permission: {
                    organizationId: ctx.user.organizationId,
                    role,
                    permission,
                  },
                },
                create: {
                  organizationId: ctx.user.organizationId,
                  role,
                  permission,
                  allowed,
                  updatedById: ctx.user.id,
                },
                update: { allowed, updatedById: ctx.user.id },
              });
            }
          }
          await writeAuditLog(tx, {
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            action: "PERMISSION_ROLE_UPDATE",
            entity: "Organization",
            entityId: ctx.user.organizationId,
            before: toAuditRole(before),
            after: toAuditChanges(role, changes),
            requestId: ctx.requestId,
          });
          return nextRevision;
        });
        return { revision };
      } catch (error) {
        if (error instanceof AppError) throw toTRPCError(error);
        throw error;
      }
    }),

  updateUserPermissions: adminProcedure
    .input(
      z.object({
        userId: z.string().min(1),
        changes: changesSchema,
        expectedRevision: revisionSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const changes = new Map<AppPermission, boolean | null>();
        for (const change of input.changes) {
          changes.set(normalizeDelegablePermission(change.permission), change.allowed);
        }
        const revision = await ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.user.organizationId} FOR UPDATE`;
          const target = await tx.user.findFirst({
            where: {
              id: input.userId,
              organizationId: ctx.user.organizationId,
              deletedAt: null,
            },
            select: { id: true, role: true, isOrgOwner: true, isActive: true },
          });
          if (!target) throw new AppError("userNotFound", "NOT_FOUND", 404);
          if (target.role === "ADMIN" || target.isOrgOwner) {
            throw new AppError("ownerPermissionsImmutable", "FORBIDDEN", 403);
          }
          const before = await tx.userPermissionOverride.findMany({
            where: { organizationId: ctx.user.organizationId, userId: target.id },
            select: { permission: true, allowed: true },
          });
          const nextRevision = await bumpRevision(
            tx,
            ctx.user.organizationId,
            input.expectedRevision,
          );
          for (const [permission, allowed] of changes) {
            if (allowed === null) {
              await tx.userPermissionOverride.deleteMany({
                where: {
                  organizationId: ctx.user.organizationId,
                  userId: target.id,
                  permission,
                },
              });
            } else {
              await tx.userPermissionOverride.upsert({
                where: {
                  organizationId_userId_permission: {
                    organizationId: ctx.user.organizationId,
                    userId: target.id,
                    permission,
                  },
                },
                create: {
                  organizationId: ctx.user.organizationId,
                  userId: target.id,
                  permission,
                  allowed,
                  updatedById: ctx.user.id,
                },
                update: { allowed, updatedById: ctx.user.id },
              });
            }
          }
          await writeAuditLog(tx, {
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            action: "PERMISSION_USER_UPDATE",
            entity: "User",
            entityId: target.id,
            before: toAuditRole(before),
            after: toAuditChanges(target.role, changes),
            requestId: ctx.requestId,
          });
          return nextRevision;
        });
        return { revision };
      } catch (error) {
        if (error instanceof AppError) throw toTRPCError(error);
        throw error;
      }
    }),

  resetRolePermissions: adminProcedure
    .input(z.object({ role: z.enum(editableRoles), expectedRevision: revisionSchema }))
    .mutation(async ({ ctx, input }) => {
      try {
        const role = normalizeEditableRole(input.role);
        const revision = await ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.user.organizationId} FOR UPDATE`;
          const before = await tx.organizationRolePermission.findMany({
            where: { organizationId: ctx.user.organizationId, role },
            select: { permission: true, allowed: true },
          });
          const nextRevision = await bumpRevision(
            tx,
            ctx.user.organizationId,
            input.expectedRevision,
          );
          await tx.organizationRolePermission.deleteMany({
            where: { organizationId: ctx.user.organizationId, role },
          });
          await writeAuditLog(tx, {
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            action: "PERMISSION_ROLE_RESET",
            entity: "Organization",
            entityId: ctx.user.organizationId,
            before: toAuditRole(before),
            after: { role, inherited: true },
            requestId: ctx.requestId,
          });
          return nextRevision;
        });
        return { revision };
      } catch (error) {
        if (error instanceof AppError) throw toTRPCError(error);
        throw error;
      }
    }),

  resetUserPermissions: adminProcedure
    .input(z.object({ userId: z.string().min(1), expectedRevision: revisionSchema }))
    .mutation(async ({ ctx, input }) => {
      try {
        const revision = await ctx.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.user.organizationId} FOR UPDATE`;
          const target = await tx.user.findFirst({
            where: {
              id: input.userId,
              organizationId: ctx.user.organizationId,
              deletedAt: null,
            },
            select: { id: true, role: true, isOrgOwner: true },
          });
          if (!target) throw new AppError("userNotFound", "NOT_FOUND", 404);
          if (target.role === "ADMIN" || target.isOrgOwner) {
            throw new AppError("ownerPermissionsImmutable", "FORBIDDEN", 403);
          }
          const before = await tx.userPermissionOverride.findMany({
            where: { organizationId: ctx.user.organizationId, userId: target.id },
            select: { permission: true, allowed: true },
          });
          const nextRevision = await bumpRevision(
            tx,
            ctx.user.organizationId,
            input.expectedRevision,
          );
          await tx.userPermissionOverride.deleteMany({
            where: { organizationId: ctx.user.organizationId, userId: target.id },
          });
          await writeAuditLog(tx, {
            organizationId: ctx.user.organizationId,
            actorId: ctx.user.id,
            action: "PERMISSION_USER_RESET",
            entity: "User",
            entityId: target.id,
            before: toAuditRole(before),
            after: { userId: target.id, inherited: true },
            requestId: ctx.requestId,
          });
          return nextRevision;
        });
        return { revision };
      } catch (error) {
        if (error instanceof AppError) throw toTRPCError(error);
        throw error;
      }
    }),
});

const toAuditRole = (rows: Array<{ permission: string; allowed: boolean }>) =>
  rows.map((row) => ({ permission: row.permission, allowed: row.allowed }));

const toAuditChanges = (
  role: EditableRole,
  changes: Map<AppPermission, boolean | null>,
) => ({
  role,
  changes: [...changes.entries()].map(([permission, allowed]) => ({
    permission,
    value: allowed === null ? "inherit" : allowed,
  })),
});
