const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const { promisify } = require("node:util");

// appdmg is macOS-only. Resolve from its own directory there to catch a
// nested legacy package taking precedence over the adapter.
const loader = process.platform === "darwin" ? createRequire(require.resolve("appdmg")) : require;
const dimensions = promisify(loader("image-size"));

test("the installer uses the callback adapter and reads the Bazaar icon", async () => {
  assert.equal(loader.resolve("image-size"), require.resolve("../tools/appdmg-image-size"));
  const { width, height } = await dimensions(path.join(__dirname, "../assets/Bazaar.ico"));
  assert.deepEqual([width, height], [256, 256]);
});

test("missing installer artwork reaches the error callback", async () => {
  await assert.rejects(dimensions(path.join(__dirname, "missing.png")), { code: "ENOENT" });
});
