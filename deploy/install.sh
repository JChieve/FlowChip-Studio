#!/bin/sh
# Usage: sh deploy/install.sh RELEASE_ID, from a freshly unpacked release directory.
set -eu
umask 077
base="$HOME/flowchip"
release=$1
case "$release" in ''|*[!0-9a-z-]*) exit 2 ;; esac
test "$(pwd -P)" = "$base/releases/$release"
test ! -e "$base/current" || {
    printf '%s\n' "Existing release found. Install and test separately, then coordinate switching services."
    exit 2
}
node -e 'const [m,n]=process.versions.node.split(".").map(Number); if(m<22 || m===22 && n<19) throw Error("Install Node.js 24")'
npm ci --prefix agent --omit=dev --ignore-scripts
python3 -m venv .venv
.venv/bin/python -m pip --disable-pip-version-check install -q -r requirements.txt
.venv/bin/python -c 'from backend.api import app; from backend import worker; app.openapi()'
if [ ! -f "$base/flowchip.env" ]; then
    python3 - <<'PY' >"$base/flowchip.env"
import json, secrets, shlex
print("FLOWCHIP_TOKENS=" + shlex.quote(json.dumps({"operator": secrets.token_urlsafe(40)})))
PY
fi
chmod 600 "$base/flowchip.env"
install -m 700 deploy/start.sh "$base/start.sh"
ln -s "$base/releases/$release" "$base/current"
sh "$base/start.sh"
