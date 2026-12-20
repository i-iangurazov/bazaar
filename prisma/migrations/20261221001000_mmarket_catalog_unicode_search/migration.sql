-- pg_trgm does not recognize Cyrillic word characters with LC_CTYPE=C.
-- Use ASCII hex trigrams of the UTF-8 representation and retain a literal
-- text recheck in application SQL. The underlying search text is unchanged.
CREATE FUNCTION "mmarket_search_hex"(text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN encode(convert_to($1, 'UTF8'), 'hex');

CREATE INDEX CONCURRENTLY "MMCatalogReadRow_scope_search_hex_gin_idx"
  ON "MMarketCatalogReadRow" USING GIN ("generationId" text_ops, "mmarket_search_hex"("searchText") gin_trgm_ops);
CREATE INDEX CONCURRENTLY "MMCatalogReadRow_scope_workspace_search_hex_gin_idx"
  ON "MMarketCatalogReadRow" USING GIN ("generationId" text_ops, "mmarket_search_hex"("workspaceSearchText") gin_trgm_ops);

-- The expression indexes also cover non-Cyrillic searches.
DROP INDEX CONCURRENTLY "MMCatalogReadRow_search_gin_idx";
DROP INDEX CONCURRENTLY "MMCatalogReadRow_workspace_search_gin_idx";
DROP INDEX CONCURRENTLY "MMCatalogReadRow_scope_search_gin_idx";
DROP INDEX CONCURRENTLY "MMCatalogReadRow_scope_workspace_search_gin_idx";
