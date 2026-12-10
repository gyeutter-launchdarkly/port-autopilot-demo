// Sends steady traffic from many distinct shoppers so guarded rollouts get enough
// contexts per variation (at least 10) to detect a regression quickly.
const base = process.env.APP_URL ?? 'http://localhost:3000';
const rps = Number(process.env.RPS ?? 20);
const users = Number(process.env.USERS ?? 2000);
let ok = 0, failed = 0;

setInterval(() => {
  for (let i = 0; i < rps; i++) {
    const user = `shopper-${Math.floor(Math.random() * users)}`;
    fetch(`${base}/api/quote?user=${user}`)
      .then((r) => (r.ok ? ok++ : failed++))
      .catch(() => failed++);
  }
}, 1000);

setInterval(() => {
  console.log(`${new Date().toLocaleTimeString()}  ok=${ok}  failed=${failed}`);
  ok = failed = 0;
}, 5000);
console.log(`sending ${rps} req/s to ${base}`);
