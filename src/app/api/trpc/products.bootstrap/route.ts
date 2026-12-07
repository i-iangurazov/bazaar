import { createTrpcHttpHandler } from "@/server/trpc/http";
import { productsBootstrapRouter } from "@/server/trpc/routers/productsBootstrap";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

// The existing single-read URL can start without loading the unrelated routers.
const handler = createTrpcHttpHandler(productsBootstrapRouter);

export { handler as GET, handler as POST };
