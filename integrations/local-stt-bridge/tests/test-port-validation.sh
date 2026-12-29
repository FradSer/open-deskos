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
sed "s|^BRIDGE_DIR=.*|BRIDGE_DIR=\"${bridge}\"|" "${SCRIPT}" > "${fixture_directory}/scripts/provision.sh"
printf 'old' > "${bridge}/whisper-server"
chmod +x "${bridge}/whisper-server"
printf 'existing' > "${bridge}/ggml-base.bin"
cat > "${fixture_directory}/stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "${0##*/}" in
  id) echo 0 ;;
  getent) echo "user:x:1000:1000::${FIXTURE}:/bin/bash" ;;
  apt-get) : ;;
  ss) printf 'LISTEN 0 128 %s 0.0.0.0:*\n' "${LISTENER:-127.0.0.1:17840}" ;;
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
      */.odk-whisper-revision) cp "${@: -2:1}" "${!#}" ;;
    esac ;;
  runuser)
    case "$*" in
      *curl*) echo '{"status":"ok"}' ;;
      *systemctl*) echo "$*" >> "${FIXTURE}/services" ;;
    esac ;;
  curl|chown) exit 20 ;;
esac
STUB
chmod +x "${fixture_directory}/stub"
for tool in id getent apt-get ss git cmake install runuser curl chown; do
  ln -sf stub "${fixture_directory}/${tool}"
done
revision="$(sed -n 's/^WHISPER_REVISION="\([0-9a-f]*\)"/\1/p' "${SCRIPT}")"
provision_fixture() {
  FIXTURE="${fixture_directory}" SUDO_USER=user REVISION="${revision}" ODK_STT_PORT="${1-17840}" STT_SAMPLE_WAV="${fixture_directory}/absent" \
    PATH="${fixture_directory}:${PATH}" bash "${fixture_directory}/scripts/provision.sh" >/dev/null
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
