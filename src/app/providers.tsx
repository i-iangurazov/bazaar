"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { httpBatchLink, httpLink, splitLink, loggerLink } from "@trpc/client";
import superjson from "superjson";
import { SessionProvider, useSession } from "next-auth/react";
import { NextIntlClientProvider } from "next-intl";
import { z } from "zod";

import { fetchAppRead, fetchPosRead, isInteractivePosRead } from "@/lib/pos-read-transport";
import { clientRequestHeaders } from "@/lib/clientRequestHeaders";
import { trpc, getBaseUrl } from "@/lib/trpc";
import { createAppQueryClient } from "@/lib/query-client";
import { createMessageFallback, getBundledRussianMessages } from "@/lib/i18nFallback";
import { createLocalizedZodErrorMap } from "@/lib/zodErrorMap";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeSync } from "@/components/theme-sync";
import { PwaServiceWorkerRegister } from "@/components/pwa-service-worker-register";
import { PwaOfflineBanner } from "@/components/pwa-offline-banner";
import { NativeRuntime } from "@/components/native/native-runtime";
import { getConnectivitySnapshot } from "@/lib/native/network";
import { isNativeApp } from "@/lib/native/platform";

type IntlMessages = ComponentProps<typeof NextIntlClientProvider>["messages"];

const QuerySessionIsolationBoundary = () => {
  const { data: session, status } = useSession();
  const queryClient = useQueryClient();
  const lastIdentityRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (status === "loading") {
      return;
    }

    const identity =
      status === "authenticated" && session?.user?.id && session.user.organizationId
        ? `${session.user.organizationId}:${session.user.id}`
        : null;

    if (lastIdentityRef.current === undefined) {
      lastIdentityRef.current = identity;
      return;
    }

    if (lastIdentityRef.current !== identity) {
      queryClient.clear();
      lastIdentityRef.current = identity;
    }
  }, [queryClient, session?.user?.id, session?.user?.organizationId, status]);

  return null;
};

export const Providers = ({
  children,
  locale,
  messages,
  bundledRussianNamespaces,
  timeZone,
}: {
  children: React.ReactNode;
  locale: string;
  messages: IntlMessages;
  bundledRussianNamespaces?: readonly string[];
  timeZone: string;
}) => {
  const intlMessages = bundledRussianNamespaces ? getBundledRussianMessages(bundledRussianNamespaces) : messages;
  const [queryClient] = useState(createAppQueryClient);
  const [trpcClient] = useState(() =>
    trpc.createClient({
      transformer: superjson,
      links: [
        loggerLink({
          enabled: () => process.env.NODE_ENV === "development",
        }),
        splitLink({
          condition: (op) => isInteractivePosRead(op.type, op.path),
          true: httpLink({
            url: `${getBaseUrl()}/api/trpc`,
            fetch: fetchPosRead,
            headers: clientRequestHeaders,
          }),
          false: httpBatchLink({
            url: `${getBaseUrl()}/api/trpc`,
            maxURLLength: 2_048,
            fetch(url, options) {
              if (
                isNativeApp() &&
                getConnectivitySnapshot().state !== "online" &&
                String(options?.method ?? "GET").toUpperCase() !== "GET"
              ) {
                return Promise.reject(new Error("nativeOffline"));
              }
              if (String(options?.method ?? "GET").toUpperCase() === "GET") {
                return fetchAppRead(url, options);
              }
              return fetch(url, { ...options, credentials: "include" });
            },
            headers: clientRequestHeaders,
          }),
        }),
      ],
    }),
  );

  useEffect(() => {
    const previousErrorMap = z.config().customError;
    z.config({ customError: createLocalizedZodErrorMap(locale) });
    return () => {
      z.config({ customError: previousErrorMap });
    };
  }, [locale]);

  return (
    <SessionProvider>
      <trpc.Provider client={trpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <QuerySessionIsolationBoundary />
          <NextIntlClientProvider
            locale={locale}
            messages={intlMessages}
            timeZone={timeZone}
            getMessageFallback={createMessageFallback(locale)}
          >
            <ThemeSync />
            <NativeRuntime />
            <PwaServiceWorkerRegister />
            <PwaOfflineBanner />
            <TooltipProvider>
              <ToastProvider>{children}</ToastProvider>
            </TooltipProvider>
          </NextIntlClientProvider>
        </QueryClientProvider>
      </trpc.Provider>
    </SessionProvider>
  );
};
