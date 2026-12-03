#!/bin/sh
set -eu

tailscale_socket=/tmp/tailscale/tailscaled.sock
tailscale_proxy=http://127.0.0.1:1055
tailscaled_pid=
app_pid=
auth_key_file=

cleanup() {
    if [ -n "$auth_key_file" ]; then
        rm -f "$auth_key_file"
        auth_key_file=
    fi
    if [ -n "$app_pid" ]; then
        kill "$app_pid" 2>/dev/null || true
        wait "$app_pid" 2>/dev/null || true
        app_pid=
    fi
    if [ -n "$tailscaled_pid" ]; then
        kill "$tailscaled_pid" 2>/dev/null || true
        wait "$tailscaled_pid" 2>/dev/null || true
        tailscaled_pid=
    fi
}

trap cleanup EXIT INT TERM

if [ -n "${TS_AUTHKEY:-}" ]; then
    if [ -n "${OLLAMA_HTTP_PROXY:-}" ] && [ "$OLLAMA_HTTP_PROXY" != "$tailscale_proxy" ]; then
        echo "OLLAMA_HTTP_PROXY must be unset or $tailscale_proxy when TS_AUTHKEY is configured." >&2
        exit 1
    fi

    mkdir -p /tmp/tailscale
    auth_key_file=/tmp/tailscale-auth-key
    (umask 077 && printf '%s' "$TS_AUTHKEY" > "$auth_key_file")
    unset TS_AUTHKEY

    tailscaled \
        --tun=userspace-networking \
        --state=mem: \
        --socket="$tailscale_socket" \
        --outbound-http-proxy-listen=127.0.0.1:1055 &
    tailscaled_pid=$!

    python - "$tailscale_socket" <<'PY'
import socket
import sys
import time

socket_path = sys.argv[1]
for _ in range(60):
    try:
        with socket.socket(socket.AF_UNIX) as daemon_socket:
            daemon_socket.connect(socket_path)
        break
    except OSError:
        time.sleep(0.5)
else:
    raise SystemExit("Tailscale daemon did not create its control socket.")
PY

    if ! tailscale --socket="$tailscale_socket" up \
        --auth-key="file:$auth_key_file" \
        --hostname="${TS_HOSTNAME:-genresearch-api}" \
        --accept-dns=false \
        --accept-routes=false \
        --shields-up \
        --reset; then
        rm -f "$auth_key_file"
        auth_key_file=
        echo "Tailscale could not authenticate this backend. Check TS_AUTHKEY and tailnet policy." >&2
        exit 1
    fi
    rm -f "$auth_key_file"
    auth_key_file=
    export OLLAMA_HTTP_PROXY="$tailscale_proxy"

    python - <<'PY'
import socket
import time

for _ in range(60):
    try:
        with socket.create_connection(("127.0.0.1", 1055), timeout=1):
            break
    except OSError:
        time.sleep(0.5)
else:
    raise SystemExit("Tailscale HTTP proxy did not start listening.")
PY
elif [ "${OLLAMA_HTTP_PROXY:-}" = "$tailscale_proxy" ]; then
    echo "TS_AUTHKEY is required when OLLAMA_HTTP_PROXY points to the built-in Tailscale proxy." >&2
    exit 1
fi

"$@" &
app_pid=$!
wait "$app_pid"
