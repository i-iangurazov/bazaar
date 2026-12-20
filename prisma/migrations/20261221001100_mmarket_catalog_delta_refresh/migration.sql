ALTER TABLE "MMarketCatalogReadGeneration"
  ADD COLUMN "dirtyProductIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "viewId" TEXT;
CREATE UNIQUE INDEX "MMarketCatalogReadGeneration_viewId_key" ON "MMarketCatalogReadGeneration"("viewId");
