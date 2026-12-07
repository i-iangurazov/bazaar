import { getProductsBootstrap } from "@/server/services/products/read";
import { productBootstrapInputSchema } from "@/server/trpc/routers/products.schemas";
import { protectedProcedure, router } from "@/server/trpc/trpc";

export const productsBootstrapProcedure = protectedProcedure
  .input(productBootstrapInputSchema)
  .query(({ ctx, input }) =>
    getProductsBootstrap({
      prisma: ctx.prisma,
      logger: ctx.logger,
      organizationId: ctx.user.organizationId,
      user: ctx.user,
      input,
    }),
  );

export const productsBootstrapRouter = router({
  products: router({ bootstrap: productsBootstrapProcedure }),
});
