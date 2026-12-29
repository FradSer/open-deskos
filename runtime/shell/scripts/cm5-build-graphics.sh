#!/usr/bin/env bash
# Build one private runtime. Only the operator can select it for the Shell.
set -euo pipefail
umask 022

if [[ $# -gt 1 || ! ${1:-debian} =~ ^(debian|ustc)$ ]]; then
  echo 'Usage: cm5-build-graphics.sh [debian|ustc]' >&2
  exit 64
fi
if [[ $(id -u) != 0 || $(uname -m) != aarch64 ]]; then
  echo 'Run this builder as root on the arm64 CM5.' >&2
  exit 1
fi
for tool in mmdebstrap bwrap getcap setcap; do
  command -v "$tool" >/dev/null || { echo "Missing build tool: $tool" >&2; exit 1; }
done
scripts=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
mirror=https://deb.debian.org
if [[ ${1:-} == ustc ]]; then mirror=https://mirrors.ustc.edu.cn; fi

base=/opt/odk/graphics
for parent in /opt /opt/odk "$base"; do
  if [[ ! -d "$parent" ]]; then mkdir "$parent"; fi
  if [[ $(find "$parent" -maxdepth 0 -type d -user root ! -perm /022 -print) != "$parent" ]]; then
    echo "Expected a directory that only root can change: $parent" >&2
    exit 1
  fi
done
dir=$(mktemp -d "$base/trixie.XXXXXXXX")
trap 'rm -rf -- "${dir:?}"' EXIT

packages=python3,libgtk-4-1,libgtk-4-bin,libwebkitgtk-6.0-4,libepoxy0
packages+=,libegl1,libgles2,libgl1-mesa-dri,libglx-mesa0,libegl-mesa0,libgbm1,libvulkan1,libxcb-dri2-0
packages+=,xkb-data,fontconfig,fonts-dejavu-core,fonts-wqy-microhei,ca-certificates
packages+=,bubblewrap,xdg-dbus-proxy,dbus-daemon,libglib2.0-bin
unshare --mount --propagation private mmdebstrap \
  --mode=root --variant=apt --format=directory --architectures=arm64 \
  --aptopt='Acquire::Retries "3"' --aptopt='Acquire::https::Timeout "40"' \
  --keyring=/usr/share/keyrings/debian-archive-keyring.gpg --include="$packages" \
  trixie "$dir/root" "deb $mirror/debian trixie main" \
  "deb $mirror/debian-security trixie-security main" >&2

dpkg-query --admindir="$dir/root/var/lib/dpkg" -W -f='${Package} ${Version}\n' > "$dir/packages"
install -m 0644 "$dir/root/etc/ld.so.cache" "$dir/ld.so.cache"
mv "$dir/root/usr" "$dir/usr"
rm -rf -- "${dir:?}/root"

# The launcher mounts /usr read-only. Create the host mount points first.
mkdir -p "$dir/usr/local" "$dir/usr/lib/odk/usr"
touch "$dir/usr/lib/odk/ld.so.cache"
manifest=$(bash "$scripts/cm5-gpu-userspace.sh" vulkan-icd)
if [[ -n "$manifest" ]]; then
  mkdir -p "$dir/usr/share/vulkan/icd.d"
  printf '%s\n' "$manifest" > "$dir/usr/share/vulkan/icd.d/odk-mali.json"
fi
install -m 0755 "$scripts/cm5-graphics-host.sh" "$dir/usr/lib/odk/host"
install -m 0755 "$(command -v bwrap)" "$dir/enter"
install -m 0755 "$scripts/cm5-graphics-run.sh" "$dir/run"
chown -hR 0:0 "$dir"
chmod -R go-w,a-s "$dir"
getcap -r "$dir/usr" | while read -r file _; do setcap -r "$file"; done
chmod 0755 "$dir"
trap - EXIT
printf '%s\n' "$dir"
