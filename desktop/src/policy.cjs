const origin = "https://www.bazaar.kg";
const home = origin + "/dashboard";

function classify(raw) {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return "deny";
    if (url.protocol === "blob:" && url.origin === origin) return "document";
    if (url.protocol !== "https:") return "deny";
    if (url.origin === origin) return "app";
    return "external";
  } catch {
    return "deny";
  }
}

// The POS reserves a window during the click and replaces it with the receipt
// blob after the PDF request. Never allow about:blank as a navigation target.
function classifyPopup(page, { url, referrer, postBody }) {
  if (classify(page) !== "app") return "deny";
  if (referrer?.url && classify(referrer.url) !== "app") return "deny";
  if (url === "about:blank" && !postBody) return "document";
  return classify(url);
}

function allowedPermission(page, source, permission) {
  return (
    classify(page) === "app" &&
    classify(source) === "app" &&
    ["media", "clipboard-sanitized-write", "fullscreen"].includes(permission)
  );
}

module.exports = { home, classify, classifyPopup, allowedPermission };
