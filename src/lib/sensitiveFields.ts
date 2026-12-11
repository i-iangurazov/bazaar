const COST_KEYS = new Set([
  "cost",
  "costs",
  "unitcost",
  "unitcostkgs",
  "linecost",
  "linecostkgs",
  "linecosttotal",
  "linecosttotalkgs",
  "avgcost",
  "avgcostkgs",
  "averagecost",
  "averagecostkgs",
  "purchasecost",
  "purchasecostkgs",
  "purchaseprice",
  "purchasepricekgs",
  "costprice",
  "costpricekgs",
  "knowncost",
  "knowncostkgs",
  "directcost",
  "directcostkgs",
  "totalcost",
  "totalcostkgs",
  "costtotal",
  "costtotalkgs",
  "costvalue",
  "costvaluekgs",
  "stockvalue",
  "stockvaluekgs",
  "inventoryvalue",
  "inventoryvaluekgs",
  "inventoryvaluation",
  "valuation",
  "cogs",
  "costofgoods",
  "costofgoodssold",
  "latestunitcost",
  "latestunitcostkgs",
  "unitcostbefore",
  "unitcostafter",
  "costamount",
  "costamountkgs",
  "costconflict",
  "costconflictlines",
  "costgaps",
  "unknowncostlines",
  "zerocostlines",
  "knowncostlines",
]);

const PROFIT_KEYS = new Set([
  "profit",
  "profitkgs",
  "grossprofit",
  "grossprofitkgs",
  "netprofit",
  "netprofitkgs",
  "knownprofit",
  "knownprofitkgs",
  "margin",
  "marginpercent",
  "marginpct",
  "markup",
  "markuppercent",
  "markuppct",
]);

const normalizeKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

const isCostKey = (key: string) => {
  const normalized = normalizeKey(key);
  return COST_KEYS.has(normalized) ||
    normalized.endsWith("costkgs") ||
    normalized.endsWith("costtotal") ||
    normalized.endsWith("costtotalkgs");
};

const isProfitKey = (key: string) => {
  const normalized = normalizeKey(key);
  return PROFIT_KEYS.has(normalized) ||
    normalized.endsWith("profitkgs") ||
    normalized.endsWith("marginpercent") ||
    normalized.endsWith("marginpct");
};

const isPlainObject = (value: object) => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Removes sensitive fields from a server response instead of substituting a
 * fake zero. Dates, Prisma decimals and other class instances are kept intact.
 */
export const redactSensitiveFields = <T>(
  value: T,
  options: { hideCost: boolean; hideProfit: boolean },
): T => {
  if (!options.hideCost && !options.hideProfit) return value;
  if (Array.isArray(value)) {
    return value.map((entry) => redactSensitiveFields(entry, options)) as T;
  }
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  if (!isPlainObject(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (options.hideCost && (isCostKey(key) || isProfitKey(key))) continue;
    if (options.hideProfit && isProfitKey(key)) continue;
    result[key] = redactSensitiveFields(entry, options);
  }
  return result as T;
};
