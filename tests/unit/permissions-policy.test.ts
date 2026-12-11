import { describe, expect, it } from "vitest";

import {
  hasPermission,
  isDelegablePermission,
  isKnownPermission,
  type AppPermission,
} from "@/lib/roleAccess";
import { resolveEffectivePermissions } from "@/server/services/permissions";

const resolve = (input: Partial<Parameters<typeof resolveEffectivePermissions>[0]> = {}) =>
  resolveEffectivePermissions({
    role: "MANAGER",
    isOrgOwner: false,
    isPlatformOwner: false,
    canTransferStock: false,
    roleOverrides: [],
    userOverrides: [],
    ...input,
  });

const permissionList = (permissions: Set<AppPermission>) => [...permissions].sort();

describe("effective permission policy", () => {
  it("keeps the existing manager defaults when no policy rows exist", () => {
    const { permissions } = resolve();
    expect(permissions.has("manageProducts")).toBe(true);
    expect(permissions.has("viewProductCost")).toBe(true);
    expect(permissions.has("viewProfitMetrics")).toBe(true);
    expect(permissions.has("refundPaidSale")).toBe(true);
    expect(permissions.has("manageUsers")).toBe(false);
  });

  it("keeps staff POS access and adds explicit role grants", () => {
    const { permissions } = resolve({
      role: "STAFF",
      roleOverrides: [{ permission: "manageProducts", allowed: true }],
    });
    expect(permissions.has("usePos")).toBe(true);
    expect(permissions.has("manageProducts")).toBe(true);
    expect(permissions.has("viewReports")).toBe(false);
  });

  it("applies a role override to that role only", () => {
    const manager = resolve({
      role: "MANAGER",
      roleOverrides: [{ permission: "manageProducts", allowed: false }],
    });
    const cashier = resolve({ role: "CASHIER" });
    expect(manager.permissions.has("manageProducts")).toBe(false);
    expect(cashier.permissions.has("manageProducts")).toBe(false);
    expect(manager.permissions.has("refundPaidSale")).toBe(true);
  });

  it("lets a user override win over the role policy", () => {
    const { permissions, sources } = resolve({
      role: "MANAGER",
      roleOverrides: [{ permission: "refundPaidSale", allowed: false }],
      userOverrides: [{ permission: "refundPaidSale", allowed: true }],
    });
    expect(permissions.has("refundPaidSale")).toBe(true);
    expect(sources.refundPaidSale).toBe("USER");
  });

  it("fails closed for unknown permission keys", () => {
    expect(isKnownPermission("notARealPermission")).toBe(false);
    expect(isDelegablePermission("notARealPermission" as AppPermission)).toBe(false);
    const { permissions } = resolve({
      roleOverrides: [{ permission: "notARealPermission", allowed: true }],
    });
    expect(permissions.has("notARealPermission" as AppPermission)).toBe(false);
  });

  it("never delegates system, billing or platform permissions", () => {
    const { permissions } = resolve({
      role: "STAFF",
      roleOverrides: [
        { permission: "manageUsers", allowed: true },
        { permission: "manageBilling", allowed: true },
        { permission: "viewSystem", allowed: true },
      ],
      userOverrides: [{ permission: "manageUsers", allowed: true }],
    });
    expect(permissions.has("manageUsers")).toBe(false);
    expect(permissions.has("manageBilling")).toBe(false);
    expect(permissions.has("viewSystem")).toBe(false);
    expect(hasPermission({ role: "STAFF", permissions }, "manageUsers")).toBe(false);
  });

  it("keeps administrators and owners effective even with stale deny rows", () => {
    const admin = resolve({
      role: "ADMIN",
      roleOverrides: [{ permission: "manageProducts", allowed: false }],
      userOverrides: [{ permission: "refundPaidSale", allowed: false }],
    });
    expect(admin.permissions.has("manageProducts")).toBe(true);
    expect(admin.permissions.has("refundPaidSale")).toBe(true);

    const owner = resolve({
      role: "MANAGER",
      isOrgOwner: true,
      roleOverrides: [{ permission: "manageProducts", allowed: false }],
    });
    expect(owner.permissions.has("manageProducts")).toBe(true);
  });

  it("honours canTransferStock without letting a deny row be bypassed", () => {
    const allowed = resolve({ role: "STAFF", canTransferStock: true });
    expect(allowed.permissions.has("transferStock")).toBe(true);
    const denied = resolve({
      role: "STAFF",
      canTransferStock: true,
      userOverrides: [{ permission: "transferStock", allowed: false }],
    });
    expect(denied.permissions.has("transferStock")).toBe(false);
  });

  it("keeps the narrow completion right separate from manager lifecycle", () => {
    const manager = resolve();
    expect(manager.permissions.has("completeCustomerOrder")).toBe(true);
    const cashier = resolve({ role: "CASHIER" });
    expect(cashier.permissions.has("completeCustomerOrder")).toBe(false);

    const deniedLifecycle = resolve({
      role: "MANAGER",
      roleOverrides: [{ permission: "manageSalesOrderLifecycle", allowed: false }],
    });
    expect(deniedLifecycle.permissions.has("completeCustomerOrder")).toBe(false);
    expect(deniedLifecycle.sources.completeCustomerOrder).toBe("DEPENDENCY");

    const explicitCompletion = resolve({
      role: "MANAGER",
      roleOverrides: [
        { permission: "manageSalesOrderLifecycle", allowed: false },
        { permission: "completeCustomerOrder", allowed: true },
      ],
    });
    expect(explicitCompletion.permissions.has("completeCustomerOrder")).toBe(true);
    expect(explicitCompletion.permissions.has("manageSalesOrderLifecycle")).toBe(false);

    const cashierGrant = resolve({
      role: "CASHIER",
      roleOverrides: [{ permission: "completeCustomerOrder", allowed: true }],
    });
    expect(cashierGrant.permissions.has("completeCustomerOrder")).toBe(true);
    expect(cashierGrant.permissions.has("manageSalesOrderLifecycle")).toBe(false);
  });

  it("lets an individual completion deny override a role grant and reset", () => {
    const roleGrant = resolve({
      role: "CASHIER",
      roleOverrides: [{ permission: "completeCustomerOrder", allowed: true }],
    });
    expect(roleGrant.permissions.has("completeCustomerOrder")).toBe(true);
    const userDeny = resolve({
      role: "CASHIER",
      roleOverrides: [{ permission: "completeCustomerOrder", allowed: true }],
      userOverrides: [{ permission: "completeCustomerOrder", allowed: false }],
    });
    expect(userDeny.permissions.has("completeCustomerOrder")).toBe(false);
    const roleDenyUserAllow = resolve({
      role: "CASHIER",
      roleOverrides: [{ permission: "completeCustomerOrder", allowed: false }],
      userOverrides: [{ permission: "completeCustomerOrder", allowed: true }],
    });
    expect(roleDenyUserAllow.permissions.has("completeCustomerOrder")).toBe(true);
    expect(roleDenyUserAllow.sources.completeCustomerOrder).toBe("USER");
  });

  it("removes derived profit when cost read is denied", () => {
    const { permissions, sources } = resolve({
      role: "MANAGER",
      roleOverrides: [{ permission: "viewProductCost", allowed: false }],
    });
    expect(permissions.has("viewProductCost")).toBe(false);
    expect(permissions.has("viewProfitMetrics")).toBe(false);
    expect(sources.viewProfitMetrics).toBe("DEPENDENCY");
  });

  it("applies explicit permission sets in the shared permission helper", () => {
    const explicit: AppPermission[] = ["usePos", "manageProducts"];
    expect(hasPermission({ role: "STAFF", permissions: explicit }, "manageProducts")).toBe(true);
    expect(hasPermission({ role: "MANAGER", permissions: explicit }, "viewReports")).toBe(false);
    expect(hasPermission({ role: "MANAGER", permissions: explicit }, "viewPlatform")).toBe(false);
  });

  it("produces the same sorted matrix across repeated resolution", () => {
    expect(permissionList(resolve().permissions)).toEqual(permissionList(resolve().permissions));
  });
});
