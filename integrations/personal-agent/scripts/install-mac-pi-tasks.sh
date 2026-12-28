#!/bin/sh
# Stage a macOS Hosted Pi host from a full Open DeskOS checkout.
# Staging writes private files only. It never loads the LaunchAgent and never
# starts the task daemon. Loading the agent is a separate authorized step.
set -eu

PROG=odk-pi-tasks
CONFIG_TMP=''
HELPER_TMP=''
PLIST_TMP=''

fail() { printf '%s: %s\n' "$PROG" "$1" >&2; exit 2; }

cleanup() {
  for temporary in "$CONFIG_TMP" "$HELPER_TMP" "$PLIST_TMP"; do
    if [ -n "$temporary" ]; then rm -f "$temporary"; fi
  done
}
trap cleanup 0
trap 'exit 2' HUP INT TERM

usage() {
  cat <<'EOF'
Usage: install-mac-pi-tasks.sh --home DIR --personal-agent-dir DIR --node-bin DIR
                               --root DIR [--root DIR ...] [--ssh-host HOST]
                               [--dry-run] [--force]

Stage a macOS Hosted Pi host. Every path must be absolute.
Staging never loads the LaunchAgent and never starts the task daemon.

  --home                 Target user home directory.
  --personal-agent-dir   integrations/personal-agent inside a full checkout.
  --node-bin             Stable directory containing node. Per-shell fnm paths are refused.
  --root                 Approved development root. Repeat up to 16 times.
  --ssh-host             SSH destination for the CM5 target sample. Default user@mac-host.
  --dry-run              Print the staging plan without writing any file.
  --force                Replace an existing private pi-tasks.json.
EOF
}

# Escape for sed replacement text, JSON strings, plist XML text, and shell
# double-quoted strings. Each context needs its own escaping; chaining the
# context escape through sed_literal keeps the result literal in a replacement.
sed_literal() { sed -e 's/[\\&#]/\\&/g'; }
json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
shell_escape() { printf '%s' "$1" | sed -e 's/[\\"$`]/\\&/g'; }
sh_replacement() { shell_escape "$1" | sed_literal; }
xml_replacement() { xml_escape "$1" | sed_literal; }
emit_string() { printf ',"%s":"%s"' "$1" "$(json_escape "$2")"; }

strip_slash() {
  value="$1"
  while [ "$value" != "/" ] && [ "${value%/}" != "$value" ]; do value="${value%/}"; done
  printf '%s' "$value"
}

valid_absolute() {
  case "$1" in /*) ;; *) return 1 ;; esac
  if printf '%s' "$1" | LC_ALL=C grep -q '[[:cntrl:]]'; then return 1; fi
  if printf '%s' "$1" | grep -Eq '(^|/)\.\.(/|$)'; then return 1; fi
  return 0
}

check_dir() { [ -d "$1" ] || fail "$2 is not a directory: $1"; }

ROOTS_LIST=''
ROOT_COUNT=0

add_root() {
  raw="$(strip_slash "$1")"
  valid_absolute "$raw" || fail "invalid development root: $raw"
  check_dir "$raw" 'development root'
  case "$raw" in /opt/odk|/opt/odk/*) fail "reserved development root: $raw" ;; esac
  if printf '%s\n' "$ROOTS_LIST" | grep -Fxq "$raw"; then fail "duplicate development root: $raw"; fi
  ROOT_COUNT=$((ROOT_COUNT + 1))
  ROOTS_LIST="${ROOTS_LIST}${raw}
"
}

HOME_DIR=''
CHECKOUT=''
NODE_BIN=''
SSH_HOST='user@mac-host'
SSH_SEEN=0
DRY_RUN=0
FORCE=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --home)
      [ "$#" -ge 2 ] || fail '--home needs a value'
      [ -z "$HOME_DIR" ] || fail 'duplicate --home'
      HOME_DIR="$2"; shift 2 ;;
    --personal-agent-dir)
      [ "$#" -ge 2 ] || fail '--personal-agent-dir needs a value'
      [ -z "$CHECKOUT" ] || fail 'duplicate --personal-agent-dir'
      CHECKOUT="$2"; shift 2 ;;
    --node-bin)
      [ "$#" -ge 2 ] || fail '--node-bin needs a value'
      [ -z "$NODE_BIN" ] || fail 'duplicate --node-bin'
      NODE_BIN="$2"; shift 2 ;;
    --ssh-host)
      [ "$#" -ge 2 ] || fail '--ssh-host needs a value'
      [ "$SSH_SEEN" -eq 0 ] || fail 'duplicate --ssh-host'
      SSH_SEEN=1
      SSH_HOST="$2"; shift 2 ;;
    --root)
      [ "$#" -ge 2 ] || fail '--root needs a value'
      add_root "$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown option: $1" ;;
  esac
done

HOME_DIR="$(strip_slash "$HOME_DIR")"
CHECKOUT="$(strip_slash "$CHECKOUT")"
NODE_BIN="$(strip_slash "$NODE_BIN")"

[ -n "$HOME_DIR" ] || fail 'missing --home'
[ -n "$CHECKOUT" ] || fail 'missing --personal-agent-dir'
[ -n "$NODE_BIN" ] || fail 'missing --node-bin'
[ "$ROOT_COUNT" -ge 1 ] || fail 'at least one --root is required'
[ "$ROOT_COUNT" -le 16 ] || fail 'at most 16 development roots are allowed'

for value in "$HOME_DIR" "$CHECKOUT" "$NODE_BIN"; do
  valid_absolute "$value" || fail "path must be absolute, safe and free of parent segments: $value"
done
check_dir "$HOME_DIR" 'home'
check_dir "$CHECKOUT" 'personal agent directory'
check_dir "$NODE_BIN" 'Node bin directory'
[ -x "$NODE_BIN/node" ] || fail "node is not executable: $NODE_BIN/node"
# A LaunchAgent outlives the shell that installed it. A per-shell version
# manager path disappears on the next login and leaves an agent that cannot start.
case "$NODE_BIN" in *fnm_multishells*) fail "Node bin is unstable across login shells: $NODE_BIN" ;; esac
# GNU stat can print filesystem details before rejecting the BSD format.
owner="$(stat -f %u "$HOME_DIR" 2>/dev/null)" ||
  owner="$(stat -c %u "$HOME_DIR" 2>/dev/null)" ||
  fail 'cannot verify home owner'
[ "$owner" = "$(id -u)" ] || fail "home is owned by another user: $HOME_DIR"
if ! printf '%s' "$SSH_HOST" | grep -Eq '^([A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$'; then
  fail "invalid --ssh-host: $SSH_HOST"
fi

for required in src/task-daemon.mjs src/task-cli.mjs launchd/com.odk.pi-tasks.plist \
                systemd/pi-task-control.sh docs/task-targets.mac.example.json; do
  [ -f "$CHECKOUT/$required" ] || fail "checkout is missing $required"
done
SHELL_SRC="$(dirname "$(dirname "$CHECKOUT")")/runtime/shell/src"
[ -f "$SHELL_SRC/plugin-host.js" ] || fail 'checkout is missing runtime/shell/src modules'

ROOTS_JSON=''
while IFS= read -r root; do
  if [ -z "$root" ]; then continue; fi
  escaped="$(json_escape "$root")"
  if [ -z "$ROOTS_JSON" ]; then ROOTS_JSON="\"$escaped\""; else ROOTS_JSON="$ROOTS_JSON,\"$escaped\""; fi
done <<ROOTS
$ROOTS_LIST
ROOTS

CONFIG_DIR="$HOME_DIR/.config/odk"
CONFIG="$CONFIG_DIR/pi-tasks.json"
STATE_DIR="$HOME_DIR/.local/state/odk/pi-tasks"
SOCKET_DIR="$HOME_DIR/.local/run/odk/pi-tasks"
SOCKET_PATH="$SOCKET_DIR/control.sock"
RUNTIME_DIR="$HOME_DIR/.local/run/odk/runtime"
HELPER_DIR="$HOME_DIR/.local/bin"
HELPER="$HELPER_DIR/odk-pi-task-control"
AGENT_DIR="$HOME_DIR/Library/LaunchAgents"
PLIST="$AGENT_DIR/com.odk.pi-tasks.plist"
TARGET_SAMPLE="$CHECKOUT/docs/task-targets.mac.example.json"

CONFIG_JSON="{\"roots\":[${ROOTS_JSON}],\"stateDir\":\"$(json_escape "$STATE_DIR")\",\"socketPath\":\"$(json_escape "$SOCKET_PATH")\"}"

if [ "$DRY_RUN" -eq 0 ]; then
  if [ -f "$CONFIG" ] && [ "$FORCE" -eq 0 ]; then
    fail "existing private configuration: $CONFIG; use --force to replace it"
  fi
  for directory in "$CONFIG_DIR" "$STATE_DIR" "$SOCKET_DIR" "$RUNTIME_DIR"; do
    mkdir -p "$directory"
    chmod 0700 "$directory"
  done
  mkdir -p "$HELPER_DIR" "$AGENT_DIR"

  NODE_SH="$(sh_replacement "$NODE_BIN")"
  CHECKOUT_SH="$(sh_replacement "$CHECKOUT")"
  CONFIG_SH="$(sh_replacement "$CONFIG")"
  NODE_XML="$(xml_replacement "$NODE_BIN")"
  CHECKOUT_XML="$(xml_replacement "$CHECKOUT")"
  HOME_XML="$(xml_replacement "$HOME_DIR")"
  RUNTIME_XML="$(xml_replacement "$RUNTIME_DIR")"

  CONFIG_TMP="${CONFIG}.$$"
  HELPER_TMP="${HELPER}.$$"
  PLIST_TMP="${PLIST}.$$"
  printf '%s\n' "$CONFIG_JSON" > "$CONFIG_TMP"
  chmod 0600 "$CONFIG_TMP"

  sed -e "s#__ODK_TASK_CONFIG__#${CONFIG_SH}#g" \
      -e "s#__ODK_NODE_BIN__#${NODE_SH}#g" \
      -e "s#__ODK_PERSONAL_AGENT_DIR__#${CHECKOUT_SH}#g" \
      "$CHECKOUT/systemd/pi-task-control.sh" > "$HELPER_TMP"
  chmod 0700 "$HELPER_TMP"

  sed -e "s#__ODK_NODE_BIN__#${NODE_XML}#g" \
      -e "s#__ODK_PERSONAL_AGENT_DIR__#${CHECKOUT_XML}#g" \
      -e "s#__ODK_HOME__#${HOME_XML}#g" \
      -e "s#__ODK_RUNTIME_DIR__#${RUNTIME_XML}#g" \
      "$CHECKOUT/launchd/com.odk.pi-tasks.plist" > "$PLIST_TMP"
  chmod 0644 "$PLIST_TMP"

  # Lint the candidate before any file reaches its final path. A failed lint
  # must not leave a broken LaunchAgent beside a private configuration.
  if command -v plutil >/dev/null 2>&1; then
    if ! plutil -lint "$PLIST_TMP" >/dev/null; then fail 'generated launch agent failed plutil -lint'; fi
  fi

  mv -f "$CONFIG_TMP" "$CONFIG"
  mv -f "$HELPER_TMP" "$HELPER"
  mv -f "$PLIST_TMP" "$PLIST"
fi

ACTION=stage
if [ "$DRY_RUN" -eq 1 ]; then ACTION=plan; fi
ACTIVATION="launchctl bootstrap gui/$(id -u) \"$(shell_escape "$PLIST")\""
CHECK_COMMAND="\"$(shell_escape "$HELPER")\""

printf '{"action":"%s"' "$(json_escape "$ACTION")"
emit_string home "$HOME_DIR"
emit_string config "$CONFIG"
emit_string helper "$HELPER"
emit_string plist "$PLIST"
emit_string stateDir "$STATE_DIR"
emit_string socketPath "$SOCKET_PATH"
emit_string runtimeDir "$RUNTIME_DIR"
printf ',"roots":[%s]' "$ROOTS_JSON"
emit_string nodeBin "$NODE_BIN"
emit_string personalAgentDir "$CHECKOUT"
emit_string targetSample "$TARGET_SAMPLE"
printf ',"cm5Target":{"id":"mac","name":"Mac"'
emit_string host "$SSH_HOST"
emit_string executable "$HELPER"
printf ',"roots":[%s]}' "$ROOTS_JSON"
emit_string activationCommand "$ACTIVATION"
emit_string checkCommand "$CHECK_COMMAND"
printf '}\n'
