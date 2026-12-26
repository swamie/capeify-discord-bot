// Runs the admin dashboard on its own with a throwaway database and made-up sales, so you can look at it.
//   node scripts/admin-preview.js 7       then open http://127.0.0.1:8210/admin-preview
// The number is how many sales to make up (7, 3000, 0). PORT changes the port. Never point this at the real database.
//
// The login is real apart from the keys: this script signs its own token, and the server checks it like Cloudflare's.
// Listing codes works too, with a made-up checker: a code starting with BAD fails, one starting with UNSURE can't be checked.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SALES = Number(process.argv[2] ?? 7);
const PORT = Number(process.env.PORT || 8210);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-admin-preview-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
Object.assign(process.env, {
  DB_PATH: path.join(dir, 'preview.db'), CODE_SECRET: 'preview-only-secret-123',
  STORE_ADMIN_PATH: '/admin-preview', STORE_ACCESS_TEAM: 'preview.cloudflareaccess.com', STORE_ACCESS_AUD: 'preview',
});
delete process.env.STORE_ORIGIN;
globalThis.fetch = async (url) => { throw new Error(`the preview never goes online: ${url}`); };

const { db, products, codes, orders, suppliers, trust, tx } = require('../src/db');
const codecheck = require('../src/codecheck');
const store = require('../src/store/server');

// ---------- made-up sales, the same every run ----------
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (weights) => { let at = rnd() * weights.reduce((a, b) => a + b, 0); return weights.findIndex((w) => (at -= w) < 0); };
const DAY = 86400000;
const NOW = Date.now();
const NAMES = { 501: 'Marlow', 502: 'juniper.k', 503: 'Oskar', 504: 'tidepool', 505: 'A supplier with quite a long display name' };
const BUYERS = ['Wren', 'pixelfox', 'Tamsin', 'northbound', 'Ludo', 'kestrel_', 'Mika', 'greyson', 'Ines', 'bramble', 'otto', 'saffron', 'Dex', 'lumen', 'halvard', 'poppy'];
const sellers = Object.keys(NAMES);
sellers.forEach((id) => { suppliers.setStatus(id, 'approved'); trust.setTrusted(id, true); });
const capes = products.all();
const PRICE = [1299, 899, 2499, 499, 699, 399, 1599, 299];
const DEMAND = [30, 12, 4, 25, 9, 6, 2, 0];
const HOURS = Array.from({ length: 24 }, (_, h) => 1 + 9 * Math.exp(-((((h - 20 + 36) % 24) - 12) ** 2) / 12));
const WEEKDAYS = [6, 3, 3, 3, 4, 7, 8]; // from Sunday
let n = 0;
const newCodes = (count) => Array.from({ length: count }, () => `PREVIEW-${++n}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`);

function madeUpTime(spanDays) {
  for (;;) {
    const at = new Date(NOW - Math.floor(spanDays * rnd() ** 1.4) * DAY);
    if (rnd() * 8 > WEEKDAYS[at.getUTCDay()]) continue;
    at.setUTCHours(pick(HOURS), Math.floor(rnd() * 60), Math.floor(rnd() * 60));
    if (at.getTime() < NOW) return at.getTime();
  }
}
function order({ at, end }) {
  const i = pick(DEMAND);
  const from = rnd() < 0.15 ? 'house' : sellers[pick([10, 6, 4, 2, 1])];
  const qty = 1 + pick([80, 14, 4, 0, 2]);
  const web = rnd() < 0.3;
  codes.add(capes[i].id, from, Math.round(PRICE[i] * (0.9 + rnd() * 0.25)), newCodes(qty));
  const o = orders.reserve(web ? `web:${++n}` : `9${pick(Array.from({ length: Math.max(6, SALES / 6) }, (_, k) => 1 / (k + 2)))}`, capes[i].id, qty, ['ltc', 'btc', 'eth', 'sol', 'usdt'][pick([50, 15, 12, 14, 9])], 30, { source: web ? 'web' : 'discord' });
  if (end > 0.78) orders.release(o.id, end > 0.9 ? 'cancelled' : 'expired');
  else {
    const sold = orders.fulfill(o.id).codes;
    db.prepare('UPDATE orders SET paid_at = ?, vouched = ? WHERE id = ?').run(Math.min(NOW - 1, at + 240000), rnd() < 0.5 ? 1 : 0, o.id);
    db.prepare('UPDATE sales SET sold_at = ? WHERE order_id = ?').run(Math.min(NOW - 1, at + 240000), o.id);
    if (rnd() < 0.01) trust.clawBack(sold[0].id);
  }
  db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(at, o.id);
}
tx(() => {
  const made = [];
  for (let sold = 0; sold < SALES;) {
    const end = rnd();
    made.push({ at: madeUpTime(SALES > 100 ? 260 : 12), end });
    if (end <= 0.78) sold++;
  }
  made.sort((a, b) => a.at - b.at).forEach(order);
  if (!SALES) return;
  capes.forEach((c, i) => {
    if (i === 4) return; // one sold out cape
    sellers.slice(0, 1 + (i % 4)).forEach((s, k) => codes.add(c.id, s, Math.round(PRICE[i] * (1 + k * 0.05)), newCodes(1 + ((i * 5 + k * 3) % 9))));
    if (i % 3 === 0) codes.add(c.id, 'house', PRICE[i] - 50, newCodes(4));
  });
  codes.add(capes[1].id, '501', 899, newCodes(3), 'review');
  codes.add(capes[4].id, 'house', 649, newCodes(1));
  orders.reserve('99998', capes[4].id, 1, 'ltc', 30);
  codes.add(capes[4].id, 'house', 69, newCodes(2), 'review');
  orders.reserve('99999', capes[3].id, 2, 'ltc', 30);
  suppliers.requestPayout('501', 1000, 'ltc', 'preview');
});

// ---------- stand-ins for Discord, the code checker and Cloudflare ----------
const user = (id) => {
  const name = NAMES[id] || BUYERS[Number(String(id).slice(1)) % BUYERS.length] + (Number(String(id).slice(1)) >= BUYERS.length ? String(id).slice(1) : '');
  return { username: name, globalName: name, send: async () => {} };
};
const client = { users: { cache: new Map(), fetch: async (id) => user(id) }, channels: { fetch: async () => null } };
codecheck.checkListing = async (_product, list, onProgress) => {
  const out = { good: [], bad: [], unknown: [], unknownWhy: 'the checker did not answer' };
  for (const [i, c] of list.entries()) {
    await new Promise((r) => setTimeout(r, 400));
    if (c.startsWith('BAD')) out.bad.push({ code: c, why: 'already redeemed' });
    else if (c.startsWith('UNSURE')) out.unknown.push(c);
    else out.good.push(c);
    await onProgress?.(i + 1, list.length);
  }
  return out;
};
const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const certs = { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'preview' }] };
const part = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
function login() {
  const t = Math.floor(Date.now() / 1000);
  const data = `${part({ alg: 'RS256', kid: 'preview' })}.${part({ iss: `https://${process.env.STORE_ACCESS_TEAM}`, aud: ['preview'], email: 'you@example.test', iat: t, exp: t + 300 })}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key.privateKey).toString('base64url')}`;
}

const server = store.createStore({ screen: async () => ({ ok: true }), provider: { name: 'preview' }, client, fetch: async () => new Response(JSON.stringify(certs)) });
server.prependListener('request', (req) => { req.headers['cf-access-jwt-assertion'] ??= login(); });
server.listen(PORT, '127.0.0.1', () => console.log(`Preview dashboard with ${SALES} sales on http://127.0.0.1:${PORT}/admin-preview`));
