#!/usr/bin/env bash
# Prepare a verified Linux arm64 model directory without changing a service.
set -euo pipefail

dest="${1:?Missing destination}"
revision="2365baeacb507f821a0c8120fcee3d484dba7a07"
model_url="https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/${revision}"
model_sha=c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51
tokens_sha=f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc
runtime_sha=5868f45822945e2571d85bd9885eee8d322e5f1b4b685a8ad1f5e1d9b70df981
version=2.0.4

verify() (
  cd "$1"
  printf '%s  %s\n' "${model_sha}" model.int8.onnx "${tokens_sha}" tokens.txt | sha256sum -c -
  # Include each extracted file's name and digest. Never trust an installed checksum file.
  actual="$(find node_modules -type f -exec sha256sum {} + | LC_ALL=C sort | sha256sum)"
  [[ "${actual%% *}" == "${runtime_sha}" ]] || { echo 'Unexpected SenseVoiceSmall runtime.' >&2; exit 1; }
)

if [[ -d "${dest}" ]]; then
  verify "${dest}"
  exit
fi

umask 022
stage="$(mktemp -d "${dest}.XXXXXX")"
trap 'rm -rf -- "${stage}"' EXIT
package() {
  local name="$1" digest="$2"
  curl -q -fsSL --retry 2 -o "${stage}/package.tgz" "https://registry.npmjs.org/${name}/-/${name}-${version}.tgz"
  printf '%s  %s\n' "${digest}" "${stage}/package.tgz" | sha256sum -c -
  mkdir -p "${stage}/node_modules/${name}"
  tar -xzf "${stage}/package.tgz" --strip-components=1 -C "${stage}/node_modules/${name}"
  rm "${stage}/package.tgz"
}
package sherpa-onnx-node 0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a
package sherpa-onnx-linux-arm64 ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19
for file in model.int8.onnx tokens.txt; do
  curl -q -fsSL --retry 2 -o "${stage}/${file}" "${model_url}/${file}"
done
verify "${stage}"
chmod 0755 "${stage}"
mv "${stage}" "${dest}"
