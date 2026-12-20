"use client";

import { useTranslations } from "next-intl";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { Pagination, PaginationButton } from "@/components/ui/pagination";

// Embedded exception lists have a fixed server page size and a separate count.
export function CatalogPager({
  label,
  page,
  pageSize,
  total,
  disabled,
  onChange,
}: {
  label: string;
  page: number;
  pageSize: number;
  total: number;
  disabled: boolean;
  onChange: (page: number) => void;
}) {
  const t = useTranslations("common.pagination");
  if (total <= pageSize) return null;
  return (
    <Pagination aria-label={label} className="justify-end pt-2">
      <span className="text-xs tabular-nums">
        {t("items", {
          from: (page - 1) * pageSize + 1,
          to: Math.min(page * pageSize, total),
          total,
        })}
      </span>
      <PaginationButton
        type="button"
        aria-label={t("previous")}
        title={t("previous")}
        disabled={disabled || page <= 1}
        onClick={() => onChange(page - 1)}
      >
        <ChevronLeftIcon className="h-4 w-4" aria-hidden />
      </PaginationButton>
      <PaginationButton
        type="button"
        aria-label={t("next")}
        title={t("next")}
        disabled={disabled || page * pageSize >= total}
        onClick={() => onChange(page + 1)}
      >
        <ChevronRightIcon className="h-4 w-4" aria-hidden />
      </PaginationButton>
    </Pagination>
  );
}
