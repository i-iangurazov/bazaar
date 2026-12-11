import type { DelegablePermission } from "@/lib/roleAccess";

export const permissionGroups: Array<{
  key: "products" | "inventory" | "sales" | "reports";
  permissions: DelegablePermission[];
}> = [
  {
    key: "products",
    permissions: [
      "viewProductCost",
      "viewProfitMetrics",
      "manageProducts",
      "archiveProducts",
    ],
  },
  {
    key: "inventory",
    permissions: [
      "adjustStock",
      "receiveStock",
      "writeOffStock",
      "countStock",
      "transferStock",
      "changeStoreAssortment",
    ],
  },
  {
    key: "sales",
    permissions: [
      "manageSalesOrders",
      "manageSalesOrderLifecycle",
      "completeCustomerOrder",
      "cancelUnpaidSale",
      "refundPaidSale",
      "manageCashShifts",
    ],
  },
  {
    key: "reports",
    permissions: ["exportReports"],
  },
];
