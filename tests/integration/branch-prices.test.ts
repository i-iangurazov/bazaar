import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchPriceInput } from "@/lib/branchPrices";
import { prisma } from "@/server/db/prisma";
import * as audit from "@/server/services/audit";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

(shouldRunDbTests ? describe : describe.skip)("reviewed branch pricing", () => {
  beforeEach(resetDatabase);

  async function fixture() {
    const base = await seedBase({ plan: "ENTERPRISE" });
    const organizationId = base.org.id;
    await prisma.organization.update({
      where: { id: organizationId },
      data: { retailWholesaleEnabled: true },
    });
    const [target, outside] = await Promise.all([
      prisma.store.create({
        data: { organizationId, name: "Branch", code: "BR", allowNegativeStock: true },
      }),
      prisma.store.create({ data: { organizationId, name: "Outside", code: "OUT" } }),
    ]);
    const admin = createTestCaller({ ...base.adminUser, organizationId });
    const manager = createTestCaller({ ...base.managerUser, organizationId });
    const cashier = createTestCaller({ ...base.cashierUser, organizationId });
    const assignment = (storeId: string, productId: string) => ({
      organizationId,
      storeId,
      productId,
    });
    const localPrice = (storeId: string, productId: string) => ({
      ...assignment(storeId, productId),
      variantKey: "BASE",
    });
    return { ...base, organizationId, target, outside, admin, manager, cashier, assignment, localPrice };
  }

  it("copies current ordinary and stated wholesale prices for eight common cards and preserves the rest", async () => {
    const f = await fixture();
    const productIds = Array.from({ length: 10 }, (_, index) => `copy-price-${index}`);
    const [first, second, , , , , , , hidden] = productIds;
    await prisma.product.createMany({
      data: [...productIds, "same-name"].map((id) => ({
        id,
        organizationId: f.organizationId,
        sku: id,
        name: "Same name",
        basePriceKgs: 100,
        baseUnitId: f.baseUnit.id,
        unit: f.baseUnit.code,
      })),
    });
    await prisma.storeProduct.createMany({
      data: [
        ...productIds.map((id) => f.assignment(f.store.id, id)),
        ...productIds.slice(0, 8).map((id) => f.assignment(f.target.id, id)),
        { ...f.assignment(f.target.id, hidden), isHidden: true },
        f.assignment(f.target.id, "same-name"),
        f.assignment(f.outside.id, first),
      ],
    });
    await prisma.storePrice.createMany({
      data: [
        {
          ...f.localPrice(f.store.id, first),
          priceKgs: 120,
          discountType: "PERCENTAGE",
          discountPercentage: 50,
        },
        ...productIds.slice(0, 8).map((id) => ({ ...f.localPrice(f.target.id, id), priceKgs: 42 })),
        { ...f.localPrice(f.target.id, "same-name"), priceKgs: 888 },
        { ...f.localPrice(f.outside.id, first), priceKgs: 777 },
      ],
    });
    await prisma.storePrice.update({
      where: { organizationId_storeId_productId_variantKey: f.localPrice(f.target.id, first) },
      data: { discountType: "PERCENTAGE", discountPercentage: 10 },
    });
    await prisma.storePriceTypes.createMany({
      data: [
        { ...f.localPrice(f.store.id, first), wholesalePriceKgs: 0 },
        { ...f.localPrice(f.target.id, first), wholesalePriceKgs: 28 },
        { ...f.localPrice(f.target.id, second), wholesalePriceKgs: 66 },
      ],
    });
    const variant = await prisma.productVariant.create({
      data: { productId: first, name: "Variant", attributes: {} },
    });
    await prisma.storePrice.create({
      data: {
        ...f.localPrice(f.target.id, first),
        variantId: variant.id,
        variantKey: variant.id,
        priceKgs: 919,
      },
    });
    const untouched = () =>
      prisma.storePrice.findMany({
        where: {
          organizationId: f.organizationId,
          OR: [
            { storeId: { in: [f.store.id, f.outside.id] } },
            { productId: "same-name" },
            { variantId: variant.id },
          ],
        },
        orderBy: { id: "asc" },
      });
    const untouchedBefore = await untouched();
    const membersBefore = await prisma.storeProduct.count();
    const register = await f.admin.pos.registers.create({
      storeId: f.target.id,
      name: "Branch POS",
      code: "BRPOS",
    });
    await f.admin.pos.shifts.open({
      registerId: register.id,
      openingCashKgs: 0,
      idempotencyKey: randomUUID(),
    });
    const draft = (priceMode: "RETAIL" | "WHOLESALE") =>
      f.admin.pos.sales.createDraft({
        registerId: register.id,
        priceMode,
        lines: [{ productId: first, qty: 2 }],
      });
    const oldSale = await draft("RETAIL");
    const total = async (id: string) =>
      Number((await prisma.customerOrder.findUniqueOrThrow({ where: { id } })).totalKgs);
    expect(await total(oldSale.id)).toBe(75.6);

    const input: BranchPriceInput = {
      sourceStoreId: f.store.id,
      targetStoreIds: [f.target.id],
      productIds: [...productIds].reverse(),
      change: { kind: "COPY", retail: true, wholesale: true },
    };
    const preview = await f.admin.storePrices.previewBranchPrices(input);
    expect(preview.stores).toEqual([
      {
        storeId: f.target.id,
        name: f.target.name,
        updatedProducts: 8,
        missingProducts: 2,
        unchangedProducts: 0,
        protectedFields: 0,
        missingSourceFields: 7,
      },
    ]);
    expect(preview.examples.find((row) => row.productId === first)).toMatchObject({
      retail: { before: 42, after: 120 },
      wholesale: { before: 28, after: 0 },
    });
    const apply = {
      ...input,
      productIds,
      reviewKey: preview.reviewKey,
      idempotencyKey: randomUUID(),
    };
    await expect(f.admin.storePrices.applyBranchPrices(apply)).resolves.toEqual({ updated: 8 });

    const list = await f.admin.products.list({ storeId: f.target.id });
    expect(list.items.find((row) => row.id === first)).toMatchObject({
      effectivePriceKgs: 108,
      wholesalePriceKgs: 0,
    });
    expect(list.items.find((row) => row.id === second)).toMatchObject({
      effectivePriceKgs: 100,
      wholesalePriceKgs: 66,
    });
    expect(await total(oldSale.id)).toBe(75.6);
    await f.admin.pos.sales.cancelDraft({ saleId: oldSale.id });
    const retail = await draft("RETAIL");
    expect(await total(retail.id)).toBe(216);
    await f.admin.pos.sales.cancelDraft({ saleId: retail.id });
    expect(await total((await draft("WHOLESALE")).id)).toBe(0);
    expect(await untouched()).toEqual(untouchedBefore);
    expect(await prisma.storeProduct.count()).toBe(membersBefore);
    expect(await prisma.stockMovement.count()).toBe(0);
    expect(
      await prisma.storePrice.count({
        where: { storeId: f.target.id, productId: { in: productIds.slice(8) } },
      }),
    ).toBe(0);
  });

  it("sets prices at explicit stores, preserves inherited retail separately, and replays only once", async () => {
    const f = await fixture();
    await prisma.storeProduct.create({ data: f.assignment(f.target.id, f.product.id) });
    const book = await f.admin.priceBooks.create({ name: "Common retail" });
    async function publish(change: Parameters<typeof f.admin.priceBooks.preview>[0]["change"]) {
      const request = { bookId: book.id, change };
      const review = await f.admin.priceBooks.preview(request);
      return f.admin.priceBooks.publish({
        ...request,
        token: review.token,
        idempotencyKey: randomUUID(),
      });
    }
    await publish({
      kind: "PRICES",
      entries: [{ productId: f.product.id, retailPriceKgs: 301, wholesalePriceKgs: null }],
    });
    await publish({ kind: "CONNECT", storeIds: [f.target.id], preserveLocal: false });
    const input: BranchPriceInput = {
      sourceStoreId: f.store.id,
      targetStoreIds: [f.store.id, f.target.id],
      productIds: [f.product.id],
      change: { kind: "SET", retailPriceKgs: 123.45, wholesalePriceKgs: 82.36 },
    };
    const preview = await f.admin.storePrices.previewBranchPrices(input);
    expect(preview.stores.find((store) => store.storeId === f.target.id)).toMatchObject({
      updatedProducts: 1,
      protectedFields: 1,
    });
    expect(preview.examples.find((row) => row.storeId === f.target.id)).not.toHaveProperty(
      "retail",
    );
    const apply = { ...input, reviewKey: preview.reviewKey, idempotencyKey: randomUUID() };
    const unavailableAudit = vi
      .spyOn(audit, "writeAuditLog")
      .mockRejectedValueOnce(new Error("audit unavailable"));
    try {
      await expect(f.admin.storePrices.applyBranchPrices(apply)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
    } finally {
      unavailableAudit.mockRestore();
    }
    const afterFailure = await prisma.storePriceTypes.findMany({
      where: { organizationId: f.organizationId },
    });
    expect(afterFailure).toMatchObject([{ storeId: f.target.id, wholesalePriceKgs: null }]);
    await expect(
      Promise.all([
        f.admin.storePrices.applyBranchPrices(apply),
        f.admin.storePrices.applyBranchPrices(apply),
      ]),
    ).resolves.toEqual([{ updated: 2 }, { updated: 2 }]);
    const values = async (storeId: string) => {
      const row = await prisma.storePriceTypes.findUniqueOrThrow({
        where: { organizationId_storeId_productId_variantKey: f.localPrice(storeId, f.product.id) },
      });
      return [Number(row.retailPriceKgs), Number(row.wholesalePriceKgs)];
    };
    expect(await values(f.target.id)).toEqual([301, 82.36]);
    expect(await values(f.store.id)).toEqual([123.45, 82.36]);
    expect(await prisma.priceBookStoreItem.findFirst()).toMatchObject({
      retailShared: true,
      wholesaleShared: false,
    });
    expect(await prisma.auditLog.count({ where: { action: "BRANCH_PRICES_APPLY" } })).toBe(1);
    await expect(
      f.admin.storePrices.applyBranchPrices({ ...apply, idempotencyKey: randomUUID() }),
    ).rejects.toThrow("branchPriceReviewStale");
    await expect(
      f.admin.storePrices.applyBranchPrices({
        ...apply,
        change: { kind: "SET", retailPriceKgs: 0 },
      }),
    ).rejects.toThrow("idempotencyKeyPayloadMismatch");
  });

  it("rechecks permission for all stores and invalidates a review after a scope or price change", async () => {
    const f = await fixture();
    await prisma.storeProduct.create({ data: f.assignment(f.target.id, f.product.id) });
    const input: BranchPriceInput = {
      sourceStoreId: f.store.id,
      targetStoreIds: [f.target.id],
      productIds: [f.product.id],
      change: { kind: "SET", retailPriceKgs: 69 },
    };
    const request = (reviewKey: string) => ({ ...input, reviewKey, idempotencyKey: randomUUID() });
    const foreignOrg = await prisma.organization.create({ data: { name: "Other company" } });
    const foreignStore = await prisma.store.create({
      data: { organizationId: foreignOrg.id, name: "Foreign", code: "FOR" },
    });
    await expect(
      f.admin.storePrices.previewBranchPrices({
        ...input,
        targetStoreIds: [f.target.id, foreignStore.id],
      }),
    ).rejects.toThrow("storeAccessDenied");
    await expect(f.manager.storePrices.previewBranchPrices(input)).rejects.toThrow(
      "storeAccessDenied",
    );
    await expect(f.cashier.storePrices.previewBranchPrices(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const grant = await prisma.userStoreAccess.create({
      data: {
        organizationId: f.organizationId,
        storeId: f.target.id,
        userId: f.managerUser.id,
      },
    });
    const managerReview = await f.manager.storePrices.previewBranchPrices(input);
    await expect(
      f.admin.storePrices.applyBranchPrices(request(managerReview.reviewKey)),
    ).rejects.toThrow("branchPriceReviewStale");
    await prisma.userStoreAccess.delete({ where: { id: grant.id } });
    await expect(
      f.manager.storePrices.applyBranchPrices(request(managerReview.reviewKey)),
    ).rejects.toThrow("storeAccessDenied");

    const old = await f.admin.storePrices.previewBranchPrices(input);
    const where = { storeId_productId: { storeId: f.target.id, productId: f.product.id } };
    await prisma.storeProduct.update({ where, data: { isHidden: true } });
    await expect(f.admin.storePrices.applyBranchPrices(request(old.reviewKey))).rejects.toThrow(
      "branchPriceReviewStale",
    );
    expect(await prisma.storePrice.count({ where: { organizationId: f.organizationId } })).toBe(0);
    await prisma.storeProduct.update({ where, data: { isHidden: false } });
    const next = await f.admin.storePrices.previewBranchPrices(input);
    await prisma.storePrice.create({
      data: { ...f.localPrice(f.target.id, f.product.id), priceKgs: 21 },
    });
    await expect(f.admin.storePrices.applyBranchPrices(request(next.reviewKey))).rejects.toThrow(
      "branchPriceReviewStale",
    );
    expect(Number((await prisma.storePrice.findFirstOrThrow()).priceKgs)).toBe(21);
  });
});
