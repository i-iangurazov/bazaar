"use client";

import { isSuspiciousMMarketPrice } from "@/lib/mMarketPrice";
import { useLocale, useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogBody,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ChevronRightIcon } from "@/components/icons";
import { formatKgsMoney } from "@/lib/currencyDisplay";
import type { MarketReport, MarketRow } from "@/lib/mMarketBranches";
import { useCatalogReason } from "./draft-preview";

export function BranchSummaryLink({
  product,
  stores,
  storeId,
  open,
}: {
  product: MarketRow;
  stores: Map<string, string>;
  storeId: string;
  open: () => void;
}) {
  const t = useTranslations("mMarketDrafts.branches");
  const offers = product.branchOffers;
  const single =
    storeId === "all"
      ? offers.length === 1
        ? offers[0]
        : undefined
      : offers.find((b) => b.storeId === storeId);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={t("detail", { sku: product.sku })}
      onClick={open}
      className="h-auto min-h-9 justify-start whitespace-normal break-words px-1 py-1.5 text-left text-sm font-normal"
    >
      <span className="min-w-0 break-words">
        {single
          ? stores.get(single.storeId) +
            " · " +
            (single.hasVariantStock ? t("variants") : (single.quantity ?? "—"))
          : t("present", { count: product.storeIds.length, total: offers.length })}
      </span>
      <ChevronRightIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
    </Button>
  );
}

export function BranchDetails({
  product,
  stores,
  close,
}: {
  product: MarketRow;
  stores: MarketReport["stores"];
  close: () => void;
}) {
  const t = useTranslations("mMarketDrafts.branches");
  const p = useTranslations("mMarketPreparation");
  const c = useTranslations("mMarketDrafts.channel");
  const locale = useLocale();
  const reason = useCatalogReason();
  const shared = product.reasons.filter(
    (r) =>
      !["unavailable", "variantStock", "missingPrice", "suspiciousPrice", "quantity"].includes(r),
  );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle className="break-words">{product.name}</DialogTitle>
          <DialogDescription>
            {product.sku} · {t("readOnly")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 py-4 text-sm">
          {shared.length ? (
            <p className="text-muted-foreground">{shared.map(reason).join(" · ")}</p>
          ) : null}
          <div className="divide-y divide-border">
            {stores.map((store) => {
              const row = product.branchOffers.find((v) => v.storeId === store.id);
              if (!row) return null;
              const { price, quantity, hasVariantStock } = row;
              const problems = [];
              if (hasVariantStock) problems.push(p("issues.variantStock"));
              else if (quantity == null) problems.push(t("unknown"));
              else if (quantity <= 0) problems.push(t("out"));
              else if (!Number.isSafeInteger(quantity)) problems.push(reason("quantity"));
              if (price === null || price <= 0) problems.push(p("issues.missingPrice"));
              else if (isSuspiciousMMarketPrice(price)) problems.push(reason("suspiciousPrice"));
              return (
                <div key={store.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0 break-words font-medium">
                      {store.name}{" "}
                      <span className="text-xs text-muted-foreground">· {store.branchId}</span>
                    </span>
                    {product.selectedStores.includes(store.id) ? (
                      <span className="text-xs text-primary">{c("selected")}</span>
                    ) : null}
                  </div>
                  <dl className="mt-1 grid grid-cols-2 gap-3 tabular-nums">
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("price")}</dt>
                      <dd>{price === null ? "—" : formatKgsMoney(price, locale, null)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("balance")}</dt>
                      <dd>{quantity ?? "—"}</dd>
                    </div>
                  </dl>
                  {problems.length ? (
                    <p className="mt-1 text-sm text-destructive">{problems.join(" · ")}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
