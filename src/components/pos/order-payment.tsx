"use client";

import { useRef, useState } from "react";
import type { inferRouterInputs } from "@trpc/server";
import { useLocale, useTranslations } from "next-intl";
import { useSession } from "next-auth/react";

import { AddIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { baseAccountingCurrency, formatKgsMoney, type CurrencySource } from "@/lib/currencyDisplay";
import { minorUnitsToMoney, moneyToMinorUnits } from "@/lib/moneyInput";
import { useNativePlatform } from "@/lib/native/useNativePlatform";
import { reportError } from "@/lib/reporting";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "@/server/trpc/routers/_app";

import { OrderReturn } from "./order-return";

const paymentMethods = ["CASH", "CARD", "TRANSFER", "OTHER"] as const;
type PaymentMethod = (typeof paymentMethods)[number];
type AdditionalPayment = { method: PaymentMethod | ""; amount: string };
type PaymentRequest = inferRouterInputs<AppRouter>["salesOrders"]["recordPayment"];

function positiveMinorUnits(input: string) {
  const amount = Number(input);
  const minor = moneyToMinorUnits(amount);
  return minor !== null && Number.isSafeInteger(minor) && minor > 0 &&
    minorUnitsToMoney(minor) === amount ? minor : null;
}

export function OrderPayment({
  customerOrderId,
  onPaid,
  currency,
}: {
  customerOrderId: string;
  onPaid: () => void;
  currency: CurrencySource;
}) {
  const t = useTranslations("salesOrders.payment");
  const errors = useTranslations("errors");
  const locale = useLocale();
  const platform = useNativePlatform();
  const { data: session } = useSession();
  const query = trpc.salesOrders.paymentInfo.useQuery({ customerOrderId });
  const [shiftId, setShiftId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [additional, setAdditional] = useState<AdditionalPayment | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const pendingRequest = useRef<PaymentRequest | null>(null);
  const pay = trpc.salesOrders.recordPayment.useMutation({
    onSuccess: async () => {
      pendingRequest.current = null;
      setAmount("");
      setAdditional(null);
      try {
        await query.refetch();
      } finally {
        setSubmitted(false);
        onPaid();
      }
    },
    onError: (error) => {
      const status = error.data?.httpStatus;
      if (status && status < 500 &&
          !["requestInProgress", "idempotencyKeyPayloadMismatch"].includes(error.message)) {
        pendingRequest.current = null;
        setSubmitted(false);
        void query.refetch();
      }
    },
  });

  const data = query.data;
  if (!data) return query.error ? <p role="alert">{reportError(errors, query.error)}</p> : null;

  const canRecord = ["ADMIN", "MANAGER", "CASHIER"].includes(session?.user?.role ?? "");
  const canSplit = platform === "web";
  const selectedShift = data.shifts.find((shift) => shift.id === shiftId)?.id ??
    data.shifts[0]?.id ?? "";
  const firstInput = amount || (additional ? "" : String(data.remainingKgs));
  const firstMinor = positiveMinorUnits(firstInput);
  const secondMinor = additional ? positiveMinorUnits(additional.amount) : null;
  const totalMinor = firstMinor !== null && (!additional || secondMinor !== null)
    ? firstMinor + (secondMinor ?? 0)
    : null;
  const remainingMinor = moneyToMinorUnits(data.remainingKgs) ?? 0;
  const exceedsRemaining = totalMinor !== null && totalMinor > remainingMinor;
  const invalidAmount = (Boolean(firstInput) && firstMinor === null) ||
    (Boolean(additional?.amount) && secondMinor === null);
  const secondPart = additional?.method && additional.method !== method && secondMinor !== null
    ? { method: additional.method, amountKgs: minorUnitsToMoney(secondMinor) }
    : null;
  const ready = Boolean(selectedShift && totalMinor !== null && !exceedsRemaining &&
    (!additional || secondPart));
  const actualPayments = data.actualPayments ?? [];

  // Entries remain in KGS. Saved amounts use the order's currency snapshot.
  const money = (valueKgs: number) => formatKgsMoney(valueKgs, locale, currency);
  const inputMoney = (valueMinor: number) =>
    formatKgsMoney(minorUnitsToMoney(valueMinor), locale, baseAccountingCurrency);
  const methodOptions = (excluded?: PaymentMethod | "") => paymentMethods.map((option) => (
    <option key={option} value={option} disabled={option === excluded}>{t(option)}</option>
  ));

  const submit = () => {
    if (pay.isLoading) return;
    if (pendingRequest.current) {
      // Network failures can occur after a save. Replay the same amounts and key.
      pay.mutate(pendingRequest.current);
      return;
    }
    if (!ready || firstMinor === null) return;
    const common = { customerOrderId, shiftId: selectedShift, idempotencyKey: crypto.randomUUID() };
    const first = { method, amountKgs: minorUnitsToMoney(firstMinor) };
    const request: PaymentRequest = secondPart
      ? { ...common, payments: [first, secondPart] }
      : { ...common, ...first };
    pendingRequest.current = request;
    setSubmitted(true);
    pay.mutate(request);
  };

  const selectClass = "mt-1 h-10 w-full rounded-md border bg-background px-2 disabled:opacity-50";

  return (
    <Card>
      <CardHeader><CardTitle>{t("title")}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p>{data.hasEvidence ? t("received", { amount: money(data.actualPaidKgs) }) : t("unknown")}</p>
        {canSplit && actualPayments.length > 1 ? (
          <dl className="grid gap-x-4 gap-y-1 text-sm text-muted-foreground sm:grid-cols-2">
            {actualPayments.map(({ method: recordedMethod, amountKgs }) => (
              <div key={recordedMethod} className="flex justify-between gap-3">
                <dt>{t(recordedMethod)}</dt>
                <dd className="shrink-0 tabular-nums">{money(amountKgs)}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {data.hasEvidence && data.offsetKgs > 0 ? (
          <>
            <p>{t("offsetSettled", { amount: money(data.offsetKgs) })}</p>
            <p>{t("settledTotal", { amount: money(data.paidKgs) })}</p>
          </>
        ) : null}
        {canSplit && data.canPay && data.remainingKgs > 0 ? (
          <dl className="flex justify-between gap-3 font-medium">
            <dt>{t("remaining")}</dt>
            <dd className="shrink-0 tabular-nums">{money(data.remainingKgs)}</dd>
          </dl>
        ) : null}
        {canRecord && data.canPay && (data.remainingKgs > 0 || submitted) ? (
          <>
            <p className="text-sm text-muted-foreground">{t("actualMoney")}</p>
            {!data.shifts.length ? (
              <p>{t("openShiftRequired")}</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="min-w-0 text-sm">
                    {t("register")}
                    <select
                      className={selectClass}
                      value={selectedShift}
                      disabled={submitted}
                      onChange={(event) => setShiftId(event.target.value)}
                    >
                      {data.shifts.map((shift) => <option key={shift.id} value={shift.id}>{shift.name}</option>)}
                    </select>
                  </label>
                  <label className="min-w-0 text-sm">
                    {t("method")}
                    <select
                      className={selectClass}
                      value={method}
                      disabled={submitted}
                      onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                    >
                      {methodOptions(additional?.method)}
                    </select>
                  </label>
                  <label className="min-w-0 text-sm">
                    {t("amountKgs")}
                    <Input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0.01"
                      max={data.remainingKgs}
                      value={firstInput}
                      disabled={submitted}
                      onChange={(event) => setAmount(event.target.value)}
                    />
                  </label>
                  {additional ? (
                    <>
                      <label className="min-w-0 text-sm sm:col-start-2">
                        {t("secondMethod")}
                        <select
                          className={selectClass}
                          value={additional.method}
                          disabled={submitted}
                          onChange={(event) => setAdditional({
                            ...additional,
                            method: event.target.value as AdditionalPayment["method"],
                          })}
                        >
                          <option value="" disabled>{t("chooseMethod")}</option>
                          {methodOptions(method)}
                        </select>
                      </label>
                      <label className="min-w-0 text-sm">
                        {t("secondAmountKgs")}
                        <Input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0.01"
                          max={data.remainingKgs}
                          value={additional.amount}
                          disabled={submitted}
                          onChange={(event) => setAdditional({ ...additional, amount: event.target.value })}
                        />
                      </label>
                    </>
                  ) : null}
                </div>
                {canSplit ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={submitted}
                    onClick={() => setAdditional(additional ? null : { method: "", amount: "" })}
                  >
                    {additional ? null : <AddIcon className="h-4 w-4" aria-hidden />}
                    {t(additional ? "removeMethod" : "addMethod")}
                  </Button>
                ) : null}
                {canSplit && !submitted && (invalidAmount || exceedsRemaining) ? (
                  <p role="alert" className="text-sm text-destructive">
                    {invalidAmount ? t("invalidAmount") : errors("salesOrderPaymentAboveBalance")}
                  </p>
                ) : null}
                {additional && !submitted && totalMinor !== null && !exceedsRemaining ? (
                  <dl aria-live="polite" className="space-y-1 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
                    <div className="flex justify-between gap-3 font-medium">
                      <dt>{t("paymentTotal")}</dt>
                      <dd className="shrink-0 tabular-nums">{inputMoney(totalMinor)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 text-muted-foreground">
                      <dt>{t("remainingAfterPayment")}</dt>
                      <dd className="shrink-0 tabular-nums">{inputMoney(remainingMinor - totalMinor)}</dd>
                    </div>
                  </dl>
                ) : null}
              </>
            )}
            <Button
              type="button"
              disabled={pay.isLoading || (!submitted && !ready)}
              onClick={submit}
              className="max-sm:w-full"
            >
              {t(submitted ? "retry" : "confirm")}
            </Button>
            {pay.error ? <p role="alert" className="text-destructive">{reportError(errors, pay.error)}</p> : null}
          </>
        ) : null}
        {canRecord && data.canReturn ? (
          <OrderReturn
            customerOrderId={customerOrderId}
            lines={data.returnLines}
            shifts={data.shifts}
            onReturned={() => { void query.refetch(); onPaid(); }}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
