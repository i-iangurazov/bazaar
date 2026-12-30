// Offline release preparation only. No upload, rollout, or Apple submission.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  github,
  versionParts,
  windowsPayload,
  verifyWindows,
} = require("../../desktop/src/update-policy.cjs");
const root = path.resolve(__dirname, "../..");
const version = require("../../desktop/package.json").version;

async function describe(file) {
  const hash = crypto.createHash("sha256");
  const size = fs.statSync(file).size;
  assert(size > 0 && size <= 512 * 1024 * 1024);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return { size, sha256: hash.digest("hex") };
}
function windowsFeed(info, key) {
  return { ...info, signature: crypto.sign(null, windowsPayload(info), key).toString("base64") };
}
function macFeed(info) {
  versionParts(info.version);
  const url = github + "bazaar-apps-" + info.version + "/Bazaar-" + info.version + "-arm64.zip";
  return {
    currentRelease: info.version,
    releases: [
      {
        version: info.version,
        updateTo: {
          ...info,
          url,
          name: "Bazaar " + info.version,
          pub_date: new Date().toISOString(),
        },
      },
    ],
  };
}

async function prepare(platform, folder, extra) {
  assert(
    folder && ["windows", "macos", "android"].includes(platform),
    "Use prepare-updates.cjs windows|macos|android RELEASE_DIR [TEAM_ID|PREVIOUS_APK]",
  );
  const dir = path.resolve(folder);
  const target = path.join(dir, platform + ".json");
  if (fs.existsSync(target)) throw Error("Use a fresh release directory");
  let data;
  if (platform === "windows") {
    const file = path.join(dir, "Bazaar-" + version + "-x64.exe");
    const info = await describe(file);
    assert.deepEqual(
      info,
      await describe(path.join(root, "desktop/out/make", path.basename(file))),
    );
    const privateFile =
      process.env.BAZAAR_UPDATE_KEY ||
      path.join(
        os.homedir(),
        "Library/Application Support/Bazaar Release/windows-update-ed25519.pem",
      );
    assert(!path.resolve(privateFile).startsWith(root + path.sep));
    if (process.platform !== "win32") assert.equal(fs.statSync(privateFile).mode & 0o077, 0);
    data = windowsFeed({ ...info, version }, fs.readFileSync(privateFile));
    assert(verifyWindows(data, "0.0.0"));
  } else if (platform === "macos") {
    assert(extra && /^[A-Z0-9]{10}$/.test(extra), "Expected Apple team ID");
    const image = path.join(dir, "Bazaar-" + version + "-arm64.dmg");
    const zip = path.join(dir, "Bazaar-" + version + "-arm64.zip");
    if (fs.existsSync(zip)) throw Error("ZIP already exists");
    execFileSync("bash", [path.join(root, "desktop/verify-macos.sh"), image, extra], {
      stdio: "inherit",
      env: { ...process.env, BAZAAR_VERIFIED_ZIP: zip },
    });
    data = macFeed({ version, ...(await describe(zip)) });
  } else {
    assert(extra, "Pass the previous release APK");
    const apks = fs.readdirSync(dir).filter((f) => /^Bazaar-\d+\.\d+\.\d+-\d+\.apk$/.test(f));
    assert.equal(apks.length, 1, "Supply one new APK");
    const file = path.join(dir, apks[0]);
    const report = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(__dirname, "verify-direct-apk.mjs"), file, path.resolve(extra)],
        { encoding: "utf8" },
      ),
    );
    versionParts(report.version);
    assert.equal(apks[0], "Bazaar-" + report.version + "-" + report.build + ".apk");
    data = { version: report.version, build: report.build, ...(await describe(file)) };
    assert.equal(data.sha256, report.sha256);
    assert(data.size <= 256 * 1024 * 1024);
  }
  fs.writeFileSync(target, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  console.log(target);
}
if (require.main === module)
  prepare(...process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { windowsFeed, macFeed, describe };
