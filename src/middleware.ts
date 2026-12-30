import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";

import {
  dashboardEntryMessagesHeader,
  defaultLocale,
  getLocaleFromAcceptLanguage,
  normalizeLocale,
  type Locale,
} from "./lib/locales";
import { canAccessAppRoute, canEnforceRouteInMiddleware, getRoleHomePath } from "./lib/roleAccess";
import { legalDraftPreviewAllowed } from "./lib/legalPreview";
import { legalPublicationState } from "./lib/legalPublication";
import { applePurchaseLegalPublication, applePurchaseLegalPreviewAllowed, APPLE_PURCHASE_TERMS_PATH } from "./lib/applePurchaseLegal";
import {
  isMarketingLandingPath,
  marketingHomePath,
  marketingLocaleFromPath,
  marketingLocaleHeader,
} from "./lib/marketingSeo";
import { marketingSolutionPath, parseMarketingSolutionPath } from "./lib/marketingSolutions";
import { parseProductMediaPath, PRODUCT_MEDIA_HOST } from "./lib/productMedia";
import { hasLegacySiteSessionCookie, publicSiteRedirect } from "./lib/publicSiteRedirect";
import {
  acquisitionCookieName,
  acquisitionFromSearch,
  acquisitionMaxAge,
  parseAcquisition,
} from "./lib/acquisition";

const localeCookieOptions = {
  path: "/",
  maxAge: 31536000,
  sameSite: "lax",
  httpOnly: true,
} as const;

export const protectedPrefixes = [
  "/baam",
  "/admin",
  "/billing",
  "/cash",
  "/customers",
  "/dashboard",
  "/dev",
  "/finance",
  "/inventory",
  "/operations",
  "/orders",
  "/platform",
  "/pos",
  "/purchase-orders",
  "/products",
  "/reports",
  "/sales",
  "/onboarding",
  "/help/compliance",
  "/settings",
  "/stores",
  "/suppliers",
];

export const isProtectedPath = (pathname: string) =>
  protectedPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const resolveLocale = (request: NextRequest): Locale => {
  const cookieLocale = normalizeLocale(request.cookies.get("NEXT_LOCALE")?.value);
  if (cookieLocale) {
    return cookieLocale;
  }
  const headerLocale = getLocaleFromAcceptLanguage(request.headers.get("accept-language"));
  return headerLocale ?? defaultLocale;
};

const routeRequest = async (request: NextRequest) => {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const { pathname } = request.nextUrl;
  // A speculative request can finish after the language switcher's POST.
  // Keep the localized response, but never let it undo the user's choice.
  const prefetch =
    request.headers.has("next-router-prefetch") ||
    request.headers.has("next-router-segment-prefetch") ||
    ["purpose", "sec-purpose"].some((header) =>
      /\bprefetch\b/i.test(request.headers.get(header) ?? ""),
    );
  const rememberLocale = !prefetch && request.headers.get("rsc") !== "1";
  // A page-level notFound can be streamed with HTTP 200 by the App Router.
  // Reject unpublished legal drafts before rendering, including locale aliases.
  const legalPath = pathname.replace(/^\/(?:ru|kg|ky|en)(?=\/legal(?:\/|$))/, "");
  const appleLegalPath = /^\/legal\/apple-purchases(?:\/|$)/.test(legalPath);
  if (appleLegalPath && (legalPath !== APPLE_PURCHASE_TERMS_PATH ||
    (!applePurchaseLegalPublication(process.env).published && !applePurchaseLegalPreviewAllowed(request.headers.get("host"))))) {
    return new NextResponse(null, { status: 404, headers: { "x-request-id": requestId,
      "x-robots-tag": "noindex, nofollow, noarchive", "cache-control": "private, no-store" } });
  }
  if (
    /^\/(?:ru\/|kg\/|ky\/|en\/)?legal(?:\/|$)/.test(pathname) &&
    !appleLegalPath &&
    !legalPublicationState(process.env).published &&
    !legalDraftPreviewAllowed(process.env, request.headers.get("host"))
  ) {
    return new NextResponse(null, {
      status: 404,
      headers: {
        "x-request-id": requestId,
        "x-robots-tag": "noindex, nofollow, noarchive",
        "cache-control": "private, no-store",
      },
    });
  }
  const segments = pathname.split("/");
  const maybeLocale = segments[1];
  const pathLocale = normalizeLocale(maybeLocale);
  const marketingSolution = parseMarketingSolutionPath(pathname);
  if (/^\/(?:ru|kg|ky|en)\/solutions(?:\/|$)/.test(pathname) && !marketingSolution) {
    return new NextResponse(null, {
      status: 404,
      headers: {
        "x-request-id": requestId,
        "x-robots-tag": "noindex, nofollow, noarchive",
        "cache-control": "private, no-store",
      },
    });
  }
  if (marketingSolution?.isAlias) {
    const nextUrl = request.nextUrl.clone();
    nextUrl.pathname = marketingSolutionPath(marketingSolution.locale, marketingSolution.id);
    const redirectResponse = NextResponse.redirect(nextUrl, 308);
    redirectResponse.headers.set("x-request-id", requestId);
    if (rememberLocale) redirectResponse.cookies.set("NEXT_LOCALE", marketingSolution.locale, localeCookieOptions);
    return redirectResponse;
  }
  const marketingLocale = marketingLocaleFromPath(pathname);
  if (marketingLocale && maybeLocale === "ky") {
    const nextUrl = request.nextUrl.clone();
    nextUrl.pathname = marketingHomePath(marketingLocale);
    const redirectResponse = NextResponse.redirect(nextUrl);
    redirectResponse.headers.set("x-request-id", requestId);
    if (rememberLocale) redirectResponse.cookies.set("NEXT_LOCALE", marketingLocale, localeCookieOptions);
    return redirectResponse;
  }
  if (pathLocale && !marketingLocale) {
    const rest = segments.slice(2).join("/");
    const nextUrl = request.nextUrl.clone();
    nextUrl.pathname = rest ? `/${rest}` : "/";
    const redirectResponse = NextResponse.redirect(nextUrl);
    redirectResponse.headers.set("x-request-id", requestId);
    if (rememberLocale) redirectResponse.cookies.set("NEXT_LOCALE", pathLocale, localeCookieOptions);
    return redirectResponse;
  }

  if (isProtectedPath(pathname)) {
    const token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
      // Match the cookie policy in authOptions even for local production builds.
      secureCookie: process.env.NODE_ENV === "production",
    });
    if (!token) {
      const locale = resolveLocale(request);
      const nextPath = pathname === "/" ? "/" : pathname;
      const nextParam = request.nextUrl.search ? `${nextPath}${request.nextUrl.search}` : nextPath;
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", nextParam);
      const redirectResponse = NextResponse.redirect(loginUrl);
      redirectResponse.headers.set("x-request-id", requestId);
      if (rememberLocale) redirectResponse.cookies.set("NEXT_LOCALE", locale, localeCookieOptions);
      return redirectResponse;
    }
    const access = {
      role: token.role,
      isPlatformOwner: Boolean(token.isPlatformOwner),
      isOrgOwner: Boolean(token.isOrgOwner),
    };
    if (canEnforceRouteInMiddleware(pathname) && !canAccessAppRoute(pathname, access)) {
      const nextPath = pathname === "/" ? "/" : pathname;
      const nextParam = request.nextUrl.search ? `${nextPath}${request.nextUrl.search}` : nextPath;
      const deniedUrl = new URL(getRoleHomePath(access), request.url);
      deniedUrl.searchParams.set("from", nextParam);
      const redirectResponse = NextResponse.redirect(deniedUrl);
      redirectResponse.headers.set("x-request-id", requestId);
      return redirectResponse;
    }
  }

  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.delete(marketingLocaleHeader);
  forwardedHeaders.delete(dashboardEntryMessagesHeader);
  forwardedHeaders.set("x-pathname", pathname);
  if (marketingLocale) forwardedHeaders.set(marketingLocaleHeader, marketingLocale);
  if (pathname === "/dashboard") forwardedHeaders.set(dashboardEntryMessagesHeader, "1");
  const response = NextResponse.next({ request: { headers: forwardedHeaders } });
  // First tagged visit wins for 30 days. Never track private app/catalog pages,
  // prefetches or privacy opt-outs; capture happens before any signup navigation.
  if (
    (isMarketingLandingPath(pathname) || pathname === "/signup") &&
    !prefetch
  ) {
    if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") {
      response.cookies.delete(acquisitionCookieName);
    } else if (!parseAcquisition(request.cookies.get(acquisitionCookieName)?.value)) {
      const acquisition = acquisitionFromSearch(request.nextUrl.searchParams);
      if (acquisition)
        response.cookies.set(acquisitionCookieName, JSON.stringify(acquisition), {
          path: "/",
          maxAge: acquisitionMaxAge,
          httpOnly: true,
          sameSite: "lax",
          secure: request.nextUrl.protocol === "https:",
        });
    }
  }
  const resolvedLocale = marketingLocale ?? resolveLocale(request);
  const existingLocale = request.cookies.get("NEXT_LOCALE")?.value;
  if (rememberLocale && existingLocale !== resolvedLocale) {
    response.cookies.set("NEXT_LOCALE", resolvedLocale, localeCookieOptions);
  }
  response.headers.set("x-request-id", requestId);
  return response;
};

export const middleware = async (request: NextRequest) => {
  if (request.headers.get("host")?.toLowerCase() === PRODUCT_MEDIA_HOST) {
    const { pathname } = request.nextUrl;
    if (!["GET", "HEAD"].includes(request.method) || !parseProductMediaPath(pathname)) {
      return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
    }
    const destination = request.nextUrl.clone();
    destination.pathname = `/api/product-media${pathname}`;
    return NextResponse.rewrite(destination);
  }
  const destination = publicSiteRedirect(request);
  if (!destination) return routeRequest(request);

  // Keep session revalidation and the existing signed-in home/dashboard flow
  // on the original host. A cookie here never grants access to an app route.
  const response = hasLegacySiteSessionCookie(request)
    ? await routeRequest(request)
    : NextResponse.redirect(destination, 308);
  if (!response.headers.has("x-request-id")) {
    response.headers.set("x-request-id", request.headers.get("x-request-id") ?? crypto.randomUUID());
  }
  // Neither side of this cookie-dependent decision may enter a shared cache
  // or leave a permanent browser redirect that later moves a signed-in user.
  response.headers.set("cache-control", "private, no-store");
  response.headers.append("vary", "Cookie");
  return response;
};

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)",
    { source: "/:path*", has: [{ type: "host", value: "media.bazaar.kg" }] },
  ],
};
