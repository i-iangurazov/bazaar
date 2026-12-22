"use client";

import { appRoutes } from "@/lib/appRoutes";
import { getMobilePageTitle } from "@/lib/mobile-page-title";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";

import { GuidanceOverlay } from "@/components/guidance/guidance-overlay";
import { BaamAssistantProvider } from "@/components/baam-assistant-context";
import { BaamLauncher } from "@/components/baam-launcher";
import { DisplayScaleProvider } from "@/components/display-scale";
import { GuidanceProvider } from "@/components/guidance/guidance-provider";
import { PageTipsButton } from "@/components/guidance/page-tips-button";
import { LanguageSwitcher } from "@/components/language-switcher";
import {
  MobileAppShell,
  MobilePageContainer,
  type MobileShellNavEntry,
  type MobileShellNavItem,
} from "@/components/mobile-app-shell";
import { PwaInstallButton } from "@/components/pwa-install-button";
import { SignOutButton } from "@/components/signout-button";
import { ScanInput } from "@/components/ScanInput";
import { GlobalPhotoSearch } from "@/components/products/global-photo-search";
import type { CommandPalette as CommandPaletteComponent } from "@/components/command-palette";
import { Button } from "@/components/ui/button";
import { Modal, ModalFooter } from "@/components/ui/modal";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/toast";
import {
  CirclePlusIcon,
  DashboardIcon,
  InventoryIcon,
  InventoryOverviewIcon,
  ProductMovementIcon,
  StockCountsIcon,
  OrdersIcon,
  PosIcon,
  CustomerDatabaseIcon,
  SalesOrdersIcon,
  PurchaseOrdersIcon,
  SuppliersIcon,
  ProductsIcon,
  StoresIcon,
  StoreGroupsIcon,
  UnitsIcon,
  UsersIcon,
  OnboardingIcon,
  HelpIcon,
  SupportIcon,
  MetricsIcon,
  BaamIcon,
  SettingsIcon,
  ReportsIcon,
  DiagnosticsIcon,
  PlatformIcon,
  JobsIcon,
  BillingIcon,
  WhatsNewIcon,
  LoyaltyIcon,
  PrintIcon,
  ReceiveIcon,
  TransferIcon,
  WriteOffIcon,
  AdjustIcon,
  UploadIcon,
  IntegrationsIcon,
  UserIcon,
  ChevronDownIcon,
  TagIcon,
  PriceIcon,
  GridViewIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { baamCopy } from "@/lib/baam/copy";
import { normalizeLocale } from "@/lib/locales";
import { translateError } from "@/lib/translateError";
import {
  canCreateProductForRole,
  hasPermission,
  type AppPermission,
  type RoleAccess,
} from "@/lib/roleAccess";
import { trpc } from "@/lib/trpc";
import { writeListUrl } from "@/lib/list-url-state";
import { getNativePlatform } from "@/lib/native/platform";
import { useIOSRouteMotion } from "@/lib/native/use-ios-route-motion";
import { productsMobileEntryHref } from "@/lib/products-mobile-entry";
import { parseProductsTableState, productListFields, productsTableStoragePrefix } from "@/lib/products-table-state";
import { buildScopedStorageKey } from "@/lib/useScopedLocalStorageState";
import type { GuidanceRole } from "@/lib/guidance";
import type { ScanResolvedResult } from "@/lib/scanning/scanRouter";

type NavItem = {
  key: string;
  href?: string;
  icon: ComponentType<{ className?: string }>;
  exact?: boolean;
  adminOnly?: boolean;
  managerOnly?: boolean;
  platformOwnerOnly?: boolean;
  orgOwnerOnly?: boolean;
  requiredPermission?: AppPermission;
  children?: NavItem[];
};

type NavGroupId = "core" | "operations" | "insights" | "admin" | "help";

type NavGroup = {
  id: NavGroupId;
  labelKey: string;
  items: NavItem[];
  adminOnly?: boolean;
  managerOnly?: boolean;
  platformOwnerOnly?: boolean;
  orgOwnerOnly?: boolean;
  requiredPermission?: AppPermission;
};

function BaamDrawerLoading() {
  const locale = useLocale();
  return <p className="p-6 text-sm text-muted-foreground" role="status">{baamCopy(locale, "loading")}</p>;
}

const BaamDrawerAssistant = dynamic(
  () => import("@/components/baam-assistant").then((module) => module.BaamAssistant),
  { ssr: false, loading: BaamDrawerLoading },
);

const defaultGroupState: Record<NavGroupId, boolean> = {
  core: true,
  operations: false,
  insights: false,
  admin: false,
  help: false,
};

type AppShellProps = {
  children: ReactNode;
  user: {
    id?: string;
    name?: string | null;
    email?: string | null;
    role: string;
    organizationId?: string | null;
    isPlatformOwner?: boolean;
    isOrgOwner?: boolean;
    canTransferStock?: boolean;
    permissions?: readonly AppPermission[] | ReadonlySet<AppPermission>;
    emailVerified?: boolean;
  };
  impersonation?: {
    targetName?: string | null;
    targetEmail?: string | null;
    expiresAt: string;
  } | null;
};

const stripLocaleFromPath = (pathname: string) => {
  const segments = pathname.split("/");
  const maybeLocale = normalizeLocale(segments[1]);
  if (maybeLocale) {
    const rest = `/${segments.slice(2).join("/")}`;
    return rest === "/" ? "/" : rest.replace(/\/$/, "");
  }
  return pathname;
};

export const AppShell = ({ children, user, impersonation }: AppShellProps) => {
  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");
  const tBreadcrumbs = useTranslations("breadcrumbs");
  const tScanner = useTranslations("scannerTest");
  const tHeader = useTranslations("appHeader");
  const tCommand = useTranslations("commandPalette");
  const tWorkspace = useTranslations("workspace");
  const tErrors = useTranslations("errors");
  const tSupport = useTranslations("adminSupport");
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const normalizedPath = stripLocaleFromPath(pathname);
  const routeMotionRef = useIOSRouteMotion(normalizedPath);
  const productsStorageKey = buildScopedStorageKey({
    prefix: productsTableStoragePrefix,
    userId: user.id,
    organizationId: user.organizationId,
  });
  const [productsLink, setProductsLink] = useState<{ key: string; href: string }>();
  useLayoutEffect(() => {
    if (!productsStorageKey || getNativePlatform() !== "web") return;
    try {
      const stored = window.localStorage.getItem(productsStorageKey);
      const state = stored ? parseProductsTableState(stored) : null;
      setProductsLink(state ? {
        key: productsStorageKey,
        href: `${appRoutes.products}?${writeListUrl(new URLSearchParams(), state, productListFields)}`,
      } : undefined);
    } catch {
      setProductsLink(undefined);
    }
  }, [normalizedPath, productsStorageKey]);
  const mobileProductsHref = productsLink && productsLink.key === productsStorageKey
    ? productsLink.href
    : productsStorageKey ? productsMobileEntryHref : appRoutes.products;
  const mobileRouteHasOwnInput =
    normalizedPath === "/products" || normalizedPath === "/sales/orders" || normalizedPath === "/baam";
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [CommandPalette, setCommandPalette] = useState<typeof CommandPaletteComponent | null>(null);
  const [customizeNavOpen, setCustomizeNavOpen] = useState(false);
  const [verificationResent, setVerificationResent] = useState(false);
  const [groupState, setGroupState] = useState<Record<NavGroupId, boolean>>(defaultGroupState);
  const [hiddenNavItemKeys, setHiddenNavItemKeys] = useState<string[]>([]);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [desktopNavSelection, setDesktopNavSelection] = useState<{
    path: string;
    groupId: NavGroupId;
  } | null>(null);
  const { toast } = useToast();
  const openCommandPalette = useCallback(async () => {
    if (commandPaletteOpen) return;
    setCommandPaletteOpen(true);
    if (CommandPalette) return;
    try {
      const { CommandPalette: LoadedCommandPalette } = await import("@/components/command-palette");
      setCommandPalette(() => LoadedCommandPalette);
    } catch {
      setCommandPaletteOpen(false);
      toast({ variant: "error", description: tErrors("genericMessage") });
    }
  }, [commandPaletteOpen, CommandPalette, toast, tErrors]);

  useEffect(() => {
    if (normalizedPath === "/pos/sell") return;
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        void openCommandPalette();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [normalizedPath, openCommandPalette]);

  const profileQuery = trpc.userSettings.getMyProfile.useQuery(undefined, {
    enabled: Boolean(user.organizationId),
  });
  const resendVerificationMutation = trpc.publicAuth.resendVerification.useMutation({
    onSuccess: () => {
      setVerificationResent(true);
      toast({ variant: "success", description: tNav("emailVerificationSent") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const isOrgOwner = Boolean(profileQuery.data?.isOrgOwner ?? user.isOrgOwner);
  const emailVerified = profileQuery.data
    ? Boolean(profileQuery.data.emailVerifiedAt)
    : user.emailVerified !== false;
  const showEmailVerificationNotice = Boolean(user.email && !emailVerified && !impersonation);
  const access: RoleAccess = useMemo(
    () => ({
      role: user.role,
      isPlatformOwner: Boolean(user.isPlatformOwner),
      isOrgOwner,
      canTransferStock: Boolean(user.canTransferStock),
      permissions: user.permissions,
    }),
    [isOrgOwner, user.canTransferStock, user.isPlatformOwner, user.permissions, user.role],
  );
  const storageKey = useMemo(
    () =>
      `nav-groups:${user.organizationId ?? "org"}:${user.role}:${user.email ?? user.name ?? "user"}`,
    [user.organizationId, user.role, user.email, user.name],
  );
  const hiddenNavStorageKey = useMemo(
    () =>
      `nav-hidden:${user.organizationId ?? "org"}:${user.role}:${user.email ?? user.name ?? "user"}`,
    [user.organizationId, user.role, user.email, user.name],
  );
  const hiddenNavItemSet = useMemo(() => new Set(hiddenNavItemKeys), [hiddenNavItemKeys]);
  const guidanceRole: GuidanceRole =
    user.role === "ADMIN" || user.role === "MANAGER" || user.role === "STAFF" ? user.role : "STAFF";

  const navGroups = useMemo<NavGroup[]>(
    () => [
      {
        id: "core",
        labelKey: "groups.core",
        items: [
          {
            key: "dashboard",
            href: "/dashboard",
            icon: DashboardIcon,
            requiredPermission: "viewDashboard",
          },
          { key: "pos", href: appRoutes.pos, icon: PosIcon, requiredPermission: "usePos" },
          {
            key: "products",
            href: appRoutes.products,
            icon: ProductsIcon,
            requiredPermission: "viewProducts",
          },
          {
            key: "inventory",
            icon: InventoryIcon,
            children: [
              {
                key: "inventoryOverview",
                href: appRoutes.inventory,
                icon: InventoryOverviewIcon,
                exact: true,
                requiredPermission: "viewInventory",
              },
              {
                key: "productMovements",
                href: appRoutes.movements,
                icon: ProductMovementIcon,
                requiredPermission: "viewInventory",
              },
              {
                key: "stockReceiving",
                href: appRoutes.receiving,
                icon: ReceiveIcon,
                requiredPermission: "viewInventory",
              },
              {
                key: "stockTransfer",
                href: appRoutes.transfers,
                icon: TransferIcon,
                requiredPermission: "viewInventory",
              },
              {
                key: "stockWriteOff",
                href: appRoutes.writeOffs,
                icon: WriteOffIcon,
                requiredPermission: "viewInventory",
              },
              {
                key: "stockCounts",
                href: appRoutes.counts,
                icon: StockCountsIcon,
                requiredPermission: "viewInventory",
              },
            ],
          },
          {
            key: "orders",
            icon: OrdersIcon,
            children: [
              {
                key: "salesOrders",
                href: "/sales/orders",
                icon: SalesOrdersIcon,
                requiredPermission: "viewSales",
              },
              {
                key: "purchaseOrders",
                href: appRoutes.purchaseOrders,
                icon: PurchaseOrdersIcon,
                requiredPermission: "viewPurchaseOrders",
              },
            ],
          },
          {
            key: "customers",
            href: appRoutes.customers,
            icon: CustomerDatabaseIcon,
            requiredPermission: "manageCustomers",
          },
          {
            key: "suppliers",
            href: appRoutes.suppliers,
            icon: SuppliersIcon,
            requiredPermission: "viewSuppliers",
          },
          {
            key: "stores",
            href: appRoutes.stores,
            icon: StoresIcon,
            requiredPermission: "viewStores",
          },
        ],
      },
      {
        id: "operations",
        labelKey: "groups.operations",
        items: [
          {
            key: "integrations",
            href: "/operations/integrations",
            icon: IntegrationsIcon,
            requiredPermission: "manageIntegrations",
          },
          {
            key: "imports",
            href: "/settings/import",
            icon: UploadIcon,
            requiredPermission: "manageImports",
          },
          {
            key: "onboarding",
            href: "/onboarding",
            icon: OnboardingIcon,
            adminOnly: true,
            requiredPermission: "manageSettings",
          },
        ],
      },
      {
        id: "insights",
        labelKey: "groups.insights",
        items: [
          {
            key: "baam",
            href: appRoutes.baam,
            icon: BaamIcon,
            managerOnly: true,
            requiredPermission: "viewReports",
          },
          {
            key: "reports",
            href: "/reports",
            icon: ReportsIcon,
            managerOnly: true,
            requiredPermission: "viewReports",
          },
          {
            key: "adminMetrics",
            href: "/admin/metrics",
            icon: MetricsIcon,
            adminOnly: true,
            requiredPermission: "viewSystem",
          },
        ],
      },
      {
        id: "admin",
        labelKey: "groups.admin",
        items: [
          {
            key: "users",
            href: appRoutes.users,
            icon: UsersIcon,
            adminOnly: true,
            requiredPermission: "manageUsers",
          },
          {
            key: "printing",
            href: "/settings/printing",
            icon: PrintIcon,
            requiredPermission: "managePrinting",
          },
          {
            key: "priceLists", href: "/settings/price-lists", icon: PriceIcon,
            adminOnly: true, requiredPermission: "manageSettings",
          },
          {
            key: "storeGroups",
            href: "/settings/store-groups",
            icon: StoreGroupsIcon,
            adminOnly: true,
            requiredPermission: "manageSettings",
          },
          {
            key: "loyalty",
            href: "/settings/loyalty",
            icon: LoyaltyIcon,
            adminOnly: true,
            requiredPermission: "manageSettings",
          },
          {
            key: "attributes",
            href: "/settings/attributes",
            icon: AdjustIcon,
            requiredPermission: "manageProducts",
          },
          {
            key: "categories",
            href: "/settings/categories",
            icon: TagIcon,
            adminOnly: true,
            requiredPermission: "manageProducts",
          },
          {
            key: "units",
            href: "/settings/units",
            icon: UnitsIcon,
            requiredPermission: "manageProducts",
          },
          {
            key: "adminJobs",
            href: "/admin/jobs",
            icon: JobsIcon,
            adminOnly: true,
            requiredPermission: "viewSystem",
          },
          {
            key: "billing",
            href: "/billing",
            icon: BillingIcon,
            adminOnly: true,
            requiredPermission: "manageBilling",
          },
          {
            key: "platformOwner",
            href: "/platform",
            icon: PlatformIcon,
            adminOnly: true,
            platformOwnerOnly: true,
            requiredPermission: "viewPlatform",
          },
        ],
      },
      {
        id: "help",
        labelKey: "groups.help",
        items: [
          {
            key: "adminSupport",
            href: "/admin/support",
            icon: SupportIcon,
            adminOnly: true,
            requiredPermission: "viewSupport",
          },
          { key: "help", href: "/help", icon: HelpIcon, requiredPermission: "viewHelp" },
          {
            key: "diagnostics",
            href: "/settings/diagnostics",
            icon: DiagnosticsIcon,
            orgOwnerOnly: true,
            requiredPermission: "viewDiagnostics",
          },
          {
            key: "whatsNew",
            href: "/settings/whats-new",
            icon: WhatsNewIcon,
            adminOnly: true,
            requiredPermission: "manageSettings",
          },
        ],
      },
    ],
    [],
  );

  const roleLabel =
    user.role === "ADMIN"
      ? tCommon("roles.admin")
      : user.role === "MANAGER"
        ? tCommon("roles.manager")
        : user.role === "CASHIER"
          ? tCommon("roles.cashier")
          : tCommon("roles.staff");

  const displayName = user.name ?? user.email ?? tCommon("userFallback");

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<Record<NavGroupId, boolean>>;
        setGroupState((prev) => ({ ...prev, ...parsed }));
      }
    } catch {
      // ignore storage errors
    }
  }, [storageKey]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    try {
      const stored = window.localStorage.getItem(hiddenNavStorageKey);
      setHiddenNavItemKeys(stored ? (JSON.parse(stored) as string[]) : []);
    } catch {
      setHiddenNavItemKeys([]);
    }
  }, [hiddenNavStorageKey]);

  const exitImpersonation = async () => {
    try {
      await fetch("/api/impersonation", { method: "DELETE" });
      toast({ variant: "success", description: tSupport("impersonationEnded") });
      router.push("/dashboard");
      router.refresh();
    } catch (error) {
      toast({ variant: "error", description: tErrors("unexpectedError") });
    }
  };

  const canCreateProduct = canCreateProductForRole(access);
  const handleScanResolved = async (result: ScanResolvedResult) => {
    if (result.kind === "exact") {
      router.push(`/products/${result.item.id}`);
      return true;
    }
    if (result.kind === "notFound") {
      toast({
        variant: "info",
        description: tHeader("barcodeNotFound", { value: result.input }),
        ...(canCreateProduct
          ? {
              actionLabel: tHeader("createWithBarcode"),
              actionHref: `/products/new?barcode=${encodeURIComponent(result.input)}`,
            }
          : {}),
      });
      return false;
    }
    return true;
  };

  const isItemAllowedByRole = (item: NavItem): boolean => {
    if (item.adminOnly && user.role !== "ADMIN") {
      return false;
    }
    if (item.managerOnly && user.role !== "ADMIN" && user.role !== "MANAGER") {
      return false;
    }
    if (item.platformOwnerOnly && !user.isPlatformOwner) {
      return false;
    }
    if (item.orgOwnerOnly && !isOrgOwner) {
      return false;
    }
    if (!hasPermission(access, item.requiredPermission)) {
      return false;
    }
    if (item.children?.length) {
      return item.children.some((child) => isItemAllowedByRole(child));
    }
    if (!item.href) {
      return false;
    }
    return true;
  };

  const isItemVisible = (item: NavItem): boolean => {
    if (!isItemAllowedByRole(item)) {
      return false;
    }
    if (item.children?.length) {
      return item.children.some((child) => isItemVisible(child));
    }
    return !hiddenNavItemSet.has(item.key);
  };

  const isGroupAllowedByRole = (group: NavGroup) => {
    if (group.adminOnly && user.role !== "ADMIN") {
      return false;
    }
    if (group.managerOnly && user.role !== "ADMIN" && user.role !== "MANAGER") {
      return false;
    }
    if (group.platformOwnerOnly && !user.isPlatformOwner) {
      return false;
    }
    if (group.orgOwnerOnly && !isOrgOwner) {
      return false;
    }
    if (!hasPermission(access, group.requiredPermission)) {
      return false;
    }
    return group.items.some((item) => isItemAllowedByRole(item));
  };

  const isItemActive = (item: NavItem): boolean => {
    if (item.href) {
      if (item.exact) {
        return normalizedPath === item.href;
      }
      return normalizedPath === item.href || normalizedPath.startsWith(`${item.href}/`);
    }
    if (item.children?.length) {
      return item.children.some((child) => isItemVisible(child) && isItemActive(child));
    }
    return false;
  };

  const toggleGroup = (groupId: NavGroupId) => {
    setGroupState((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      if (typeof window !== "undefined") {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      }
      return next;
    });
  };

  const setNavItemVisible = (key: string, visible: boolean) => {
    setHiddenNavItemKeys((prev) => {
      const next = visible
        ? prev.filter((itemKey) => itemKey !== key)
        : Array.from(new Set([...prev, key]));
      if (typeof window !== "undefined") {
        window.localStorage.setItem(hiddenNavStorageKey, JSON.stringify(next));
      }
      return next;
    });
  };

  const resetNavCustomization = () => {
    setHiddenNavItemKeys([]);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(hiddenNavStorageKey);
    }
  };

  const collectCustomizableItems = (items: NavItem[]): NavItem[] =>
    items.flatMap((item) => {
      if (item.children?.length) {
        return collectCustomizableItems(item.children);
      }
      return isItemAllowedByRole(item) ? [item] : [];
    });

  const customizableNavGroups = navGroups
    .filter((group) => isGroupAllowedByRole(group))
    .map((group) => ({
      id: group.id,
      labelKey: group.labelKey,
      items: collectCustomizableItems(group.items),
    }))
    .filter((group) => group.items.length > 0);

  const desktopNavGroups = navGroups.filter(
    (group) => isGroupAllowedByRole(group) && group.items.some((item) => isItemVisible(item)),
  );
  const selectedDesktopGroup =
    (desktopNavSelection?.path === normalizedPath
      ? desktopNavGroups.find((group) => group.id === desktopNavSelection.groupId)
      : undefined) ??
    desktopNavGroups.find((group) => group.items.some((item) => isItemActive(item))) ??
    desktopNavGroups[0];
  const navGroupIcons: Record<NavGroupId, ComponentType<{ className?: string }>> = {
    core: GridViewIcon,
    operations: IntegrationsIcon,
    insights: ReportsIcon,
    admin: SettingsIcon,
    help: HelpIcon,
  };

  const renderNavGroups = (onNavigate?: () => void, selectedGroupId?: NavGroupId) =>
    navGroups
      .filter(
        (group) =>
          (!selectedGroupId || group.id === selectedGroupId) &&
          isGroupAllowedByRole(group) &&
          group.items.some((item) => isItemVisible(item)),
      )
      .map((group) => {
        const visibleItems = group.items.filter((item) => isItemVisible(item));
        if (!visibleItems.length) {
          return null;
        }
        const isOpen = Boolean(selectedGroupId) || groupState[group.id];
        const groupLabel = tNav(group.labelKey);
        return (
          <SidebarGroup key={group.id}>
            {selectedGroupId ? (
              <SidebarGroupLabel>{groupLabel}</SidebarGroupLabel>
            ) : (
              <SidebarGroupLabel asChild>
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  className="flex w-full items-center justify-between rounded-lg transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  aria-expanded={isOpen}
                  aria-label={tNav("groupToggle", { group: groupLabel })}
                >
                  <span>{groupLabel}</span>
                  <ChevronDownIcon
                    className={cn(
                      "h-4 w-4 transition-transform",
                      isOpen ? "rotate-180" : "rotate-0",
                    )}
                    aria-hidden
                  />
                </button>
              </SidebarGroupLabel>
            )}
            {isOpen ? (
              <SidebarGroupContent>
                <SidebarMenu>
                  {visibleItems.map((item) => {
                    const isActive = isItemActive(item);
                    const visibleChildren =
                      item.children?.filter((child) => isItemVisible(child)) ?? [];
                    if (visibleChildren.length) {
                      return (
                        <SidebarMenuItem key={item.key}>
                          <SidebarMenuButton
                            type="button"
                            isActive={isActive}
                            className={cn(!isActive && "text-sidebar-foreground/70")}
                          >
                            <item.icon aria-hidden />
                            <span>{tNav(item.key)}</span>
                          </SidebarMenuButton>
                          <SidebarMenu className="ml-4 mt-0.5 pl-2 group-data-[state=collapsed]/sidebar-wrapper:hidden">
                            {visibleChildren.map((child) => {
                              const isChildActive = isItemActive(child);
                              return (
                                <SidebarMenuItem key={child.key}>
                                  <SidebarMenuButton asChild isActive={isChildActive}>
                                    <Link
                                      href={child.href ?? "/"}
                                      prefetch={false}
                                      onClick={onNavigate}
                                      data-tour={`nav-${child.key}`}
                                      className="min-h-8 rounded-[var(--radius)] text-sm [&>svg]:h-4 [&>svg]:w-4"
                                    >
                                      <child.icon aria-hidden />
                                      <span>{tNav(child.key)}</span>
                                    </Link>
                                  </SidebarMenuButton>
                                </SidebarMenuItem>
                              );
                            })}
                          </SidebarMenu>
                        </SidebarMenuItem>
                      );
                    }
                    if (!item.href) {
                      return null;
                    }
                    return (
                      <SidebarMenuItem key={item.key}>
                        <SidebarMenuButton asChild isActive={isActive}>
                          <Link
                            href={item.href}
                            prefetch={false}
                            onClick={onNavigate}
                            data-tour={`nav-${item.key}`}
                          >
                            <item.icon aria-hidden />
                            <span>{tNav(item.key)}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            ) : null}
          </SidebarGroup>
        );
      });

  const renderCustomizeNavButton = (onClick?: () => void) => (
    <Button
      type="button"
      variant="ghost"
      className="mt-0 h-9 w-full justify-start rounded-lg border border-transparent bg-transparent px-2 text-xs font-semibold text-sidebar-foreground/70 shadow-none hover:border-sidebar-primary/20 hover:bg-sidebar-primary/10 hover:text-sidebar-primary group-data-[state=collapsed]/sidebar-wrapper:mx-auto group-data-[state=collapsed]/sidebar-wrapper:h-10 group-data-[state=collapsed]/sidebar-wrapper:w-10 group-data-[state=collapsed]/sidebar-wrapper:justify-center group-data-[state=collapsed]/sidebar-wrapper:px-0"
      onClick={() => {
        onClick?.();
        setCustomizeNavOpen(true);
      }}
    >
      <SettingsIcon className="h-4 w-4" aria-hidden />
      <span className="group-data-[state=collapsed]/sidebar-wrapper:sr-only">
        {tNav("customize")}
      </span>
    </Button>
  );

  const handleResendVerification = () => {
    if (!user.email) {
      return;
    }
    setVerificationResent(false);
    resendVerificationMutation.mutate({ email: user.email });
  };

  const renderEmailVerificationNotice = () => {
    if (!showEmailVerificationNotice) {
      return null;
    }

    return (
      <div className="mt-3 border border-warning/40 bg-warning/10 px-3 py-3 text-xs text-foreground group-data-[state=collapsed]/sidebar-wrapper:hidden">
        <p className="font-semibold text-foreground">{tNav("emailUnverifiedTitle")}</p>
        <p className="mt-1 leading-relaxed text-muted-foreground">
          {tNav("emailUnverifiedDescription")}
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-3 h-8 rounded-md px-2 text-xs"
          onClick={handleResendVerification}
          disabled={resendVerificationMutation.isLoading || verificationResent}
        >
          {resendVerificationMutation.isLoading
            ? tNav("emailVerificationSending")
            : verificationResent
              ? tNav("emailVerificationSent")
              : tNav("emailVerificationResend")}
        </Button>
      </div>
    );
  };

  const renderProfileShortcut = (onNavigate?: () => void) => (
    <Link
      href="/settings/profile"
      prefetch={false}
      onClick={onNavigate}
      aria-label={tNav("profile")}
      className="group flex min-h-11 w-full items-center justify-between rounded-[var(--radius)] border border-transparent bg-transparent px-2 py-1.5 text-left no-underline transition hover:border-sidebar-primary/20 hover:bg-sidebar-accent/75 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar group-data-[state=collapsed]/sidebar-wrapper:mx-auto group-data-[state=collapsed]/sidebar-wrapper:h-10 group-data-[state=collapsed]/sidebar-wrapper:min-h-10 group-data-[state=collapsed]/sidebar-wrapper:w-10 group-data-[state=collapsed]/sidebar-wrapper:justify-center group-data-[state=collapsed]/sidebar-wrapper:px-0 group-data-[state=collapsed]/sidebar-wrapper:py-0"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sidebar-border bg-sidebar-accent text-sidebar-primary transition group-hover:bg-sidebar-accent group-data-[state=collapsed]/sidebar-wrapper:border-transparent group-data-[state=collapsed]/sidebar-wrapper:bg-transparent group-data-[state=collapsed]/sidebar-wrapper:text-sidebar-foreground/75">
          <UserIcon className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 group-data-[state=collapsed]/sidebar-wrapper:sr-only">
          <span className="block truncate text-sm font-medium text-sidebar-foreground">
            {displayName}
          </span>
          <span className="block truncate text-xs text-sidebar-foreground/60">{roleLabel}</span>
        </span>
      </div>
      <ChevronDownIcon
        className="-rotate-90 text-sidebar-foreground/45 transition group-hover:text-sidebar-foreground/75 group-data-[state=collapsed]/sidebar-wrapper:hidden"
        aria-hidden
      />
    </Link>
  );

  const mobileBottomTabs = [
    ["dashboard", tBreadcrumbs("home")],
    ["pos", tNav("pos")],
    ["products", tNav("products")],
    ["salesOrders", tNav("sales"), "/sales"],
  ] as const;

  const allowedNavItems = customizableNavGroups.flatMap((group) => group.items);
  const mobileBottomItems = mobileBottomTabs.flatMap(([key, label, activePath]) => {
    const item = allowedNavItems.find((item) => item.key === key);
    if (!item?.href) return [];
    return [{
      key,
      label,
      href: key === "products" ? mobileProductsHref : item.href,
      productsEntryKey: key === "products" ? productsStorageKey ?? undefined : undefined,
      icon: item.icon,
      active: activePath
        ? normalizedPath === activePath || normalizedPath.startsWith(`${activePath}/`)
        : isItemActive(item),
    }];
  });
  const toMobileMoreEntry = (item: NavItem): MobileShellNavEntry[] => {
    if (!isItemVisible(item)) return [];

    const entry = { key: item.key, label: tNav(item.key), icon: item.icon };
    if (item.children?.length) {
      const children = item.children.flatMap(toMobileMoreEntry);
      return children.length ? [{ ...entry, children, active: children.some((child) => child.active) }] : [];
    }
    return item.href ? [{
      ...entry,
      href: item.key === "products" ? mobileProductsHref : item.href,
      productsEntryKey: item.key === "products" ? productsStorageKey ?? undefined : undefined,
      active: isItemActive(item),
    }] : [];
  };

  const mobileMoreSections = desktopNavGroups.flatMap((group) => {
    const children = group.items.flatMap(toMobileMoreEntry);
    if (group.id === "admin") {
      children.sort((first, second) => Number(second.key === "billing") - Number(first.key === "billing"));
    }
    return children.length ? [{
      key: group.id,
      label: tNav(group.labelKey),
      icon: navGroupIcons[group.id],
      active: children.some((child) => child.active),
      children,
    }] : [];
  });
  const mobileProfileItem: MobileShellNavItem | undefined = hasPermission(access, "viewProfile")
    ? {
        key: "profile",
        label: tNav("profile"),
        href: "/settings/profile",
        icon: UserIcon,
        active: normalizedPath === "/settings/profile",
      }
    : undefined;

  const mobilePageTitle = useMemo(() => getMobilePageTitle(normalizedPath, {
    nav: tNav,
    breadcrumbs: tBreadcrumbs,
    scanner: tScanner,
  }), [normalizedPath, tBreadcrumbs, tNav, tScanner]);

  // Store scope belongs to the current page; the first accessible store is not its selection.
  const mobileStoreName = null;

  return (
    <GuidanceProvider role={guidanceRole}>
      <BaamAssistantProvider>
        <DisplayScaleProvider enabled={!normalizedPath.startsWith("/printing/")}>
        {normalizedPath === "/pos/sell" ? (
          <div data-bazaar-app data-native-pos-shell className="min-h-screen bg-background">
            {impersonation ? (
              <div className="sticky top-0 z-50 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
                  <span>
                    {tSupport("impersonationActive", {
                      user:
                        impersonation.targetName ??
                        impersonation.targetEmail ??
                        tCommon("userFallback"),
                    })}
                  </span>
                  <Button type="button" variant="secondary" size="sm" onClick={exitImpersonation}>
                    {tSupport("exitImpersonation")}
                  </Button>
                </div>
              </div>
            ) : null}
            <main id="workspace-content" tabIndex={-1} ref={routeMotionRef}>
              {children}
            </main>
          </div>
        ) : (
          <div data-bazaar-app className="min-h-screen bg-background">
            <a
              href="#workspace-content"
              className="sr-only fixed left-4 top-4 z-[1500] rounded-md bg-card px-4 py-3 text-primary shadow-md focus:not-sr-only"
            >
              {tWorkspace("skipToContent")}
            </a>
            {impersonation ? (
              <div className="sticky top-0 z-50 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
                  <span>
                    {tSupport("impersonationActive", {
                      user:
                        impersonation.targetName ??
                        impersonation.targetEmail ??
                        tCommon("userFallback"),
                    })}
                  </span>
                  <Button type="button" variant="secondary" size="sm" onClick={exitImpersonation}>
                    {tSupport("exitImpersonation")}
                  </Button>
                </div>
              </div>
            ) : null}
            <MobileAppShell
              search={mobileRouteHasOwnInput ? undefined : <>
                <div className="min-w-0 flex-1"><ScanInput context="global" placeholder={tHeader("scanPlaceholder")}
                  ariaLabel={tHeader("scanLabel")} supportsTabSubmit enableProductSearch portalDropdown onResolved={handleScanResolved} /></div>
                <GlobalPhotoSearch key={`${user.organizationId}:${user.email}:${normalizedPath}`} identityKey={`${user.organizationId}:${user.email}`} canViewProducts={hasPermission(access, "viewProducts")} />
              </>}
              showAssistant={hasPermission(access, "viewReports")}
              pageTitle={mobilePageTitle}
              storeName={mobileStoreName}
              bottomItems={mobileBottomItems}
              moreSections={mobileMoreSections}
              profileItem={mobileProfileItem}
              moreLabel={tNav("more")}
              profileLabel={tNav("profile")}
              closeLabel={tCommon("closeMenu")}
              navigationLabel={tNav("mobileNavigation")}
            />
            <SidebarProvider
              open={desktopSidebarOpen}
              onOpenChange={setDesktopSidebarOpen}
              className="min-h-screen"
            >
              <nav
                data-module-dock
                aria-label={tNav("modules")}
                className="sticky top-0 hidden h-screen w-[57px] shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-sidebar pb-3 pt-2 md:flex"
              >
                <div className="mb-2 h-8 w-8 shrink-0">
                  {!desktopSidebarOpen ? (
                    <Link
                      href="/dashboard"
                      prefetch={false}
                      aria-label={tNav("brand")}
                      data-bazaar-brand="dock"
                      className="flex h-8 w-8 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Image src="/brand/icon.png" alt="" width={32} height={32} />
                    </Link>
                  ) : null}
                </div>
                {desktopNavGroups.map((group) => {
                  const Icon = navGroupIcons[group.id];
                  const selected = selectedDesktopGroup?.id === group.id;
                  return (
                    <Tooltip key={group.id}>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={tNav(group.labelKey)}
                          aria-pressed={selected}
                          aria-controls="desktop-module-navigation"
                          onClick={() => {
                            setDesktopNavSelection({ path: normalizedPath, groupId: group.id });
                            setDesktopSidebarOpen(true);
                          }}
                          className={cn(
                            "h-[34px] w-[34px] rounded-md",
                            selected &&
                              "bg-sidebar-accent text-sidebar-primary hover:text-sidebar-primary",
                          )}
                        >
                          <Icon className="h-[22px] w-[22px]" aria-hidden />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="right">{tNav(group.labelKey)}</TooltipContent>
                    </Tooltip>
                  );
                })}
              </nav>
              <Sidebar
                className="md:sticky md:top-0 md:h-screen"
                id="desktop-sidebar"
                collapsible="offcanvas"
              >
                <SidebarHeader className="space-y-3 p-3 group-data-[state=collapsed]/sidebar-wrapper:space-y-2 group-data-[state=collapsed]/sidebar-wrapper:px-2.5">
                  <Link
                    href="/dashboard"
                    prefetch={false}
                    data-bazaar-brand="sidebar"
                    className="flex min-h-10 items-center rounded-lg no-underline hover:no-underline group-data-[state=collapsed]/sidebar-wrapper:justify-center"
                    aria-label={tNav("brand")}
                  >
                    <Image
                      src="/brand/logo.png"
                      alt=""
                      width={724}
                      height={181}
                      sizes="112px"
                      className="h-auto w-[112px] max-w-full group-data-[state=collapsed]/sidebar-wrapper:hidden"
                    />
                    <span className="hidden h-10 w-10 items-center justify-center rounded-lg group-data-[state=collapsed]/sidebar-wrapper:inline-flex">
                      <Image
                        src="/brand/icon.png"
                        alt=""
                        width={96}
                        height={96}
                        sizes="32px"
                        className="h-8 w-8"
                      />
                    </span>
                  </Link>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-busy={(commandPaletteOpen && !CommandPalette) || undefined}
                    onClick={() => { void openCommandPalette(); }}
                    size="default"
                    className="h-9 w-full justify-start rounded-[var(--radius)] border border-sidebar-border bg-card text-sidebar-foreground shadow-sm hover:bg-sidebar-accent group-data-[state=collapsed]/sidebar-wrapper:mx-auto group-data-[state=collapsed]/sidebar-wrapper:w-10 group-data-[state=collapsed]/sidebar-wrapper:px-0 group-data-[state=collapsed]/sidebar-wrapper:shadow-none [&>svg]:h-4 [&>svg]:w-4"
                    aria-label={tCommand("openButton")}
                  >
                    <CirclePlusIcon className="h-5 w-5" aria-hidden />
                    <span className="group-data-[state=collapsed]/sidebar-wrapper:sr-only">
                      {tWorkspace("quickActions")}
                    </span>
                  </Button>
                </SidebarHeader>

                <SidebarContent className="scrollbar-soft p-2.5 group-data-[state=collapsed]/sidebar-wrapper:px-2">
                  <nav id="desktop-module-navigation" aria-label={tNav("brand")}>
                    {renderNavGroups(undefined, selectedDesktopGroup?.id)}
                  </nav>
                </SidebarContent>

                <SidebarFooter className="p-2.5 text-sm group-data-[state=collapsed]/sidebar-wrapper:px-2.5">
                  {renderEmailVerificationNotice()}
                  <div className="rounded-[var(--radius)] border border-transparent bg-transparent p-0 shadow-none group-data-[state=collapsed]/sidebar-wrapper:border-transparent group-data-[state=collapsed]/sidebar-wrapper:bg-transparent group-data-[state=collapsed]/sidebar-wrapper:p-0 group-data-[state=collapsed]/sidebar-wrapper:shadow-none group-data-[state=collapsed]/sidebar-wrapper:ring-0">
                    {renderProfileShortcut()}
                    <div className="mt-1 flex flex-col gap-0.5 border-t border-sidebar-border pt-1 group-data-[state=collapsed]/sidebar-wrapper:border-0 group-data-[state=collapsed]/sidebar-wrapper:pt-0">
                      {renderCustomizeNavButton()}
                      <SignOutButton className="h-9 rounded-lg border border-transparent bg-transparent px-2 text-xs font-semibold text-sidebar-foreground/70 shadow-none hover:border-danger/20 hover:bg-danger/10 hover:text-danger group-data-[state=collapsed]/sidebar-wrapper:mx-auto group-data-[state=collapsed]/sidebar-wrapper:h-10 group-data-[state=collapsed]/sidebar-wrapper:w-10 group-data-[state=collapsed]/sidebar-wrapper:justify-center group-data-[state=collapsed]/sidebar-wrapper:px-0" />
                    </div>
                  </div>
                </SidebarFooter>
              </Sidebar>

              <SidebarInset className="bg-background">
                <header
                  data-app-header
                  className="sticky top-0 z-40 hidden min-h-14 min-w-0 items-center justify-between gap-3 border-b border-border bg-card px-5 py-2 md:flex lg:px-6"
                >
                  <div className="flex w-full min-w-0 items-center gap-2 sm:max-w-md">
                    <SidebarTrigger
                      aria-controls="desktop-sidebar"
                      aria-expanded={desktopSidebarOpen}
                      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                    />
                    <div className="relative min-w-0 flex-1">
                      <ScanInput
                        context="global"
                        dataTour="scan-input"
                        placeholder={tHeader("scanPlaceholder")}
                        ariaLabel={tHeader("scanLabel")}
                        supportsTabSubmit
                        enableProductSearch
                        portalDropdown
                        onResolved={handleScanResolved}
                      />
                    </div>
                    <GlobalPhotoSearch key={`${user.organizationId}:${user.email}:${normalizedPath}`} identityKey={`${user.organizationId}:${user.email}`} canViewProducts={hasPermission(access, "viewProducts")} />
                  </div>
                  <div className="flex shrink-0 items-center gap-2 justify-self-end">
                    {hasPermission(access, "viewReports") ? (
                      <div data-baam-desktop-slot className="h-9 w-9 shrink-0 lg:w-[6.25rem]" />
                    ) : null}
                    <PageTipsButton className="h-9 w-9" />
                    <PwaInstallButton className="h-9 w-9" />
                    <LanguageSwitcher className="h-9 p-0.5" />
                  </div>
                </header>
                <main
                  id="workspace-content"
                  tabIndex={-1}
                  className="min-w-0 flex-1 px-4 py-4 outline-none sm:px-5 lg:px-6 lg:py-5"
                >
                  <MobilePageContainer>
                    <div ref={routeMotionRef} data-app-page className="mx-auto max-w-[1500px] 2xl:max-w-[112.5rem]">{children}</div>
                  </MobilePageContainer>
                </main>
              </SidebarInset>
            </SidebarProvider>

            <Modal
              open={customizeNavOpen}
              onOpenChange={setCustomizeNavOpen}
              title={tNav("customizeTitle")}
              subtitle={tNav("customizeSubtitle")}
              className="max-w-2xl"
              usePortal
            >
              <div className="space-y-5">
                {customizableNavGroups.map((group) => (
                  <div key={group.id} className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {tNav(group.labelKey)}
                    </p>
                    <div className="divide-y divide-border border border-border">
                      {group.items.map((item) => {
                        const visible = !hiddenNavItemSet.has(item.key);
                        return (
                          <div
                            key={item.key}
                            className="flex items-center justify-between gap-3 bg-card px-3 py-3"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-foreground">
                                {tNav(item.key)}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">{item.href}</p>
                            </div>
                            <Switch
                              checked={visible}
                              onCheckedChange={(checked) => setNavItemVisible(item.key, checked)}
                              aria-label={tNav("customizeToggle", { item: tNav(item.key) })}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <ModalFooter>
                  <Button type="button" variant="ghost" onClick={resetNavCustomization}>
                    {tNav("customizeReset")}
                  </Button>
                  <Button type="button" onClick={() => setCustomizeNavOpen(false)}>
                    {tCommon("close")}
                  </Button>
                </ModalFooter>
              </div>
            </Modal>
            {CommandPalette ? <CommandPalette open={commandPaletteOpen} onOpenChange={setCommandPaletteOpen} /> : null}
            <GuidanceOverlay />
          </div>
        )}
        <BaamLauncher access={access} pathname={normalizedPath}>
          <BaamDrawerAssistant compact />
        </BaamLauncher>
        </DisplayScaleProvider>
      </BaamAssistantProvider>
    </GuidanceProvider>
  );
};
