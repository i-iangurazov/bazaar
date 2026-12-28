import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";
import { POST } from "@/app/api/products/export-images/batch/route";

const { auth, read } = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn() }));
vi.mock("@/server/auth/token", () => ({ getServerAuthToken: auth }));
vi.mock("@/server/services/productImageFetch", () => ({ readLocalProductImage: read }));
const post = (body: object) =>
  POST(
    new Request("http://localhost/api/products/export-images/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describe.runIf(shouldRunDbTests)("photo batches and store access", () => {
  beforeEach(resetDatabase);
  it("limits the manifest to store membership and rechecks it before fetching images", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const { id: storeId } = f.store;
    auth.mockResolvedValue({ sub: f.managerUser.id, organizationId: f.org.id, role: "MANAGER" });
    const photoUrl = "/uploads/qa/photo.jpg";
    await prisma.product.update({ where: { id: f.product.id }, data: { photoUrl } });
    await prisma.product.create({
      data: {
        name: "Other",
        sku: "OTHER",
        organizationId: f.org.id,
        unit: f.baseUnit.code,
        baseUnitId: f.baseUnit.id,
        photoUrl,
      },
    });
    const manifest = await post({ storeId });
    expect(manifest.status).toBe(200);
    const { products } = (await manifest.json()) as { products: { id: string; version: string }[] };
    expect(products).toEqual([
      { id: f.product.id, name: f.product.name, count: 1, version: expect.any(String) },
    ]);
    read.mockResolvedValue({ buffer: Buffer.from("local test") });
    const body = {
      storeId,
      items: [{ id: f.product.id, version: products[0]!.version, index: 0, ordinal: 1 }],
    };
    expect((await post(body)).status).toBe(200);
    await prisma.userStoreAccess.deleteMany({ where: { userId: f.managerUser.id, storeId } });
    expect((await post(body)).status).toBe(403);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
