-- Narrow search/read statistics, excluding expensive listing JSON and matching evidence.
CREATE TABLE "MMarketCatalogSearchFact" (
  "generationId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "searchText" TEXT NOT NULL,
  "workspaceSearchText" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "sortName" TEXT NOT NULL,
  "sortSku" TEXT NOT NULL,
  "reasons" TEXT[] NOT NULL,
  "ready" BOOLEAN NOT NULL,
  "selectedCount" INTEGER NOT NULL,
  "missingPhotos" INTEGER NOT NULL,
  "pairCount" INTEGER NOT NULL,
  "availableCount" INTEGER NOT NULL,
  "toAddStores" TEXT[] NOT NULL,
  "draftRevision" INTEGER,
  "draftStale" BOOLEAN NOT NULL,
  "canPrepare" BOOLEAN NOT NULL,
  "canMatch" BOOLEAN NOT NULL,
  "canConfirmMaker" BOOLEAN NOT NULL,
  "hasReference" BOOLEAN NOT NULL,
  "hasCategoryGroup" BOOLEAN NOT NULL,
  "canFill" BOOLEAN NOT NULL,
  "aiEligible" BOOLEAN NOT NULL,
  "supplierEligible" BOOLEAN NOT NULL,
  "reviewKeys" TEXT[] NOT NULL,
  "availableStoreIds" TEXT[] NOT NULL,
  "pairStoreIds" TEXT[] NOT NULL,
  "selectedStoreIds" TEXT[] NOT NULL,
  CONSTRAINT "MMarketCatalogSearchFact_pkey" PRIMARY KEY ("generationId", "productId"),
  CONSTRAINT "MMarketCatalogSearchFact_generationId_productId_fkey"
    FOREIGN KEY ("generationId", "productId") REFERENCES "MMarketCatalogReadRow"("generationId", "productId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MMCatalogSearchFact_scope_search_hex_idx" ON "MMarketCatalogSearchFact" USING GIN ("generationId" text_ops, "mmarket_search_hex"("searchText") gin_trgm_ops);
CREATE INDEX "MMCatalogSearchFact_scope_workspace_hex_idx" ON "MMarketCatalogSearchFact" USING GIN ("generationId" text_ops, "mmarket_search_hex"("workspaceSearchText") gin_trgm_ops);
CREATE INDEX "MMCatalogSearchFact_name_idx" ON "MMarketCatalogSearchFact"("generationId","sortName","sortSku","productId");
CREATE INDEX "MMCatalogSearchFact_sku_idx" ON "MMarketCatalogSearchFact"("generationId","sortSku","sortName","productId");

CREATE FUNCTION "mmarket_search_fact_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "MMarketCatalogSearchFact" ("generationId", "productId", "searchText", "workspaceSearchText", "category", "sortName", "sortSku", "reasons", "ready", "selectedCount", "missingPhotos", "pairCount", "availableCount", "toAddStores", "draftRevision", "draftStale", "canPrepare", "canMatch", "canConfirmMaker", "hasReference", "hasCategoryGroup", "canFill", "aiEligible", "supplierEligible", "reviewKeys", "availableStoreIds", "pairStoreIds", "selectedStoreIds")
  SELECT n."generationId", n."productId", n."searchText", n."workspaceSearchText", n."category", n."sortName", n."sortSku", n."reasons", n."ready", n."selectedCount", n."missingPhotos", n."pairCount", n."availableCount", n."toAddStores", n."draftRevision", n."draftStale", n."canPrepare", n."canMatch", n."canConfirmMaker", n."hasReference", n."hasCategoryGroup", n."canFill", n."aiEligible", n."supplierEligible", n."reviewKeys", ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'storeIds')='array' THEN n.payload->'storeIds' ELSE '[]'::jsonb END)), ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'storeIds')='array' THEN n.payload->'storeIds' ELSE '[]'::jsonb END)) || ARRAY(SELECT item->>'storeId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(n.payload->'unavailable')='array' THEN n.payload->'unavailable' ELSE '[]'::jsonb END) item), ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'selectedStores')='array' THEN n.payload->'selectedStores' ELSE '[]'::jsonb END))
  FROM inserted_rows n;
  RETURN NULL;
END;
$$;

CREATE FUNCTION "mmarket_search_fact_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "MMarketCatalogSearchFact" ("generationId", "productId", "searchText", "workspaceSearchText", "category", "sortName", "sortSku", "reasons", "ready", "selectedCount", "missingPhotos", "pairCount", "availableCount", "toAddStores", "draftRevision", "draftStale", "canPrepare", "canMatch", "canConfirmMaker", "hasReference", "hasCategoryGroup", "canFill", "aiEligible", "supplierEligible", "reviewKeys", "availableStoreIds", "pairStoreIds", "selectedStoreIds")
  SELECT n."generationId", n."productId", n."searchText", n."workspaceSearchText", n."category", n."sortName", n."sortSku", n."reasons", n."ready", n."selectedCount", n."missingPhotos", n."pairCount", n."availableCount", n."toAddStores", n."draftRevision", n."draftStale", n."canPrepare", n."canMatch", n."canConfirmMaker", n."hasReference", n."hasCategoryGroup", n."canFill", n."aiEligible", n."supplierEligible", n."reviewKeys", ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'storeIds')='array' THEN n.payload->'storeIds' ELSE '[]'::jsonb END)), ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'storeIds')='array' THEN n.payload->'storeIds' ELSE '[]'::jsonb END)) || ARRAY(SELECT item->>'storeId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(n.payload->'unavailable')='array' THEN n.payload->'unavailable' ELSE '[]'::jsonb END) item), ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.payload->'selectedStores')='array' THEN n.payload->'selectedStores' ELSE '[]'::jsonb END))
  FROM updated_rows n JOIN previous_rows o USING ("generationId","productId")
  WHERE n."searchText" IS DISTINCT FROM o."searchText" OR
      n."workspaceSearchText" IS DISTINCT FROM o."workspaceSearchText" OR
      n."category" IS DISTINCT FROM o."category" OR
      n."sortName" IS DISTINCT FROM o."sortName" OR
      n."sortSku" IS DISTINCT FROM o."sortSku" OR
      n."reasons" IS DISTINCT FROM o."reasons" OR
      n."ready" IS DISTINCT FROM o."ready" OR
      n."selectedCount" IS DISTINCT FROM o."selectedCount" OR
      n."missingPhotos" IS DISTINCT FROM o."missingPhotos" OR
      n."pairCount" IS DISTINCT FROM o."pairCount" OR
      n."availableCount" IS DISTINCT FROM o."availableCount" OR
      n."toAddStores" IS DISTINCT FROM o."toAddStores" OR
      n."draftRevision" IS DISTINCT FROM o."draftRevision" OR
      n."draftStale" IS DISTINCT FROM o."draftStale" OR
      n."canPrepare" IS DISTINCT FROM o."canPrepare" OR
      n."canMatch" IS DISTINCT FROM o."canMatch" OR
      n."canConfirmMaker" IS DISTINCT FROM o."canConfirmMaker" OR
      n."hasReference" IS DISTINCT FROM o."hasReference" OR
      n."hasCategoryGroup" IS DISTINCT FROM o."hasCategoryGroup" OR
      n."canFill" IS DISTINCT FROM o."canFill" OR
      n."aiEligible" IS DISTINCT FROM o."aiEligible" OR
      n."supplierEligible" IS DISTINCT FROM o."supplierEligible" OR
      n."reviewKeys" IS DISTINCT FROM o."reviewKeys"
      OR n.payload->'storeIds' IS DISTINCT FROM o.payload->'storeIds'
      OR n.payload->'unavailable' IS DISTINCT FROM o.payload->'unavailable'
      OR n.payload->'selectedStores' IS DISTINCT FROM o.payload->'selectedStores'
  ON CONFLICT ("generationId","productId") DO UPDATE SET
    "searchText"=EXCLUDED."searchText",
    "workspaceSearchText"=EXCLUDED."workspaceSearchText",
    "category"=EXCLUDED."category",
    "sortName"=EXCLUDED."sortName",
    "sortSku"=EXCLUDED."sortSku",
    "reasons"=EXCLUDED."reasons",
    "ready"=EXCLUDED."ready",
    "selectedCount"=EXCLUDED."selectedCount",
    "missingPhotos"=EXCLUDED."missingPhotos",
    "pairCount"=EXCLUDED."pairCount",
    "availableCount"=EXCLUDED."availableCount",
    "toAddStores"=EXCLUDED."toAddStores",
    "draftRevision"=EXCLUDED."draftRevision",
    "draftStale"=EXCLUDED."draftStale",
    "canPrepare"=EXCLUDED."canPrepare",
    "canMatch"=EXCLUDED."canMatch",
    "canConfirmMaker"=EXCLUDED."canConfirmMaker",
    "hasReference"=EXCLUDED."hasReference",
    "hasCategoryGroup"=EXCLUDED."hasCategoryGroup",
    "canFill"=EXCLUDED."canFill",
    "aiEligible"=EXCLUDED."aiEligible",
    "supplierEligible"=EXCLUDED."supplierEligible",
    "reviewKeys"=EXCLUDED."reviewKeys",
    "availableStoreIds"=EXCLUDED."availableStoreIds",
    "pairStoreIds"=EXCLUDED."pairStoreIds",
    "selectedStoreIds"=EXCLUDED."selectedStoreIds";
  RETURN NULL;
END;
$$;

-- Set-based transitions also keep facts correct if an older worker updates a
-- projection during deployment. Existing generations retain the exact
-- positive-query fallback until the next normal generation completes.
CREATE TRIGGER "MMarketCatalogReadRow_search_fact_insert" AFTER INSERT ON "MMarketCatalogReadRow"
REFERENCING NEW TABLE AS inserted_rows FOR EACH STATEMENT EXECUTE FUNCTION "mmarket_search_fact_insert"();
CREATE TRIGGER "MMarketCatalogReadRow_search_fact_update" AFTER UPDATE ON "MMarketCatalogReadRow"
REFERENCING OLD TABLE AS previous_rows NEW TABLE AS updated_rows FOR EACH STATEMENT EXECUTE FUNCTION "mmarket_search_fact_update"();
