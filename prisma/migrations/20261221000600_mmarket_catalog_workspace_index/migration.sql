-- Additional compact flags keep workspace counts and filters off large JSON fields.
ALTER TABLE "MMarketCatalogReadRow"
  ADD COLUMN "draftStale" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hasReference" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hasCategoryGroup" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canFill" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supplierEligible" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MMarketCatalogReadSelection"
  ADD COLUMN "statsGenerationId" TEXT,
  ADD COLUMN "stats" JSONB;
