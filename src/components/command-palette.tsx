"use client";

import {
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";

import { Modal } from "@/components/ui/modal";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { ScanInput } from "@/components/ScanInput";
import {
  ProductSearchResultItem,
  type ProductSearchResultProduct,
} from "@/components/product-search-result-item";
import { useToast } from "@/components/ui/toast";
import {
  AdjustIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BillingIcon,
  CustomerDatabaseIcon,
  InventoryIcon,
  BaamIcon,
  PurchaseOrdersIcon,
  ProductsIcon,
  ReceiveIcon,
  SalesOrdersIcon,
  SearchIcon,
  StoresIcon,
  SuppliersIcon,
  TagIcon,
  TransferIcon,
  UsersIcon,
} from "@/components/icons";
import { filterCommandPaletteActions, type CommandPaletteCategory } from "@/lib/command-palette";
import {
  addRecentCommandPaletteSearch,
  parseRecentCommandPaletteSearches,
} from "@/lib/command-palette-recent";
import {
  canNavigateCommand,
  commandDestination,
  searchResultDestination,
} from "@/lib/commandPaletteNavigation";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import {
  buildScopedStorageKey,
  useScopedLocalStorageState,
} from "@/lib/useScopedLocalStorageState";
import { type AppPermission, type RoleAccess } from "@/lib/roleAccess";
import { cn } from "@/lib/utils";
import type { SearchResult } from "@/server/services/search/global";

type PaletteItem = {
  id: string;
  label: string;
  sublabel?: string | null;
  href: string;
  icon: ComponentType<{ className?: string }>;
  group: "actions" | "recent" | "results";
  category?: CommandPaletteCategory;
  resultType?: SearchResult["type"];
  product?: ProductSearchResultProduct;
  keywords?: string[];
  queryValue?: string;
  permission?: AppPermission;
};

const actionCategories: CommandPaletteCategory[] = ["documents", "products", "other", "payments"];

const normalizeQuery = (value: string) => value.trim();
const itemKey = (item: PaletteItem) => `${item.group}:${item.id}`;
const resultGroupOrder = ["product", "supplier", "store", "purchaseOrder"] as const;
const defaultRecentSearches: string[] = [];

export const CommandPalette = ({
  open,
  onOpenChange,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) => {
  const t = useTranslations("commandPalette");
  const tNav = useTranslations("nav");
  const tBaam = useTranslations("baam");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const searchParams = useSearchParams();
  const storeId = searchParams.get("storeId") || undefined;
  const fromStoreId = searchParams.get("fromStoreId") || undefined;
  const { toast } = useToast();
  const { data: session } = useSession();
  const access: RoleAccess = useMemo(
    () => ({
      role: session?.user?.role,
      isPlatformOwner: Boolean(session?.user?.isPlatformOwner),
      isOrgOwner: Boolean(session?.user?.isOrgOwner),
    }),
    [session?.user?.isOrgOwner, session?.user?.isPlatformOwner, session?.user?.role],
  );
  const accessRef = useRef(access);
  accessRef.current = access;
  const userIdRef = useRef(session?.user?.id);
  userIdRef.current = session?.user?.id;
  const [internalOpen, setInternalOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isControlled = typeof open === "boolean";
  const isOpen = isControlled ? Boolean(open) : internalOpen;

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setInternalOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  useEffect(() => {
    if (isControlled) return;
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isControlled, setOpen]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setQuery("");
      setActiveIndex(0);
      setHoveredIndex(null);
      setKeyboardNavigation(false);
    }
  }, [isOpen]);

  const deferredQuery = useDebouncedValue(query);
  const normalizedQuery = normalizeQuery(query);
  const normalizedSearchQuery = normalizeQuery(deferredQuery);
  const recentSearchesStorageKey = useMemo(
    () =>
      buildScopedStorageKey({
        prefix: "command-palette-recent-searches",
        organizationId: session?.user?.organizationId,
        userId: session?.user?.id,
      }),
    [session?.user?.id, session?.user?.organizationId],
  );
  const { value: recentSearches, setValue: setRecentSearches } = useScopedLocalStorageState({
    storageKey: recentSearchesStorageKey,
    defaultValue: defaultRecentSearches,
    parse: parseRecentCommandPaletteSearches,
  });
  const rememberRecentSearch = useCallback(
    (value: string) => {
      setRecentSearches((current) => addRecentCommandPaletteSearch(current, value));
    },
    [setRecentSearches],
  );
  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
  }, [setRecentSearches]);

  const searchQuery = trpc.search.global.useQuery(
    { q: normalizedSearchQuery },
    { enabled: normalizedSearchQuery.length >= 2 && isOpen },
  );

  const actions = useMemo<PaletteItem[]>(
    () => [
      {
        id: "create-sale-order",
        ...commandDestination("create-sale-order", { storeId, fromStoreId }),
        label: t("actions.sale"),
        keywords: [t("keywords.sale"), t("keywords.document"), t("keywords.order")],
        sublabel: null,
        icon: SalesOrdersIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "sale-return",
        ...commandDestination("sale-return", { storeId, fromStoreId }),
        label: t("actions.saleReturn"),
        keywords: [t("keywords.sale"), t("keywords.return"), t("keywords.document")],
        sublabel: null,
        icon: ArrowDownIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "inventory-receive",
        ...commandDestination("inventory-receive", { storeId, fromStoreId }),
        label: t("actions.stockReceive"),
        keywords: [t("keywords.inventory"), t("keywords.receive"), t("keywords.document")],
        sublabel: null,
        icon: ReceiveIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "inventory-adjust",
        ...commandDestination("inventory-adjust", { storeId, fromStoreId }),
        label: t("actions.stockWriteoff"),
        keywords: [t("keywords.inventory"), t("keywords.adjust"), t("keywords.document")],
        sublabel: null,
        icon: AdjustIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "inventory-count",
        ...commandDestination("inventory-count", { storeId, fromStoreId }),
        label: t("actions.stockCount"),
        keywords: [t("keywords.inventory"), t("keywords.count"), t("keywords.document")],
        sublabel: null,
        icon: InventoryIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "inventory-transfer",
        ...commandDestination("inventory-transfer", { storeId, fromStoreId }),
        label: t("actions.stockTransfer"),
        keywords: [t("keywords.inventory"), t("keywords.transfer"), t("keywords.document")],
        sublabel: null,
        icon: TransferIcon,
        group: "actions",
        category: "documents",
      },
      {
        id: "create-product",
        ...commandDestination("create-product", { storeId, fromStoreId }),
        label: t("actions.product"),
        keywords: [t("keywords.product"), t("keywords.catalog"), t("keywords.create")],
        sublabel: null,
        icon: ProductsIcon,
        group: "actions",
        category: "products",
      },
      {
        id: "create-bundle",
        ...commandDestination("create-bundle", { storeId, fromStoreId }),
        label: t("actions.bundle"),
        keywords: [t("keywords.bundle"), t("keywords.catalog"), t("keywords.create")],
        sublabel: null,
        icon: TagIcon,
        group: "actions",
        category: "products",
      },
      {
        id: "new-customer",
        ...commandDestination("new-customer", { storeId, fromStoreId }),
        label: t("actions.customer"),
        keywords: [t("keywords.customer"), t("keywords.other"), t("keywords.create")],
        sublabel: null,
        icon: CustomerDatabaseIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "new-supplier",
        ...commandDestination("new-supplier", { storeId, fromStoreId }),
        label: t("actions.supplier"),
        keywords: [t("keywords.supplier"), t("keywords.other"), t("keywords.create")],
        sublabel: null,
        icon: SuppliersIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "new-employee",
        ...commandDestination("new-employee", { storeId, fromStoreId }),
        label: t("actions.employee"),
        keywords: [t("keywords.employee"), t("keywords.other"), t("keywords.create")],
        sublabel: null,
        icon: UsersIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "new-store",
        ...commandDestination("new-store", { storeId, fromStoreId }),
        label: t("actions.store"),
        keywords: [t("keywords.store"), t("keywords.other"), t("keywords.create")],
        sublabel: null,
        icon: StoresIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "open-baam",
        ...commandDestination("open-baam", { storeId, fromStoreId }),
        label: tNav("baam"),
        keywords: [tNav("groups.insights"), tBaam("sales"), tBaam("returns")],
        sublabel: tBaam("briefTitle"),
        icon: BaamIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "cash",
        ...commandDestination("cash", { storeId, fromStoreId }),
        label: t("actions.cash"),
        keywords: [t("keywords.cash"), t("keywords.other")],
        sublabel: null,
        icon: BillingIcon,
        group: "actions",
        category: "other",
      },
      {
        id: "finance-income",
        ...commandDestination("finance-income", { storeId, fromStoreId }),
        label: t("actions.income"),
        keywords: [t("keywords.finance"), t("keywords.income"), t("keywords.payment")],
        sublabel: null,
        icon: ArrowDownIcon,
        group: "actions",
        category: "payments",
      },
      {
        id: "finance-expense",
        ...commandDestination("finance-expense", { storeId, fromStoreId }),
        label: t("actions.expense"),
        keywords: [t("keywords.finance"), t("keywords.expense"), t("keywords.payment")],
        sublabel: null,
        icon: ArrowUpIcon,
        group: "actions",
        category: "payments",
      },
    ],
    [t, tNav, tBaam, storeId, fromStoreId],
  );

  const filteredActions = useMemo(() => {
    const visibleActions = actions.filter((action) => canNavigateCommand(access, action));
    const searchable = visibleActions.map((action) => ({
      id: action.id,
      category: action.category ?? "other",
      label: action.label,
      keywords: action.keywords ?? [],
      href: action.href,
    }));
    const matches = filterCommandPaletteActions(searchable, normalizedQuery);
    const actionMap = new Map(visibleActions.map((action) => [action.id, action]));
    return matches.flatMap((match) => {
      const item = actionMap.get(match.id);
      return item ? [item] : [];
    });
  }, [access, actions, normalizedQuery]);

  const results = useMemo<PaletteItem[]>(() => {
    const items = normalizedQuery === normalizedSearchQuery ? (searchQuery.data?.results ?? []) : [];
    return items
      .filter((item) => canNavigateCommand(access, searchResultDestination(item)))
      .map((item) => {
        switch (item.type) {
          case "supplier":
            return {
              id: item.id,
              label: item.label,
              sublabel: item.sublabel,
              ...searchResultDestination(item),
              icon: SuppliersIcon,
              group: "results",
              resultType: item.type,
            };
          case "store":
            return {
              id: item.id,
              label: item.label,
              sublabel: item.sublabel,
              ...searchResultDestination(item),
              icon: StoresIcon,
              group: "results",
              resultType: item.type,
            };
          case "purchaseOrder":
            return {
              id: item.id,
              label: item.label,
              sublabel: item.sublabel,
              ...searchResultDestination(item),
              icon: PurchaseOrdersIcon,
              group: "results",
              resultType: item.type,
            };
          default:
            return {
              id: item.id,
              label: item.label,
              sublabel: item.sublabel,
              ...searchResultDestination(item),
              icon: ProductsIcon,
              group: "results",
              resultType: item.type,
              product: item.product,
            };
        }
      });
  }, [access, searchQuery.data, normalizedQuery, normalizedSearchQuery]);

  const resultGroups = useMemo(
    () =>
      resultGroupOrder
        .map((type) => ({
          type,
          items: results.filter((item) => item.resultType === type),
        }))
        .filter((group) => group.items.length > 0),
    [results],
  );

  const orderedResults = useMemo(
    () => resultGroups.flatMap((group) => group.items),
    [resultGroups],
  );
  const recentItems = useMemo<PaletteItem[]>(
    () =>
      normalizedQuery.length >= 2
        ? []
        : recentSearches.map((value) => ({
            id: value,
            label: value,
            href: "#",
            icon: SearchIcon,
            group: "recent",
            queryValue: value,
          })),
    [normalizedQuery.length, recentSearches],
  );

  const allItems = useMemo(
    () => [...recentItems, ...filteredActions, ...orderedResults],
    [filteredActions, orderedResults, recentItems],
  );
  const activeItem = allItems[activeIndex];
  const indexByItemId = useMemo(
    () => new Map(allItems.map((item, index) => [itemKey(item), index])),
    [allItems],
  );
  const groupedActions = useMemo(
    () =>
      actionCategories.map((category) => ({
        category,
        items: filteredActions.filter((action) => action.category === category),
      })),
    [filteredActions],
  );

  useEffect(() => {
    setActiveIndex(0);
    setHoveredIndex(null);
    setKeyboardNavigation(false);
  }, [normalizedQuery, filteredActions.length, orderedResults.length]);

  const findByBarcode = trpc.products.findByBarcode.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const handleSelect = (item?: PaletteItem) => {
    if (!item) {
      return;
    }
    if (item.queryValue) {
      setQuery(item.queryValue);
      setKeyboardNavigation(false);
      setHoveredIndex(null);
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    if (!canNavigateCommand(accessRef.current, item)) return;
    if (normalizedQuery) {
      rememberRecentSearch(normalizedQuery);
    }
    router.push(item.href);
    setOpen(false);
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setKeyboardNavigation(true);
      setHoveredIndex(null);
      setActiveIndex((prev) => (allItems.length ? (prev + 1) % allItems.length : 0));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setKeyboardNavigation(true);
      setHoveredIndex(null);
      setActiveIndex((prev) =>
        allItems.length ? (prev - 1 + allItems.length) % allItems.length : 0,
      );
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  };

  const handleScanSubmit = async ({
    normalizedValue,
  }: {
    normalizedValue: string;
  }): Promise<boolean> => {
    const selectedIndex = hoveredIndex ?? activeIndex;
    const shouldSelectActiveItem =
      normalizedQuery === normalizedSearchQuery &&
      allItems.length > 0 &&
      (hoveredIndex !== null || keyboardNavigation || normalizedQuery.length >= 2);
    if (shouldSelectActiveItem) {
      handleSelect(allItems[selectedIndex]);
      return true;
    }

    if (normalizedValue.length < 2) {
      return false;
    }

    const requestUserId = userIdRef.current;
    if (
      !canNavigateCommand(
        accessRef.current,
        searchResultDestination({ type: "product", id: "lookup", label: "" }),
      )
    )
      return false;
    try {
      const product = await findByBarcode.mutateAsync({ value: normalizedValue });
      if (!product) {
        toast({ variant: "info", description: t("noResults") });
        return false;
      }
      const destination = searchResultDestination({ type: "product", id: product.id, label: "" });
      if (
        requestUserId !== userIdRef.current ||
        !canNavigateCommand(accessRef.current, destination)
      )
        return false;
      rememberRecentSearch(normalizedValue);
      router.push(destination.href);
      setOpen(false);
      return true;
    } catch {
      return false;
    }
  };

  return (
    <Modal
      open={isOpen}
      onOpenChange={setOpen}
      title={t("title")}
      subtitle={t("subtitle")}
      className="max-w-4xl"
      headerClassName="px-4 py-4 sm:px-6 sm:py-5"
      bodyClassName="space-y-4 px-4 pb-5 pt-4 sm:px-6 sm:pb-6"
    >
      <div className="space-y-5">
        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <ScanInput
            context="commandPanel"
            ref={inputRef}
            value={query}
            onValueChange={(nextValue) => {
              setQuery(nextValue);
              setKeyboardNavigation(false);
            }}
            onKeyDown={handleInputKeyDown}
            onSubmitValue={handleScanSubmit}
            supportsTabSubmit
            placeholder={t("placeholder")}
            inputClassName="h-11 rounded-md border-border/80 bg-background pl-9 text-sm"
            ariaLabel={t("searchLabel")}
            showDropdown={false}
          />
        </div>

        {normalizedQuery.length >= 2 ? (
          <section className="rounded-md border border-border/80 bg-card/80 p-3 sm:p-4">
            <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("resultsTitle")}
            </div>
            {searchQuery.isFetching && orderedResults.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("loading")}</p>
            ) : orderedResults.length ? (
              <div className="space-y-4">
                {resultGroups.map((group) => (
                  <div key={group.type} className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {t(`resultSections.${group.type}`)}
                    </div>
                    <div className="grid grid-cols-1 gap-2">
                      {group.items.map((item) => {
                        const key = itemKey(item);
                        const index = indexByItemId.get(key) ?? 0;
                        const Icon = item.icon;
                        const isActive =
                          hoveredIndex === index ||
                          (keyboardNavigation && activeItem ? itemKey(activeItem) === key : false);
                        if (item.resultType === "product" && item.product) {
                          return (
                            <ProductSearchResultItem
                              key={`${item.group}-${item.id}`}
                              product={item.product}
                              active={isActive}
                              className={cn(
                                "rounded-md border",
                                isActive
                                  ? "border-primary/40 shadow-sm"
                                  : "border-border/70 bg-card hover:border-primary/25",
                              )}
                              onMouseEnter={() => {
                                setKeyboardNavigation(false);
                                setActiveIndex(index);
                                setHoveredIndex(index);
                              }}
                              onMouseLeave={() =>
                                setHoveredIndex((current) => (current === index ? null : current))
                              }
                              onMouseDown={(event) => {
                                event.preventDefault();
                                setKeyboardNavigation(false);
                              }}
                              data-command-id={item.group === "actions" ? item.id : undefined}
                              onClick={() => handleSelect(item)}
                            />
                          );
                        }
                        return (
                          <button
                            key={`${item.group}-${item.id}`}
                            type="button"
                            className={cn(
                              "flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left transition",
                              isActive
                                ? "border-primary/40 bg-primary/10 text-foreground shadow-sm"
                                : "border-border/70 bg-card text-foreground hover:border-primary/25 hover:bg-accent/30",
                            )}
                            onMouseEnter={() => {
                              setKeyboardNavigation(false);
                              setActiveIndex(index);
                              setHoveredIndex(index);
                            }}
                            onMouseLeave={() =>
                              setHoveredIndex((current) => (current === index ? null : current))
                            }
                            onMouseDown={(event) => {
                              event.preventDefault();
                              setKeyboardNavigation(false);
                            }}
                            data-command-id={item.group === "actions" ? item.id : undefined}
                            onClick={() => handleSelect(item)}
                          >
                            <span
                              className={cn(
                                "inline-flex h-8 w-8 items-center justify-center rounded-md border",
                                isActive
                                  ? "border-primary/40 bg-primary/15 text-primary"
                                  : "border-border bg-secondary/70 text-muted-foreground",
                              )}
                            >
                              <Icon className="h-4 w-4" aria-hidden />
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-foreground">
                                {item.label}
                              </p>
                              {item.sublabel ? (
                                <p className="truncate text-xs text-muted-foreground">
                                  {item.sublabel}
                                </p>
                              ) : null}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("noResults")}</p>
            )}
          </section>
        ) : (
          <div className="space-y-3">
            {recentItems.length ? (
              <section className="rounded-md border border-border/70 bg-secondary/20 p-3 sm:p-4">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("recentSearchesTitle")}
                  </div>
                  <button
                    type="button"
                    className="text-xs font-medium text-muted-foreground transition hover:text-foreground"
                    onClick={clearRecentSearches}
                  >
                    {t("clearRecentSearches")}
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {recentItems.map((item) => {
                    const key = itemKey(item);
                    const index = indexByItemId.get(key) ?? 0;
                    const Icon = item.icon;
                    const isActive =
                      hoveredIndex === index ||
                      (keyboardNavigation && activeItem ? itemKey(activeItem) === key : false);
                    return (
                      <button
                        key={`${item.group}-${item.id}`}
                        type="button"
                        className={cn(
                          "flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left text-sm transition",
                          isActive
                            ? "border-primary/40 bg-primary/10 text-foreground shadow-sm"
                            : "border-border/70 bg-card text-foreground hover:border-primary/25 hover:bg-accent/30",
                        )}
                        onMouseEnter={() => {
                          setKeyboardNavigation(false);
                          setActiveIndex(index);
                          setHoveredIndex(index);
                        }}
                        onMouseLeave={() =>
                          setHoveredIndex((current) => (current === index ? null : current))
                        }
                        onMouseDown={(event) => {
                          event.preventDefault();
                          setKeyboardNavigation(false);
                        }}
                        data-command-id={item.group === "actions" ? item.id : undefined}
                        onClick={() => handleSelect(item)}
                      >
                        <span
                          className={cn(
                            "inline-flex h-8 w-8 items-center justify-center rounded-md border",
                            isActive
                              ? "border-primary/40 bg-primary/15 text-primary"
                              : "border-border bg-secondary/70 text-muted-foreground",
                          )}
                        >
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <span className="truncate font-medium text-foreground">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}
            <div className="rounded-md border border-border/70 bg-secondary/20 px-3 py-2 text-sm text-muted-foreground">
              {t("typeMoreToSearch")}
            </div>
          </div>
        )}

        <div className="space-y-3">
          {groupedActions.map((group) => {
            if (!group.items.length) {
              return null;
            }
            return (
              <section
                key={group.category}
                className="rounded-md border border-border/70 bg-secondary/20 p-3 sm:p-4"
              >
                <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t(`sections.${group.category}`)}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const key = itemKey(item);
                    const index = indexByItemId.get(key) ?? 0;
                    const isActive =
                      hoveredIndex === index ||
                      (keyboardNavigation && activeItem ? itemKey(activeItem) === key : false);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={cn(
                          "flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left text-sm transition",
                          isActive
                            ? "border-primary/40 bg-primary/10 text-foreground shadow-sm"
                            : "border-border/70 bg-card text-foreground hover:border-primary/25 hover:bg-accent/30",
                        )}
                        onMouseEnter={() => {
                          setKeyboardNavigation(false);
                          setActiveIndex(index);
                          setHoveredIndex(index);
                        }}
                        onMouseLeave={() =>
                          setHoveredIndex((current) => (current === index ? null : current))
                        }
                        onMouseDown={(event) => {
                          event.preventDefault();
                          setKeyboardNavigation(false);
                        }}
                        data-command-id={item.group === "actions" ? item.id : undefined}
                        onClick={() => handleSelect(item)}
                      >
                        <span
                          className={cn(
                            "inline-flex h-8 w-8 items-center justify-center rounded-md border",
                            isActive
                              ? "border-primary/40 bg-primary/15 text-primary"
                              : "border-border bg-secondary/70 text-muted-foreground",
                          )}
                        >
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <span className="font-medium text-foreground">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};
