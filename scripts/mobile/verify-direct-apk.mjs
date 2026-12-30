// Compare a direct Android update with the last known-good distribution file.
// Inspect the built APK rather than trusting the checkout's Capacitor settings.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strict as assert } from "node:assert";

const [candidate, previous, extra] = process.argv.slice(2);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk || !candidate || !previous || extra) {
  throw Error(
    "Set ANDROID_HOME and run node scripts/mobile/verify-direct-apk.mjs new.apk previous.apk",
  );
}

const tools = resolve(sdk, "build-tools", process.env.ANDROID_BUILD_TOOLS_VERSION || "35.0.0");
const apk = resolve(candidate);
const tool = (name, args) => execFileSync(resolve(tools, name), args, { encoding: "utf8" });
const asset = (file) => execFileSync("unzip", ["-p", apk, "assets/" + file]);

function inspect(file) {
  const report = tool("apksigner", ["verify", "--verbose", "--print-certs", file]);
  assert.match(report, /^Number of signers: 1$/m);
  const cert = report.match(/^Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})$/im)?.[1];
  assert.ok(cert, "APK has no signing certificate digest");
  const badging = tool("aapt", ["dump", "badging", file]);
  const pkg = badging.match(
    /^package: name='kg\.bazaar\.app' versionCode='(\d+)' versionName='([^']+)'/m,
  );
  assert.ok(pkg, "Unexpected package identity");
  assert.doesNotMatch(badging, /^application-debuggable/m);
  return { build: Number(pkg[1]), version: pkg[2], cert };
}

const before = inspect(resolve(previous));
const current = inspect(apk);
assert.equal(current.cert, before.cert, "This file cannot update the existing Bazaar installation");
assert.ok(current.build > before.build, "Increase the direct Android build number");
tool("zipalign", ["-c", "-P", "16", "4", apk]);
const manifest = tool("aapt", ["dump", "xmltree", apk, "AndroidManifest.xml"]);
assert.match(manifest, /android:usesCleartextTraffic[^\n]*\)0x0\s*$/m);
assert.doesNotMatch(manifest, /android:networkSecurityConfig/);
const config = JSON.parse(asset("capacitor.config.json").toString());
assert.equal(config.server.url, "https://www.bazaar.kg/dashboard");
assert.deepEqual(config.server.allowNavigation, ["www.bazaar.kg"]);
assert.equal(config.server.cleartext, false);
assert.equal(config.android.webContentsDebuggingEnabled, false);
assert.equal(config.android.allowMixedContent, false);
assert.equal(config.android.appendUserAgent.trim(), "BazaarNativeAndroid/" + current.version);
assert.equal(config.server.errorPath, "native-offline.html");
const offline = asset("public/native-offline.html").toString();
const icon = asset("public/icon.png");
assert.ok(icon.length && offline.includes("data:image/png;base64," + icon.toString("base64")));
assert.ok(offline.includes("location.replace('" + config.server.url + "')"));
assert.ok(!offline.includes("location.reload()"));
console.log(
  JSON.stringify({
    version: current.version,
    build: current.build,
    previousBuild: before.build,
    sha256: createHash("sha256").update(readFileSync(apk)).digest("hex"),
  }),
);
