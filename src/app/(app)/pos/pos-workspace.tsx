"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { inferRouterOutputs } from "@trpc/server";

import { PageHeader } from "@/components/page-header";
import { QueryErrorState } from "@/components/query-error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Modal, ModalFooter } from "@/components/ui/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import {
  currencySourceWithFallback,
  displayMoneyToKgs,
  formatKgsMoney,
} from "@/lib/currencyDisplay";
import { formatDateTime } from "@/lib/i18nFormat";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { usePosRegisterSelection } from "@/lib/usePosRegisterSelection";
import { useSse } from "@/lib/useSse";
import { useWorkspaceEntry, type WorkspaceEntry } from "@/lib/useWorkspaceEntry";
import type { AppRouter } from "@/server/trpc/routers/_app";

type RegisterList = inferRouterOutputs<AppRouter>["pos"]["registers"]["list"];

const createIdempotencyKey = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `pos-${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

const PosEntryPage = ({ entry }: { entry?: WorkspaceEntry }) => {
  const t = useTranslations("pos");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedStoreId = searchParams.get("store") ?? "";
  const { toast } = useToast();
  const trpcUtils = trpc.useUtils();

  const [openShiftDialogOpen, setOpenShiftDialogOpen] = useState(false);
  const [openingCash, setOpeningCash] = useState("");
  const [openingNote, setOpeningNote] = useState("");

  const registerList = trpcUtils.pos.registers.list;
  const seedRegisters = useCallback((data: RegisterList, fetchedAt: number) => {
    if (registerList.getData() === undefined) {
      registerList.setData(undefined, data, { updatedAt: fetchedAt });
    }
  }, [registerList]);
  const { data: initialRegisters, user, session } = useWorkspaceEntry(entry, seedRegisters);
  const registersQuery = trpc.pos.registers.list.useQuery(undefined, {
    enabled: initialRegisters === undefined,
    trpc: { abortOnUnmount: true },
  });
  const registers = registersQuery.data ?? initialRegisters;
  const registersLoading = registers === undefined && registersQuery.isLoading;
  const storesQuery = trpc.stores.list.useQuery();
  const storeOptions = useMemo(
    () =>
      Array.from(
        new Map(
          [
            ...(storesQuery.data ?? []),
            ...(registers ?? []).map((register) => register.store),
          ].map((store) => [store.id, store]),
        ).values(),
      ),
    [registers, storesQuery.data],
  );
  const availableRegisters = useMemo(
    () =>
      (registers ?? []).filter(
        (register) => !requestedStoreId || register.store.id === requestedStoreId,
      ),
    [registers, requestedStoreId],
  );
  const {
    registerId,
    selectRegister,
    issue: registerSelectionIssue,
    isReady: registerSelectionReady,
  } = usePosRegisterSelection({
    registers: availableRegisters,
    registersReady: registers !== undefined,
  });
  const entryQuery = trpc.pos.entry.useQuery(
    { registerId: registerId || undefined },
    {
      enabled: registerSelectionReady && Boolean(registerId),
      refetchOnMount: "always",
      refetchOnWindowFocus: true,
      staleTime: 0,
      trpc: { abortOnUnmount: true },
    },
  );

  const openShiftMutation = trpc.pos.shifts.open.useMutation({
    onSuccess: async (shift) => {
      const input = { registerId: shift.registerId };
      try {
        await Promise.all([
          trpcUtils.pos.entry.invalidate(input, { refetchType: "none" }),
          trpcUtils.pos.shifts.current.invalidate(input, { refetchType: "none" }),
          trpcUtils.pos.shifts.currentHeader.cancel(input),
        ]);
        await trpcUtils.pos.shifts.currentHeader.fetch(input, { staleTime: 0 });
      } catch {
        // The shift is already open. Checkout can retry the read on mount.
        void trpcUtils.pos.shifts.currentHeader
          .invalidate(input, { refetchType: "none" })
          .catch(() => undefined);
      }
      setOpenShiftDialogOpen(false);
      setOpeningCash("");
      setOpeningNote("");
      toast({ variant: "success", description: t("openShiftSuccess") });
      router.push(`/pos/sell?registerId=${shift.registerId}`);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  useEffect(() => {
    if (!registerSelectionIssue) {
      return;
    }
    toast({ description: t("entry.registerUnavailable") });
  }, [registerSelectionIssue, t, toast]);

  const role = user?.role;
  const currentCashierName = session?.user?.name || session?.user?.email || tCommon("notAvailable");
  const canManageRegisters = role === "ADMIN" || role === "MANAGER";
  const selectedRegister = useMemo(() => {
    if (!availableRegisters.length) {
      return null;
    }
    return availableRegisters.find((item) => item.id === registerId) ?? null;
  }, [registerId, availableRegisters]);
  const entryLoading = Boolean(selectedRegister && entryQuery.isLoading);

  const openShift =
    selectedRegister && entryQuery.data?.currentShift?.registerId === selectedRegister.id
      ? entryQuery.data.currentShift
      : null;
  const previousClosedShift = selectedRegister
    ? (entryQuery.data?.previousClosedShift ?? null)
    : null;
  const activeRegisterId = selectedRegister?.id ?? "";
  const formatStoreMoney = (amountKgs: number | string) =>
    formatKgsMoney(
      Number(amountKgs),
      locale,
      currencySourceWithFallback(openShift, selectedRegister?.store ?? null),
    );
  const formatPreviousShiftMoney = (amountKgs: number | string) =>
    formatKgsMoney(
      Number(amountKgs),
      locale,
      currencySourceWithFallback(
        previousClosedShift?.store ?? null,
        selectedRegister?.store ?? null,
      ),
    );

  useSse({
    "shift.opened": () => {
      void entryQuery.refetch();
    },
    "shift.closed": () => {
      void entryQuery.refetch();
    },
    "debt.settled": () => {
      void entryQuery.refetch();
    },
  });

  const handleOpenShift = async () => {
    if (!selectedRegister) {
      return;
    }
    const amount = Number(openingCash || "0");
    const amountKgs = displayMoneyToKgs(amount, selectedRegister.store);
    if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(amountKgs)) {
      toast({ variant: "error", description: t("entry.openingCashInvalid") });
      return;
    }
    await openShiftMutation.mutateAsync({
      registerId: selectedRegister.id,
      openingCashKgs: amountKgs,
      notes: openingNote.trim() || null,
      idempotencyKey: createIdempotencyKey(),
    });
  };

  return (
    <div className="space-y-6">
      <div className="hidden md:block">
        <PageHeader title={t("title")} subtitle={t("cashierSubtitle")} />
      </div>

      {storeOptions.length > 1 || requestedStoreId ? (
        <div className="max-w-sm space-y-1.5">
          <label htmlFor="pos-entry-store" className="text-xs font-medium text-muted-foreground">
            {tCommon("store")}
          </label>
          <Select
            value={requestedStoreId || "all"}
            onValueChange={(value) => {
              const params = new URLSearchParams(searchParams.toString());
              params.delete("registerId");
              if (value === "all") params.delete("store");
              else params.set("store", value);
              router.replace(`/pos?${params.toString()}`, { scroll: false });
            }}
          >
            <SelectTrigger id="pos-entry-store">
              <SelectValue placeholder={tCommon("selectStore")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tCommon("allStores")}</SelectItem>
              {storeOptions.map((store) => (
                <SelectItem key={store.id} value={store.id}>
                  {store.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {registersQuery.isError || entryQuery.isError ? (
        <QueryErrorState
          onRetry={() => {
            if (registersQuery.isError) void registersQuery.refetch();
            if (entryQuery.isError) void entryQuery.refetch();
          }}
        />
      ) : null}

      <section className="space-y-4 md:hidden">
        <div className="bazaar-admin-surface p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Badge variant={openShift ? "success" : "warning"}>
                {openShift ? t("entry.shiftOpen") : t("entry.shiftClosed")}
              </Badge>
              <h2 className="mt-3 text-xl font-semibold text-foreground">
                {openShift ? t("entry.readyToSell") : t("entry.openShiftTitle")}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {selectedRegister
                  ? `${selectedRegister.store.name} · ${selectedRegister.name} (${selectedRegister.code})`
                  : t("entry.selectRegister")}
              </p>
            </div>
            {registersLoading || entryLoading ? (
              <Spinner className="mt-1 h-5 w-5 text-muted-foreground" />
            ) : null}
          </div>

          {availableRegisters.length > 1 || (!registerId && availableRegisters.length > 0) ? (
            <div className="mt-4">
              <Select value={registerId} onValueChange={selectRegister}>
                <SelectTrigger aria-label={t("entry.register")} className="h-12">
                  <SelectValue placeholder={t("entry.selectRegister")} />
                </SelectTrigger>
                <SelectContent>
                  {availableRegisters.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.store.name} · {item.name} ({item.code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {registerSelectionIssue ? (
                <p role="alert" className="mt-2 text-sm text-warning">
                  {t("entry.registerUnavailable")}
                </p>
              ) : null}
            </div>
          ) : null}

          {!registersLoading && !registersQuery.isError && !availableRegisters.length ? (
            <div className="bazaar-admin-empty mt-4 min-h-[8rem] gap-2 text-sm">
              {t("entry.noRegisters")}
              {canManageRegisters ? (
                <Button className="mt-3 h-11 w-full" size="sm" asChild>
                  <Link href="/pos/registers">{t("registers.create")}</Link>
                </Button>
              ) : null}
              <Button variant="secondary" className="h-11 w-full" asChild>
                <Link href="/pos/shifts">{t("shifts.returnToShifts")}</Link>
              </Button>
            </div>
          ) : null}

          {openShift ? (
            <div className="mt-4 space-y-3">
              <Button className="h-14 w-full text-base" asChild>
                <Link href={`/pos/sell?registerId=${activeRegisterId}`}>{t("entry.sell")}</Link>
              </Button>
              <Button variant="secondary" className="h-11 w-full" asChild>
                <Link href={`/pos/shifts?registerId=${activeRegisterId}`}>
                  {t("shifts.closeShift")}
                </Link>
              </Button>
            </div>
          ) : selectedRegister ? (
            <Button
              className="mt-4 h-14 w-full text-base"
              onClick={() => setOpenShiftDialogOpen(true)}
              disabled={registersLoading || entryLoading || openShiftMutation.isLoading}
            >
              {openShiftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
              {t("entry.openShift")}
            </Button>
          ) : null}
        </div>

        {openShift ? (
          <div className="grid grid-cols-2 gap-2">
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">{t("entry.shiftOpenedAt")}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">
                {formatDateTime(openShift.openedAt, locale)}
              </p>
            </div>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">{t("entry.openingCash")}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">
                {formatStoreMoney(openShift.openingCashKgs)}
              </p>
            </div>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">{t("sell.cashier")}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">{currentCashierName}</p>
            </div>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">{t("entry.openedBy")}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">
                {openShift.openedBy.name}
              </p>
            </div>
          </div>
        ) : null}

        {previousClosedShift ? (
          <div className="bazaar-admin-mobile-card p-4 text-sm">
            <p className="font-semibold text-foreground">{t("entry.previousClosedShiftTitle")}</p>
            <p className="mt-1 text-muted-foreground">
              {formatDateTime(previousClosedShift.closedAt ?? previousClosedShift.openedAt, locale)}
              {" · "}
              {previousClosedShift.register.name} ({previousClosedShift.register.code})
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("entry.previousClosedShiftCounted")}
                </p>
                <p className="font-semibold text-foreground">
                  {previousClosedShift.closingCashCountedKgs === null
                    ? tCommon("notAvailable")
                    : formatPreviousShiftMoney(previousClosedShift.closingCashCountedKgs)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("entry.previousClosedShiftExpected")}
                </p>
                <p className="font-semibold text-foreground">
                  {previousClosedShift.expectedCashKgs === null
                    ? tCommon("notAvailable")
                    : formatPreviousShiftMoney(previousClosedShift.expectedCashKgs)}
                </p>
              </div>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" className="h-12" asChild>
            <Link href={`/pos/history?registerId=${activeRegisterId}`}>{t("entry.history")}</Link>
          </Button>
          <Button variant="secondary" className="h-12" asChild>
            <Link href={`/pos/shifts?registerId=${activeRegisterId}`}>{t("entry.shifts")}</Link>
          </Button>
          {canManageRegisters ? (
            <Button variant="secondary" className="h-12" asChild>
              <Link href="/pos/registers">{t("entry.registers")}</Link>
            </Button>
          ) : null}
          <Button
            variant="secondary"
            className="h-12 border-danger/20 bg-danger/10 text-danger hover:bg-danger/15 hover:text-danger"
            asChild
          >
            <Link href={`/pos/debts?registerId=${activeRegisterId}`}>{t("debts.title")}</Link>
          </Button>
        </div>
      </section>

      <div className="hidden gap-4 md:grid lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="bazaar-admin-surface">
          <CardContent className="space-y-5 p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-2">
                <Badge variant={openShift ? "success" : "warning"}>
                  {openShift ? t("entry.shiftOpen") : t("entry.shiftClosed")}
                </Badge>
                <h3 className="text-2xl font-semibold text-foreground">
                  {openShift ? t("entry.readyToSell") : t("entry.openShiftTitle")}
                </h3>
                <p className="max-w-xl text-sm text-muted-foreground">
                  {selectedRegister
                    ? `${selectedRegister.store.name} · ${selectedRegister.name} (${selectedRegister.code})`
                    : t("entry.selectRegister")}
                </p>
              </div>
              {availableRegisters.length > 1 || (!registerId && availableRegisters.length > 0) ? (
                <div className="w-full sm:max-w-xs">
                  <Select value={registerId} onValueChange={selectRegister}>
                    <SelectTrigger aria-label={t("entry.register")}>
                      <SelectValue placeholder={t("entry.selectRegister")} />
                    </SelectTrigger>
                    <SelectContent>
                      {availableRegisters.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.store.name} · {item.name} ({item.code})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {registerSelectionIssue ? (
                    <p role="alert" className="mt-2 text-sm text-warning">
                      {t("entry.registerUnavailable")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {!registersLoading && !registersQuery.isError && !availableRegisters.length ? (
              <div className="bazaar-admin-empty min-h-[8rem] items-start p-4 text-left">
                <p className="text-sm text-muted-foreground">{t("entry.noRegisters")}</p>
                {canManageRegisters ? (
                  <Button className="mt-3" size="sm" asChild>
                    <Link href="/pos/registers">{t("registers.create")}</Link>
                  </Button>
                ) : null}
              </div>
            ) : null}

            {entryLoading ? (
              <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="h-4 w-4" />
                {t("loading")}
              </div>
            ) : null}

            {selectedRegister ? (
              <div className="bazaar-admin-notice p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      {t("entry.previousClosedShiftTitle")}
                    </p>
                    {previousClosedShift ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatDateTime(
                          previousClosedShift.closedAt ?? previousClosedShift.openedAt,
                          locale,
                        )}
                        {" · "}
                        {previousClosedShift.register.name} ({previousClosedShift.register.code})
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("entry.previousClosedShiftEmpty")}
                      </p>
                    )}
                  </div>
                  {previousClosedShift ? (
                    <div className="grid gap-2 text-sm sm:grid-cols-3 sm:text-right">
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {t("entry.previousClosedShiftCounted")}
                        </p>
                        <p className="font-semibold text-foreground">
                          {previousClosedShift.closingCashCountedKgs === null
                            ? tCommon("notAvailable")
                            : formatPreviousShiftMoney(previousClosedShift.closingCashCountedKgs)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {t("entry.previousClosedShiftExpected")}
                        </p>
                        <p className="font-semibold text-foreground">
                          {previousClosedShift.expectedCashKgs === null
                            ? tCommon("notAvailable")
                            : formatPreviousShiftMoney(previousClosedShift.expectedCashKgs)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {t("entry.previousClosedShiftClosedBy")}
                        </p>
                        <p className="font-semibold text-foreground">
                          {previousClosedShift.closedBy?.name ?? tCommon("notAvailable")}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {selectedRegister && !openShift ? (
              <Button
                className="h-12 w-full text-base sm:w-auto"
                onClick={() => setOpenShiftDialogOpen(true)}
              >
                {t("entry.openShift")}
              </Button>
            ) : null}

            {openShift ? (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="bazaar-admin-info-tile">
                    <p className="text-xs text-muted-foreground">{t("entry.shiftOpenedAt")}</p>
                    <p className="text-sm font-medium text-foreground">
                      {formatDateTime(openShift.openedAt, locale)}
                    </p>
                  </div>
                  <div className="bazaar-admin-info-tile">
                    <p className="text-xs text-muted-foreground">{t("entry.openingCash")}</p>
                    <p className="text-sm font-medium text-foreground">
                      {formatStoreMoney(openShift.openingCashKgs)}
                    </p>
                  </div>
                  <div className="bazaar-admin-info-tile">
                    <p className="text-xs text-muted-foreground">{t("sell.cashier")}</p>
                    <p className="text-sm font-medium text-foreground">{currentCashierName}</p>
                  </div>
                  <div className="bazaar-admin-info-tile">
                    <p className="text-xs text-muted-foreground">{t("entry.openedBy")}</p>
                    <p className="text-sm font-medium text-foreground">{openShift.openedBy.name}</p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button className="h-11 w-full sm:w-auto" asChild>
                    <Link href={`/pos/sell?registerId=${activeRegisterId}`}>{t("entry.sell")}</Link>
                  </Button>
                  <Button variant="secondary" className="h-11 w-full sm:w-auto" asChild>
                    <Link href={`/pos/shifts?registerId=${activeRegisterId}`}>
                      {t("shifts.closeShift")}
                    </Link>
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="bazaar-admin-surface">
          <CardHeader className="bazaar-admin-section-header">
            <CardTitle>{t("entry.quickActionsTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {!openShift ? <Button disabled>{t("entry.sell")}</Button> : null}
            <Button variant="secondary" asChild>
              <Link href={`/pos/history?registerId=${activeRegisterId}`}>{t("entry.history")}</Link>
            </Button>
            <Button variant="secondary" asChild>
              <Link href={`/pos/shifts?registerId=${activeRegisterId}`}>{t("entry.shifts")}</Link>
            </Button>
            {canManageRegisters ? (
              <Button variant="secondary" asChild>
                <Link href="/pos/registers">{t("entry.registers")}</Link>
              </Button>
            ) : null}
            <Button
              variant="secondary"
              className="border-danger/20 bg-danger/10 text-danger hover:bg-danger/15 hover:text-danger"
              asChild
            >
              <Link href={`/pos/debts?registerId=${activeRegisterId}`}>{t("debts.title")}</Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      <Modal
        open={openShiftDialogOpen}
        onOpenChange={(open) => {
          if (!open && !openShiftMutation.isLoading) {
            setOpenShiftDialogOpen(false);
          }
        }}
        title={t("entry.openShiftTitle")}
        subtitle={
          selectedRegister ? `${selectedRegister.store.name} · ${selectedRegister.name}` : undefined
        }
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleOpenShift();
          }}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground">{t("entry.openingCash")}</label>
            <Input
              value={openingCash}
              aria-label={t("entry.openingCash")}
              onChange={(event) => setOpeningCash(event.target.value)}
              placeholder={t("entry.openingCashPlaceholder")}
              inputMode="decimal"
              autoFocus
            />
          </div>
          <div className="bazaar-admin-notice text-sm">
            <p className="font-medium text-foreground">{t("entry.previousClosedShiftTitle")}</p>
            {previousClosedShift ? (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <p className="text-muted-foreground">
                  {t("entry.previousClosedShiftClosedAt")}:{" "}
                  <span className="text-foreground">
                    {formatDateTime(
                      previousClosedShift.closedAt ?? previousClosedShift.openedAt,
                      locale,
                    )}
                  </span>
                </p>
                <p className="text-muted-foreground">
                  {t("entry.previousClosedShiftCounted")}:{" "}
                  <span className="text-foreground">
                    {previousClosedShift.closingCashCountedKgs === null
                      ? tCommon("notAvailable")
                      : formatPreviousShiftMoney(previousClosedShift.closingCashCountedKgs)}
                  </span>
                </p>
                <p className="text-muted-foreground">
                  {t("entry.previousClosedShiftExpected")}:{" "}
                  <span className="text-foreground">
                    {previousClosedShift.expectedCashKgs === null
                      ? tCommon("notAvailable")
                      : formatPreviousShiftMoney(previousClosedShift.expectedCashKgs)}
                  </span>
                </p>
                <p className="text-muted-foreground">
                  {t("entry.previousClosedShiftClosedBy")}:{" "}
                  <span className="text-foreground">
                    {previousClosedShift.closedBy?.name ?? tCommon("notAvailable")}
                  </span>
                </p>
              </div>
            ) : (
              <p className="mt-1 text-muted-foreground">{t("entry.previousClosedShiftEmpty")}</p>
            )}
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground">{t("entry.openingNote")}</label>
            <Textarea
              value={openingNote}
              aria-label={t("entry.openingNote")}
              onChange={(event) => setOpeningNote(event.target.value)}
              placeholder={t("entry.openingNotePlaceholder")}
              rows={3}
            />
          </div>
          <ModalFooter>
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setOpenShiftDialogOpen(false)}
              disabled={openShiftMutation.isLoading}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={openShiftMutation.isLoading}
            >
              {openShiftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
              {t("entry.openShift")}
            </Button>
          </ModalFooter>
        </form>
      </Modal>
    </div>
  );
};

export default PosEntryPage;
