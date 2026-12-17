"use client";
import {
  MarketplacePlanNotice,
  MarketplaceSubscriptionFailure,
} from "@/components/billing/marketplace-plan-notice";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { MMarketEnvironment, MMarketExportJobStatus } from "@prisma/client";

import { MMarketCatalogPreparation } from "./catalog-preparation";
import { MMarketPhotoIssue, MMarketPhotoPreview } from "./photo-preview";
import { PageHeader } from "@/components/page-header";
import { QueryErrorState } from "@/components/query-error-state";
import {
  isDescriptionGenerationJobRunning,
  ProductDescriptionGenerationProgress,
} from "@/components/product-description-generation-progress";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HideIcon, AddIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Modal } from "@/components/ui/modal";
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
import { Field, FormActions, FormGrid } from "@/components/form-layout";
import { DownloadIcon, ExternalLinkIcon, IntegrationsIcon, SparklesIcon } from "@/components/icons";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { baseAccountingCurrency, formatKgsMoney } from "@/lib/currencyDisplay";
import { formatDateTime } from "@/lib/i18nFormat";
import { defaultLocale, normalizeLocale } from "@/lib/locales";
import { isAiDescriptionGenerationEnabled } from "@/lib/featureFlags";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { MMarketCatalogExportReview, formatMMarketCountdown } from "./catalog-export-review";
import { MMarketSetupNavigator, mMarketSection, type MMarketSetupStep } from "./setup-navigator";

const ISSUE_CODES = [
  "NO_PRODUCTS_SELECTED",
  "MISSING_SKU",
  "DUPLICATE_SKU",
  "INVALID_NAME_LENGTH",
  "MISSING_PRICE",
  "MISSING_CATEGORY",
  "SHORT_DESCRIPTION",
  "INVALID_IMAGES_COUNT",
  "NON_DIRECT_IMAGE_URL",
  "MISSING_STOCK_MAPPING",
  "MISSING_SPECS",
  "CONFLICTING_BRANCH_PRICES",
  "UNSUPPORTED_VARIANT_STOCK",
  "DUPLICATE_BRANCH_MAPPING",
  "NO_EXPORTABLE_STOCK",
] as const;
const aiDescriptionGenerationFlagDisabled = !isAiDescriptionGenerationEnabled();

type IssueCode = (typeof ISSUE_CODES)[number];

const mMarketBulkProgressBatchSize = 25;

type MMarketBulkProgressItem = {
  productId: string;
  sku: string;
  name: string;
  status: "pending" | "processing" | "success" | "failed" | "skipped" | "deferred";
  filledValueCount: number;
  errorMessage: string | null;
};

type MMarketBulkProgressState = {
  kind: "descriptions" | "specs";
  status: "running" | "done" | "rateLimited" | "error";
  totalCount: number;
  processedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  deferredCount: number;
  filledCount: number;
  batchIndex: number;
  batchCount: number;
  startedAt: number;
  errorMessage: string | null;
  items: MMarketBulkProgressItem[];
};

const sectionClassName =
  "bazaar-admin-surface scroll-mt-[calc(9rem+var(--mobile-top-safe-area))] md:scroll-mt-24";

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

const bulkItemStatusBadgeVariant = (status: MMarketBulkProgressItem["status"]) => {
  if (status === "success") {
    return "success" as const;
  }
  if (status === "failed") {
    return "danger" as const;
  }
  if (status === "processing") {
    return "warning" as const;
  }
  return "muted" as const;
};

const productStatusBadgeVariant = (status: "EXCLUDED" | "INCLUDED" | "EXPORTED") => {
  if (status === "EXPORTED") {
    return "success" as const;
  }
  if (status === "INCLUDED") {
    return "warning" as const;
  }
  return "muted" as const;
};

const MMarketSettingsPage = () => {
  const t = useTranslations("mMarketSettings");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const tProducts = useTranslations("products");
  const locale = useLocale();
  const { data: session } = useSession();
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const trpcUtils = trpc.useUtils();

  const role = session?.user?.role ?? "STAFF";
  const canView = role === "ADMIN" || role === "MANAGER";
  const canEdit = role === "ADMIN" || role === "MANAGER";
  const [bulkProgress, setBulkProgress] = useState<MMarketBulkProgressState | null>(null);
  const [bulkElapsedSeconds, setBulkElapsedSeconds] = useState(0);
  const [descriptionGenerationJobId, setDescriptionGenerationJobId] = useState<string | null>(null);
  const [activeStoreId, setActiveStoreId] = useState("");
  const [catalogReviewOpen, setCatalogReviewOpen] = useState(false);

  const settingsQuery = trpc.mMarket.settings.useQuery(undefined, { enabled: canView });
  const canManageConnection = settingsQuery.data?.canManageConnection === true;
  const hasToken = settingsQuery.data?.integration.hasToken ?? false;
  const savedEnvironment = settingsQuery.data?.integration.environment;
  const descriptionGenerationAvailabilityQuery =
    trpc.products.descriptionGenerationAvailability.useQuery(undefined, {
      enabled: canView,
      staleTime: 60_000,
    });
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
  const preflightQuery = trpc.mMarket.preflight.useQuery(
    activeStoreId ? { storeId: activeStoreId } : undefined,
    {
      enabled: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  );
  const catalogReviewQuery = trpc.mMarket.catalogPreflight.useQuery(undefined, {
    enabled: false,
    refetchOnWindowFocus: false,
    retry: false,
    onSuccess: (review) => setCooldownRemainingSeconds(review.cooldown.remainingSeconds),
  });
  const saveConnectionMutation = trpc.mMarket.saveConnection.useMutation({
    onSuccess: async () => {
      setPreflightFresh(false);
      setApiToken("");
      setEditingToken(false);
      setShowApiToken(false);
      await Promise.all([settingsQuery.refetch(), jobsQuery.refetch()]);
      toast({ variant: "success", description: t("connection.saved") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const saveMappingsMutation = trpc.mMarket.saveBranchMappings.useMutation({
    onSuccess: async () => {
      setPreflightFresh(false);
      await settingsQuery.refetch();
      toast({ variant: "success", description: t("branches.saved") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const validateLocalMutation = trpc.mMarket.validateLocal.useMutation({
    onSuccess: (result) => {
      const hasMissingMappings = result.totalStores > 0 && result.mappedStores === 0;
      const hasToken = result.hasToken;
      let description = t("connection.validateReady");
      if (!result.ready) {
        if (!hasToken && hasMissingMappings) {
          description = t("connection.validateMissingTokenAndMappings");
        } else if (!hasToken) {
          description = t("connection.validateMissingToken");
        } else if (hasMissingMappings) {
          description = t("connection.validateMissingMappings");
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

  const exportMutation = trpc.mMarket.exportNow.useMutation({
    onSuccess: async (result) => {
      setCatalogReviewOpen(false);
      if (result.job.status === "RATE_LIMITED") {
        setCooldownRemainingSeconds(result.remainingSeconds);
        toast({ variant: "info", description: t("export.rateLimited") });
      } else {
        toast({ variant: "success", description: t("export.started") });
      }
      await Promise.all([settingsQuery.refetch(), jobsQuery.refetch()]);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const startDescriptionGenerationJobMutation =
    trpc.mMarket.startDescriptionGenerationJob.useMutation({
      onSuccess: (job) => {
        setDescriptionGenerationJobId(job.id);
      },
      onError: (error) => {
        toast({ variant: "error", description: translateError(tErrors, error) });
      },
    });
  const retryDescriptionGenerationJobMutation =
    trpc.products.retryDescriptionGenerationJobFailed.useMutation({
      onSuccess: async (job) => {
        setDescriptionGenerationJobId(job.id);
        await Promise.all([preflightQuery.refetch(), productsQuery.refetch()]);
      },
      onError: (error) => {
        toast({ variant: "error", description: translateError(tErrors, error) });
      },
    });
  const descriptionGenerationJobQuery = trpc.products.descriptionGenerationJob.useQuery(
    { jobId: descriptionGenerationJobId ?? "" },
    {
      enabled: Boolean(descriptionGenerationJobId),
      refetchInterval: (job) => (isDescriptionGenerationJobRunning(job?.status) ? 2_000 : false),
      onSuccess: async (job) => {
        if (!isDescriptionGenerationJobRunning(job.status)) {
          await Promise.all([preflightQuery.refetch(), productsQuery.refetch()]);
        }
      },
    },
  );
  const bulkAutofillSpecsMutation = trpc.mMarket.bulkAutofillSpecs.useMutation();
  const bulkCreateBaseTemplatesMutation = trpc.mMarket.bulkCreateBaseTemplates.useMutation({
    onSuccess: async (result) => {
      await preflightQuery.refetch();
      if (result.targetedCount === 0) {
        toast({ variant: "info", description: t("preflight.createBaseTemplatesNothingToDo") });
        return;
      }
      toast({
        variant: "success",
        description: t("preflight.createBaseTemplatesSuccess", {
          categories: result.createdCategoryCount,
          createdAttributes: result.createdAttributeCount,
          reactivatedAttributes: result.reactivatedAttributeCount,
        }),
      });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const assignMissingCategoryMutation = trpc.mMarket.assignMissingCategory.useMutation({
    onSuccess: async (result) => {
      await Promise.all([preflightQuery.refetch(), productsQuery.refetch()]);
      if (result.targetedCount === 0) {
        toast({ variant: "info", description: t("preflight.assignMissingCategoryNothingToDo") });
        return;
      }
      toast({
        variant: "success",
        description: t("preflight.assignMissingCategorySuccess", {
          count: result.updatedCount,
          category: result.category,
        }),
      });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const [environment, setEnvironment] = useState<MMarketEnvironment>(MMarketEnvironment.DEV);
  const [apiToken, setApiToken] = useState("");
  const [editingToken, setEditingToken] = useState(false);
  const [showApiToken, setShowApiToken] = useState(false);
  const [branchMappings, setBranchMappings] = useState<Record<string, string>>({});
  const [preflightFresh, setPreflightFresh] = useState(false);
  const [filterSku, setFilterSku] = useState("");
  const [filterIssue, setFilterIssue] = useState<string>("ALL");
  const [cooldownRemainingSeconds, setCooldownRemainingSeconds] = useState(0);
  const [productSearch, setProductSearch] = useState("");
  const [productSelectionFilter, setProductSelectionFilter] = useState<
    "all" | "included" | "excluded"
  >("all");
  const [productsPage, setProductsPage] = useState(1);
  const [productsPageSize, setProductsPageSize] = useState(10);
  const selectionScope = JSON.stringify([activeStoreId, productSearch.trim(), productSelectionFilter]);
  const currentSelectionScope = useRef(selectionScope);
  currentSelectionScope.current = selectionScope;
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(new Set());
  const [selectingAllProducts, setSelectingAllProducts] = useState(false);
  const hasActiveExportJob =
    jobsQuery.data?.some(
      (job) =>
        job.status === MMarketExportJobStatus.QUEUED ||
        job.status === MMarketExportJobStatus.RUNNING,
    ) ?? false;

  const productsQuery = trpc.mMarket.products.useQuery(
    {
      storeId: activeStoreId || undefined,
      search: productSearch.trim() || undefined,
      selection: productSelectionFilter,
      page: productsPage,
      pageSize: productsPageSize,
    },
    {
      enabled: canView && Boolean(activeStoreId),
      keepPreviousData: false,
      refetchInterval: hasActiveExportJob ? 5_000 : false,
    },
  );
  const updateProductsMutation = trpc.mMarket.updateProducts.useMutation({
    onSuccess: async (result, variables) => {
      setPreflightFresh(false);
      setSelectedProductIds(new Set());
      await productsQuery.refetch();
      toast({
        variant: "success",
        description: variables.included
          ? t("productsSelection.includedSuccess", { count: result.updatedCount })
          : t("productsSelection.excludedSuccess", { count: result.updatedCount }),
      });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  useEffect(() => {
    if (savedEnvironment) {
      setEnvironment(savedEnvironment);
    }
  }, [savedEnvironment]);

  useEffect(() => {
    if (!settingsQuery.data?.stores) {
      return;
    }
    const nextMappings: Record<string, string> = {};
    for (const row of settingsQuery.data.stores) {
      nextMappings[row.storeId] = row.mmarketBranchId;
    }
    setBranchMappings(nextMappings);
  }, [settingsQuery.data?.stores]);

  useEffect(() => {
    const stores = settingsQuery.data?.stores ?? [];
    if (!stores.length) {
      setActiveStoreId("");
      return;
    }
    if (!activeStoreId || !stores.some((store) => store.storeId === activeStoreId)) {
      setActiveStoreId(stores[0].storeId);
    }
  }, [activeStoreId, settingsQuery.data?.stores]);

  useEffect(() => {
    const initial = settingsQuery.data?.cooldown.remainingSeconds ?? 0;
    setCooldownRemainingSeconds(initial);
  }, [settingsQuery.data?.cooldown.remainingSeconds]);

  useEffect(() => {
    if (cooldownRemainingSeconds <= 0) {
      return;
    }
    const timer = setInterval(() => {
      setCooldownRemainingSeconds((prev) => Math.max(0, prev - 1));
    }, 1_000);
    return () => clearInterval(timer);
  }, [cooldownRemainingSeconds]);

  useEffect(() => {
    if (!bulkProgress) {
      setBulkElapsedSeconds(0);
      return;
    }
    setBulkElapsedSeconds(Math.max(0, Math.floor((Date.now() - bulkProgress.startedAt) / 1000)));
    if (bulkProgress.status !== "running") {
      return;
    }
    const timer = window.setInterval(() => {
      setBulkElapsedSeconds(Math.max(0, Math.floor((Date.now() - bulkProgress.startedAt) / 1000)));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [bulkProgress]);

  useEffect(() => {
    setProductsPage(1);
    setSelectedProductIds(new Set());
  }, [productSearch, productSelectionFilter]);

  useEffect(() => {
    setPreflightFresh(false);
    setSelectedProductIds(new Set());
    setProductsPage(1);
  }, [activeStoreId]);

  const handleRunPreflight = async () => {
    if (!activeStoreId) {
      toast({ variant: "error", description: t("storeScope.required") });
      return;
    }
    if (!activeStoreMapped) {
      toast({ variant: "error", description: t("storeScope.mappingRequired") });
      return;
    }
    const result = await preflightQuery.refetch();
    if (result.isSuccess) {
      setPreflightFresh(true);
    } else {
      setPreflightFresh(false);
    }
  };

  const handleGenerateShortDescriptions = async () => {
    if (baseDescriptionGenerationDisabledReason) {
      toast({ variant: "info", description: baseDescriptionGenerationDisabledReason });
      return;
    }
    if (shortDescriptionTargetIds.length <= 0) {
      toast({ variant: "info", description: tProducts("aiDescriptionDisabledNoProducts") });
      return;
    }
    if (
      !(await confirm({
        description: t("preflight.confirmGenerateDescriptions", {
          count: shortDescriptionTargetIds.length,
        }),
      }))
    ) {
      return;
    }
    startDescriptionGenerationJobMutation.mutate({
      storeId: activeStoreId,
      locale: normalizeLocale(locale) ?? defaultLocale,
      productIds: shortDescriptionTargetIds,
      overwriteExisting: true,
    });
  };

  const handleAutofillSpecs = async () => {
    if (
      !canEdit ||
      !activeStoreId ||
      actionableMissingSpecsTargetIds.length <= 0 ||
      bulkProgressRunning
    ) {
      return;
    }
    if (
      !(await confirm({
        description: t("preflight.confirmAutofillSpecs", {
          count: actionableMissingSpecsTargetIds.length,
        }),
      }))
    ) {
      return;
    }
    const batches = Array.from(
      { length: Math.ceil(actionableMissingSpecsTargetIds.length / mMarketBulkProgressBatchSize) },
      (_value, index) =>
        actionableMissingSpecsTargetIds.slice(
          index * mMarketBulkProgressBatchSize,
          (index + 1) * mMarketBulkProgressBatchSize,
        ),
    ).filter((batch) => batch.length > 0);
    const summary = {
      processedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      deferredCount: 0,
      filledCount: 0,
      skipReasonCounts: {
        noTemplate: 0,
        noSupportedFields: 0,
        noResolvedValues: 0,
        noCategory: 0,
      },
    };
    const targetProductById = new Map(
      (preflightData?.failedProducts ?? []).map((product) => [product.productId, product]),
    );
    const initialItems: MMarketBulkProgressItem[] = actionableMissingSpecsTargetIds.map(
      (productId) => {
        const product = targetProductById.get(productId);
        return {
          productId,
          sku: product?.sku ?? "",
          name: product?.name ?? productId,
          status: "pending",
          filledValueCount: 0,
          errorMessage: null,
        };
      },
    );

    setBulkProgress({
      kind: "specs",
      status: "running",
      totalCount: actionableMissingSpecsTargetIds.length,
      processedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      deferredCount: 0,
      filledCount: 0,
      batchIndex: 0,
      batchCount: batches.length,
      startedAt: Date.now(),
      errorMessage: null,
      items: initialItems,
    });

    try {
      for (const [batchIndex, batch] of batches.entries()) {
        setBulkProgress((current) =>
          current
            ? {
                ...current,
                batchIndex: batchIndex + 1,
                items: current.items.map((item) =>
                  batch.includes(item.productId)
                    ? { ...item, status: "processing" as const, errorMessage: null }
                    : item,
                ),
              }
            : current,
        );

        const result = await bulkAutofillSpecsMutation.mutateAsync({
          storeId: activeStoreId,
          productIds: batch,
        });
        const resultItemByProductId = new Map(
          result.items.map((item) => [item.productId, item] as const),
        );
        const handledInBatch = result.updatedCount + result.skippedCount + result.failedCount;
        const remainingAfterBatch = Math.max(
          0,
          actionableMissingSpecsTargetIds.length - (batchIndex + 1) * mMarketBulkProgressBatchSize,
        );

        summary.processedCount += handledInBatch;
        summary.updatedCount += result.updatedCount;
        summary.skippedCount += result.skippedCount;
        summary.failedCount += result.failedCount;
        summary.filledCount += result.filledValueCount;
        summary.skipReasonCounts.noTemplate += result.skipReasonCounts.noTemplate;
        summary.skipReasonCounts.noSupportedFields += result.skipReasonCounts.noSupportedFields;
        summary.skipReasonCounts.noResolvedValues += result.skipReasonCounts.noResolvedValues;
        summary.skipReasonCounts.noCategory += result.skipReasonCounts.noCategory;

        if (result.rateLimited) {
          summary.deferredCount += result.deferredCount + remainingAfterBatch;
          setBulkProgress((current) =>
            current
              ? {
                  ...current,
                  status: "rateLimited",
                  processedCount: summary.processedCount,
                  updatedCount: summary.updatedCount,
                  skippedCount: summary.skippedCount,
                  failedCount: summary.failedCount,
                  deferredCount: summary.deferredCount,
                  filledCount: summary.filledCount,
                  batchIndex: batchIndex + 1,
                  items: current.items.map((item) => {
                    const resultItem = resultItemByProductId.get(item.productId);
                    if (resultItem) {
                      return {
                        ...item,
                        status: resultItem.status,
                        filledValueCount: resultItem.filledValueCount,
                        errorMessage: resultItem.errorMessage,
                      };
                    }
                    return item.status === "pending" || item.status === "processing"
                      ? { ...item, status: "deferred" as const }
                      : item;
                  }),
                }
              : current,
          );
          await preflightQuery.refetch();
          toast({
            variant: "info",
            description: t("preflight.autofillSpecsRateLimited", {
              updated: summary.updatedCount,
              filled: summary.filledCount,
              skipped: summary.skippedCount,
              failed: summary.failedCount,
              deferred: summary.deferredCount,
            }),
          });
          return;
        }

        setBulkProgress((current) =>
          current
            ? {
                ...current,
                processedCount: summary.processedCount,
                updatedCount: summary.updatedCount,
                skippedCount: summary.skippedCount,
                failedCount: summary.failedCount,
                deferredCount: 0,
                filledCount: summary.filledCount,
                batchIndex: batchIndex + 1,
                items: current.items.map((item) => {
                  const resultItem = resultItemByProductId.get(item.productId);
                  return resultItem
                    ? {
                        ...item,
                        status: resultItem.status,
                        filledValueCount: resultItem.filledValueCount,
                        errorMessage: resultItem.errorMessage,
                      }
                    : item;
                }),
              }
            : current,
        );
      }

      setBulkProgress((current) =>
        current
          ? {
              ...current,
              status: "done",
              processedCount: summary.processedCount,
              updatedCount: summary.updatedCount,
              skippedCount: summary.skippedCount,
              failedCount: summary.failedCount,
              deferredCount: 0,
              filledCount: summary.filledCount,
              batchIndex: batches.length,
              items: current.items,
            }
          : current,
      );
      await preflightQuery.refetch();
      if (summary.processedCount === 0) {
        toast({ variant: "info", description: t("preflight.autofillSpecsNothingToDo") });
        return;
      }
      if (
        summary.updatedCount === 0 &&
        summary.skippedCount > 0 &&
        summary.failedCount === 0 &&
        summary.deferredCount === 0
      ) {
        toast({
          variant: "info",
          description: t("preflight.autofillSpecsSkippedOnly", {
            noTemplate: summary.skipReasonCounts.noTemplate,
            noSupportedFields: summary.skipReasonCounts.noSupportedFields,
            noResolvedValues: summary.skipReasonCounts.noResolvedValues,
            noCategory: summary.skipReasonCounts.noCategory,
          }),
        });
        return;
      }
      toast({
        variant: summary.failedCount > 0 ? "info" : "success",
        description:
          summary.failedCount > 0
            ? t("preflight.autofillSpecsPartial", {
                updated: summary.updatedCount,
                filled: summary.filledCount,
                skipped: summary.skippedCount,
                failed: summary.failedCount,
              })
            : t("preflight.autofillSpecsSuccess", {
                updated: summary.updatedCount,
                filled: summary.filledCount,
                skipped: summary.skippedCount,
              }),
      });
    } catch (error) {
      await preflightQuery.refetch();
      const errorMessage = translateError(tErrors, error as Parameters<typeof translateError>[1]);
      setBulkProgress((current) =>
        current
          ? {
              ...current,
              status: "error",
              deferredCount: Math.max(0, current.totalCount - current.processedCount),
              errorMessage,
              items: current.items.map((item) =>
                item.status === "pending" || item.status === "processing"
                  ? { ...item, status: "deferred" as const, errorMessage }
                  : item,
              ),
            }
          : current,
      );
      toast({ variant: "error", description: errorMessage });
    }
  };

  const handleCreateBaseTemplates = async () => {
    if (!canEdit || !activeStoreId || actionableMissingSpecsCount <= 0) {
      return;
    }
    if (
      !(await confirm({
        description: t("preflight.confirmCreateBaseTemplates"),
      }))
    ) {
      return;
    }
    bulkCreateBaseTemplatesMutation.mutate({ storeId: activeStoreId });
  };

  const handleAssignMissingCategory = async () => {
    if (!canEdit || !activeStoreId || missingCategoryCount <= 0) {
      return;
    }
    if (
      !(await confirm({
        description: t("preflight.confirmAssignMissingCategory", {
          count: missingCategoryCount,
          category: "Без категории",
        }),
      }))
    ) {
      return;
    }
    assignMissingCategoryMutation.mutate({ storeId: activeStoreId });
  };

  const handleSaveConnection = () => {
    const token = apiToken.trim();
    if (!canManageConnection || !token || saveConnectionMutation.isLoading || hasActiveExportJob) {
      return;
    }
    saveConnectionMutation.mutate({
      environment,
      apiToken: token,
    });
  };

  const handleClearToken = async () => {
    if (
      !canManageConnection ||
      !savedEnvironment ||
      !hasToken ||
      saveConnectionMutation.isLoading
    ) {
      return;
    }
    if (
      await confirm({
        title: t("connection.clearToken"),
        description: t("connection.confirmClear"),
        confirmLabel: t("connection.clearToken"),
        confirmVariant: "danger",
      })
    ) {
      setEnvironment(savedEnvironment);
      saveConnectionMutation.mutate({ environment: savedEnvironment, clearToken: true });
    }
  };

  const handleSaveMappings = () => {
    if (!canEdit || !settingsQuery.data?.stores || saveMappingsMutation.isLoading || hasActiveExportJob) {
      return;
    }
    saveMappingsMutation.mutate({
      mappings: settingsQuery.data.stores.map((store) => ({
        storeId: store.storeId,
        mmarketBranchId: branchMappings[store.storeId] ?? "",
      })),
    });
  };

  const toggleProductSelection = (productId: string) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  };

  const toggleSelectAllProductsOnPage = () => {
    const pageIds = (productsQuery.data?.items ?? []).map((product) => product.id);
    if (!pageIds.length) {
      return;
    }
    const allSelected = pageIds.every((id) => selectedProductIds.has(id));
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      for (const id of pageIds) {
        if (allSelected) {
          next.delete(id);
        } else {
          next.add(id);
        }
      }
      return next;
    });
  };

  const clearProductSelection = () => {
    setSelectedProductIds(new Set());
  };

  const handleSelectAllProductResults = async () => {
    if (!activeStoreId) {
      toast({ variant: "error", description: t("storeScope.required") });
      return;
    }
    setSelectingAllProducts(true);
    try {
      const ids = await trpcUtils.mMarket.listIds.fetch({
        storeId: activeStoreId || undefined,
        search: productSearch.trim() || undefined,
        selection: productSelectionFilter,
      });
      if (currentSelectionScope.current === selectionScope) setSelectedProductIds(new Set(ids));
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
      setSelectingAllProducts(false);
    }
  };

  const handleUpdateProducts = (included: boolean, productIds?: string[]) => {
    if (!canEdit) {
      return;
    }
    if (!activeStoreId) {
      toast({ variant: "error", description: t("storeScope.required") });
      return;
    }
    const targetIds = productIds ?? Array.from(selectedProductIds);
    if (!targetIds.length) {
      return;
    }
    updateProductsMutation.mutate({
      storeId: activeStoreId,
      productIds: targetIds,
      included,
    });
  };

  const startDescriptionGenerationForIds = async (targetIds: string[]) => {
    if (baseDescriptionGenerationDisabledReason) {
      toast({ variant: "info", description: baseDescriptionGenerationDisabledReason });
      return;
    }
    if (!activeStoreId) {
      toast({ variant: "error", description: t("storeScope.required") });
      return;
    }
    if (!targetIds.length) {
      toast({ variant: "info", description: t("productsSelection.empty") });
      return;
    }
    if (
      !(await confirm({
        description: tProducts("confirmBulkGenerateDescriptions", {
          count: targetIds.length,
        }),
      }))
    ) {
      return;
    }
    startDescriptionGenerationJobMutation.mutate({
      storeId: activeStoreId,
      locale: normalizeLocale(locale) ?? defaultLocale,
      productIds: targetIds,
      overwriteExisting: true,
    });
  };

  const handleGenerateDescriptionsForSelected = async () => {
    await startDescriptionGenerationForIds(Array.from(selectedProductIds));
  };

  const handleGenerateDescriptionsForCurrentFilter = async () => {
    if (!activeStoreId) {
      toast({ variant: "error", description: t("storeScope.required") });
      return;
    }
    setSelectingAllProducts(true);
    try {
      const ids = await trpcUtils.mMarket.listIds.fetch({
        storeId: activeStoreId,
        search: productSearch.trim() || undefined,
        selection: productSelectionFilter,
      });
      if (currentSelectionScope.current === selectionScope) await startDescriptionGenerationForIds(ids);
    } catch (error) {
      toast({
        variant: "error",
        description: translateError(tErrors, error as Parameters<typeof translateError>[1]),
      });
    } finally {
      setSelectingAllProducts(false);
    }
  };

  const activeStore = (settingsQuery.data?.stores ?? []).find(
    (store) => store.storeId === activeStoreId,
  );
  const activeBranchId = activeStore?.mmarketBranchId.trim() ?? "";
  const activeStoreMapped = Boolean(activeStoreId && activeBranchId);
  const hasSavedBranch = settingsQuery.data?.stores.some((store) => store.mmarketBranchId.trim()) ?? false;
  const hasConnectionDraft = canManageConnection && Boolean(apiToken.trim() || environment !== savedEnvironment);
  const hasMappingDraft = settingsQuery.data?.stores.some(
    (store) => (branchMappings[store.storeId] ?? store.mmarketBranchId).trim() !== store.mmarketBranchId,
  ) ?? false;
  const preflightData = preflightQuery.data;
  const preflightCanExport = preflightFresh && Boolean(preflightData?.canExport);
  const missingCategoryCount = preflightData?.blockers.byCode.MISSING_CATEGORY ?? 0;
  const shortDescriptionTargetIds = useMemo(
    () =>
      Array.from(
        new Set(
          (preflightData?.failedProducts ?? [])
            .filter((row) => row.issues.includes("SHORT_DESCRIPTION"))
            .map((row) => row.productId),
        ),
      ),
    [preflightData?.failedProducts],
  );
  const actionableMissingSpecsTargetIds = useMemo(
    () =>
      Array.from(
        new Set(
          (preflightData?.failedProducts ?? [])
            .filter(
              (row) =>
                row.issues.includes("MISSING_SPECS") && !row.issues.includes("MISSING_CATEGORY"),
            )
            .map((row) => row.productId),
        ),
      ),
    [preflightData?.failedProducts],
  );
  const shortDescriptionCount = shortDescriptionTargetIds.length;
  const actionableMissingSpecsCount = actionableMissingSpecsTargetIds.length;
  const bulkProgressPercent = bulkProgress
    ? Math.round((bulkProgress.processedCount / Math.max(1, bulkProgress.totalCount)) * 100)
    : 0;
  const bulkProgressRunning = bulkProgress?.status === "running";
  const descriptionGenerationJob = descriptionGenerationJobQuery.data;
  const descriptionGenerationRunning =
    startDescriptionGenerationJobMutation.isLoading ||
    isDescriptionGenerationJobRunning(descriptionGenerationJob?.status);
  const descriptionGenerationFeatureEnabled =
    descriptionGenerationAvailabilityQuery.data?.enabled ?? !aiDescriptionGenerationFlagDisabled;
  const descriptionGenerationProviderConfigured =
    descriptionGenerationAvailabilityQuery.data?.configured ?? true;
  const baseDescriptionGenerationDisabledReason = !canEdit
    ? tProducts("aiDescriptionDisabledNoPermission")
    : !activeStoreId
      ? tProducts("aiDescriptionDisabledNoStore")
      : !activeStoreMapped
        ? tProducts("aiDescriptionDisabledNoStoreMapping")
        : !descriptionGenerationFeatureEnabled
          ? tProducts("aiDescriptionDisabledNotConfigured")
          : descriptionGenerationAvailabilityQuery.isLoading
            ? tProducts("aiDescriptionDisabledChecking")
            : !descriptionGenerationProviderConfigured
              ? tProducts("aiDescriptionDisabledNotConfigured")
              : descriptionGenerationRunning
                ? tProducts("aiDescriptionDisabledRunning")
                : null;
  const currentFilterDescriptionDisabledReason =
    baseDescriptionGenerationDisabledReason ??
    (selectingAllProducts
      ? tCommon("loading")
      : (productsQuery.data?.total ?? 0) <= 0
        ? tProducts("aiDescriptionDisabledNoProducts")
        : null);
  const selectedDescriptionDisabledReason =
    baseDescriptionGenerationDisabledReason ??
    (selectedProductIds.size <= 0 ? tProducts("aiDescriptionDisabledNoProducts") : null);
  const shortDescriptionDisabledReason =
    baseDescriptionGenerationDisabledReason ??
    (shortDescriptionCount <= 0 ? tProducts("aiDescriptionDisabledNoProducts") : null);
  const specsAutofillDisabledReason = !canEdit
    ? tProducts("aiDescriptionDisabledNoPermission")
    : !activeStoreId
      ? tProducts("aiDescriptionDisabledNoStore")
      : !activeStoreMapped
        ? tProducts("aiDescriptionDisabledNoStoreMapping")
        : descriptionGenerationAvailabilityQuery.isLoading
          ? tProducts("aiDescriptionDisabledChecking")
          : !descriptionGenerationProviderConfigured
            ? tErrors("aiSpecsNotConfigured")
            : bulkProgressRunning
              ? tProducts("aiDescriptionDisabledRunning")
              : bulkAutofillSpecsMutation.isLoading
                ? tCommon("loading")
                : actionableMissingSpecsCount <= 0
                  ? tProducts("aiDescriptionDisabledNoProducts")
                  : null;
  const bulkProgressTitle = bulkProgress
    ? bulkProgress.kind === "specs"
      ? t("preflight.autofillSpecsProgressTitle")
      : tProducts("bulkGenerateDescriptionsProgressTitle")
    : "";
  const bulkProgressSubtitle = bulkProgress
    ? bulkProgress.kind === "specs"
      ? bulkProgress.status === "running"
        ? t("preflight.autofillSpecsProgressRunning")
        : bulkProgress.status === "rateLimited"
          ? t("preflight.autofillSpecsProgressRateLimited")
          : bulkProgress.status === "error"
            ? t("preflight.autofillSpecsProgressError")
            : bulkProgress.failedCount > 0
              ? t("preflight.autofillSpecsProgressPartial")
              : t("preflight.autofillSpecsProgressDone")
      : bulkProgress.status === "running"
        ? tProducts("bulkGenerateDescriptionsProgressRunning")
        : bulkProgress.status === "rateLimited"
          ? tProducts("bulkGenerateDescriptionsProgressRateLimited")
          : bulkProgress.status === "error"
            ? tProducts("bulkGenerateDescriptionsProgressError")
            : bulkProgress.failedCount > 0
              ? tProducts("bulkGenerateDescriptionsProgressPartial")
              : tProducts("bulkGenerateDescriptionsProgressDone")
    : undefined;
  const productItems = productsQuery.data?.items ?? [];
  const productSummary = productsQuery.data?.summary;
  const hasIncludedProducts =
    productSummary?.storeId === activeStoreId && productSummary.includedProducts > 0;
  let setupStep: MMarketSetupStep = "export";
  if (!hasToken || hasConnectionDraft) setupStep = "connection";
  else if (!activeStoreMapped || hasMappingDraft) setupStep = "branches";
  else if (!hasIncludedProducts) setupStep = "products";
  else if (!preflightCanExport) setupStep = "preflight";
  const allProductsSelectedOnPage =
    productItems.length > 0 && productItems.every((product) => selectedProductIds.has(product.id));
  const allProductResultsSelected =
    (productsQuery.data?.total ?? 0) > 0 &&
    selectedProductIds.size === (productsQuery.data?.total ?? 0);

  const filteredFailedProducts = useMemo(() => {
    const failedProducts = preflightData?.failedProducts ?? [];
    const normalizedSkuFilter = filterSku.trim().toLowerCase();
    const selectedIssue = filterIssue === "ALL" ? null : (filterIssue as IssueCode);

    return failedProducts.filter((row) => {
      if (normalizedSkuFilter) {
        const skuMatch = row.sku.toLowerCase().includes(normalizedSkuFilter);
        const nameMatch = row.name.toLowerCase().includes(normalizedSkuFilter);
        if (!skuMatch && !nameMatch) {
          return false;
        }
      }
      if (selectedIssue && !row.issues.includes(selectedIssue)) {
        return false;
      }
      return true;
    });
  }, [preflightData?.failedProducts, filterIssue, filterSku]);

  const exportDisabledReason = !canManageConnection
    ? t("setup.administrator.export")
    : !hasToken
      ? t("connection.validateMissingToken")
      : !hasSavedBranch
        ? t("connection.validateMissingMappings")
        : hasConnectionDraft || hasMappingDraft
          ? t("export.saveSettingsFirst")
          : hasActiveExportJob
            ? t("export.inProgress")
            : "";
  const catalogReview = catalogReviewQuery.data;
  const reviewError = catalogReviewQuery.error ?? exportMutation.error ?? undefined;
  const canSendCatalog = Boolean(
    catalogReviewOpen &&
      catalogReview?.canExport &&
      !catalogReview.cooldown.active &&
      cooldownRemainingSeconds <= 0 &&
      !catalogReviewQuery.isFetching &&
      !exportMutation.isLoading &&
      !reviewError &&
      !exportDisabledReason,
  );
  const refreshCatalogReview = () => {
    exportMutation.reset();
    void catalogReviewQuery.refetch();
  };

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
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <MarketplacePlanNotice canManage={role === "ADMIN"} />
      <MMarketSetupNavigator
        step={setupStep}
        canManageConnection={canManageConnection}
        hasStores={Boolean(settingsQuery.data?.stores.length)}
        hasToken={hasToken}
      />

      <Card id={mMarketSection("connection")} tabIndex={-1} className={sectionClassName}>
        <CardHeader className="bazaar-admin-section-header">
          <CardTitle className="flex items-center gap-2 text-lg">
            <IntegrationsIcon className="h-5 w-5 text-primary" aria-hidden />
            {t("connection.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div role="status" className="flex flex-wrap items-center gap-2">
            <Badge variant={hasToken ? "success" : "muted"}>
              {t(hasToken ? "connection.tokenSaved" : "connection.tokenMissing")}
            </Badge>
            {hasToken && savedEnvironment ? (
              <Badge variant="muted">
                {t(savedEnvironment === MMarketEnvironment.PROD ? "connection.envProd" : "connection.envDev")}
              </Badge>
            ) : null}
          </div>
          {canManageConnection ? (
            <FormGrid>
              <Field
                label={t("connection.environment")}
                htmlFor="m-market-environment"
                helper={t("connection.modeHelp")}
              >
                <Select
                  value={environment}
                  onValueChange={(value) => setEnvironment(value as MMarketEnvironment)}
                  disabled={saveConnectionMutation.isLoading}
                >
                  <SelectTrigger id="m-market-environment">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={MMarketEnvironment.DEV}>{t("connection.envDev")}</SelectItem>
                    <SelectItem value={MMarketEnvironment.PROD}>{t("connection.envProd")}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label={t("connection.token")} htmlFor="m-market-token">
                {hasToken && !editingToken ? (
                  <Button
                    id="m-market-token"
                    aria-label={t("connection.editSavedToken")}
                    type="button"
                    variant="secondary"
                    disabled={saveConnectionMutation.isLoading || hasActiveExportJob}
                    onClick={() => setEditingToken(true)}
                  >
                    {t("connection.editSavedToken")}
                  </Button>
                ) : (
                  <PasswordInput
                    id="m-market-token"
                    autoComplete="new-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={4096}
                    visible={showApiToken}
                    onVisibleChange={setShowApiToken}
                    value={apiToken}
                    onChange={(event) => setApiToken(event.target.value)}
                    placeholder={t(hasToken ? "connection.replaceToken" : "connection.tokenPlaceholder")}
                    disabled={saveConnectionMutation.isLoading}
                    toggleDisabled={!apiToken.length || saveConnectionMutation.isLoading}
                    showLabel={t("connection.showToken")}
                    hideLabel={t("connection.hideToken")}
                  />
                )}
                {hasToken && environment !== savedEnvironment ? (
                  <p className="text-xs text-muted-foreground">{t("connection.changeModeHint")}</p>
                ) : null}
              </Field>
            </FormGrid>
          ) : (
            <p className="text-sm text-muted-foreground">{t("connection.administrator")}</p>
          )}

          <FormActions className="flex-col justify-start">
            {canManageConnection && hasToken && editingToken ? (
              <Button type="button" variant="secondary" disabled={saveConnectionMutation.isLoading}
                onClick={() => {
                  setApiToken("");
                  setShowApiToken(false);
                  setEditingToken(false);
                  if (savedEnvironment) setEnvironment(savedEnvironment);
                }}
              >
                {tCommon("cancel")}
              </Button>
            ) : null}
            {canManageConnection && (!hasToken || editingToken) ? (
              <Button
                type="button"
                onClick={handleSaveConnection}
                disabled={!apiToken.trim() || saveConnectionMutation.isLoading || hasActiveExportJob}
              >
                {saveConnectionMutation.isLoading ? tCommon("loading") : t("connection.save")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              onClick={() => validateLocalMutation.mutate()}
              disabled={!canEdit || validateLocalMutation.isLoading}
              aria-describedby="m-market-local-check-help"
            >
              {validateLocalMutation.isLoading ? tCommon("loading") : t("connection.validateLocal")}
            </Button>
            {canManageConnection && hasToken ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleClearToken()}
                disabled={saveConnectionMutation.isLoading}
              >
                {t("connection.clearToken")}
              </Button>
            ) : null}
          </FormActions>
          <p id="m-market-local-check-help" className="text-xs text-muted-foreground">
            {t("connection.localCheckHelp")}
          </p>
          {canManageConnection && hasActiveExportJob ? (
            <p className="text-xs text-muted-foreground">{t("export.inProgress")}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card id={mMarketSection("branches")} tabIndex={-1} className={sectionClassName}>
        <CardHeader className="bazaar-admin-section-header">
          <CardTitle>{t("branches.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("branches.subtitle")}</p>
          <a
            href="https://youtu.be/hArnECOIOPI"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
          >
            {t("branches.branchGuide")}
            <ExternalLinkIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </a>
          {settingsQuery.data?.stores.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {settingsQuery.data.stores.map((row) => (
                <li key={row.storeId} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center">
                  <label htmlFor={`m-market-branch-${row.storeId}`} className="min-w-0 break-words text-sm font-medium">
                    {row.storeName}
                  </label>
                  <Input
                    id={`m-market-branch-${row.storeId}`}
                    value={branchMappings[row.storeId] ?? ""}
                    onChange={(event) =>
                      setBranchMappings((prev) => ({
                        ...prev,
                        [row.storeId]: event.target.value,
                      }))
                    }
                    placeholder={t("branches.branchPlaceholder")}
                    disabled={!canEdit || saveMappingsMutation.isLoading}
                    aria-label={t("branches.branchForStore", { store: row.storeName })}
                    maxLength={200}
                    spellCheck={false}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <div className="bazaar-admin-empty min-h-[6rem]">{t("setup.noStores")}</div>
          )}
          <FormActions className="justify-start">
            <Button
              type="button"
              onClick={handleSaveMappings}
              disabled={!canEdit || !hasMappingDraft || saveMappingsMutation.isLoading || hasActiveExportJob}
            >
              {saveMappingsMutation.isLoading ? tCommon("loading") : t("branches.save")}
            </Button>
          </FormActions>
          {hasActiveExportJob ? <p className="text-xs text-muted-foreground">{t("export.inProgress")}</p> : null}
        </CardContent>
      </Card>

      <MMarketCatalogPreparation
        key={session?.user?.organizationId}
        busy={hasActiveExportJob || updateProductsMutation.isLoading}
        onInclude={canEdit ? (storeId, productIds) => {
          if (hasActiveExportJob || updateProductsMutation.isLoading) return;
          setActiveStoreId(storeId);
          updateProductsMutation.mutate({ storeId, productIds, included: true });
        } : undefined}
      />

      <Card id={mMarketSection("products")} tabIndex={-1} className={sectionClassName}>
        <CardHeader className="bazaar-admin-section-header">
          <CardTitle>{t("productsSelection.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("productsSelection.subtitle")}</p>
          <p className="text-xs text-muted-foreground">{t("productsSelection.note")}</p>
          <p className="text-sm text-muted-foreground">{t("photos.hint")}</p>

          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Field label={t("storeScope.bazaarStore")} htmlFor="m-market-store">
              <Select
                value={activeStoreId}
                onValueChange={setActiveStoreId}
                disabled={!canEdit && !canView}
              >
                <SelectTrigger id="m-market-store">
                  <SelectValue placeholder={tCommon("selectStore")} />
                </SelectTrigger>
                <SelectContent>
                  {(settingsQuery.data?.stores ?? []).map((store) => (
                    <SelectItem key={store.storeId} value={store.storeId}>
                      {store.storeName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">{t("storeScope.externalStore")}</p>
              <p className="mt-1 text-sm font-medium text-foreground">
                {activeBranchId || t("storeScope.mappingMissing")}
              </p>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">
                {t("productsSelection.metrics.total")}
              </p>
              <p className="text-lg font-semibold">{productSummary?.totalProducts ?? "…"}</p>
            </div>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">
                {t("productsSelection.metrics.included")}
              </p>
              <p className="text-lg font-semibold">{productSummary?.includedProducts ?? "…"}</p>
            </div>
            <div className="bazaar-admin-info-tile">
              <p className="text-xs text-muted-foreground">
                {t("productsSelection.metrics.excluded")}
              </p>
              <p className="text-lg font-semibold">{productSummary?.excludedProducts ?? "…"}</p>
            </div>
          </div>

          <div className="bazaar-admin-toolbar grid gap-3 md:grid-cols-[minmax(0,1fr)_16rem]">
            <Input
              value={productSearch}
              onChange={(event) => setProductSearch(event.target.value)}
              placeholder={t("productsSelection.search")}
            />
            <Select
              value={productSelectionFilter}
              onValueChange={(value) =>
                setProductSelectionFilter(value as "all" | "included" | "excluded")
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("productsSelection.filters.all")}</SelectItem>
                <SelectItem value="included">{t("productsSelection.filters.included")}</SelectItem>
                <SelectItem value="excluded">{t("productsSelection.filters.excluded")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {!canEdit ? <p className="text-xs text-muted-foreground">{t("readOnlyHint")}</p> : null}

          {canEdit ? (
            <FormActions className="justify-start">
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleGenerateDescriptionsForCurrentFilter()}
                disabled={Boolean(currentFilterDescriptionDisabledReason)}
                title={currentFilterDescriptionDisabledReason ?? undefined}
              >
                {selectingAllProducts || startDescriptionGenerationJobMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <SparklesIcon className="h-4 w-4" aria-hidden />
                )}
                {tProducts("bulkGenerateDescriptions")} ({productsQuery.data?.total ?? 0})
                {currentFilterDescriptionDisabledReason ? (
                  <Badge variant="muted" className="ml-1">
                    {currentFilterDescriptionDisabledReason}
                  </Badge>
                ) : null}
              </Button>
            </FormActions>
          ) : null}

          {canEdit && productItems.length ? (
            <div className="mb-3 sm:hidden">
              <div className="flex flex-wrap items-center gap-2">
                {productsQuery.data &&
                productsQuery.data.total > productItems.length &&
                !allProductResultsSelected ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() => void handleSelectAllProductResults()}
                    disabled={selectingAllProducts}
                  >
                    {selectingAllProducts ? <Spinner className="h-4 w-4" /> : null}
                    {selectingAllProducts
                      ? tCommon("loading")
                      : tCommon("selectAllResults", { count: productsQuery.data.total })}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {canEdit && selectedProductIds.size > 0 ? (
            <SelectionToolbar
              count={selectedProductIds.size}
              label={t("productsSelection.selectedLabel", { count: selectedProductIds.size })}
              onClear={clearProductSelection}
              clearLabel={t("productsSelection.clearSelection")}
            >
              {productsQuery.data &&
              productsQuery.data.total > productItems.length &&
              !allProductResultsSelected ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => void handleSelectAllProductResults()}
                  disabled={selectingAllProducts}
                >
                  {selectingAllProducts ? <Spinner className="h-4 w-4" /> : null}
                  {selectingAllProducts
                    ? tCommon("loading")
                    : tCommon("selectAllResults", { count: productsQuery.data.total })}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => void handleGenerateDescriptionsForSelected()}
                disabled={Boolean(selectedDescriptionDisabledReason)}
                title={selectedDescriptionDisabledReason ?? undefined}
              >
                {startDescriptionGenerationJobMutation.isLoading ? (
                  <Spinner className="h-4 w-4" />
                ) : (
                  <SparklesIcon className="h-4 w-4" aria-hidden />
                )}
                {tProducts("bulkGenerateDescriptions")}
                {selectedDescriptionDisabledReason ? (
                  <Badge variant="muted" className="ml-1">
                    {selectedDescriptionDisabledReason}
                  </Badge>
                ) : null}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => handleUpdateProducts(true)}
                disabled={updateProductsMutation.isLoading}
              >
                {t("productsSelection.includeSelected")}
              </Button>
              <Button
                type="button"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => handleUpdateProducts(false)}
                disabled={updateProductsMutation.isLoading}
              >
                {t("productsSelection.excludeSelected")}
              </Button>
            </SelectionToolbar>
          ) : null}

          {productsQuery.isLoading ? (
            <div className="bazaar-admin-empty min-h-[8rem]">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : productsQuery.error ? (
            <QueryErrorState
              error={productsQuery.error}
              onRetry={() => void productsQuery.refetch()}
            />
          ) : (
            <ResponsiveDataList
              items={productItems}
              page={productsPage}
              totalItems={productsQuery.data?.total ?? 0}
              defaultPageSize={10}
              pageSizeOptions={[10]}
              onPageChange={setProductsPage}
              onPageSizeChange={setProductsPageSize}
              scrollToTopOnPageChange
              empty={
                <p className="text-sm text-muted-foreground">{t("productsSelection.empty")}</p>
              }
              renderDesktop={(visibleItems) =>
                visibleItems.length ? (
                  <div className="bazaar-admin-table-shell">
                    <div className="bazaar-admin-table-scroll">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {canEdit ? (
                              <TableHead className="w-10">
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                  checked={allProductsSelectedOnPage}
                                  onChange={toggleSelectAllProductsOnPage}
                                  aria-label={t("productsSelection.selectAll")}
                                />
                              </TableHead>
                            ) : null}
                            <TableHead>{t("productsSelection.columns.sku")}</TableHead>
                            <TableHead className="w-16">
                              {t("productsSelection.columns.image")}
                            </TableHead>
                            <TableHead>{t("productsSelection.columns.name")}</TableHead>
                            <TableHead>{t("productsSelection.columns.category")}</TableHead>
                            <TableHead>{t("productsSelection.columns.exportPrice")}</TableHead>
                            <TableHead>{t("productsSelection.columns.onHand")}</TableHead>
                            <TableHead>{t("productsSelection.columns.status")}</TableHead>
                            {canEdit ? (
                              <TableHead>{t("productsSelection.columns.actions")}</TableHead>
                            ) : null}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visibleItems.map((product) => (
                            <TableRow key={product.id}>
                              {canEdit ? (
                                <TableCell>
                                  <input
                                    type="checkbox"
                                    className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                    checked={selectedProductIds.has(product.id)}
                                    onChange={() => toggleProductSelection(product.id)}
                                    aria-label={t("productsSelection.selectProduct", {
                                      name: product.name,
                                    })}
                                  />
                                </TableCell>
                              ) : null}
                              <TableCell className="font-mono text-xs">{product.sku}</TableCell>
                              <TableCell>
                                <MMarketPhotoPreview key={activeStoreId} product={product} storeId={activeStoreId} />
                              </TableCell>
                              <TableCell className="font-medium">{product.name}</TableCell>
                              <TableCell>{product.category ?? "-"}</TableCell>
                              <TableCell>
                                {product.exportPriceKgs === null
                                  ? "-"
                                  : formatKgsMoney(
                                      product.exportPriceKgs,
                                      locale,
                                      baseAccountingCurrency,
                                    )}
                              </TableCell>
                              <TableCell>{product.onHandQty}</TableCell>
                              <TableCell>
                                <div className="space-y-1">
                                  <Badge variant={productStatusBadgeVariant(product.exportStatus)}>
                                    {product.included
                                      ? t("productsSelection.statusIncluded")
                                      : t("productsSelection.statusExcluded")}
                                  </Badge>
                                  {product.lastExportedAt ? (
                                    <p className="text-xs text-muted-foreground">
                                      {t("productsSelection.lastExportedAt", {
                                        date: formatDateTime(product.lastExportedAt, locale),
                                      })}
                                    </p>
                                  ) : null}
                                </div>
                              </TableCell>
                              {canEdit ? (
                                <TableCell>
                                  <IconButton
                                    type="button"
                                    variant={product.included ? "outline" : "secondary"}
                                    onClick={() =>
                                      handleUpdateProducts(!product.included, [product.id])
                                    }
                                    disabled={updateProductsMutation.isLoading}
                                    icon={product.included ? HideIcon : AddIcon}
                                    label={
                                      product.included
                                        ? t("productsSelection.rowExclude")
                                        : t("productsSelection.rowInclude")
                                    }
                                  />
                                </TableCell>
                              ) : null}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                ) : (
                  <div className="bazaar-admin-empty min-h-[8rem]">
                    {t("productsSelection.empty")}
                  </div>
                )
              }
              renderMobile={(product) => (
                <div className="bazaar-admin-mobile-card p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <MMarketPhotoPreview key={activeStoreId} product={product} storeId={activeStoreId} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {product.name}
                        </p>
                        <p className="text-xs text-muted-foreground">{product.sku}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <Badge variant={productStatusBadgeVariant(product.exportStatus)}>
                        {product.included
                          ? t("productsSelection.statusIncluded")
                          : t("productsSelection.statusExcluded")}
                      </Badge>
                      {product.lastExportedAt ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t("productsSelection.lastExportedAt", {
                            date: formatDateTime(product.lastExportedAt, locale),
                          })}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                    <p>
                      {t("productsSelection.columns.category")}: {product.category ?? "-"}
                    </p>
                    <p>
                      {t("productsSelection.columns.exportPrice")}:{" "}
                      {product.exportPriceKgs === null
                        ? "-"
                        : formatKgsMoney(product.exportPriceKgs, locale, baseAccountingCurrency)}
                    </p>
                    <p>
                      {t("productsSelection.columns.onHand")}: {product.onHandQty}
                    </p>
                  </div>
                  {canEdit ? (
                    <div className="mt-3 flex items-center gap-2">
                      <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded-md border-border bg-background text-primary accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                          checked={selectedProductIds.has(product.id)}
                          onChange={() => toggleProductSelection(product.id)}
                          aria-label={t("productsSelection.selectProduct", { name: product.name })}
                        />
                        {t("productsSelection.selectProductShort")}
                      </label>
                      <IconButton
                        type="button"
                        variant={product.included ? "outline" : "secondary"}
                        onClick={() => handleUpdateProducts(!product.included, [product.id])}
                        disabled={updateProductsMutation.isLoading}
                        className="ml-auto"
                        icon={product.included ? HideIcon : AddIcon}
                        label={
                          product.included
                            ? t("productsSelection.rowExclude")
                            : t("productsSelection.rowInclude")
                        }
                      />
                    </div>
                  ) : null}
                </div>
              )}
              getKey={(product) => product.id}
            />
          )}
        </CardContent>
      </Card>

      <Card id={mMarketSection("preflight")} tabIndex={-1} className={sectionClassName}>
        <CardHeader className="bazaar-admin-section-header">
          <CardTitle>{t("preflight.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("preflight.subtitle")}</p>

          <FormActions className="justify-start">
            <Button
              type="button"
              onClick={handleRunPreflight}
              disabled={!activeStoreMapped || preflightQuery.isFetching}
              title={!activeStoreMapped ? t("storeScope.mappingRequired") : undefined}
            >
              {preflightQuery.isFetching ? tCommon("loading") : t("preflight.run")}
            </Button>
          </FormActions>

          {preflightQuery.isFetching ? (
            <div className="bazaar-admin-empty min-h-[7rem]">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : null}

          {preflightQuery.error ? (
            <QueryErrorState error={preflightQuery.error} onRetry={() => void handleRunPreflight()} />
          ) : null}

          {preflightData && !preflightQuery.error ? (
            <div className="space-y-4">
              {preflightData.store ? (
                <div className="bazaar-admin-notice text-sm">
                  {t("storeScope.preflightStore", {
                    store: preflightData.store.storeName,
                    external: preflightData.store.externalStoreId ?? "-",
                  })}
                </div>
              ) : null}
              <div className="grid gap-3 md:grid-cols-4">
                <div className="bazaar-admin-info-tile">
                  <p className="text-xs text-muted-foreground">
                    {t("preflight.metrics.considered")}
                  </p>
                  <p className="text-lg font-semibold">
                    {preflightData.summary.productsConsidered}
                  </p>
                </div>
                <div className="bazaar-admin-info-tile">
                  <p className="text-xs text-muted-foreground">{t("preflight.metrics.ready")}</p>
                  <p className="text-lg font-semibold">{preflightData.summary.productsReady}</p>
                </div>
                <div className="bazaar-admin-info-tile">
                  <p className="text-xs text-muted-foreground">{t("preflight.metrics.failed")}</p>
                  <p className="text-lg font-semibold">{preflightData.summary.productsFailed}</p>
                </div>
                <div className="bazaar-admin-info-tile">
                  <p className="text-xs text-muted-foreground">{t("preflight.metrics.warnings")}</p>
                  <p className="text-lg font-semibold">{preflightData.warnings.total}</p>
                </div>
              </div>

              <div className="bazaar-admin-info-tile">
                <p className="text-sm font-medium text-foreground">
                  {t("preflight.blockersTitle")}
                </p>
                {preflightData.blockers.total === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">{t("preflight.noBlockers")}</p>
                ) : (
                  <div className="mt-2 space-y-1 text-sm text-muted-foreground">
                    {ISSUE_CODES.filter(
                      (code) => (preflightData.blockers.byCode[code] ?? 0) > 0,
                    ).map((code) => (
                      <p key={code}>
                        {t(`issues.${code}`)}: {preflightData.blockers.byCode[code]}
                      </p>
                    ))}
                    {(preflightData.blockers.byCode.MISSING_SPECS ?? 0) > 0 ? (
                      <p className="pt-1 text-xs">
                        <Link
                          href="/help/integrations/connect-marketplace"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary underline-offset-2 hover:underline"
                        >
                          {t("preflight.specsHelpLink")}
                        </Link>
                      </p>
                    ) : null}
                  </div>
                )}

                {preflightData.blockers.missingStoreMappings.length ? (
                  <div className="mt-3 text-sm text-danger">
                    <p>{t("preflight.missingMappingsTitle")}</p>
                    {preflightData.blockers.missingStoreMappings.map((store) => (
                      <p key={store.storeId}>{store.storeName}</p>
                    ))}
                  </div>
                ) : null}

                {preflightData.warnings.global.length ? (
                  <div className="mt-3 text-sm text-warning">
                    {preflightData.warnings.global.map((warning) => (
                      <p key={warning}>{t(`warnings.${warning}`)}</p>
                    ))}
                  </div>
                ) : null}

                {canEdit &&
                (actionableMissingSpecsCount > 0 ||
                  missingCategoryCount > 0 ||
                  shortDescriptionCount > 0) ? (
                  <FormActions className="mt-3 justify-start">
                    {missingCategoryCount > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleAssignMissingCategory()}
                        disabled={assignMissingCategoryMutation.isLoading}
                      >
                        {assignMissingCategoryMutation.isLoading ? (
                          <Spinner className="h-4 w-4" />
                        ) : null}
                        {t("preflight.assignMissingCategory")} ({missingCategoryCount})
                      </Button>
                    ) : null}

                    {actionableMissingSpecsCount > 0 ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void handleCreateBaseTemplates()}
                          disabled={bulkCreateBaseTemplatesMutation.isLoading}
                        >
                          {bulkCreateBaseTemplatesMutation.isLoading ? (
                            <Spinner className="h-4 w-4" />
                          ) : null}
                          {t("preflight.createBaseTemplates")}
                        </Button>
                        <Button
                          type="button"
                          onClick={() => void handleAutofillSpecs()}
                          disabled={Boolean(specsAutofillDisabledReason)}
                          title={specsAutofillDisabledReason ?? undefined}
                        >
                          {bulkAutofillSpecsMutation.isLoading ? (
                            <Spinner className="h-4 w-4" />
                          ) : (
                            <SparklesIcon className="h-4 w-4" aria-hidden />
                          )}
                          {t("preflight.autofillSpecs")} ({actionableMissingSpecsCount})
                          {specsAutofillDisabledReason ? (
                            <Badge variant="muted" className="ml-1">
                              {specsAutofillDisabledReason}
                            </Badge>
                          ) : null}
                        </Button>
                      </>
                    ) : null}

                    {shortDescriptionCount > 0 ? (
                      <Button
                        type="button"
                        onClick={() => void handleGenerateShortDescriptions()}
                        disabled={Boolean(shortDescriptionDisabledReason)}
                        title={shortDescriptionDisabledReason ?? undefined}
                      >
                        {startDescriptionGenerationJobMutation.isLoading ? (
                          <Spinner className="h-4 w-4" />
                        ) : (
                          <SparklesIcon className="h-4 w-4" aria-hidden />
                        )}
                        {tProducts("bulkGenerateDescriptions")} ({shortDescriptionCount})
                        {shortDescriptionDisabledReason ? (
                          <Badge variant="muted" className="ml-1">
                            {shortDescriptionDisabledReason}
                          </Badge>
                        ) : null}
                      </Button>
                    ) : null}
                  </FormActions>
                ) : null}
              </div>

              <div className="bazaar-admin-toolbar grid gap-3 md:grid-cols-2">
                <Input
                  value={filterSku}
                  onChange={(event) => setFilterSku(event.target.value)}
                  placeholder={t("preflight.filters.search")}
                />
                <Select value={filterIssue} onValueChange={setFilterIssue}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("preflight.filters.issue")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">{t("preflight.filters.all")}</SelectItem>
                    {ISSUE_CODES.map((code) => (
                      <SelectItem key={code} value={code}>
                        {t(`issues.${code}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {filteredFailedProducts.length ? (
                <div className="bazaar-admin-table-shell">
                  <div className="bazaar-admin-table-scroll">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("preflight.table.sku")}</TableHead>
                          <TableHead>{t("preflight.table.name")}</TableHead>
                          <TableHead>{t("preflight.table.issues")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredFailedProducts.map((row) => (
                          <TableRow key={`${row.sku}-${row.name}`}>
                            <TableCell className="font-mono text-xs">{row.sku || "-"}</TableCell>
                            <TableCell>{row.name || "-"}</TableCell>
                            <TableCell className="text-sm text-muted-foreground">
                              {row.issues.map((issue) => t(`issues.${issue}`)).join(", ")}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              ) : (
                <div className="bazaar-admin-empty min-h-[7rem]">{t("preflight.table.empty")}</div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card id={mMarketSection("export")} tabIndex={-1} className={sectionClassName}>
        <CardHeader className="bazaar-admin-section-header">
          <CardTitle>{t("export.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("export.reviewSubtitle")}</p>
          <p className="text-xs text-muted-foreground">{t("export.ruleRate")}</p>
          {cooldownRemainingSeconds > 0 ? (
            <Badge variant="warning">
              {t("export.cooldown", { countdown: formatMMarketCountdown(cooldownRemainingSeconds) })}
            </Badge>
          ) : null}

          <FormActions className="justify-start">
            <Button
              type="button"
              onClick={() => {
                setCatalogReviewOpen(true);
                refreshCatalogReview();
              }}
              disabled={Boolean(exportDisabledReason) || exportMutation.isLoading}
            >
              {t("export.reviewTitle")}
            </Button>
          </FormActions>

          {exportDisabledReason ? (
            <p className="text-xs text-muted-foreground">{exportDisabledReason}</p>
          ) : null}

          <div>
            <p className="mb-2 text-sm font-medium text-foreground">{t("history.title")}</p>
            <p className="mb-3 text-xs text-muted-foreground">{t("history.marketReview")}</p>
            {jobsQuery.isLoading ? (
              <div className="bazaar-admin-empty min-h-[8rem]">
                <Spinner className="h-4 w-4" />
                {tCommon("loading")}
              </div>
            ) : jobsQuery.error ? (
              <QueryErrorState error={jobsQuery.error} onRetry={() => void jobsQuery.refetch()} />
            ) : jobsQuery.data?.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {jobsQuery.data.map((job) => {
                  const stats =
                    job.payloadStatsJson &&
                    typeof job.payloadStatsJson === "object" &&
                    !Array.isArray(job.payloadStatsJson)
                      ? (job.payloadStatsJson as Record<string, unknown>)
                      : {};
                  const productCount = typeof stats.productCount === "number" ? stats.productCount : 0;
                  const storeName = typeof stats.storeName === "string" && stats.storeName.trim()
                    ? stats.storeName
                    : job.storeId || t("history.fullCatalog");

                  return (
                    <li key={job.id} className="space-y-2 p-3">
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <p className="break-words text-sm font-medium">{storeName}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatDateTime(job.createdAt, locale)} · {t("history.summary", { products: productCount })}
                          </p>
                        </div>
                        {job.errorReportJson ? (
                          <IconButton
                            variant="outline"
                            icon={DownloadIcon}
                            label={t("history.downloadError")}
                            href={`/api/m-market/jobs/${job.id}/error-report`}
                          />
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={statusBadgeVariant(job.status)}>
                          {t(`history.status.${job.status}`)}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {t(job.environment === MMarketEnvironment.PROD ? "connection.envProd" : "connection.envDev")}
                        </span>
                      </div>
                      <MarketplaceSubscriptionFailure report={job.errorReportJson} />
                      <MMarketPhotoIssue report={job.errorReportJson} />
                      {job.status === MMarketExportJobStatus.TIMED_OUT ? (
                        <p className="text-xs text-muted-foreground">{t("history.timedOutHint")}</p>
                      ) : null}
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

      <Modal
        open={Boolean(bulkProgress)}
        onOpenChange={(open) => {
          if (!open && !bulkProgressRunning) {
            setBulkProgress(null);
          }
        }}
        title={bulkProgressTitle}
        subtitle={bulkProgressSubtitle}
      >
        {bulkProgress ? (
          <div className="space-y-4">
            <div className="bazaar-admin-info-tile p-4">
              <div className="flex items-center justify-between gap-3 text-sm">
                <p className="font-medium text-foreground">
                  {tProducts("bulkGenerateDescriptionsProgressLabel", {
                    processed: bulkProgress.processedCount,
                    total: bulkProgress.totalCount,
                  })}
                </p>
                <span className="text-sm font-semibold text-foreground">
                  {bulkProgressPercent}%
                </span>
              </div>
              <div className="mt-3 h-2 rounded-md bg-border/70">
                <div
                  className="h-2 rounded-md bg-primary transition-all duration-300"
                  style={{ width: `${bulkProgressPercent}%` }}
                />
              </div>
              <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span>
                  {tProducts("bulkGenerateDescriptionsProgressBatch", {
                    current:
                      bulkProgress.batchCount > 0
                        ? Math.min(bulkProgress.batchCount, Math.max(1, bulkProgress.batchIndex))
                        : 0,
                    total: bulkProgress.batchCount,
                  })}
                </span>
                <span>
                  {tProducts("bulkGenerateDescriptionsProgressElapsed", {
                    seconds: bulkElapsedSeconds,
                  })}
                </span>
              </div>
            </div>

            <div
              className={
                bulkProgress.kind === "specs"
                  ? "grid grid-cols-2 gap-3 sm:grid-cols-5"
                  : "grid grid-cols-2 gap-3 sm:grid-cols-4"
              }
            >
              <div className="bazaar-admin-info-tile">
                <p className="text-xs text-muted-foreground">
                  {tProducts("bulkGenerateDescriptionsProgressUpdated")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {bulkProgress.updatedCount}
                </p>
              </div>
              {bulkProgress.kind === "specs" ? (
                <div className="bazaar-admin-info-tile">
                  <p className="text-xs text-muted-foreground">
                    {t("preflight.bulkProgressFilled")}
                  </p>
                  <p className="mt-1 text-lg font-semibold text-foreground">
                    {bulkProgress.filledCount}
                  </p>
                </div>
              ) : null}
              <div className="bazaar-admin-info-tile">
                <p className="text-xs text-muted-foreground">
                  {tProducts("bulkGenerateDescriptionsProgressSkipped")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {bulkProgress.skippedCount}
                </p>
              </div>
              <div className="bazaar-admin-info-tile">
                <p className="text-xs text-muted-foreground">
                  {tProducts("bulkGenerateDescriptionsProgressFailed")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {bulkProgress.failedCount}
                </p>
              </div>
              <div className="bazaar-admin-info-tile">
                <p className="text-xs text-muted-foreground">
                  {tProducts("bulkGenerateDescriptionsProgressDeferred")}
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {bulkProgress.deferredCount}
                </p>
              </div>
            </div>

            {bulkProgress.errorMessage ? (
              <div className="bazaar-admin-error">{bulkProgress.errorMessage}</div>
            ) : null}

            {bulkProgress.kind === "specs" && bulkProgress.items.length ? (
              <div className="bazaar-admin-table-shell max-h-80 overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tProducts("aiDescriptionJobProduct")}</TableHead>
                      <TableHead>{tProducts("aiDescriptionJobItemStatus")}</TableHead>
                      <TableHead>{t("preflight.bulkProgressFilled")}</TableHead>
                      <TableHead>{tProducts("aiDescriptionJobResult")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bulkProgress.items.map((item) => (
                      <TableRow key={item.productId}>
                        <TableCell>
                          <p className="font-medium text-foreground">{item.name}</p>
                          <p className="font-mono text-xs text-muted-foreground">{item.sku}</p>
                        </TableCell>
                        <TableCell>
                          <Badge variant={bulkItemStatusBadgeVariant(item.status)}>
                            {t(`preflight.bulkItemStatus.${item.status}`)}
                          </Badge>
                        </TableCell>
                        <TableCell>{item.filledValueCount}</TableCell>
                        <TableCell className="max-w-sm">
                          {item.errorMessage ? (
                            <p className="text-sm text-danger">
                              {tErrors.has?.(item.errorMessage)
                                ? tErrors(item.errorMessage)
                                : item.errorMessage}
                            </p>
                          ) : (
                            <span className="text-sm text-muted-foreground">-</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}

            {!bulkProgressRunning ? (
              <FormActions>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={() => setBulkProgress(null)}
                >
                  {tCommon("close")}
                </Button>
              </FormActions>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(descriptionGenerationJobId)}
        onOpenChange={(open) => {
          if (!open && !descriptionGenerationRunning) {
            setDescriptionGenerationJobId(null);
          }
        }}
        title={tProducts("bulkGenerateDescriptionsProgressTitle")}
        subtitle={
          descriptionGenerationJob
            ? isDescriptionGenerationJobRunning(descriptionGenerationJob.status)
              ? tProducts("bulkGenerateDescriptionsProgressRunning")
              : descriptionGenerationJob.failedCount > 0
                ? tProducts("bulkGenerateDescriptionsProgressPartial")
                : tProducts("bulkGenerateDescriptionsProgressDone")
            : undefined
        }
      >
        {descriptionGenerationJob ? (
          <ProductDescriptionGenerationProgress
            job={descriptionGenerationJob}
            retryDisabled={retryDescriptionGenerationJobMutation.isLoading}
            onRetryFailed={() =>
              retryDescriptionGenerationJobMutation.mutate({
                jobId: descriptionGenerationJob.id,
              })
            }
            onClose={() => setDescriptionGenerationJobId(null)}
          />
        ) : descriptionGenerationJobQuery.isLoading ? (
          <div className="bazaar-admin-empty min-h-[7rem]">
            <Spinner className="h-4 w-4" />
            {tCommon("loading")}
          </div>
        ) : null}
      </Modal>

      <MMarketCatalogExportReview
        open={catalogReviewOpen}
        onOpenChange={(open) => {
          if (!exportMutation.isLoading) setCatalogReviewOpen(open);
        }}
        review={catalogReview}
        live={savedEnvironment === MMarketEnvironment.PROD}
        error={reviewError}
        loading={catalogReviewQuery.isFetching}
        sending={exportMutation.isLoading}
        canSend={canSendCatalog}
        cooldownSeconds={cooldownRemainingSeconds}
        onRecheck={refreshCatalogReview}
        onSend={() => {
          if (canSendCatalog && catalogReview) {
            exportMutation.mutate({ reviewKey: catalogReview.reviewKey });
          }
        }}
      />
      {confirmDialog}
    </div>
  );
};

export default MMarketSettingsPage;
