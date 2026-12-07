// @vitest-environment jsdom

import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  productsMobileEntryCookie,
  productsMobileEntryHref,
  productsMobileEntryParam,
  readProductsMobileEntry,
} from "@/lib/products-mobile-entry";
import { productsMobileEntryScript } from "@/lib/products-mobile-entry-script";
import { defaultProductsTableState } from "@/lib/products-table-state";

const requestKey = "96b98a6c-7a54-4cf4-a216-2e179adc501c";
const identity = { id: "test-user", organizationId: "test-org" };
const scopeKey = "products-table-state:test-org:test-user";

function tap({ href = productsMobileEntryHref, raw, unavailable = false, metaKey = false, pathname = "/products/new" }: {
  href?: string; raw?: string; unavailable?: boolean; metaKey?: boolean; pathname?: string;
} = {}) {
  const assign = vi.fn();
  const testDocument = document.implementation.createHTMLDocument();
  const cookie = vi.fn();
  Object.defineProperty(testDocument, "cookie", { set: cookie });
  runInNewContext(productsMobileEntryScript, {
    window: {
      location: { protocol: "https:", origin: "https://example.test", pathname, assign },
      crypto: { randomUUID: () => requestKey },
      localStorage: {
        getItem(key: string) {
          if (unavailable) throw new Error("Storage unavailable");
          return key === scopeKey ? (raw ?? null) : null;
        },
      },
    },
    document: testDocument,
    Element,
    URL,
  });
  const link = testDocument.createElement("a");
  link.setAttribute("href", href);
  link.dataset.productsEntryKey = scopeKey;
  const label = testDocument.createElement("span");
  link.append(label);
  testDocument.body.append(link);
  const dispatchClick = () => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey });
    label.dispatchEvent(event);
    return event;
  };
  return { cookie, assign, click: dispatchClick(), dispatchClick };
}

describe("early Products navigation", () => {
  it("hands the locally saved store and sort to the server on the first tap without React", () => {
    const savedState = {
      ...defaultProductsTableState,
      storeId: "test-store",
      search: "тест & <sku>",
      sort: { key: "onHandQty", direction: "desc" },
    };
    const { cookie, assign, click } = tap({ raw: JSON.stringify(savedState) });
    expect(click.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith(`https://example.test/products?${productsMobileEntryParam}=${requestKey}`);
    const value = cookie.mock.calls[0][0] as string;
    expect(value).toContain("; Path=/products; Max-Age=20; SameSite=Lax; Secure");
    const encoded = value.split(";")[0].slice(productsMobileEntryCookie.length + 1);
    expect(readProductsMobileEntry(decodeURIComponent(encoded), requestKey, identity)).toEqual(savedState);
  });

  it("opens the saved URL in one document request and leaves later client navigation alone", () => {
    const href = "/products?list=1&storeId=test-store&sortBy=onHandQty&sortDirection=desc";
    const { assign, cookie, click, dispatchClick } = tap({ href });
    expect(click.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith(`https://example.test${href}`);
    expect(cookie).not.toHaveBeenCalled();
    expect(dispatchClick().defaultPrevented).toBe(false);
    expect(assign).toHaveBeenCalledOnce();
  });

  it.each([
    { href: "/products?list=1&storeId=test-store", pathname: "/products" },
    { href: "/products" },
    { href: "https://outside.test/products?list=1" },
    { unavailable: true },
    { metaKey: true },
    { raw: JSON.stringify({ ...defaultProductsTableState, search: "X".repeat(4000) }) },
  ])("allows normal navigation without a transfer when appropriate (%o)", (options) => {
    const { assign, cookie, click } = tap(options);
    expect(click.defaultPrevented).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });
});
