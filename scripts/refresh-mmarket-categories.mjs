// Public storefront taxonomy only. No credentials or seller requests.
import { readFile, rename, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const source = "https://mmarket.kg/api/categories/?depth=6&version=2";
const file = "src/server/data/mMarketCategories.json";
const response = await fetch(source, {
  redirect: "error",
  headers: { "Accept-Language": "ru" },
  signal: AbortSignal.timeout(30000),
});
assert(response.ok);
const tree = await response.json();
const rows = [],
  seen = new Set(),
  slugs = new Set();
function collect(nodes, parent = null, path = []) {
  assert(Array.isArray(nodes) && path.length < 6);
  for (const n of nodes) {
    assert(n.version === 2 && Number.isSafeInteger(n.id) && n.id > 0 && !seen.has(n.id));
    assert(n.parent === parent && n.level === path.length && !slugs.has(n.slug));
    assert(n.is_hidden === false && n.is_disable === false);
    assert(
      typeof n.name === "string" &&
        n.name.trim() === n.name &&
        n.name.length > 0 &&
        n.name.length <= 250,
    );
    assert.deepEqual(n.hierarchy_category, [...path, n.name]);
    assert(Array.isArray(n.children));
    seen.add(n.id);
    slugs.add(n.slug);
    rows.push([n.id, parent, n.name]);
    if (n.children.length) collect(n.children, n.id, n.hierarchy_category);
  }
}
collect(tree);
assert(tree.length >= 20 && rows.length >= 1500, "Incomplete category response");
const old = await readFile(file, "utf8")
  .then(JSON.parse)
  .catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
if (old)
  assert(rows.length >= old.rows.length * 0.95, "Unexpected category loss, review upstream first");
const snapshot =
  JSON.stringify({ source, version: 2, captured: new Date().toISOString().slice(0, 10) }).slice(
    0,
    -1,
  ) +
  ',\n"rows":[\n' +
  rows.map((r) => JSON.stringify(r)).join(",\n") +
  "\n]}\n";
await writeFile(file + ".tmp", snapshot);
await rename(file + ".tmp", file);
console.log(rows.length, "categories", tree.length, "roots");
