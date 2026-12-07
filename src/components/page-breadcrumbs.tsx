"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { ChevronRightIcon, HomeIcon } from "@/components/icons";
import { resolveSafeReturnTo } from "@/lib/safeReturnTo";
import { cn } from "@/lib/utils";

type Crumb = {
  label: string;
  href?: string;
};

const LOCALE_SEGMENTS = new Set(["ru", "kg", "ky"]);

const DYNAMIC_SEGMENT_PATTERNS = [
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  /^[a-z0-9]{20,}$/i,
];

const LINKABLE_SEGMENTS = new Set([
  "dashboard",
  "pos",
  "inventory",
  "products",
  "purchase-orders",
  "suppliers",
  "stores",
  "reports",
  "billing",
  "platform",
  "help",
  "onboarding",
  "orders",
  "operations",
  "integrations",
]);

const isDynamicSegment = (segment: string) =>
  DYNAMIC_SEGMENT_PATTERNS.some((pattern) => pattern.test(segment));

const segmentLabel = (
  segment: string,
  tNav: ReturnType<typeof useTranslations>,
  tBreadcrumbs: ReturnType<typeof useTranslations>,
  tPos: ReturnType<typeof useTranslations>,
  tScanner: ReturnType<typeof useTranslations>,
) => {
  switch (segment) {
    case "dev":
      return tNav("diagnostics");
    case "scanner-test":
      return tScanner("title");
    case "baam":
      return tNav("baam");
    case "dashboard":
      return tNav("dashboard");
    case "pos":
      return tNav("pos");
    case "sell":
      return tPos("entry.sell");
    case "history":
      return tPos("entry.history");
    case "shifts":
      return tPos("entry.shifts");
    case "registers":
      return tPos("entry.registers");
    case "inventory":
      return tNav("inventory");
    case "receiving":
      return tBreadcrumbs("receiving");
    case "transfers":
      return tBreadcrumbs("transfers");
    case "write-offs":
      return tBreadcrumbs("writeOffs");
    case "movements":
      return tBreadcrumbs("productMovements");
    case "counts":
      return tBreadcrumbs("counts");
    case "products":
      return tNav("products");
    case "review":
      return tBreadcrumbs("productReview");
    case "purchase-orders":
      return tNav("purchaseOrders");
    case "sales":
      return tBreadcrumbs("orders");
    case "orders":
      return tNav("salesOrders");
    case "correction":
      return tBreadcrumbs("correction");
    case "operations":
      return tNav("groups.operations");
    case "integrations":
      return tNav("integrations");
    case "bazaar-catalog":
      return tBreadcrumbs("bazaarCatalog");
    case "m-market":
      return tBreadcrumbs("mMarket");
    case "bakai-store":
      return tBreadcrumbs("bakaiStore");
    case "product-image-studio":
      return tBreadcrumbs("productImageStudio");
    case "china-image-search":
      return tBreadcrumbs("chinaImageSearch");
    case "whatsapp-ai":
      return tBreadcrumbs("whatsappAi");
    case "suppliers":
      return tNav("suppliers");
    case "stores":
      return tNav("stores");
    case "price-lists":
      return tNav("priceLists");
    case "store-groups":
      return tNav("storeGroups");
    case "loyalty":
      return tNav("loyalty");
    case "users":
      return tNav("users");
    case "settings":
      return tBreadcrumbs("settings");
    case "printing":
      return tNav("printing");
    case "attributes":
      return tNav("attributes");
    case "categories":
      return tNav("categories");
    case "units":
      return tNav("units");
    case "import":
      return tNav("imports");
    case "whats-new":
      return tNav("whatsNew");
    case "profile":
      return tNav("profile");
    case "diagnostics":
      return tNav("diagnostics");
    case "reports":
      return tNav("reports");
    case "analytics":
      return tBreadcrumbs("analytics");
    case "exports":
      return tBreadcrumbs("exports");
    case "receipts":
      return tNav("posReceipts");
    case "close":
      return tBreadcrumbs("close");
    case "billing":
      return tNav("billing");
    case "onboarding":
      return tNav("onboarding");
    case "admin":
      return tBreadcrumbs("admin");
    case "support":
      return tNav("adminSupport");
    case "jobs":
      return tNav("adminJobs");
    case "metrics":
      return tBreadcrumbs("metrics");
    case "platform":
      return tNav("platform");
    case "help":
      return tNav("help");
    case "new":
      return tBreadcrumbs("create");
    case "edit":
      return tBreadcrumbs("edit");
    case "compliance":
      return tBreadcrumbs("compliance");
    case "hardware":
      return tBreadcrumbs("hardware");
    default:
      return decodeURIComponent(segment).replace(/-/g, " ");
  }
};

export const PageBreadcrumbs = () => {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const returnTo = resolveSafeReturnTo(searchParams.get("returnTo"), "");
  const returnPath = returnTo ? new URL(returnTo, "https://local.invalid").pathname : "";
  const tNav = useTranslations("nav");
  const tBreadcrumbs = useTranslations("breadcrumbs");
  const tPos = useTranslations("pos");
  const tScanner = useTranslations("scannerTest");

  const crumbs = useMemo(() => {
    const rawSegments = pathname.split("/").filter(Boolean);
    const segments = rawSegments.filter((segment) => !LOCALE_SEGMENTS.has(segment));

    if (segments.length < 2) {
      return [] as Crumb[];
    }

    const items: Crumb[] = [{ label: tBreadcrumbs("home"), href: "/dashboard" }];
    const pathParts: string[] = [];
    let hasDynamicSegment = false;

    for (const segment of segments) {
      if (isDynamicSegment(segment)) {
        pathParts.push(segment);
        hasDynamicSegment = true;
        continue;
      }

      pathParts.push(segment);

      const label = segmentLabel(segment, tNav, tBreadcrumbs, tPos, tScanner);
      const href = LINKABLE_SEGMENTS.has(segment) ? `/${pathParts.join("/")}` : undefined;
      items.push({ label, href });
    }

    const hasExplicitAction = segments.includes("new") || segments.includes("edit");
    if (
      hasDynamicSegment &&
      !hasExplicitAction &&
      items[items.length - 1]?.label !== tBreadcrumbs("details")
    ) {
      items.push({ label: tBreadcrumbs("details") });
    }

    if (pathname.startsWith("/purchase-orders")) {
      const base: Crumb[] = [
        { label: tBreadcrumbs("home"), href: "/dashboard" },
        { label: tBreadcrumbs("orders") },
        { label: tNav("purchaseOrders"), href: "/purchase-orders" },
      ];

      const tail = items
        .slice(1)
        .filter(
          (item) => item.label !== tNav("purchaseOrders") && item.label !== tBreadcrumbs("orders"),
        );

      return [...base, ...tail];
    }

    return items;
  }, [pathname, tBreadcrumbs, tNav, tPos, tScanner]);

  if (!crumbs.length) {
    return null;
  }

  return (
    <nav
      aria-label={tBreadcrumbs("ariaLabel")}
      className="scrollbar-none -mx-1 mb-3 overflow-x-auto px-1 pb-1"
    >
      <ol className="inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground">
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1;
          return (
            <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
              {index > 0 ? (
                <ChevronRightIcon
                  className="h-3.5 w-3.5 shrink-0 text-muted-foreground/45"
                  aria-hidden
                />
              ) : null}
              {isLast || !crumb.href ? (
                <span
                  aria-current={isLast ? "page" : undefined}
                  className={cn(
                    "inline-flex h-7 max-w-[54vw] items-center truncate rounded-sm px-1 font-normal sm:max-w-[280px]",
                    isLast ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span className="truncate">{crumb.label}</span>
                </span>
              ) : (
                <Link
                  href={crumb.href === returnPath ? returnTo : crumb.href}
                  prefetch={crumb.href === "/products" ? false : undefined}
                  aria-label={index === 0 ? crumb.label : undefined}
                  className="inline-flex h-7 max-w-[44vw] items-center gap-1 rounded-sm px-1 font-normal text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:max-w-[240px]"
                >
                  {index === 0 ? <HomeIcon className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
                  <span className={cn("truncate", index === 0 ? "hidden sm:inline" : null)}>
                    {crumb.label}
                  </span>
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};
