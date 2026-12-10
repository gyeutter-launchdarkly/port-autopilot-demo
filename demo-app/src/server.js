import { createServer } from 'node:http';
import { quote } from './pricing.js';
import { chaos } from './chaos.js';
import { closeFlags, startFlags, track, userContext } from './flags.js';

const json = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const sampleCart = { items: [{ sku: 'tee', price: 2500, qty: 2 }, { sku: 'mug', price: 1400, qty: 1 }] };

async function handleQuote(req, res, url) {
  const userKey = url.searchParams.get('user') ?? 'anonymous';
  const ctx = userContext(userKey, { country: url.searchParams.get('country') ?? 'US' });
  const started = performance.now();
  try {
    const result = await quote(sampleCart, ctx);
    track('checkout-latency', ctx, performance.now() - started);
    json(res, 200, result);
  } catch (e) {
    track('checkout-error', ctx);
    track('checkout-latency', ctx, performance.now() - started);
    json(res, 500, { error: e.message });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') return json(res, 200, { ok: true, chaos: chaos.on });
  if (url.pathname === '/api/quote') return handleQuote(req, res, url);
  if (url.pathname === '/admin/chaos' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    chaos.set(JSON.parse(body || '{}').on);
    return json(res, 200, { chaos: chaos.on });
  }
  json(res, 404, { error: 'not found' });
});

await startFlags();
const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`checkout-api on :${port}`));
process.on('SIGINT', async () => { await closeFlags(); process.exit(0); });
