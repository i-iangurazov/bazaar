"use client";
import { useContext, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { baamCopy } from "@/lib/baam/copy";
import { BaamCompanionContext } from "./baam-assistant-context";
import { BaamCompanionPanel } from "./baam-companion-panel";

export { BaamAssistantProvider, type BaamIdentity } from "./baam-assistant-context";

export type BaamPhoneLayout = "normal" | "keyboard";

export function BaamAssistant({ compact = false, nativeViewport = false, compactViewport = false, phoneLayout, workspaceHeader }: {
  compact?: boolean; nativeViewport?: boolean; compactViewport?: boolean; phoneLayout?: BaamPhoneLayout; workspaceHeader?: ReactNode;
}) {
  const { identity, loading } = useContext(BaamCompanionContext);
  const locale = useLocale();
  if (!identity && loading)
    return (
      <div className={workspaceHeader ? "h-full min-h-0 overflow-y-auto" : "contents"}>
      {workspaceHeader}
      <div
        data-baam-session-loading
        role="status"
        aria-busy="true"
        className="p-6 text-sm text-muted-foreground"
      >
        {baamCopy(locale, "loading")}
      </div>
      </div>
    );
  if (!identity)
    return (
      <div className={workspaceHeader ? "h-full min-h-0 overflow-y-auto" : "contents"}>
      {workspaceHeader}
      <p className="p-6 text-sm" role="alert">
        {baamCopy(locale, "forbidden")}
      </p>
      </div>
    );
  return (
    <BaamCompanionPanel
      key={`${identity.organizationId}:${identity.userId}`}
      identity={identity}
      compact={compact}
      nativeViewport={nativeViewport}
      compactViewport={compactViewport}
      phoneLayout={phoneLayout}
      workspaceHeader={workspaceHeader}
    />
  );
}
