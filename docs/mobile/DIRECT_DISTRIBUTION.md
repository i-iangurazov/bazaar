# Bazaar installation

The localized installation section is available at `/#download`, `/kg#download` and `/en#download`. The existing `#mobile` section and all other landing content stay unchanged. [Apple Mac](https://www.apple.com/mac/) informed the compact row of device choices. Use the existing Espresso tabs and buttons and the shared PWA hook. Keep native installers separate from browser installation.

- Browser installation is available on the current device when its browser provides a prompt. Otherwise, show browser-specific instructions. For iPhone, use the public [Bazaar listing](https://apps.apple.com/kg/app/bazaar-pos/id6833508529).
- The installation section uses verified GitHub release assets via /downloads/. Only known filenames are accepted. A failed availability check falls back to browser installation. Set a platform build variable to "off" before building to disable its link. Keep binaries outside Git.
- Android uses NEXT_PUBLIC_BAZAAR_ANDROID_BUILD=1.0.2-7 (Bazaar-1.0.2-7.apk).
- Before public activation, verify the signature and checksum of the actual download. For build 7 the SHA-256 is `ade76d864ffd59bf75cf65aabe3f8e49e6479bee73a9009910c4982983523807`. A future build needs its own filename, size, display text and release verification. Never publish a test package. Hosting and distribution require separate authorization.
- The website and each hosted shell need a connection. Browser installation and desktop packaging do not accelerate database calls. Measure launch, login, cold catalogue, sale, printing and return with matched accounts, devices and network before making speed claims.

## Desktop

[Electron Forge](https://www.electronforge.io/) uses the existing Node ecosystem, Chromium and a single rendering target. [Tauri](https://v2.tauri.app/start/prerequisites/) would reduce bundled engine size but introduces Rust and platform-specific webview testing. Choose Forge for the first build. Revisit after recording installed size, memory and cold launch on the supported devices. The current build targets macOS on Apple silicon and Windows x64. No Intel Mac binary was built.

From `desktop/`, use Node 22.13+ and `npm ci`, then `npm test`. The root web project and all signing material stay outside the packaged source. Run `npm run make:mac` on macOS or `npm run make:windows` with NSIS 3 on PATH. Forge packages Windows binaries and the NSIS step creates the per-user installer using an explicit uninstall file list. [Squirrel.Windows](https://www.electronforge.io/config/makers/squirrel.windows) requires a Windows or Linux build host. Use the production origin for the signed builds. Browser profiles are separate. Avoid native bridges and arbitrary external protocols. Review the [Electron checklist](https://www.electronjs.org/docs/latest/tutorial/security) for each runtime upgrade.

Local DMGs use ad hoc signing. For public distribution provide the Developer ID Application identity in BAZAAR_DEVELOPER_ID and an existing notary keychain profile in BAZAAR_NOTARY_PROFILE in an authorized signing job. Verify the notarized application and staple and validate the final distribution image before release. Windows x64 can be delivered without a certificate. The current NSIS installer is unsigned. SmartScreen can warn and application control can block execution. Keep browser installation available. For a signed release, sign the packaged application before NSIS, then Authenticode-sign and timestamp the final executable. Verify with signtool. Do not ship test files. Version 1.0.1 needs a one-time installer upgrade. See the native update procedure below. Web changes load from the hosted origin. Retest profile retention, embedded browser updates, uninstall and rollback separately.

## macOS release check

Run `bash desktop/verify-macos.sh /path/to/Bazaar.dmg "$EXPECTED_APPLE_TEAM_ID"` on macOS with the intended team ID from your Apple Developer account. Use the final stapled image. The check mounts the image read-only, verifies the Developer ID signatures, application identity, version, Apple silicon architecture, timestamps and hardened runtime, then requires a notarization ticket and Gatekeeper approval of the image and app. It does not submit the image. Compare the printed SHA-256 with the actual download before publishing a link.

### Staging the desktop downloads

The listed builds are enabled by default. Publish the assets on the public bazaar-apps-1.0.2 release before enabling links. Confirm the size, content type and SHA-256 of the file actually served. Each platform checks only its active link. Failed requests leave the browser option available.

| Build variable and value | Release filename | SHA-256 |
| --- | --- | --- |
| `NEXT_PUBLIC_BAZAAR_MACOS_BUILD=1.0.2-arm64` | `Bazaar-1.0.2-arm64.dmg` | `4ed0460dfb645a1a5515352347083a7bf550c8fbe4af8dcd6ff9617e75aee3c1` |
| `NEXT_PUBLIC_BAZAAR_WINDOWS_BUILD=1.0.2-x64-unsigned` | `Bazaar-1.0.2-x64.exe` | `4ad2764595f345c9e084b83b9b87235835e86e3fd7142c82ce77fe44114f95ab` |

Use only the stapled DMG. Windows 1.0.2 is distributed unsigned. Real Windows installation and upgrade checks are pending with the owner. Keep all binaries outside Git.

## Android direct APK

Use JDK 21, SDK platform 36 and build tools 35.0.0. Provide the protected signing environment from [BUILD_ANDROID](BUILD_ANDROID.md). Use a build number higher than every prior direct release. Keep the same application ID and certificate. In a clean checkout run:

```sh
export BAZAAR_MOBILE_ENV=production MOBILE_APP_VERSION=1.0.2 MOBILE_BUILD_NUMBER=7
export BAZAAR_ANDROID_VERSION_NAME="$MOBILE_APP_VERSION" BAZAAR_ANDROID_VERSION_CODE="$MOBILE_BUILD_NUMBER"
pnpm exec cap sync android
(cd android && ./gradlew --max-workers=1 :app:assembleRelease)
apk=android/app/build/outputs/apk/release/app-release.apk
node scripts/mobile/verify-direct-apk.mjs "$apk" "$PREVIOUS_SIGNED_APK"
```

Set PREVIOUS_SIGNED_APK to the path of the last trusted direct APK. The verifier checks both signatures, signing identity, version ordering, alignment, network settings, embedded logo and retry target. The default SDK build tools version is 35.0.0. Override it with ANDROID_BUILD_TOOLS_VERSION when needed. A Play-signed test installation may use another certificate. Verify [App Links](https://developer.android.com/training/app-links/configure-assetlinks) for the direct certificate and the protected Firebase setup before promising automatic link routing or push notifications. Do not change the iOS project or publish to Google Play.

## Native updates from 1.0.2

The installed 1.0.1 binaries cannot read feeds. Distribute the new EXE, notarized DMG or signed APK once, over the existing installation. Keep the same bundle IDs, app name, signing identities and user-data paths. No uninstall. Move the Mac app into Applications before launching. Hosted web updates remain independent. There is no iOS updater here.

- Desktop checks 15 seconds after launch and every six hours while running. One application window must be focused for the restart prompt. “Later” defers the reminder. Never terminate work to force an update.
- Windows x64 checks a detached Ed25519 signature over the platform-specific version, size and SHA-256. This is separate from Authenticode. The bundled public key must stay stable. Back up the private signing key outside Git in an encrypted release vault before rollout. The generator uses BAZAAR_UPDATE_KEY or the private file under the macOS user’s Library/Application Support/Bazaar Release. Never copy it to staging, the packaged app, CI logs or public storage. Losing the key requires a manual trust migration. The per-user NSIS installer waits for the requesting PID, stages the new files alongside the old tree and restores the old folder on a failed rename. Test a locked installation, full disk, cancellation and profile retention on Windows.
- macOS uses [Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater) with a [static Squirrel.Mac feed](https://github.com/Squirrel/Squirrel.Mac). The ZIP contains the signed app taken from the verified notarized DMG. Squirrel can finish a staged update on normal quit. Do not run from a mounted image.
- Production Android checks after launch and every six hours while in the foreground, with a shorter retry after failures. It asks before using a metered connection. The APK must have a newer build number, correct size, hash, package name, version and the same signing certificate. [Android controls install permission](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls()). Permission changes may kill the activity. A ten-minute record allows one return to installation after rechecking the cached package. The system installer always remains in control.

### Stage a release

Build each required platform. Increase the desktop version and Android build number for new releases. Use an empty directory outside the repository. Put only the verified candidate installers in it with the exact names used below. Run only the applicable commands from the repository root.

```sh
# Bazaar-1.0.2-x64.exe must match desktop/out/make
node scripts/mobile/prepare-updates.cjs windows "$RELEASE_DIR"
# Bazaar-1.0.2-arm64.dmg must be signed, notarized and stapled
node scripts/mobile/prepare-updates.cjs macos "$RELEASE_DIR" "$EXPECTED_APPLE_TEAM_ID"
# Bazaar-1.0.2-7.apk must upgrade the last trusted release
node scripts/mobile/prepare-updates.cjs android "$RELEASE_DIR" "$PREVIOUS_SIGNED_APK"
```

The commands prepare local metadata only. For an authorized rollout, publish the versioned binaries and generated Mac ZIP to the public GitHub release named bazaar-apps-VERSION. Verify every public download against its local hash and install it in isolation. Then promote the individual generated windows.json, macos.json and android.json files to public/updates/ in a reviewed site deployment. Clients use https://www.bazaar.kg/updates/ with these names. Update the separate website installer manifest, release path, labels and tests for new visitors. Never reuse a version or replace an existing asset. Pause a rollout by reverting its feed to the previous known-good manifest. This cannot revoke a downloaded update or downgrade an installation. Ship a higher fixed version for affected users.

Run npm test in desktop and :app:testDebugUnitTest in android. Before release, test an actual N to N+1 update with local isolated feeds, preserving a profile marker. Include metered approval, permission denial and process recreation on Android. Confirm an unavailable feed, an invalid signature or a broken download leaves the installed app usable. Keep test feeds and private keys outside the site.

## Release evidence

Before enabling direct links, run fresh installation and upgrade tests on each target. Cover login and logout, stock search, barcode/photo input, PDF opening and printing, download/export, checkout, offline recovery, links and rejected permissions. Use isolated records. Verify HTTPS redirects, MIME type, download sizes and SHA-256 against the signed artifacts from the same release. Keep the previous known-good release available. Production changes, signing service uploads and paid services require approval.

## Earlier prototype checks, 2026-12-30

The prototype landing and shipment demo tested here were withdrawn. These results do not certify the current page.

Local checkout based on d1700e49. No website deployment, customer database writes or iOS changes.

- The optimized Next build and its type check passed. Lint on touched components and i18n:check passed. Four targeted Vitest suites passed (36 tests). Two Node desktop policy tests passed. No remote CI run.
- Desktop and mobile Chrome in 9 viewport, locale and theme combinations, plus 3 iPhone-size WebKit runs. Checked the 4-step simulation, stock and cost arithmetic, slider extremes, installation tab selection, keyboard focus, locale-specific URLs, visible images, FAQ, plans and signup/login links. Inspected the stage before and after adjustment, at rest and in transition. The first proposal covered a retail line with the shoe. The final composition clears it. Narrow layouts use the phone alone. Included reduced motion at 320px. These are emulated viewports.
- Fresh local Chrome profile received beforeinstallprompt and returned zero Page.getInstallabilityErrors. Dismissal tested with an injected browser event. No operating system PWA installation or live payment test. Local first contentful paint was 104 to 312 ms across 9 Chrome visits. These are single local observations without network throttling or third-party analytics, not a customer performance guarantee.
- Windows x64. Verified NSIS payload structure and archive test for 77 files, including the x64 executable and app.asar. No Windows machine, Authenticode identity, installation, runtime or upgrade verification in this session.
- macOS Apple silicon. hdiutil verified and mounted the image read-only. codesign verified the ad hoc bundle inside the image and the packaged JS archive matched. A fresh packaged application profile reached the hosted login in 6,957 ms once, reloaded successfully and exposed no Node require in the renderer. Sandbox, context isolation and web security were enabled. No Developer ID, notarization, Intel binary or external Mac upgrade verification.
- The hosted sign-in screens were inspected without entering credentials. Fiscal operations, camera, printing, real-device input, customer workflows and offline mutation recovery remain unverified. Recheck the final binaries on their target platforms before distribution.
- On a second fresh profile the packaged macOS app took 1,513 ms to the password input. Two headless Chrome starts to the same hosted page measured 1,454 and 1,662 ms. The samples include profile creation, process startup, redirects, TLS and rendering. Different launch modes and changing network/cache state preclude a speedup claim.
- Direct Android APK 1.0.1 (5) on a disposable Android 13 ARM64 emulator, 720 × 1560, WebView 101. Verified release certificate against 1.0.0 (1), v2 signature, zip alignment, package ID, HTTPS dashboard and versioned client identifier. Tested installing 1.0.0 and upgrading in place, then uninstalling and installing 1.0.1 from scratch. The activity reported 1,194 and 1,232 ms respectively. These are activity start times, not time to an interactive web login. Visual inspection found status bar overlap and a hidden password input in earlier builds. Verified the final login screen after both paths, with the keyboard open and dismissed. No physical device or Android 15+ run. No Firebase file was provided and the public assetlinks.json returned an empty array.

## Follow-up verification · desktop 1.0.1 and browser installation

Used a fresh PostgreSQL 16 cluster on loopback with repository migrations and synthetic records. Test clients used a separate local server, profile and Electron package. The QA package substitutes the loopback origin for the hosted site in the policy only. The distribution builds still require HTTPS on www.bazaar.kg.

- The macOS test app signed in, opened a register shift, matched barcode 1234567890128 by keyboard input, selected the base product and completed one cash sale for 4,500 KGS. Full return SR-000001 references S-000001. In the first store, 38 → 37 → 38. In the second store, 43 throughout the observed before and after states. Database movements were SALE −1 and RETURN +1. Downloaded both PDF receipts and verified the CSV export contained all 20 distinct SKUs with SKU-001 back at 38.
- In 1.0.0 the initial window reservation for the return PDF was denied. The fallback could still open a blob. In 1.0.1 the trusted popup handler can reserve about:blank without making it a general navigation destination. The same profile reopened signed in after the fix. Opened both print previews from the journal, visually verified the sale and return documents and observed one print call each. Intercepted the final print call before the OS dialog. No physical print or fiscal submission. Camera denial and retry after a refused connection used simulated dialog responses. Retry restored the dashboard, not an interrupted transaction.
- The first QA server used different login and redirect hosts. Sign-out cleared access but the UI stayed on the dashboard until reloading. Retested with matching localhost origin and auth callback. Sign-out returned immediately to /login and a subsequent protected navigation redirected to login. Keep the exact canonical origin in release settings.
- Rebuilt both desktop packages as 1.0.1. Mounted the read-only DMG, verified the ad hoc signature and payload, tested the 77-file NSIS archive, extracted both app.asar archives and compared main and policy byte-for-byte with source. Recomputed SHA-256 checksums. Desktop policy suite passed 3 tests. The Mac release candidate reached the hosted password field in 6,995 ms on a fresh profile and reloaded. No hosted sign-in. Windows installation, public signing, notarization, and production file hosting remain outstanding.
- Installed the local PWA through the Chrome DevTools Protocol in a disposable Chrome profile. Default automation launched a browser tab. With the profile's standalone display preference selected, verified standalone mode, sign-in, opening the 20-item catalog (840 ms to the test product in one local run), closing the window, relaunching signed in, sign-out and uninstall. The existing production PWA was left in place. This does not test the native confirmation dialog by hand.

## Android 16 · direct APK 1.0.1 (6)

- On an isolated Android 16 ARM64 emulator (720 × 1560, WebView 133), build 5 started offline with a broken icon. Retry left the app for a browser on the local error page. The Android build now embeds the icon and retries the configured dashboard, without repeating an interrupted transaction. The iOS shell and shared source assets were untouched.
- Verified the release APK against build 5 with verify-direct-apk.mjs, including the signing certificate, alignment and packaged configuration. Rejected build 5 with its old error page and an update using the same version code. Installed the release over 5 and from scratch. Measured activity startup at 1,415 ms and 1,797 ms, respectively. Confirmed offline branding, recovery to the hosted login in the app, keyboard focus and dismissal. No production login.
- For authenticated checks, used a separate debug APK pointed at a disposable HTTPS server with a test-only local CA and synthetic PostgreSQL data. Denied camera access, entered barcode 1234567890128 manually and completed sale S-000002 and its full return SR-000002. Stock 38 → 37 → 38, second store 43 throughout. Verified one 4,500 KGS cash payment and one linked refund. Previewed both PDFs in Android Print. No physical print or external recipient.
- Rechecked cancellation from the chooser and exiting Print. Both removed the temporary file without showing a browser fallback message. Android cannot confirm paper output from the chooser. Web fixes require a separate site release. No physical Android checks, release push verification, or public binary hosting.
- In the mobile sales history, a linked refund appeared as a second cash payment. Aligned the payment summary and filter with the sell journal and labelled refunds separately in details. Rechecked both synthetic receipts on the rebuilt server. Verified Russian light and forced dark rendering in the WebView. No financial writes by this presentation fix. The optimized build with type checks, targeted lint, translation validation, five suites (64 tests) and three artifact checksums passed.

## Local macOS upgrade

Mounted the 1.0.0 and 1.0.1 arm64 images read-only, verified each bundle with codesign and replaced the app at the same temporary path. Both packaged versions reached the hosted password field. A test-only localStorage marker survived the replacement in a disposable profile. Removed the test profile and bundles. This verifies local ad hoc replacement only. No credentials entered, Developer ID signature, notarization, Gatekeeper test on another Mac or automatic updater.

## Current installation section verification

- Compared with origin/main at d1700e49. Removing the single component and import leaves the original MarketingLanding byte for byte. The original localized marketing JSON, social images, CSS, navigation and page metadata are unchanged.
- Local optimized build, type checking, targeted lint, i18n, six web suites (50 tests), and three desktop policy tests passed. In Chrome and WebKit at 320–1440 px, inspected RU, KG and EN, both themes, keyboard focus and touch. Checked platform selection and an actual APK download through the isolated server. Its SHA-256 matched the signed file. A simulated 404 removed the APK link. The Kyrgyzstan App Store listing returned HTTP 200 for Bazaar POS.
- No production deployment or external binary hosting. Without an enabled desktop package, visitors receive browser installation. WebKit and phone-sized Chrome are browser tests, not physical devices.


## Developer ID release, 1.0.1

Apple accepted the arm64 DMG. Attached and validated its ticket. Gatekeeper accepted the DMG and the mounted application. Checked all nine bundle and framework signatures, hardened runtime, secure timestamps and minimum macOS version 13. The verifier rejected the unsigned local image, an incorrect team ID and the signed image before stapling.

Replaced 1.0.0 (local) with 1.0.1 (notarized) at the same temporary path. The isolated profile marker persisted and both reached the login form. Single observations from launch through the packaged test harness to the password field were 6,868 ms and 4,689 ms respectively. These include network time and do not establish a speed improvement. No production sign-in. The Windows 1.0.1 installer contained all 73 expected app files, byte-identical to the packaged output. The uninstall list covered all 73. File names matched the previous installer. No Windows runtime test.

The isolated optimized installation page served the APK, notarized DMG and unsigned EXE on loopback. Desktop Chrome downloaded each file and all three SHA-256 values matched. A 404 for Android and HTML responses for both desktop installers hid the download links. Checked 11 Chrome/WebKit viewport, language and theme combinations, from 320 to 1440 px, including touch, keyboard, browser fallback and the iPhone destination. The App Store link resolved to Bazaar POS. Windows installation remains unverified. None of these checks publish a file.

## 1.0.2 update verification

- A signed, isolated Apple silicon test app used the updater against a local static feed. Squirrel downloaded the ZIP, installed 1.0.3 over 1.0.2 and relaunched with the profile marker intact. Focus and confirmation were automated. This test does not cover the public hosting path, a notarized 1.0.2 release or manual interaction with the Mac prompt.
- On an isolated Android 11 ARM64 emulator the test APK upgraded from 1.0.2 (7) to 1.0.3 (8) through the device installer. Android killed the process when the permission changed. With the resume fix, the install prompt returned without a second download. Verified the marker in internal storage and reopened the new version. The local feed, local TLS certificate and test package were confined to a disposable QA build. Separately verified the signed release APK against the 1.0.1 certificate.
- Windows x64 passed the NSIS archive test and the local signed metadata and binary validation check. The handoff to the installer was simulated on macOS. Installation, relaunch and rollback on a real Windows machine remain unverified.
