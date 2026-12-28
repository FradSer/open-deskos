#!/bin/sh
# Install as <runtime>/run. Only this process tree sees the Debian 13 libraries.
set -eu
dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
# WebKit creates its own process groups. Isolate only the disposable verifier.
if [ "$1" = --verify ]; then
  shift
  set -- --unshare-pid --proc /proc -- "$@"
else
  set -- -- "$@"
fi
exec "$dir/enter" --die-with-parent --bind / / --dev-bind /dev /dev \
  --ro-bind "$dir/usr" /usr --ro-bind /usr/local /usr/local \
  --ro-bind /usr /usr/lib/odk/usr --ro-bind /etc/ld.so.cache /usr/lib/odk/ld.so.cache \
  --ro-bind "$dir/ld.so.cache" /etc/ld.so.cache "$@"
