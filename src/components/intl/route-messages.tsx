import type { ReactNode } from "react";
import { getMessages } from "next-intl/server";

import { RouteMessageProvider } from "./route-message-provider";

const sharedNamespaces = new Set(["analyticsConsent", "common", "errors", "nativeApp", "pwaStatus"]);

export async function getSharedMessages() {
  const messages = await getMessages();
  return Object.fromEntries(Object.entries(messages).filter(([name]) => sharedNamespaces.has(name)));
}

export async function RouteMessages({ children, namespaces }: {
  children: ReactNode;
  namespaces?: readonly string[];
}) {
  const messages = await getMessages();
  const entries = Object.entries(messages).filter(([name]) =>
    !sharedNamespaces.has(name) && (namespaces === undefined || namespaces.includes(name)),
  );
  return <RouteMessageProvider messages={Object.fromEntries(entries)}>{children}</RouteMessageProvider>;
}
