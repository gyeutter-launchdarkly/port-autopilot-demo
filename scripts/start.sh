#!/usr/bin/env bash
# Starts everything the demo needs on this machine, and is safe to re-run:
#   bridge (:8787) → Cloudflare quick tunnel → webhooks/Port secret pointed at it
#   checkout-api (:3000, redeploys when main moves) + traffic generator
# Logs and pids go to logs/. Stop with scripts/stop.sh.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
logs=$root/logs
mkdir -p "$logs"
set -a; source "$root/.env"; set +a
app_dir=${APP_DIR:-$HOME/$(basename "$DEMO_REPO")}

alive() { [ -f "$logs/$1.pid" ] && kill -0 "$(cat "$logs/$1.pid")" 2>/dev/null; }
launch() { # name, command...
  local name=$1; shift
  if alive "$name"; then echo "• $name already running"; return; fi
  nohup "$@" >"$logs/$name.log" 2>&1 &
  echo $! >"$logs/$name.pid"
  echo "• $name started"
}

# 1. Bridge
launch bridge node "$root/bridge/src/server.mjs"
for _ in $(seq 1 20); do curl -sf localhost:${PORT:-8787}/healthz >/dev/null && break; sleep 0.5; done

# 2. Tunnel. Quick tunnels get a new URL each start and are sometimes rate limited (429).
url=""
if alive tunnel; then url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$logs/tunnel.log" | head -1 || true); fi
if [ -n "$url" ] && curl -sf -m 8 "$url/healthz" >/dev/null; then
  echo "• tunnel already up at $url"
else
  alive tunnel && kill "$(cat "$logs/tunnel.pid")" && rm -f "$logs/tunnel.pid"
  for attempt in 1 2 3 4 5 6; do
    launch tunnel cloudflared tunnel --no-autoupdate --url "http://localhost:${PORT:-8787}"
    for _ in $(seq 1 30); do
      url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$logs/tunnel.log" | head -1 || true)
      [ -n "$url" ] && break
      alive tunnel || break
      sleep 1
    done
    [ -n "$url" ] && break
    echo "  tunnel attempt $attempt failed: $(tail -1 "$logs/tunnel.log")"
    alive tunnel && kill "$(cat "$logs/tunnel.pid")"; rm -f "$logs/tunnel.pid"
    sleep $((attempt * 10))
  done
  [ -n "$url" ] || { echo "Could not open a tunnel. See logs/tunnel.log"; exit 1; }
  for _ in $(seq 1 30); do curl -sf -m 8 "$url/healthz" >/dev/null && break; sleep 2; done
  echo "• tunnel up at $url"
fi
if [ "$url" != "${BRIDGE_PUBLIC_URL:-}" ]; then
  node "$root/scripts/set-bridge-url.mjs" "$url" | sed 's/^/  /'
else
  echo "• webhooks already point at $url"
fi

# 3. App and traffic
[ -d "$app_dir/.git" ] || gh repo clone "$DEMO_REPO" "$app_dir" -- -q
export LD_SDK_KEY
launch app "$root/scripts/app-supervisor.sh" "$app_dir"
for _ in $(seq 1 60); do curl -sf localhost:${APP_PORT:-3000}/healthz >/dev/null && break; sleep 1; done
curl -sf localhost:${APP_PORT:-3000}/healthz >/dev/null || { echo "checkout-api did not start. See logs/app.log"; exit 1; }
APP_URL=http://localhost:${APP_PORT:-3000} launch traffic node "$app_dir/src/traffic.js"

echo
echo "Ready. Bridge $url · app http://localhost:3000 · logs in $logs"
echo "Demo: in Port, run \"Open a change PR\" on $(basename "$DEMO_REPO")."
