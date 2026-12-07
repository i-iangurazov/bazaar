import type { AnyRouter } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";

import { createContext } from "@/server/trpc/trpc";
import { ensureRequestId, runWithRequestContext } from "@/server/middleware/requestContext";
import {
  httpRequestDurationMs,
  httpRequestsTotal,
  incrementCounter,
  observeHistogram,
} from "@/server/metrics/metrics";

export const createTrpcHttpHandler = (router: AnyRouter) => async (request: Request) => {
  const startedAt = Date.now();
  incrementCounter(httpRequestsTotal, { path: "/api/trpc" });
  try {
    const requestId = ensureRequestId(request.headers.get("x-request-id"));
    return await runWithRequestContext(requestId, () =>
      fetchRequestHandler({
        endpoint: "/api/trpc",
        req: request,
        router,
        createContext,
        responseMeta() {
          return {
            headers: {
              "x-request-id": requestId,
            },
          };
        },
      }),
    );
  } finally {
    observeHistogram(
      httpRequestDurationMs,
      { method: request.method.toUpperCase(), path: "/api/trpc" },
      Date.now() - startedAt,
    );
  }
};
