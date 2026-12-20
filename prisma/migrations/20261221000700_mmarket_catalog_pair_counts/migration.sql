-- Compact per-row pair counts avoid scanning a branch join for each filtered catalog view.
ALTER TABLE "MMarketCatalogReadRow"
  ADD COLUMN "pairCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "toAddStores" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
