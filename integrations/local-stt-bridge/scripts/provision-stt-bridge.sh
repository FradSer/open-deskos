#!/usr/bin/env bash
# Run ON the CM5 as root. Idempotently provisions the device-local STT bridge:
# a local speech recognizer and model under /opt/stt-bridge,
# exposed ONLY on 127.0.0.1 as the kiosk user's service.
# Verifies the loopback bind and a real transcription before finishing.
set -euo pipefail

BRIDGE_DIR="/opt/stt-bridge"
SENSE_DIR="sensevoice-2365baea-2.0.4"
NODE_PATH_PATTERN='/[a-zA-Z0-9._/-]+'
WHISPER_VERSION="v1.9.6"
WHISPER_REVISION="96ec4d9823e9d0211944172da35f9f29134af990"
BASE_SHA256="60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"
SMALL_SHA256="1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"
if (( $# != 0 )) && ! [[ $# == 2 && $1 == --model && $2 =~ ^(base|small|sensevoice)$ ]]; then
  echo "Usage: provision-stt-bridge.sh [--model base|small|sensevoice]" >&2
  exit 1
fi
MODEL="${2:-base}"
SAMPLE_WAV="${STT_SAMPLE_WAV:-/opt/qwen3-asr-1.7b/tests/test_zh.wav}"
# The unit reads runtime.env. Provisioning takes the same port from the operator's environment.
STT_PORT="${ODK_STT_PORT-17840}"
if ! [[ "${STT_PORT}" =~ ^[0-9]{1,5}$ ]] || \
  ! (( 10#${STT_PORT} >= 1 && 10#${STT_PORT} <= 65535 )); then
  echo "ODK_STT_PORT must be between 1 and 65535." >&2
  exit 1
fi
STT_PORT=$((10#${STT_PORT}))

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: provisioning writes ${BRIDGE_DIR} and installs services." >&2
  exit 1
fi

if [[ "${MODEL}" == sensevoice ]]; then
  if [[ "$(uname -s)" != Linux || "$(uname -m)" != aarch64 ]]; then
    echo 'The SenseVoiceSmall installer requires Linux arm64.' >&2
    exit 1
  fi
  NODE="${ODK_STT_NODE:-$(command -v node || true)}"
  [[ "${NODE}" =~ ^${NODE_PATH_PATTERN}$ && -x "${NODE}" ]] || { echo 'Set ODK_STT_NODE to a Node executable.' >&2; exit 1; }
  MODEL_FILE="${SENSE_DIR}/model.int8.onnx"
  SERVER="${NODE} ${BRIDGE_DIR}/${SENSE_DIR}/sensevoice.mjs"
else
  MODEL_FILE="ggml-${MODEL}.bin"
  SERVER="${BRIDGE_DIR}/whisper-server"
  MODEL_SHA256="${BASE_SHA256}"
  if [[ "${MODEL_FILE}" == ggml-small.bin ]]; then MODEL_SHA256="${SMALL_SHA256}"; fi
  MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/${MODEL_FILE}"
fi

verify_model() {
  printf '%s  %s\n' "${MODEL_SHA256}" "$1" | sha256sum -c -
}
if [[ "${MODEL}" != sensevoice && -f "${BRIDGE_DIR}/${MODEL_FILE}" ]]; then
  verify_model "${BRIDGE_DIR}/${MODEL_FILE}"
fi

TARGET_USER="${SUDO_USER:-}"
if [ -z "${TARGET_USER}" ]; then
  TARGET_USER="$(loginctl list-sessions --no-legend 2>/dev/null | awk '$2 >= 1000 { print $3; exit }')"
fi
if [ -z "${TARGET_USER}" ]; then
  TARGET_USER="$(getent passwd 1000 | cut -d: -f1)"
fi
if [ -z "${TARGET_USER}" ] || ! id "${TARGET_USER}" >/dev/null 2>&1; then
  echo "Could not determine the kiosk user." >&2
  exit 1
fi
TARGET_HOME="$(getent passwd "${TARGET_USER}" | cut -d: -f6)"
TARGET_UID="$(id -u "${TARGET_USER}")"

run_as_target_user() {
  runuser -u "${TARGET_USER}" -- env HOME="${TARGET_HOME}" USER="${TARGET_USER}" \
    LOGNAME="${TARGET_USER}" XDG_RUNTIME_DIR="/run/user/${TARGET_UID}" "$@"
}

bridge_pid() {
  run_as_target_user systemctl --user show odk-stt-bridge.service --property=MainPID --value
}

# A unit update can stop before restart. The port can also change without a unit edit.
running_selection() {
  local expected argument model='' port=''
  local -a launcher
  [[ $1 =~ ^[1-9][0-9]*$ ]] || return 1
  # A Node upgrade can replace the executable without changing argv[0].
  [[ "${MODEL}" != sensevoice || "/proc/$1/exe" -ef "${NODE}" ]] || return 1
  read -r -a launcher <<< "${SERVER}"
  {
    for expected in "${launcher[@]}"; do
      IFS= read -r -d '' argument && [[ "${argument}" == "${expected}" ]] || return 1
    done
    while IFS= read -r -d '' argument; do
      case "${argument}" in
        -m) IFS= read -r -d '' model || return 1 ;;
        --port) IFS= read -r -d '' port || return 1 ;;
      esac
    done
  } < "/proc/$1/cmdline" || return 1
  [[ "${model}" == "${BRIDGE_DIR}/${MODEL_FILE}" && "${port}" =~ ^[0-9]{1,5}$ ]] && (( 10#${port} == STT_PORT ))
}

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null && pwd -P)"

command -v jq >/dev/null || apt-get install -y jq
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK}"' EXIT
SERVER_ACTION=start
if [[ "${MODEL}" == sensevoice ]]; then
  run_as_target_user "${NODE}" --input-type=module -e 'if (!import.meta.main || !globalThis.Response) process.exit(1)' || {
    echo 'Use Node 22.18 or 24.2 or later for SenseVoiceSmall.' >&2
    exit 1
  }
  (umask 022; mkdir -p "${BRIDGE_DIR}")
  run_as_target_user test -x "${BRIDGE_DIR}" || {
    echo "The kiosk user cannot access ${BRIDGE_DIR}." >&2
    exit 1
  }
  command -v curl >/dev/null || apt-get install -y curl
  bash "${SCRIPT_DIR}/scripts/prepare-sensevoice.sh" "${BRIDGE_DIR}/${SENSE_DIR}"
  REVISION_FILE="${BRIDGE_DIR}/.odk-sensevoice-revision"
  source_file="${SCRIPT_DIR}/scripts/sensevoice.mjs"
  server_file="${BRIDGE_DIR}/${SENSE_DIR}/sensevoice.mjs"
  # Save the interpreter and script only after the selected service passes verification.
  { printf '%s\n' "${NODE}"; sha256sum < "${source_file}"; } > "${WORK}/revision"
  if ! cmp -s "${source_file}" "${server_file}" || ! cmp -s "${WORK}/revision" "${REVISION_FILE}"; then
    install -m 0644 "${source_file}" "${server_file}"
    SERVER_ACTION=restart
  fi
else
  REVISION_FILE="${BRIDGE_DIR}/.odk-whisper-revision"
  if [ ! -x "${BRIDGE_DIR}/whisper-server" ] || ! grep -Fxq "${WHISPER_REVISION}" "${REVISION_FILE}" 2>/dev/null; then
    echo "== building static whisper-server ${WHISPER_VERSION} =="
    apt-get install -y cmake g++ make git curl
    git clone --depth 1 --branch "${WHISPER_VERSION}" https://github.com/ggml-org/whisper.cpp.git "${WORK}/whisper.cpp"
    git -C "${WORK}/whisper.cpp" rev-parse HEAD > "${WORK}/revision"
    grep -Fxq "${WHISPER_REVISION}" "${WORK}/revision" || { echo "Unexpected whisper.cpp revision." >&2; exit 1; }
    cmake -S "${WORK}/whisper.cpp" -B "${WORK}/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF
    cmake --build "${WORK}/build" -j"$(nproc)" --target whisper-server
    install -d -o "${TARGET_USER}" -g "${TARGET_USER}" -m 0755 "${BRIDGE_DIR}"
    install -o "${TARGET_USER}" -g "${TARGET_USER}" -m 0755 \
      "${WORK}/build/bin/whisper-server" "${BRIDGE_DIR}/whisper-server"
    SERVER_ACTION=restart
  else
    echo "== whisper-server already present, skipping build =="
  fi

  if [ ! -f "${BRIDGE_DIR}/${MODEL_FILE}" ]; then
    echo "== downloading transcription model =="
    curl -fsSL --retry 2 -o "${WORK}/${MODEL_FILE}" "${MODEL_URL}"
    verify_model "${WORK}/${MODEL_FILE}"
    install -o "${TARGET_USER}" -g "${TARGET_USER}" -m 0644 "${WORK}/${MODEL_FILE}" "${BRIDGE_DIR}/${MODEL_FILE}"
    SERVER_ACTION=restart
  else
    echo "== transcription model already present, skipping download =="
  fi
fi

echo "== installing user service =="
UNIT_DIR="${TARGET_HOME}/.config/systemd/user"
run_as_target_user mkdir -p "${UNIT_DIR}"
select_model() {
  local whisper="${BRIDGE_DIR}/whisper-server -m ${BRIDGE_DIR}/ggml-(base|small)[.]bin"
  local sense="${BRIDGE_DIR}/${SENSE_DIR//./[.]}"
  local voice="${NODE_PATH_PATTERN} ${sense}/sensevoice[.]mjs -m ${sense}/model[.]int8[.]onnx"
  sed -E "s@^ExecStart=(${whisper}|${voice}) @ExecStart=${SERVER} -m ${BRIDGE_DIR}/${MODEL_FILE} @" "$1"
}
select_model "${SCRIPT_DIR}/systemd/odk-stt-bridge.service" > "${WORK}/unit"
# Compare other unit settings separately. The active process determines which model is loaded.
if ! select_model "${UNIT_DIR}/odk-stt-bridge.service" 2>/dev/null | cmp -s "${WORK}/unit" -; then SERVER_ACTION=restart; fi
install -o "${TARGET_USER}" -g "${TARGET_USER}" -m 0644 \
  "${WORK}/unit" \
  "${UNIT_DIR}/odk-stt-bridge.service"
run_as_target_user systemctl --user daemon-reload
run_as_target_user systemctl --user enable odk-stt-bridge.service
PREVIOUS_PID="$(bridge_pid)"
if [[ "${PREVIOUS_PID}" != 0 ]] && ! running_selection "${PREVIOUS_PID}"; then SERVER_ACTION=restart; fi
run_as_target_user systemctl --user "${SERVER_ACTION}" odk-stt-bridge.service

echo "== verifying loopback-only bind and transcription =="
local_request() {
  run_as_target_user curl -q --noproxy '*' --max-filesize 65536 -fs "$@"
}
READY=false
for _ in $(seq 1 30); do
  if local_request -m 5 "http://127.0.0.1:${STT_PORT}/health" | \
      jq -es 'length == 1 and .[0].status == "ok"' >/dev/null 2>&1; then
    READY=true
    break
  fi
  sleep 2
done
[[ "$READY" == true ]] || { echo "Bridge health check failed." >&2; exit 1; }
PID="$(bridge_pid)"
# Replacing the script at the same path does not change an old process's arguments.
if [[ "${SERVER_ACTION}" == restart && "${PID}" == "${PREVIOUS_PID}" ]] || \
    ! running_selection "${PID}" || ! ss -Hltnp "sport = :${STT_PORT}" | \
    awk -v endpoint="127.0.0.1:${STT_PORT}" -v pid="${PID}" \
      '$4 != endpoint || !index($0, ",pid=" pid ",") { invalid = 1 } END { exit (!NR || invalid) }'; then
  echo "Expected the selected model and port on a loopback-only bridge listener." >&2
  exit 1
fi
if [ -f "${SAMPLE_WAV}" ]; then
  if ! local_request -m 45 "http://127.0.0.1:${STT_PORT}/inference" \
      -F "file=@${SAMPLE_WAV};type=audio/wav" -F language=auto -F translate=false -F response_format=json | \
      jq -es 'length == 1 and (.[0].text | type == "string" and test("\\S"))' >/dev/null 2>&1; then
    echo "Transcription contract failed." >&2
    exit 1
  fi
fi
if [ -f "${WORK}/revision" ]; then
  install -m 0644 "${WORK}/revision" "${REVISION_FILE}"
fi
echo "The bridge listens on 127.0.0.1:${STT_PORT}. Set ODK_STT_PORT=${STT_PORT} in runtime.env for local transcription."
