BEGIN;
CREATE OR REPLACE FUNCTION "enforceSubscriptionMarketplaceChannel"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE contract "SubscriptionContract"; org "Organization"; channel TEXT; other TEXT; effective JSONB;
BEGIN
  IF NEW."apiTokenEncrypted" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO org FROM "Organization" WHERE id = NEW."orgId" FOR UPDATE;
  SELECT * INTO contract FROM "SubscriptionContract" WHERE "organizationId" = NEW."orgId";
  IF contract."catalogVersion" IS DISTINCT FROM '2026-11' OR contract."lifetimeAccess" THEN RETURN NEW; END IF;
  channel := CASE TG_TABLE_NAME WHEN 'MMarketIntegration' THEN 'MMARKET' WHEN 'BakaiStoreIntegration' THEN 'BAKAI' ELSE 'OMARKET' END;
  -- Match getOrganizationPlan: a manual grant uses the contracted plan.
  -- A previous self-service purchase must neither grant nor deny this channel.
  IF org."subscriptionBillingMode" = 'SELF_SERVE' THEN
    SELECT "purchaseSnapshot"->'entitlements' INTO effective FROM "SubscriptionPeriod"
      WHERE "revokedAt" IS NULL AND "dependencyRevokedAt" IS NULL AND ("parentPeriodId" IS NULL OR "endsAt">CURRENT_TIMESTAMP) AND "organizationId" = NEW."orgId" AND "startsAt" <= CURRENT_TIMESTAMP
      ORDER BY "startsAt" DESC, "createdAt" DESC, id DESC LIMIT 1;
  END IF;
  effective := COALESCE(effective, contract."termsSnapshot"->'plans'->(CASE WHEN org.plan::text = 'PRO' THEN 'BUSINESS' ELSE org.plan::text END));
  IF COALESCE((effective->'features'->>'marketplaces')::BOOLEAN, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'featureLockedPlan' USING ERRCODE = '23514';
  END IF;
  IF (TG_OP = 'INSERT' OR OLD."apiTokenEncrypted" IS NULL) AND (
    EXISTS (SELECT 1 FROM "SubscriptionPeriod" WHERE "revokedAt" IS NULL AND "dependencyRevokedAt" IS NULL AND ("parentPeriodId" IS NULL OR "endsAt">CURRENT_TIMESTAMP) AND "organizationId" = NEW."orgId" AND "startsAt" > CURRENT_TIMESTAMP
      AND COALESCE(("purchaseSnapshot"->'entitlements'->'features'->>'marketplaces')::BOOLEAN, false) IS NOT TRUE)
    OR EXISTS (SELECT 1 FROM "SubscriptionInvoice" WHERE "organizationId" = NEW."orgId"
      AND status IN ('CREATING','PENDING','REVIEW') AND "purchaseSnapshot" IS NOT NULL
      AND COALESCE(("purchaseSnapshot"->'entitlements'->'features'->>'marketplaces')::BOOLEAN, false) IS NOT TRUE)
    OR EXISTS (SELECT 1 FROM "ApplePurchaseIntent" WHERE "organizationId" = NEW."orgId" AND scope = 'SUBSCRIPTION' AND status IN ('PENDING','REVIEW')
      AND NOT COALESCE(("purchaseSnapshot"->'entitlements'->'features'->>'marketplaces')::boolean, false))
    OR EXISTS (SELECT 1 FROM "AppleSubscriptionChain" WHERE "organizationId" = NEW."orgId" AND "pendingChangeOffer" IS NOT NULL AND "autoRenewEnabled" IS TRUE
      AND NOT COALESCE(("pendingChangeOffer"->'entitlements'->'features'->>'marketplaces')::boolean, false))
  ) THEN
    RAISE EXCEPTION 'billingScheduledFeatureConflict' USING ERRCODE = '23514';
  END IF;
  FOREACH other IN ARRAY ARRAY['MMARKET','BAKAI','OMARKET'] LOOP
    IF other <> channel AND "subscriptionMarketplaceChannelBusy"(NEW."orgId", other) THEN
      RAISE EXCEPTION 'billingMarketplaceChannelInUse' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF contract."selectedMarketplaceChannel" IS NOT NULL AND contract."selectedMarketplaceChannel" <> channel
    AND "subscriptionMarketplaceChannelBusy"(NEW."orgId", contract."selectedMarketplaceChannel") THEN
    RAISE EXCEPTION 'billingMarketplaceChannelInUse' USING ERRCODE = '23514';
  END IF;
  UPDATE "SubscriptionContract" SET "selectedMarketplaceChannel" = channel WHERE "organizationId" = NEW."orgId";
  RETURN NEW;
END; $$;
COMMIT;
