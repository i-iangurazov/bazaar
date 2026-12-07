import { createTrpcHttpHandler } from "@/server/trpc/http";
import { productsBootstrapProcedure } from "@/server/trpc/routers/productsBootstrap";
import { router } from "@/server/trpc/trpc";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

// The existing single-read URL can start without loading the unrelated routers.
const handler = createTrpcHttpHandler(
  router({ products: router({ bootstrap: productsBootstrapProcedure }) }),
);

export { handler as GET, handler as POST };
