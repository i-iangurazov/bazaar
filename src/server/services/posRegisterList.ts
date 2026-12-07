import { RegisterShiftStatus } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { resolveAccessibleStoreIds, type StoreAccessUser } from "@/server/services/storeAccess";

export type PosRegisterStatusFilter = "active" | "inactive" | "all";

export const listPosRegisters = async (input: {
  organizationId: string;
  storeId?: string;
  status?: PosRegisterStatusFilter;
  user?: StoreAccessUser;
}) => {
  const status = input.status ?? "active";
  const accessibleStoreIds = input.user
    ? await resolveAccessibleStoreIds(prisma, input.user)
    : null;
  if (accessibleStoreIds && !accessibleStoreIds.length) {
    return [];
  }
  if (input.storeId && accessibleStoreIds && !accessibleStoreIds.includes(input.storeId)) {
    throw new AppError("storeAccessDenied", "FORBIDDEN", 403);
  }
  const registers = await prisma.posRegister.findMany({
    where: {
      organizationId: input.organizationId,
      ...(status === "active"
        ? { isActive: true }
        : status === "inactive"
          ? { isActive: false }
          : {}),
      ...(input.storeId
        ? { storeId: input.storeId }
        : accessibleStoreIds
          ? { storeId: { in: accessibleStoreIds } }
          : {}),
    },
    include: {
      store: {
        select: {
          id: true,
          name: true,
          code: true,
          allowNegativeStock: true,
          currencyCode: true,
          currencyRateKgsPerUnit: true,
          enableSku: true,
          enableBarcode: true,
          enableSimilarProductCheck: true,
          complianceProfile: {
            select: {
              enableMarking: true,
              markingMode: true,
            },
          },
        },
      },
      shifts: {
        orderBy: { openedAt: "desc" },
        take: 1,
        select: {
          id: true,
          status: true,
          openedAt: true,
          closedAt: true,
          openedBy: { select: { id: true, name: true } },
          closedBy: { select: { id: true, name: true } },
        },
      },
      sales: {
        where: { isPosSale: true },
        orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
        take: 1,
        select: {
          id: true,
          number: true,
          status: true,
          createdAt: true,
          completedAt: true,
        },
      },
      saleReturns: {
        orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
        take: 1,
        select: {
          id: true,
          number: true,
          status: true,
          createdAt: true,
          completedAt: true,
        },
      },
      _count: {
        select: {
          shifts: true,
          sales: true,
          saleReturns: true,
        },
      },
    },
    orderBy: [{ store: { name: "asc" } }, { code: "asc" }],
  });

  return registers.map((register) => ({
    ...register,
    openShift: register.shifts[0]?.status === RegisterShiftStatus.OPEN ? register.shifts[0] : null,
    latestShift: register.shifts[0] ?? null,
    latestSale: register.sales[0] ?? null,
    latestSaleReturn: register.saleReturns[0] ?? null,
    lastActivityAt:
      [
        register.shifts[0]?.closedAt,
        register.shifts[0]?.openedAt,
        register.sales[0]?.completedAt,
        register.sales[0]?.createdAt,
        register.saleReturns[0]?.completedAt,
        register.saleReturns[0]?.createdAt,
      ]
        .filter((value): value is Date => Boolean(value))
        .sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
    historyCounts: {
      shifts: register._count.shifts,
      sales: register._count.sales,
      saleReturns: register._count.saleReturns,
    },
    hasHistory:
      register._count.shifts > 0 || register._count.sales > 0 || register._count.saleReturns > 0,
    canDelete:
      register._count.shifts === 0 &&
      register._count.sales === 0 &&
      register._count.saleReturns === 0,
    shifts: undefined,
    sales: undefined,
    saleReturns: undefined,
    _count: undefined,
  }));
};
