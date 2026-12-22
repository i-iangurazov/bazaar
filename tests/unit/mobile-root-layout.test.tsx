import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const request = vi.hoisted(() => ({ userAgent: "", theme: "LIGHT" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: request.theme }) }),
  headers: async () => new Headers({ "user-agent": request.userAgent }),
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "ru" }));
vi.mock("@/components/intl/route-messages", () => ({ getSharedMessages: async () => ({}) }));
vi.mock("@/app/providers", () => ({ Providers: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/global-number-input-guard", () => ({ GlobalNumberInputGuard: () => null }));
vi.mock("@/components/native/mobile-web-keyboard", () => ({ MobileWebKeyboard: () => null }));
vi.mock("@/components/analytics/marketing-analytics", () => ({ MarketingAnalytics: () => null }));

import RootLayout from "@/app/layout";

describe("iOS document safe area after server theme updates", () => {
  beforeEach(() => { request.theme = "LIGHT"; });

  it("includes the iOS safe-area classes in both layout responses across a theme change", async () => {
    request.userAgent = "Mozilla/5.0 BazaarNativeIOS/1.1.0 (development)";
    const light = renderToStaticMarkup(await RootLayout({ children: null }));
    request.theme = "DARK";
    const dark = renderToStaticMarkup(await RootLayout({ children: null }));
    expect(light).toMatch(/<html[^>]+class="native-app native-ios"/);
    expect(dark).toMatch(/<html[^>]+class="dark native-app native-ios"/);
  });

  it.each(["Mozilla/5.0 Safari/605.1", "Mozilla/5.0 BazaarNativeAndroid/1.1.0"])(
    "does not apply iOS layout to %s",
    async (userAgent) => {
      request.userAgent = userAgent;
      const html = renderToStaticMarkup(await RootLayout({ children: null }));
      expect(html).not.toContain("native-ios");
    },
  );
});
