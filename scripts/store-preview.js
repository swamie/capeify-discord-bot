// Runs the website store on its own with a throwaway database, fake stock and fake vouches, so you can look at it.
// npm run store:preview                    then open http://127.0.0.1:8090
// npm run store:preview -- --maintenance   shows the maintenance page instead
// Payments are fake: each order is "paid" by itself, seen after 10 seconds and confirmed 10 seconds later.
// PREVIEW_PAY_SECONDS changes the 10, and 0 never pays. What would go to Discord is printed here. Never point this at the real database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-preview-'));
process.env.DB_PATH = path.join(dir, 'preview.db');
process.env.CODE_SECRET = process.env.CODE_SECRET || 'preview-only-secret-123';
require('../config.json').store.maintenance = process.argv.includes('--maintenance');
const { products, codes, orders, db } = require('../src/db');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const store = require('../src/store/server');

const prices = [499, 699, 899, 1299, 399, 1599, 99900, 2499];
products.all().forEach((p, i) => {
  if (i === 5) return; // one sold out cape
  const n = 3 + ((i * 7) % 12);
  codes.add(p.id, `supplier${i}`, prices[i % prices.length], Array.from({ length: n }, (_, k) => `PREVIEW-${i}-${k}-${Math.random().toString(36).slice(2, 10)}`.toUpperCase()));
  if (i === 0) codes.add(p.id, 'supplier9', 549, ['PREVIEW-EXTRA-1', 'PREVIEW-EXTRA-2']);
});

const SAY = ['smooth deal, chill dude', 'got it in 5 minutes', 'cheapest I found, code worked first try', 'W shop', 'was a bit slow because of the btc network but staff kept me updated the whole time, would buy again', 'legit'];
const past = db.prepare('INSERT INTO past_vouches (ref, name, comment, created_at) VALUES (?, ?, ?, ?)');
for (let i = 0; i < 64; i++) past.run(`PREVIEW-${i}`, `buyer${i + 1}`, SAY[i % SAY.length], Date.now() - (i + 1) * 40 * 3600000);

const words = (list) => list.flatMap((c) => [c.content, ...words(c.components || []), c.label && `[${c.label}]`]).filter(Boolean);
let sent = 0;
const client = {
  user: { id: 'preview' },
  channels: { fetch: async (id) => ({ id, send: async (m) => {
    console.log(`--- Discord #${id}\n${words(JSON.parse(JSON.stringify(m.components || []))).join('\n')}`);
    return { id: `m${++sent}` };
  } }) },
  users: { fetch: async () => null },
};
for (const [k, v] of Object.entries({ vouches: 'vouches', logActions: 'staff-actions', logOrders: 'staff-orders', staffRole: '1' })) guild.set(k, v);

/** The fake payment showing up, then confirming. */
const paid = {
  seen: (id) => orders.update(id, { pay_seen_at: Date.now(), last_status: 'confirming' }),
  confirm: (id) => shop.deliver(client, id, { force: true }),
};
const wait = Number(process.env.PREVIEW_PAY_SECONDS ?? 10) * 1000;
const server = store.createStore({
  client,
  screen: async () => ({ ok: true }),
  provider: {
    name: 'preview',
    async create(o) {
      if (wait) {
        setTimeout(() => orders.get(o.id).status === 'pending' && paid.seen(o.id), wait);
        setTimeout(() => orders.get(o.id).status === 'pending' && paid.confirm(o.id), wait * 2);
      }
      return { paymentId: `preview:${o.id}`, address: 'ltc1qpreview0000000000000000000000000000000', amount: (o.total_cents / 8000).toFixed(8), url: null };
    },
  },
  log: (s) => console.log(s),
  vouch: (o, comment) => shop.webVouch(client, o, comment),
  problem: (o, message) => shop.webProblem(client, o, message),
});
const port = Number(process.env.STORE_PORT || 8090);
server.listen(port, '127.0.0.1', () => console.log(`Preview store on http://127.0.0.1:${port}`));
module.exports = { server, orders, paid };
