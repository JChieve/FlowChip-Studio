#!/bin/sh
# Start or restart missing services for this installation. Intended for Linux cron.
set -eu
umask 007
base=$(CDPATH='' cd "$(dirname "$0")" && pwd)
cd "$base/current"
exec 9>"$base/start.lock"
flock -n 9 || exit 0
set -a
. "$base/flowchip.env"
set +a
export FLOWCHIP_DATA="$base/data"
export FLOWCHIP_LOG_DIR="$base/logs"
python="$base/current/.venv/bin/python"

ensure() {
    service=$1
    shift
    pidfile="$base/$service.pid"
    pid=$(cat "$pidfile" 2>/dev/null || true)
    case "$pid" in
        ''|*[!0-9]*) ;;
        *) if [ -r "/proc/$pid/cmdline" ] && tr '\000' '\n' <"/proc/$pid/cmdline" |
            head -n 4 | paste -sd ' ' - | grep -Fxq "$python -m $1 $2"; then
                return 0
           fi ;;
    esac
    nohup "$python" -m "$@" </dev/null >>"$base/logs/$service-stdout.log" 2>&1 9>&- &
    printf '%s\n' "$!" > "$pidfile"
}

ensure api uvicorn backend.api:app --host 127.0.0.1 --port "${FLOWCHIP_PORT:-18765}" --no-access-log
ensure worker-runs backend.worker --mode=runs
ensure worker-jobs backend.worker --mode=jobs