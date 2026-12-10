#!/usr/bin/env node
// Drives the factory through Port's API, the same way the Port UI buttons do:
//   node scripts/factory.mjs open <change>             # Port "Open a change PR"
//   node scripts/factory.mjs approve <pr> [reject]     # answer the approval Port is waiting on
//   node scripts/factory.mjs merge <pr>                # Port "Merge Autopilot PR"
//   node scripts/factory.mjs status                    # plans and releases in Port
// Changes: see bridge/src/changes.mjs.
import { CHANGES } from '../bridge/src/changes.mjs';

process.loadEnvFile(new URL('../.env', import.meta.url));
const env = process.env;
const API = (env.PORT_API_URL ?? 'https://api.port.io').replace(/\/$/, '');
const service = env.DEMO_REPO.split('/')[1];
const planId = (pr) => `${env.DEMO_REPO.replace(/[^A-Za-z0-9_-]/g, '_')}_${pr}`;
const [cmd, arg, extra] = process.argv.slice(2);

const { accessToken } = await fetch(`${API}/v1/auth/access_token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ clientId: env.PORT_CLIENT_ID, clientSecret: env.PORT_CLIENT_SECRET }),
}).then((r) => r.json());
async function port(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(data)}`);
  return data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs a self-serve workflow and waits for its result.
async function run(workflow, inputs) {
  const { workflowRun } = await port('POST', `/v1/workflows/${workflow}/runs`, { nodeIdentifier: 'trigger', inputs });
  for (let i = 0; i < 60; i++) {
    const { workflowRun: r } = await port('GET', `/v1/workflows/runs/${workflowRun.identifier}`);
    if (r.result) {
      const failed = r.nodeRuns.find((n) => n.result === 'FAILED');
      console.log(`${workflow}: ${r.result}${r.summary ? `\n${r.summary}` : ''}`);
      if (failed) console.log(`failed at ${failed.node.identifier}: ${JSON.stringify(failed.output).slice(0, 500)}`);
      process.exitCode = r.result === 'SUCCESS' ? 0 : 1;
      return r;
    }
    await sleep(2000);
  }
  throw new Error(`${workflow} run ${workflowRun.identifier} did not finish`);
}

if (cmd === 'open') {
  if (!CHANGES[arg]) throw new Error(`usage: open <${Object.keys(CHANGES).join('|')}>`);
  await run('open-demo-pr', { service, change: arg });
} else if (cmd === 'merge') {
  await run('merge-autopilot-pr', { plan: planId(arg) });
} else if (cmd === 'approve') {
  // Port's run listing is not filtered by workflow, so look through recent runs for the
  // approval node that names this PR.
  // The listing can omit node output, so fetch each waiting run in full.
  const { workflowRuns } = await port('GET', '/v1/workflows/runs?limit=50');
  const waiting = await Promise.all(
    workflowRuns.filter((r) => r.status === 'WAITING_FOR_INPUT').map((r) => port('GET', `/v1/workflows/runs/${r.identifier}`).then((d) => d.workflowRun)),
  );
  const node = waiting
    .flatMap((r) => r.nodeRuns)
    .find((n) => n.status === 'WAITING_FOR_INPUT' && JSON.stringify(n.output ?? {}).includes(`PR #${arg} `));
  if (!node) throw new Error(`No approval waiting for PR #${arg}. Has Autopilot proposed a plan yet?`);
  const button = extra === 'reject' ? 'reject' : 'approve';
  await port('POST', `/v1/workflows/nodes/runs/${node.identifier}/responses`, { buttonIdentifier: button, inputs: {} });
  console.log(`${button}d PR #${arg} in Port`);
} else if (cmd === 'status') {
  const list = async (bp) => (await port('GET', `/v1/blueprints/${bp}/entities`)).entities;
  for (const p of (await list('autopilotPlan')).sort((a, b) => a.properties.prNumber - b.properties.prNumber)) {
    const q = p.properties;
    console.log(`#${q.prNumber} ${q.status ?? 'analyzing'}${q.flagKey ? ` · ${q.flagKey}` : ''}${q.merged ? ' · merged' : ''}  ${p.title ?? ''}`);
  }
  for (const r of await list('ldRelease')) {
    const q = r.properties;
    console.log(`release ${q.flagKey} · ${q.environment}: ${q.status}${q.statusReason ? ` (${q.statusReason})` : ''} · ${q.rollout ?? q.currentPhase}${q.guardrails ? ` · ${q.guardrails}` : ""}`);
  }
} else {
  console.log('usage: node scripts/factory.mjs open <change> | approve <pr> [reject] | merge <pr> | status');
}
