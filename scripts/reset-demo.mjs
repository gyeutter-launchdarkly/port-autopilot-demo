#!/usr/bin/env node
// Puts the demo back to its starting state so the next run starts clean:
//   GitHub: closes open change PRs, deletes their branches, restores the original files on main
//   LaunchDarkly: deletes the flags Autopilot created for those PRs
//   Port: deletes autopilotPlan and ldRelease entities, cancels waiting approvals, sets the service back to approval-required
//   Bridge: forgets tracked plans
// Merged PRs stay in GitHub's history.
//   node scripts/reset-demo.mjs [--dry-run]
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CHANGES } from '../bridge/src/changes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
process.loadEnvFile(`${root}.env`);
const dry = process.argv.includes('--dry-run');
const env = process.env;
const repo = env.DEMO_REPO;
const service = repo.split('/')[1];
const PORT_API = (env.PORT_API_URL ?? 'https://api.port.io').replace(/\/$/, '');
const LD_API = `${(env.LD_BASE_URL ?? 'https://app.launchdarkly.com').replace(/\/$/, '')}/api/v2`;
const step = (m) => console.log(`${dry ? '[dry-run] ' : ''}• ${m}`);

// Use the bridge's token so this works even when the gh CLI login lacks SSO access.
const ghEnv = { ...process.env, ...(process.env.GITHUB_TOKEN ? { GH_TOKEN: process.env.GITHUB_TOKEN } : {}) };
const gh = (args, input) =>
  JSON.parse(execFileSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])], { encoding: 'utf8', input: input && JSON.stringify(input), env: ghEnv, stdio: ['pipe', 'pipe', 'pipe'] }) || 'null');

async function http(url, { method = 'GET', headers = {}, body, ok = [] } = {}) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok && !ok.includes(res.status)) throw new Error(`${method} ${url} -> ${res.status}: ${text}`);
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

// --- Port: collect flag keys before deleting plans ---
const { data: auth } = await http(`${PORT_API}/v1/auth/access_token`, {
  method: 'POST',
  body: { clientId: env.PORT_CLIENT_ID, clientSecret: env.PORT_CLIENT_SECRET },
});
const port = (path, opts = {}) => http(`${PORT_API}${path}`, { ...opts, headers: { Authorization: `Bearer ${auth.accessToken}` } });
const list = async (bp) => (await port(`/v1/blueprints/${bp}/entities`)).data.entities ?? [];
const plans = await list('autopilotPlan');
const releases = await list('ldRelease');
const flagKeys = new Set([...plans, ...releases].map((e) => e.properties?.flagKey).filter(Boolean));
const stateFile = `${root}bridge/state.json`;
if (existsSync(stateFile)) for (const t of Object.values(JSON.parse(readFileSync(stateFile, 'utf8')))) t.flagKey && flagKeys.add(t.flagKey);

// --- GitHub ---
const branchPrefixes = Object.keys(CHANGES).map((c) => `${c}-`);
for (const pr of gh([`repos/${repo}/pulls?state=open&per_page=100`])) {
  if (!branchPrefixes.some((p) => pr.head.ref.startsWith(p))) continue;
  step(`close PR #${pr.number} (${pr.head.ref})`);
  if (!dry) gh(['-X', 'PATCH', `repos/${repo}/pulls/${pr.number}`, '-f', 'state=closed']);
}
for (const ref of gh([`repos/${repo}/git/matching-refs/heads/`])) {
  const branch = ref.ref.replace('refs/heads/', '');
  if (!branchPrefixes.some((p) => branch.startsWith(p))) continue;
  step(`delete branch ${branch}`);
  if (!dry) gh(['-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`]);
}
const files = new Set(Object.values(CHANGES).flatMap((c) => Object.keys(c.files)));
for (const path of files) {
  let current;
  try {
    current = gh([`repos/${repo}/contents/${path}`]);
  } catch {
    continue; // not on main
  }
  if (!existsSync(`${root}demo-app/${path}`)) {
    step(`delete ${path} from main (added by a change)`);
    if (!dry) gh(['-X', 'DELETE', `repos/${repo}/contents/${path}`, '-f', 'message=chore: reset demo baseline', '-f', `sha=${current.sha}`]);
    continue;
  }
  const original = readFileSync(`${root}demo-app/${path}`, 'utf8');
  if (Buffer.from(current.content, 'base64').toString('utf8') === original) {
    step(`${path} on main is already the original`);
    continue;
  }
  step(`restore ${path} on main`);
  if (!dry)
    gh(['-X', 'PUT', `repos/${repo}/contents/${path}`], {
      message: 'chore: reset demo to the flat-fee baseline',
      content: Buffer.from(original).toString('base64'),
      sha: current.sha,
    });
}

// --- LaunchDarkly ---
for (const key of flagKeys) {
  step(`delete flag ${key} in ${env.LD_PROJECT_KEY}`);
  if (!dry) {
    const r = await http(`${LD_API}/flags/${env.LD_PROJECT_KEY}/${key}`, { method: 'DELETE', headers: { Authorization: env.LD_API_TOKEN }, ok: [404] });
    if (r.status === 404) console.log('  (already gone)');
  }
}

// --- Port ---
for (const [bp, entities] of [['ldRelease', releases], ['autopilotPlan', plans]]) {
  for (const e of entities) {
    step(`delete Port ${bp} ${e.identifier}`);
    if (!dry) await port(`/v1/blueprints/${bp}/entities/${encodeURIComponent(e.identifier)}`, { method: 'DELETE', ok: [404] });
  }
}
// Approvals still waiting for old PRs would clutter the approver's inbox.
const { data: runs } = await port('/v1/workflows/runs?limit=100');
for (const r of runs.workflowRuns ?? []) {
  if (r.status !== 'WAITING_FOR_INPUT') continue;
  step(`cancel waiting Port run ${r.identifier}`);
  if (!dry) await port(`/v1/workflows/runs/${r.identifier}/cancel`, { method: 'POST', body: {} });
}
step(`set Port service ${service} autonomy to approval`);
if (!dry) await port(`/v1/blueprints/service/entities/${service}`, { method: 'PATCH', body: { properties: { autonomy: 'approval' } } });

// --- Bridge ---
step('reset bridge state');
if (!dry) {
  const r = await http(`http://localhost:${env.PORT ?? 8787}/actions/reset`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.BRIDGE_TOKEN}` },
    ok: [404],
  }).catch((e) => ({ error: e.message }));
  console.log(r.error ? `  bridge not reachable (${r.error}); delete bridge/state.json before starting it` : `  forgot ${r.data?.forgot ?? 0} plan(s)`);
}
console.log(dry ? '\nDry run only.' : '\nReset done. The app redeploys the baseline within about 10 seconds.');
