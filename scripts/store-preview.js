// Runs the website store on its own with a throwaway database and fake stock, so you can look at it.
// npm run store:preview  then open http://127.0.0.1:8090
// Payments are fake: an order page shows a test address. Never point this at the real database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-preview-'));
process.env.DB_PATH = path.join(dir, 'preview.db');
process.env.CODE_SECRET = process.env.CODE_SECRET || 'preview-only-secret-123';
const { products, codes, orders } = require('../src/db');
const store = require('../src/store/server');

const prices = [499, 699, 899, 1299, 399, 1599, 99900, 2499];
products.all().forEach((p, i) => {
  if (i === 5) return; // one sold out cape
  const n = 3 + ((i * 7) % 12);
  codes.add(p.id, `supplier${i}`, prices[i % prices.length], Array.from({ length: n }, (_, k) => `PREVIEW-${i}-${k}-${Math.random().toString(36).slice(2, 10)}`.toUpperCase()));
  if (i === 0) codes.add(p.id, 'supplier9', 549, ['PREVIEW-EXTRA-1', 'PREVIEW-EXTRA-2']);
});

const server = store.createStore({
  screen: async () => ({ ok: true }),
  provider: {
    name: 'preview',
    async create(o) {
      return { paymentId: `preview:${o.id}`, address: 'ltc1qpreview0000000000000000000000000000000', amount: (o.total_cents / 8000).toFixed(8), url: null };
    },
  },
  log: (s) => console.log(s),
});
const port = Number(process.env.STORE_PORT || 8090);
server.listen(port, '127.0.0.1', () => console.log(`Preview store on http://127.0.0.1:${port}`));
module.exports = { server, orders };
