#!/bin/bash
# Verify only. Does not submit the image, launch Bazaar, or modify Keychain trust.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
if [[ $# != 2 || ! -f "$1" || ! "$2" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "Usage: bash desktop/verify-macos.sh path/to/Bazaar.dmg EXPECTED_TEAM_ID" >&2
  exit 2
fi

image="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
version=$(plutil -extract version raw -o - "$(dirname "$0")/package.json")
requirement="anchor apple generic and certificate leaf[subject.OU] = \"$2\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
codesign --verify --strict -R="$requirement and identifier \"kg.bazaar.desktop.dmg\"" "$image"
hdiutil verify -quiet "$image"
volume=$(mktemp -d "${TMPDIR:-/tmp}/bazaar-dmg.XXXXXXXX")
cleanup() {
  if [[ "$attached" == yes ]]; then hdiutil detach -quiet "$volume"; fi
  rmdir "$volume"
}
attached=no
trap cleanup EXIT
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$volume" "$image"
attached=yes
app="$volume/Bazaar.app"
[[ -d "$app" && ! -L "$app" && "$(readlink "$volume/Applications")" == /Applications ]]
codesign --verify --strict --deep -R="$requirement and identifier \"kg.bazaar.desktop\"" "$app"
plist="$app/Contents/Info.plist"
actual=$(plutil -extract CFBundleShortVersionString raw -o - "$plist")
[[ "$actual" == "$version" ]] || { echo "Expected $version, got $actual" >&2; exit 1; }
[[ "$(lipo -archs "$app/Contents/MacOS/Bazaar")" == arm64 ]]
for component in "$app" "$app"/Contents/Frameworks/*.app "$app"/Contents/Frameworks/*.framework; do
  codesign --verify --strict -R="$requirement" "$component"
  details=$(codesign -dvvv "$component" 2>&1)
  grep -Eq 'flags=.*runtime' <<<"$details"
  grep -q '^Timestamp=' <<<"$details"
  echo "Signed with hardened runtime and timestamp: ${component##*/}"
done
echo "Verified Bazaar $version arm64, macOS $(plutil -extract LSMinimumSystemVersion raw -o - "$plist")+"
xcrun stapler validate "$image"
spctl --assess --type open --context context:primary-signature -vv "$image"
spctl --assess --type execute -vv "$app"
shasum -a 256 "$image"
# Create the updater archive from the very same verified app, never an ad hoc build.
if [[ -n "${BAZAAR_VERIFIED_ZIP:-}" ]]; then
  [[ ! -e "$BAZAAR_VERIFIED_ZIP" && "$BAZAAR_VERIFIED_ZIP" == /*.zip ]]
  ditto -c -k --sequesterRsrc --keepParent "$app" "$BAZAAR_VERIFIED_ZIP"
fi
