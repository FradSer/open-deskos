#!/usr/bin/env bash
# Host tests cover the content digest. These checks exercise the installed files.
set -euo pipefail
DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null && pwd -P)"
cd "$DIR"
# A native frame can paint without the WebKit runtime that installed packages use.
if [ "$(uname -s)" = Linux ]; then
  python3 -I scripts/check-mygo-libs.py
fi
node scripts/validate-runtime-dependencies.js "$DIR"
node scripts/validate-shell.js "$DIR"
# Loading service modules verifies their imports without connecting to providers.
node -e "require('./src/service.js')"
