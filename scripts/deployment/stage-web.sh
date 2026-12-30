#!/usr/bin/env bash
# Compatibility entry point. GitHub now creates the only production build.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
exec node scripts/deployment/verify-web-gate.mjs "$@"
