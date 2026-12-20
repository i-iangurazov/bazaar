-- Search a frozen generation without traversing trigram matches from other organizations.
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE INDEX "MMCatalogReadRow_scope_search_gin_idx"
  ON "MMarketCatalogReadRow" USING GIN ("generationId" text_ops, "searchText" gin_trgm_ops);
CREATE INDEX "MMCatalogReadRow_scope_workspace_search_gin_idx"
  ON "MMarketCatalogReadRow" USING GIN ("generationId" text_ops, "workspaceSearchText" gin_trgm_ops);
