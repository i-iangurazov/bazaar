const assert = require("node:assert/strict");
const test = require("node:test");
const { classify, classifyPopup, home, allowedPermission } = require("../src/policy.cjs");
test("keeps only Bazaar and its documents in the isolated profile", () => {
  assert.equal(classify(home), "app");
  assert.equal(classify("blob:https://www.bazaar.kg/receipt"), "document");
  for (const raw of [
    "data:,",
    "javascript:void(0)",
    "file:///a",
    "http://www.bazaar.kg",
    "https://other@www.bazaar.kg",
    "blob:https://example.org/report",
    "bad",
  ])
    assert.equal(classify(raw), "deny");
  for (const raw of [
    "https://bazaar.kg",
    "https://www.bazaar.kg.example.org",
    "https://www.bazaar.kg:8443",
  ])
    assert.equal(classify(raw), "external");
});
test("restricts permissions to the trusted context", () => {
  assert(allowedPermission(home, home, "media"));
  for (const permission of [
    "openExternal",
    "geolocation",
    "clipboard-read",
    "usb",
    "notifications",
  ])
    assert(!allowedPermission(home, home, permission));
  assert(!allowedPermission(home, "https://example.org", "media"));
  assert(!allowedPermission("https://example.org", home, "media"));
});

test("allows a blank receipt window only for the trusted opener", () => {
  const reserve = { url: "about:blank", referrer: { url: home } };
  assert.equal(classifyPopup(home, reserve), "document");
  assert.equal(classifyPopup(home, { url: "about:blank" }), "document");
  assert.equal(classify("about:blank"), "deny");
  assert.equal(classifyPopup(home, { ...reserve, postBody: {} }), "deny");
  assert.equal(classifyPopup(home, { url: "about:blank#x" }), "deny");
  for (const url of ["https://other.example", "file:///tmp", "blob:" + home]) {
    assert.equal(classifyPopup(url, reserve), "deny");
    assert.equal(classifyPopup(home, { ...reserve, referrer: { url } }), "deny");
  }
  assert.equal(classifyPopup(home, { url: "blob:" + home }), "document");
  assert.equal(classifyPopup(home, { url: "https://example.org" }), "external");
});
