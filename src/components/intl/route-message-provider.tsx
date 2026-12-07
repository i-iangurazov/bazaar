"use client";

import type { ReactNode } from "react";
import { NextIntlClientProvider, useLocale, useMessages, type AbstractIntlMessages } from "next-intl";

export function RouteMessageProvider({ children, messages }: {
  children: ReactNode;
  messages: AbstractIntlMessages;
}) {
  const locale = useLocale();
  const sharedMessages = useMessages();
  return (
    <NextIntlClientProvider locale={locale} messages={{ ...sharedMessages, ...messages }}>
      {children}
    </NextIntlClientProvider>
  );
}
