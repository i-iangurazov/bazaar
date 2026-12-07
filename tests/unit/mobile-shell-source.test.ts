import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const appShellSource = readFileSync(join(process.cwd(), "src/components/app-shell.tsx"), "utf8");
const mobileShellSource = readFileSync(
  join(process.cwd(), "src/components/mobile-app-shell.tsx"),
  "utf8",
);
const mediaHookSource = readFileSync(join(process.cwd(), "src/hooks/useIsMobile.ts"), "utf8");
const dashboardSource = readFileSync(
  join(process.cwd(), "src/app/(app)/dashboard/dashboard-workspace.tsx"),
  "utf8",
);
const globalsSource = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

describe("mobile app shell source", () => {
  it("defines the mobile shell building blocks", () => {
    expect(mobileShellSource).toContain("export const MobileAppShell");
    expect(mobileShellSource).toContain("export const MobileTopBar");
    expect(mobileShellSource).toContain("export const MobileBottomNav");
    expect(mobileShellSource).toContain("export const MobileMoreMenu");
    expect(mobileShellSource).toContain("export const MobilePageContainer");
    expect(mobileShellSource).toContain("export const MobileQuickActionButton");
    expect(mobileShellSource).toContain("export const MobileTaskCard");
    expect(mobileShellSource).toContain("env(safe-area-inset-bottom)");
    expect(mobileShellSource).toContain("md:hidden");
  });

  it("uses the below-768px mobile breakpoint", () => {
    expect(mediaHookSource).toContain('mobileShellMediaQuery = "(max-width: 767px)"');
  });

  it("keeps More at a fixed viewport height with separate iOS scrolling", () => {
    expect(mobileShellSource).toContain("data-mobile-more-sheet");
    expect(mobileShellSource).toContain("data-mobile-more-scroll aria-label={title}");
    expect(globalsSource).toMatch(/\[data-mobile-more-sheet\]\s*\{\s*height:\s*85vh;\s*height:\s*85svh;/);
    expect(globalsSource).toMatch(/\[data-mobile-more-scroll\]\s*\{\s*-webkit-overflow-scrolling:\s*touch;\s*overflow-anchor:\s*none;/);
  });

  it("keeps desktop chrome at md and wider while routing mobile bottom tabs", () => {
    expect(appShellSource).toContain("<SidebarProvider");
    expect(appShellSource).toMatch(/<Sidebar\s+className=/);
    expect(appShellSource).toContain("md:sticky md:top-0 md:h-screen");
    expect(appShellSource).toContain("MobileAppShell");
    expect(appShellSource).toContain('href: "/dashboard"');
    expect(appShellSource).toContain("href: appRoutes.pos");
    expect(appShellSource).toContain("href: appRoutes.products");
    expect(appShellSource).toContain('href: "/sales/orders"');
    expect(appShellSource).toContain("href: appRoutes.inventory");
    expect(appShellSource).toContain('collapsible="offcanvas"');
    expect(appShellSource).toContain('requiredPermission: "usePos"');
    expect(appShellSource).toContain('requiredPermission: "viewProducts"');
    expect(appShellSource).toContain('requiredPermission: "viewSales"');
    expect(appShellSource).toContain('requiredPermission: "viewInventory"');
  });

  it("keeps the mobile header profile button rounded", () => {
    const profileButtonStart = mobileShellSource.indexOf('href="/settings/profile"');
    const profileButtonSource = mobileShellSource.slice(
      profileButtonStart,
      profileButtonStart + 500,
    );

    expect(profileButtonSource).toContain("button-focus-ring");
    expect(profileButtonSource).toContain("bazaar-mobile-header-button");
    expect(globalsSource).toContain(".bazaar-mobile-header-button");
    expect(globalsSource).toContain("h-11 w-11 rounded-[var(--radius)]");
    expect(globalsSource).toContain("focus-visible:ring-2 focus-visible:ring-ring/40");
  });

  it("keeps mobile navigation fixed above the safe area with blue active states", () => {
    const bottomNavStart = mobileShellSource.indexOf("export const MobileBottomNav");
    const bottomNavSource = mobileShellSource.slice(bottomNavStart, bottomNavStart + 1800);

    expect(bottomNavSource).toContain("fixed inset-x-0 bottom-0 z-40 border-t");
    expect(bottomNavSource).toContain(
      "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-[var(--radius)]",
    );
    expect(bottomNavSource).toContain("bg-primary/10 text-primary shadow-none");
  });

  it("shares the same actual dashboard data and scoped actions across screen sizes", () => {
    expect(dashboardSource).toContain("data-dashboard-kpi={kpi.key}");
    expect(dashboardSource).toContain("grid grid-cols-2 gap-3 lg:grid-cols-4");
    expect(dashboardSource).toContain('href: scopedHref("/inventory/receiving")');
    expect(dashboardSource).toContain('scopedHref("/inventory", { stockFilter: "lowStock" })');
    expect(dashboardSource).toContain("dashboard.bootstrap.useQuery");
    expect(dashboardSource).toContain("dashboard.activity.useQuery");
  });
});
