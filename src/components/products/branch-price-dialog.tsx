"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";

import { ArrowRightIcon } from "@/components/icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Modal } from "@/components/ui/modal";
import { PriceInput } from "@/components/ui/price-input";
import { Spinner } from "@/components/ui/spinner";
import { baseAccountingCurrency, formatKgsMoney } from "@/lib/currencyDisplay";
import { parsePriceInput } from "@/lib/priceInput";
import { translateError } from "@/lib/translateError";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "@/server/trpc/routers/_app";

type NamedItem = { id: string; name: string };
type PreviewInput = inferRouterInputs<AppRouter>["storePrices"]["previewBranchPrices"];
type Preview = inferRouterOutputs<AppRouter>["storePrices"]["previewBranchPrices"];
type PriceKind = "retail" | "wholesale";

type BranchPriceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceStoreId: string;
  sourceStoreName: string;
  products: NamedItem[];
  stores: NamedItem[];
  wholesaleEnabled: boolean;
  getReturnFocus?: () => HTMLElement | null;
  onApplied: (updated: number) => void;
};

function readPrice(draft: string) {
  if (!draft.trim()) return undefined;
  const price = parsePriceInput(draft);
  return price !== null && price >= 0 && price <= 9_999_999_999.99 ? price : null;
}

export function BranchPriceDialog({ open, ...props }: BranchPriceDialogProps) {
  return open ? <BranchPriceDialogContent {...props} /> : null;
}

function BranchPriceDialogContent({
  onOpenChange,
  sourceStoreId,
  sourceStoreName,
  products,
  stores,
  wholesaleEnabled,
  getReturnFocus,
  onApplied,
}: Omit<BranchPriceDialogProps, "open">) {
  const t = useTranslations("products.branchPrices");
  const productLabels = useTranslations("products");
  const common = useTranslations("common");
  const errorLabels = useTranslations("errors");
  const locale = useLocale();
  const formId = useId();
  const stepStart = useRef<HTMLElement>(null);
  const [targetStoreIds, setTargetStoreIds] = useState<string[]>([]);
  const [draft, setDraft] = useState({ retail: "", wholesale: "" });
  const [copy, setCopy] = useState({ retail: false, wholesale: false });
  const [review, setReview] = useState<{
    input: PreviewInput;
    result: Preview;
    idempotencyKey: string;
  } | null>(null);
  const [updated, setUpdated] = useState<number | null>(null);

  const previewMutation = trpc.storePrices.previewBranchPrices.useMutation();
  const applyMutation = trpc.storePrices.applyBranchPrices.useMutation();
  const busy = previewMutation.isLoading || applyMutation.isLoading;
  const single = products.length === 1;
  const priceFields: PriceKind[] = wholesaleEnabled ? ["retail", "wholesale"] : ["retail"];
  const availableStores = stores.filter((store) => single || store.id !== sourceStoreId);
  const prices = {
    retail: readPrice(draft.retail),
    wholesale: wholesaleEnabled ? readPrice(draft.wholesale) : undefined,
  };
  const exceedsLimit =
    products.length > 5000 ||
    targetStoreIds.length > 100 ||
    products.length * targetStoreIds.length > 100_000;
  const canReview = Boolean(
    sourceStoreId && products.length && targetStoreIds.length && !exceedsLimit &&
      (single
        ? priceFields.some((kind) => prices[kind] !== undefined) &&
          priceFields.every((kind) => prices[kind] !== null)
        : copy.retail || (wholesaleEnabled && copy.wholesale)),
  );
  const reviewStale = applyMutation.error?.message === "branchPriceReviewStale";
  const operationError = previewMutation.error ?? applyMutation.error;
  const phase = updated !== null ? "success" : review ? "review" : "form";

  useEffect(() => {
    stepStart.current?.focus();
  }, [phase]);

  function priceLabel(kind: PriceKind) {
    return productLabels(kind === "retail" ? "retailPrice" : "wholesalePrice");
  }

  async function requestReview(input: PreviewInput) {
    try {
      const result = await previewMutation.mutateAsync(input);
      setReview({ input, result, idempotencyKey: crypto.randomUUID() });
      applyMutation.reset();
    } catch {
      // The mutation error is displayed inline with the existing selection.
    }
  }

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canReview || busy) return;
    void requestReview({
      sourceStoreId,
      targetStoreIds,
      productIds: products.map((product) => product.id),
      change: single
        ? {
            kind: "SET",
            retailPriceKgs: prices.retail ?? undefined,
            wholesalePriceKgs: prices.wholesale ?? undefined,
          }
        : { kind: "COPY", retail: copy.retail, wholesale: wholesaleEnabled && copy.wholesale },
    });
  }

  async function applyPrices() {
    if (!review || review.result.updated === 0 || busy || reviewStale) return;
    let result;
    try {
      result = await applyMutation.mutateAsync({
        ...review.input,
        reviewKey: review.result.reviewKey,
        idempotencyKey: review.idempotencyKey,
      });
    } catch {
      // Reusing the confirmed request and its key is safe after a lost response.
      return;
    }
    setUpdated(result.updated);
    onApplied(result.updated);
  }

  function backToForm() {
    setReview(null);
    previewMutation.reset();
    applyMutation.reset();
  }

  const money = (value: number | null) =>
    value === null ? t("priceUnset") : formatKgsMoney(value, locale, baseAccountingCurrency);
  const namesByStoreId = new Map(review?.result.stores.map((store) => [store.storeId, store.name]));

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!busy) onOpenChange(open);
      }}
      title={t("title")}
      subtitle={single ? products[0].name : t("productCount", { count: products.length })}
      className="sm:max-w-2xl sm:rounded-xl"
      headerClassName="[&>div]:min-w-0 [&>div]:break-words"
      returnFocusRef={{
        get current() {
          return getReturnFocus?.() ?? null;
        },
      }}
      mobileSheet
      footer={
        <div
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5"
          data-mobile-keyboard-actions
        >
          {phase === "success" ? (
            <Button type="button" onClick={() => onOpenChange(false)}>
              {common("close")}
            </Button>
          ) : review ? (
            <>
              <Button type="button" variant="secondary" disabled={busy} onClick={backToForm}>
                {common("back")}
              </Button>
              {reviewStale ? (
                <Button type="button" disabled={busy} onClick={() => void requestReview(review.input)}>
                  {previewMutation.isLoading && <Spinner className="h-4 w-4" />}
                  {t("reviewAgain")}
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={busy || review.result.updated === 0}
                  onClick={() => void applyPrices()}
                >
                  {applyMutation.isLoading && <Spinner className="h-4 w-4" />}
                  {applyMutation.isLoading
                    ? common("saving")
                    : t(applyMutation.error ? "retrySave" : "save")}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                {common("cancel")}
              </Button>
              <Button
                type="submit"
                form={formId}
                disabled={busy || !canReview}
                data-mobile-keyboard-submit
              >
                {previewMutation.isLoading && <Spinner className="h-4 w-4" />}
                {previewMutation.isLoading ? t("reviewing") : t("review")}
              </Button>
            </>
          )}
        </div>
      }
    >
      {updated !== null ? (
        <Alert variant="success">
          <h3
            ref={(element) => { stepStart.current = element; }}
            tabIndex={-1}
            className="es-alert__title focus:outline-none"
          >
            {t("saved")}
          </h3>
          <AlertDescription>{t("updateCount", { count: updated })}</AlertDescription>
        </Alert>
      ) : review ? (
        <div className="space-y-4">
          <div>
            <h3
              ref={(element) => { stepStart.current = element; }}
              tabIndex={-1}
              className="font-semibold focus:outline-none"
            >
              {t("reviewTitle")}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {review.result.updated
                ? t("updateCount", { count: review.result.updated })
                : t("noUpdates")}
            </p>
          </div>
          <ul className="overflow-hidden rounded-lg border border-border divide-y divide-border">
            {review.result.stores.map((store) => (
              <li key={store.storeId} className="space-y-1 px-3 py-3">
                <h4 className="break-words text-sm font-semibold">{store.name}</h4>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <li className="font-medium text-foreground">
                    {t("storeUpdated", { count: store.updatedProducts })}
                  </li>
                  {store.missingProducts > 0 && (
                    <li>{t("storeMissing", { count: store.missingProducts })}</li>
                  )}
                  {store.protectedFields > 0 && (
                    <li>{t("storeProtected", { count: store.protectedFields })}</li>
                  )}
                  {store.missingSourceFields > 0 && (
                    <li>{t("sourcePriceMissing", { count: store.missingSourceFields })}</li>
                  )}
                  {store.unchangedProducts > 0 && (
                    <li>{t("storeUnchanged", { count: store.unchangedProducts })}</li>
                  )}
                </ul>
              </li>
            ))}
          </ul>
          {review.result.examples.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-sm font-semibold">{t("examples")}</h4>
              <ul className="space-y-2">
                {review.result.examples.map((example) => (
                  <li
                    key={`${example.storeId}:${example.productId}`}
                    className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm"
                  >
                    <p className="break-words font-medium">{example.productName}</p>
                    <p className="break-words text-xs text-muted-foreground">
                      {[namesByStoreId.get(example.storeId), example.sku].filter(Boolean).join(" · ")}
                    </p>
                    <dl className="space-y-1">
                      {priceFields.map((kind) => {
                        const change = example[kind];
                        if (!change) return null;
                        const before = money(change.before);
                        const after = money(change.after);
                        return (
                          <div key={kind} className="flex flex-wrap items-center justify-between gap-x-3">
                            <dt className="text-muted-foreground">{priceLabel(kind)}</dt>
                            <dd className="flex items-center gap-1.5 tabular-nums">
                              <span className="sr-only">{t("priceChange", { before, after })}</span>
                              <span aria-hidden className="text-muted-foreground">{before}</span>
                              <ArrowRightIcon aria-hidden className="h-3.5 w-3.5 shrink-0" />
                              <span aria-hidden className="font-semibold">{after}</span>
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <form
          id={formId}
          ref={(element) => { stepStart.current = element; }}
          tabIndex={-1}
          onSubmit={submitForm}
          className="space-y-4 focus:outline-none"
        >
          {!single && (
            <div className="rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
              <span className="text-muted-foreground">{t("sourceStore")}</span>
              <p className="break-words font-medium">{sourceStoreName}</p>
            </div>
          )}
          <fieldset disabled={busy} className="min-w-0 space-y-2">
            <legend className="text-sm font-semibold">{t("targetStores")}</legend>
            {availableStores.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {availableStores.map((store, index) => {
                  const id = `${formId}-store-${index}`;
                  const checked = targetStoreIds.includes(store.id);
                  return (
                    <label
                      key={store.id}
                      htmlFor={id}
                      className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-sm has-[[data-state=checked]]:border-primary/40 has-[[data-state=checked]]:bg-primary/5"
                    >
                      <Checkbox
                        id={id}
                        disabled={busy}
                        checked={checked}
                        onCheckedChange={(selected) => {
                          previewMutation.reset();
                          setTargetStoreIds((previous) => selected === true
                            ? [...previous, store.id]
                            : previous.filter((storeId) => storeId !== store.id));
                        }}
                      />
                      <span className="min-w-0 break-words">
                        <span className="font-medium">{store.name}</span>
                        {store.id === sourceStoreId && (
                          <span className="block text-xs text-muted-foreground">{t("currentStore")}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("noStores")}</p>
            )}
          </fieldset>
          <fieldset disabled={busy} className="min-w-0 space-y-2">
            <legend className="text-sm font-semibold">{t(single ? "newPrices" : "copyPrices")}</legend>
            <p className="text-sm text-muted-foreground">{t(single ? "setHint" : "copyHint")}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {priceFields.map((kind) => {
                const id = `${formId}-${kind}`;
                const invalid = prices[kind] === null;
                return single ? (
                  <div key={kind} className="space-y-1.5">
                    <label htmlFor={id} className="text-sm font-medium">{priceLabel(kind)}</label>
                    <PriceInput
                      id={id}
                      value={draft[kind]}
                      enterKeyHint="done"
                      autoComplete="off"
                      aria-invalid={invalid || undefined}
                      aria-describedby={invalid ? `${id}-error` : undefined}
                      onChange={(event) => {
                        previewMutation.reset();
                        setDraft({ ...draft, [kind]: event.target.value });
                      }}
                    />
                    {invalid && <p id={`${id}-error`} className="text-xs text-danger">{t("invalidPrice")}</p>}
                  </div>
                ) : (
                  <label
                    key={kind}
                    htmlFor={id}
                    className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-sm font-medium has-[[data-state=checked]]:border-primary/40 has-[[data-state=checked]]:bg-primary/5"
                  >
                    <Checkbox
                      id={id}
                      disabled={busy}
                      checked={copy[kind]}
                      onCheckedChange={(checked) => {
                        previewMutation.reset();
                        setCopy({ ...copy, [kind]: checked === true });
                      }}
                    />
                    {priceLabel(kind)}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <p className="text-sm text-muted-foreground">{t("scopeHint")}</p>
          {exceedsLimit && <Alert variant="warning"><AlertDescription>{t("limit")}</AlertDescription></Alert>}
        </form>
      )}
      {operationError && (
        <Alert className="mt-4" role="alert" variant={reviewStale ? "warning" : "destructive"}>
          <AlertDescription>
            {translateError(errorLabels, operationError)}
          </AlertDescription>
        </Alert>
      )}
    </Modal>
  );
}
