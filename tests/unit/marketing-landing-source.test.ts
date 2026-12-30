import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("Bazaar Retail OS marketing landing", () => {
  it("uses isolated marketing components and clearly labelled product illustrations", async () => {
    const page = await readSource("src/app/page.tsx");
    const landing = await readSource("src/components/marketing/MarketingLanding.tsx");
    const preview = await readSource("src/components/marketing/LandingDemo.tsx");

    expect(page).toContain("@/components/marketing/MarketingLanding");
    expect(page).not.toContain("@/components/ui/");
    expect(landing).toContain('from "next/image"');
    expect(landing).toContain("<LandingDemo");
    expect(preview).toContain("demo()");
    expect(preview).toContain('role="img"');
    expect(preview).toContain("aria-label=");
    expect(preview).not.toContain("fetch(");
    expect(preview).not.toContain("/api/");
    expect(preview).not.toContain("marketingCaptures");
    expect(landing).not.toContain("app.bazaar.kg");
    expect(preview).not.toContain("app.bazaar.kg");
    expect(landing).not.toContain("data:image");
  });

  it("keeps the product story, pricing, SEO and trust copy explicit and crawlable", async () => {
    const page = await readSource("src/app/page.tsx");
    const landing = await readSource("src/components/marketing/MarketingLanding.tsx");
    const robots = await readSource("src/app/robots.ts");
    const sitemap = (await import("@/app/sitemap")).default();

    expect(page).toContain("metadataBase");
    expect(page).toContain("openGraph");
    expect(page).toContain("twitter");
    expect(page).toContain("canonical");
    expect(robots).toContain('sitemap: "https://www.bazaar.kg/sitemap.xml"');
    expect(robots).toContain('"/api/"');
    expect(robots).toContain('"/dashboard"');
    expect(sitemap).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://www.bazaar.kg/" }),
      expect.objectContaining({ url: "https://www.bazaar.kg/signup" }),
    ]));
    expect(landing).toContain("getMarketingStructuredData");
    expect(landing).toContain("getPlanCatalogEntries()");
    expect(landing).toContain("price: String(plan.monthlyPriceKgs)");
  });

  it("limits hydration and provides keyboard and reduced-motion behavior", async () => {
    const showcase = await readSource("src/components/marketing/FeatureShowcase.tsx");
    const motion = await readSource("src/components/marketing/MarketingMotion.tsx");
    const styles = await readSource("src/components/marketing/marketing.module.css");

    expect(showcase).toContain('role="tablist"');
    expect(showcase).toContain('role="tab"');
    expect(showcase).toContain('role="tabpanel"');
    expect(showcase).toContain('event.key === "ArrowRight"');
    expect(motion).toContain("IntersectionObserver");
    expect(motion).toContain("prefers-reduced-motion: reduce");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("provides usable onboarding, FAQ and structured channel information instead of placeholder testimonials", async () => {
    const landing = await readSource("src/components/marketing/MarketingLanding.tsx");
    const styles = await readSource("src/components/marketing/marketing.module.css");

    expect(landing).toContain('id="getting-started"');
    expect(landing).toContain('id="faq"');
    expect(landing).toContain("<summary>");
    expect(landing).not.toContain("copy.proof");
    expect(landing).toContain('getTranslations("integrations")');
    expect(landing).not.toContain("loadPublicSellerLegalName");
    expect(landing).toContain("<InstallBazaar");
    expect(styles).toContain("container-type: inline-size");
    expect(styles).not.toContain(".flowLines");
    expect(styles).not.toContain(".integrationNode");
  });
});
