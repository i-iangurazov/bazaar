import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
type Money = string | null;
type Reason = "copy" | "existing" | "shared" | "sourceMissing" | "disabled";

type PriceScope = {
  organizationId: string;
  fromStoreId: string;
  toStoreId: string;
};
type ProductForPrices = {
  id: string;
  name: string;
  sku: string;
  basePriceKgs: Prisma.Decimal | null;
  variants: { id: string; name: string | null }[];
};

const key = (productId: string, variantKey: string) => `${productId}:${variantKey}`;

export async function planMissingAssortmentPrices(
  tx: Tx,
  input: PriceScope & { products: ProductForPrices[] },
) {
  const { products } = input;
  const ids = products.map((product) => product.id);
  const [organization, standard, types, bindings] = await Promise.all([
    tx.organization.findUniqueOrThrow({
      where: { id: input.organizationId },
      select: { retailWholesaleEnabled: true },
    }),
    !ids.length
      ? []
      : tx.storePrice.findMany({
          where: {
            organizationId: input.organizationId,
            storeId: { in: [input.fromStoreId, input.toStoreId] },
            productId: { in: ids },
          },
          orderBy: [{ storeId: "asc" }, { productId: "asc" }, { variantKey: "asc" }],
        }),
    !ids.length
      ? []
      : tx.storePriceTypes.findMany({
          where: {
            organizationId: input.organizationId,
            storeId: { in: [input.fromStoreId, input.toStoreId] },
            productId: { in: ids },
          },
          orderBy: [{ storeId: "asc" }, { productId: "asc" }, { variantKey: "asc" }],
        }),
    !ids.length
      ? []
      : tx.priceBookStoreItem.findMany({
          where: {
            organizationId: input.organizationId,
            storeId: input.toStoreId,
            productId: { in: ids },
          },
          orderBy: [{ productId: "asc" }, { variantKey: "asc" }],
        }),
  ]);
  const standards = new Map(
    standard.map((r) => [`${r.storeId}:${key(r.productId, r.variantKey)}`, r]),
  );
  const extras = new Map(types.map((r) => [`${r.storeId}:${key(r.productId, r.variantKey)}`, r]));
  const shared = new Map(bindings.map((r) => [key(r.productId, r.variantKey), r]));
  const productById = new Map(products.map((product) => [product.id, product]));
  const read = (storeId: string, productId: string, variantKey: string) => {
    const s = standards.get(`${storeId}:${key(productId, variantKey)}`),
      e = extras.get(`${storeId}:${key(productId, variantKey)}`);
    return {
      retail:
        e?.retailPriceKgs?.toString() ??
        s?.priceKgs.toString() ??
        (storeId === input.fromStoreId && variantKey === "BASE"
          ? productById.get(productId)?.basePriceKgs?.toString()
          : null) ??
        null,
      wholesale: organization.retailWholesaleEnabled
        ? (e?.wholesalePriceKgs?.toString() ?? null)
        : null,
    };
  };
  const rows = products.flatMap((p) =>
    ["BASE", ...p.variants.map((v) => v.id)].map((variantKey) => {
      const source = read(input.fromStoreId, p.id, variantKey),
        before = read(input.toStoreId, p.id, variantKey);
      const binding = shared.get(key(p.id, variantKey));
      // A shared base price also governs variants without their own explicit price.
      const baseBinding = variantKey === "BASE" ? undefined : shared.get(key(p.id, "BASE"));
      const choose = (kind: "retail" | "wholesale"): { value: Money; reason: Reason } => {
        if (kind === "wholesale" && !organization.retailWholesaleEnabled)
          return { value: before[kind], reason: "disabled" };
        if (before[kind] !== null) return { value: before[kind], reason: "existing" };
        if (
          binding?.[kind === "retail" ? "retailShared" : "wholesaleShared"] ||
          baseBinding?.[kind === "retail" ? "retailShared" : "wholesaleShared"]
        )
          return { value: before[kind], reason: "shared" };
        return source[kind] === null
          ? { value: before[kind], reason: "sourceMissing" }
          : { value: source[kind], reason: "copy" };
      };
      const retail = choose("retail"),
        wholesale = choose("wholesale");
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        variantKey,
        variantName: p.variants.find((v) => v.id === variantKey)?.name ?? null,
        source,
        before,
        after: { retail: retail.value, wholesale: wholesale.value },
        reasons: { retail: retail.reason, wholesale: wholesale.reason },
      };
    }),
  );
  return {
    rows,
    retailWholesaleEnabled: organization.retailWholesaleEnabled,
    state: { organization, standard, types, bindings },
    priceChanges: rows.filter((row) =>
      row.reasons.retail === "copy" || row.reasons.wholesale === "copy",
    ).length,
  };
}

export async function writeMissingAssortmentPrices(
  tx: Tx,
  input: PriceScope & { actorId: string },
  plan: Awaited<ReturnType<typeof planMissingAssortmentPrices>>,
) {
  const rows = plan.rows
    .filter((row) => row.reasons.retail === "copy" || row.reasons.wholesale === "copy")
    .map((row) => ({
      productId: row.productId,
      variantKey: row.variantKey,
      retail: row.reasons.retail === "copy" ? row.after.retail : null,
      wholesale: row.reasons.wholesale === "copy" ? row.after.wholesale : null,
    }));
  await writeAssortmentPrices(tx, input, rows, plan.retailWholesaleEnabled);
}

export type AssortmentPriceWrite = {
  productId: string;
  variantKey: string;
  retail: Money;
  wholesale: Money;
};

// Scope and price eligibility are established by the operation planning the writes.
export async function writeAssortmentPrices(
  tx: Tx,
  input: Pick<PriceScope, "organizationId" | "toStoreId"> & { actorId: string },
  rows: AssortmentPriceWrite[],
  retailWholesaleEnabled: boolean,
) {
  // Bounded, parameterized batches reuse the same price tables and inheritance
  // triggers as the regular editors. Never touch discounts, costs or stock.
  for (let at = 0; at < rows.length; at += 200) {
    const data = JSON.stringify(
      rows.slice(at, at + 200).map((row) => ({ id: randomUUID(), ...row })),
    );
    await tx.$executeRaw`
      INSERT INTO "StorePrice" (id,"organizationId","storeId","productId","variantId","variantKey","priceKgs","updatedAt","updatedById")
      SELECT r.id, ${input.organizationId}, ${input.toStoreId}, r."productId", NULLIF(r."variantKey",'BASE'), r."variantKey", r.retail::numeric, CURRENT_TIMESTAMP, ${input.actorId}
      FROM jsonb_to_recordset(${data}::jsonb) AS r(id text,"productId" text,"variantKey" text,retail text,wholesale text)
      WHERE r.retail IS NOT NULL
      ON CONFLICT ("organizationId","storeId","productId","variantKey") DO UPDATE SET
      "priceKgs"=EXCLUDED."priceKgs","updatedAt"=EXCLUDED."updatedAt","updatedById"=EXCLUDED."updatedById"`;
    if (retailWholesaleEnabled)
      await tx.$executeRaw`
      INSERT INTO "StorePriceTypes" (id,"organizationId","storeId","productId","variantId","variantKey","retailPriceKgs","wholesalePriceKgs","updatedAt","updatedById")
      SELECT r.id, ${input.organizationId}, ${input.toStoreId}, r."productId", NULLIF(r."variantKey",'BASE'), r."variantKey", r.retail::numeric, r.wholesale::numeric, CURRENT_TIMESTAMP, ${input.actorId}
      FROM jsonb_to_recordset(${data}::jsonb) AS r(id text,"productId" text,"variantKey" text,retail text,wholesale text)
      ON CONFLICT ("organizationId","storeId","productId","variantKey") DO UPDATE SET
      "retailPriceKgs"=COALESCE(EXCLUDED."retailPriceKgs","StorePriceTypes"."retailPriceKgs"),
      "wholesalePriceKgs"=COALESCE(EXCLUDED."wholesalePriceKgs","StorePriceTypes"."wholesalePriceKgs"),
      "updatedAt"=EXCLUDED."updatedAt","updatedById"=EXCLUDED."updatedById"`;
    else
      await tx.$executeRaw`
      UPDATE "StorePriceTypes" t SET "retailPriceKgs"=r.retail::numeric,"updatedAt"=CURRENT_TIMESTAMP,"updatedById"=${input.actorId}
      FROM jsonb_to_recordset(${data}::jsonb) AS r("productId" text,"variantKey" text,retail text)
      WHERE t."organizationId"=${input.organizationId} AND t."storeId"=${input.toStoreId} AND t."productId"=r."productId"
        AND t."variantKey"=r."variantKey" AND t."retailPriceKgs" IS NOT NULL AND r.retail IS NOT NULL`;
  }
}
