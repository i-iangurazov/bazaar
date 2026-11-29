"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { QueryErrorState } from "@/components/query-error-state";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatNumber } from "@/lib/i18nFormat";
import { trpc } from "@/lib/trpc";

export function CardsWithoutStockRows({
  storeId,
  search,
  enableSku,
}: {
  storeId: string;
  search: string;
  enableSku: boolean;
}) {
  const t = useTranslations("inventory");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const [{ page, pageSize }, setPaging] = useState({ page: 1, pageSize: 25 });
  const query = trpc.inventory.cardsWithoutStockRows.useQuery({
    storeId,
    search: search || undefined,
    page,
    pageSize,
    includeItems: true,
  });
  const data = query.data?.storeId === storeId ? query.data : undefined;
  const zero = formatNumber(0, locale);

  return (
    <div className="space-y-4">
      <p className="text-sm leading-5 text-muted-foreground">{t("cardsWithoutStockRowsHint")}</p>
      {query.error ? (
        <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !data ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="h-4 w-4" /> {tCommon("loading")}
        </p>
      ) : (
        <>
          {search ? (
            <p className="text-sm text-muted-foreground">
              {t("cardsWithoutStockRowsCount", { count: data.total })}
            </p>
          ) : null}
          {data.total ? (
            <ResponsiveDataList
              items={data.items}
              getKey={(item) => item.id}
              page={data.page}
              defaultPageSize={data.pageSize}
              totalItems={data.total}
              onPageChange={(page) => setPaging({ page, pageSize })}
              onPageSizeChange={(pageSize) => setPaging({ page: 1, pageSize })}
              renderDesktop={(items) => (
                <Table sortable={false}>
                  <TableHeader>
                    <TableRow>
                      {enableSku ? <TableHead>{t("sku")}</TableHead> : null}
                      <TableHead>{tCommon("product")}</TableHead>
                      <TableHead className="text-right">{t("onHand")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={item.id}>
                        {enableSku ? <TableCell>{item.sku}</TableCell> : null}
                        <TableCell className="font-medium">{item.name}</TableCell>
                        <TableCell className="text-right tabular-nums">{zero}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              renderMobile={(item) => (
                <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{item.name}</p>
                    {enableSku ? (
                      <p className="break-words text-xs text-muted-foreground">{item.sku}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs text-muted-foreground">{t("onHand")}</p>
                    <p className="text-sm font-semibold tabular-nums">{zero}</p>
                  </div>
                </div>
              )}
            />
          ) : (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
              {t("noCardsWithoutStockRows")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
