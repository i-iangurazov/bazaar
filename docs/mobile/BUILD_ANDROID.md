# Android build

## Identity

- Application ID: `kg.bazaar.app`
- Version: `BAZAAR_ANDROID_VERSION_NAME` (default `1.0.0`)
- Build: `BAZAAR_ANDROID_VERSION_CODE` (default `1`)
- Minimum SDK: 26 (Android 8; required by native barcode scanning)
- Compile/target SDK: 36

## Direct distribution

Use the [direct distribution procedure](DIRECT_DISTRIBUTION.md#android-direct-apk) for bazaar.kg. Install Node 22, JDK 21, Android SDK 36 and build tools 35.0.0. Run `pnpm exec cap sync android` with the production environment before building the signed release APK. The generic sync command also touches iOS. A debug APK or Play bundle cannot substitute for the signed direct installer.

## Release signing

Never commit a keystore. Supply these only in the protected release environment:

```text
BAZAAR_ANDROID_KEYSTORE_PATH
BAZAAR_ANDROID_KEYSTORE_PASSWORD
BAZAAR_ANDROID_KEY_ALIAS
BAZAAR_ANDROID_KEY_PASSWORD
```

Add the release certificate SHA-256 fingerprint to `ANDROID_APP_LINK_SHA256_FINGERPRINTS` on the server. Multiple fingerprints are comma-separated. Add Firebase's `google-services.json` only in the protected build workspace; it is ignored by Git.

Keep the previous signed APK for upgrade checks. Compare the signed candidate with that known-good file before promotion. The verifier prints the version, build and file SHA-256, and does not publish anything.

```bash
node scripts/mobile/verify-direct-apk.mjs android/app/build/outputs/apk/release/app-release.apk "$PREVIOUS_SIGNED_APK"
```

Confirm a clean installation, an in-place upgrade, navigation after reconnect, and the device checks in the release record. Automatic link routing and notifications require their separate hosted configuration.
