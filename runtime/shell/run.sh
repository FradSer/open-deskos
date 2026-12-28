#!/usr/bin/env bash
set -euo pipefail

DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null && pwd -P)"
cd "$DIR"

if [ ! -f bin/odk-shell ] || [ ! -x bin/odk-shell ]; then
  echo 'Native Shell missing. Run pnpm run build in the source checkout.' >&2
  exit 1
fi

# Only a live session can read operator settings. A smoke run uses isolated data.
isolated=0
for arg in "$@"; do
  case "$arg" in --smoke|--version) isolated=1 ;; esac
done
if [ "$isolated" = 0 ] && [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi

export ODK_SHELL_ROOT="$DIR"
exec "$DIR/bin/odk-shell" "$@"
