import { createTrpcHttpHandler } from "@/server/trpc/http";
import { appRouter } from "@/server/trpc/routers/_app";

export const runtime = "nodejs";
export const maxDuration = 300;

const handler = createTrpcHttpHandler(appRouter);

export { handler as GET, handler as POST };
