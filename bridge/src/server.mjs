// HTTP entry point for the bridge. Run: node src/server.mjs  (reads ../.env if present)
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { Bridge } from './bridge.mjs';
import { GitHubClient, LdClient, PortClient, verifyHmac } from './clients.mjs';

const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const dryRun = env.DRY_RUN === '1';
const required = ['BRIDGE_TOKEN', ...(dryRun ? [] : ['PORT_CLIENT_ID', 'PORT_CLIENT_SECRET', 'LD_API_TOKEN', 'LD_PROJECT_KEY', 'GITHUB_TOKEN'])];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing env vars: ${missing.join(', ')} (see .env.example)`);
  process.exit(1);
}
for (const k of ['GITHUB_WEBHOOK_SECRET', 'LD_WEBHOOK_SECRET']) {
  if (!env[k]) console.warn(`warning: ${k} not set, so incoming webhooks are not verified`);
}

const bridge = new Bridge({
  port: new PortClient({ clientId: env.PORT_CLIENT_ID, clientSecret: env.PORT_CLIENT_SECRET, apiUrl: env.PORT_API_URL, dryRun }),
  ld: new LdClient({ apiToken: env.LD_API_TOKEN, baseUrl: env.LD_BASE_URL, projectKey: env.LD_PROJECT_KEY ?? 'demo', dryRun }),
  gh: new GitHubClient({ token: env.GITHUB_TOKEN, dryRun }),
  stateFile: env.STATE_FILE ?? fileURLToPath(new URL('../state.json', import.meta.url)),
});

const send = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const bearerOk = (req) => {
  const got = Buffer.from(req.headers.authorization ?? '');
  const want = Buffer.from(`Bearer ${env.BRIDGE_TOKEN}`);
  return got.length === want.length && timingSafeEqual(got, want);
};

const actions = {
  '/actions/approve': (b) => bridge.approve(b),
  '/actions/signal-deploy': (b) => bridge.signalDeploy(b),
  '/actions/stop-release': (b) => bridge.stopRelease(b),
  '/actions/pr-comment': (b) => bridge.prComment(b),
  '/actions/open-pr': (b) => bridge.openPr(b),
  '/actions/reset': () => bridge.reset(),
  '/actions/merge-pr': (b) => bridge.mergePr(b),
};

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (req.method === 'GET' && path === '/healthz') {
      return send(res, 200, { ok: true, dryRun, tracked: Object.keys(bridge.tracked).length });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
    const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};

    if (path === '/webhooks/github') {
      if (!verifyHmac(env.GITHUB_WEBHOOK_SECRET, raw, req.headers['x-hub-signature-256'], { prefix: 'sha256=' })) {
        return send(res, 401, { ok: false, error: 'bad signature' });
      }
      const result = await bridge.onGitHubEvent(req.headers['x-github-event'], body);
      return send(res, 200, { ok: true, result });
    }
    if (path === '/webhooks/launchdarkly') {
      if (!verifyHmac(env.LD_WEBHOOK_SECRET, raw, req.headers['x-ld-signature'])) {
        return send(res, 401, { ok: false, error: 'bad signature' });
      }
      return send(res, 200, { ok: true, result: await bridge.onLdWebhook(body) });
    }
    if (actions[path]) {
      if (!bearerOk(req)) return send(res, 401, { ok: false, error: 'bad token' });
      return send(res, 200, { ok: true, ...(await actions[path](body)) });
    }
    return send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    console.error(`${req.method} ${path}: ${e.message}`);
    return send(res, e.status ?? 500, { ok: false, error: e.message });
  }
});

const listenPort = Number(env.PORT ?? 8787);
server.listen(listenPort, () => console.log(`bridge listening on :${listenPort}${dryRun ? ' (dry run)' : ''}`));

const pollMs = Number(env.POLL_MS ?? 15000);
setInterval(() => bridge.pollAll(), pollMs).unref();
if (!dryRun && env.DEMO_REPO) {
  const reconcile = () => bridge.reconcile(env.DEMO_REPO).catch((e) => console.error(`reconcile: ${e.message}`));
  setInterval(reconcile, Number(env.RECONCILE_MS ?? 60000)).unref();
  setTimeout(reconcile, 3000).unref();
}
