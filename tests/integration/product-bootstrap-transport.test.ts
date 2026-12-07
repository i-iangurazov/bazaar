import { encode } from "next-auth/jwt";
import { describe, expect, it } from "vitest";

import { GET as readCatalog } from "@/app/api/trpc/products.bootstrap/route";
import { GET as readApp } from "@/app/api/trpc/[trpc]/route";
import { prisma } from "@/server/db/prisma";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const describeDb = shouldRunDbTests ? describe : describe.skip;

function catalogRequest(storeId: string, options: { token?: string; includeContext?: boolean } = {}) {
  const url = new URL("http://localhost/api/trpc/products.bootstrap");
  url.searchParams.set("input", JSON.stringify({
    json: { storeId, includeContext: options.includeContext, includeContextDetails: false },
  }));
  return new Request(url, options.token ? {
    headers: { cookie: `next-auth.session-token=${options.token}` },
  } : undefined);
}

describeDb("products bootstrap HTTP route", () => {
  it("reuses the app procedure and current session checks for the single catalog request", async () => {
    await resetDatabase();
    const fixture = await seedBase({ plan: "ENTERPRISE" });
    const token = await encode({
      secret: process.env.NEXTAUTH_SECRET!,
      token: { sub: fixture.cashierUser.id, sessionVersion: fixture.cashierUser.sessionVersion },
    });
    expect((await readCatalog(catalogRequest(fixture.store.id))).status).toBe(401);

    const options = { token, includeContext: false };
    const catalog = await readCatalog(catalogRequest(fixture.store.id, options));
    const existing = await readApp(catalogRequest(fixture.store.id, options));
    expect(catalog.status).toBe(200);
    expect(catalog.headers.get("x-request-id")).toBeTruthy();
    const result = await catalog.json();
    expect(result).toEqual(await existing.json());
    expect(result.result.data.json.list.items.map(({ id }: { id: string }) => id)).toEqual([fixture.product.id]);

    const otherOrganization = await prisma.organization.create({ data: { name: "Other test organization" } });
    const otherStore = await prisma.store.create({ data: { organizationId: otherOrganization.id, name: "Other test store", code: "OTHER" } });
    expect((await readCatalog(catalogRequest(otherStore.id, options))).status).toBe(403);
    await prisma.user.update({ where: { id: fixture.cashierUser.id }, data: { sessionVersion: { increment: 1 } } });
    expect((await readCatalog(catalogRequest(fixture.store.id, options))).status).toBe(401);
  });
});
