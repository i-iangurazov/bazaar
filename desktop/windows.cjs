const { readdirSync, writeFileSync, mkdirSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const version = require("./package.json").version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Use a numeric release version");
const root = "out/Bazaar-win32-x64";
const lines = [];
function list(folder) {
  for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
    if (/["$\r\n]/.test(entry.name) || entry.isSymbolicLink()) throw Error("Unexpected file name");
    const relative = path.win32.join(folder, entry.name);
    if (entry.isDirectory()) list(path.join(folder, entry.name));
    lines.push((entry.isDirectory() ? "RMDir" : "Delete") + ' "$INSTDIR\\' + relative + '"');
  }
}
list("");
mkdirSync("out/make", { recursive: true });
writeFileSync("out/files.nsh", lines.join("\n") + "\n");
execFileSync(
  "makensis",
  [(process.platform === "win32" ? "/" : "-") + "DVERSION=" + version, "setup.nsi"],
  { stdio: "inherit" },
);
