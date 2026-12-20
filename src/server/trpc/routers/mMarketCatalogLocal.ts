import { z } from "zod";
import {
  assertCommercePermission,
  resolveCommerceAccessibleStoreIds,
} from "@/server/services/commerceAccess";
import {
  cancelCatalogLocalJob,
  localStartSchema,
  readCatalogLocalJob,
  readCatalogLocalFailures,
  retryCatalogLocalJob,
  startCatalogLocalJob,
} from "@/server/services/mMarketCatalogLocalJobs";
import { toTRPCError } from "@/server/trpc/errors";
import { managerProcedure, rateLimit, router } from "@/server/trpc/trpc";

const scoped = managerProcedure.use(async ({ ctx, next }) => {
  try {
    assertCommercePermission(ctx.user, "manageProducts");
    const storeIds = await resolveCommerceAccessibleStoreIds(ctx.prisma, ctx.user);
    return next({
      ctx: { scope: { organizationId: ctx.user.organizationId, userId: ctx.user.id, storeIds } },
    });
  } catch (error) {
    throw toTRPCError(error);
  }
});
async function handle<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch (error) {
    throw toTRPCError(error);
  }
}
const start = scoped.use(rateLimit({ windowMs: 60000, max: 12, prefix: "mmarket-local-start" }));
const job = z.object({ jobId: z.string().uuid() }).strict();
export const mMarketCatalogLocalRouter = router({
  start: start
    .input(localStartSchema)
    .mutation(({ ctx, input }) => handle(startCatalogLocalJob(ctx.scope, input))),
  retry: start
    .input(job.extend({ requestId: z.string().uuid() }))
    .mutation(({ ctx, input }) => handle(retryCatalogLocalJob(ctx.scope, input))),
  cancel: scoped
    .input(job)
    .mutation(({ ctx, input }) => handle(cancelCatalogLocalJob(ctx.scope, input.jobId))),
  status: scoped
    .input(z.object({ selectionId: z.string().uuid().optional() }).strict().optional())
    .query(({ ctx, input }) => handle(readCatalogLocalJob(ctx.scope, input?.selectionId))),
  failures: scoped
    .input(
      job.extend({
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(150).default(50),
      }),
    )
    .query(({ ctx, input }) => handle(readCatalogLocalFailures(ctx.scope, input))),
});
