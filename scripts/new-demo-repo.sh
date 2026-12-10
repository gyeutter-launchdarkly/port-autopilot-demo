#!/usr/bin/env bash
# Creates the PRIVATE demo repo from demo-app/ and adds the bridge webhook.
# Usage: scripts/new-demo-repo.sh owner/checkout-api   (reads BRIDGE_PUBLIC_URL, GITHUB_WEBHOOK_SECRET from .env)
set -euo pipefail
repo="$1"
cd "$(dirname "$0")/.."
set -a; source .env; set +a
tmp="$(mktemp -d)"
cp -R demo-app/. "$tmp/" && rm -rf "$tmp/node_modules"
cd "$tmp"
git init -q -b main && git add . && git commit -q -m "checkout-api: flat-fee checkout service"
gh repo create "$repo" --private --source . --push
gh api "repos/$repo/hooks" -X POST --input - <<JSON
{ "name": "web", "active": true,
  "events": ["issue_comment", "check_run", "pull_request"],
  "config": { "url": "${BRIDGE_PUBLIC_URL%/}/webhooks/github", "content_type": "json", "secret": "$GITHUB_WEBHOOK_SECRET" } }
JSON
echo "Created https://github.com/$repo with a webhook to ${BRIDGE_PUBLIC_URL%/}/webhooks/github"
