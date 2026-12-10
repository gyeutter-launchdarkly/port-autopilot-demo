// Sets up the LaunchDarkly side of the demo. Safe to re-run.
//   node ld/setup.mjs --dry-run   # print what would be sent
//   node ld/setup.mjs
// Needs LD_API_TOKEN (writer, plus updateAutomatedRolloutConfig) and BRIDGE_PUBLIC_URL.
// Release plan APIs are beta, so every request sends LD-API-Version: beta.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const dryRun = process.argv.includes('--dry-run');
const {
  LD_API_TOKEN,
  LD_BASE_URL = 'https://app.launchdarkly.com',
  LD_PROJECT_KEY = 'port-autopilot-demo',
  LD_ENVIRONMENT = 'production',
  LD_WEBHOOK_SECRET,
  BRIDGE_PUBLIC_URL,
} = process.env;

if (!dryRun && (!LD_API_TOKEN || !BRIDGE_PUBLIC_URL || !LD_WEBHOOK_SECRET)) {
  console.error('Set LD_API_TOKEN, BRIDGE_PUBLIC_URL and LD_WEBHOOK_SECRET (see .env.example)');
  process.exit(1);
}

const P = LD_PROJECT_KEY;
const ENV = LD_ENVIRONMENT;
const ENV_PLAN = 'guarded-checkout';
const FLAG_PLAN_NAME = 'Checkout release';
const FLAG_PLAN_KEY = 'checkout-release';
const minutes = (n) => n * 60_000;

async function ld(method, path, body, { okStatuses = [] } = {}) {
  if (dryRun && method !== 'GET') {
    console.log(`[dry-run] ${method} ${path}\n${JSON.stringify(body, null, 2)}\n`);
    return {};
  }
  if (dryRun) return null;
  const res = await fetch(`${LD_BASE_URL}/api/v2${path}`, {
    method,
    headers: { Authorization: LD_API_TOKEN, 'Content-Type': 'application/json', 'LD-API-Version': 'beta' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (res.ok) return data;
  if (okStatuses.includes(res.status)) return { _status: res.status, ...data };
  throw new Error(`${method} ${path} -> ${res.status}: ${text}`);
}

const step = (msg) => console.log(`• ${msg}`);

// 1. Project with a single production environment.
const project = await ld('GET', `/projects/${P}`, null, { okStatuses: [404] });
if (!project || project._status === 404) {
  step(`create project ${P}`);
  await ld('POST', '/projects', {
    key: P,
    name: 'Port × Release Autopilot demo',
    environments: [{ key: ENV, name: 'Production', color: '3b5bdb' }],
  });
} else step(`project ${P} exists`);

// 2. Guardrail metrics, tracked by demo-app/src/server.js.
for (const metric of [
  {
    key: 'checkout-error',
    name: 'Checkout error rate',
    kind: 'custom',
    eventKey: 'checkout-error',
    isNumeric: false,
    successCriteria: 'LowerThanBaseline',
    randomizationUnits: ['user'],
    description: 'Quote requests that returned a 5xx. Guards checkout releases.',
  },
  {
    key: 'checkout-latency',
    name: 'Checkout latency',
    kind: 'custom',
    eventKey: 'checkout-latency',
    isNumeric: true,
    unit: 'ms',
    unitAggregationType: 'average',
    successCriteria: 'LowerThanBaseline',
    randomizationUnits: ['user'],
    description: 'Quote handler latency in milliseconds.',
  },
]) {
  const r = await ld('POST', `/metrics/${P}`, metric, { okStatuses: [409] });
  step(`metric ${metric.key} ${r?._status === 409 ? 'exists' : 'created'}`);
}

// 3. Environment release plan: guarded rollout in three steps, auto-rollback on errors.
const envPlan = {
  key: ENV_PLAN,
  name: 'Guarded checkout rollout',
  description: '5% → 25% → 50% → 100%, 3 minutes per step. Rolls back on a checkout error regression.',
  releaseMethod: 'progressive_release',
  progressiveRelease: {
    randomizationUnit: 'user',
    advancementMode: 'automatic',
    cleanupBehavior: 'remove_rules_and_update_default_rule',
    phases: [
      {
        description: 'All shoppers',
        clauses: [{ contextKind: 'user', attribute: 'kind', op: 'in', values: ['user'] }],
        steps: [
          { allocation: 5_000, durationMillis: minutes(3) },
          { allocation: 25_000, durationMillis: minutes(3) },
          { allocation: 50_000, durationMillis: minutes(3) },
        ],
      },
    ],
    metrics: {
      'checkout-error': { isGroup: false, autoRollback: true },
      'checkout-latency': { isGroup: false, autoRollback: false },
    },
  },
};
const existingEnvPlan = await ld('GET', `/projects/${P}/environments/${ENV}/release-plans/${ENV_PLAN}`, null, { okStatuses: [404] });
if (!existingEnvPlan || existingEnvPlan._status === 404) {
  await ld('POST', `/projects/${P}/environments/${ENV}/release-plans`, envPlan);
  step(`environment release plan ${ENV_PLAN} created`);
} else {
  const { key, ...update } = envPlan;
  await ld('PUT', `/projects/${P}/environments/${ENV}/release-plans/${ENV_PLAN}`, update);
  step(`environment release plan ${ENV_PLAN} updated`);
}

// 4. Default flag release plan. Production waits for the deploy signal Port sends.
const flagPlan = {
  key: FLAG_PLAN_KEY,
  name: FLAG_PLAN_NAME,
  description: 'Starts in production when Port signals the deploy (webhook trigger).',
  default: true, // PUT replaces the whole plan, so always resend default: true
  executionMode: 'sequential',
  environments: [{ environmentKey: ENV, environmentReleasePlanKey: ENV_PLAN, triggerType: 'webhook', isImmediate: false }],
};
const plans = await ld('GET', `/projects/${P}/flag-release-plans`);
const existingFlagPlan = (plans?.items ?? []).find((p) => p.key === FLAG_PLAN_KEY || p.name === FLAG_PLAN_NAME);
if (existingFlagPlan) {
  const { key, ...update } = flagPlan;
  await ld('PUT', `/projects/${P}/flag-release-plans/${existingFlagPlan.key}`, update);
  step(`flag release plan "${FLAG_PLAN_NAME}" updated`);
} else {
  await ld('POST', `/projects/${P}/flag-release-plans`, flagPlan);
  step(`flag release plan "${FLAG_PLAN_NAME}" created (project default)`);
}

// 5. Signed webhook to the bridge for this project's flag changes.
const hookUrl = `${(BRIDGE_PUBLIC_URL ?? 'https://bridge.example.com').replace(/\/$/, '')}/webhooks/launchdarkly`;
const hooks = await ld('GET', '/webhooks');
const existingHook = (hooks?.items ?? []).find((h) => h.url === hookUrl);
const hook = {
  name: `Port bridge (${P})`,
  url: hookUrl,
  sign: true,
  secret: LD_WEBHOOK_SECRET ?? '<LD_WEBHOOK_SECRET>',
  on: true,
  tags: ['port-autopilot-demo'],
  statements: [{ effect: 'allow', actions: ['*'], resources: [`proj/${P}:env/*:flag/*`] }],
};
if (existingHook) step(`webhook to ${hookUrl} exists`);
else {
  await ld('POST', '/webhooks', hook);
  step(`webhook to ${hookUrl} created`);
}

// 6. SDK key for the demo app.
const env = await ld('GET', `/projects/${P}/environments/${ENV}`);
console.log(`\nLD_SDK_KEY for demo-app: ${env?.apiKey ?? '(run without --dry-run)'}`);
console.log(`
Still manual (no public API):
  1. Org settings → Integrations → GitHub App → install on the demo repo (needs a GitHub org owner).
  2. Project ${P} → Settings → Automations: add the repo, turn on Auto-flagging and Auto-releasing.
  3. Connect your GitHub account to LaunchDarkly (prompted on first PR) so @launchdarkly commands work.
`);
