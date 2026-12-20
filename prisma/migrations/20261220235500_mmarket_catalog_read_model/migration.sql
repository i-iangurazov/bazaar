-- Disposable marketplace read model. Only new relations are created.
-- Source cards, quantities, prices and marketplace inclusion records are never updated.
CREATE TYPE "MMarketCatalogReadStatus" AS ENUM ('BUILDING', 'MATCHING', 'READY', 'FAILED', 'DELETING');

CREATE TABLE "MMarketCatalogReadGeneration" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "allStores" BOOLEAN NOT NULL,
    "storeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" "MMarketCatalogReadStatus" NOT NULL DEFAULT 'BUILDING',
    "cursor" TEXT,
    "matchCursor" TEXT,
    "processedCount" INTEGER NOT NULL DEFAULT 0,
    "matchProcessedCount" INTEGER NOT NULL DEFAULT 0,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "totalCount" INTEGER,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "refreshRequestedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB,
    CONSTRAINT "MMarketCatalogReadGeneration_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MMarketCatalogReadGeneration_org_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadRow" (
    "generationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "sortName" TEXT NOT NULL,
    "sortSku" TEXT NOT NULL,
    "normalizedSku" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,
    "workspaceSearchText" TEXT NOT NULL,
    "barcodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reviewKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "ready" BOOLEAN NOT NULL,
    "missingPhotos" INTEGER NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "availableCount" INTEGER NOT NULL,
    "draftRevision" INTEGER,
    "canPrepare" BOOLEAN NOT NULL,
    "canMatch" BOOLEAN NOT NULL,
    "canConfirmMaker" BOOLEAN NOT NULL,
    "aiEligible" BOOLEAN NOT NULL,
    "matchTitleKey" TEXT,
    "matchModelKey" TEXT,
    "matchBrandKey" TEXT,
    "matchTypeKey" TEXT,
    "matchColorKey" TEXT,
    "matchListingKey" TEXT,
    "matchManufacturerKey" TEXT,
    "hasMatchTarget" BOOLEAN NOT NULL DEFAULT false,
    "matchSource" JSONB,
    "matchTarget" JSONB,
    "matchRecord" JSONB,
    "matchRecordMakerKey" TEXT,
    "payload" JSONB NOT NULL,
    CONSTRAINT "MMarketCatalogReadRow_pkey" PRIMARY KEY ("generationId", "productId"),
    CONSTRAINT "MMarketCatalogReadRow_generation_fkey" FOREIGN KEY ("generationId") REFERENCES "MMarketCatalogReadGeneration"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadPair" (
    "generationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION,
    "price" DOUBLE PRECISION,
    "available" BOOLEAN NOT NULL,
    "selected" BOOLEAN NOT NULL,
    "exported" BOOLEAN NOT NULL,
    CONSTRAINT "MMarketCatalogReadPair_pkey" PRIMARY KEY ("generationId", "productId", "storeId"),
    CONSTRAINT "MMarketCatalogReadPair_generation_fkey" FOREIGN KEY ("generationId") REFERENCES "MMarketCatalogReadGeneration"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadHistory" (
    "generationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storeKey" TEXT NOT NULL,
    "storeId" TEXT,
    "sentSku" TEXT,
    "sentBranchId" TEXT,
    CONSTRAINT "MMarketCatalogReadHistory_pkey" PRIMARY KEY ("generationId", "productId", "storeKey"),
    CONSTRAINT "MMarketCatalogReadHistory_generation_fkey" FOREIGN KEY ("generationId") REFERENCES "MMarketCatalogReadGeneration"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadUnavailable" (
    "generationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    CONSTRAINT "MMarketCatalogReadUnavailable_pkey" PRIMARY KEY ("generationId", "productId", "storeId"),
    CONSTRAINT "MMarketCatalogReadUnavailable_generation_fkey" FOREIGN KEY ("generationId") REFERENCES "MMarketCatalogReadGeneration"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadSelection" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "generationId" TEXT NOT NULL,
    "filter" JSONB NOT NULL,
    "count" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MMarketCatalogReadSelection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MMarketCatalogReadSelection_org_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketCatalogReadSelectionRow" (
    "selectionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    CONSTRAINT "MMarketCatalogReadSelectionRow_pkey" PRIMARY KEY ("selectionId", "productId"),
    CONSTRAINT "MMarketCatalogReadSelectionRow_selection_fkey" FOREIGN KEY ("selectionId") REFERENCES "MMarketCatalogReadSelection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MMCatalogReadGeneration_scope_status_idx" ON "MMarketCatalogReadGeneration"("organizationId", "scopeHash", "status", "completedAt");
CREATE INDEX "MMCatalogReadGeneration_lease_idx" ON "MMarketCatalogReadGeneration"("status", "leaseExpiresAt", "updatedAt");
CREATE INDEX "MMCatalogReadGeneration_expiry_idx" ON "MMarketCatalogReadGeneration"("expiresAt");
CREATE INDEX "MMCatalogReadRow_name_idx" ON "MMarketCatalogReadRow"("generationId", "sortName", "sortSku", "productId");
CREATE INDEX "MMCatalogReadRow_sku_idx" ON "MMarketCatalogReadRow"("generationId", "sortSku", "sortName", "productId");
CREATE INDEX "MMCatalogReadRow_category_idx" ON "MMarketCatalogReadRow"("generationId", "category", "sortName", "sortSku", "productId");
CREATE INDEX "MMCatalogReadRow_ready_idx" ON "MMarketCatalogReadRow"("generationId", "ready", "sortName", "sortSku", "productId");
CREATE INDEX "MMCatalogReadRow_normalizedSku_idx" ON "MMarketCatalogReadRow"("generationId", "normalizedSku");
CREATE INDEX "MMCatalogReadRow_match_title_idx" ON "MMarketCatalogReadRow"("generationId", "matchTitleKey", "productId");
CREATE INDEX "MMCatalogReadRow_match_model_idx" ON "MMarketCatalogReadRow"("generationId", "matchModelKey", "productId");
CREATE INDEX "MMCatalogReadRow_match_target_idx" ON "MMarketCatalogReadRow"("generationId", "hasMatchTarget", "productId");
CREATE INDEX "MMCatalogReadRow_reasons_gin_idx" ON "MMarketCatalogReadRow" USING GIN ("reasons");
CREATE INDEX "MMCatalogReadRow_reviewKeys_gin_idx" ON "MMarketCatalogReadRow" USING GIN ("reviewKeys");
-- Case-normalized literal substring search uses the trigram index, followed by
-- an exact per-field match to prevent a match across concatenation boundaries.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "MMCatalogReadRow_search_gin_idx" ON "MMarketCatalogReadRow" USING GIN ("searchText" gin_trgm_ops);
CREATE INDEX "MMCatalogReadRow_workspace_search_gin_idx" ON "MMarketCatalogReadRow" USING GIN ("workspaceSearchText" gin_trgm_ops);
CREATE INDEX "MMCatalogReadPair_store_available_idx" ON "MMarketCatalogReadPair"("generationId", "storeId", "available", "productId");
CREATE INDEX "MMCatalogReadPair_store_selected_idx" ON "MMarketCatalogReadPair"("generationId", "storeId", "selected", "productId");
CREATE INDEX "MMCatalogReadSelection_scope_idx" ON "MMarketCatalogReadSelection"("organizationId", "userId", "scopeHash", "expiresAt");
CREATE INDEX "MMCatalogReadSelection_expiry_idx" ON "MMarketCatalogReadSelection"("expiresAt");
