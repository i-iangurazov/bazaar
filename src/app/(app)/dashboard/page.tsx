import { Suspense } from "react";

import { PageLoading } from "@/components/page-loading";
import { dashboardRouter } from "@/server/trpc/routers/dashboard";
import { router } from "@/server/trpc/trpc";
import { readWorkspaceEntry } from "@/server/trpc/workspaceEntry";

import DashboardWorkspace from "./dashboard-workspace";

const dashboardEntryRouter = router({ dashboard: dashboardRouter });

type DashboardPageProps = {
  searchParams: Promise<{ storeId?: string | string[] }>;
};

async function DashboardEntry({ searchParams }: DashboardPageProps) {
  const { storeId } = await searchParams;
  const requestedStoreId = (Array.isArray(storeId) ? storeId[0] : storeId) || undefined;
  const entry = await readWorkspaceEntry("/dashboard", (ctx) =>
    dashboardEntryRouter.createCaller(ctx).dashboard.bootstrap({
      storeId: requestedStoreId,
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
