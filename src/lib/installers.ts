// Pin public releases. Any explicit other value disables the corresponding download.
export const installers = {
  Android: {
    path: "/downloads/Bazaar-1.0.1-6.apk",
    size: "25988817",
    mime: "application/vnd.android.package-archive",
    enabled: (process.env.NEXT_PUBLIC_BAZAAR_ANDROID_BUILD ?? "1.0.1-6") === "1.0.1-6",
  },
  macOS: {
    path: "/downloads/Bazaar-1.0.1-arm64.dmg",
    size: "118479555",
    mime: "application/x-apple-diskimage",
    enabled: (process.env.NEXT_PUBLIC_BAZAAR_MACOS_BUILD ?? "1.0.1-arm64") === "1.0.1-arm64",
  },
  Windows: {
    path: "/downloads/Bazaar-1.0.1-x64.exe",
    size: "116091674",
    mime: "application/x-msdownload",
    enabled:
      (process.env.NEXT_PUBLIC_BAZAAR_WINDOWS_BUILD ?? "1.0.1-x64-unsigned") ===
      "1.0.1-x64-unsigned",
  },
} as const;
