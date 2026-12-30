const path = require("node:path");
const icon = path.join(__dirname, "assets", "Bazaar");
const profile = process.env.BAZAAR_NOTARY_PROFILE;
const identity = process.env.BAZAAR_DEVELOPER_ID;
if (Boolean(profile) !== Boolean(identity))
  throw new Error("Provide both Developer ID and notary profile");
module.exports = {
  packagerConfig: {
    name: "Bazaar",
    appBundleId: "kg.bazaar.desktop",
    icon,
    asar: true,
    ignore: /^\/(?!src(?:\/|$)|node_modules(?:\/|$)|package\.json$)/,
    extendInfo: {
      NSCameraUsageDescription: "Scan product barcodes and add product photos.",
      NSMicrophoneUsageDescription: "Record voice input for Bazaar.",
    },
    ...(profile ? { osxSign: { identity }, osxNotarize: { keychainProfile: profile } } : {}),
  },
  hooks: {
    postPackage: async (_config, result) => {
      if (result.platform !== "darwin" || identity) return;
      // Local ad hoc builds are only for testing on the build machine.
      const { execFileSync } = require("node:child_process");
      for (const root of result.outputPaths) {
        const bundle = path.join(root, "Bazaar.app");
        execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle]);
        execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
      }
    },
  },
  makers: [
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: { format: "ULFO", name: "Bazaar" },
    },
  ],
};
