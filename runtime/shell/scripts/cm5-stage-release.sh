#!/usr/bin/env bash
# Run from a development checkout. Stages one isolated source snapshot on CM5,
# then lets the device-owned installer build or update its immutable release.
set -euo pipefail

# Route planning before SSH, directory preparation, or the cleanup trap.
for argument in "$@"; do
  if [ "$argument" = --dry-run ] || [ "$argument" = --help ]; then
    exec node "$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/cm5-release.js" "$@"
  fi
done
if [ "$#" -gt 0 ]; then
  echo '{"dryRun":true,"executionAvailable":false,"error":"invalid_arguments"}'
  exit 64
fi

ROOT="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." >/dev/null && pwd -P)"
# shellcheck source=cm5-personal-agent.sh
source "${ROOT}/runtime/shell/scripts/cm5-personal-agent.sh"

# The contract suite runs once here, bound to the exact content digest, so the
# device gate can stay proportional to what only the device can prove.
if [ "${ODK_SKIP_HOST_PREFLIGHT:-0}" = 1 ]; then
  echo 'warning: ODK_SKIP_HOST_PREFLIGHT=1 skips the configured host test receipt' >&2
else
  node "${ROOT}/runtime/shell/scripts/release-host-preflight.js" --require
fi
TARGET="${ODK_CM5_TARGET:-cm5}"
REMOTE_ROOT="${ODK_RUNTIME_ROOT:-/opt/odk}"
STAGING_ID="${ODK_STAGING_ID:-$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM}"
STAGING_DIR="${REMOTE_ROOT}/staging/${STAGING_ID}"
STAGING_ROOT="${STAGING_DIR}/repo"

validate_service_runtime_source "${ROOT}/integrations"

# The target shell receives one command. Each argument below uses only the
# validated release root and a single, newly reserved directory name.
if [[ ! "$REMOTE_ROOT" =~ ^/[a-zA-Z0-9._/-]+$ ]] ||
   [[ ! "$STAGING_ID" =~ ^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$ ]]; then
  echo 'The staging location must be an absolute path with a single release ID.' >&2
  exit 64
fi
on_target() {
  ssh "${TARGET}" 'sh -s' <<< "$1"
}

# A release needs room for its staged source, its dependencies, and the sealed
# immutable copy. Refuse the transfer before a full root filesystem can leave a
# partial candidate. Keep this check before any SSH directory or rsync work.
MIN_FREE_MB="${ODK_STAGE_MIN_FREE_MB:-2500}"
FREE_MB="$(on_target "df -Pk '${REMOTE_ROOT}' | awk 'NR==2 { print int(\$4 / 1024) }'")" || {
  echo "Could not measure free space on ${TARGET}:${REMOTE_ROOT}" >&2
  exit 1
}
if ! [[ "${FREE_MB}" =~ ^[0-9]+$ ]] || [ "${FREE_MB}" -lt "${MIN_FREE_MB}" ]; then
  echo "Insufficient root space on ${TARGET}: ${FREE_MB} MiB available, ${MIN_FREE_MB} MiB reserved for a release. Clean old releases or state backups before staging." >&2
  exit 1
fi

# Check the candidate's library list before building or reserving a staging directory.
# On a stock host, the installer can still install the distribution packages.
ssh "${TARGET}" '
  graphics=/opt/odk/graphics/current
  if [ -e "$graphics" ] || [ -L "$graphics" ]; then
    exec "$graphics/run" /usr/bin/python3 -I -
  fi
' < "${ROOT}/runtime/shell/scripts/check-mygo-libs.py"

# The target never needs a Go compiler. Build in scratch space so a local desktop
# executable cannot enter a CM5 release, even when the checkout has a bin folder.
BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/odk-cm5.XXXXXXXX")"
STAGED=0
cleanup() {
  rm -rf -- "$BUILD_DIR"
  if [ "$STAGED" = 1 ]; then
    on_target "rm -rf -- '${STAGING_DIR}'" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
(
  cd "${ROOT}/runtime/shell"
  GOWORK=off GOFLAGS='' CGO_ENABLED=0 GOOS=linux GOARCH=arm64 \
    node scripts/build-shell.mjs --output-dir "$BUILD_DIR"
)
if [ "${ODK_SKIP_HOST_PREFLIGHT:-0}" != 1 ]; then
  node "${ROOT}/runtime/shell/scripts/release-host-preflight.js" --require
fi

on_target "mkdir -p '${REMOTE_ROOT}/staging' && mkdir '${STAGING_DIR}'"
STAGED=1
on_target "mkdir -p '${STAGING_ROOT}/runtime/shell' '${STAGING_ROOT}/runtime/android/app/src/main' '${STAGING_ROOT}/integrations' '${STAGING_ROOT}/experiments' '${STAGING_ROOT}/peripherals' '${STAGING_ROOT}/.agents' '${REMOTE_ROOT}/releases' '${REMOTE_ROOT}/state'"

rsync -a --delete --exclude node_modules --exclude .DS_Store --exclude '/bin' "${SHELL_BUILD_EXCLUDES[@]}" "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/runtime/shell/" "${TARGET}:${STAGING_ROOT}/runtime/shell/"
rsync -a --delete "$BUILD_DIR/" "${TARGET}:${STAGING_ROOT}/runtime/shell/bin/"
rsync -a --delete --exclude .DS_Store "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/runtime/android/app/src/main/" "${TARGET}:${STAGING_ROOT}/runtime/android/app/src/main/"
rsync -a --delete --exclude .DS_Store --exclude 'node_modules' "${SERVICE_RUNTIME_RELEASE_FILTERS[@]}" "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/integrations/" "${TARGET}:${STAGING_ROOT}/integrations/"
rsync -a --delete --exclude .DS_Store "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/experiments/" "${TARGET}:${STAGING_ROOT}/experiments/"
rsync -a --delete --exclude .DS_Store --exclude 'build/' --exclude 'managed_components/' --exclude 'node_modules' "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/peripherals/" "${TARGET}:${STAGING_ROOT}/peripherals/"
rsync -a --delete --exclude .DS_Store "${RELEASE_PRIVATE_EXCLUDES[@]}" \
  "${ROOT}/.agents/" "${TARGET}:${STAGING_ROOT}/.agents/"
rsync -a "${ROOT}/DESIGN.md" "${TARGET}:${STAGING_ROOT}/DESIGN.md"
on_target "cd '${STAGING_ROOT}/runtime/shell' && ODK_RUNTIME_ROOT='${REMOTE_ROOT}' bash scripts/cm5-install.sh"
