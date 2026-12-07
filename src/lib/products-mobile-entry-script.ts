import { productsMobileEntryCookie, productsMobileEntryHref, productsMobileEntryParam } from "./products-mobile-entry";
import { productsSavedViewsStoragePrefix, productsTableStoragePrefix } from "./products-table-state";

// The first mobile entry can use server-rendered HTML in one request, even
// while the shell is hydrating. Later deep links keep the client navigation.
export const productsMobileEntryScript = `(function () {
let openedCatalog = window.location.pathname === "/products";
document.addEventListener("click", function (event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    return;
  const link = event.target instanceof Element && event.target.closest("a[data-products-entry-key]");
  const href = link && link.getAttribute("href");
  if (!href) return;
  try {
    const target = new URL(href, window.location.origin);
    if (target.origin !== window.location.origin || target.pathname !== "/products") return;
    if (href === ${JSON.stringify(productsMobileEntryHref)}) {
      const scope = link.dataset.productsEntryKey;
      const savedState = window.localStorage.getItem(scope);
      const savedViewsScope = scope.replace(
        ${JSON.stringify(productsTableStoragePrefix + ":")},
        ${JSON.stringify(productsSavedViewsStoragePrefix + ":")}
      );
      if (savedState === null && window.localStorage.getItem(savedViewsScope) !== null) return;
      const requestKey = window.crypto.randomUUID();
      const value = encodeURIComponent(JSON.stringify([requestKey, scope, savedState]));
      if (value.length > 3500) return;
      target.searchParams.set(${JSON.stringify(productsMobileEntryParam)}, requestKey);
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = ${JSON.stringify(productsMobileEntryCookie + "=")} + value +
        "; Path=/products; Max-Age=20; SameSite=Lax" + secure;
    } else if (openedCatalog || window.location.pathname === "/products" || target.searchParams.get("list") !== "1") {
      return;
    }
    openedCatalog = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.location.assign(target.href);
  } catch {
    // The fallback page can restore local preferences with its normal client query.
  }
}, true);
})();`;
