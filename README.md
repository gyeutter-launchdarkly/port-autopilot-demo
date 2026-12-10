# Port × Release Autopilot demo

Port turns a ticket into a pull request and decides who approves it. LaunchDarkly Release Autopilot takes the same PR, adds a flag, runs a guarded rollout and rolls back on a regression. Plan: https://claude.ai/artifact/Poe9AAdKjJJCqLY8dRMhNa

```
GitHub PR ──webhooks──► bridge ──► Port: autopilotPlan        (Autopilot proposal, checks, merge)
LaunchDarkly ─webhook/poll─► bridge ──► Port: ldRelease       (guarded rollout status)
Port workflows ──► bridge /actions/* ──► GitHub comment / LD API (approve, signal deploy, stop, comment)
```

| Folder | What it is |
|---|---|
| `bridge/` | Zero-dependency Node service. Parses Autopilot's PR comments and check runs, mirrors release status into Port, and runs the actions Port workflows call. `npm test` runs it against real Autopilot comment fixtures. |
| `port/` | Blueprints, workflows (govern plan, deploy + signal, rollback response, stop release), scorecard, and `apply.mjs` to push them. UI-only steps are in `port/webhooks.md`. |
| `ld/setup.mjs` | LaunchDarkly project, guardrail metrics, guarded environment release plan, default flag release plan (production waits for Port's deploy signal) and the webhook to the bridge. |
| `demo-app/` | `checkout-api`: flat-fee checkout service with the LD SDK, guardrail events, a traffic generator and a fault injector. Includes the Autopilot guidance file in `.launchdarkly/`. |
| `scripts/` | `new-demo-repo.sh` creates the private GitHub repo with the bridge webhook. `open-demo-pr.sh` opens the unflagged change Autopilot should catch. |

## Setup order

1. `cp .env.example .env` and fill it in.
2. Start the bridge and expose it: `node bridge/src/server.mjs`, then a tunnel such as `cloudflared tunnel --url http://localhost:8787`. Put the URL in `BRIDGE_PUBLIC_URL`. When a quick tunnel restarts with a new URL, run `node scripts/set-bridge-url.mjs <url>` to update `.env`, both webhooks and Port's secret.
3. `node ld/setup.mjs`, then put the printed SDK key in `LD_SDK_KEY`.
4. `scripts/new-demo-repo.sh <owner>/checkout-api`.
5. In LaunchDarkly: install the GitHub app on the repo and turn on Auto-flagging and Auto-releasing for it (Project settings → Automations).
6. `node port/apply.mjs` (try `--dry-run` first). Follow `port/webhooks.md` for the GitHub integration and Slack.
7. Run the app from a clone of the demo repo: `npm install && npm start`, plus `npm run traffic` in another terminal.

## Day to day

```
scripts/start.sh               # bridge, tunnel (re-points webhooks + Port secret), app that redeploys on merge, traffic
node scripts/reset-demo.mjs    # back to a clean start: closes change PRs, restores main, deletes the flag and Port plans
scripts/stop.sh

node scripts/factory.mjs open <change>      # what Port's buttons do, from a terminal
node scripts/factory.mjs approve <pr>       #   changes: dynamic-service-fee (fails under chaos),
node scripts/factory.mjs merge <pr>         #   bulk-discount (rolls out clean), health-version (no flag)
node scripts/factory.mjs status
```

Logs are in `logs/`. Demo repo: https://github.com/launchdarkly-demos/gyeutter-ld-release-autopilot-port-io-demo

## Pages to open

Open these tabs before a run. Use your own Port app (`app.port.io` for EU, `app.us.port.io` for US), your LaunchDarkly project, and your copy of the demo repo.

| Where | Page | What you'll see |
|---|---|---|
| Port | **Catalog → Service →** the demo repo's entity (`/serviceEntity?identifier=<repo name>`) | The **Open a change PR** and **Merge Autopilot PR** actions, autonomy, tier |
| Port | **Autopilot Plans** (`/autopilotPlans`) | Each PR's plan: analyzing → proposed → applied → merged, with the flag key |
| Port | **LaunchDarkly Releases** (`/ldReleases`) | Rollout step (`step 2 of 3 · 25%`), guardrail status, rollback |
| Port | **Runs History** / the bell icon | The approval request and each workflow run |
| LaunchDarkly | **Flags** in your project, production environment | The flag Autopilot creates. Open it to watch the guarded rollout and its metrics. |
| GitHub | The demo repo's **Pull requests** | Autopilot's comments and checks, the bridge's `@launchdarkly approve`, and the rollback summary |

`port/apply.mjs` creates the two Port catalog pages.

## Running the demo

1. In Port, run **Open a change PR** on the service (or `scripts/open-demo-pr.sh` from a terminal). Autopilot comments within a few minutes and the plan appears in Port.
2. Port's *govern-autopilot-plan* workflow asks the tier-1 approver. On approval, the bridge posts `@launchdarkly approve` and Autopilot commits the flag.
3. Merge with Port's *Merge Autopilot PR* (it refuses until Autopilot has applied its plan and its checks pass). Port runs *deploy-and-signal*, and the guarded rollout starts in production. Port's release entity shows the step (`step 2 of 3 · 25%`) and each guardrail's status. Without `GITHUB_INTEGRATION_ID` the workflow skips `deploy.yml` and only sends the signal.
4. The app started by `scripts/start.sh` pulls main and restarts within about 10 seconds of the merge.
5. Break it: `curl -XPOST localhost:3000/admin/chaos -d '{"on":true}'`. Autopilot rolls back, and Port's *autopilot-rollback-response* posts the summary on the PR and drops the service to approval-required.

## Known limits

- Autopilot has no API for proposals or approvals. The bridge parses the bot's comments and approves by commenting, using a GitHub token from a user connected to LaunchDarkly.
- The deploy signal endpoint and the release plan APIs are beta or documented only in guides.
- GitHub only. Not offered on LaunchDarkly's federal or EU instances.
- Port's `GET /v1/workflows/runs` ignores a workflow filter, so `scripts/factory.mjs` finds approvals by scanning recent runs.
- A PR that needs no flag still triggers the deploy signal on merge. LaunchDarkly records it and starts nothing.
- Quick tunnels expire and are rate limited. `scripts/start.sh` retries and re-points GitHub, LaunchDarkly and Port. GitHub drops a webhook's secret when its URL changes unless the secret is sent again, which `set-bridge-url.mjs` does.
