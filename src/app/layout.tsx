import type { Metadata, Viewport } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";

import "./globals.css";
import { Providers } from "./providers";
import { GlobalNumberInputGuard } from "@/components/global-number-input-guard";
import { MobileWebKeyboard } from "@/components/native/mobile-web-keyboard";
import { bazaarBaseFontStylesheetHref } from "@/lib/catalogFonts";
import { defaultLocale, toIntlLocale } from "@/lib/locales";
import { defaultTimeZone } from "@/lib/timezone";
import { resolveThemePreference, themeClassName, themeCookieName } from "@/lib/theme";
import { marketingSiteUrl } from "@/lib/marketingSeo";
import { MarketingAnalytics } from "@/components/analytics/marketing-analytics";
import { getSharedMessages } from "@/components/intl/route-messages";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
  themeColor: "#1d4ed8",
};

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getTranslations("meta");
  return {
    metadataBase: new URL(marketingSiteUrl),
    title: {
      default: t("title"),
      template: `%s | ${t("title")}`,
    },
    description: t("description"),
    applicationName: "BAZAAR",
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      title: "BAZAAR",
      statusBarStyle: "default",
    },
    other: {
      "mobile-web-app-capable": "yes",
    },
    icons: {
      icon: [
        { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
      apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
      shortcut: ["/icons/icon-192.png"],
    },
  };
};

const RootLayout = async ({ children }: { children: React.ReactNode }) => {
  const [locale, messages, cookieStore] = await Promise.all([getLocale(), getSharedMessages(), cookies()]);
  const theme = resolveThemePreference(cookieStore.get(themeCookieName)?.value);
  const htmlClassName = themeClassName(theme);

  return (
    <html lang={toIntlLocale(locale ?? defaultLocale)} className={htmlClassName} data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/inter/InterVariable.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={bazaarBaseFontStylesheetHref} />
      </head>
      <body className="min-h-screen bg-background font-sans">
        <Providers locale={locale ?? defaultLocale} messages={messages} timeZone={defaultTimeZone}>
          <GlobalNumberInputGuard />
          <MobileWebKeyboard />
          <MarketingAnalytics />
          {children}
        </Providers>
      </body>
    </html>
  );
};

export default RootLayout;
