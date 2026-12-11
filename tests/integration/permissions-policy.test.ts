import { beforeEach, describe, expect, it } from "vitest";
import { ExportType } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const asAdmin = (f: Awaited<ReturnType<typeof seedBase>>) =>
  createTestCaller({
    id: f.adminUser.id,
    email: f.adminUser.email,
    role: f.adminUser.role,
    organizationId: f.org.id,
    isOrgOwner: true,
  });

const asManager = (f: Awaited<ReturnType<typeof seedBase>>) =>
  createTestCaller({
    id: f.managerUser.id,
    email: f.managerUser.email,
    role: f.managerUser.role,
    organizationId: f.org.id,
  });

const asStaff = (f: Awaited<ReturnType<typeof seedBase>>) =>
  createTestCaller({
    id: f.staffUser.id,
    email: f.staffUser.email,
    role: f.staffUser.role,
    organizationId: f.org.id,
  });

const hasKeyDeep = (value: unknown, key: string): boolean => {
  if (Array.isArray(value)) return value.some((entry) => hasKeyDeep(entry, key));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([entryKey, entry]) => entryKey === key || hasKeyDeep(entry, key),
  );
};

describeDb("organization permission policy", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("returns defaults and keeps the manager matrix before any override", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const policy = await asAdmin(f).permissions.policy();
    expect(policy.revision).toBe(0);
    expect(policy.roles.MANAGER.defaults.manageProducts).toBe(true);
    expect(policy.roles.MANAGER.defaults.viewProductCost).toBe(true);
    expect(policy.roles.STAFF.defaults.manageProducts).toBe(false);
    expect(policy.roles.MANAGER.employeeCount).toBe(1);

    const mine = await asManager(f).permissions.mine();
    expect(mine.permissions).toContain("manageProducts");
    expect(mine.permissions).toContain("refundPaidSale");
  });

  it("applies a role override to the tenant only and preserves other organizations", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const second = await prisma.organization.create({ data: { name: "Second Org", plan: "ENTERPRISE" } });
    const secondManager = await prisma.user.create({
      data: {
        organizationId: second.id,
        email: "second-manager@test.local",
        name: "Second Manager",
        passwordHash: "hash",
        role: "MANAGER",
        emailVerifiedAt: new Date(),
      },
    });
    const secondCaller = createTestCaller({
      id: secondManager.id,
      email: secondManager.email,
      role: secondManager.role,
      organizationId: second.id,
    });

    await expect(asAdmin(f).permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [
        { permission: "manageProducts", allowed: false },
        { permission: "viewProductCost", allowed: false },
        { permission: "refundPaidSale", allowed: false },
      ],
      expectedRevision: 0,
    })).resolves.toEqual({ revision: 1 });

    const manager = await asManager(f).permissions.mine();
    expect(manager.permissions).not.toContain("manageProducts");
    expect(manager.permissions).not.toContain("viewProductCost");
    expect(manager.permissions).not.toContain("viewProfitMetrics");
    expect(manager.permissions).not.toContain("refundPaidSale");
    expect(manager.permissions).toContain("usePos");
    expect(manager.permissions).toContain("viewSales");

    const foreign = await secondCaller.permissions.mine();
    expect(foreign.permissions).toContain("manageProducts");
    expect(foreign.permissions).toContain("refundPaidSale");
  });

  it("supports individual allow and deny and resets inheritance", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await asAdmin(f).permissions.updateRolePermissions({
      role: "STAFF",
      changes: [{ permission: "manageProducts", allowed: false }],
      expectedRevision: 0,
    });
    const afterRole = await asStaff(f).permissions.mine();
    expect(afterRole.permissions).not.toContain("manageProducts");

    await asAdmin(f).permissions.updateUserPermissions({
      userId: f.staffUser.id,
      changes: [{ permission: "manageProducts", allowed: true }],
      expectedRevision: 1,
    });
    const afterUser = await asStaff(f).permissions.mine();
    expect(afterUser.permissions).toContain("manageProducts");
    expect(afterUser.sources.manageProducts).toBe("USER");

    await asAdmin(f).permissions.resetUserPermissions({
      userId: f.staffUser.id,
      expectedRevision: 2,
    });
    const afterReset = await asStaff(f).permissions.mine();
    expect(afterReset.permissions).not.toContain("manageProducts");
  });

  it("rejects unknown keys, owner targets and stale revisions without losing changes", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const admin = asAdmin(f);
    await expect(admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "manageUsers", allowed: true }],
      expectedRevision: 0,
    })).rejects.toMatchObject({ message: "invalidInput" });

    await expect(admin.permissions.updateUserPermissions({
      userId: f.adminUser.id,
      changes: [{ permission: "manageProducts", allowed: false }],
      expectedRevision: 0,
    })).rejects.toMatchObject({ message: "ownerPermissionsImmutable" });

    await expect(admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "manageProducts", allowed: false }],
      expectedRevision: 0,
    })).resolves.toEqual({ revision: 1 });

    await expect(admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "manageProducts", allowed: true }],
      expectedRevision: 0,
    })).rejects.toMatchObject({ message: "permissionPolicyStale" });

    const policy = await admin.permissions.policy();
    expect(policy.revision).toBe(1);
    expect(policy.roles.MANAGER.overrides.manageProducts).toBe(false);
    const audit = await prisma.auditLog.findFirst({
      where: { organizationId: f.org.id, action: "PERMISSION_ROLE_UPDATE" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toMatchObject({ entity: "Organization", entityId: f.org.id });
  });

  it("blocks product management and paid returns for a manager without those rights", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await asAdmin(f).permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [
        { permission: "manageProducts", allowed: false },
        { permission: "refundPaidSale", allowed: false },
        { permission: "adjustStock", allowed: false },
      ],
      expectedRevision: 0,
    });
    const manager = asManager(f);
    const movementsBefore = await prisma.stockMovement.count();
    await expect(manager.products.archive({ productId: f.product.id }))
      .rejects.toMatchObject({ message: "forbidden" });
    await expect(manager.pos.returns.createDraft({
      shiftId: "missing-shift",
      originalSaleId: "missing-sale",
    })).rejects.toMatchObject({ message: "forbidden" });
    await expect(manager.inventory.adjust({
      storeId: f.store.id,
      productId: f.product.id,
      qtyDelta: 1,
      reason: "denied adjustment",
      idempotencyKey: "denied-adjustment-1",
    })).rejects.toMatchObject({ message: "forbidden" });
    expect(await prisma.stockMovement.count()).toBe(movementsBefore);
    expect(await prisma.saleReturn.count()).toBe(0);
  });

  it("hides cost and profit from reports and blocks cost-sensitive exports", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const today = new Date().toISOString().slice(0, 10);
    const reportInput = { dateFrom: today, dateTo: today };
    await asAdmin(f).permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [
        { permission: "viewProductCost", allowed: false },
        { permission: "refundPaidSale", allowed: false },
      ],
      expectedRevision: 0,
    });
    const manager = asManager(f);
    const report = await manager.reports.sales(reportInput);
    expect(hasKeyDeep(report, "knownCostKgs")).toBe(false);
    expect(hasKeyDeep(report, "knownProfitKgs")).toBe(false);
    expect(hasKeyDeep(report, "marginPercent")).toBe(false);
    await expect(manager.reports.sales({ ...reportInput, sort: "cost" }))
      .rejects.toMatchObject({ message: "forbidden" });
    await expect(manager.reports.operations({ ...reportInput, view: "writeOffs" }))
      .rejects.toMatchObject({ message: "forbidden" });
    await expect(manager.reports.shrinkage({ days: 30 }))
      .rejects.toMatchObject({ message: "forbidden" });
    await expect(manager.exports.create({
      storeId: f.store.id,
      type: ExportType.PRICE_LIST,
      periodStart: new Date(),
      periodEnd: new Date(),
    })).rejects.toMatchObject({ message: "costAccessRequired" });
  });

  it("can hide profit while keeping cost read", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const today = new Date().toISOString().slice(0, 10);
    await asAdmin(f).permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "viewProfitMetrics", allowed: false }],
      expectedRevision: 0,
    });
    const report = await asManager(f).reports.sales({ dateFrom: today, dateTo: today });
    expect(hasKeyDeep(report, "knownCostKgs")).toBe(true);
    expect(hasKeyDeep(report, "knownProfitKgs")).toBe(false);
  });

  it("removes cost fields from product responses while keeping the sale price", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.product.update({
      where: { id: f.product.id },
      data: { basePriceKgs: 100 },
    });
    await prisma.productCost.create({
      data: {
        organizationId: f.org.id,
        productId: f.product.id,
        variantKey: "BASE",
        avgCostKgs: 40,
      },
    });
    const manager = asManager(f);
    const withCost = await manager.products.getById({ productId: f.product.id });
    expect(withCost && "avgCostKgs" in withCost).toBe(true);

    await asAdmin(f).permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "viewProductCost", allowed: false }],
      expectedRevision: 0,
    });
    const hidden = await manager.products.getById({ productId: f.product.id });
    expect(hidden).not.toBeNull();
    expect(hasKeyDeep(hidden, "avgCostKgs")).toBe(false);
    expect(hasKeyDeep(hidden, "purchasePriceKgs")).toBe(false);
    expect(hasKeyDeep(hidden, "basePriceKgs")).toBe(true);
  });

  it("uses the fresh database role instead of a stale session role", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const staleCaller = createTestCaller({
      id: f.managerUser.id,
      email: f.managerUser.email,
      role: "STAFF",
      organizationId: f.org.id,
    });
    const mine = await staleCaller.permissions.mine();
    expect(mine.role).toBe("MANAGER");
    expect(mine.permissions).toContain("manageProducts");
  });

  it("fails closed for an inactive user", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.user.update({ where: { id: f.managerUser.id }, data: { isActive: false } });
    await expect(asManager(f).permissions.mine()).rejects.toMatchObject({ message: "unauthorized" });
  });

  it("is admin-only", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await expect(asManager(f).permissions.policy()).rejects.toMatchObject({ message: "forbidden" });
  });

  it("changes policy independently for MANAGER, STAFF and CASHIER", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await asAdmin(f).permissions.updateRolePermissions({
      role: "CASHIER",
      changes: [{ permission: "manageCashShifts", allowed: false }],
      expectedRevision: 0,
    });
    const cashier = createTestCaller({
      id: f.cashierUser.id,
      email: f.cashierUser.email,
      role: f.cashierUser.role,
      organizationId: f.org.id,
    });
    const cashierMine = await cashier.permissions.mine();
    expect(cashierMine.permissions).not.toContain("manageCashShifts");
    expect(cashierMine.permissions).toContain("refundPaidSale");
  });

  it("keeps canTransferStock as a user-level default and lets a deny override it", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    await prisma.user.update({
      where: { id: f.staffUser.id },
      data: { canTransferStock: true },
    });
    const staff = asStaff(f);
    expect((await staff.permissions.mine()).permissions).toContain("transferStock");
    await asAdmin(f).permissions.updateUserPermissions({
      userId: f.staffUser.id,
      changes: [{ permission: "transferStock", allowed: false }],
      expectedRevision: 0,
    });
    expect((await staff.permissions.mine()).permissions).not.toContain("transferStock");
  });

  it("records a revision bump for reset operations", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const admin = asAdmin(f);
    await admin.permissions.updateRolePermissions({
      role: "MANAGER",
      changes: [{ permission: "manageProducts", allowed: false }],
      expectedRevision: 0,
    });
    await admin.permissions.resetRolePermissions({ role: "MANAGER", expectedRevision: 1 });
    const policy = await admin.permissions.policy();
    expect(policy.revision).toBe(2);
    expect(policy.roles.MANAGER.overrides.manageProducts).toBeUndefined();
  });
});
