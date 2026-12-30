#!/usr/bin/env bash
# Run from a linked checkout after CI. This creates an unpromoted deployment.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
sha=$(git rev-parse --verify HEAD)
if [[ "$sha" != "$(git rev-parse --verify origin/main)" ]] || ! git diff --quiet HEAD --; then
  echo 'Fetch origin/main and use a clean checkout at that commit.' >&2
  exit 1
fi
node -e 'if (require("./.vercel/project.json").projectName !== "bazaar") process.exit(1)'
# Only tracked files and the project link, never ignored local env or test fixtures.
stage=$(mktemp -d "${TMPDIR:-/tmp}/bazaar-web.XXXXXXXX")
trap 'find "$stage" -depth -delete' EXIT
git archive "$sha" | tar -x -C "$stage"
mkdir -p "$stage/.vercel"
cp .vercel/project.json "$stage/.vercel/"
(
  cd "$stage"
  "${VERCEL_CLI:-vercel}" deploy --prod --skip-domain --yes \
    --meta "gitCommitSha=$sha" --meta gitCommitRef=main \
    --env "BAZAAR_RELEASE_SHA=$sha" --build-env "BAZAAR_RELEASE_SHA=$sha"
)
