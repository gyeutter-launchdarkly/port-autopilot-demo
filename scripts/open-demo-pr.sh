#!/usr/bin/env bash
# Opens the default demo PR through Port, the same as Port's "Open a change PR".
#   scripts/open-demo-pr.sh [change]   (default: dynamic-service-fee; see bridge/src/changes.mjs)
exec node "$(dirname "$0")/factory.mjs" open "${1:-dynamic-service-fee}"
