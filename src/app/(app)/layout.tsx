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
import { canAccessAppRoute } from "@/lib/roleAccess";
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
          select: { name: true, email: true, role: true, isOrgOwner: true, emailVerifiedAt: true },
        },
      },
    });

    if (
      session &&
      !session.revokedAt &&
      session.expiresAt > new Date() &&
      session.createdById === token.sub
    ) {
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

  const isNativeApp = /\bBazaarNative(?:Android|IOS)?\//i.test(requestHeaders.get("user-agent") ?? "");
  const enableEarlyProductsEntry = Boolean(
    token.sub && token.organizationId && !impersonationId && !isNativeApp &&
    canAccessAppRoute("/products", {
      role, isOrgOwner, isPlatformOwner: Boolean(token.isPlatformOwner),
    }),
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
          isPlatformOwner: Boolean((token as { isPlatformOwner?: boolean } | null)?.isPlatformOwner),
          isOrgOwner,
          emailVerified,
        }}
        impersonation={impersonation}
      >
        <SubscriptionAccessBanner canManage={role === "ADMIN"} />
        <SubscriptionFeatureBoundary canManage={role === "ADMIN"}>
          {children}
        </SubscriptionFeatureBoundary>
      </AppShell>
    </WorkspaceMessages>
  );
};

export default AppLayout;
