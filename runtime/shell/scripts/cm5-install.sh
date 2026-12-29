#!/usr/bin/env bash
# Run ON the CM5 (Debian/Ubuntu, arm64) inside the synced runtime/shell directory.
# Installs GTK and the Node service dependencies for the prebuilt native Shell,
# and registers a kiosk autostart entry backed by scripts/start-kiosk.sh.
set -euo pipefail

# Route planning before architecture detection or any host installation.
for argument in "$@"; do
  if [ "$argument" = --dry-run ] || [ "$argument" = --help ]; then
    exec node "$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/cm5-release.js" "$@"
  fi
done
if [ "$#" -gt 0 ]; then
  echo '{"dryRun":true,"executionAvailable":false,"error":"invalid_arguments"}'
  exit 64
fi

if [ "$(uname -m)" != "aarch64" ]; then
  echo "This installer targets arm64 (CM5). Current arch: $(uname -m)" >&2
  exit 1
fi

DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null && pwd -P)"
REPOSITORY_ROOT="$(CDPATH='' cd -- "${DIR}/../.." >/dev/null && pwd -P)"
PERSONAL_AGENT_SOURCE="${REPOSITORY_ROOT}/integrations/personal-agent"
source "${DIR}/scripts/cm5-personal-agent.sh"
cd "$DIR"

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if ! command -v sudo >/dev/null 2>&1; then
    echo "This installer needs root privileges: run as root or install sudo." >&2
    exit 1
  fi
  SUDO="sudo"
fi

if [ ! -x bin/odk-shell ] || [ -L bin/odk-shell ] || [ -L bin ]; then
  echo "Stage the Linux arm64 native Shell with cm5-stage-release.sh before installation." >&2
  exit 1
fi

echo "== checking the native graphics requirements =="
GRAPHICS=/opt/odk/graphics/current
HOST_TOOLS=(rsync python3 fontconfig unclutter mesa-utils)
if [ -e "$GRAPHICS" ] || [ -L "$GRAPHICS" ]; then
  "$GRAPHICS/run" /usr/bin/python3 -I scripts/check-mygo-libs.py
  $SUDO apt-get install -y --no-upgrade "${HOST_TOOLS[@]}" libglib2.0-bin
else
  $SUDO apt-get update || echo "apt-get update failed; using cached package indexes" >&2
  GTK_CANDIDATE="$(LC_ALL=C apt-cache policy libgtk-4-1 | awk '/Candidate:/ { print $2 }')"
  if [ -z "$GTK_CANDIDATE" ] || [ "$GTK_CANDIDATE" = "(none)" ] || ! dpkg --compare-versions "$GTK_CANDIDATE" ge 4.14; then
    echo "MyGo requires GTK 4.14 or later. This system offers ${GTK_CANDIDATE:-no candidate}." >&2
    exit 1
  fi
  $SUDO apt-get install -y "${HOST_TOOLS[@]}" libgtk-4-1 libepoxy0 libwebkitgtk-6.0-4 libgl1-mesa-dri libegl1 libgles2
  python3 -I scripts/check-mygo-libs.py

  echo "== installing Mali GPU userspace (firmware + libmali blob) =="
  if [ "${ODK_SKIP_GPU_USERSPACE:-0}" = "1" ]; then
    echo "skipped (ODK_SKIP_GPU_USERSPACE=1); check the graphics path on this host"
  elif ! "${DIR}/scripts/cm5-gpu-userspace.sh" install; then
    echo "warning: Mali userspace not installed; check the graphics path on this host" >&2
  fi
fi

echo "== installing the bundled CJK face for surfaces outside the Shell =="
# Debian images here ship no CJK font, so any document the Shell does not
# style itself (an external page, a packaged App under another theme) draws
# Chinese as tofu boxes. Register the release's own face instead of depending on
# a package repository; it carries GB2312 Han and CJK punctuation.
$SUDO install -D -m 0644 "${DIR}/assets/fonts/NotoSansSC-Regular.ttf" \
  /usr/local/share/fonts/odk/NotoSansSC-Regular.ttf
if ! $SUDO fc-cache -f >/dev/null 2>&1; then
  echo "warning: fc-cache failed; restart the session before expecting the CJK face" >&2
fi

echo "== provisioning the Personal Agent browser infrastructure =="
# Browser binaries are host tools. Never put them in an immutable release.
# A missing browser degrades one capability without blocking the Shell.
if ! $SUDO "${DIR}/scripts/cm5-agent-browser.sh" install; then
  echo "warning: agent-browser was not provisioned; the Personal Agent browser capability stays unavailable" >&2
  echo "  remedy: run 'sudo ${DIR}/scripts/cm5-agent-browser.sh install' and read its diagnostics" >&2
fi

resolve_target_user() {
  if [ "$(id -u)" -ne 0 ]; then
    id -un
    return
  fi
  if [ -n "${SUDO_USER:-}" ] && id "${SUDO_USER}" >/dev/null 2>&1; then
    printf '%s\n' "${SUDO_USER}"
    return
  fi
  local session_user
  session_user="$(loginctl list-sessions --no-legend 2>/dev/null | awk '$2 >= 1000 { print $3; exit }')"
  if [ -n "${session_user}" ] && id "${session_user}" >/dev/null 2>&1; then
    printf '%s\n' "${session_user}"
    return
  fi
  getent passwd 1000 | cut -d: -f1
}

TARGET_USER="$(resolve_target_user)"
if [ -z "${TARGET_USER}" ]; then
  echo "Could not determine the graphical kiosk user; set SUDO_USER and retry." >&2
  exit 1
fi
TARGET_HOME="$(getent passwd "${TARGET_USER}" | cut -d: -f6)"
TARGET_UID="$(id -u "${TARGET_USER}")"
TARGET_GID="$(id -g "${TARGET_USER}")"

# Ensure target user has access to DRM/GPU render nodes (/dev/dri/card*, /dev/dri/renderD128)
for group in video render; do
  if getent group "$group" >/dev/null 2>&1; then
    $SUDO usermod -a -G "$group" "${TARGET_USER}" || true
  fi
done

run_as_target_user() {
  local -a launch=(env)
  if [ "$(id -u)" -ne "${TARGET_UID}" ]; then
    launch=(runuser -u "${TARGET_USER}" -- env)
  fi
  # Both invocation paths need the kiosk user's package manager and graphical session.
  "${launch[@]}" \
    HOME="${TARGET_HOME}" \
    USER="${TARGET_USER}" \
    LOGNAME="${TARGET_USER}" \
    XDG_RUNTIME_DIR="/run/user/${TARGET_UID}" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${TARGET_UID}/bus" \
    DISPLAY="${DISPLAY:-}" \
    WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" \
    XAUTHORITY="${XAUTHORITY:-}" \
    PATH="${KIOSK_BIN:-${NODE_BIN:-/usr/local/bin}}:${NODE_BIN:-/usr/local/bin}:/usr/local/bin:/usr/bin:/bin" \
    COREPACK_ENABLE_PROJECT_SPEC=1 \
    "$@"
}

if ! TARGET_NODE="$(run_as_target_user sh -c 'command -v node')"; then
  echo "Could not locate Node for the kiosk user." >&2
  exit 1
fi
NODE_BIN="$(dirname "$(readlink -f "${TARGET_NODE}")")"

prepare_release_pnpm() {
  local declared version
  KIOSK_BIN="${NODE_BIN}"
  declared="$(run_as_target_user node -p "require('./package.json').packageManager")"
  if [ -x "${NODE_BIN}/corepack" ]; then
    KIOSK_BIN="${TARGET_HOME}/.local/lib/odk/bin"
    run_as_target_user mkdir -p "${KIOSK_BIN}"
    printf '#!/bin/sh\nexec "%s/corepack" pnpm "$@"\n' "${NODE_BIN}" | run_as_target_user tee "${KIOSK_BIN}/pnpm" >/dev/null
    run_as_target_user chmod 0755 "${KIOSK_BIN}/pnpm"
  fi
  if ! version="$(run_as_target_user pnpm --version)" || [ "pnpm@${version}" != "${declared}" ]; then
    echo "Install ${declared} or Corepack for the kiosk user." >&2
    return 1
  fi
}

install_p4_camera_mic() {
  echo "== configuring the ESP32-P4 camera and microphone link =="
  # The P4 native composite USB device exposes a UVC camera and a UAC microphone.
  $SUDO tee /etc/udev/rules.d/99-odk-p4-camera.rules >/dev/null <<'EOF'
SUBSYSTEM=="video4linux", ATTR{index}=="0", ATTRS{idVendor}=="303a", ATTRS{idProduct}=="7002", SYMLINK+="odk-p4-camera", GROUP="video", MODE="0660"
SUBSYSTEM=="tty", KERNEL=="ttyACM*", ATTRS{idVendor}=="1a86", ATTRS{idProduct}=="55d3", SYMLINK+="odk-p4-debug", GROUP="dialout", MODE="0660"
EOF
  $SUDO udevadm control --reload-rules
  $SUDO udevadm trigger --subsystem-match=video4linux
  $SUDO udevadm trigger --subsystem-match=tty

  if [ ! -e /dev/odk-p4-camera ]; then
    echo "ESP32-P4 camera video device not detected yet; connect the native USB data port and rerun udevadm trigger." >&2
  fi
}

install_p4_camera_mic

echo "== installing Node service dependencies =="
# Staging checks free space before the transfer. Re-check on the device: another
# job can consume the root filesystem between stage and dependency install.
INSTALL_MIN_FREE_MB="${ODK_STAGE_MIN_FREE_MB:-2500}"
FREE_MB="$(df -Pk "${PWD}" | awk 'NR==2 { print int($4 / 1024) }')"
if ! [[ "${FREE_MB}" =~ ^[0-9]+$ ]] || [ "${FREE_MB}" -lt "${INSTALL_MIN_FREE_MB}" ]; then
  echo "Insufficient root space for dependency install: ${FREE_MB} MiB available, ${INSTALL_MIN_FREE_MB} MiB reserved." >&2
  exit 1
fi
$SUDO chown -R "${TARGET_UID}:${TARGET_GID}" "${DIR}"
run_as_target_user node scripts/validate-shell.js "$DIR"
prepare_release_pnpm
run_as_target_user pnpm install --frozen-lockfile --prod

echo "== configuring borderless Openbox kiosk window manager =="
$SUDO mkdir -p /usr/share/themes/OpenDeskOS/openbox-3
$SUDO tee /usr/share/themes/OpenDeskOS/openbox-3/themerc >/dev/null <<'EOF'
border.width: 0
padding.width: 0
padding.height: 0
window.client.padding.width: 0
window.client.padding.height: 0
window.active.border.color: #000000
window.inactive.border.color: #000000
window.active.title.bg: flat solid
window.active.title.bg.color: #000000
window.inactive.title.bg: flat solid
window.inactive.title.bg.color: #000000
window.active.handle.bg: flat solid
window.active.handle.bg.color: #000000
window.inactive.handle.bg: flat solid
window.inactive.handle.bg.color: #000000
menu.border.width: 0
EOF

OPENBOX_CONFIG_DIR="${TARGET_HOME}/.config/openbox"
run_as_target_user mkdir -p "$OPENBOX_CONFIG_DIR"
chown -R "${TARGET_UID}:${TARGET_GID}" "$OPENBOX_CONFIG_DIR"
if [ -f "$OPENBOX_CONFIG_DIR/rc.xml" ]; then
  run_as_target_user sed -i 's/<name>.*<\/name>/<name>OpenDeskOS<\/name>/' "$OPENBOX_CONFIG_DIR/rc.xml"
  run_as_target_user sed -i 's/<keepBorder>yes<\/keepBorder>/<keepBorder>no<\/keepBorder>/g' "$OPENBOX_CONFIG_DIR/rc.xml"
fi

echo "== establishing the initial immutable Open DeskOS release =="
RUNTIME_ROOT="${ODK_RUNTIME_ROOT:-/opt/odk}"
RELEASES_DIR="${RUNTIME_ROOT}/releases"
RELEASE_ID="$(date -u '+%Y%m%dT%H%M%SZ')-$$"
RELEASE_DIR="${RELEASES_DIR}/${RELEASE_ID}"
# A failed installation must not leave a partial candidate on the root
# filesystem. Activation clears this duty once the transaction succeeds.
RELEASE_ACTIVATED=0
cleanup_partial_release() {
  if [ "${RELEASE_ACTIVATED:-0}" != 1 ] && [ -d "${RELEASE_DIR}" ]; then
    $SUDO rm -rf -- "${RELEASE_DIR}"
  fi
}
trap cleanup_partial_release EXIT
$SUDO install -d -o "${TARGET_UID}" -g "${TARGET_GID}" -m 0755 "${RELEASE_DIR}"
if [ "$(CDPATH='' cd -- "${DIR}" >/dev/null && pwd -P)" != "$(CDPATH='' cd -- "${RELEASE_DIR}" >/dev/null && pwd -P)" ]; then
  copy_shell_release_input "${DIR}/." "${RELEASE_DIR}/"
  echo "== sealing staged peripheral and experiment sources into the release =="
  for tree in peripherals integrations experiments .agents; do
    if [ -d "${REPOSITORY_ROOT}/${tree}" ]; then
      if [ "${tree}" = integrations ]; then
        copy_integrations_release_input "${REPOSITORY_ROOT}/${tree}/" "${RELEASE_DIR}/${tree}/"
      else
        copy_release_input "${REPOSITORY_ROOT}/${tree}/" "${RELEASE_DIR}/${tree}/"
      fi
    fi
  done
  run_as_target_user mkdir -p "${RELEASE_DIR}/android/app/src"
  copy_release_input "${REPOSITORY_ROOT}/runtime/android/app/src/main/" "${RELEASE_DIR}/android/app/src/main/"
  if [ -f "${REPOSITORY_ROOT}/DESIGN.md" ]; then
    run_as_target_user cp -a "${REPOSITORY_ROOT}/DESIGN.md" "${RELEASE_DIR}/DESIGN.md"
  fi
fi
prepare_personal_agent_release
run_as_target_user node -e "require('node:fs').writeFileSync('${RELEASE_DIR}/release.json', JSON.stringify({ id: '${RELEASE_ID}', schemaVersion: 1, createdAt: new Date().toISOString() }) + '\\n')"
$SUDO install -d -o "${TARGET_UID}" -g "${TARGET_GID}" -m 0755 "${RUNTIME_ROOT}/state/migrations/${TARGET_USER}"

KIOSK_UNIT_DIR="${TARGET_HOME}/.config/systemd/user"
run_as_target_user mkdir -p "$KIOSK_UNIT_DIR"
cat > "$KIOSK_UNIT_DIR/odk-shell.service" <<EOF
[Unit]
Description=Open DeskOS kiosk shell
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
EnvironmentFile=-%h/.config/odk/runtime.env
ExecStart=${RUNTIME_ROOT}/current/scripts/start-kiosk.sh
Restart=always
RestartSec=3
EOF
chown "${TARGET_UID}:${TARGET_GID}" "$KIOSK_UNIT_DIR/odk-shell.service"
chmod 0644 "$KIOSK_UNIT_DIR/odk-shell.service"
run_as_target_user systemctl --user daemon-reload
# Ignore terminal, closing and inactive sessions; use the first active X11 display.
# Read all properties together so they describe one session snapshot.
graphical_display() {
  local session properties display type active state key value
  for session in $(loginctl list-sessions --no-legend | awk -v user="${TARGET_USER}" '$3 == user && $2 >= 1000 { print $1 }'); do
    properties="$(loginctl show-session "${session}" -p Display -p Type -p Active -p State 2>/dev/null || true)"
    display=''; type=''; active=''; state=''
    while IFS='=' read -r key value; do
      case "$key" in
        Display) display="$value";;
        Type) type="$value";;
        Active) active="$value";;
        State) state="$value";;
      esac
    done <<< "$properties"
    if [ -n "$display" ] && [ "$type" = x11 ] && [ "$active" = yes ] && [ "$state" = active ]; then
      printf '%s' "$display"; return 0
    fi
  done
  return 0
}
GRAPHICAL_DISPLAY="$(graphical_display)"
if [ -n "${GRAPHICAL_DISPLAY}" ]; then
  run_as_target_user env DISPLAY="${GRAPHICAL_DISPLAY}" systemctl --user import-environment DISPLAY
fi
KIOSK_XAUTHORITY=""
if [ -f "${TARGET_HOME}/.Xauthority" ]; then
  KIOSK_XAUTHORITY="${TARGET_HOME}/.Xauthority"
fi
if [ -z "${DISPLAY:-}" ] && [ -n "${GRAPHICAL_DISPLAY}" ]; then
  export DISPLAY="${GRAPHICAL_DISPLAY}"
fi
if [ -z "${XAUTHORITY:-}" ] && [ -n "${KIOSK_XAUTHORITY}" ]; then
  export XAUTHORITY="${KIOSK_XAUTHORITY}"
fi

echo "== staging the required Personal Agent and Hosted Pi control components =="
stage_personal_agent_service || {
  echo "Required Personal Agent component could not be installed; check ALSA access and ${TARGET_HOME}/.config/odk/perosnal-agent.env, then re-run the installer." >&2
  exit 1
}
stage_task_host_service || {
  echo "Required Hosted Pi control component could not be installed; check ${TARGET_HOME}/.config/odk/pi-tasks.json and the release contents, then re-run the installer." >&2
  exit 1
}
stage_odk_link_service || {
  echo "Open DeskOS Link unit could not be staged; check the release contents, then re-run the installer." >&2
  exit 1
}

if [ -d "${RUNTIME_ROOT}/current" ]; then
  $SUDO env \
    ODK_RUNTIME_ROOT="${RUNTIME_ROOT}" \
    ODK_CANDIDATE_RELEASE="${RELEASE_DIR}" \
    ODK_KIOSK_USER="${TARGET_USER}" \
    ODK_KIOSK_UID="${TARGET_UID}" \
    ODK_KIOSK_HOME="${TARGET_HOME}" \
    ODK_KIOSK_NODE_BIN="${NODE_BIN}" \
    ODK_KIOSK_BIN_DIR="${KIOSK_BIN}" \
    ODK_KIOSK_DISPLAY="${GRAPHICAL_DISPLAY:-}" \
    ODK_KIOSK_XAUTHORITY="${KIOSK_XAUTHORITY}" \
    node "${DIR}/scripts/update-runtime.js"
else
  (cd "${RELEASE_DIR}" && run_as_target_user bash scripts/verify-release.sh)
  $SUDO node "${RELEASE_DIR}/scripts/validate-release.js" "${RELEASE_DIR}"
  $SUDO chown -R "root:${TARGET_GID}" "${RELEASE_DIR}"
  $SUDO chmod -R u+rX,g+rX,o-rwx,a-w "${RELEASE_DIR}"
  $SUDO ln -sfn "${RELEASE_DIR}" "${RUNTIME_ROOT}/current"
fi
# The release is now a protected rollback target. Keep it even if a later
# installer step fails; cleanup now belongs to the release-control process.
RELEASE_ACTIVATED=1
run_as_target_user env ODK_RUNTIME_ROOT="${RUNTIME_ROOT}" ODK_KIOSK_USER="${TARGET_USER}" \
  node "${RUNTIME_ROOT}/current/scripts/migrate-runtime.js"

REMOTE_BRIDGE_RELEASE="${RUNTIME_ROOT}/current/integrations/remote-bridge"
if [ -d "${REMOTE_BRIDGE_RELEASE}" ]; then
  echo "== installing Remote Bridge user service from active release =="
  BRIDGE_UNIT_DIR="${TARGET_HOME}/.config/systemd/user"
  run_as_target_user mkdir -p "$BRIDGE_UNIT_DIR"
  sed "s|__ODK_REMOTE_BRIDGE_DIR__|${REMOTE_BRIDGE_RELEASE}|g" \
    "${REMOTE_BRIDGE_RELEASE}/systemd/odk-remote-bridge.service" \
    > "$BRIDGE_UNIT_DIR/odk-remote-bridge.service"
  chown "${TARGET_UID}:${TARGET_GID}" "$BRIDGE_UNIT_DIR/odk-remote-bridge.service"
  chmod 0644 "$BRIDGE_UNIT_DIR/odk-remote-bridge.service"
  if ! run_as_target_user systemctl --user daemon-reload \
    || ! enable_user_unit odk-remote-bridge.service --now; then
    echo "Remote Bridge user service could not be activated for ${TARGET_USER}; verify the graphical user session and retry:" >&2
    echo "  check the unit with 'systemctl --user status odk-remote-bridge.service', then re-run the CM5 installer" >&2
  fi
fi

start_required_services || {
  echo "Required Personal Agent or Hosted Pi control service could not be started; check ${TARGET_HOME}/.config/odk/perosnal-agent.env and ${TARGET_HOME}/.config/odk/pi-tasks.json." >&2
  exit 1
}

AUTOSTART_DIR="${TARGET_HOME}/.config/autostart"
run_as_target_user mkdir -p "$AUTOSTART_DIR"
cat > "$AUTOSTART_DIR/odk-shell.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Open DeskOS Shell
Exec=sh -lc "systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY; systemctl --user restart odk-shell.service"
X-GNOME-Autostart-enabled=true
Terminal=false
EOF
chown "${TARGET_UID}:${TARGET_GID}" "$AUTOSTART_DIR/odk-shell.desktop"
chmod 0644 "$AUTOSTART_DIR/odk-shell.desktop"

echo "done. the graphical-session autostart activates the kiosk service resolving ${RUNTIME_ROOT}/current."
echo "logs: ~/.local/state/odk-shell/launcher.log"
echo "override resolution with ODK_SHELL_WIDTH / ODK_SHELL_HEIGHT in the environment."
