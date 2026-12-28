import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { writeAuditLog } from "@/server/services/audit";
import { readBaamAccessScope } from "@/server/services/baamMetrics";
import { AppError } from "@/server/services/errors";
import { assertReportEntities } from "./access";
import type { z } from "zod";
import type { manualSalesCosts } from "@/lib/manualSalesCosts";
import {
  costGroupRevision,
  editableSaleCost,
  salesEventsSql,
  type SalesReportInput,
} from "./sales";

/** Explicit historical correction. No writes to the catalog or the inventory. */
export async function fillMissingSalesCosts(
  actor: { id: string; organizationId: string },
  input: Omit<SalesReportInput, "organizationId" | "storeIds"> & { storeId?: string },
  requestId: string,
  manual?: z.output<typeof manualSalesCosts>,
) {
  return prisma.$transaction(
    async (tx) => {
      const access = await readBaamAccessScope(tx, actor.id, input.storeId);
      if (
        access.organizationId !== actor.organizationId ||
        !["ADMIN", "MANAGER"].includes(access.role)
      )
        throw new AppError("forbidden", "FORBIDDEN", 403);
      await assertReportEntities(tx, access, input);
      const eligible = manual
        ? Prisma.sql`
        SELECT e.id, e.qty, e."productId", e."variantKey", m."unitCost" AS "avgCostKgs"
        FROM events e
        JOIN (
          SELECT "productId", "variantKey", ${costGroupRevision} AS revision, MAX(qty) AS largest, COUNT(*) AS lines
          FROM events WHERE period = 'current' AND ${editableSaleCost}
          GROUP BY "productId", "variantKey"
        ) g USING ("productId", "variantKey")
        JOIN jsonb_to_recordset(${JSON.stringify(manual)}::jsonb)
          AS m("productId" text, "variantKey" text, revision text, "unitCost" numeric, lines int)
          USING ("productId", "variantKey", revision, lines)
        WHERE period = 'current' AND ${editableSaleCost}
          AND ROUND(m."unitCost" * g.largest, 2) < 10000000000
      `
        : Prisma.sql`
        SELECT e.id, e.qty, e."productId", e."variantKey", c."avgCostKgs" FROM events e
        JOIN "ProductCost" c ON c."organizationId" = ${access.organizationId}
          AND c."productId" = e."productId" AND c."variantKey" = e."variantKey"
        WHERE e.period = 'current' AND e.kind = 'sale' AND e.cost IS NULL
          AND e.qty > 0 AND c."avgCostKgs" > 0
      `;
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          productId: string;
          variantKey: string;
          unitCostKgs: string;
          lineCostTotalKgs: string;
        }>
      >(Prisma.sql`
      ${salesEventsSql({ ...input, organizationId: access.organizationId, storeIds: access.storeIds })},
      eligible AS (${eligible})
      UPDATE "CustomerOrderLine" line
      SET "unitCostKgs" = eligible."avgCostKgs",
          "lineCostTotalKgs" = ROUND(eligible."avgCostKgs" * line.qty::numeric, 2)
      FROM eligible
      WHERE line.id = eligible.id AND line.qty > 0 AND line.qty::numeric = eligible.qty
        AND line."productId" = eligible."productId" AND line."variantKey" = eligible."variantKey"
        AND line."unitCostKgs" IS NULL AND line."lineCostTotalKgs" IS NULL
      RETURNING line.id, line."productId", line."variantKey",
        line."unitCostKgs"::text, line."lineCostTotalKgs"::text
    `);
      if (manual) {
        // Reject the entire edit if a sale was added, removed or filled meanwhile.
        const counts = new Map<string, number>();
        for (const row of rows) {
          const key = JSON.stringify([row.productId, row.variantKey]);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        if (
          manual.some(
            (item) => counts.get(JSON.stringify([item.productId, item.variantKey])) !== item.lines,
          )
        )
          throw new AppError("salesCostScopeChanged", "CONFLICT", 409);
      }
      if (rows.length)
        await writeAuditLog(tx, {
          organizationId: access.organizationId,
          actorId: actor.id,
          requestId,
          action: "SALES_MISSING_COST_FILLED",
          entity: "SalesReport",
          entityId: actor.organizationId,
          before: {
            source: "missing_sale_snapshot",
            dateFrom: input.dateFrom,
            dateTo: input.dateTo,
            storeIds: access.storeIds,
          },
          after: {
            source: manual ? "manual_unit_cost" : "current_product_cost",
            count: rows.length,
            lines: rows,
          },
        });
      return { updatedLines: rows.length };
    },
    { timeout: 30_000 },
  );
}
