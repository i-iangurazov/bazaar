import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readSource = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("catalog font loading", () => {
  it("serves the base fonts locally and scopes optional families to catalog routes", () => {
    const fontSource = readSource("src/lib/catalogFonts.ts");
    const rootLayout = readSource("src/app/layout.tsx");
    const baseStyles = readSource("src/app/globals.css");
    const publicCatalogLayout = readSource("src/app/c/[slug]/layout.tsx");
    const settingsLayout = readSource(
      "src/app/(app)/operations/integrations/bazaar-catalog/layout.tsx",
    );

    expect(rootLayout).not.toContain("fonts.googleapis.com");
    expect(rootLayout).not.toContain("bazaarCatalogFontStylesheetHref");
    expect(baseStyles).toContain("/fonts/jost/Jost-cyrillic.woff2");
    expect(baseStyles).toContain("/fonts/jost/Jost-latin-ext.woff2");
    expect(baseStyles).toContain("/fonts/jost/Jost-latin.woff2");
    expect(fontSource).toContain("family=Montserrat");
    expect(publicCatalogLayout).toContain("bazaarCatalogFontStylesheetHref");
    expect(settingsLayout).toContain("bazaarCatalogFontStylesheetHref");
  });
});
