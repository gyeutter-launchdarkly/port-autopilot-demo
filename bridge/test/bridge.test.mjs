import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Bridge } from '../src/bridge.mjs';

const fx = (n) => readFileSync(new URL(`./fixtures/comment${n}.md`, import.meta.url), 'utf8');

function fakes() {
  const entities = {};
  const port = {
    async upsert(bp, e) {
      const k = `${bp}/${e.identifier}`;
      const prev = entities[k] ?? { properties: {}, relations: {} };
      entities[k] = { ...prev, ...e, properties: { ...prev.properties, ...e.properties }, relations: { ...prev.relations, ...e.relations } };
      return entities[k];
    },
    async get(bp, id) { return entities[`${bp}/${id}`] ?? null; },
  };
  const comments = [];
  const gh = { async comment(repo, n, body) { comments.push({ repo, n, body }); return { html_url: 'u' }; } };
  const signals = [];
  let release = { id: 'rel-1', status: 'in_progress', currentPhaseIndex: 0, phases: [{}, {}] };
  const ld = {
    async signalDeploy(a) { signals.push(a); return { outcome: signals.length === 1 ? 'pending' : 'recorded' }; },
    async latestRelease() { return release; },
    async stopRelease(a) { release = { ...release, status: 'reverted', statusReason: 'reverted_manual', currentPhaseIndex: null }; },
    flagUrl: (f, e) => `https://ld/${f}/${e}`,
  };
  return { entities, port, gh, ld, comments, signals, setRelease: (r) => (release = { ...release, ...r }) };
}

const repository = { full_name: 'acme/checkout-api', name: 'checkout-api' };
const issue = { number: 7, title: 'New pricing', html_url: 'https://github.com/acme/checkout-api/pull/7', pull_request: { html_url: 'https://github.com/acme/checkout-api/pull/7' } };
const bot = (body) => ({ user: { login: 'launchdarkly[bot]' }, body, html_url: 'c' });
const ID = 'acme_checkout-api_7';

test('full PR lifecycle', async () => {
  const f = fakes();
  const b = new Bridge({ port: f.port, ld: f.ld, gh: f.gh, log: () => {}, retryDelayMs: 5 });

  await b.onGitHubEvent('pull_request', { action: 'opened', repository, pull_request: { number: 7, title: 'New pricing', html_url: issue.html_url } });
  assert.equal(f.entities[`autopilotPlan/${ID}`].relations.service, 'checkout-api');

  const ignored = await b.onGitHubEvent('issue_comment', { action: 'created', repository, issue, comment: { user: { login: 'someone' }, body: 'hi' } });
  assert.ok(ignored.ignored);

  await b.onGitHubEvent('issue_comment', { action: 'created', repository, issue, comment: bot(fx(1)) });
  let plan = f.entities[`autopilotPlan/${ID}`];
  assert.equal(plan.properties.status, 'proposed');
  assert.equal(plan.properties.flagKey, 'perks-clip-banner');
  assert.deepEqual(plan.properties.environments, ['dev']);
  assert.match(plan.properties.releasePlan, /guarded-cart-feature/);

  await b.onGitHubEvent('check_run', { action: 'completed', repository, check_run: { name: 'LaunchDarkly / Flag suggestion', status: 'completed', conclusion: 'neutral', output: { title: 'Feature flag suggested' }, app: { slug: 'launchdarkly' }, pull_requests: [{ number: 7 }] } });
  await b.onGitHubEvent('check_run', { action: 'completed', repository, check_run: { name: 'LaunchDarkly / Analysis', status: 'completed', conclusion: 'success', output: { title: 'Analysis complete' }, app: { slug: 'launchdarkly' }, pull_requests: [{ number: 7 }] } });
  plan = f.entities[`autopilotPlan/${ID}`];
  assert.equal(plan.properties.checks['Flag suggestion'].conclusion, 'neutral');
  assert.equal(plan.properties.checks['Analysis'].title, 'Analysis complete');

  const r = await b.approve({ repo: 'acme/checkout-api', prNumber: 7, approver: 'lead@acme.com' });
  assert.equal(f.comments[0].body, '@launchdarkly approve');
  await assert.rejects(b.approve({ repo: 'acme/checkout-api', prNumber: 7, command: 'merge it' }), /unsupported/);

  await b.onGitHubEvent('issue_comment', { action: 'created', repository, issue, comment: bot(fx(2)) });
  plan = f.entities[`autopilotPlan/${ID}`];
  assert.equal(plan.properties.status, 'applied');
  assert.equal(plan.properties.rolloutConfigId, '8b30cfaa-7c80-48dd-a22a-7b7180618e0f');

  await b.onGitHubEvent('pull_request', { action: 'closed', repository, pull_request: { number: 7, merged: true, merge_commit_sha: 'abc123' } });
  plan = f.entities[`autopilotPlan/${ID}`];
  assert.equal(plan.properties.merged, true);
  assert.equal(plan.properties.mergeSha, 'abc123');

  const s = await b.signalDeploy({ repo: 'acme/checkout-api', environment: 'dev', sha: 'abc123' });
  assert.equal(s.outcome, 'pending');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.signals.length, 2, 'retried after pending');

  await b.pollAll();
  let rel = f.entities['ldRelease/perks-clip-banner_dev'];
  assert.equal(rel.properties.status, 'in_progress');
  assert.equal(rel.properties.currentPhase, '1 of 2');
  assert.equal(rel.relations.plan, ID);

  f.setRelease({ status: 'reverted', statusReason: 'reverted_regression_detected', currentPhaseIndex: null });
  await b.onLdWebhook({ target: { resources: ['proj/demo:env/dev:flag/perks-clip-banner'] } });
  rel = f.entities['ldRelease/perks-clip-banner_dev'];
  assert.equal(rel.properties.status, 'reverted');
  assert.equal(rel.properties.statusReason, 'reverted_regression_detected');

  await b.prComment({ repo: 'acme/checkout-api', prNumber: 7, body: 'Rolled back' });
  assert.equal(f.comments.at(-1).body, 'Rolled back');
});

test('release status shows step, audience share and guardrails', async () => {
  const { describeRollout } = await import('../src/bridge.mjs');
  const phase = {
    currentStepIndex: 1,
    metricStatuses: { 'checkout-error': 'regressed', 'checkout-latency': 'ok' },
    steps: [{ allocation: 5000 }, { allocation: 25000 }, { allocation: 50000 }],
  };
  assert.equal(describeRollout({ status: 'in_progress' }, phase), 'step 2 of 3 · 25%');
  assert.equal(describeRollout({ status: 'completed' }, phase), '100% · complete');
  assert.equal(describeRollout({ status: 'reverted' }, phase), 'rolled back to 0%');

  const upserts = [];
  const b = new Bridge({
    port: { upsert: async (bp, e) => upserts.push(e), get: async () => null },
    ld: {
      latestRelease: async () => ({ id: 'r', status: 'reverted', statusReason: 'reverted_regression_detected', currentPhaseIndex: null, phases: [phase] }),
      flagUrl: () => 'u',
    },
    gh: {},
    log: () => {},
  });
  b.tracked = { p: { flagKey: 'f', environments: ['production'], applied: true, service: 's' } };
  await b.pollAll();
  assert.equal(upserts[0].properties.guardrails, 'checkout-error: regressed, checkout-latency: ok');
  assert.equal(upserts[0].properties.regressedMetrics, 'checkout-error');
  assert.equal(b.tracked.p.done, true, 'finished releases stop being polled');
});
