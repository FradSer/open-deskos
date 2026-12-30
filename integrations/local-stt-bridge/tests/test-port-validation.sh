#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null && pwd -P)"
SCRIPT="${ROOT_DIR}/scripts/provision-stt-bridge.sh"
fixture_directory="$(mktemp -d)"
trap 'rm -rf "${fixture_directory}"' EXIT
# Always stop at the non-root guard, including when the test runner is root.
printf '#!/usr/bin/env bash\nprintf "1234\\n"\n' > "${fixture_directory}/id"
chmod +x "${fixture_directory}/id"

for value in 1 65535; do
  output="$(ODK_STT_PORT="${value}" PATH="${fixture_directory}:${PATH}" bash "${SCRIPT}" 2>&1 || true)"
  [[ "${output}" == *"Run as root: provisioning writes"* ]] || exit 1
  [[ "${output}" != *"between 1 and 65535"* ]] || exit 1
done

output="$(PATH="${fixture_directory}:${PATH}" bash "${SCRIPT}" --model sensevoice 2>&1 || true)"
if [[ "${output}" != *"Run as root"* ]]; then
  echo 'SenseVoiceSmall must be an explicit model selection.' >&2
  exit 1
fi

for value in 0 00000 65536 99999 private-value ' ' ''; do
  output="$(ODK_STT_PORT="${value}" PATH="${fixture_directory}:${PATH}" bash "${SCRIPT}" 2>&1 || true)"
  if [[ "${output}" != *"between 1 and 65535"* ]]; then
    echo "invalid STT port did not fail validation: '${value}'" >&2
    exit 1
  fi
  [[ "${output}" != *"Run as root: provisioning writes"* ]] || exit 1
  [[ "${output}" != *"private-value"* ]] || exit 1
done

# Exercise an upgrade and a repeat run without touching the host.
bridge="${fixture_directory}/bridge"
mkdir -p "${bridge}" "${fixture_directory}"/{scripts,systemd,proc}
echo 0 > "${fixture_directory}/pid"
sed "s|/opt/stt-bridge|${bridge}|g" "${ROOT_DIR}/systemd/odk-stt-bridge.service" > "${fixture_directory}/systemd/odk-stt-bridge.service"
digest="$(printf 'existing' | sha256sum | cut -d' ' -f1)"
small_digest="$(printf 'small' | sha256sum | cut -d' ' -f1)"
sed -e "s|^BRIDGE_DIR=.*|BRIDGE_DIR=\"${bridge}\"|" \
    -e "s|/proc/|${fixture_directory}/proc/|g" \
    -e "s|^BASE_SHA256=.*|BASE_SHA256=\"${digest}\"|" \
    -e "s|^SMALL_SHA256=.*|SMALL_SHA256=\"${small_digest}\"|" "${SCRIPT}" > "${fixture_directory}/scripts/provision.sh"
printf 'old' > "${bridge}/whisper-server"
chmod +x "${bridge}/whisper-server"
printf 'existing' > "${bridge}/ggml-base.bin"
cat > "${fixture_directory}/stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "${0##*/}" in
  id) echo 0 ;;
  uname) if [[ $1 == -s ]]; then echo Linux; else echo "${ARCH:-aarch64}"; fi ;;
  getent) echo "user:x:1000:1000::${FIXTURE}:/bin/bash" ;;
  apt-get|sleep) : ;;
  ss) printf 'LISTEN 0 128 %s 0.0.0.0:* users:(("whisper-server",pid=%s,fd=3))\n' "${LISTENER:-127.0.0.1:17840}" "${OWNER:-$(cat "${FIXTURE}/pid")}" ;;
  git)
    if [[ $1 == clone ]]; then
      echo "$*" >> "${FIXTURE}/builds"
    else
      echo "${REVISION}"
    fi ;;
  cmake)
    if [[ $1 == --build ]]; then mkdir -p "$2/bin"; echo new > "$2/bin/whisper-server"; fi ;;
  install)
    case "${!#}" in
      */whisper-server) cp "${@: -2:1}" "${!#}"; chmod +x "${!#}" ;;
      */.odk-*-revision|*/odk-stt-bridge.service|*/ggml-small.bin|*/sensevoice.mjs) cp "${@: -2:1}" "${!#}" ;;
    esac ;;
  runuser)
    case "$*" in
      *curl*/health) echo "$*" >> "${FIXTURE}/requests"; echo "${HEALTH}" ;;
      *curl*/inference*) echo "$*" >> "${FIXTURE}/requests"; echo "${TRANSCRIPT}" ;;
      *mkdir*) mkdir -p "${!#}" ;;
      *" test -x ${FIXTURE}/bridge") [[ ${DENY_TRAVERSAL:-0} == 0 ]] ;;
      *systemctl*MainPID*) cat "${FIXTURE}/pid" ;;
      *systemctl*daemon-reload*) [[ ${INTERRUPT_RELOAD:-0} == 0 ]] ;;
      *systemctl*"start odk-stt-bridge.service")
        echo "$*" >> "${FIXTURE}/services"
        # Starting an active unit keeps the old process and its arguments.
        cmdline="${FIXTURE}/cmdline"
        if [[ ( "$*" == *" restart "* || ! -f "${cmdline}" ) && ${IGNORE_RESTART:-0} == 0 ]]; then
          line="$(sed -n 's/^ExecStart=//p' "${FIXTURE}/.config/systemd/user/odk-stt-bridge.service")"
          read -r -a args <<< "${line% *}"
          executable="$(realpath "${args[0]}")"
          case "${WRONG_LAUNCHER:-}" in
            node) args[0]=/wrong/node ;;
            script) args[1]=/wrong/bridge.mjs ;;
            image) executable="$(command -v bash)" ;;
          esac
          pid=$(( $(cat "${FIXTURE}/pid") + 1 ))
          echo "${pid}" > "${FIXTURE}/pid"
          mkdir "${FIXTURE}/proc/${pid}"
          ln -s "${executable}" "${FIXTURE}/proc/${pid}/exe"
          printf '%s\0' "${args[@]}" "${ODK_STT_PORT}" > "${FIXTURE}/proc/${pid}/cmdline"
          ln -sf "proc/${pid}/cmdline" "${cmdline}"
        fi ;;
      *systemctl*) echo "$*" >> "${FIXTURE}/services" ;;
    esac ;;
  curl)
    case "${!#}" in
      https://huggingface.co/ggerganov/whisper.cpp/resolve/*/ggml-small.bin) printf 'small' > "${@: -2:1}" ;;
      https://registry.npmjs.org/sherpa-onnx-*/-/*.tgz) cp "${FIXTURE}/package.tgz" "${@: -2:1}" ;;
      https://huggingface.co/csukuangfj/*/resolve/*/model.int8.onnx) printf 'model' > "${@: -2:1}" ;;
      https://huggingface.co/csukuangfj/*/resolve/*/tokens.txt) printf 'tokens' > "${@: -2:1}" ;;
      *) exit 20 ;;
    esac
    echo "download" >> "${FIXTURE}/downloads" ;;
  chown) exit 20 ;;
esac
STUB
chmod +x "${fixture_directory}/stub"
for tool in id uname getent apt-get ss git cmake install runuser curl chown sleep; do
  ln -sf stub "${fixture_directory}/${tool}"
done
revision="$(sed -n 's/^WHISPER_REVISION="\([0-9a-f]*\)"/\1/p' "${SCRIPT}")"
export HEALTH='{"status":"ok"}' TRANSCRIPT='{"text":"测试"}'
provision_fixture() {
  FIXTURE="${fixture_directory}" SUDO_USER=user REVISION="${revision}" ODK_STT_PORT="${1-17840}" STT_SAMPLE_WAV="${fixture_directory}/sample.wav" \
    PATH="${fixture_directory}:${PATH}" bash "${fixture_directory}/scripts/provision.sh" "${@:2}" >/dev/null
}
provision_fixture
provision_fixture
[[ "$(cat "${bridge}/whisper-server")" == new ]] || exit 1
[[ "$(cat "${bridge}/ggml-base.bin")" == existing ]] || exit 1
[[ "$(grep -c -- '--branch' "${fixture_directory}/builds")" == 1 ]] || exit 1
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]] || exit 1
for listener in '0.0.0.0:17840' '127.0.0.1:1234'; do
  if LISTENER="$listener" provision_fixture 2>/dev/null; then
    echo "Invalid listener passed verification." >&2
    exit 1
  fi
done

touch "${fixture_directory}/sample.wav"
provision_fixture
grep -q -- '--noproxy \* .*/health' "${fixture_directory}/requests"
grep -q -- '--noproxy \* .* -m 45 .*/inference .*language=auto .*translate=false' "${fixture_directory}/requests"
for transcript in '{"text":"   "}' '{"text":""}' '{"other":{"text":"nested"}}' 'invalid "text":"example"'; do
  if TRANSCRIPT="${transcript}" provision_fixture 2>/dev/null; then
    echo "Invalid transcript passed verification." >&2
    exit 1
  fi
done
: > "${fixture_directory}/requests"
if HEALTH='{"status":"error","message":"ok"}' provision_fixture 2>/dev/null; then
  echo "Invalid health response passed verification." >&2
  exit 1
fi
! grep -q '/inference' "${fixture_directory}/requests" || exit 1

if OWNER=1500 provision_fixture 2>/dev/null; then
  echo "Listener owned by a different service passed verification." >&2
  exit 1
fi
! grep -q '/inference' "${fixture_directory}/requests" || exit 1

: > "${fixture_directory}/services"
if provision_fixture 17840 --model invalid 2>/dev/null; then
  echo "Unsupported model passed verification." >&2
  exit 1
fi
[[ ! -s "${fixture_directory}/services" ]]
if INTERRUPT_RELOAD=1 provision_fixture 17840 --model small; then exit 1; fi
provision_fixture 17840 --model small
cmdline="${fixture_directory}/cmdline"
grep -aq 'ggml-small.bin' "${cmdline}" || { echo 'Retry kept the old model.' >&2; exit 1; }
provision_fixture 17840 --model small
unit="${fixture_directory}/.config/systemd/user/odk-stt-bridge.service"
grep -Fq 'ggml-small.bin --host 127.0.0.1' "${unit}"
[[ "$(grep -c download "${fixture_directory}/downloads")" == 1 ]]
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
[[ "$(cat "${bridge}/ggml-base.bin")" == existing ]]
provision_fixture 17840 --model base
grep -Fq 'ggml-base.bin --host 127.0.0.1' "${unit}"
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 2 ]]

if INTERRUPT_RELOAD=1 provision_fixture 17840 --model small; then exit 1; fi
provision_fixture 17840 --model base
grep -aq 'ggml-base.bin' "${cmdline}"
grep -Fq 'ggml-base.bin --host 127.0.0.1' "${unit}"
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 2 ]] || {
  echo 'Returning to the active model restarted an unchanged process.' >&2
  exit 1
}
echo 'RestartSec=5' >> "${unit}"
provision_fixture 17840 --model base
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 3 ]]

: > "${fixture_directory}/requests"
if IGNORE_RESTART=1 provision_fixture 17840 --model small 2>/dev/null; then
  echo 'Stale model accepted after restart.' >&2
  exit 1
fi
! grep -q '/inference' "${fixture_directory}/requests" || exit 1
provision_fixture 17840 --model base
: > "${fixture_directory}/services"
LISTENER=127.0.0.1:1784 provision_fixture 01784
LISTENER=127.0.0.1:1784 provision_fixture 1784
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
: > "${fixture_directory}/requests"
if IGNORE_RESTART=1 provision_fixture 17840 2>/dev/null; then
  echo 'Stale port accepted after restart.' >&2
  exit 1
fi
! grep -q '/inference' "${fixture_directory}/requests" || exit 1

# Use local tarballs and deterministic model bytes. Exercise the real checks without a network.
(
  cd "${fixture_directory}"
  mkdir -p package
  echo 'local runtime' > package/index.js
  tar -czf package.tgz package
  archive_sha="$(sha256sum package.tgz | cut -d' ' -f1)"
  file_sha="$(sha256sum package/index.js | cut -d' ' -f1)"
  runtime_sha="$(printf '%s  node_modules/%s/index.js\n' "${file_sha}" sherpa-onnx-linux-arm64 \
    "${file_sha}" sherpa-onnx-node | sha256sum | cut -d' ' -f1)"
  sed -E -e "s/^model_sha=.*/model_sha=$(printf 'model' | sha256sum | cut -d' ' -f1)/" \
    -e "s/^tokens_sha=.*/tokens_sha=$(printf 'tokens' | sha256sum | cut -d' ' -f1)/" \
    -e "s/^runtime_sha=.*/runtime_sha=${runtime_sha}/" \
    -e "s/^(package [^ ]+) [0-9a-f]+$/\1 ${archive_sha}/" \
    "${ROOT_DIR}/scripts/prepare-sensevoice.sh" > scripts/prepare-sensevoice.sh
  cp "${ROOT_DIR}/scripts/sensevoice.mjs" scripts/
)
: > "${fixture_directory}/services"
: > "${fixture_directory}/downloads"
if ARCH=x86_64 provision_fixture 17840 --model sensevoice 2>/dev/null; then exit 1; fi
[[ ! -s "${fixture_directory}/downloads" && ! -s "${fixture_directory}/services" ]]
if INTERRUPT_RELOAD=1 provision_fixture 17840 --model sensevoice; then exit 1; fi
provision_fixture 17840 --model sensevoice
provision_fixture 17840 --model sensevoice
grep -aq 'model.int8.onnx' "${cmdline}"
grep -Fq 'sensevoice.mjs -m ' "${unit}"
grep -q '/inference .*language=auto .*translate=false' "${fixture_directory}/requests"
[[ "$(grep -c download "${fixture_directory}/downloads")" == 4 ]]
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
[[ "$(grep -c -- '--branch' "${fixture_directory}/builds")" == 1 ]]
[[ "$(cat "${bridge}/ggml-base.bin")" == existing ]]
sense_dir="$(dirname "$(awk '/^ExecStart=/ {print $4}' "${unit}")")"
: > "${fixture_directory}/services"
for file in model.int8.onnx tokens.txt node_modules/sherpa-onnx-node/index.js; do
  cp "${sense_dir}/${file}" "${fixture_directory}/original"
  printf 'unexpected' > "${sense_dir}/${file}"
  if provision_fixture 17840 --model sensevoice 2>/dev/null; then exit 1; fi
  [[ ! -s "${fixture_directory}/services" && "$(cat "${sense_dir}/${file}")" == unexpected ]]
  cp "${fixture_directory}/original" "${sense_dir}/${file}"
done
reject_stale_restart() {
  cp "${bridge}/.odk-sensevoice-revision" "${fixture_directory}/previous"
  : > "${fixture_directory}/requests"
  if provision_fixture 17840 --model sensevoice 2>/dev/null; then
    echo 'Unexpected bridge process passed verification.' >&2
    exit 1
  fi
  ! grep -q '/inference' "${fixture_directory}/requests" || exit 1
  cmp "${fixture_directory}/previous" "${bridge}/.odk-sensevoice-revision"
}
echo '// updated bridge' >> "${fixture_directory}/scripts/sensevoice.mjs"
IGNORE_RESTART=1 reject_stale_restart
: > "${fixture_directory}/services"
provision_fixture 17840 --model sensevoice
provision_fixture 17840 --model sensevoice
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
ln -s "$(command -v node)" "${fixture_directory}/other-node"
export ODK_STT_NODE="${fixture_directory}/other-node"
if INTERRUPT_RELOAD=1 provision_fixture 17840 --model sensevoice; then exit 1; fi
IGNORE_RESTART=1 reject_stale_restart
WRONG_LAUNCHER=node reject_stale_restart
WRONG_LAUNCHER=script reject_stale_restart
provision_fixture 17840 --model sensevoice
grep -aq 'other-node' "${cmdline}" || { echo 'Retry kept the previous Node executable.' >&2; exit 1; }
# Keep argv[0] unchanged while the running process still uses the original executable.
ln -sfn "${fixture_directory}/stub" "${ODK_STT_NODE}"
IGNORE_RESTART=1 reject_stale_restart
WRONG_LAUNCHER=image reject_stale_restart
: > "${fixture_directory}/services"
provision_fixture 17840 --model sensevoice
provision_fixture 17840 --model sensevoice
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
unset ODK_STT_NODE
: > "${fixture_directory}/services"
provision_fixture 17840 --model base
grep -aq 'ggml-base.bin' "${cmdline}"
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
[[ "$(grep -c download "${fixture_directory}/downloads")" == 4 ]]

: > "${fixture_directory}/services"
if INTERRUPT_RELOAD=1 provision_fixture 17840 --model sensevoice; then exit 1; fi
provision_fixture 17840 --model base
grep -Fq 'ggml-base.bin --host 127.0.0.1' "${unit}"
! grep -q 'restart odk-stt-bridge' "${fixture_directory}/services" || {
  echo 'Canceling a switch to SenseVoiceSmall restarted the active Whisper model.' >&2
  exit 1
}
if INTERRUPT_RELOAD=1 provision_fixture 17840 --model sensevoice; then exit 1; fi
sed 's/--host 127.0.0.1/--host 127.0.0.2/' "${unit}" > "${fixture_directory}/edited-unit"
mv "${fixture_directory}/edited-unit" "${unit}"
provision_fixture 17840 --model base
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]

: > "${fixture_directory}/services"
printf 'unexpected' > "${bridge}/ggml-base.bin"
if provision_fixture 2>/dev/null; then
  echo "Unexpected model passed verification." >&2
  exit 1
fi
[[ ! -s "${fixture_directory}/services" && "$(cat "${bridge}/ggml-base.bin")" == unexpected ]]

mv "${bridge}" "${fixture_directory}/previous-bridge"
(umask 077; provision_fixture 17840 --model sensevoice)
[[ -n "$(find "${bridge}" -prune -perm 0755)" ]] || {
  echo 'The new bridge directory is inaccessible to the kiosk user.' >&2
  exit 1
}
chmod 0700 "${bridge}"
: > "${fixture_directory}/services"
if DENY_TRAVERSAL=1 provision_fixture 17840 --model sensevoice 2>/dev/null; then
  echo 'Provisioning accepted a bridge directory that the kiosk user cannot traverse.' >&2
  exit 1
fi
[[ ! -s "${fixture_directory}/services" ]]
provision_fixture 17840 --model sensevoice
[[ -n "$(find "${bridge}" -prune -perm 0700)" ]] || {
  echo 'Provisioning changed the permissions of an existing directory.' >&2
  exit 1
}

node --test "${ROOT_DIR}/tests/sensevoice.test.mjs"
