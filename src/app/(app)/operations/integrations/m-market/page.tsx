"use client";
import {
  MarketplacePlanNotice,
  MarketplaceSubscriptionFailure,
} from "@/components/billing/marketplace-plan-notice";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { MMarketEnvironment, MMarketExportJobStatus } from "@prisma/client";

import { PageHeader } from "@/components/page-header";
import { QueryErrorState } from "@/components/query-error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { IconButton } from "@/components/ui/icon-button";
import { ImportReview } from "./import-review";
import { FormActions, FormGrid } from "@/components/form-layout";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { IntegrationsIcon, ViewIcon, DownloadIcon } from "@/components/icons";

import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/i18nFormat";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { MMarketPhotoIssue } from "./photo-preview";
import { MMarketCatalogPreparation } from "./catalog-preparation";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
const statusBadgeVariant = (status: MMarketExportJobStatus) => {
  if (status === MMarketExportJobStatus.DONE) {
    return "success" as const;
  }
  if (
    status === MMarketExportJobStatus.FAILED ||
    status === MMarketExportJobStatus.TIMED_OUT ||
    status === MMarketExportJobStatus.RATE_LIMITED
  ) {
    return "danger" as const;
  }
  if (
    status === MMarketExportJobStatus.RUNNING ||
    status === MMarketExportJobStatus.COMPLETED_WITH_ERRORS
  ) {
    return "warning" as const;
  }
  return "muted" as const;
};

const MMarketSettingsPage = () => {
  const t = useTranslations("mMarketSettings");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");

  const locale = useLocale();
  const { data: session } = useSession();
  const { toast } = useToast();

  const trpcUtils = trpc.useUtils();

  const role = session?.user?.role ?? "STAFF";
  const canView = role === "ADMIN" || role === "MANAGER";
  const settingsQuery = trpc.mMarket.settings.useQuery(undefined, { enabled: canView });
  const canEdit = canView && settingsQuery.data?.canConfigure === true;
  const { confirm, confirmDialog } = useConfirmDialog();
  const b = useTranslations("mMarketDrafts.branches");
  const jobsQuery = trpc.mMarket.jobs.useQuery(
    { limit: 100 },
    {
      enabled: canView,
      refetchInterval: (data) =>
        data?.some(
          (job) =>
            job.status === MMarketExportJobStatus.QUEUED ||
            job.status === MMarketExportJobStatus.RUNNING,
        )
          ? 5_000
          : false,
    },
  );
  const saveConnectionMutation = trpc.mMarket.saveConnection.useMutation({
    onSuccess: async () => {
      setShowApiToken(false);
      setApiToken(undefined);
      setEditingToken(false);
      await Promise.all([settingsQuery.refetch(), jobsQuery.refetch()]);
      toast({ variant: "success", description: t("connection.saved") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const refreshMappings = trpc.mMarket.drafts.catalogRefresh.useMutation({
    retry: false,
    onError: (error) => toast({ variant: "error", description: translateError(tErrors, error) }),
    onSettled: () => trpcUtils.mMarket.drafts.catalogPage.invalidate(),
  });
  const saveMappingsMutation = trpc.mMarket.saveBranchMappings.useMutation({
    onSuccess: async () => {
      setMappingEdits({});
      refreshMappings.mutate();
      const saved = await settingsQuery.refetch();
      if (!saved.isError && saved.data?.integration.configured && !editingToken) setTab("catalog");
      toast({ variant: "success", description: t("branches.saved") });
    },
    onError: (error) => {
      if (error.data?.code === "CONFLICT") void settingsQuery.refetch();
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const validateLocalMutation = trpc.mMarket.validateLocal.useMutation({
    onSuccess: (result) => {
      const missingMappings = Math.max(0, result.totalStores - result.mappedStores);
      const hasMissingMappings = missingMappings > 0;
      const hasToken = result.hasToken;
      let description = t("connection.validateReady");
      if (!result.ready) {
        if (!hasToken && hasMissingMappings) {
          description = t("connection.validateMissingTokenAndMappings", { count: missingMappings });
        } else if (!hasToken) {
          description = t("connection.validateMissingToken");
        } else if (hasMissingMappings) {
          description = t("connection.validateMissingMappings", { count: missingMappings });
        } else {
          description = t("connection.validateNotReady");
        }
      }
      toast({
        variant: result.ready ? "success" : "info",
        description,
      });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const [environment, setEnvironment] = useState<MMarketEnvironment>(MMarketEnvironment.PROD);
  const [apiToken, setApiToken] = useState<string>();
  const [editingToken, setEditingToken] = useState(false);
  const [showApiToken, setShowApiToken] = useState(false);
  const cancelTokenEdit = () => {
    setEditingToken(false);
    setEnvironment(settingsQuery.data?.integration.environment ?? MMarketEnvironment.PROD);
    setShowApiToken(false);
    setApiToken(undefined);
  };
  const [mappingEdits, setMappingEdits] = useState<Record<string, { from: string; value: string }>>(
    {},
  );
  const stores = settingsQuery.data?.stores ?? [];
  const branchMappings = Object.fromEntries(
    stores.map((row) => [row.storeId, mappingEdits[row.storeId]?.value ?? row.mmarketBranchId]),
  );
  const mappingConflict = Object.entries(mappingEdits).some(
    ([id, edit]) => stores.find((row) => row.storeId === id)?.mmarketBranchId !== edit.from,
  );
  const dirty = stores.some((row) => branchMappings[row.storeId].trim() !== row.mmarketBranchId);
  const saving = saveConnectionMutation.isLoading || saveMappingsMutation.isLoading;
  const hasActiveExportJob =
    jobsQuery.data?.some(
      (job) =>
        job.status === MMarketExportJobStatus.QUEUED ||
        job.status === MMarketExportJobStatus.RUNNING,
    ) ?? false;

  useEffect(() => {
    const integration = settingsQuery.data?.integration;
    if (!integration) {
      return;
    }
    setEnvironment(integration.environment);
  }, [settingsQuery.data?.integration]);

  const handleSaveConnection = () => {
    const token = apiToken?.trim();
    if (!canEdit || !token || saving || hasActiveExportJob) return;
    saveConnectionMutation.mutate({
      environment,
      apiToken: token,
    });
  };

  const handleClearToken = async () => {
    if (!canEdit) {
      return;
    }
    if (
      !(await confirm({
        title: t("connection.clearToken"),
        description: b("disconnect"),
        confirmLabel: t("connection.clearToken"),
        confirmVariant: "danger",
      }))
    )
      return;
    setShowApiToken(false);
    saveConnectionMutation.mutate({
      environment: settingsQuery.data?.integration.environment ?? environment,
      clearToken: true,
    });
  };

  const hasToken = Boolean(settingsQuery.data?.integration.hasToken);
  const values = (settingsQuery.data?.stores ?? [])
    .map((s) => branchMappings[s.storeId]?.trim() ?? "")
    .filter(Boolean);
  const duplicates = new Set(values.filter((v, i) => values.indexOf(v) !== i));
  const missing = (settingsQuery.data?.stores.length ?? 0) - values.length;
  const handleSaveMappings = () => {
    if (
      !canEdit ||
      saving ||
      editingToken ||
      !dirty ||
      mappingConflict ||
      hasActiveExportJob ||
      duplicates.size ||
      !settingsQuery.data?.stores
    ) {
      return;
    }
    saveMappingsMutation.mutate({
      mappings: settingsQuery.data.stores.map((store) => ({
        storeId: store.storeId,
        expectedBranchId: store.mmarketBranchId,
        mmarketBranchId: branchMappings[store.storeId]?.trim() ?? "",
      })),
    });
  };

  const c = useTranslations("mMarketDrafts.channel");
  const [reviewSku, setReviewSku] = useState<string>();
  const [reviewJob, setReviewJob] = useState<string>();
  const [moderating, setModerating] = useState(false);
  const latest = jobsQuery.data?.find(
    (job) =>
      job.status === MMarketExportJobStatus.DONE ||
      job.status === MMarketExportJobStatus.COMPLETED_WITH_ERRORS,
  );
  const [tab, setTab] = useState<string>();
  const current = tab ?? (settingsQuery.data?.integration.configured ? "catalog" : "connection");
  if (!canView) {
    return (
      <div className="space-y-6">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <p role={session?.user ? "alert" : "status"}>
          {session?.user ? tErrors("forbidden") : tCommon("loading")}
        </p>
      </div>
    );
  }
  if (settingsQuery.error) {
    return (
      <div className="space-y-6">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <QueryErrorState error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
      </div>
    );
  }
  if (settingsQuery.isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <div role="status" className="bazaar-admin-empty min-h-[8rem]">
          <Spinner className="h-4 w-4" />
          {tCommon("loading")}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {confirmDialog}
      {reviewJob ? (
        <ImportReview
          key={session?.user?.organizationId + ":" + reviewJob}
          initialModeration={moderating}
          jobId={reviewJob}
          canLookup={canEdit}
          onFind={(sku) => {
            setReviewJob(undefined);
            setReviewSku(sku);
            setTab("catalog");
          }}
          onClose={() => {
            setReviewJob(undefined);
            setModerating(false);
          }}
        />
      ) : null}
      <PageHeader
        compactMobile
        title={t("title")}
        action={
          latest ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setModerating(true);
                setReviewJob(latest.id);
              }}
            >
              {t("review.moderation")}
            </Button>
          ) : null
        }
      />
      <MarketplacePlanNotice canManage={role === "ADMIN"} />
      <TabsList aria-label={t("title")}>
        {(["catalog", "connection", "history"] as const).map((key) => (
          <TabsTrigger
            key={key}
            active={key === current}
            onClick={() => {
              if (key !== "catalog") setReviewSku(undefined);
              setTab(key);
            }}
          >
            {c(key)}
          </TabsTrigger>
        ))}
      </TabsList>
      {current === "catalog" && (dirty || mappingConflict) ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm">
            {t("branches.pending")}
          </p>
          <Button variant="secondary" onClick={() => setTab("connection")}>
            {c("connection")}
          </Button>
        </div>
      ) : current === "catalog" ? (
        <MMarketCatalogPreparation
          key={session?.user?.organizationId}
          initialSearch={reviewSku}
          busy={hasActiveExportJob}
          connected={hasToken}
          allowReview={canEdit}
          configure={() => setTab("connection")}
          exported={() => {
            void jobsQuery.refetch();
            setTab("history");
          }}
        />
      ) : current === "connection" ? (
        <>
          <Card
            id="m-market-connection"
            className="bazaar-admin-surface scroll-mt-24 overflow-hidden"
          >
            <CardHeader className="bazaar-admin-section-header">
              <CardTitle className="flex items-center gap-2 text-lg">
                <IntegrationsIcon className="h-5 w-5 text-primary" aria-hidden />
                {t("connection.title")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {!hasToken ? (
                <div className="space-y-1.5">
                  <p className="text-sm text-muted-foreground">{t("connection.setupHelp")}</p>
                  <div className="flex flex-wrap gap-x-3">
                    <Button variant="link" className="px-0" asChild>
                      <a
                        href="https://crm.m-market.kg/register"
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {b("register")} ↗
                      </a>
                    </Button>
                    <Button variant="link" className="px-0" asChild>
                      <a href="https://crm.m-market.kg/" target="_blank" rel="noreferrer noopener">
                        {t("connection.sellerCabinet")} ↗
                      </a>
                    </Button>
                  </div>
                </div>
              ) : null}
              <FormGrid className="min-w-0 [&>*]:min-w-0">
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">{t("connection.environment")}</p>
                  <Select
                    value={environment}
                    onValueChange={(value) => {
                      cancelTokenEdit();
                      setEditingToken(
                        hasToken && value !== settingsQuery.data?.integration.environment,
                      );
                      setEnvironment(value as MMarketEnvironment);
                    }}
                    disabled={!canEdit || hasActiveExportJob || saveConnectionMutation.isLoading}
                  >
                    <SelectTrigger aria-label={t("connection.environment")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={MMarketEnvironment.DEV}>
                        {t("connection.envDev")}
                      </SelectItem>
                      <SelectItem value={MMarketEnvironment.PROD}>
                        {t("connection.envProd")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  {!hasToken || editingToken ? (
                    <p className="text-xs text-muted-foreground">{t("connection.modeHelp")}</p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  {hasToken && !editingToken ? (
                    <>
                      <p className="text-xs text-muted-foreground">{t("connection.token")}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="success">{t("connection.tokenSaved")}</Badge>
                        {canEdit ? (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={hasActiveExportJob || saveConnectionMutation.isLoading}
                            onClick={() => setEditingToken(true)}
                          >
                            {t("connection.editSavedToken")}
                          </Button>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <>
                      <label htmlFor="m-market-api-token" className="text-xs text-muted-foreground">
                        {t("connection.token")}
                      </label>
                      <div className="flex items-center gap-2">
                        <PasswordInput
                          id="m-market-api-token"
                          autoComplete="new-password"
                          visible={showApiToken && !!apiToken}
                          onVisibleChange={setShowApiToken}
                          value={apiToken ?? ""}
                          onChange={(event) => {
                            setShowApiToken(false);
                            setApiToken(event.target.value);
                          }}
                          placeholder={
                            hasToken
                              ? t("connection.replaceToken")
                              : t("connection.tokenPlaceholder")
                          }
                          disabled={
                            !canEdit || hasActiveExportJob || saveConnectionMutation.isLoading
                          }
                          toggleDisabled={!canEdit || !apiToken}
                          showLabel={t("connection.showToken")}
                          hideLabel={t("connection.hideToken")}
                          wrapperClassName="min-w-0 flex-1"
                        />
                        {hasToken ? (
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={saveConnectionMutation.isLoading}
                            onClick={cancelTokenEdit}
                          >
                            {tCommon("cancel")}
                          </Button>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              </FormGrid>

              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t("connection.technicalDetails")}</summary>
                <p className="mt-2 break-words [overflow-wrap:anywhere]">
                  {t("connection.endpoint", {
                    endpoint: settingsQuery.data?.endpoints[environment] ?? "",
                  })}
                </p>
              </details>

              {hasToken &&
              environment !== settingsQuery.data?.integration.environment &&
              !apiToken?.trim() ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {b("newToken")}
                </p>
              ) : null}
              {!canEdit ? (
                <p className="text-xs text-muted-foreground">{t("readOnlyHint")}</p>
              ) : null}

              <FormActions className="justify-start">
                {!hasToken || editingToken ? (
                  <Button
                    type="button"
                    onClick={handleSaveConnection}
                    disabled={!canEdit || !apiToken?.trim() || saving || hasActiveExportJob}
                  >
                    {saveConnectionMutation.isLoading ? tCommon("loading") : t("connection.save")}
                  </Button>
                ) : null}
                {hasToken && !editingToken && !dirty && !mappingConflict ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => validateLocalMutation.mutate()}
                    disabled={validateLocalMutation.isLoading}
                  >
                    {validateLocalMutation.isLoading
                      ? tCommon("loading")
                      : t("connection.validateLocal")}
                  </Button>
                ) : null}
                {hasToken ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleClearToken}
                    disabled={!canEdit || !hasToken || saveConnectionMutation.isLoading}
                  >
                    {t("connection.clearToken")}
                  </Button>
                ) : null}
              </FormActions>
            </CardContent>
          </Card>

          <Card id="m-market-branches" className="bazaar-admin-surface scroll-mt-24">
            <CardHeader className="bazaar-admin-section-header">
              <CardTitle>{t("branches.title")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <p role="status">{b("mapped", { count: values.length, total: stores.length })}</p>
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer">{t("branches.branchGuide")}</summary>
                  <p className="mt-2 max-w-md">{t("branches.guide")}</p>
                </details>
              </div>
              {mappingConflict ? (
                <div role="alert">
                  <p className="text-sm text-destructive">{t("branches.changed")}</p>
                  <Button variant="link" onClick={() => setMappingEdits({})}>
                    {t("branches.reload")}
                  </Button>
                </div>
              ) : null}
              {duplicates.size ? (
                <p className="text-sm text-destructive" role="alert">
                  {b("duplicate", { ids: [...duplicates].join(", ") })}
                </p>
              ) : null}
              {missing > 0 && values.length > 0 ? (
                <p className="text-sm text-muted-foreground">{b("missing", { count: missing })}</p>
              ) : null}
              <div className="bazaar-admin-table-shell">
                <div className="bazaar-admin-table-scroll">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("branches.columns.store")}</TableHead>
                        <TableHead>{t("branches.columns.branch")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(settingsQuery.data?.stores ?? []).map((row) => (
                        <TableRow key={row.storeId}>
                          <TableCell className="font-medium">{row.storeName}</TableCell>
                          <TableCell>
                            <Input
                              value={branchMappings[row.storeId] ?? ""}
                              aria-label={b("id", { name: row.storeName })}
                              aria-invalid={duplicates.has(branchMappings[row.storeId]?.trim())}
                              autoComplete="off"
                              onChange={(event) => {
                                const value = event.currentTarget.value;
                                setMappingEdits((prev) => {
                                  const next = { ...prev };
                                  if (value === row.mmarketBranchId) delete next[row.storeId];
                                  else
                                    next[row.storeId] = {
                                      from: prev[row.storeId]?.from ?? row.mmarketBranchId,
                                      value,
                                    };
                                  return next;
                                });
                              }}
                              placeholder={t("branches.branchPlaceholder")}
                              maxLength={200}
                              disabled={!canEdit || hasActiveExportJob || saving || mappingConflict}
                            />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
              <FormActions className="justify-start">
                {dirty || !settingsQuery.data?.integration.configured ? (
                  <Button
                    type="button"
                    onClick={handleSaveMappings}
                    disabled={
                      !canEdit ||
                      hasActiveExportJob ||
                      !!duplicates.size ||
                      editingToken ||
                      !dirty ||
                      mappingConflict ||
                      saving
                    }
                  >
                    {saveMappingsMutation.isLoading
                      ? tCommon("loading")
                      : t(
                          hasToken && values.length && !editingToken
                            ? "branches.continue"
                            : "branches.save",
                        )}
                  </Button>
                ) : null}
                {settingsQuery.data?.integration.configured && !dirty && !mappingConflict ? (
                  <Button type="button" onClick={() => setTab("catalog")}>
                    {t("branches.openCatalog")}
                  </Button>
                ) : null}
              </FormActions>
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardContent className="pt-4">
            <div>
              <p className="mb-2 text-sm font-medium text-foreground">{t("history.title")}</p>
              {jobsQuery.isLoading ? (
                <div className="bazaar-admin-empty min-h-[8rem]">
                  <Spinner className="h-4 w-4" />
                  {tCommon("loading")}
                </div>
              ) : jobsQuery.error ? (
                <QueryErrorState error={jobsQuery.error} onRetry={() => void jobsQuery.refetch()} />
              ) : jobsQuery.data?.length ? (
                <ul className="divide-y divide-border">
                  {jobsQuery.data.map((job) => {
                    const stats =
                      job.payloadStatsJson &&
                      typeof job.payloadStatsJson === "object" &&
                      !Array.isArray(job.payloadStatsJson)
                        ? (job.payloadStatsJson as Record<string, unknown>)
                        : {};
                    const productCount =
                      typeof stats.productCount === "number" ? stats.productCount : 0;
                    const storeName =
                      stats.branchNames && typeof stats.branchNames === "string"
                        ? stats.branchNames
                        : typeof stats.storeName === "string" && stats.storeName.trim()
                          ? stats.storeName
                          : job.storeId || "-";
                    const summaryText = t("history.summary", { products: productCount });

                    const sent =
                      job.status === MMarketExportJobStatus.DONE ||
                      job.status === MMarketExportJobStatus.COMPLETED_WITH_ERRORS;
                    const date = formatDateTime(job.createdAt, locale);
                    return (
                      <li
                        key={job.id}
                        className="flex items-start gap-2 py-4 sm:items-center sm:gap-5"
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-sm font-medium">{summaryText}</span>
                            <span className="text-xs text-muted-foreground">
                              {date} ·{" "}
                              {t(
                                job.environment === "DEV"
                                  ? "connection.envDev"
                                  : "connection.envProd",
                              )}
                            </span>
                          </div>
                          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                            {storeName}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusBadgeVariant(job.status)}>
                              {t(`history.status.${job.status}`)}
                            </Badge>
                            {job.providerWarningCount ? (
                              <Badge variant="warning">
                                {t("review.count", { count: job.providerWarningCount })}
                              </Badge>
                            ) : null}
                          </div>
                          {job.status === MMarketExportJobStatus.TIMED_OUT ? (
                            <p className="text-sm">{t("history.timedOutHint")}</p>
                          ) : null}
                          <MarketplaceSubscriptionFailure report={job.errorReportJson} />
                          <MMarketPhotoIssue report={job.errorReportJson} />
                        </div>
                        <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                          {sent ? (
                            <IconButton
                              icon={ViewIcon}
                              label={t("review.title") + " · " + date}
                              variant="secondary"
                              onClick={() => setReviewJob(job.id)}
                            />
                          ) : null}
                          {job.errorReportJson ? (
                            <IconButton
                              icon={DownloadIcon}
                              label={t("history.downloadError")}
                              variant="ghost"
                              href={`/api/m-market/jobs/${job.id}/error-report`}
                            />
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="bazaar-admin-empty min-h-[8rem]">{t("history.empty")}</div>
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
export default MMarketSettingsPage;
