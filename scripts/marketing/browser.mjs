import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { assertOnlyHiddenNativeSelects, verifyNativeSelectGuard } from "./native-select-guard.mjs";

verifyNativeSelectGuard();

const base = process.env.QA_BASE_URL ?? "http://localhost:3120";
assert(
  [
    "http://localhost:3120",
    "http://localhost:3124",
    "http://localhost:3137",
    "https://www.bazaar.kg",
  ].includes(base),
);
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
  return page
    .locator("footer")
    .getByRole("group")
    .filter({
      has: page.getByRole("link", { name: "RU", exact: true }),
    });
}
async function verifyPricingPresentation(page, label, locale) {
  assert.equal(await page.locator("#pricing [data-store-expansion]").count(), 3);
  assert(
    (
      await page.locator('#pricing [data-plan="BUSINESS"] [data-store-expansion]').innerText()
    ).includes("5"),
  );
  assert(
    (
      await page.locator('#pricing [data-plan="ENTERPRISE"] [data-store-expansion]').innerText()
    ).includes("15"),
  );
  assert.equal(await page.locator("#pricing [data-subscription-addons] [data-addon]").count(), 2);
  assert.equal(await page.locator('#pricing a[href="/billing#subscription-addons"]').count(), 1);
  // Query and measure in one document snapshot. Hydration can detach the SSR
  // Radix mirror between locator resolution and evaluation, yielding empty CSS.
  const nativeSelects = await page.evaluate(() =>
    [...document.querySelectorAll("header select, footer select")].map((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        tagName: el.tagName,
        ariaHidden: el.getAttribute("aria-hidden"),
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
    }),
  );
  assertOnlyHiddenNativeSelects(nativeSelects, label);
  const languages = footerLanguageLinks(page);
  assert.equal(await languages.count(), 1, "Exactly one accessible language group");
  assert.equal(await languages.getByRole("link").count(), 3);
  for (const [language, home] of Object.entries(homePaths)) {
    const link = languages.getByRole("link", { name: language.toUpperCase(), exact: true });
    assert(await link.isVisible());
    assert.equal(
      await link.evaluate((el) => el.tabIndex),
      0,
      "Language link is keyboard focusable",
    );
    assert.equal(
      await link.getAttribute("href"),
      language === "ru" && locale !== "ru" ? "/ru" : home,
    );
    assert.equal(await link.getAttribute("aria-current"), language === locale ? "page" : null);
  }
  const contrast = await page.locator("#analytics h2").evaluate((heading) => {
    const luminance = (color) => {
      const rgb = color
        .match(/[\d.]+/g)
        .slice(0, 3)
        .map(Number)
        .map((v) => v / 255);
      const linear = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    const text = luminance(getComputedStyle(heading).color);
    const background = luminance(getComputedStyle(heading.closest("section")).backgroundColor);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  });
  assert(contrast >= 4.5, `${label}: unreadable analytics heading, contrast ${contrast}`);
}
async function contextFor(locale, width, theme = "dark") {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    hasTouch: width < 800,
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
const anchors = ["pos", "commerce", "platform", "pricing", "baam"];
const languageNames = { ru: "Русский", kg: "Кыргызча", en: "English" };

async function verifyMenu(page, label, scroll, nav = copies.ru.nav) {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), scroll);
  const previous = await page.evaluate(() => scrollY);
  const trigger = page.getByRole("button", { name: nav.open, exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  // The compact header now uses the shared Radix dropdown portalled outside
  // the filtered header. It must stay on screen and lock background scrolling.
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await page.waitForFunction(() => document.body.hasAttribute("data-scroll-locked"));
  const items = menu.getByRole("menuitem");
  assert.deepEqual(
    await items.evaluateAll((links) => links.map((el) => el.hash)),
    anchors.map((a) => "#" + a),
  );
  assert.equal(await menu.evaluate((el) => !!el.closest("header")), false);
  await page.waitForFunction(() => {
    const rect = document.querySelector('[role="menu"]').getBoundingClientRect();
    const bar = document.querySelector("header").getBoundingClientRect();
    const trigger = document.querySelector('header [aria-haspopup="menu"]').getBoundingClientRect();
    return (
      Math.abs(bar.top) <= 1 &&
      rect.top >= trigger.bottom &&
      rect.bottom <= innerHeight + 1 &&
      rect.left >= 0 &&
      rect.right <= innerWidth + 1
    );
  });
  await page.screenshot({ path: `${output}/${label}-menu-${scroll ? "scrolled" : "top"}.png` });
  for (const [key, index] of [
    ["Home", 0],
    ["ArrowDown", 1],
    ["ArrowUp", 0],
    ["End", anchors.length - 1],
  ]) {
    await page.keyboard.press(key);
    await page.waitForFunction(
      (i) => document.querySelectorAll('[role="menuitem"]')[i] === document.activeElement,
      index,
    );
  }
  await page.mouse.move(5, 500);
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => scrollY), previous);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.waitForFunction(() => !document.body.hasAttribute("data-scroll-locked"));
  assert.equal(await page.evaluate(() => scrollY), previous);
  await page.waitForFunction(
    () => document.activeElement === document.querySelector('header [aria-haspopup="menu"]'),
  );
  await trigger.click();
  await menu.waitFor();
  await page.mouse.click(5, 500);
  await menu.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => scrollY), previous);
}

async function verifyDemo(page, locale) {
  const amount = async (selector) =>
    Number((await page.locator(selector).first().textContent()).replace(/\D/g, ""));
  assert.match(await page.locator("#dash h3").innerText(), /демо|demo/i);
  assert(await page.locator('#dash [role="img"]').getAttribute("aria-label"));
  const tabs = page.locator("#platform").getByRole("tab");
  const panel = page.locator("#platform").getByRole("tabpanel");
  const features = Object.values(copies[locale].features);
  assert.equal(await tabs.count(), 6);
  await tabs.first().focus();
  for (let i = 1; i <= features.length; i++) {
    await page.keyboard.press("ArrowRight");
    const index = i % features.length;
    assert.equal(await tabs.nth(index).getAttribute("aria-selected"), "true");
    assert.equal(
      await panel.getAttribute("aria-labelledby"),
      await tabs.nth(index).getAttribute("id"),
    );
    assert.equal(await panel.locator("h3").innerText(), features[index].title);
  }
  await page.keyboard.press("ArrowLeft");
  assert.equal(await tabs.last().getAttribute("aria-selected"), "true");
  const devices = page.locator("#download").getByRole("tab");
  assert.deepEqual(await devices.allTextContents(), ["iPhone", "Android", "macOS", "Windows"]);
  for (const device of await devices.all()) {
    await device.click();
    assert.equal(
      await page.locator("#download").getByRole("tabpanel").getAttribute("aria-labelledby"),
      await device.getAttribute("id"),
    );
  }
  // This sale is a local illustration. No request may submit business data.
  await page.locator("#pos .photo").first().click();
  assert.equal(await amount("#pay strong"), 690);
  await page.locator("#pay .primary").click();
  assert.equal(await amount("#stock .stock:not(.caption) b"), 23);
  assert.equal(await amount("#dash .num"), 43540);
  assert.equal(await amount("#baam .answerNum"), 43540);
  await page.locator("#stock .foot button").click();
  assert.equal(await amount("#dash .num"), 42850);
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
          Math.abs(document.querySelector("header").getBoundingClientRect().top) <= 1,
      );
      await settle(page);
      assert.equal(
        await page
          .locator("#platform")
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
      assert(
        Array.isArray(structuredDocument["@graph"]),
        "Linked public identity graph is present",
      );
      const structured = structuredDocument["@graph"].find(
        (node) => node["@type"] === "SoftwareApplication",
      );
      const website = structuredDocument["@graph"].find((node) => node["@type"] === "WebSite");
      const organization = structuredDocument["@graph"].find(
        (node) => node["@type"] === "Organization",
      );
      assert(
        structured && website && organization,
        "Application, website and publisher are present",
      );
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
      if (width < 800) {
        await verifyMenu(page, label, 0, copy.nav);
        await verifyMenu(page, label, 700, copy.nav);
        for (const anchor of anchors) {
          await page.getByRole("button", { name: copy.nav.open, exact: true }).click();
          await page.locator(`[role="menu"] a[href="#${anchor}"]`).click();
          await page.getByRole("menu").waitFor({ state: "hidden" });
          await page.waitForURL(`**/#${anchor}`);
          await page.waitForFunction((id) => {
            const top = document.getElementById(id).getBoundingClientRect().top;
            return (
              !document.body.hasAttribute("data-scroll-locked") &&
              top >= document.querySelector("header").getBoundingClientRect().bottom - 1 &&
              top <= 90
            );
          }, anchor);
        }
      } else {
        await page.locator('header a[href="#pricing"]').click();
        assert.equal(new URL(page.url()).hash, "#pricing");
        assert(await page.locator("#pricing h2").isVisible());
      }
      await verifyDemo(page, locale);
      assert.equal(await page.locator('a[href*="app.bazaar.kg"]').count(), 0);
      assert.equal(await page.locator("#getting-started .steps > div").count(), 3);
      const questions = page.locator("#faq details");
      assert.equal(await questions.count(), copy.faq.items.length);
      assert.equal(await questions.first().getAttribute("open"), "");
      await questions.first().locator("summary").click();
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
      const pricingDetails = page.locator("#pricing details");
      assert.equal(await pricingDetails.count(), 2);
      for (const detail of await pricingDetails.all()) {
        await detail.locator("summary").focus();
        await page.keyboard.press("Enter");
        assert.equal(await detail.getAttribute("open"), "");
        await page.keyboard.press("Enter");
        assert.equal(await detail.getAttribute("open"), null);
      }
      if (width === 1440 || width === 390) {
        const nextLocale = locale === "en" ? "kg" : "en";
        for (const language of [nextLocale, locale]) {
          const destination = new URL(page.url());
          destination.pathname = homePaths[language];
          await Promise.all([
            page.waitForURL((url) => url.href === destination.href, { waitUntil: "networkidle" }),
            footerLanguageLinks(page)
              .getByRole("link", { name: language.toUpperCase(), exact: true })
              .click(),
          ]);
          await settle(page);
          await page.waitForFunction(
            (expected) => document.documentElement.lang === expected,
            htmlLocales[language],
          );
          // A stale prefetch of the previous locale's solution links must not
          // undo the preference before the next visit to signup or login.
          const preference = (await context.cookies(base)).find((c) => c.name === "NEXT_LOCALE");
          assert.equal(preference?.value, language, `${label}: selected locale persists`);
        }
        await page.locator('#home a[href="/signup"]').click();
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
        await page.locator('header a[href="/login"]').click();
        await page.waitForURL("**/login");
        await settle(page);
        assert.equal(await page.locator("html").getAttribute("lang"), htmlLocales[locale]);
        await page.locator('input[type="password"]').waitFor();
        assert((await page.locator('input[type="password"]').count()) > 0);
        for (const next of ["en", "kg", "ru"]) {
          await page.locator("header").getByRole("combobox").click();
          await page.getByRole("option", { name: languageNames[next], exact: true }).click();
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
        `${label}: demo sale, three onboarding steps, FAQ, prices/SEO, menu, anchors, six modules, four platforms and both pricing disclosures`,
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
      await page
        .locator("#analytics")
        .screenshot({ path: `${output}/analytics-${theme}-${width}.png` });
      await page
        .locator("#pricing")
        .screenshot({
          path: `${output}/pricing-${theme}-${width}.png`,
          style: "header { visibility: hidden !important; }",
        });
      await page.locator("footer").screenshot({ path: `${output}/footer-${theme}-${width}.png` });
    }
    await page.setViewportSize({ width: 390, height: 900 });
    assert.equal(
      await page.locator("html").evaluate((el) => el.classList.contains("dark")),
      theme === "dark",
    );
    await verifyMenu(page, `theme-${theme}`, 700);
    for (const width of [799, 800, 899, 900, 940, 941, 999, 1000, 1199, 1200]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page, `boundary-${width}`);
      assert.equal(
        await page.getByRole("button", { name: copies.ru.nav.open, exact: true }).isVisible(),
        width < 800,
      );
      assert.equal(await page.locator("header nav").isVisible(), width >= 800);
    }
    await page.setViewportSize({ width: 390, height: 360 });
    await page.getByRole("button", { name: copies.ru.nav.open, exact: true }).click();
    const last = page.getByRole("menuitem").last();
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    assert(box.y >= 64 && box.y + box.height <= 360);
    await page.screenshot({ path: `${output}/short-menu-${theme}.png` });
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1000, height: 900 });
    assert.equal(await page.locator("body").getAttribute("data-scroll-locked"), null);
    record(
      `${theme}: theme isolation, 799/800 px navigation boundary, short menu and desktop resize`,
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
  const failedPage = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => !page.isClosed())
    .at(-1);
  if (failedPage) {
    report.failure = { url: failedPage.url() };
    try {
      report.failure.navigation = await failedPage
        .locator("header button[aria-expanded]")
        .evaluateAll((buttons) =>
          buttons.map((button) => ({
            label: button.getAttribute("aria-label"),
            expanded: button.getAttribute("aria-expanded"),
            controls: button.getAttribute("aria-controls"),
          })),
        );
      report.failure.htmlLang = await failedPage.locator("html").getAttribute("lang");
      report.failure.screenshot = `${output}/failure.png`;
      await failedPage.screenshot({
        path: report.failure.screenshot,
        fullPage: true,
        timeout: 10_000,
      });
    } catch (artifactError) {
      report.failure.artifactError = artifactError.message ?? String(artifactError);
    }
  }
} finally {
  await browser.close();
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
}
