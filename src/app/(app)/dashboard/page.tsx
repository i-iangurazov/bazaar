import { Suspense } from "react";

import { PageLoading } from "@/components/page-loading";
import { getDashboardBootstrap } from "@/server/services/dashboard/summary";
import { readWorkspaceEntry } from "@/server/trpc/workspaceEntry";

import DashboardWorkspace from "./dashboard-workspace";

type DashboardPageProps = {
  searchParams: Promise<{ storeId?: string | string[] }>;
};

async function DashboardEntry({ searchParams }: DashboardPageProps) {
  const { storeId } = await searchParams;
  const requestedStoreId = (Array.isArray(storeId) ? storeId[0] : storeId) || undefined;
  const entry = await readWorkspaceEntry("/dashboard", ({ prisma, logger, user }) =>
    getDashboardBootstrap({
      prisma,
      logger,
      user,
      organizationId: user.organizationId,
      preferredStoreId: requestedStoreId,
      includeRecentActivity: false,
      includeRecentMovements: false,
    }),
  );
  return <DashboardWorkspace entry={entry} entryStoreId={requestedStoreId} />;
}

export default function DashboardPage(props: DashboardPageProps) {
  return (
    <Suspense fallback={<PageLoading />}>
      <DashboardEntry {...props} />
    </Suspense>
  );
}
