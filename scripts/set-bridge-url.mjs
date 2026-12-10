#!/usr/bin/env node
// Points everything at a new public bridge URL (quick tunnel URLs change on restart):
// .env, the demo repo's GitHub webhook, the LaunchDarkly webhook and Port's BRIDGE_URL secret.
//   node scripts/set-bridge-url.mjs https://<new>.trycloudflare.com
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const url = process.argv[2]?.replace(/\/$/, '');
if (!/^https:\/\//.test(url ?? '')) {
  console.error('usage: node scripts/set-bridge-url.mjs https://<public bridge url>');
  process.exit(1);
}
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
process.loadEnvFile(envPath);
const { DEMO_REPO, LD_API_TOKEN, LD_BASE_URL = 'https://app.launchdarkly.com', PORT_CLIENT_ID, PORT_CLIENT_SECRET } = process.env;
const PORT_API_URL = (process.env.PORT_API_URL ?? 'https://api.port.io').replace(/\/$/, '');
const old = process.env.BRIDGE_PUBLIC_URL;

// 1. .env
let text = readFileSync(envPath, 'utf8');
for (const k of ['BRIDGE_PUBLIC_URL', 'BRIDGE_URL']) {
  text = new RegExp(`^${k}=`, 'm').test(text) ? text.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${url}`) : `${text.trimEnd()}\n${k}=${url}\n`;
}
writeFileSync(envPath, text);
console.log('• .env updated');

// 2. GitHub webhook on the demo repo (uses the gh CLI session). GitHub replaces the whole
//    config on update, so the secret must be sent again or signatures stop.
// Use the bridge's token so this works even when the gh CLI login lacks SSO access.
const ghEnv = { ...process.env, ...(process.env.GITHUB_TOKEN ? { GH_TOKEN: process.env.GITHUB_TOKEN } : {}) };
const gh = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', env: ghEnv }) || 'null');
const hooks = gh(`repos/${DEMO_REPO}/hooks`);
const hook = hooks.find((h) => h.config.url.endsWith('/webhooks/github'));
if (hook) {
  gh('-X', 'PATCH', `repos/${DEMO_REPO}/hooks/${hook.id}`, '-f', `config[url]=${url}/webhooks/github`, '-f', 'config[content_type]=json', '-f', `config[secret]=${process.env.GITHUB_WEBHOOK_SECRET}`);
  console.log(`• GitHub webhook ${hook.id} -> ${url}/webhooks/github`);
} else console.log('• no GitHub bridge webhook found; run scripts/new-demo-repo.sh');

// 3. LaunchDarkly webhook.
const ld = async (method, path, body) => {
  const res = await fetch(`${LD_BASE_URL}/api/v2${path}`, {
    method,
    headers: { Authorization: LD_API_TOKEN, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`LD ${method} ${path} -> ${res.status}: ${await res.text()}`);
  return res.json();
};
const ldHooks = (await ld('GET', '/webhooks')).items ?? [];
const ldHook = ldHooks.find((h) => h.url === `${old}/webhooks/launchdarkly`) ?? ldHooks.find((h) => (h.tags ?? []).includes('port-autopilot-demo'));
if (ldHook) {
  await ld('PATCH', `/webhooks/${ldHook._id}`, [{ op: 'replace', path: '/url', value: `${url}/webhooks/launchdarkly` }]);
  console.log(`• LaunchDarkly webhook ${ldHook._id} -> ${url}/webhooks/launchdarkly`);
} else console.log('• no LaunchDarkly bridge webhook found; run node ld/setup.mjs');

// 4. Port secret.
const auth = await fetch(`${PORT_API_URL}/v1/auth/access_token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ clientId: PORT_CLIENT_ID, clientSecret: PORT_CLIENT_SECRET }),
}).then((r) => r.json());
const res = await fetch(`${PORT_API_URL}/v1/organization/secrets/BRIDGE_URL`, {
  method: 'PATCH',
  headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ secretValue: url }),
});
console.log(res.ok ? '• Port secret BRIDGE_URL updated' : `• Port secret update failed: ${res.status} ${await res.text()}`);
