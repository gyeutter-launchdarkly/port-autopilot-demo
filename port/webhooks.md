# Port setup that needs the UI

`apply.mjs` creates the blueprints, workflows, scorecard, secrets and demo services. The steps below are done once in the Port UI.

The bridge receives the GitHub and LaunchDarkly webhooks itself and writes `autopilotPlan` and `ldRelease` entities through the Port API. You don't need a Port webhook data source for the demo.

1. **API credentials.** In Port, open the `...` menu (top right) > **Credentials**. Copy the Client ID and Client Secret into `../.env` as `PORT_CLIENT_ID` and `PORT_CLIENT_SECRET`. US-region orgs should also set `PORT_API_URL=https://api.us.port.io`.
   https://docs.port.io/platform-administration/secrets-management/port-secrets

2. **GitHub integration (github-ocean), hosted by Port.** Go to Data sources > **+ Data source** > GitHub and install it on the demo repo. This brings repos and PRs into the catalog, and it's required by the `deploy.yml` dispatch node in `deploy-and-signal`. Copy the integration's **installation ID** into `.env` as `GITHUB_INTEGRATION_ID`, then run `node apply.mjs` again so that workflow gets created.
   https://docs.port.io/context-lake/ingestion/ingest-data-into-port/native-integrations/available-integrations/git/github-ocean
   https://docs.port.io/workflows/build-workflows/nodes/action-nodes/integration-actions/git/github

3. **LaunchDarkly integration (optional).** Go to Data sources > **+ Data source** > LaunchDarkly, using a LaunchDarkly reader token. This adds projects, flags and per-environment flag status to the catalog next to the Autopilot entities. The demo workflows don't depend on it.
   https://docs.port.io/context-lake/ingestion/ingest-data-into-port/native-integrations/available-integrations/feature-management/launchdarkly

4. **Port Slack app (optional).** The approval step in `govern-autopilot-plan` notifies the approver by email automatically, and also sends a Slack message (`notifications: [{target: "slack"}]`) when the Port Slack app is installed and the approver has connected Slack. Without the app, approvers respond from email or the run page.
   https://docs.port.io/interface-builder/notifications/slack-app

5. **Port AI.** The `analyze` node in `autopilot-rollback-response` uses Port AI with the org's default LLM provider. Free orgs get a monthly AI invocation quota. Check that AI is enabled for the org.
   https://docs.port.io/port-ai/overview · https://docs.port.io/port-ai/limits-and-quotas

6. **Secrets, if `apply.mjs` couldn't set them.** Add `BRIDGE_URL` (no trailing slash) and `BRIDGE_TOKEN` under Builder > Organization settings > **Secrets**. Every workflow webhook node reads them as `{{ .secrets.BRIDGE_URL }}` and `{{ .secrets.BRIDGE_TOKEN }}`.
   https://docs.port.io/workflows/build-workflows/configure-and-test/data-flow#secrets

7. **Make the approver a Port user.** The `approverEmail` on each service must belong to a user in the Port org, or nobody can respond to the approval step.
