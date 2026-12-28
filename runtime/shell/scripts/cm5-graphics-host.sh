#!/bin/sh
# The service needs the board tools, Node and Python that belong to the host.
set -eu
exec /usr/bin/bwrap --die-with-parent --bind / / --dev-bind /dev /dev \
  --ro-bind /usr/lib/odk/ld.so.cache /etc/ld.so.cache \
  --ro-bind /usr/lib/odk/usr /usr -- "$@"
