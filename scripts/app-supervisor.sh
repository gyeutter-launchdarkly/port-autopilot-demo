#!/usr/bin/env bash
# Runs checkout-api from a clone of the demo repo and redeploys it whenever main moves.
# This is the demo's "production": merging a PR deploys it within about 10 seconds.
#   scripts/app-supervisor.sh <clone dir>
set -uo pipefail
dir=${1:?usage: app-supervisor.sh <clone dir>}
cd "$dir"
app_pid=""

start_app() {
  PORT=${APP_PORT:-3000} node src/server.js &
  app_pid=$!
  echo "$(date +%T) deployed $(git rev-parse --short HEAD) (pid $app_pid)"
}
stop_app() {
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null && wait "$app_pid" 2>/dev/null
  app_pid=""
}
trap 'stop_app; exit 0' INT TERM

git checkout -q main && git pull -q --ff-only
npm install --silent --no-audit --no-fund
start_app
while true; do
  sleep 10
  git fetch -q origin main 2>/dev/null || continue
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    lock_before=$(git rev-parse HEAD:package-lock.json 2>/dev/null || true)
    git pull -q --ff-only || { git reset -q --hard origin/main; }
    [ "$lock_before" != "$(git rev-parse HEAD:package-lock.json 2>/dev/null || true)" ] && npm install --silent --no-audit --no-fund
    stop_app
    start_app
  elif ! kill -0 "$app_pid" 2>/dev/null; then
    echo "$(date +%T) app exited; restarting"
    start_app
  fi
done
