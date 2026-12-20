CREATE TABLE "MMarketDraft" (
    "organizationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '',
    "manufacturer" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "sourceHash" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "aiAt" TIMESTAMP(3),
    "aiLeaseUntil" TIMESTAMP(3),
    CONSTRAINT "MMarketDraft_pkey" PRIMARY KEY ("productId", "organizationId"),
    CONSTRAINT "MMarketDraft_productId_organizationId_fkey"
      FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId")
      ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MMarketDraft_organizationId_updatedAt_idx" ON "MMarketDraft"("organizationId", "updatedAt");
