import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { BranchPriceApplyInput, BranchPriceInput } from "@/lib/branchPrices";
import { prisma } from "@/server/db/prisma";
import { eventBus } from "@/server/events/eventBus";
import { getLogger } from "@/server/logging";
import { lockAssortment } from "./assortmentPolicy";
import { writeAssortmentPrices, type AssortmentPriceWrite } from "./assortmentPrices";
import { writeAuditLog } from "./audit";
import { invalidateBazaarApiProductsCacheForStore } from "./bazaarApi";
import { invalidateBazaarCatalogCacheForStore } from "./bazaarCatalog";
import { AppError } from "./errors";
import { withIdempotency } from "./idempotency";
import { toJson } from "./json";
import { assertTrialActive } from "./planLimits";
import { listAccessibleStores } from "./storeAccess";
import { resolveStrictStoreSellingPrice } from "./storeSellingPrice";

type Tx = Prisma.TransactionClient;
type Principal = { actorId: string; organizationId: string };
type Kind = "retail" | "wholesale";
type Price = Record<Kind, string | null>;
type Example = {
  storeId: string;
  productId: string;
  productName: string;
  sku: string;
} & Partial<Record<Kind, { before: number | null; after: number }>>;

const PRICE_KINDS: Kind[] = ["retail", "wholesale"];
const stale = () => new AppError("branchPriceReviewStale", "CONFLICT", 409);
const pairKey = (storeId: string, productId: string) => JSON.stringify([storeId, productId]);
const keyFor = (row: { storeId: string; productId: string }) => pairKey(row.storeId, row.productId);
const normalize = (input: BranchPriceInput): BranchPriceInput => ({
  ...input,
  productIds: [...input.productIds].sort(),
  targetStoreIds: [...input.targetStoreIds].sort(),
});

function signature(principal: Principal, body: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new AppError("serviceUnavailable", "INTERNAL_SERVER_ERROR", 503);
  return createHmac("sha256", secret)
    .update(JSON.stringify(["branchPrices", principal.organizationId, principal.actorId, body]))
    .digest("hex");
}

function verifyReview(principal: Principal, reviewKey: string, fingerprint: string) {
  const [expiration, state, signed, extra] = reviewKey.split(".");
  if (
    extra !== undefined ||
    !/^\d{1,16}$/.test(expiration) ||
    Number(expiration) <= Date.now() ||
    state !== fingerprint ||
    !signed ||
    !/^[a-f0-9]{64}$/.test(signed)
  )
    throw stale();
  const expected = signature(principal, `${expiration}.${state}`);
  if (!timingSafeEqual(Buffer.from(signed, "hex"), Buffer.from(expected, "hex"))) throw stale();
}

async function authorize(tx: Tx, principal: Principal, input: BranchPriceInput) {
  const { actorId, organizationId } = principal;
  const actor = await tx.user.findFirst({
    where: { id: actorId, organizationId, isActive: true, deletedAt: null },
    select: { id: true, role: true, isOrgOwner: true },
  });
  if (!actor || (actor.role !== "ADMIN" && actor.role !== "MANAGER")) {
    throw new AppError("forbidden", "FORBIDDEN", 403);
  }
  const organization = await assertTrialActive(organizationId, tx);
  if (!organization.entitlements.features.storePrices) {
    throw new AppError("featureLockedStorePrices", "FORBIDDEN", 403);
  }
  const storeIds = [...new Set([input.sourceStoreId, ...input.targetStoreIds])].sort();
  const accessibleStores = await listAccessibleStores(tx, { ...actor, organizationId });
  const accessibleIds = new Set(
    accessibleStores.filter((store) => store.organizationId === organizationId).map((store) => store.id),
  );
  if (storeIds.some((storeId) => !accessibleIds.has(storeId))) {
    throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
  }
  return storeIds;
}

async function plan(tx: Tx, principal: Principal, input: BranchPriceInput, storeIds: string[]) {
  const { organizationId } = principal;
  const scope = { organizationId, storeId: { in: storeIds }, productId: { in: input.productIds } };
  const priceScope = { ...scope, variantKey: "BASE" };
  const orderBy = [{ storeId: "asc" }, { productId: "asc" }] as const;
  const [organization, products, assignments, stores, standard, typed, shared] = await Promise.all([
    tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { retailWholesaleEnabled: true },
    }),
    tx.product.findMany({
      where: { id: { in: input.productIds }, organizationId, isDeleted: false },
      select: { id: true, name: true, sku: true, basePriceKgs: true },
      orderBy: { id: "asc" },
    }),
    tx.storeProduct.findMany({
      where: { ...scope, isActive: true, isHidden: false },
      select: { storeId: true, productId: true },
      orderBy: [...orderBy],
    }),
    tx.store.findMany({
      where: { id: { in: input.targetStoreIds }, organizationId },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    }),
    tx.storePrice.findMany({
      where: priceScope,
      select: {
        storeId: true,
        productId: true,
        priceKgs: true,
        discountType: true,
        discountPercentage: true,
        discountStartsAt: true,
        discountEndsAt: true,
      },
      orderBy: [...orderBy],
    }),
    tx.storePriceTypes.findMany({
      where: priceScope,
      select: { storeId: true, productId: true, retailPriceKgs: true, wholesalePriceKgs: true },
      orderBy: [...orderBy],
    }),
    tx.priceBookStoreItem.findMany({
      where: { ...priceScope, storeId: { in: input.targetStoreIds } },
      select: {
        storeId: true,
        productId: true,
        bookId: true,
        retailShared: true,
        wholesaleShared: true,
      },
      orderBy: [...orderBy],
    }),
  ]);

  const visible = new Set(assignments.map(keyFor));
  if (
    products.length !== input.productIds.length ||
    products.some((product) => !visible.has(pairKey(input.sourceStoreId, product.id)))
  ) {
    throw new AppError("branchPriceSourceMismatch", "CONFLICT", 409);
  }

  const { change } = input;
  const retailRequested =
    change.kind === "COPY" ? change.retail : change.retailPriceKgs !== undefined;
  const wholesaleRequested =
    change.kind === "COPY" ? change.wholesale : change.wholesalePriceKgs !== undefined;
  const { retailWholesaleEnabled } = organization;
  if (wholesaleRequested && !retailWholesaleEnabled) {
    throw new AppError("retailWholesaleDisabled", "CONFLICT", 409);
  }

  const ordinaryPrices = new Map(standard.map((row) => [keyFor(row), row.priceKgs]));
  const typedPrices = new Map(typed.map((row) => [keyFor(row), row]));
  const sharedPrices = new Map(shared.map((row) => [keyFor(row), row]));
  const read = (storeId: string, product: (typeof products)[number]): Price => {
    const key = pairKey(storeId, product.id);
    const local = typedPrices.get(key);
    const retail = resolveStrictStoreSellingPrice({
      enabled: retailWholesaleEnabled,
      mode: "RETAIL",
      standard: ordinaryPrices.get(key) ?? product.basePriceKgs,
      retail: local?.retailPriceKgs,
    });
    return {
      retail: retail.price?.toString() ?? null,
      wholesale: retailWholesaleEnabled ? local?.wholesalePriceKgs?.toString() ?? null : null,
    };
  };
  const requested = { retail: retailRequested, wholesale: wholesaleRequested };
  const writes = new Map<string, AssortmentPriceWrite[]>();
  const examples: Example[] = [];
  const partitions = stores.map((store) => {
    const summary = {
      storeId: store.id,
      name: store.name,
      updatedProducts: 0,
      missingProducts: 0,
      unchangedProducts: 0,
      protectedFields: 0,
      missingSourceFields: 0,
    };
    const rows: AssortmentPriceWrite[] = [];
    for (const product of products) {
      const key = pairKey(store.id, product.id);
      if (!visible.has(key)) {
        summary.missingProducts++;
        continue;
      }
      const before = read(store.id, product);
      const after =
        change.kind === "COPY"
          ? read(input.sourceStoreId, product)
          : {
              retail: change.retailPriceKgs?.toString() ?? null,
              wholesale: change.wholesalePriceKgs?.toString() ?? null,
            };
      const binding = sharedPrices.get(key);
      const protectedPrice = { retail: binding?.retailShared, wholesale: binding?.wholesaleShared };
      const write: AssortmentPriceWrite = {
        productId: product.id,
        variantKey: "BASE",
        retail: null,
        wholesale: null,
      };
      const example: Example = {
        storeId: store.id,
        productId: product.id,
        productName: product.name,
        sku: product.sku,
      };
      for (const kind of PRICE_KINDS) {
        if (!requested[kind]) continue;
        const next = after[kind];
        if (next === null) {
          summary.missingSourceFields++;
        } else if (protectedPrice[kind]) {
          summary.protectedFields++;
        } else if (next !== before[kind]) {
          write[kind] = next;
          example[kind] = {
            before: before[kind] === null ? null : Number(before[kind]),
            after: Number(next),
          };
        }
      }
      if (write.retail !== null || write.wholesale !== null) {
        rows.push(write);
        summary.updatedProducts++;
        if (examples.length < 20) examples.push(example);
      } else {
        summary.unchangedProducts++;
      }
    }
    if (rows.length) writes.set(store.id, rows);
    return summary;
  });
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        input,
        organization,
        products,
        assignments,
        stores,
        standard,
        typed,
        shared,
      }),
    )
    .digest("hex");
  const updated = partitions.reduce((total, store) => total + store.updatedProducts, 0);
  return {
    fingerprint,
    writes,
    retailWholesaleEnabled,
    preview: { updated, stores: partitions, examples },
  };
}

export async function previewBranchPrices(principal: Principal, selection: BranchPriceInput) {
  const input = normalize(selection);
  return prisma.$transaction(
    async (tx) => {
      const storeIds = await authorize(tx, principal, input);
      const { fingerprint, preview } = await plan(tx, principal, input, storeIds);
      const review = `${Date.now() + 10 * 60_000}.${fingerprint}`;
      return { ...preview, reviewKey: `${review}.${signature(principal, review)}` };
    },
    { isolationLevel: "RepeatableRead", timeout: 30_000 },
  );
}

export async function applyBranchPrices(
  principal: Principal & { requestId: string },
  selection: BranchPriceApplyInput,
) {
  const { idempotencyKey, reviewKey, ...change } = selection;
  const input = normalize(change);
  const { organizationId, actorId } = principal;
  for (let attempt = 0; ; attempt++) {
    try {
      const { result } = await prisma.$transaction(
        async (tx) => {
          await lockAssortment(tx, organizationId);
          const storeIds = await authorize(tx, principal, input);
          return withIdempotency(
            tx,
            {
              key: idempotencyKey,
              route: "storePrices.branchPrices",
              userId: actorId,
              request: toJson({ organizationId, input, reviewKey }),
            },
            async () => {
              const reviewed = await plan(tx, principal, input, storeIds);
              verifyReview(principal, reviewKey, reviewed.fingerprint);
              for (const [storeId, writes] of reviewed.writes) {
                await writeAssortmentPrices(
                  tx,
                  { organizationId, toStoreId: storeId, actorId },
                  writes,
                  reviewed.retailWholesaleEnabled,
                );
              }
              if (reviewed.preview.updated)
                await writeAuditLog(tx, {
                  organizationId,
                  actorId,
                  requestId: principal.requestId,
                  action: "BRANCH_PRICES_APPLY",
                  entity: "Store",
                  entityId: input.sourceStoreId,
                  before: toJson({
                    examples: reviewed.preview.examples.map(
                      ({ storeId, productId, retail, wholesale }) => ({
                        storeId,
                        productId,
                        retail: retail?.before,
                        wholesale: wholesale?.before,
                      }),
                    ),
                  }),
                  after: toJson({ ...input, ...reviewed.preview }),
                });
              return { updated: reviewed.preview.updated, storeIds: [...reviewed.writes.keys()] };
            },
          );
        },
        { isolationLevel: "Serializable", maxWait: 10_000, timeout: 60_000 },
      );

      await Promise.all(
        result.storeIds.map(async (storeId) => {
          try {
            eventBus.publish({ type: "pricing.updated", payload: { storeId } });
            await Promise.all([
              invalidateBazaarCatalogCacheForStore(organizationId, storeId),
              invalidateBazaarApiProductsCacheForStore(organizationId, storeId),
            ]);
          } catch {
            getLogger().warn({ storeId }, "committed branch price notification failed");
          }
        }),
      );
      return { updated: result.updated };
    } catch (error) {
      const concurrent =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" ||
          (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))));
      if (!concurrent) throw error;
      if (attempt >= 2) throw stale();
    }
  }
}
