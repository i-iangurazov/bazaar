const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const base = "https://www.bazaar.kg/updates/";
const github = "https://github.com/i-iangurazov/bazaar/releases/download/";
const publicKey = fs.readFileSync(path.join(__dirname, "windows-update.pub"));
const numeric = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
function versionParts(v) {
  if (typeof v !== "string" || !numeric.test(v)) throw Error("Invalid version");
  const parts = v.split(".").map(Number);
  if (parts.some((n) => n > 65535)) throw Error("Version out of range");
  return parts;
}
function newer(next, current) {
  const a = versionParts(next),
    b = versionParts(current);
  for (const i of [0, 1, 2]) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
function windowsPayload({ version, size, sha256 }) {
  versionParts(version);
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 512 * 1024 * 1024 ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error("Bad update metadata");
  return Buffer.from(["kg.bazaar.desktop/windows-x64/v1", version, size, sha256].join("\n"));
}
function verifyWindows(data, current, key = publicKey) {
  if (!crypto.verify(null, windowsPayload(data), key, Buffer.from(data.signature, "base64"))) {
    throw Error("Update signature mismatch");
  }
  if (!newer(data.version, current)) return null;
  const name = "Bazaar-" + data.version + "-x64.exe";
  return {
    name,
    url: github + "bazaar-apps-" + data.version + "/" + name,
    size: data.size,
    sha256: data.sha256,
  };
}
async function readFeed(request = fetch) {
  const response = await request(base + "windows.json", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (response.status !== 200) throw Error("Update feed unavailable");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 8192) throw Error("Large update feed");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function verifyFile(file, asset) {
  try {
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size !== asset.size) return false;
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === asset.sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function stageWindows(asset, dir, request = fetch) {
  await fs.promises.mkdir(dir, { recursive: true });
  const target = path.join(dir, asset.name);
  if (await verifyFile(target, asset)) return target;
  const signal = AbortSignal.timeout(15 * 60 * 1000);
  const options = { redirect: "manual", signal };
  let response = await request(asset.url, options);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const url = new URL(response.headers.get("location"));
    await response.body?.cancel();
    if (
      url.origin !== "https://release-assets.githubusercontent.com" ||
      url.username ||
      url.password
    )
      throw Error("Unexpected release host");
    response = await request(url, options);
  }
  if (response.status !== 200 || Number(response.headers.get("content-length")) !== asset.size) {
    await response.body?.cancel();
    throw Error("Invalid installer size");
  }
  const tmp = target + ".part";
  await fs.promises.rm(tmp, { force: true });
  try {
    let total = 0;
    const limit = new Transform({
      transform(chunk, encoding, done) {
        total += chunk.length;
        if (total > asset.size) done(Error("Oversized installer"));
        else done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      limit,
      fs.createWriteStream(tmp, { flags: "wx" }),
      { signal },
    );
    if (!(await verifyFile(tmp, asset))) throw Error("Installer integrity check failed");
    await fs.promises.rename(tmp, target);
    return target;
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}

module.exports = {
  base,
  github,
  windowsPayload,
  verifyWindows,
  stageWindows,
  verifyFile,
  readFeed,
  newer,
  versionParts,
};
