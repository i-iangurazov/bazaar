import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";
import * as audit from "@/server/services/audit";
import { eventBus } from "@/server/events/eventBus";

(shouldRunDbTests ? describe : describe.skip)("reviewed permanent product deletion", () => {
  beforeEach(resetDatabase);
  async function fixture() {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const caller = createTestCaller({ ...f.adminUser, organizationId: f.org.id });
    const review = () => caller.products.deletionPreview({ productId: f.product.id });
    const request = async () => ({
      productId: f.product.id,
      reviewToken: (await review()).token,
      idempotencyKey: randomUUID(),
    });
    return { ...f, caller, review, request };
  }
  async function corrected() {
    const f = await fixture();
    const target = { storeId: f.store.id, productId: f.product.id };
    const set = (expectedVersion: number, expectedOnHand: number, targetOnHand: number) =>
      f.caller.inventory.setOnHand({
        ...target,
        expectedVersion,
        expectedOnHand,
        targetOnHand,
        reason: "Correct mistaken stock",
        idempotencyKey: randomUUID(),
      });
    await set(0, 0, 200);
    expect((await f.review()).canDelete).toBe(false);
    await set(1, 200, 0);
    return { ...f, target, set };
  }
  it("removes a signed mistaken inline opening only once and preserves both originals in audit", async () => {
    const f = await corrected();
    const movements = await prisma.stockMovement.findMany({
      where: f.target,
      orderBy: { stockVersion: "asc" },
    });
    expect(await f.review()).toMatchObject({ canDelete: true, correctionCount: 2, reasons: [] });
    await expect(f.caller.products.deletePermanent({ productId: f.product.id })).rejects.toThrow(
      "productDeleteBlockedByHistory",
    );
    const request = await f.request();
    const manager = createTestCaller({ ...f.managerUser, organizationId: f.org.id });
    await expect(manager.products.deletePermanent(request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(f.caller.products.deletePermanent(request)).resolves.toEqual({ id: f.product.id });
    await expect(f.caller.products.deletePermanent(request)).resolves.toEqual({ id: f.product.id });
    expect(await prisma.product.findUnique({ where: { id: f.product.id } })).toBeNull();
    expect(await prisma.stockMovement.count({ where: f.target })).toBe(0);
    const logs = await prisma.auditLog.findMany({
      where: { organizationId: f.org.id, action: "PRODUCT_DELETE", entityId: f.product.id },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actorId: f.adminUser.id,
      before: { sku: f.product.sku, stockMovements: JSON.parse(JSON.stringify(movements)) },
    });
    expect(await prisma.auditLog.count({ where: { action: "INVENTORY_SET_ON_HAND" } })).toBe(2);
  });
  it("recognizes an initial quantity on the card followed by a manual reversal", async () => {
    const f = await fixture();
    const item = await f.caller.products.create({
      name: "Accidental product",
      sku: "MISTAKE",
      storeId: f.store.id,
      baseUnitId: f.baseUnit.id,
      initialOnHand: 7,
      idempotencyKey: randomUUID(),
    });
    await f.caller.inventory.adjust({
      productId: item.id,
      storeId: f.store.id,
      qtyDelta: -7,
      reason: "Input error",
      idempotencyKey: randomUUID(),
    });
    expect(await f.caller.products.deletionPreview({ productId: item.id })).toMatchObject({
      canDelete: true,
      correctionCount: 2,
    });
  });
  it("fails closed on changed provenance, missing evidence, extra cycles and other store orders", async () => {
    const f = await corrected(),
      request = await f.request();
    const other = await prisma.store.create({
      data: { organizationId: f.org.id, name: "Other", code: "B" },
    });
    const balance = await prisma.inventorySnapshot.create({
      data: { storeId: other.id, productId: f.product.id, onHand: 0, onOrder: 1 },
    });
    expect((await f.review()).canDelete).toBe(false);
    await prisma.inventorySnapshot.update({
      where: { id: balance.id },
      data: { onOrder: 0, onHand: -1, allowNegativeStock: true },
    });
    expect((await f.review()).canDelete).toBe(false);
    await prisma.inventorySnapshot.delete({ where: { id: balance.id } });
    const where = { ...f.target, stockVersion: 2 };
    await prisma.stockMovement.updateMany({ where, data: { note: "Another audit reason" } });
    await expect(f.caller.products.deletePermanent(request)).rejects.toThrow(
      "productDeletionStale",
    );
    for (const type of ["TRANSFER_OUT", "SALE", "WRITE_OFF", "RETURN", "RECEIVE"] as const) {
      await prisma.stockMovement.updateMany({ where, data: { type } });
      expect((await f.review()).canDelete).toBe(false);
    }
    await prisma.stockMovement.updateMany({
      where,
      data: { type: "ADJUSTMENT", referenceType: "IMPORT" },
    });
    expect((await f.review()).canDelete).toBe(false);
    await prisma.stockMovement.updateMany({ where, data: { referenceType: "INLINE_STOCK" } });
    expect((await f.review()).canDelete).toBe(true);
    await prisma.auditLog.deleteMany({ where: { action: "INVENTORY_SET_ON_HAND" } });
    expect((await f.review()).canDelete).toBe(false);
  });
  it("blocks another stock cycle even if the latest balance is zero", async () => {
    const f = await corrected();
    const stale = await f.request();
    await f.set(2, 0, 1);
    await expect(f.caller.products.deletePermanent(stale)).rejects.toThrow("productDeletionStale");
    await f.set(3, 1, 0);
    expect((await f.review()).canDelete).toBe(false);
  });
  it("does not accept a review from another organization or another variant", async () => {
    const f = await corrected();
    const other = await prisma.organization.create({ data: { name: "Different business" } });
    const outsider = await prisma.user.create({
      data: {
        organizationId: other.id,
        role: "ADMIN",
        name: "Other",
        email: "other-admin@example.test",
        passwordHash: "hash",
      },
    });
    const caller = createTestCaller({ ...outsider, organizationId: other.id });
    await expect(caller.products.deletionPreview({ productId: f.product.id })).rejects.toThrow();
    await expect(caller.products.deletePermanent(await f.request())).rejects.toThrow();
    const variant = await prisma.productVariant.create({
      data: { productId: f.product.id, sku: "ALT", name: "Alternative", attributes: {} },
    });
    await prisma.stockMovement.updateMany({
      where: { ...f.target, stockVersion: 2 },
      data: { variantId: variant.id },
    });
    expect((await f.review()).canDelete).toBe(false);
    expect(await prisma.stockMovement.count({ where: f.target })).toBe(2);
  });
  it("restores both movements, snapshots and the card when the audit cannot commit", async () => {
    const f = await corrected(),
      request = await f.request();
    const fail = vi
      .spyOn(audit, "writeAuditLog")
      .mockRejectedValueOnce(new Error("audit unavailable"));
    try {
      await expect(f.caller.products.deletePermanent(request)).rejects.toThrow();
    } finally {
      fail.mockRestore();
    }
    expect(await prisma.stockMovement.count({ where: f.target })).toBe(2);
    expect(await prisma.inventorySnapshot.findFirst({ where: f.target })).toMatchObject({
      onHand: 0,
      version: 2,
    });
    expect((await f.review()).canDelete).toBe(true);
    expect(await prisma.idempotencyKey.count({ where: { key: request.idempotencyKey } })).toBe(0);
    await f.caller.products.deletePermanent(request);
  });
  it("reviews all linked stores without mutation and makes a lost-response retry safe", async () => {
    const f = await fixture();
    const other = await prisma.store.create({
      data: { organizationId: f.org.id, name: "Second shop", code: "SECOND" },
    });
    await prisma.storeProduct.create({
      data: {
        organizationId: f.org.id,
        productId: f.product.id,
        storeId: other.id,
        isDirect: true,
      },
    });
    const p = await f.review();
    expect(p).toMatchObject({ canDelete: true, reasons: [] });
    expect(p.stores).toHaveLength(2);
    expect(await prisma.product.count()).toBe(1);
    const request = await f.request();
    expect(await f.caller.products.deletePermanent(request)).toEqual({ id: f.product.id });
    expect(await f.caller.products.deletePermanent(request)).toEqual({ id: f.product.id });
    expect(await prisma.product.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "PRODUCT_DELETE" } })).toBe(1);
  });

  it("deletes an unused card from configured catalogs and fixed selections without touching another product", async () => {
    const f = await fixture();
    await prisma.storeProduct.updateMany({
      where: { productId: f.product.id },
      data: { isDirect: true, isHistorical: false },
    });
    const keep = await f.caller.products.create({
      name: "Keep this card",
      sku: "KEEP",
      storeId: f.store.id,
      baseUnitId: f.baseUnit.id,
      basePriceKgs: 25,
      idempotencyKey: randomUUID(),
    });
    const target = await prisma.store.create({
      data: { organizationId: f.org.id, name: "Configured shop", code: "CONFIGURED" },
    });
    const config = (await f.caller.stores.catalogSettings({ storeId: target.id })).settings!;
    config.connections.push({
      key: `store:${f.store.id}`,
      enabled: true,
      scope: "SELECTED",
      productIds: [f.product.id, keep.id],
    });
    const preview = await f.caller.stores.previewCatalogSettings(config);
    await f.caller.stores.saveCatalogSettings({
      change: config,
      token: preview.token,
      idempotencyKey: randomUUID(),
    });
    const rule = await prisma.assortmentRule.create({
      data: {
        organizationId: f.org.id,
        sourceStoreId: f.store.id,
        targetStoreId: target.id,
        scope: "SELECTED",
        includeFuture: false,
        active: false,
        selectedProductIds: [f.product.id, keep.id],
      },
    });
    await prisma.assortmentGrant.createMany({
      data: [f.product.id, keep.id].map((productId) => ({ ruleId: rule.id, productId })),
    });
    expect(
      await prisma.productCatalogProduct.count({ where: { productId: f.product.id } }),
    ).toBeGreaterThan(0);
    await f.caller.products.archive({ productId: f.product.id });
    expect((await f.review()).canDelete).toBe(true);
    await f.caller.products.deletePermanent(await f.request());
    expect(await prisma.product.findUnique({ where: { id: f.product.id } })).toBeNull();
    expect(await prisma.product.findUnique({ where: { id: keep.id } })).not.toBeNull();
    expect(
      (await prisma.storeCatalog.findFirstOrThrow({ where: { storeId: target.id } }))
        .selectedProductIds,
    ).toEqual([keep.id]);
    expect(
      (await prisma.assortmentRule.findUniqueOrThrow({ where: { id: rule.id } }))
        .selectedProductIds,
    ).toEqual([keep.id]);
    expect(await prisma.assortmentGrant.count({ where: { productId: f.product.id } })).toBe(0);
    expect(await prisma.assortmentGrant.count({ where: { productId: keep.id } })).toBe(1);
    expect(await prisma.stockMovement.count()).toBe(0);
  });
  it("explains nonzero stock and blocks history even after the balance returns to zero", async () => {
    const f = await fixture();
    await f.caller.inventory.receive({
      productId: f.product.id,
      storeId: f.store.id,
      qtyReceived: 4,
      unitCost: 10,
      idempotencyKey: randomUUID(),
    });
    const p = await f.review();
    expect(p.canDelete).toBe(false);
    expect(p.reasons).toEqual(
      expect.arrayContaining([
        { key: "stockMovements", count: 1 },
        { key: "balances", count: 1 },
      ]),
    );
    await expect(f.caller.products.deletePermanent(await f.request())).rejects.toThrow(
      "productDeleteBlockedByHistory",
    );
    await prisma.inventorySnapshot.updateMany({
      where: { productId: f.product.id },
      data: { onHand: 0 },
    });
    expect((await f.review()).canDelete).toBe(false);
  });
  it("rejects a stale review after adding a store or recording stock", async () => {
    const f = await fixture(),
      request = await f.request();
    await prisma.storeProduct.updateMany({
      where: { productId: f.product.id },
      data: { isHidden: true, isActive: false },
    });
    await expect(f.caller.products.deletePermanent(request)).rejects.toThrow(
      "productDeletionStale",
    );
    expect(await prisma.product.count()).toBe(1);
    const next = await f.request();
    await prisma.inventorySnapshot.create({
      data: { storeId: f.store.id, productId: f.product.id, onHand: 3 },
    });
    await expect(f.caller.products.deletePermanent(next)).rejects.toThrow("productDeletionStale");
  });
  it("rejects another actor, foreign organization, changed target, expired token and a demoted admin", async () => {
    const f = await fixture(),
      request = await f.request();
    const manager = createTestCaller({ ...f.managerUser, organizationId: f.org.id });
    await expect(manager.products.deletionPreview({ productId: f.product.id })).rejects.toThrow();
    await expect(manager.products.deletePermanent(request)).rejects.toThrow();
    const other = await prisma.organization.create({ data: { name: "Foreign" } });
    const foreign = createTestCaller({ ...f.adminUser, organizationId: other.id });
    await expect(foreign.products.deletionPreview({ productId: f.product.id })).rejects.toThrow();
    await expect(
      f.caller.products.deletePermanent({ ...request, productId: "wrong-product" }),
    ).rejects.toThrow();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
    try {
      await expect(f.caller.products.deletePermanent(request)).rejects.toThrow(
        "productDeletionStale",
      );
    } finally {
      clock.mockRestore();
    }
    await prisma.user.update({ where: { id: f.adminUser.id }, data: { role: "MANAGER" } });
    await expect(f.caller.products.deletePermanent(request)).rejects.toThrow();
    expect(await prisma.product.count()).toBe(1);
  });
  it("rolls back deletion and its operation receipt when auditing fails", async () => {
    const f = await fixture(),
      request = await f.request();
    const fail = vi
      .spyOn(audit, "writeAuditLog")
      .mockRejectedValueOnce(new Error("audit unavailable"));
    try {
      await expect(f.caller.products.deletePermanent(request)).rejects.toThrow();
    } finally {
      fail.mockRestore();
    }
    expect(await prisma.product.count()).toBe(1);
    expect(await prisma.idempotencyKey.count()).toBe(0);
  });

  it("notifies the affected stores after deletion and retains the commit if notifications fail", async () => {
    const f = await fixture(),
      request = await f.request();
    const publish = vi.spyOn(eventBus, "publish");
    try {
      await f.caller.products.deletePermanent(request);
      expect(publish.mock.calls.map((c) => c[0])).toContainEqual({
        type: "products.updated",
        payload: { storeId: f.store.id, productId: f.product.id },
      });
      publish.mockImplementation(() => {
        throw new Error("notification unavailable");
      });
      expect(await f.caller.products.deletePermanent(request)).toEqual({ id: f.product.id });
      expect(await prisma.product.count()).toBe(0);
    } finally {
      publish.mockRestore();
    }
  });
});
