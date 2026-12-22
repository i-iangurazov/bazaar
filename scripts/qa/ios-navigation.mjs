import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, devices } from "playwright";

const output = process.argv[2];
const verifyMotion = process.argv.includes("--verify-motion");
assert(output, "Pass the artifact directory as the first argument");
const base = "http://localhost:3108";
const fixture = JSON.parse(await readFile("artifacts/bazaar-stabilization/browser-fixture.json", "utf8"));
assert(fixture.syntheticOnly && fixture.database === "127.0.0.1:55432/bazaar_hardening_ci");
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
});
const phone = devices["iPhone 15"];
const destinations = ["/products", "/pos", "/sales/orders"];

function percentile(samples, fraction) {
  const sorted = [...samples].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(fraction * sorted.length) - 1]);
}

try {
  const context = await browser.newContext({
    ...phone,
    userAgent: `${phone.userAgent} BazaarNativeIOS/1.0.0 (production)`,
    recordVideo: { dir: output },
    serviceWorkers: "block",
  });
  await context.addInitScript(() => {
    // Exercise the hosted iOS UI in Chromium, with no real plugin implementations.
    window.CapacitorCustomPlatform = { name: "ios" };
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${base}/login?next=%2Fdashboard`);
  const form = page.locator("form").filter({ has: page.locator('input[name="password"]') });
  const email = form.locator('input[name="email"]');
  if (!(await email.count())) await form.getByRole("button", { name: /электронная почта|email|e-mail/i }).click();
  await email.fill(fixture.users.MANAGER.email);
  await form.locator('input[name="password"]').fill(fixture.password);
  await Promise.all([page.waitForURL(/\/dashboard(?:\?|$)/), form.locator('button[type="submit"]').click()]);
  await page.locator("[data-dashboard]").waitFor();
  const navigation = page.locator("[data-native-bottom-nav]");
  await navigation.waitFor();
  const theme = await page.locator("html").evaluate((root) => root.classList.contains("dark") ? "dark" : "light");
  const initialResources = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => ({
    path: new URL(entry.name).pathname,
    type: entry.initiatorType,
    bytes: entry.transferSize,
  })));
  await page.screenshot({ path: `${output}/dashboard.png` });
  await page.evaluate(() => performance.clearResourceTimings());

  const samples = [];
  for (let pass = 0; pass < 9; pass++) {
    for (const destination of destinations) {
      const link = navigation.locator(`a[href="${destination}"]`);
      await page.evaluate((path) => {
        window.navigationProbe = new Promise((resolve, reject) => {
          function measure(event) {
            const tapped = event.target.closest("[data-native-bottom-nav] a");
            if (!tapped || new URL(tapped.href).pathname !== path) return;
            document.removeEventListener("click", measure, true);
            const initialBackground = getComputedStyle(tapped).backgroundColor;
            const start = performance.now();
            let reaction;
            let commit;
            let firstSkeleton;
            let lastSkeleton;
            const inspect = () => {
              const elapsed = performance.now() - start;
              const skeleton = document.querySelector("[data-mobile-loading-skeleton]")?.getClientRects().length > 0;
              if (skeleton) {
                firstSkeleton ??= elapsed;
                lastSkeleton = elapsed;
              }
              const selectionChanged = tapped.getAttribute("aria-current") === "page";
              const backgroundChanged = getComputedStyle(tapped).backgroundColor !== initialBackground;
              if ((selectionChanged || backgroundChanged || skeleton) && reaction === undefined) reaction = elapsed;
              if (location.pathname === path && commit === undefined) commit = elapsed;
              const text = document.querySelector("#workspace-content")?.textContent ?? "";
              const ready = text.includes({
                "/products": "Синтетический товар",
                "/pos": "Кассы не настроены",
                "/sales/orders": "Нет заказов, требующих действий",
              }[path]);
              if (commit !== undefined && !skeleton && ready) {
                const resources = performance.getEntriesByType("resource").filter((entry) => entry.startTime >= start);
                resolve({
                  reaction,
                  commit,
                  ready: elapsed,
                  skeleton: firstSkeleton === undefined ? null : { first: firstSkeleton, last: lastSkeleton },
                  resources: resources.map((entry) => ({
                    path: new URL(entry.name).pathname,
                    time: Math.round(entry.duration),
                    bytes: entry.transferSize,
                  })),
                });
              } else if (elapsed >= 10_000) {
                reject(new Error(`Route did not become ready: ${path}`));
              } else {
                requestAnimationFrame(inspect);
              }
            };
            requestAnimationFrame(inspect);
          }
          document.addEventListener("click", measure, true);
        });
      }, destination);
      await link.tap();
      samples.push({ destination, pass, ...(await page.evaluate(() => window.navigationProbe)) });
      if (destination === "/products") {
        await page.locator("[data-product-name]:visible").first().waitFor();
      }
      if (pass === 0 && destination === "/products") await page.screenshot({ path: `${output}/products.png` });
      await navigation.locator('a[href="/dashboard"]').tap();
      await page.locator("[data-dashboard]").waitFor();
    }
  }
  const summary = destinations.map((path) => {
    const warm = samples.filter((sample) => sample.destination === path && sample.pass > 0);
    const metrics = Object.fromEntries(["reaction", "commit", "ready"].map((key) => {
      const values = warm.map((sample) => sample[key]).filter(Number.isFinite);
      return [key, values.length ? { count: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) } : null];
    }));
    return { path, cold: samples.find((sample) => sample.destination === path && sample.pass === 0), warm: metrics };
  });
  if (verifyMotion) {
    const more = navigation.getByRole("button");
    await more.focus();
    await page.keyboard.press("Enter");
    const sheet = page.locator("[data-mobile-more-sheet]");
    await sheet.waitFor();
    assert.equal(await sheet.evaluate((element) => getComputedStyle(element).animationName), "ios-overlay-enter");
    await page.screenshot({ path: `${output}/menu.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await sheet.locator('xpath=self::*[@data-state="closed"]').waitFor({ state: "attached" });
    await sheet.waitFor({ state: "detached" });
    assert(await more.evaluate((element) => document.activeElement === element));

    await page.emulateMedia({ reducedMotion: "reduce" });
    await more.tap();
    await sheet.waitFor();
    assert.equal(await sheet.evaluate((element) => getComputedStyle(element).animationName), "none");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
  }
  assert.deepEqual(pageErrors, []);
  await writeFile(`${output}/navigation.json`, JSON.stringify({ theme, summary, samples, initialResources, pageErrors }, null, 2));
  await context.close();
  await page.video().saveAs(`${output}/navigation.webm`);
  console.log(JSON.stringify({ summary, pageErrors }, null, 2));
} finally {
  await browser.close();
}
