import { writeAuditLog } from "@/server/services/audit";
import { AppError } from "@/server/services/errors";
import { z } from "zod";
import { adminProcedure, protectedProcedure, router } from "@/server/trpc/trpc";
import { toTRPCError } from "@/server/trpc/errors";
import { createUser, resetUserPassword, setUserActive, updatePreferredLocale, updateUser } from "@/server/services/users";
import { defaultLocale, locales, normalizeLocale } from "@/lib/locales";

const localeSchema = z.enum(locales);

export const usersRouter = router({
  list: adminProcedure.query(async ({ ctx }) => {
    return ctx.prisma.user.findMany({
      where: { organizationId: ctx.user.organizationId, deletedAt: null },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        isOrgOwner: true,
        canTransferStock: true,
        preferredLocale: true,
        createdAt: true,
        permissionOverrides: {
          select: { permission: true, allowed: true },
        },
        storeAccesses: {
          select: {
            store: {
              select: {
                id: true,
                name: true,
                code: true,
              },
            },
          },
          orderBy: { store: { name: "asc" } },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }),

  create: adminProcedure
    .input(
      z.object({
        email: z.string().email(),
        name: z.string().min(2),
        role: z.enum(["ADMIN", "MANAGER", "STAFF", "CASHIER"]),
        password: z.string().min(8),
        preferredLocale: localeSchema.optional(),
        storeIds: z.array(z.string()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await createUser({
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          email: input.email,
          name: input.name,
          role: input.role,
          password: input.password,
          preferredLocale: input.preferredLocale ?? defaultLocale,
          storeIds: input.storeIds,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  update: adminProcedure
    .input(
      z.object({
        userId: z.string(),
        email: z.string().email(),
        name: z.string().min(2),
        role: z.enum(["ADMIN", "MANAGER", "STAFF", "CASHIER"]),
        preferredLocale: localeSchema,
        storeIds: z.array(z.string()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await updateUser({
          userId: input.userId,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          email: input.email,
          name: input.name,
          role: input.role,
          preferredLocale: input.preferredLocale,
          storeIds: input.storeIds,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  setTransferPermission: adminProcedure.input(z.object({userId:z.string(),enabled:z.boolean()})).mutation(async ({ctx,input}) => {
    try {
      return await ctx.prisma.$transaction(async tx => {
        const before = await tx.user.findFirst({ where: { id: input.userId, organizationId: ctx.user.organizationId, deletedAt: null }, select: { canTransferStock: true } });
        if (!before) throw new AppError("userNotFound", "NOT_FOUND", 404);
        await tx.user.update({ where: { id: input.userId }, data: { canTransferStock: input.enabled } });
        await writeAuditLog(tx, { organizationId: ctx.user.organizationId, actorId: ctx.user.id, requestId: ctx.requestId, action: "USER_TRANSFER_PERMISSION", entity: "User", entityId: input.userId, before, after: { canTransferStock: input.enabled } });
        return { ok: true };
      });
    } catch(error) { throw toTRPCError(error); }
  }),

  setActive: adminProcedure
    .input(z.object({ userId: z.string(), isActive: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await setUserActive({
          userId: input.userId,
          isActive: input.isActive,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  resetPassword: adminProcedure
    .input(z.object({ userId: z.string(), password: z.string().min(8) }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await resetUserPassword({
          userId: input.userId,
          password: input.password,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  updateLocale: protectedProcedure
    .input(z.object({ locale: localeSchema }))
    .mutation(async ({ ctx, input }) => {
      try {
        const resolvedLocale = normalizeLocale(input.locale) ?? defaultLocale;
        return await updatePreferredLocale({
          userId: ctx.user.id,
          organizationId: ctx.user.organizationId,
          actorId: ctx.user.id,
          requestId: ctx.requestId,
          locale: resolvedLocale,
        });
      } catch (error) {
        throw toTRPCError(error);
      }
    }),
});
