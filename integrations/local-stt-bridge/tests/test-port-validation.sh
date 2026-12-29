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
mkdir -p "${bridge}" "${fixture_directory}/scripts"
cp -R "${ROOT_DIR}/systemd" "${fixture_directory}/systemd"
digest="$(printf 'existing' | sha256sum | cut -d' ' -f1)"
small_digest="$(printf 'small' | sha256sum | cut -d' ' -f1)"
sed -e "s|^BRIDGE_DIR=.*|BRIDGE_DIR=\"${bridge}\"|" \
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
  getent) echo "user:x:1000:1000::${FIXTURE}:/bin/bash" ;;
  apt-get|sleep) : ;;
  ss) printf 'LISTEN 0 128 %s 0.0.0.0:* users:(("whisper-server",pid=%s,fd=3))\n' "${LISTENER:-127.0.0.1:17840}" "${OWNER:-500}" ;;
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
      */.odk-whisper-revision|*/odk-stt-bridge.service|*/ggml-small.bin) cp "${@: -2:1}" "${!#}" ;;
    esac ;;
  runuser)
    case "$*" in
      *curl*/health) echo "$*" >> "${FIXTURE}/requests"; echo "${HEALTH}" ;;
      *curl*/inference*) echo "$*" >> "${FIXTURE}/requests"; echo "${TRANSCRIPT}" ;;
      *mkdir*) mkdir -p "${!#}" ;;
      *systemctl*MainPID*) echo 500 ;;
      *systemctl*) echo "$*" >> "${FIXTURE}/services" ;;
    esac ;;
  curl)
    [[ "${!#}" == https://huggingface.co/ggerganov/whisper.cpp/resolve/*/ggml-small.bin ]] || exit 20
    printf 'small' > "${@: -2:1}"
    echo "download" >> "${FIXTURE}/downloads" ;;
  chown) exit 20 ;;
esac
STUB
chmod +x "${fixture_directory}/stub"
for tool in id getent apt-get ss git cmake install runuser curl chown sleep; do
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
LISTENER=127.0.0.1:1784 provision_fixture 01784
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
provision_fixture 17840 --model small
provision_fixture 17840 --model small
unit="${fixture_directory}/.config/systemd/user/odk-stt-bridge.service"
grep -Fq 'ggml-small.bin --host 127.0.0.1' "${unit}"
[[ "$(grep -c download "${fixture_directory}/downloads")" == 1 ]]
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 1 ]]
[[ "$(cat "${bridge}/ggml-base.bin")" == existing ]]
provision_fixture 17840 --model base
grep -Fq 'ggml-base.bin --host 127.0.0.1' "${unit}"
[[ "$(grep -c 'restart odk-stt-bridge' "${fixture_directory}/services")" == 2 ]]

: > "${fixture_directory}/services"
printf 'unexpected' > "${bridge}/ggml-base.bin"
if provision_fixture 2>/dev/null; then
  echo "Unexpected model passed verification." >&2
  exit 1
fi
[[ ! -s "${fixture_directory}/services" && "$(cat "${bridge}/ggml-base.bin")" == unexpected ]]
