// Prepared code changes Port can open as PRs on the demo repo. None of them adds a flag:
// Release Autopilot decides whether each one needs one. Edits are made against the demo-app
// baseline, which is also what scripts/reset-demo.mjs restores.
import { readFileSync } from 'node:fs';

const baseline = (path) => readFileSync(new URL(`../../demo-app/${path}`, import.meta.url), 'utf8');
const edit = (path, from, to) => {
  const text = baseline(path);
  if (!text.includes(from)) throw new Error(`changes.mjs: ${path} no longer contains the text this change edits`);
  return text.replace(from, to);
};

export const CHANGES = {
  // The default demo change. It adds a new dependency call, a new endpoint and new response fields
  // to every checkout quote, so Autopilot proposes a flag; it also fails under chaos.
  'dynamic-service-fee': {
    title: 'Dynamic service fee from the fee schedule',
    commit: 'feat: dynamic service fee from the fee schedule',
    body: [
      'Replaces the flat 5% service fee with tiered fees looked up from the fee schedule: 3% under $50, 5% under $150, 7% above.',
      '',
      '- Every checkout quote now waits on a fee schedule lookup (`src/feeSchedule.js`), a new dependency in the checkout path.',
      '- Quote responses gain `feeRate` and `feeTier`, and `pricing` changes from `flat` to `dynamic`.',
      '- New endpoint `GET /api/fee-schedule` so the storefront can show the tiers.',
      '',
      'This changes what every customer pays at checkout.',
    ].join('\n'),
    files: {
      'src/feeSchedule.js': `import { chaos } from './chaos.js';

// Fee tiers by cart subtotal (cents). Looked up on every quote and cached for a minute.
const TIERS = [
  { tier: 'small', upTo: 5000, rate: 0.03 },
  { tier: 'standard', upTo: 15000, rate: 0.05 },
  { tier: 'large', upTo: null, rate: 0.07 },
];
const TTL_MS = 60_000;
let cached = null;

export async function getFeeSchedule() {
  chaos.maybeFail('feeSchedule');
  if (cached && Date.now() - cached.at < TTL_MS) return cached.tiers;
  await new Promise((r) => setTimeout(r, 15)); // schedule lookup
  cached = { at: Date.now(), tiers: TIERS };
  return TIERS;
}
`,
      'src/pricing.js': `import { getFeeSchedule } from './feeSchedule.js';

// Service fee comes from the fee schedule tier for the cart's subtotal.
export async function quote(cart) {
  const subtotal = cart.items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const tiers = await getFeeSchedule();
  const { tier, rate } = tiers.find((t) => t.upTo === null || subtotal < t.upTo);
  const fee = Math.round(subtotal * rate);
  return { subtotal, fee, feeRate: rate, feeTier: tier, total: subtotal + fee, pricing: 'dynamic' };
}
`,
      'src/server.js': edit(
        'src/server.js',
        "  if (url.pathname === '/api/quote') return handleQuote(req, res, url);",
        "  if (url.pathname === '/api/quote') return handleQuote(req, res, url);\n  if (url.pathname === '/api/fee-schedule') return json(res, 200, { tiers: await getFeeSchedule() });",
      ).replace(
        "import { quote } from './pricing.js';",
        "import { quote } from './pricing.js';\nimport { getFeeSchedule } from './feeSchedule.js';",
      ),
    },
  },
  // Risky pricing change with no fault path: the guarded rollout should complete.
  'bulk-discount': {
    title: 'Take 10% off carts over $50',
    commit: 'feat: 10% bulk discount on carts over $50',
    body: 'Adds a 10% discount on carts over $50. The service fee is charged on the discounted subtotal, and quotes return the discount as its own field.',
    files: {
      'src/pricing.js': `// Current pricing: a flat 5% service fee, plus 10% off carts over $50.
export function quote(cart) {
  const subtotal = cart.items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const discount = subtotal > 5000 ? Math.round(subtotal * 0.1) : 0;
  const fee = Math.round((subtotal - discount) * 0.05);
  return { subtotal, discount, fee, total: subtotal - discount + fee, pricing: 'flat' };
}
`,
    },
  },
  // Low-risk operational change: Autopilot should say no flag is needed.
  'health-version': {
    title: 'Report version and uptime on /healthz',
    commit: 'chore: report version and uptime on /healthz',
    body: 'Adds the package version and process uptime to the /healthz response so deploy checks can confirm which build is live. No customer-facing behavior changes.',
    files: {
      'src/server.js': edit(
        'src/server.js',
        "if (url.pathname === '/healthz') return json(res, 200, { ok: true, chaos: chaos.on });",
        "if (url.pathname === '/healthz') {\n    return json(res, 200, { ok: true, chaos: chaos.on, version, uptimeSeconds: Math.round(process.uptime()) });\n  }",
      ).replace(
        "import { closeFlags, startFlags, track, userContext } from './flags.js';",
        "import { closeFlags, startFlags, track, userContext } from './flags.js';\nimport { readFileSync } from 'node:fs';\n\nconst { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
      ),
      'README.md': baseline('README.md').trimEnd() + '\n\n`GET /healthz` returns `{ ok, chaos, version, uptimeSeconds }`.\n',
    },
  },
};
