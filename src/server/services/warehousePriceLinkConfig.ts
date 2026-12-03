import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { writeAuditLog } from "./audit";
import { AppError } from "./errors";
import { assertTrialActive } from "./planLimits";
import {
  assertUserCanAccessStore,
  resolveAccessibleStoreIds,
  userHasAllStoreAccess,
  type StoreAccessUser,
} from "./storeAccess";
import { lockWarehousePrices } from "./warehousePriceSync";

const storeId = z.string().min(1).max(128);
export const warehousePriceLinksInputSchema = z.strictObject({ storeId });
export const configureWarehousePriceLinksInputSchema = z
  .strictObject({
    sourceStoreId: storeId,
    targetStoreIds: z.array(storeId).max(1_000),
    expectedTargetIds: z.array(storeId).max(1_000),
  })
  .refine(
    ({ sourceStoreId, targetStoreIds, expectedTargetIds }) =>
      !targetStoreIds.includes(sourceStoreId) &&
      new Set(targetStoreIds).size === targetStoreIds.length &&
      new Set(expectedTargetIds).size === expectedTargetIds.length,
    { message: "invalidInput" },
  );

type Tx = Prisma.TransactionClient;
type Link = {
  sourceStoreId: string;
  targetStoreId: string;
  sourceStore: { id: string; name: string };
};
type Configuration = {
  incomingSource: Link["sourceStore"] | null;
  receivesPrices: boolean;
  outgoingTargetIds: string[];
  outgoingTargetCount: number;
  unavailableTargetIds: string[];
};

function readConfiguration(links: Link[], selectedStoreId: string): Configuration {
  let incomingSource: Configuration["incomingSource"] = null;
  const outgoingTargetIds: string[] = [];
  const unavailableTargetIds = new Set<string>();
  for (const link of links) {
    if (link.targetStoreId === selectedStoreId) incomingSource = link.sourceStore;
    if (link.sourceStoreId === selectedStoreId) {
      outgoingTargetIds.push(link.targetStoreId);
    } else {
      unavailableTargetIds.add(link.sourceStoreId);
      unavailableTargetIds.add(link.targetStoreId);
    }
  }
  unavailableTargetIds.delete(selectedStoreId);
  return {
    incomingSource,
    receivesPrices: incomingSource !== null,
    outgoingTargetIds: outgoingTargetIds.sort(),
    outgoingTargetCount: outgoingTargetIds.length,
    unavailableTargetIds: [...unavailableTargetIds].sort(),
  };
}

const loadLinks = (db: Pick<Tx, "warehousePriceLink">, organizationId: string) =>
  db.warehousePriceLink.findMany({
    where: { organizationId },
    select: {
      sourceStoreId: true,
      targetStoreId: true,
      sourceStore: { select: { id: true, name: true } },
    },
  });

export async function getWarehousePriceLinks(user: StoreAccessUser, selectedStoreId: string) {
  await assertUserCanAccessStore(prisma, user, selectedStoreId);
  const configuration = readConfiguration(await loadLinks(prisma, user.organizationId), selectedStoreId);
  if (userHasAllStoreAccess(user)) return configuration;

  const accessible = new Set(await resolveAccessibleStoreIds(prisma, user));
  return {
    ...configuration,
    incomingSource:
      configuration.incomingSource && accessible.has(configuration.incomingSource.id)
        ? configuration.incomingSource
        : null,
    outgoingTargetIds: configuration.outgoingTargetIds.filter((id) => accessible.has(id)),
    unavailableTargetIds: [],
  };
}

const sameOrder = (left: string[], right: string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

export async function configureWarehousePriceLinks(
  principal: { organizationId: string; actorId: string; requestId: string },
  input: z.infer<typeof configureWarehousePriceLinksInputSchema>,
) {
  const { organizationId, actorId, requestId } = principal;
  const { sourceStoreId } = input;
  const targetStoreIds = [...input.targetStoreIds].sort();
  const expectedTargetIds = [...input.expectedTargetIds].sort();
  return prisma.$transaction(
    async (tx) => {
      await lockWarehousePrices(tx, organizationId);
      const actor = await tx.user.findFirst({
        where: { id: actorId, organizationId, isActive: true, deletedAt: null },
        select: { role: true, isOrgOwner: true },
      });
      if (!actor || (actor.role !== "ADMIN" && !actor.isOrgOwner)) {
        throw new AppError("forbidden", "FORBIDDEN", 403);
      }
      const organization = await assertTrialActive(organizationId, tx);
      if (!organization.entitlements.features.storePrices) {
        throw new AppError("featureLockedStorePrices", "FORBIDDEN", 403);
      }
      const selectedIds = [sourceStoreId, ...targetStoreIds];
      const validStores = await tx.store.count({
        where: { organizationId, id: { in: selectedIds } },
      });
      if (validStores !== selectedIds.length)
        throw new AppError("storeAccessDenied", "FORBIDDEN", 403);

      const before = readConfiguration(await loadLinks(tx, organizationId), sourceStoreId);
      if (!sameOrder(before.outgoingTargetIds, expectedTargetIds)) {
        throw new AppError("warehousePriceLinksStale", "CONFLICT", 409);
      }
      const unavailable = new Set(before.unavailableTargetIds);
      if (
        (before.incomingSource && targetStoreIds.length) ||
        targetStoreIds.some((id) => unavailable.has(id))
      ) {
        throw new AppError("warehousePriceLinkConflict", "CONFLICT", 409);
      }
      if (sameOrder(before.outgoingTargetIds, targetStoreIds)) return before;

      const current = new Set(before.outgoingTargetIds);
      const desired = new Set(targetStoreIds);
      const removed = before.outgoingTargetIds.filter((id) => !desired.has(id));
      const added = targetStoreIds.filter((id) => !current.has(id));
      if (removed.length)
        await tx.warehousePriceLink.deleteMany({
          where: { organizationId, sourceStoreId, targetStoreId: { in: removed } },
        });
      if (added.length)
        await tx.warehousePriceLink.createMany({
          data: added.map((targetStoreId) => ({ organizationId, sourceStoreId, targetStoreId })),
        });
      await writeAuditLog(tx, {
        organizationId,
        actorId,
        requestId,
        action: "WAREHOUSE_PRICE_LINKS_CONFIGURE",
        entity: "Store",
        entityId: sourceStoreId,
        before: { targetStoreIds: before.outgoingTargetIds },
        after: { targetStoreIds },
      });
      return readConfiguration(await loadLinks(tx, organizationId), sourceStoreId);
    },
    { isolationLevel: "ReadCommitted" },
  );
}
