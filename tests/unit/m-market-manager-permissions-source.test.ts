import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("m-market manager product tools source", () => {
  it("allows managers to run product autofill and category bulk tools", async () => {
    const routerSource = await readSource("src/server/trpc/routers/mMarket.ts");
    const pageSource = await readSource("src/app/(app)/operations/integrations/m-market/page.tsx");

    const drafts = await readSource("src/server/trpc/routers/mMarketDrafts.ts");
    expect(drafts).toContain("managerProcedure.use");
    expect(drafts).toContain('assertCommercePermission(ctx.user, "manageProducts")');
    expect(drafts).toContain("fill: scoped");
    expect(drafts).toContain("matchCategories: scoped");
    expect(routerSource).not.toMatch(
      /bulkGenerateDescriptions|bulkAutofillSpecs|startDescriptionGenerationJob|assignMissingCategory|bulkCreateBaseTemplates/,
    );
    expect(pageSource).toContain('const canView = role === "ADMIN" || role === "MANAGER";');
  });
});
