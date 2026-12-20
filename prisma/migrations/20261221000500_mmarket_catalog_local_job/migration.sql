CREATE TABLE "MMarketCatalogLocalJob" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "requestId" TEXT NOT NULL,
  "targetDigest" TEXT NOT NULL,
  "selectionId" TEXT NOT NULL,
  "generationId" TEXT NOT NULL,
  "scopeHash" TEXT NOT NULL,
  "allStores" BOOLEAN NOT NULL,
  "storeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "action" TEXT NOT NULL CHECK ("action" IN ('prepare','create','match')),
  "status" "MMarketDraftJobStatus" NOT NULL DEFAULT 'QUEUED',
  "cursor" TEXT,
  "totalCount" INTEGER NOT NULL DEFAULT 0,
  "processedCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "createdCount" INTEGER NOT NULL DEFAULT 0,
  "updatedCount" INTEGER NOT NULL DEFAULT 0,
  "filledCount" INTEGER NOT NULL DEFAULT 0,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "errorMessage" TEXT,
  "cancelRequestedAt" TIMESTAMP(3),
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "MMCatalogLocalJob_request_key" ON "MMarketCatalogLocalJob"("organizationId","createdById","requestId");
CREATE INDEX "MMCatalogLocalJob_selection_idx" ON "MMarketCatalogLocalJob"("organizationId","createdById","selectionId","createdAt");
CREATE INDEX "MMCatalogLocalJob_lease_idx" ON "MMarketCatalogLocalJob"("status","leaseExpiresAt","updatedAt");
CREATE INDEX "MMCatalogLocalJob_cleanup_idx" ON "MMarketCatalogLocalJob"("completedAt");

CREATE TABLE "MMarketCatalogLocalJobItem" (
  "jobId" TEXT NOT NULL REFERENCES "MMarketCatalogLocalJob"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "productId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "errorMessage" TEXT,
  PRIMARY KEY ("jobId","productId")
);
