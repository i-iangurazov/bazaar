import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { assertOnlyHiddenNativeSelects, verifyNativeSelectGuard } from "./native-select-guard.mjs";

verifyNativeSelectGuard();

const base = process.env.QA_BASE_URL ?? "http://localhost:3120";
assert(["http://localhost:3120", "http://localhost:3124", "http://localhost:3137", "https://www.bazaar.kg"].includes(base));
const production = base.startsWith("https:");
const sha = process.env.QA_EXPECTED_SHA;
if (production) assert(sha && /^[a-f0-9]{40}$/.test(sha), "Production requires QA_EXPECTED_SHA");
const output =
  process.env.QA_ARTIFACT_DIR ??
  `artifacts/bazaar-landing-restoration/${production ? "production" : "local"}`;
const copies = Object.fromEntries(
  await Promise.all(
    ["ru", "kg", "en"].map(async (locale) => [
      locale,
      JSON.parse(await readFile(`src/content/marketing/${locale}.json`, "utf8")),
    ]),
  ),
);
const htmlLocales = { ru: "ru", kg: "ky-KG", en: "en-US" };
const homePaths = { ru: "/", kg: "/kg", en: "/en" };
await mkdir(output, { recursive: true });
const report = {
  base,
  expectedSha: sha,
  baseline: "5c62c41979cd612b1097da1413db83f0cd3ad764",
  checks: [],
  errors: [],
  status: "running",
};
const record = (name) => {
  report.checks.push(name);
  console.log(`PASS ${name}`);
};
async function version() {
  if (!production) return;
  const response = await fetch(`${base}/api/version`, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sha, sha);
}
await version();
const browser = await chromium.launch({
  headless: true,
  ...(process.env.QA_BROWSER_CHANNEL ? { channel: process.env.QA_BROWSER_CHANNEL } : {}),
});
async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}
async function noOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert(
    dimensions.scroll <= dimensions.width + 1,
    `${label}: horizontal overflow ${JSON.stringify(dimensions)}`,
  );
}
function footerLanguageLinks(page) {
  return page.locator("footer").getByRole("group").filter({
    has: page.getByRole("link", { name: "RU", exact: true }),
  });
}
async function verifyPricingPresentation(page, label, locale) {
  assert.equal(await page.locator('#pricing [data-store-expansion]').count(), 3);
  assert((await page.locator('#pricing [data-plan="BUSINESS"] [data-store-expansion]').innerText()).includes('5'));
  assert((await page.locator('#pricing [data-plan="ENTERPRISE"] [data-store-expansion]').innerText()).includes('15'));
  assert.equal(await page.locator('#pricing [data-subscription-addons] [data-addon]').count(), 2);
  assert.equal(await page.locator('#pricing a[href="/billing#subscription-addons"]').count(), 1);
  // Query and measure in one document snapshot. Hydration can detach the SSR
  // Radix mirror between locator resolution and evaluation, yielding empty CSS.
  const nativeSelects = await page.evaluate(() => [...document.querySelectorAll('footer select')].map(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      tagName: el.tagName,
      ariaHidden: el.getAttribute('aria-hidden'),
      tabIndex: el.tabIndex,
      active: el === document.activeElement,
      position: style.position,
      width: style.width,
      height: style.height,
      rectWidth: rect.width,
      rectHeight: rect.height,
      borderWidth: style.borderWidth,
      padding: style.padding,
      margin: style.margin,
      overflow: style.overflow,
      clip: style.clip,
      whiteSpace: style.whiteSpace,
    };
  }));
  assertOnlyHiddenNativeSelects(nativeSelects, label);
  const languages = footerLanguageLinks(page);
  assert.equal(await languages.count(), 1, "Exactly one accessible language group");
  assert.equal(await languages.getByRole("link").count(), 3);
  for (const [language, home] of Object.entries(homePaths)) {
    const link = languages.getByRole("link", { name: language.toUpperCase(), exact: true });
    assert(await link.isVisible());
    assert.equal(await link.evaluate((el) => el.tabIndex), 0, "Language link is keyboard focusable");
    assert.equal(await link.getAttribute("href"), language === "ru" && locale !== "ru" ? "/ru" : home);
    assert.equal(await link.getAttribute("aria-current"), language === locale ? "page" : null);
  }
  const contrast = await page.locator('#analytics h2').evaluate(heading => {
    const luminance = color => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => v / 255);
      const linear = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    const text = luminance(getComputedStyle(heading).color);
    const background = luminance(getComputedStyle(heading.closest('section')).backgroundColor);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  });
  assert(contrast >= 4.5, `${label}: unreadable analytics heading, contrast ${contrast}`);
}
async function contextFor(locale, width, theme = "dark") {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    hasTouch: width < 1000,
    locale: locale === "kg" ? "ky-KG" : locale,
    reducedMotion: "reduce",
  });
  await context.addCookies([
    { name: "NEXT_LOCALE", value: locale, url: base },
    { name: "theme", value: theme, url: base },
  ]);
  // Anonymous GETs only. Locale is a browser preference; no accounts or business records are created.
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin !== base &&
      !["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)
    )
      return route.abort();
    if (!["GET", "HEAD"].includes(request.method()) && url.pathname !== "/api/locale")
      return route.abort();
    return route.continue();
  });
  return context;
}
async function verifyMenu(page, label, scroll, nav = copies.ru.nav) {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), scroll);
  const previous = await page.evaluate(() => scrollY);
  await page.getByRole("button", { name: nav.open, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: nav.mobile, exact: true });
  await dialog.waitFor();
  const panel = page.locator("#marketing-mobile-navigation");
  // Regression: before restoration fix, the filtered header shrinks this panel to 56 px.
  const surface = await panel.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const header = document.querySelector("header").getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      viewport: innerHeight,
      headerBottom: header.bottom,
      background: getComputedStyle(el).backgroundColor,
      nestedInHeader: !!el.closest("header"),
    };
  });
  assert(/^rgb\([^)]+\)$/.test(surface.background), "The menu panel must be fully opaque");
  assert.equal(surface.nestedInHeader, false, "A filtered header must not contain the fixed panel");
  assert(Math.abs(surface.top - surface.headerBottom) <= 1);
  assert(
    Math.abs(surface.bottom - surface.viewport) <= 1 && surface.height > 500,
    JSON.stringify(surface),
  );
  assert.equal(
    await page.locator("header").evaluate((el) => getComputedStyle(el).backgroundColor),
    surface.background,
  );
  assert.equal(await page.evaluate(() => document.body.style.position), "fixed");
  await page.screenshot({ path: `${output}/${label}-menu-${scroll ? "scrolled" : "top"}.png` });
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press(i < 12 ? "Tab" : "Shift+Tab");
    assert(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
      "Focus stays in navigation",
    );
  }
  await page.mouse.wheel(0, 700);
  // Playwright sends wheel input without waiting for the browser to process it.
  await page.waitForTimeout(350);
  assert.equal(
    await page.evaluate(() => Number.parseFloat(document.body.style.top)),
    -previous || 0,
  );
  assert(
    await page.locator("#platform").evaluate((el) => el.inert),
    "Background is not interactive",
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(
    Math.abs((await page.evaluate(() => scrollY)) - previous) < 2,
    `${label} scroll ${scroll}: expected ${previous}, received ${await page.evaluate(() => scrollY)}`,
  );
  assert.equal(await page.evaluate(() => document.body.style.position), "");
  assert.equal(await page.locator("#platform").evaluate((el) => el.inert), false);
  assert(
    await page
      .getByRole("button", { name: nav.open, exact: true })
      .evaluate((el) => el === document.activeElement),
  );
  await page.getByRole("button", { name: nav.open, exact: true }).click();
  await page.getByRole("button", { name: nav.close, exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  assert(
    Math.abs((await page.evaluate(() => scrollY)) - previous) < 2,
    `${label} scroll ${scroll}: expected ${previous}, received ${await page.evaluate(() => scrollY)}`,
  );
}
try {
  for (const locale of ["ru", "kg", "en"])
    for (const width of [360, 390, 768, 1440]) {
      const label = `${locale}-${width}`;
      const copy = copies[locale];
      const context = await contextFor(locale, width);
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      page.on("pageerror", (error) => report.errors.push(`${label}: ${error.message}`));
      assert.equal(
        (await page.goto(base, { timeout: 90_000, waitUntil: "networkidle" })).status(),
        200,
      );
      await settle(page);
      // The current Espresso landing localizes the story and follows the user's theme.
      assert.equal(await page.title(), copy.meta.title);
      assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales[locale]);
      assert.equal(await page.locator("h1").count(), 1);
      assert.equal((await page.locator("h1").innerText()).replace(/\s+/g, " "), copy.hero.title);
      assert.equal(
        await page.locator("html").evaluate((el) => el.classList.contains("dark")),
        true,
      );
      assert.equal(
        new URL(await page.locator('link[rel="canonical"]').getAttribute("href")).href,
        `https://www.bazaar.kg${homePaths[locale]}`,
      );
      await noOverflow(page, label);
      await verifyPricingPresentation(page, label, locale);
      // Visit each visible capture and await its actual load/decode. A fast timed scroll can
      // skip native lazy-image activation on a busy CI runner, even after networkidle.
      for (const picture of await page.locator("main img").all()) {
        if (!(await picture.evaluate((img) => img.getClientRects().length > 0))) continue;
        // Scroll only the page. scrollIntoView can also pan overflow-hidden product frames.
        await picture.evaluate((img) =>
          window.scrollTo({
            top: scrollY + img.getBoundingClientRect().top - innerHeight / 3,
            behavior: "instant",
          }),
        );
        const element = await picture.elementHandle();
        assert(element);
        try {
          await page.waitForFunction((img) => img.complete && img.naturalWidth > 0, element);
          await picture.evaluate((img) => img.decode());
        } finally {
          await element.dispose();
        }
      }
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForFunction(
        () =>
          scrollY === 0 &&
          getComputedStyle(document.querySelector("header")).backdropFilter === "none",
      );
      await settle(page);
      assert.equal(
        await page
          .getByRole("tablist")
          .locator("..")
          .evaluate((el) => el.scrollLeft),
        0,
        "Screenshot traversal must not pan the product demonstration",
      );
      await page.screenshot({ path: `${output}/${label}-hero.png` });
      await page.screenshot({ path: `${output}/${label}-full.png`, fullPage: true });
      assert(
        await page
          .locator("main img")
          .evaluateAll((images) =>
            images
              .filter((img) => img.getClientRects().length > 0)
              .every((img) => img.complete && img.naturalWidth > 0),
          ),
        "Brand images load",
      );
      const structuredDocument = JSON.parse(
        await page.locator('script[type="application/ld+json"]').textContent(),
      );
      assert.equal(structuredDocument["@context"], "https://schema.org");
      assert(Array.isArray(structuredDocument["@graph"]), "Linked public identity graph is present");
      const structured = structuredDocument["@graph"].find(
        (node) => node["@type"] === "SoftwareApplication",
      );
      const website = structuredDocument["@graph"].find((node) => node["@type"] === "WebSite");
      const organization = structuredDocument["@graph"].find(
        (node) => node["@type"] === "Organization",
      );
      assert(structured && website && organization, "Application, website and publisher are present");
      assert.equal(structured.name, "BAZAAR");
      assert.equal(website.name, "BAZAAR");
      assert.equal(organization.name, "BAZAAR");
      assert(website.alternateName.includes("Базар"));
      assert.equal(structured.publisher["@id"], organization["@id"]);
      assert.equal(website.publisher["@id"], organization["@id"]);
      assert.deepEqual(
        structured.offers.map((offer) => offer.price),
        // Approved public catalog 2026-11; existing contracts retain their own prices.
        ["2000", "3500", "5500"],
      );
      const prices = await page.locator("#pricing article").allTextContents();
      const priceFormatter = new Intl.NumberFormat(locale === "kg" ? "ky-KG" : locale, {
        maximumFractionDigits: 2,
      });
      structured.offers.forEach((offer, i) => {
        const expected = priceFormatter.format(Number(offer.price));
        assert(prices[i].includes(expected), `${label}: localized price ${expected}`);
      });
      assert((await page.locator('a[href="/signup"]').count()) >= 5);
      for (const href of await page
        .locator('a[href^="#"]')
        .evaluateAll((links) => links.map((link) => link.getAttribute("href")))) {
        assert.equal(await page.locator(href).count(), 1, `Existing anchor ${href}`);
      }
      if (width < 1000) {
        await verifyMenu(page, label, 0, copy.nav);
        await verifyMenu(page, label, 700, copy.nav);
        for (const anchor of ["platform", "pos", "commerce", "pricing"]) {
          await page.getByRole("button", { name: copy.nav.open, exact: true }).click();
          await page.locator(`#marketing-mobile-navigation a[href="#${anchor}"]`).click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          assert.equal(new URL(page.url()).hash, `#${anchor}`);
          assert.equal(await page.evaluate(() => document.body.style.position), "");
          const top = await page
            .locator(`#${anchor}`)
            .evaluate((el) => el.getBoundingClientRect().top);
          assert(top >= 68 && top <= 90, `Anchor is below the fixed header: ${top}`);
          assert(await page.locator(`#${anchor}`).evaluate((el) => el === document.activeElement));
        }
      } else {
        await page.locator('header a[href="#pricing"]').click();
        assert.equal(new URL(page.url()).hash, "#pricing");
        assert(await page.locator("#pricing h2").isVisible());
      }
      assert.equal(await page.getByRole("tab").count(), 6);
      await page.getByRole("tab").first().focus();
      for (let i = 1; i <= 6; i++) {
        await page.keyboard.press("ArrowRight");
        assert.equal(
          await page
            .getByRole("tab")
            .nth(i % 6)
            .getAttribute("aria-selected"),
          "true",
        );
        assert.equal(await page.getByRole("tabpanel").count(), 1);
      }
      await page.keyboard.press("ArrowLeft");
      assert.equal(await page.getByRole("tab").last().getAttribute("aria-selected"), "true");
      const demo = page.locator('[data-marketing-preview="overview"]').first();
      assert.equal(await demo.getAttribute("role"), "img");
      assert((await demo.getAttribute("aria-label")).includes(copy.preview.label));
      assert((await demo.innerText()).includes(copy.preview.demo));
      assert.equal(await page.locator('a[href*="app.bazaar.kg"]').count(), 0);
      assert.equal(await page.locator("#getting-started ol > li").count(), 3);
      const questions = page.locator("#faq details");
      assert.equal(await questions.count(), copy.faq.items.length);
      for (let index = 0; index < copy.faq.items.length; index++) {
        const question = questions.nth(index);
        await question.locator("summary").focus();
        await page.keyboard.press("Enter");
        assert.equal(await question.getAttribute("open"), "");
        assert.equal(
          (await question.locator("p").innerText()).trim(),
          copy.faq.items[index].answer,
        );
        await page.keyboard.press("Enter");
        assert.equal(await question.getAttribute("open"), null);
      }
      const comparison = page.locator("#pricing details");
      await comparison.locator("summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await comparison.getAttribute("open"), "");
      await page.keyboard.press("Enter");
      assert.equal(await comparison.getAttribute("open"), null);
      if (width === 1440 || width === 390) {
        const nextLocale = locale === "en" ? "kg" : "en";
        for (const language of [nextLocale, locale]) {
          const destination = new URL(page.url());
          destination.pathname = homePaths[language];
          await Promise.all([
            page.waitForURL((url) => url.href === destination.href, { waitUntil: "networkidle" }),
            footerLanguageLinks(page).getByRole("link", { name: language.toUpperCase(), exact: true }).click(),
          ]);
          await settle(page);
          await page.waitForFunction(expected => document.documentElement.lang === expected, htmlLocales[language]);
        }
        if (width === 390) {
          await page.getByRole("button", { name: copy.nav.open, exact: true }).click();
          await page.locator('#marketing-mobile-navigation a[href="/signup"]').click();
        } else await page.locator('main a[href="/signup"]').first().click();
        await page.waitForURL("**/signup");
        await settle(page);
        assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales[locale]);
        await page.locator("input").first().waitFor();
        assert((await page.locator("input").count()) > 0);
        const preferred = page.locator("#signup-preferred-locale");
        if (await preferred.count())
          assert.equal((await preferred.innerText()).trim(), locale.toUpperCase());
        assert.equal(await page.evaluate(() => document.body.style.position), "");
        await page.goto(base, { waitUntil: "networkidle" });
        if (width === 390) {
          await page.getByRole("button", { name: copy.nav.open, exact: true }).click();
          await page.locator('#marketing-mobile-navigation a[href="/login"]').click();
        } else await page.locator('header a[href="/login"]').click();
        await page.waitForURL("**/login");
        await settle(page);
        assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales[locale]);
        await page.locator('input[type="password"]').waitFor();
        assert((await page.locator('input[type="password"]').count()) > 0);
        for (const next of ["en", "kg", "ru"]) {
          await page
            .getByRole("button")
            .filter({ hasText: new RegExp(`^${next.toUpperCase()}$`) })
            .click();
          await page.waitForFunction(
            (expected) => document.documentElement.lang === expected,
            htmlLocales[next],
          );
        }
        record(
          `${label}: actual signup/login CTA and RU → EN → KG → RU auth language switching; no forms submitted`,
        );
      }
      record(
        `${label}: localized demo illustrations, three onboarding steps, six FAQ answers, prices/SEO, menu, anchors, six tabs and comparison`,
      );
      await context.close();
    }
  for (const theme of ["light", "dark"]) {
    const context = await contextFor("ru", 390, theme);
    const page = await context.newPage();
    page.on("pageerror", (error) => report.errors.push(`theme-${theme}: ${error.message}`));
    await page.goto(base, { waitUntil: "networkidle" });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await verifyPricingPresentation(page, `${theme}-${width}`, "ru");
      await page.locator('#analytics').screenshot({ path: `${output}/analytics-${theme}-${width}.png` });
      await page.locator('#pricing').screenshot({ path: `${output}/pricing-${theme}-${width}.png`,
        style: 'header { visibility: hidden !important; }' });
      await page.locator('footer').screenshot({ path: `${output}/footer-${theme}-${width}.png` });
    }
    await page.setViewportSize({ width: 390, height: 900 });
    assert.equal(
      await page.locator("html").evaluate((el) => el.classList.contains("dark")),
      theme === "dark",
    );
    await verifyMenu(page, `theme-${theme}`, 700);
    for (const width of [899, 900, 999, 1000, 1199, 1200]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page, `boundary-${width}`);
      if (width < 1000) {
        await page.getByRole("button", { name: "Открыть меню", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        // Regression for JS's former 900 px breakpoint vs CSS's 1000 px breakpoint.
        await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
        assert.equal(await page.getByRole("dialog").count(), 1);
        await page.keyboard.press("Escape");
      } else
        assert.equal(
          await page.getByRole("button", { name: "Открыть меню", exact: true }).isVisible(),
          false,
        );
    }
    await page.setViewportSize({ width: 390, height: 360 });
    await page.getByRole("button", { name: "Открыть меню", exact: true }).click();
    const signup = page.locator('#marketing-mobile-navigation a[href="/signup"]');
    await signup.scrollIntoViewIfNeeded();
    const box = await signup.boundingBox();
    assert(box.y >= 68 && box.y + box.height <= 360);
    await page.screenshot({ path: `${output}/short-menu-${theme}.png` });
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.body.style.position), "");
    record(
      `${theme}: original theme isolation, 899/900/999/1000/1199/1200 px, short menu scroll and resize cleanup`,
    );
    await context.close();
  }
  const context = await browser.newContext({
    javaScriptEnabled: false,
    locale: "ru-RU",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(base);
  assert((await page.locator("h1").innerText()).includes("Весь ваш магазин."));
  assert((await page.locator("#pricing").innerText()).includes("Новичок"));
  await context.addCookies([{ name: "NEXT_LOCALE", value: "en", url: base }]);
  await footerLanguageLinks(page).getByRole("link", { name: "EN", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, "/en");
  assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales.en);
  await footerLanguageLinks(page).getByRole("link", { name: "RU", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, "/ru");
  assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales.ru);
  await context.close();
  record("Product story, pricing and public language navigation work without JavaScript");
  await version();
  assert.deepEqual(report.errors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
  console.error(report.error);
  const failedPage = browser.contexts().flatMap((context) => context.pages())
    .filter((page) => !page.isClosed()).at(-1);
  if (failedPage) {
    report.failure = { url: failedPage.url() };
    try {
      report.failure.navigation = await failedPage.locator('header button[aria-expanded]')
        .evaluateAll((buttons) => buttons.map((button) => ({
          label: button.getAttribute("aria-label"),
          expanded: button.getAttribute("aria-expanded"),
          controls: button.getAttribute("aria-controls"),
        })));
      report.failure.htmlLang = await failedPage.locator("html").getAttribute("lang");
      report.failure.screenshot = `${output}/failure.png`;
      await failedPage.screenshot({ path: report.failure.screenshot, fullPage: true, timeout: 10_000 });
    } catch (artifactError) {
      report.failure.artifactError = artifactError.message ?? String(artifactError);
    }
  }
} finally {
  await browser.close();
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
}
