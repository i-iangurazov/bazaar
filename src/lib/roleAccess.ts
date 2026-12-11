export type AppRole = "ADMIN" | "MANAGER" | "STAFF" | "CASHIER";

export type RoleAccess = {
  role?: string | null;
  isPlatformOwner?: boolean | null;
  isOrgOwner?: boolean | null;
  canTransferStock?: boolean | null;
  /**
   * Effective permissions loaded from the server for the current request.
   * When absent (middleware, static previews, tests) the role defaults apply.
   */
  permissions?: readonly AppPermission[] | ReadonlySet<AppPermission>;
};

export type AppPermission =
  | "viewDashboard"
  | "usePos"
  | "viewSales"
  | "viewCash"
  | "viewProducts"
  | "manageProducts"
  | "viewInventory"
  | "viewPurchaseOrders"
  | "viewSuppliers"
  | "viewStores"
  | "viewReports"
  | "manageCustomers"
  | "manageIntegrations"
  | "manageImports"
  | "managePrinting"
  | "manageSettings"
  | "manageUsers"
  | "manageBilling"
  | "viewSystem"
  | "viewSupport"
  | "viewPlatform"
  | "viewDiagnostics"
  | "viewHelp"
  | "viewProfile"
  // Delegable business actions added for fine-grained access control.
  | "viewProductCost"
  | "editProductCost"
  | "viewProfitMetrics"
  | "archiveProducts"
  | "changeProductPrice"
  | "adjustStock"
  | "receiveStock"
  | "writeOffStock"
  | "countStock"
  | "transferStock"
  | "changeStoreAssortment"
  | "manageSalesOrders"
  | "manageSalesOrderLifecycle"
  | "completeCustomerOrder"
  | "cancelUnpaidSale"
  | "refundPaidSale"
  | "manageCashShifts"
  | "exportReports";

const appRoles: AppRole[] = ["ADMIN", "MANAGER", "STAFF", "CASHIER"];

export const normalizeAppRole = (role?: string | null): AppRole =>
  appRoles.includes(role as AppRole) ? (role as AppRole) : "STAFF";

const rolePermissions: Record<AppRole, AppPermission[]> = {
  ADMIN: [
    "viewDashboard",
    "usePos",
    "viewSales",
    "viewCash",
    "viewProducts",
    "manageProducts",
    "viewInventory",
    "viewPurchaseOrders",
    "viewSuppliers",
    "viewStores",
    "viewReports",
    "manageCustomers",
    "manageIntegrations",
    "manageImports",
    "managePrinting",
    "manageSettings",
    "manageUsers",
    "manageBilling",
    "viewSystem",
    "viewSupport",
    "viewHelp",
    "viewProfile",
    "viewProductCost",
    "editProductCost",
    "viewProfitMetrics",
    "archiveProducts",
    "changeProductPrice",
    "adjustStock",
    "receiveStock",
    "writeOffStock",
    "countStock",
    "transferStock",
    "changeStoreAssortment",
    "manageSalesOrders",
    "manageSalesOrderLifecycle",
    "completeCustomerOrder",
    "cancelUnpaidSale",
    "refundPaidSale",
    "manageCashShifts",
    "exportReports",
  ],
  MANAGER: [
    "viewDashboard",
    "usePos",
    "viewSales",
    "viewCash",
    "viewProducts",
    "manageProducts",
    "viewInventory",
    "viewPurchaseOrders",
    "viewSuppliers",
    "viewStores",
    "viewReports",
    "manageCustomers",
    "manageIntegrations",
    "manageImports",
    "managePrinting",
    "viewHelp",
    "viewProfile",
    "viewProductCost",
    "editProductCost",
    "viewProfitMetrics",
    "archiveProducts",
    "changeProductPrice",
    "adjustStock",
    "receiveStock",
    "writeOffStock",
    "countStock",
    "transferStock",
    "changeStoreAssortment",
    "manageSalesOrders",
    "manageSalesOrderLifecycle",
    "completeCustomerOrder",
    "cancelUnpaidSale",
    "refundPaidSale",
    "manageCashShifts",
    "exportReports",
  ],
  STAFF: [
    "usePos",
    "viewSales",
    "viewCash",
    "viewHelp",
    "viewProfile",
    "viewProductCost",
    "manageSalesOrders",
    "cancelUnpaidSale",
    "refundPaidSale",
    "manageCashShifts",
  ],
  CASHIER: [
    "usePos",
    "viewSales",
    "viewCash",
    "viewProducts",
    "managePrinting",
    "viewHelp",
    "viewProfile",
    "viewProductCost",
    "manageSalesOrders",
    "cancelUnpaidSale",
    "refundPaidSale",
    "manageCashShifts",
  ],
};

/**
 * Business permissions that an administrator may change for MANAGER, STAFF
 * and CASHIER. System, billing, platform and identity permissions are not in
 * this list and cannot be delegated from the settings UI.
 */
export const delegablePermissions = [
  "viewProductCost",
  "viewProfitMetrics",
  "manageProducts",
  "archiveProducts",
  "adjustStock",
  "receiveStock",
  "writeOffStock",
  "countStock",
  "transferStock",
  "changeStoreAssortment",
  "manageSalesOrders",
  "manageSalesOrderLifecycle",
  "completeCustomerOrder",
  "cancelUnpaidSale",
  "refundPaidSale",
  "manageCashShifts",
  "exportReports",
] as const satisfies readonly AppPermission[];

export type DelegablePermission = (typeof delegablePermissions)[number];

const delegablePermissionSet = new Set<AppPermission>(delegablePermissions);
const knownPermissionSet = new Set<AppPermission>([
  ...rolePermissions.ADMIN,
  ...delegablePermissions,
]);
export const allAppPermissions = [...knownPermissionSet];

const systemOnlyPermissions = new Set<AppPermission>([
  "manageSettings",
  "manageUsers",
  "manageBilling",
  "viewSystem",
  "viewSupport",
  "viewPlatform",
  "viewDiagnostics",
]);

export const isDelegablePermission = (
  permission?: AppPermission | null,
): permission is DelegablePermission =>
  Boolean(permission && delegablePermissionSet.has(permission));

export const isKnownPermission = (value: unknown): value is AppPermission =>
  typeof value === "string" && knownPermissionSet.has(value as AppPermission);

export const isSystemOnlyPermission = (permission: AppPermission) =>
  systemOnlyPermissions.has(permission);

export const permissionDependsOn = (
  permission: AppPermission,
): readonly AppPermission[] => {
  if (permission === "viewProfitMetrics") return ["viewProductCost"];
  if (permission === "editProductCost") return ["viewProductCost"];
  if (permission === "archiveProducts") return ["manageProducts"];
  return [];
};

const defaultPermission = (access: RoleAccess, permission: AppPermission) => {
  if (permission === "transferStock" && access.canTransferStock) return true;
  return rolePermissions[normalizeAppRole(access.role)].includes(permission);
};

const hasExplicitPermission = (access: RoleAccess, permission: AppPermission) => {
  if (!access.permissions) return undefined;
  return Array.from(access.permissions).includes(permission);
};

export const hasPermission = (access: RoleAccess, permission?: AppPermission) => {
  if (!permission) {
    return true;
  }
  if (permission === "viewPlatform") {
    return Boolean(access.isPlatformOwner);
  }
  if (permission === "viewDiagnostics") {
    return Boolean(access.isOrgOwner);
  }
  // System permissions are never delegated through organization policy.
  if (isSystemOnlyPermission(permission) && !hasExplicitPermission(access, permission)) {
    return defaultPermission(access, permission);
  }
  const explicit = hasExplicitPermission(access, permission);
  if (explicit !== undefined && !isSystemOnlyPermission(permission)) {
    return explicit;
  }
  return defaultPermission(access, permission);
};

export const canCreateProductForRole = (access: RoleAccess) =>
  hasPermission(access, "manageProducts");

export const getRoleHomePath = (access: RoleAccess) => {
  const role = normalizeAppRole(access.role);
  return role === "CASHIER" || role === "STAFF" ? "/pos" : "/dashboard";
};

const routeAccessRules: Array<{ prefix: string; permission: AppPermission }> = [
  { prefix: "/baam", permission: "viewReports" },
  { prefix: "/platform", permission: "viewPlatform" },
  { prefix: "/admin/support", permission: "viewSupport" },
  { prefix: "/admin/jobs", permission: "viewSystem" },
  { prefix: "/admin/metrics", permission: "viewSystem" },
  { prefix: "/billing", permission: "manageBilling" },
  { prefix: "/settings/users", permission: "manageUsers" },
  { prefix: "/settings/import", permission: "manageImports" },
  { prefix: "/settings/attributes", permission: "manageProducts" },
  { prefix: "/settings/categories", permission: "manageProducts" },
  { prefix: "/settings/units", permission: "manageProducts" },
  { prefix: "/settings/price-lists", permission: "manageSettings" },
  { prefix: "/settings/store-groups", permission: "manageSettings" },
  { prefix: "/settings/printing", permission: "managePrinting" },
  { prefix: "/settings/whats-new", permission: "manageSettings" },
  { prefix: "/settings/diagnostics", permission: "viewDiagnostics" },
  { prefix: "/operations/integrations", permission: "manageIntegrations" },
  { prefix: "/onboarding", permission: "manageSettings" },
  { prefix: "/dev", permission: "viewSystem" },
  { prefix: "/reports", permission: "viewReports" },
  { prefix: "/purchase-orders", permission: "viewPurchaseOrders" },
  { prefix: "/suppliers", permission: "viewSuppliers" },
  { prefix: "/stores", permission: "viewStores" },
  { prefix: "/inventory", permission: "viewInventory" },
  { prefix: "/products/new", permission: "manageProducts" },
  { prefix: "/products", permission: "viewProducts" },
  { prefix: "/sales/orders", permission: "viewSales" },
  { prefix: "/orders", permission: "viewSales" },
  { prefix: "/customers", permission: "manageCustomers" },
  { prefix: "/pos", permission: "usePos" },
  { prefix: "/cash", permission: "viewCash" },
  { prefix: "/finance", permission: "viewCash" },
  { prefix: "/dashboard", permission: "viewDashboard" },
  { prefix: "/help", permission: "viewHelp" },
  { prefix: "/settings/profile", permission: "viewProfile" },
];

const matchesPrefix = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export const routePermission = (pathname: string): AppPermission | undefined =>
  routeAccessRules.find((entry) => matchesPrefix(pathname, entry.prefix))?.permission;

export const canAccessAppRoute = (pathname: string, access: RoleAccess) => {
  const permission = routePermission(pathname);
  return permission ? hasPermission(access, permission) : true;
};

/**
 * Middleware cannot read the organization policy. Delegable route permissions
 * are therefore enforced by the server layout, while immutable/system gates
 * stay in the edge middleware.
 */
export const canEnforceRouteInMiddleware = (pathname: string) => {
  const permission = routePermission(pathname);
  return Boolean(permission && !isDelegablePermission(permission));
};

export const getSafeHomePath = (access: RoleAccess) => {
  const candidates = ["/dashboard", "/pos", "/sales/orders", "/products", "/help"];
  return candidates.find((path) => canAccessAppRoute(path, access)) ?? getRoleHomePath(access);
};

export const permissionForSearchResultType = (
  type: "product" | "supplier" | "store" | "purchaseOrder",
): AppPermission => {
  switch (type) {
    case "supplier":
      return "viewSuppliers";
    case "store":
      return "viewStores";
    case "purchaseOrder":
      return "viewPurchaseOrders";
    default:
      return "viewProducts";
  }
};
