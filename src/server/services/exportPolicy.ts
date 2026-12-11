import { ExportType } from "@prisma/client";

/**
 * Export types whose files contain cost, purchase value or stock valuation.
 * A user without `viewProductCost` must neither request nor download them,
 * including files prepared earlier by another user.
 */
export const costSensitiveExportTypes = new Set<ExportType>([
  ExportType.INVENTORY_MOVEMENTS_LEDGER,
  ExportType.INVENTORY_BALANCES_AT_DATE,
  ExportType.PURCHASES_RECEIPTS,
  ExportType.PRICE_LIST,
  ExportType.PURCHASES,
  ExportType.INVENTORY_ON_HAND,
  ExportType.PERIOD_CLOSE_REPORT,
]);
