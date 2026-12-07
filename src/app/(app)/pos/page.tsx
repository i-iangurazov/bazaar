import { Suspense } from "react";

import { PageLoading } from "@/components/page-loading";
import { posRegisterListRouter } from "@/server/trpc/routers/posRegisterList";
import { readWorkspaceEntry } from "@/server/trpc/workspaceEntry";

import PosWorkspace from "./pos-workspace";

async function PosEntry() {
  const entry = await readWorkspaceEntry("/pos", (ctx) =>
    posRegisterListRouter.createCaller(ctx).pos.registers.list(),
  );
  return <PosWorkspace entry={entry} />;
}

export default function PosEntryPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <PosEntry />
    </Suspense>
  );
}
