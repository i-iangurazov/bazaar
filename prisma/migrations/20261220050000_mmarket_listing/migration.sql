-- Overrides are exclusive to the channel. No product or inventory rows are copied.
ALTER TABLE "MMarketDraft"
  ADD COLUMN "listingTitle" TEXT,
  ADD COLUMN "photoUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "MMarketIncludedProduct"
  ADD COLUMN "sentSku" TEXT,
  ADD COLUMN "sentBranchId" TEXT;
