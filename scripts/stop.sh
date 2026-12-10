#!/usr/bin/env bash
# Stops what scripts/start.sh started.
root=$(cd "$(dirname "$0")/.." && pwd)
for name in traffic app tunnel bridge; do
  f=$root/logs/$name.pid
  if [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; then echo "• stopped $name"; fi
  rm -f "$f"
done
