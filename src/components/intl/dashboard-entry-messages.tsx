"use client";

import dynamic from "next/dynamic";
import { useLocale, type AbstractIntlMessages } from "next-intl";
import type { ReactNode } from "react";

import { PageLoading } from "@/components/page-loading";
import { defaultLocale, normalizeLocale } from "@/lib/locales";

import { RouteMessageProvider } from "./route-message-provider";

type MessageProps = { children: ReactNode };

const messageProvider = ({ default: messages }: { default: unknown }) => {
  return function LocalizedWorkspace({ children }: MessageProps) {
    // The same catalog is exposed by getMessages() on other routes, including raw arrays.
    return <RouteMessageProvider messages={messages as AbstractIntlMessages}>{children}</RouteMessageProvider>;
  };
};

// Keep each catalog in its own immutable Next asset instead of serializing it
// into every Dashboard response. Next can render the chosen catalog on the server.
const workspaceMessages = {
  ru: dynamic(() => import("../../../messages/ru.json").then(messageProvider), { loading: PageLoading }),
  kg: dynamic(() => import("../../../messages/kg.json").then(messageProvider), { loading: PageLoading }),
  en: dynamic(() => import("../../../messages/en.json").then(messageProvider), { loading: PageLoading }),
};

export function DashboardEntryMessages({ children }: MessageProps) {
  const locale = normalizeLocale(useLocale()) ?? defaultLocale;
  const Messages = workspaceMessages[locale];
  return <Messages>{children}</Messages>;
}
