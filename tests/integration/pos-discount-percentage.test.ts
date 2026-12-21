import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/prisma";
import { createTestCaller } from "../helpers/context";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

describeDb("POS receipt percentage discounts", () => {
  beforeEach(resetDatabase);

  it("calculates percentages from the committed subtotal and rejects stale checkout totals", async () => {
    const fixture = await seedBase({ plan: "BUSINESS" });
    await prisma.product.update({
      where: { id: fixture.product.id },
      data: { basePriceKgs: 550 },
    });
    const register = await prisma.posRegister.create({
      data: {
        organizationId: fixture.org.id,
        storeId: fixture.store.id,
        name: "Percentage discount QA",
        code: "DISCOUNT",
      },
    });
    const caller = createTestCaller({
      ...fixture.cashierUser,
      organizationId: fixture.org.id,
    });
    await caller.pos.shifts.open({
      registerId: register.id,
      openingCashKgs: 0,
      idempotencyKey: "discount-qa-open",
    });
    const sale = await caller.pos.sales.createDraft({ registerId: register.id });
    const line = await caller.pos.sales.addLine({ saleId: sale.id, productId: fixture.product.id, qty: 1 });
    await expect(caller.pos.sales.updateDiscount({
      saleId: sale.id,
      discountPercentage: 10,
      expectedSubtotalKgs: 5500,
    })).rejects.toThrow("posDraftStale");
    expect(await caller.pos.sales.get({ saleId: sale.id })).toMatchObject({
      subtotalKgs: 550, discountKgs: 0, totalKgs: 550,
    });
    await caller.pos.sales.updateLine({ lineId: line.id, qty: 10 });
    expect(await caller.pos.sales.updateDiscount({
      saleId: sale.id,
      discountPercentage: 10,
      expectedSubtotalKgs: 5500,
    })).toMatchObject({ subtotalKgs: 5500, discountKgs: 550, totalKgs: 4950 });
    expect(await caller.pos.sales.updateDiscount({
      saleId: sale.id,
      discountPercentage: 20,
      expectedSubtotalKgs: 5500,
    })).toMatchObject({ subtotalKgs: 5500, discountKgs: 1100, totalKgs: 4400 });
    await expect(caller.pos.sales.updateDiscount({
      saleId: sale.id,
      discountKgs: 50,
      discountPercentage: 5,
    })).rejects.toThrow();
    expect(await caller.pos.sales.updateDiscount({
      saleId: sale.id,
      discountKgs: 50,
    })).toMatchObject({ subtotalKgs: 5500, discountKgs: 50, totalKgs: 5450 });
  });
});
