"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import React, { useId, useLayoutEffect, useRef, useState, type ComponentType, type MouseEvent, type ReactNode } from "react";
import Link, { useLinkStatus } from "next/link";

import { PageTipsButton } from "@/components/guidance/page-tips-button";
import { LanguageSwitcher } from "@/components/language-switcher";
import { PwaInstallButton } from "@/components/pwa-install-button";
import { SignOutButton } from "@/components/signout-button";
import { Button } from "@/components/ui/button";
import { ChevronDownIcon, CloseIcon, MoreIcon, UserIcon } from "@/components/icons";
import { nativeHaptics } from "@/lib/native/haptics";
import { useNativePlatform } from "@/lib/native/useNativePlatform";
import { cn } from "@/lib/utils";

export type MobileShellNavItem = {
  key: string;
  label: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  active?: boolean;
  description?: string;
  productsEntryKey?: string;
};

export type MobileShellNavSection = Pick<MobileShellNavItem, "key" | "label" | "icon" | "active"> & {
  children: MobileShellNavEntry[];
};

export type MobileShellNavEntry = MobileShellNavItem | MobileShellNavSection;

type MobileAppShellProps = {
  pageTitle: string;
  storeName?: string | null;
  statusLabel?: string | null;
  bottomItems: MobileShellNavItem[];
  moreSections: MobileShellNavSection[];
  profileItem?: MobileShellNavItem;
  moreLabel: string;
  profileLabel?: string;
  closeLabel?: string;
  navigationLabel?: string;
  showTopBar?: boolean;
  showAssistant?: boolean;
  search?: ReactNode;
};

type MobileTopBarProps = {
  pageTitle: string;
  storeName?: string | null;
  statusLabel?: string | null;
  profileLabel: string;
  moreLabel: string;
  onOpenMore: () => void;
  showAssistant?: boolean;
  search?: ReactNode;
};

type MobileBottomNavProps = {
  items: MobileShellNavItem[];
  moreLabel: string;
  navigationLabel: string;
  moreActive: boolean;
  onOpenMore: () => void;
};

type MobileMoreMenuProps = {
  open: boolean;
  sections: MobileShellNavSection[];
  profileItem?: MobileShellNavItem;
  title: string;
  closeLabel: string;
  onClose: () => void;
};

type MobilePageContainerProps = {
  children: ReactNode;
  className?: string;
};

type MobileQuickActionButtonProps = {
  href: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  description?: string;
  variant?: "primary" | "secondary" | "warning";
  className?: string;
};

type MobileTaskCardProps = {
  label: string;
  value?: ReactNode;
  description?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  href?: string;
  variant?: "default" | "success" | "warning" | "danger";
  className?: string;
};

export const MobileAppShell = ({
  pageTitle,
  storeName,
  statusLabel,
  bottomItems,
  moreSections,
  profileItem,
  moreLabel,
  profileLabel = "Profile",
  closeLabel = "Close",
  navigationLabel = "Mobile navigation",
  showTopBar = true,
  showAssistant = false,
  search,
}: MobileAppShellProps) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = !bottomItems.some((item) => item.active) &&
    Boolean(profileItem?.active || moreSections.some((section) => section.active));

  return (
    <>
      {showTopBar ? (
        <MobileTopBar
          pageTitle={pageTitle}
          storeName={storeName}
          statusLabel={statusLabel}
          profileLabel={profileLabel}
          moreLabel={moreLabel}
          onOpenMore={() => setMoreOpen(true)}
          showAssistant={showAssistant}
          search={search}
        />
      ) : null}
      <MobileBottomNav
        items={bottomItems}
        moreLabel={moreLabel}
        navigationLabel={navigationLabel}
        moreActive={moreActive}
        onOpenMore={() => setMoreOpen(true)}
      />
      <MobileMoreMenu
        open={moreOpen}
        sections={moreSections}
        profileItem={profileItem}
        title={moreLabel}
        closeLabel={closeLabel}
        onClose={() => setMoreOpen(false)}
      />
    </>
  );
};

export const MobileTopBar = ({
  pageTitle,
  storeName,
  statusLabel,
  profileLabel,
  moreLabel,
  onOpenMore,
  showAssistant = false,
  search,
}: MobileTopBarProps) => (
  <header
    data-mobile-app-header
    className="sticky top-0 z-40 border-b border-border/80 bg-card px-4 pb-2 pt-2 shadow-none md:hidden"
    style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}
  >
    <div className="flex min-h-11 items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {storeName ?? "BAZAAR"}
        </p>
        {pageTitle || statusLabel ? (
          <div className="mt-0.5 flex min-w-0 items-center gap-2">
            {pageTitle ? (
              <p className="truncate text-base font-semibold text-foreground">{pageTitle}</p>
            ) : null}
            {statusLabel ? (
              <span className="shrink-0 rounded-md border border-success/30 bg-success/10 px-2 py-0.5 text-[11px] font-semibold text-success">
                {statusLabel}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1" data-mobile-header-actions>
        <PageTipsButton className="bazaar-mobile-header-button" />
        {showAssistant ? (
          <div data-baam-mobile-slot className="h-11 w-11 shrink-0" />
        ) : (
          <PwaInstallButton className="bazaar-mobile-header-button" />
        )}
        <Link
          href="/settings/profile"
          prefetch={false}
          className="button-focus-ring bazaar-mobile-header-button inline-flex shrink-0 items-center justify-center focus:outline-none focus-visible:outline-none"
          aria-label={profileLabel}
        >
          <UserIcon className="h-4 w-4" aria-hidden />
        </Link>
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="bazaar-mobile-header-button"
          onClick={onOpenMore}
          aria-label={moreLabel}
          aria-haspopup="dialog"
        >
          <MoreIcon className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    </div>
    {search ? <div className="mt-2 flex min-w-0 items-center gap-2" data-mobile-header-search>{search}</div> : null}
  </header>
);

export const MobileBottomNav = ({
  items,
  moreLabel,
  navigationLabel,
  moreActive,
  onOpenMore,
}: MobileBottomNavProps) => {
  const ios = useNativePlatform() === "ios";

  return (
    <nav
      data-native-bottom-nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card px-2 py-1 shadow-none md:hidden"
      style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
      aria-label={navigationLabel}
    >
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${Math.max(items.length + 1, 1)}, minmax(0, 1fr))` }}
      >
        {items.map((item) => (
          <MobileBottomNavLink key={item.key} item={item} ios={ios} />
        ))}
        <button
          type="button"
          className={cn(
            "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-[var(--radius)] px-1 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card",
            moreActive
              ? "bg-primary/10 text-primary shadow-none"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}
          onClick={onOpenMore}
          aria-haspopup="dialog"
          aria-current={moreActive ? "page" : undefined}
        >
          <MoreIcon className="h-5 w-5" aria-hidden />
          <span className="w-full truncate text-center">{moreLabel}</span>
        </button>
      </div>
    </nav>
  );
};

const MobileBottomNavLink = ({ item, ios }: { item: MobileShellNavItem; ios: boolean }) => {
  // Cache the full Products route so WKWebView can skip the shared loading
  // boundary on repeat visits. Its iOS Flight response omits catalog data;
  // the scoped workspace query still owns loading, authorization and refresh.
  const prefetchProducts = ios && item.key === "products";
  const warmWorkspace = () => {
    if (ios && !item.active && item.key === "pos") {
      void import("@/app/(app)/pos/pos-workspace").catch(() => undefined);
    }
  };

  return (
    <Link
      href={item.href}
      data-products-entry-key={item.productsEntryKey}
      prefetch={prefetchProducts}
      onPointerDown={warmWorkspace}
      onFocus={warmWorkspace}
      onNavigate={ios && !item.active ? () => { void nativeHaptics.navigation(); } : undefined}
      className={cn(
        "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-[var(--radius)] px-1 py-1 text-[11px] font-semibold no-underline transition hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card",
        item.active
          ? "bg-primary/10 text-primary shadow-none"
          : "text-muted-foreground hover:bg-secondary hover:text-foreground",
      )}
      aria-current={item.active ? "page" : undefined}
    >
      <item.icon className="h-5 w-5" aria-hidden />
      {ios ? <PendingTabLabel label={item.label} /> : <span className="w-full truncate text-center">{item.label}</span>}
    </Link>
  );
};

const PendingTabLabel = ({ label }: { label: string }) => {
  const { pending } = useLinkStatus();
  return <span data-ios-tab-pending={pending || undefined} className="w-full truncate text-center">{label}</span>;
};

const moreRowClass =
  "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-start text-sm text-foreground no-underline transition hover:bg-secondary hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const MobileMoreLink = ({
  item,
  onNavigate,
}: {
  item: MobileShellNavItem;
  onNavigate: () => void;
}) => (
  <Link
    href={item.href}
    data-products-entry-key={item.productsEntryKey}
    prefetch={false}
    onClick={onNavigate}
    aria-current={item.active ? "page" : undefined}
    className={cn(moreRowClass, item.active && "bg-primary/10 font-medium text-primary")}
  >
    <item.icon className="h-4 w-4 shrink-0" aria-hidden />
    <span className="min-w-0 break-words">
      {item.label}
      {item.description ? (
        <span className="block text-xs text-muted-foreground">{item.description}</span>
      ) : null}
    </span>
  </Link>
);

const MobileMoreNavigation = ({
  items,
  onNavigate,
}: {
  items: MobileShellNavEntry[];
  onNavigate: () => void;
}) => {
  const id = useId();
  const [expandedKey, setExpandedKey] = useState(
    () => items.find((item) => "children" in item && item.active)?.key,
  );
  const scrollAnchor = useRef<{ button: HTMLButtonElement; list: HTMLElement; offset: number } | null>(null);

  const toggleSection = (event: MouseEvent<HTMLButtonElement>, key: string) => {
    const button = event.currentTarget;
    const list = button.closest<HTMLElement>("[data-mobile-more-scroll]");
    if (list) {
      scrollAnchor.current = {
        button,
        list,
        offset: button.getBoundingClientRect().top - list.getBoundingClientRect().top,
      };
    }
    setExpandedKey(expandedKey === key ? undefined : key);
  };

  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (anchor && anchor.list.contains(anchor.button)) {
      // A different branch can collapse above this button. Keep it in view before paint.
      const offset = anchor.button.getBoundingClientRect().top - anchor.list.getBoundingClientRect().top;
      const shift = offset - anchor.offset;
      if (shift !== 0) anchor.list.scrollTop += shift;
    }
  }, [expandedKey]);

  return (
    <ul className="grid gap-1">
      {items.map((item) => {
        if (!("children" in item)) {
          return <li key={item.key}><MobileMoreLink item={item} onNavigate={onNavigate} /></li>;
        }

        const expanded = expandedKey === item.key;
        const contentId = `${id}-${item.key}`;
        return (
          <li key={item.key}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={(event) => toggleSection(event, item.key)}
              className={cn(
                moreRowClass,
                "font-medium",
                item.active && "bg-primary/10 text-primary",
              )}
            >
              <item.icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 break-words">{item.label}</span>
              <ChevronDownIcon
                className={cn("h-4 w-4 shrink-0 transition-transform", expanded && "rotate-180")}
                aria-hidden
              />
            </button>
            <div id={contentId} hidden={!expanded} className="ml-5 mt-1 border-l border-border pl-2">
              {expanded ? <MobileMoreNavigation items={item.children} onNavigate={onNavigate} /> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
};

export const MobileMoreMenu = ({
  open,
  sections,
  profileItem,
  title,
  closeLabel,
  onClose,
}: MobileMoreMenuProps) => {
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-ios-overlay="scrim" className="fixed inset-0 z-[1000] bg-black/30 data-[state=closed]:opacity-0 data-[state=open]:opacity-100 md:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-mobile-more-sheet
          data-ios-overlay="sheet"
          className="fixed inset-x-0 bottom-0 z-[1001] flex flex-col overflow-hidden rounded-t-xl border-t border-border bg-card shadow-2xl transition-transform duration-200 ease-out focus:outline-none data-[state=closed]:translate-y-full data-[state=open]:translate-y-0 md:hidden"
          onOpenAutoFocus={() => {
            previouslyFocusedRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previouslyFocused = previouslyFocusedRef.current;
            previouslyFocusedRef.current = null;
            queueMicrotask(() => {
              if (previouslyFocused?.isConnected) {
                previouslyFocused.focus({ preventScroll: true });
              }
            });
          }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2">
            <DialogPrimitive.Title className="text-lg font-semibold text-foreground">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="secondary" size="icon" aria-label={closeLabel}>
                <CloseIcon className="h-4 w-4" aria-hidden />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <nav data-mobile-more-scroll aria-label={title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
            <MobileMoreNavigation items={sections} onNavigate={onClose} />
            {profileItem ? (
              <div className="mt-2 border-t border-border pt-2">
                <MobileMoreLink item={profileItem} onNavigate={onClose} />
              </div>
            ) : null}
          </nav>

          <div
            className="shrink-0 space-y-2 border-t border-border/70 bg-muted/25 px-4 pt-2"
            style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
          >
            <div className="flex min-h-11 items-center justify-center">
              <LanguageSwitcher
                compact
                className="border-0 bg-transparent p-0 shadow-none"
                inactiveButtonClassName="bg-secondary"
              />
            </div>
            <PwaInstallButton
              presentation="card"
              className="min-h-11 rounded-md border-border bg-card shadow-none"
            />
            <SignOutButton className="min-h-11 rounded-md border-border bg-card shadow-none" />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

export const MobilePageContainer = ({ children, className }: MobilePageContainerProps) => (
  <div
    data-native-keyboard-aware
    className={cn("min-w-0 overflow-x-hidden md:contents", className)}
    style={{ paddingBottom: "calc(6rem + env(safe-area-inset-bottom))" }}
  >
    {children}
  </div>
);

export const MobileQuickActionButton = ({
  href,
  label,
  icon: Icon,
  description,
  variant = "secondary",
  className,
}: MobileQuickActionButtonProps) => {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        "flex min-h-14 items-center gap-3 rounded-lg border px-3 py-3 text-left no-underline shadow-sm transition hover:no-underline",
        variant === "primary" &&
          "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
        variant === "secondary" &&
          "bazaar-mobile-action-surface border-border text-foreground hover:border-primary/40 hover:bg-accent",
        variant === "warning" &&
          "border-warning/40 bg-warning/10 text-foreground hover:border-warning/60",
        className,
      )}
    >
      {Icon ? (
        <span
          className={cn(
            "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border",
            variant === "primary"
              ? "border-primary-foreground/30 bg-primary-foreground/10"
              : "bazaar-mobile-icon-surface border-border",
          )}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      ) : null}
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold">{label}</span>
        {description ? (
          <span
            className={cn(
              "mt-0.5 block truncate text-xs",
              variant === "primary" ? "text-primary-foreground/80" : "text-muted-foreground",
            )}
          >
            {description}
          </span>
        ) : null}
      </span>
    </Link>
  );
};

export const MobileTaskCard = ({
  label,
  value,
  description,
  icon: Icon,
  href,
  variant = "default",
  className,
}: MobileTaskCardProps) => {
  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
          {value !== undefined ? (
            <p className="mt-1 truncate text-xl font-semibold text-foreground">{value}</p>
          ) : null}
        </div>
        {Icon ? (
          <span
            className={cn(
              "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border",
              variant === "success" && "border-success/30 bg-success/10 text-success",
              variant === "warning" && "border-warning/30 bg-warning/10 text-warning",
              variant === "danger" && "border-danger/30 bg-danger/10 text-danger",
              variant === "default" && "border-border bg-secondary text-muted-foreground",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        ) : null}
      </div>
      {description ? (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </>
  );

  const classNames = cn(
    "bazaar-mobile-card-surface block min-h-24 rounded-xl border border-border/80 p-3 text-left no-underline shadow-sm hover:no-underline",
    href &&
      "transition hover:border-primary/40 hover:bg-accent dark:hover:!bg-[hsl(var(--accent))]",
    className,
  );

  if (href) {
    return (
      <Link href={href} prefetch={false} className={classNames}>
        {content}
      </Link>
    );
  }

  return <div className={classNames}>{content}</div>;
};
