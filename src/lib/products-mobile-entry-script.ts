import { productsMobileEntryCookie, productsMobileEntryHref, productsMobileEntryParam } from "./products-mobile-entry";
import { productsSavedViewsStoragePrefix, productsTableStoragePrefix } from "./products-table-state";

// Install before the server-rendered link can be tapped. Only the fallback
// link uses this path. Once its href contains the filters, Next handles it.
export const productsMobileEntryScript = `document.addEventListener("click", function (event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    return;
  const link = event.target instanceof Element && event.target.closest("a[data-products-entry-key]");
  if (!link || link.getAttribute("href") !== ${JSON.stringify(productsMobileEntryHref)}) return;
  try {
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
    const target = new URL(${JSON.stringify(productsMobileEntryHref)}, window.location.origin);
    target.searchParams.set(${JSON.stringify(productsMobileEntryParam)}, requestKey);
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = ${JSON.stringify(productsMobileEntryCookie + "=")} + value +
      "; Path=/products; Max-Age=20; SameSite=Lax" + secure;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.location.assign(target.href);
  } catch {
    // The fallback page can restore local preferences with its normal client query.
  }
}, true);`;
