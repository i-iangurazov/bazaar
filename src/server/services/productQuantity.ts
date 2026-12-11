import type { Prisma } from "@prisma/client";
import { isValidQuantity } from "@/lib/quantity";
import { AppError } from "./errors";

const assertQuantityValue = (quantity: number, precision: number, allowZero: boolean) => {
  if ((allowZero ? quantity < 0 : quantity <= 0) || !isValidQuantity(quantity, precision))
    throw new AppError(
      precision === 0 ? "wholeQuantityRequired" : "invalidQuantity",
      "BAD_REQUEST",
      400,
    );
};

export async function assertProductQuantity(
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
  quantity: number,
  allowZero = false,
) {
  const product = await tx.product.findFirst({
    where: { id: productId, organizationId, isDeleted: false },
    select: { baseUnit: { select: { quantityPrecision: true } } },
  });
  if (!product) throw new AppError("productNotFound", "NOT_FOUND", 404);
  assertQuantityValue(quantity, product.baseUnit.quantityPrecision, allowZero);
}

/**
 * Validates a quantity for a line that already belongs to a saved document.
 * The unit precision remains authoritative even after the product was archived
 * or removed from the store assortment, because editing such a historical
 * line must not invent a less strict unit.
 */
export async function assertExistingLineQuantity(
  tx: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
  quantity: number,
) {
  const product = await tx.product.findFirst({
    where: { id: productId, organizationId },
    select: { baseUnit: { select: { quantityPrecision: true } } },
  });
  if (!product) throw new AppError("productNotFound", "NOT_FOUND", 404);
  assertQuantityValue(quantity, product.baseUnit.quantityPrecision, false);
}
