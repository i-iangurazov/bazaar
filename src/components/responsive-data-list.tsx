"use client";

import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ArrowDownIcon, ArrowUpIcon } from "@/components/icons";

type ResponsiveDataListProps<T> = {
  items?: T[];
  renderDesktop: (items: T[]) => ReactNode;
  renderMobile: (item: T, index: number) => ReactNode;
  getKey?: (item: T, index: number) => string;
  empty?: ReactNode;
  desktopClassName?: string;
  mobileClassName?: string;
  mobileItemsClassName?: string;
  desktopBreakpoint?: "md" | "lg";
  paginationKey?: string;
  compactPagination?: boolean;
  defaultPageSize?: number;
  pageSizeOptions?: number[];
  page?: number;
  totalItems?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  scrollToTopOnPageChange?: boolean | "instant";
};

export const ResponsiveDataList = <T,>({
  items,
  renderDesktop,
  renderMobile,
  getKey,
  empty,
  desktopClassName,
  mobileClassName,
  mobileItemsClassName,
  desktopBreakpoint = "md",
  paginationKey,
  compactPagination = false,
  defaultPageSize = 25,
  pageSizeOptions = [10, 25, 50, 100],
  page: externalPage,
  totalItems,
  onPageChange,
  onPageSizeChange,
  scrollToTopOnPageChange = false,
}: ResponsiveDataListProps<T>) => {
  const tCommon = useTranslations("common");
  const list = useMemo(() => items ?? [], [items]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isServerPagination =
    typeof onPageChange === "function" &&
    typeof onPageSizeChange === "function" &&
    typeof totalItems === "number";
  const storageKey = paginationKey ? `responsive-list:${paginationKey}:page-size` : null;
  const [internalPage, setInternalPage] = useState(1);
  const [internalPageSize, setPageSize] = useState(defaultPageSize);
  // Server pagination is controlled by its caller (including URL restoration).
  const pageSize = isServerPagination ? defaultPageSize : internalPageSize;
  const previousPageSizeRef = useRef(pageSize);
  const page = isServerPagination ? Math.max(1, externalPage ?? 1) : internalPage;
  const previousPage = useRef(page);

  useEffect(() => {
    if (isServerPagination) {
      return;
    }
    if (!storageKey) {
      return;
    }
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) {
        return;
      }
      const parsed = Number(raw);
      if (pageSizeOptions.includes(parsed)) {
        setPageSize(parsed);
      }
    } catch {
      // ignore storage errors
    }
  }, [isServerPagination, storageKey, pageSizeOptions]);

  useEffect(() => {
    if (previousPageSizeRef.current === pageSize) {
      return;
    }
    previousPageSizeRef.current = pageSize;
    if (!isServerPagination) setInternalPage(1);
  }, [isServerPagination, pageSize]);

  const totalCount = isServerPagination ? totalItems : list.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  useEffect(() => {
    if (isServerPagination && totalCount === 0 && page > 1) {
      return;
    }
    if (page <= totalPages) {
      return;
    }
    if (isServerPagination) {
      onPageChange?.(totalPages);
      return;
    }
    setInternalPage(totalPages);
  }, [isServerPagination, onPageChange, page, totalCount, totalPages]);

  useEffect(() => {
    const changed = previousPage.current !== page;
    previousPage.current = page;
    if (!changed || !scrollToTopOnPageChange) return;
    containerRef.current?.scrollIntoView({
      behavior:
        scrollToTopOnPageChange === "instant" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      block: "start",
    });
  }, [page, scrollToTopOnPageChange]);

  const pagedItems = useMemo(() => {
    if (isServerPagination) {
      return list;
    }
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [isServerPagination, list, page, pageSize]);
  const startItem = totalCount ? (page - 1) * pageSize + 1 : 0;
  const endItem = totalCount
    ? isServerPagination
      ? Math.min((page - 1) * pageSize + pagedItems.length, totalCount)
      : Math.min(page * pageSize, totalCount)
    : 0;
  const showPagination = compactPagination
    ? totalCount > Math.min(pageSize, ...pageSizeOptions)
    : totalCount > 0 || isServerPagination;
  const desktopVisibility = desktopBreakpoint === "lg" ? "hidden lg:block" : "hidden md:block";
  const mobileVisibility = desktopBreakpoint === "lg" ? "lg:hidden" : "md:hidden";

  return (
    <div ref={containerRef} className="min-w-0 max-w-full">
      <div className={cn(desktopVisibility, desktopClassName)}>{renderDesktop(pagedItems)}</div>
      <div className={cn(mobileVisibility, mobileClassName)}>
        {pagedItems.length ? (
          <div className={cn(mobileItemsClassName ?? "space-y-3")}>
            {pagedItems.map((item, index) => {
              const itemIndex = (page - 1) * pageSize + index;
              return (
                <div key={getKey ? getKey(item, itemIndex) : String(itemIndex)}>
                  {renderMobile(item, itemIndex)}
                </div>
              );
            })}
          </div>
        ) : (
          (empty ?? null)
        )}
      </div>
      {showPagination ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-3 py-3">
          <p className="text-xs text-muted-foreground">
            {tCommon("pagination.items", { from: startItem, to: endItem, total: totalCount })}
          </p>
          <div
            className={cn(
              "flex flex-wrap items-center gap-2",
              compactPagination && "max-sm:grid max-sm:w-full max-sm:grid-cols-[1fr_auto_auto]",
            )}
          >
            <span className="text-xs text-muted-foreground">
              {tCommon("pagination.rowsPerPage")}
            </span>
            <div
              className={cn(
                "w-20",
                compactPagination && "max-sm:col-span-2 max-sm:justify-self-end",
              )}
            >
              <Select
                value={String(pageSize)}
                onValueChange={(value) => {
                  const parsed = Number(value);
                  if (!pageSizeOptions.includes(parsed)) {
                    return;
                  }
                  if (isServerPagination) {
                    // The caller changes size and resets page in one update.
                    // A separate onPageChange would overwrite URL parameters
                    // from the same render with an obsolete query string.
                    onPageSizeChange?.(parsed);
                    return;
                  }
                  setPageSize(parsed);
                  if (storageKey) {
                    try {
                      window.localStorage.setItem(storageKey, String(parsed));
                    } catch {
                      // ignore storage errors
                    }
                  }
                }}
              >
                <SelectTrigger aria-label={tCommon("pagination.rowsPerPage")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set([...pageSizeOptions, pageSize])]
                    .sort((a, b) => a - b)
                    .map((option) => (
                      <SelectItem key={option} value={String(option)}>
                        {option}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              {tCommon("pagination.page", { page, totalPages })}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              onClick={() => {
                if (isServerPagination) {
                  onPageChange?.(Math.max(1, page - 1));
                  return;
                }
                setInternalPage((prev) => Math.max(1, prev - 1));
              }}
              disabled={page <= 1}
              aria-label={tCommon("pagination.previous")}
              title={tCommon("pagination.previous")}
            >
              <ArrowUpIcon className="h-4 w-4 -rotate-90" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              onClick={() => {
                if (isServerPagination) {
                  onPageChange?.(Math.min(totalPages, page + 1));
                  return;
                }
                setInternalPage((prev) => Math.min(totalPages, prev + 1));
              }}
              disabled={page >= totalPages}
              aria-label={tCommon("pagination.next")}
              title={tCommon("pagination.next")}
            >
              <ArrowDownIcon className="h-4 w-4 -rotate-90" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
