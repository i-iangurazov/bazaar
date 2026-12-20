CREATE TYPE "MMarketDraftJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');
CREATE TYPE "MMarketDraftJobItemStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED');

CREATE TABLE "MMarketDraftJob" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "targetDigest" TEXT NOT NULL,
  "status" "MMarketDraftJobStatus" NOT NULL DEFAULT 'QUEUED',
  "stopReason" TEXT,
  "cancelRequestedAt" TIMESTAMP(3),
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MMarketDraftJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MMarketDraftJob_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MMarketDraftJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "MMarketDraftJobItem" (
  "jobId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "status" "MMarketDraftJobItemStatus" NOT NULL DEFAULT 'PENDING',
  "errorMessage" TEXT,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "MMarketDraftJobItem_pkey" PRIMARY KEY ("jobId", "productId"),
  CONSTRAINT "MMarketDraftJobItem_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MMarketDraftJob"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "MMarketDraftJob_organizationId_createdById_requestId_key" ON "MMarketDraftJob"("organizationId", "createdById", "requestId");
CREATE INDEX "MMarketDraftJob_organizationId_createdById_createdAt_idx" ON "MMarketDraftJob"("organizationId", "createdById", "createdAt");
CREATE INDEX "MMarketDraftJob_status_leaseExpiresAt_updatedAt_idx" ON "MMarketDraftJob"("status", "leaseExpiresAt", "updatedAt");
CREATE INDEX "MMarketDraftJobItem_jobId_status_position_idx" ON "MMarketDraftJobItem"("jobId", "status", "position");
