#!/bin/sh
# Register only this application's recurring check in the current user's crontab.
set -eu
umask 077
base="$HOME/flowchip"
test -x "$base/start.sh"
tmp=$(mktemp "$base/cron.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
entry="* * * * * /bin/sh $base/start.sh"
crontab -l >"$tmp" 2>/dev/null || :
if ! grep -Fxq "$entry" "$tmp"; then
    printf '\n%s\n' "$entry" >>"$tmp"
    crontab "$tmp"
fi
crontab -l | grep -Fx "$entry"
