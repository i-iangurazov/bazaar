import { cookies, headers } from "next/headers";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { appReviewDestination } from "@/server/auth/appReviewRouting";
import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { SubscriptionFeatureBoundary } from "@/components/billing/subscription-feature-boundary";
import { SubscriptionAccessBanner } from "@/components/billing/subscription-access-banner";
import { DashboardEntryMessages } from "@/components/intl/dashboard-entry-messages";
import { RouteMessages } from "@/components/intl/route-messages";
import { dashboardEntryMessagesHeader } from "@/lib/locales";
import { canAccessAppRoute, getSafeHomePath } from "@/lib/roleAccess";
import { loadEffectivePermissionSnapshot } from "@/server/services/permissions";
import { EffectivePermissionsProvider } from "@/lib/useEffectivePermissions";
import { productsMobileEntryScript } from "@/lib/products-mobile-entry-script";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const AppLayout = async ({ children }: { children: React.ReactNode }) => {
  const token = await getServerAuthToken();
  if (!token) {
    redirect("/login");
  }

  const cookieStore = await cookies();
  const impersonationId = cookieStore.get("impersonation_session")?.value ?? "";
  const requestHeaders = await headers();
  const reviewDestination = appReviewDestination(token, requestHeaders, Boolean(impersonationId));
  if (reviewDestination) {
    redirect(reviewDestination);
  }

  let role = String(token.role ?? "STAFF");
  let displayName = token.name ?? null;
  let displayEmail = token.email ?? null;
  let isOrgOwner = Boolean((token as { isOrgOwner?: boolean } | null)?.isOrgOwner);
  let effectiveUserId = token.sub ?? "";
  let emailVerified =
    typeof (token as { emailVerified?: boolean } | null)?.emailVerified === "boolean"
      ? Boolean((token as { emailVerified?: boolean } | null)?.emailVerified)
      : true;
  let impersonation: {
    targetName?: string | null;
    targetEmail?: string | null;
    expiresAt: string;
  } | null = null;

  if (impersonationId && token.role === "ADMIN") {
    const session = await prisma.impersonationSession.findUnique({
      where: { id: impersonationId },
      include: {
        targetUser: {
          select: { id: true, name: true, email: true, role: true, isOrgOwner: true, emailVerifiedAt: true },
        },
      },
    });

    if (
      session &&
      !session.revokedAt &&
      session.expiresAt > new Date() &&
      session.createdById === token.sub
    ) {
      effectiveUserId = session.targetUser.id;
      role = session.targetUser.role;
      displayName = session.targetUser.name ?? null;
      displayEmail = session.targetUser.email ?? null;
      isOrgOwner = session.targetUser.isOrgOwner;
      emailVerified = Boolean(session.targetUser.emailVerifiedAt);
      impersonation = {
        targetName: session.targetUser.name ?? null,
        targetEmail: session.targetUser.email ?? null,
        expiresAt: session.expiresAt.toISOString(),
      };
    }
  }

  let permissionSnapshot;
  try {
    permissionSnapshot = await loadEffectivePermissionSnapshot(prisma, {
      id: effectiveUserId,
      organizationId: String(token.organizationId ?? ""),
      suppressPlatformOwner: Boolean(impersonation),
    });
  } catch {
    redirect("/login");
  }
  role = permissionSnapshot.role;
  isOrgOwner = permissionSnapshot.isOrgOwner;
  const isPlatformOwner = permissionSnapshot.isPlatformOwner;
  const access = {
    role,
    isOrgOwner,
    isPlatformOwner,
    canTransferStock: permissionSnapshot.canTransferStock,
    permissions: permissionSnapshot.permissions,
  };
  const pathname = requestHeaders.get("x-pathname") ?? "";
  if (pathname && !canAccessAppRoute(pathname, access)) {
    const safeHome = getSafeHomePath(access);
    if (safeHome !== pathname) redirect(safeHome);
  }

  const isNativeApp = /\bBazaarNative(?:Android|IOS)?\//i.test(requestHeaders.get("user-agent") ?? "");
  const enableEarlyProductsEntry = Boolean(
    token.sub && token.organizationId && !impersonationId && !isNativeApp &&
    canAccessAppRoute("/products", access),
  );
  const WorkspaceMessages = !isNativeApp && !impersonationId &&
    requestHeaders.get(dashboardEntryMessagesHeader) === "1"
    ? DashboardEntryMessages
    : RouteMessages;
  return (
    <WorkspaceMessages>
      {enableEarlyProductsEntry ? <script dangerouslySetInnerHTML={{ __html: productsMobileEntryScript }} /> : null}
      <AppShell
        user={{
          id: enableEarlyProductsEntry ? token.sub : undefined,
          name: displayName,
          email: displayEmail,
          role,
          organizationId:
            (token as { organizationId?: string | null } | null)?.organizationId ?? null,
          isPlatformOwner,
          isOrgOwner,
          canTransferStock: permissionSnapshot.canTransferStock,
          permissions: [...permissionSnapshot.permissions],
          emailVerified,
        }}
        impersonation={impersonation}
      >
        <SubscriptionAccessBanner canManage={role === "ADMIN"} />
        <SubscriptionFeatureBoundary canManage={role === "ADMIN"}>
          <EffectivePermissionsProvider access={access}>{children}</EffectivePermissionsProvider>
        </SubscriptionFeatureBoundary>
      </AppShell>
    </WorkspaceMessages>
  );
};

export default AppLayout;
