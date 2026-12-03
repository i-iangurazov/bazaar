CREATE TABLE "WarehousePriceLink" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "sourceStoreId" TEXT NOT NULL,
  "targetStoreId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WarehousePriceLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WarehousePriceLink_different_stores" CHECK ("sourceStoreId" <> "targetStoreId"),
  CONSTRAINT "WarehousePriceLink_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "WarehousePriceLink_sourceStoreId_organizationId_fkey"
    FOREIGN KEY ("sourceStoreId", "organizationId") REFERENCES "Store"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "WarehousePriceLink_targetStoreId_organizationId_fkey"
    FOREIGN KEY ("targetStoreId", "organizationId") REFERENCES "Store"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "WarehousePriceLink_targetStoreId_key" ON "WarehousePriceLink"("targetStoreId");
CREATE INDEX "WarehousePriceLink_organizationId_sourceStoreId_idx" ON "WarehousePriceLink"("organizationId", "sourceStoreId");

CREATE TABLE "WarehousePriceOverride" (
  "linkId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "variantKey" TEXT NOT NULL DEFAULT 'BASE',
  "retail" BOOLEAN NOT NULL DEFAULT false,
  "wholesale" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "WarehousePriceOverride_pkey" PRIMARY KEY ("linkId", "productId", "variantKey"),
  CONSTRAINT "WarehousePriceOverride_linkId_fkey"
    FOREIGN KEY ("linkId") REFERENCES "WarehousePriceLink"("id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "WarehousePriceOverride_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE INDEX "WarehousePriceOverride_productId_idx" ON "WarehousePriceOverride"("productId");

CREATE FUNCTION bazaar_check_warehouse_price_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW."organizationId" IS DISTINCT FROM OLD."organizationId" OR
    NEW."sourceStoreId" IS DISTINCT FROM OLD."sourceStoreId" OR
    NEW."targetStoreId" IS DISTINCT FROM OLD."targetStoreId"
  ) THEN
    RAISE EXCEPTION 'warehousePriceLinkConflict' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('warehouse-prices:' || NEW."organizationId", 0));
  IF EXISTS (
    SELECT 1 FROM "WarehousePriceLink" link
    WHERE link."organizationId" = NEW."organizationId"
      AND (link."targetStoreId" = NEW."sourceStoreId" OR link."sourceStoreId" = NEW."targetStoreId")
  ) THEN
    RAISE EXCEPTION 'warehousePriceLinkConflict' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER warehouse_price_link_scope BEFORE INSERT OR UPDATE OF "organizationId", "sourceStoreId", "targetStoreId"
  ON "WarehousePriceLink" FOR EACH ROW EXECUTE FUNCTION bazaar_check_warehouse_price_link();

CREATE FUNCTION bazaar_check_warehouse_price_override() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "WarehousePriceLink" link
    JOIN "Product" product ON product."id" = NEW."productId" AND product."organizationId" = link."organizationId"
    WHERE link."id" = NEW."linkId"
  ) THEN
    RAISE EXCEPTION 'warehousePriceLinkConflict' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER warehouse_price_override_scope BEFORE INSERT OR UPDATE OF "linkId", "productId"
  ON "WarehousePriceOverride" FOR EACH ROW EXECUTE FUNCTION bazaar_check_warehouse_price_override();
