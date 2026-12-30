const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const {
  readFeed,
  verifyWindows,
  stageWindows,
  newer,
  verifyFile,
} = require("../src/update-policy.cjs");
const { startUpdates } = require("../src/updates.cjs");
const { windowsFeed, macFeed } = require("../../scripts/mobile/prepare-updates.cjs");
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const body = Buffer.from("test installer");
const data = {
  version: "1.0.10",
  size: body.length,
  sha256: crypto.createHash("sha256").update(body).digest("hex"),
};
const feed = windowsFeed(data, privateKey);
const asset = verifyWindows(feed, "1.0.2", publicKey);
const reply = (bytes) =>
  new Response(bytes, { headers: { "Content-Length": String(body.length) } });

test("only exact numeric upgrades are allowed", () => {
  assert.equal(newer("1.10.0", "1.9.9"), true);
  for (const current of ["1.0.10", "2.0.0"])
    assert.equal(verifyWindows(feed, current, publicKey), null);
  for (const v of ["1.0.2-beta", "../1.2", "01.1.2", "1.0.65536"])
    assert.throws(() => newer(v, "1.0.2"));
});
test("pinned signer protects version, length and digest, with no executable URL from the feed", () => {
  assert.throws(() => verifyWindows(feed, "1.0.2"));
  for (const patch of [
    { size: 30 },
    { version: "1.1.1" },
    { sha256: "0".repeat(64) },
    { signature: "" },
    { size: Infinity },
  ])
    assert.throws(() => verifyWindows({ ...feed, ...patch }, "1.0.2", publicKey));
  assert.equal(
    verifyWindows({ ...feed, url: "https://example.org" }, "1.0.2", publicKey).url,
    "https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-1.0.10/Bazaar-1.0.10-x64.exe",
  );
});
test("reject malformed, oversized and unavailable update feeds", async () => {
  for (const reply of [
    new Response("{}", { status: 404 }),
    new Response("x".repeat(8200)),
    new Response("not json"),
  ])
    await assert.rejects(readFeed(async () => reply));
});
test("stage once, validate the cache again and clean up truncated downloads", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bazaar-update-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const response of [
    reply(Buffer.alloc(body.length)),
    reply(body.subarray(1)),
    reply(Buffer.alloc(123)),
    Response.redirect("https://example.org/other.exe"),
  ]) {
    await assert.rejects(stageWindows(asset, dir, async () => response));
    assert.deepEqual(await fs.readdir(dir), []);
  }
  const file = await stageWindows(asset, dir, async (url) =>
    typeof url === "string"
      ? Response.redirect("https://release-assets.githubusercontent.com/example")
      : reply(body),
  );
  assert.equal(await stageWindows(asset, dir, () => assert.fail()), file);
  assert(await verifyFile(file, asset));
  await fs.writeFile(file, Buffer.alloc(body.length));
  assert.equal(await verifyFile(file, asset), false);
});
test("macOS feed references exactly the versioned ZIP", () => {
  const result = macFeed(data);
  assert.equal(result.currentRelease, data.version);
  assert.equal(
    result.releases[0].updateTo.url,
    "https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-1.0.10/Bazaar-1.0.10-arm64.zip",
  );
  assert.equal(result.releases[0].updateTo.sha256, data.sha256);
});
function fakeMac(response) {
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getLocale: () => "ru",
    getPath: () => "/tmp",
  });
  const autoUpdater = Object.assign(new EventEmitter(), {
    setFeedURL: ({ url, serverType }) => {
      assert.equal(serverType, "json");
      assert.equal(url, "https://www.bazaar.kg/updates/macos.json");
    },
    checkForUpdates() {
      this.checks++;
    },
    quitAndInstall() {
      this.installs++;
    },
    checks: 0,
    installs: 0,
  });
  const win = { getParentWindow: () => null, isDestroyed: () => false };
  const BrowserWindow = { getFocusedWindow: () => win, getAllWindows: () => [win] };
  const dialog = {
    count: 0,
    showMessageBox: async () => {
      dialog.count++;
      return { response };
    },
  };
  return { app, autoUpdater, BrowserWindow, dialog };
}
test("macOS checks are single-flight, retry after failure, and defer without forcing a restart", async () => {
  const env = fakeMac(1),
    check = startUpdates(env, "darwin", "arm64");
  await check();
  await check();
  assert.equal(env.autoUpdater.checks, 1);
  env.autoUpdater.emit("error", Error("offline"));
  await check();
  assert.equal(env.autoUpdater.checks, 2);
  env.autoUpdater.emit("update-downloaded");
  await new Promise(setImmediate);
  env.app.emit("browser-window-focus");
  assert.equal(env.dialog.count, 1);
  assert.equal(env.autoUpdater.installs, 0);
});
test("macOS only installs on explicit confirmation and never with another window open", async () => {
  const env = fakeMac(0);
  startUpdates(env, "darwin", "arm64");
  env.BrowserWindow.getAllWindows = () => [{}, {}];
  env.autoUpdater.emit("update-downloaded");
  assert.equal(env.dialog.count, 0);
  env.BrowserWindow.getAllWindows = () => [{}];
  env.app.emit("browser-window-focus");
  await new Promise(setImmediate);
  assert.equal(env.autoUpdater.installs, 1);
});
