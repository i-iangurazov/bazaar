import { z } from "zod";

import { listPosRegisters } from "@/server/services/posRegisterList";
import { assertFeatureEnabled } from "@/server/services/planLimits";
import { toTRPCError } from "@/server/trpc/errors";
import { protectedProcedure, router } from "@/server/trpc/trpc";

export const posProtectedProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  try {
    await assertFeatureEnabled({ organizationId: ctx.user.organizationId, feature: "pos" });
  } catch (error) {
    throw toTRPCError(error);
  }
  return next();
});

export const posRegisterListProcedure = posProtectedProcedure
  .input(z.object({
    storeId: z.string().optional(),
    status: z.enum(["active", "inactive", "all"]).optional(),
  }).optional())
  .query(async ({ ctx, input }) => {
    try {
      return await listPosRegisters({
        organizationId: ctx.user.organizationId,
        storeId: input?.storeId,
        status: input?.status,
        user: ctx.user,
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  });

export const posRegisterListRouter = router({
  pos: router({ registers: router({ list: posRegisterListProcedure }) }),
});
