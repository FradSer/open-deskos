#!/usr/bin/env bash
# Run ON the CM5 after first bring-up (also runs on any host for a dry report).
# Emits one JSON document of release, service, session, and hardware evidence.
# Exit code is non-zero when a required base-shell check fails.
set -uo pipefail

SOURCE_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null && pwd -P)" || exit 1
DIR="$SOURCE_DIR"
ACTIVE_RUNTIME_DIR=""
cd "$DIR" || exit 1
RUNTIME_ROOT="${ODK_RUNTIME_ROOT:-/opt/odk}"
if [[ "$RUNTIME_ROOT" != /* ]]; then RUNTIME_ROOT="$SOURCE_DIR/$RUNTIME_ROOT"; fi

NAMES=()
OKS=()
REQUIRED=()
CLASSES=()
DETAILS=()
FAILURES=0

json_escape() {
  printf '%s' "$1" | LC_ALL=C tr '\000-\037' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

check() { # name ok(bool) required(bool) class detail
  NAMES+=("$1")
  OKS+=("$2")
  REQUIRED+=("$3")
  CLASSES+=("$4")
  DETAILS+=("$(json_escape "$5")")
  if [ "$3" = "true" ] && [ "$2" != "true" ]; then
    FAILURES=$((FAILURES + 1))
  fi
}

# Use the activation metadata checks without running an install or build.
release_target() {
  local link="$1" root target
  [ -L "$link" ] && [ -d "$link" ] || return 1
  root="$(readlink -f "${link%/*}")" || return 1
  target="$(readlink -f "$link")" || return 1
  [ "${target%/*}" = "${root}/releases" ] || return 1
  node -e '
    const fs = require("node:fs")
    const path = require("node:path")
    const { preflightRelease } = require("./scripts/lib/runtime-release")
    const result = preflightRelease(process.argv[1], {
      run: dir => ({ status: fs.statSync(path.join(dir, "package.json")).isFile() ? 0 : 1 }),
    })
    if (!result.ok) process.exitCode = 1
  ' "$target" || return 1
  printf '%s\n' "$target"
}

release_evidence() {
  local root="$RUNTIME_ROOT"
  local current="${root}/current"
  local previous="${root}/previous"
  local state_file="${root}/state/runtime-state.json"
  local active rollback
  active="$(release_target "$current")" || active=""
  rollback="$(release_target "$previous")" || rollback=""
  if [ -n "$active" ] && cd "$active"; then
    ACTIVE_RUNTIME_DIR="$active"
    DIR="$active"
    check "active-release" "true" "true" "runtime" "${active##*/} via ${current}"
  else
    check "active-release" "false" "true" "runtime" "missing or invalid release at ${current}; diagnostics use ${SOURCE_DIR}"
  fi
  if command -v systemctl >/dev/null 2>&1; then
    local kiosk_state kiosk_unit
    kiosk_state="$(systemctl --user is-active odk-shell.service 2>/dev/null || true)"
    kiosk_unit="${HOME}/.config/systemd/user/odk-shell.service"
    if [ "$kiosk_state" = "active" ] && [ -n "$ACTIVE_RUNTIME_DIR" ] &&
       [ -x "$ACTIVE_RUNTIME_DIR/scripts/start-kiosk.sh" ] && [ -r "$kiosk_unit" ] &&
       grep -Fxq "ExecStart=${current}/scripts/start-kiosk.sh" "$kiosk_unit"; then
      check "kiosk-release-launcher" "true" "true" "runtime" "odk-shell.service is active and resolves ${current} on restart"
    else
      check "kiosk-release-launcher" "false" "true" "runtime" "service=${kiosk_state:-unknown}; unit=${kiosk_unit}"
    fi
  else
    check "kiosk-release-launcher" "false" "true" "runtime" "systemctl is unavailable"
  fi
  if [ -n "$rollback" ] && [ "$rollback" != "$ACTIVE_RUNTIME_DIR" ]; then
    check "rollback-release" "true" "false" "runtime" "${rollback##*/} via ${previous}"
  else
    check "rollback-release" "false" "false" "runtime" "no distinct valid rollback release at ${previous}"
  fi
  if [ -r "$state_file" ]; then
    check "runtime-update-state" "true" "false" "runtime" "$(tr '\n' ' ' < "$state_file")"
  else
    check "runtime-update-state" "false" "false" "runtime" "no recorded runtime update state"
  fi
  if [ -d "${root}/state/migrations" ]; then
    local markers
    markers="$(find "${root}/state/migrations" -name '*.done' -type f 2>/dev/null | wc -l | tr -d ' ')"
    check "runtime-migrations" "true" "false" "runtime" "${markers} completed user-scoped migration marker(s)"
  else
    check "runtime-migrations" "false" "false" "runtime" "no runtime migration markers"
  fi
}

native_executable() {
  local executable="$DIR/bin/odk-shell"
  [ -f "$executable" ] && [ -x "$executable" ] &&
    [ "$(readlink -f "$executable" 2>/dev/null)" = "$executable" ] || return 1
  printf '%s\n' "$executable"
}

kiosk_running() {
  local executable pid
  [ -n "$ACTIVE_RUNTIME_DIR" ] || return 1
  executable="$(native_executable)" || return 1
  while IFS= read -r pid; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    [ "$(readlink -f "/proc/$pid/exe" 2>/dev/null)" = "$executable" ] || continue
    [ "$(readlink -f "/proc/$pid/cwd" 2>/dev/null)" = "$ACTIVE_RUNTIME_DIR" ] && return 0
  done < <(pgrep -u "$(id -u)" -f '[[:space:]]--kiosk([[:space:]]|$)' 2>/dev/null)
  return 1
}

service_evidence() {
  local unit="$1" required="$2" class="$3"
  if ! command -v systemctl >/dev/null 2>&1; then
    check "$unit" "false" "$required" "$class" "systemctl is unavailable"
    return
  fi
  local state
  state="$(systemctl --user is-active "$unit" 2>/dev/null || true)"
  case "$state" in
    active) check "$unit" "true" "$required" "$class" "systemd user service is active" ;;
    *) check "$unit" "false" "$required" "$class" "systemd user service state: ${state:-unknown}" ;;
  esac
}

stt_evidence() {
  local stt_port declared
  # Read the environment files in service order. Return only normalized ports and fixed labels.
  if ! read -r stt_port declared < <(node -e '
    const { existsSync, readFileSync } = require("node:fs")
    const { parseEnv } = require("node:util")
    function settings(name) {
      const file = process.argv[1] + "/" + name
      return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}
    }
    const shared = settings("runtime.env")
    const agent = { ...settings("voice-agent.env"), ...settings("perosnal-agent.env"), ...shared }
    const value = name => agent["ODK_PERSONAL_AGENT_STT_" + name] ?? agent["ODK_VOICE_AGENT_STT_" + name] ?? agent["ODK_VOICE_STT_" + name]
    const port = raw => /^\d{1,5}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 65535 ? Number(raw) : 0
    const bridge = port(shared.ODK_STT_PORT ?? "17840")
    function endpoint() {
      if (agent.ODK_STT_PORT !== undefined && !port(agent.ODK_STT_PORT)) return "invalid-port"
      if (value("URL")) {
        const url = URL.parse(value("URL"))
        if (!url || url.port === "0") return "invalid-url"
        return url.protocol === "http:" && url.hostname === "127.0.0.1" ? url.port || "80" : "explicit"
      }
      if (value("PROVIDER") === "aliyun" || agent.ODK_STT_PORT === undefined) return "cloud"
      return port(agent.ODK_STT_PORT) === bridge ? "derived" : port(agent.ODK_STT_PORT)
    }
    console.log(bridge, endpoint())
  ' "$1" 2>/dev/null); then
    check "stt-endpoint-consistency" "false" "false" "runtime" "could not read transcription settings"
    check "stt-bridge-listening" "false" "false" "runtime" "bridge port unavailable"
    return
  fi
  case "$declared" in
    invalid-port) check "stt-endpoint-consistency" "false" "true" "runtime" "ODK_STT_PORT must be a decimal port from 1 to 65535" ;;
    invalid-url) check "stt-endpoint-consistency" "false" "true" "runtime" "invalid ODK_PERSONAL_AGENT_STT_URL" ;;
    cloud) check "stt-endpoint-consistency" "true" "false" "runtime" "the Personal Agent uses the provider's default cloud endpoint" ;;
    explicit) check "stt-endpoint-consistency" "true" "false" "runtime" "the Personal Agent uses an explicit transcription endpoint" ;;
    derived) check "stt-endpoint-consistency" "true" "false" "runtime" "the Personal Agent derives port ${stt_port}" ;;
    "$stt_port") check "stt-endpoint-consistency" "true" "false" "runtime" "the declared loopback endpoint and the bridge agree on port ${stt_port}" ;;
    *) check "stt-endpoint-consistency" "false" "true" "runtime" "the Personal Agent uses port ${declared} while the bridge declares ${stt_port}" ;;
  esac
  if [ "$stt_port" = 0 ]; then
    check "stt-bridge-listening" "false" "false" "runtime" "invalid ODK_STT_PORT"
  elif command -v ss >/dev/null 2>&1 && ss -tln 2>/dev/null |
      awk -v endpoint="127.0.0.1:${stt_port}" '$4 == endpoint { found = 1 } END { exit !found }'; then
    check "stt-bridge-listening" "true" "false" "runtime" "the device-local bridge listens on 127.0.0.1:${stt_port}"
  else
    check "stt-bridge-listening" "false" "false" "runtime" "nothing listens on 127.0.0.1:${stt_port}"
  fi
}

# Device-local configuration invariants: one declaration per fact, nothing the release already
# decides, and no second installation of the runtime outside the immutable release. A host test
# cannot make these checks, because they are about what this machine actually declares.
configuration_evidence() {
  local config="${HOME}/.config/odk"
  local units="${HOME}/.config/systemd/user"
  if [ ! -d "$config" ]; then
    check "device-configuration" "false" "false" "runtime" "no ${config}; run this as the kiosk user to inspect device-local configuration"
    return
  fi
  local bot_env="${config}/perosnal-agent.env"
  if [ ! -f "$bot_env" ]; then bot_env="${config}/voice-agent.env"; fi
  local runtime_env="${config}/runtime.env"
  stt_evidence "$config"
  # A drop-in is merged after the unit's EnvironmentFile=, so a drop-in that repeats a variable the
  # env file already declares silently overrides it: the operator's edit would do nothing at all.
  local shadowed="" conf name
  for conf in "${units}"/*.service.d/*.conf; do
    [ -f "$conf" ] || continue
    for name in $(sed -n 's/^Environment=//p' "$conf" 2>/dev/null | tr ' ' '\n' | sed -n 's/=.*//p' | grep -E '^ODK_'); do
      if grep -qE "^${name}=" "$bot_env" "$runtime_env" 2>/dev/null; then shadowed="${shadowed} ${name}"; fi
    done
  done
  if [ -z "$shadowed" ]; then
    check "no-shadowed-configuration" "true" "true" "runtime" "no drop-in repeats a variable an env file already declares"
  else
    check "no-shadowed-configuration" "false" "true" "runtime" "a drop-in shadows an env file declaration:${shadowed}"
  fi
  local zombies
  zombies="$(find "$config" "$units" -maxdepth 2 \( -name '*.disabled' -o -name '*.before*' -o -name '*.orig' \) 2>/dev/null | tr '\n' ' ')"
  if [ -z "$zombies" ]; then
    check "no-zombie-config" "true" "false" "runtime" "no disabled or backed-up configuration left behind"
  else
    check "no-zombie-config" "false" "false" "runtime" "leftover configuration: ${zombies}"
  fi
  # The immutable release is the only source of runtime code. A second installation elsewhere can
  # bypass release rollback and the unit's read-only view of /opt/odk.
  if [ -e "${HOME}/.local/share/odk/personal-agent-releases" ]; then
    check "single-bot-installation" "false" "true" "runtime" "a Personal Agent is installed outside the immutable release"
  else
    check "single-bot-installation" "true" "false" "runtime" "runtime code exists only under the active release"
  fi
  local root="$RUNTIME_ROOT"
  local strays="" candidate
  for candidate in "$root"/integrations "$root"/src "$root"/scripts; do
    [ -e "$candidate" ] && strays="${strays} ${candidate}"
  done
  strays="${strays}$(find "$root" -mindepth 2 -maxdepth 4 -type d -name integrations 2>/dev/null | grep -v "^${root}/releases/" | grep -v "^${root}/staging/" | tr '\n' ' ')"
  # A configured remote Pi source that cannot answer makes the Pi Sessions page report no host for a
  # reason nothing names, so the report states whether the configured host actually answers.
  local pi_host=""
  if command -v systemctl >/dev/null 2>&1; then
    pi_host="$(systemctl --user show -p Environment odk-shell.service 2>/dev/null | tr ' ' '\n' | sed -n 's/^Environment=//; s/^ODK_PI_SSH_HOST=//p' | head -n1)"
  fi
  # show -p Environment does not repeat EnvironmentFile= declarations.
  if [ -z "$pi_host" ] && [ -r "$runtime_env" ]; then
    pi_host="$(sed -n 's/^ODK_PI_SSH_HOST=//p' "$runtime_env" | tail -n1)"
  fi
  if [ -z "$pi_host" ]; then
    check "pi-sessions-remote-source" "false" "false" "peripheral" "no ODK_PI_SSH_HOST declared, so Pi Sessions has no remote source"
  elif timeout 12 ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new "$pi_host" true >/dev/null 2>&1; then
    check "pi-sessions-remote-source" "true" "false" "peripheral" "${pi_host} answered SSH, so the remote Pi source can report"
  else
    check "pi-sessions-remote-source" "false" "false" "peripheral" "${pi_host} did not answer SSH; the remote Pi source reports no host until it does"
  fi
  # The Console path finds the desk's own Pi host through the descriptor the daemon publishes, so a
  # running host without one is a Console that reports no host for a reason nothing names.
  local runtime_dir="${XDG_RUNTIME_DIR:-}"
  local endpoint="${runtime_dir}/odk/hosted-pi/endpoint.json"
  local tasks_state=""
  command -v systemctl >/dev/null 2>&1 && tasks_state="$(systemctl --user is-active odk-pi-tasks.service 2>/dev/null || true)"
  if [ "$tasks_state" != "active" ]; then
    check "hosted-pi-endpoint" "false" "false" "runtime" "the Hosted Pi service is not active, so it publishes no endpoint"
  elif [ ! -r "$endpoint" ]; then
    check "hosted-pi-endpoint" "false" "false" "runtime" "the Hosted Pi service is active but published no endpoint at ${endpoint}"
  else
    local hosted_socket
    hosted_socket="$(grep -o '"socketPath":"[^"]*"' "$endpoint" | head -n1 | sed 's/.*:"//; s/"$//')"
    if [ -S "$hosted_socket" ]; then
      check "hosted-pi-endpoint" "true" "false" "runtime" "the published endpoint ${hosted_socket} is a live socket"
    else
      check "hosted-pi-endpoint" "false" "false" "runtime" "the published endpoint ${hosted_socket:-unknown} is not a live socket"
    fi
  fi
  if [ -z "$strays" ]; then
    check "no-stray-runtime-code" "true" "true" "runtime" "${root} holds only current, previous, releases, state and staging"
  else
    check "no-stray-runtime-code" "false" "true" "runtime" "runtime copies outside the release:${strays}"
  fi
}

# Read the display name without importing unrelated variables into the session checks.
os_release_name() {
  local line value pretty="" name=""
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      NAME=*|PRETTY_NAME=*) value="${line#*=}" ;;
      *) continue ;;
    esac
    case "$value" in
      \"*\") value="$(printf '%s' "${value:1:${#value}-2}" | sed -E 's/\\(["$`\\])/\1/g')" ;;
      \'*\') value="${value:1:${#value}-2}" ;;
    esac
    if [[ "$line" == PRETTY_NAME=* ]]; then
      pretty="$value"
    else
      name="$value"
    fi
  done < "$1"
  printf '%s' "${pretty:-${name:-unknown}}"
}

release_evidence

ARCH="$(uname -m)"
check "arch" "$([ "$ARCH" = "aarch64" ] && echo true || echo false)" "true" "hardware" "uname -m: ${ARCH}"

if [ -r /etc/os-release ]; then
  check "os-release" "true" "true" "hardware" "$(os_release_name /etc/os-release)"
else
  check "os-release" "false" "true" "hardware" "/etc/os-release not readable"
fi

SESSION="${XDG_SESSION_TYPE:-unknown}"
SESSION_DETAIL="XDG_SESSION_TYPE=${SESSION}; DISPLAY=${DISPLAY:-unset}; WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-unset}"
# An X11 desktop can answer over SSH even when all outputs are disconnected.
# Output headers give the dimensions after rotation. Prefer the active primary.
SCREEN_MODE=""
OUTPUT=""
MODE=""
if command -v xrandr >/dev/null 2>&1 && RANDR="$(LC_ALL=C xrandr --current 2>/dev/null)"; then
  screen_pattern='^Screen [0-9]+: .*current ([1-9][0-9]*) x ([1-9][0-9]*),'
  output_pattern='^([^[:space:]]+) connected (primary )?([1-9][0-9]*x[1-9][0-9]*)([+]-?[0-9]+|-[0-9]+){2}([[:space:]]|$)'
  while IFS= read -r line; do
    if [[ "$line" =~ $screen_pattern ]]; then
      SCREEN_MODE="${BASH_REMATCH[1]}x${BASH_REMATCH[2]}"
    elif [[ "$line" =~ $output_pattern ]] && [[ -z "$MODE" || -n "${BASH_REMATCH[2]:-}" ]]; then
      OUTPUT="${BASH_REMATCH[1]}"
      MODE="${BASH_REMATCH[3]}"
    fi
  done <<< "$RANDR"
fi
if [ -n "$SCREEN_MODE" ]; then
  check "session-type" "true" "true" "hardware" "$SESSION_DETAIL; an X display answered with mode ${SCREEN_MODE}"
elif [ "$SESSION" = "x11" ] || [ "$SESSION" = "wayland" ]; then
  check "session-type" "true" "true" "hardware" "$SESSION_DETAIL"
else
  check "session-type" "false" "true" "hardware" "$SESSION_DETAIL"
fi

if [ -n "$MODE" ]; then
  case "$MODE" in
    1920x1080|1080x1920|1920x1280|1280x1920) PANEL_OK="true" ;;
    *) PANEL_OK="false" ;;
  esac
  check "display-mode" "true" "true" "hardware" "active mode ${MODE} on ${OUTPUT}"
  check "panel-resolution" "$PANEL_OK" "true" "hardware" "active mode ${MODE} on ${OUTPUT}; expected 1920x1080/1920x1280 or rotated"
elif [ -n "$SCREEN_MODE" ]; then
  check "display-mode" "false" "true" "hardware" "X11 desktop ${SCREEN_MODE} has no active connected output"
  check "panel-resolution" "false" "true" "hardware" "no active connected output"
else
  check "display-mode" "false" "true" "hardware" "no active mode detected (needs X11 + xrandr; record manually on Wayland)"
  check "panel-resolution" "false" "true" "hardware" "undetected"
fi

if command -v glxinfo >/dev/null 2>&1; then
  RENDERER="$(glxinfo -B 2>/dev/null | grep 'OpenGL renderer' | head -n1 | cut -d: -f2- | sed 's/^ *//')"
  if [ -n "$RENDERER" ]; then
    check "gpu-renderer" "true" "true" "hardware" "$RENDERER (Mesa GLX path)"
  else
    check "gpu-renderer" "false" "true" "hardware" "glxinfo produced no renderer line"
  fi
else
  check "gpu-renderer" "false" "true" "hardware" "glxinfo not installed (mesa-utils); record manually"
fi

# Check EGL independently. A GLX string alone cannot identify the native drawing path.
if command -v es2_info >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
  EGL_DETAIL="$(es2_info 2>/dev/null | grep -E 'EGL_VENDOR|EGL_VERSION' | tr '\n' ';' | sed 's/;$//')"
  if [ -n "$EGL_DETAIL" ]; then
    case "$EGL_DETAIL" in
      *ARM*) check "egl-renderer" "true" "false" "hardware" "$EGL_DETAIL" ;;
      *) check "egl-renderer" "false" "false" "hardware" "$EGL_DETAIL" ;;
    esac
  else
    check "egl-renderer" "false" "false" "hardware" "es2_info could not initialise EGL on ${DISPLAY}"
  fi
else
  check "egl-renderer" "false" "false" "hardware" "es2_info unavailable or no DISPLAY; record manually"
fi

MALI_FIRMWARE="/lib/firmware/mali_csffw.bin"
MALI_BLOB_DIR="/usr/lib/aarch64-linux-gnu/libmali"
if [ -r "$MALI_FIRMWARE" ] && [ -d "$MALI_BLOB_DIR" ]; then
  mali_blobs=""
  for blob in "$MALI_BLOB_DIR"/*; do
    [ -e "$blob" ] || [ -L "$blob" ] || continue
    printf -v blob_name '%q' "${blob##*/}"
    mali_blobs+=" $blob_name"
  done
  check "mali-userspace" "true" "false" "hardware" "firmware $(sha256sum "$MALI_FIRMWARE" | cut -c1-12);${mali_blobs}"
else
  check "mali-userspace" "false" "false" "hardware" "no /lib/firmware/mali_csffw.bin or ${MALI_BLOB_DIR}"
fi

if [ -r /var/log/Xorg.0.log ]; then
  GLAMOR="$(grep -i 'glamor X acceleration enabled' /var/log/Xorg.0.log | tail -n1 | sed 's/^.*(II) //')"
  if [ -n "$GLAMOR" ]; then
    check "xorg-glamor" "true" "false" "hardware" "$GLAMOR"
  else
    check "xorg-glamor" "false" "false" "hardware" "no glamor acceleration line in Xorg log"
  fi
fi

if BGRA_DETAIL="$(bash "${DIR}/scripts/cm5-gpu-userspace.sh" verify 2>&1)"; then
  check "xorg-bgra-module" "true" "false" "hardware" "$BGRA_DETAIL"
else
  check "xorg-bgra-module" "false" "false" "hardware" "$BGRA_DETAIL"
fi

TOUCH="$(grep -iE 'Name=.*(touch|gt911|goodix|ilitek|elan)' /proc/bus/input/devices 2>/dev/null | sed 's/.*Name="//; s/"$//' | tr '\n' ';' )"
if [ -n "$TOUCH" ]; then
  check "touch-devices" "true" "true" "hardware" "$(printf '%s' "$TOUCH" | sed 's/;$//')"
else
  check "touch-devices" "false" "true" "hardware" "no touch-named evdev device in /proc/bus/input/devices"
fi

# Pure Go uses runtime loading for the graphics stack, so ldd cannot verify it.
if LIBRARIES="$(python3 -I "$DIR/scripts/check-mygo-libs.py" 2>&1)"; then
  check "shared-libs-complete" "true" "true" "runtime" "$LIBRARIES"
else
  check "shared-libs-complete" "false" "true" "runtime" "$LIBRARIES"
fi

if SHELL_BIN="$(native_executable)"; then
  if VERSION="$(node -p 'require("./package.json").version || ""' 2>/dev/null)" && [ -n "$VERSION" ] &&
     LABEL="$(timeout 10 "$SHELL_BIN" --version 2>/dev/null)" && [ "$LABEL" = "odk-shell $VERSION linux/arm64" ]; then
    check "shell-version" "true" "true" "runtime" "$LABEL"
  else
    check "shell-version" "false" "true" "runtime" "expected the release version for linux/arm64"
  fi

  if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    check "smoke-run" "false" "true" "runtime" "skipped: no display server in this session"
  elif [ "$(readlink -f "$DIR/run.sh" 2>/dev/null)" != "$DIR/run.sh" ] ||
       ! SMOKE="$(timeout 60 ./run.sh --smoke 2>/dev/null)"; then
    check "smoke-run" "false" "true" "runtime" "smoke command failed"
  elif [ "$SMOKE" = ODK_SHELL_SMOKE_OK ]; then
    check "smoke-run" "true" "true" "runtime" "$SMOKE"
  else
    check "smoke-run" "false" "true" "runtime" "no native frame confirmation"
  fi
else
  check "shell-version" "false" "true" "runtime" "no release-owned executable at bin/odk-shell"
  check "smoke-run" "false" "true" "runtime" "skipped: no release-owned Shell"
fi

DESKTOP_FILE="${HOME}/.config/autostart/odk-shell.desktop"
if [ -r "$DESKTOP_FILE" ] && grep -q "import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY" "$DESKTOP_FILE"; then
  check "graphical-session-autostart" "true" "true" "runtime" "${DESKTOP_FILE} imports active display environment before restarting kiosk service"
else
  check "graphical-session-autostart" "false" "true" "runtime" "${DESKTOP_FILE} is missing or does not import display environment"
fi

service_evidence "odk-shell.service" "true" "runtime"
if [ -n "$ACTIVE_RUNTIME_DIR" ] && [ "$(readlink -f "$RUNTIME_ROOT/current" 2>/dev/null)" != "$ACTIVE_RUNTIME_DIR" ]; then
  check "kiosk-process" "false" "true" "runtime" "active release changed during acceptance; repeat the report"
elif kiosk_running; then
  check "kiosk-process" "true" "true" "runtime" "active release native kiosk process is running"
else
  check "kiosk-process" "false" "true" "runtime" "no active native kiosk process found"
fi
service_evidence "odk-remote-bridge.service" "false" "peripheral"
configuration_evidence

MEM_TOTAL="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)"
MEM_AVAIL="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)"
check "memory-mb" "true" "false" "informational" "total ${MEM_TOTAL:-unknown} MB, available ${MEM_AVAIL:-unknown} MB"

# Report root headroom and retained artifacts. A full root blocks the next
# release even when every service is healthy, so the count is explicit.
DISK_ROOT="$RUNTIME_ROOT"
DISK_FREE_MB="$(df -Pk "$DISK_ROOT" | awk 'NR==2 { print int($4 / 1024) }' 2>/dev/null)"
DISK_RELEASES="$(find "$DISK_ROOT/releases" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l)"
DISK_STATE_MB="$(du -sm "$DISK_ROOT/state" 2>/dev/null | awk '{ print $1 }')"
DISK_MIN_MB="${ODK_STAGE_MIN_FREE_MB:-2500}"
DISK_OK="true"
if ! [[ "$DISK_FREE_MB" =~ ^[0-9]+$ ]] || [ "$DISK_FREE_MB" -lt "$DISK_MIN_MB" ]; then DISK_OK="false"; fi
check "root-disk-headroom" "$DISK_OK" "false" "informational" "${DISK_FREE_MB:-unknown} MiB free, ${DISK_MIN_MB} MiB reserved, ${DISK_RELEASES:-0} releases, state ${DISK_STATE_MB:-unknown} MiB"

printf '{\n  "generated_at": "%s",\n  "failures": %s,\n  "checks": [\n' \
  "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$FAILURES"
LAST=$(( ${#NAMES[@]} - 1 ))
for i in "${!NAMES[@]}"; do
  COMMA=","; [ "$i" -eq "$LAST" ] && COMMA=""
  printf '    {"name": "%s", "ok": %s, "required": %s, "class": "%s", "detail": "%s"}%s\n' \
    "$(json_escape "${NAMES[$i]}")" "${OKS[$i]}" "${REQUIRED[$i]}" \
    "$(json_escape "${CLASSES[$i]}")" "${DETAILS[$i]}" "$COMMA"
done
printf '  ]\n}\n'

[ "$FAILURES" -eq 0 ]
