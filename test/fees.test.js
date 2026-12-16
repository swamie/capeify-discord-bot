// Buyer service fee, suppliers never buying their own codes, and staff log channels by kind.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-fee-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const config = require('../config.json');
const { products, orders, setting, db } = require('../src/db');
const { buyerFee, withFee } = require('../src/fees');
const shop = require('../src/features/shop');
const guild = require('../src/guild');

const pid = products.all()[0].id;
let n = 0;
const ins = db.prepare(`INSERT INTO codes (product_id, supplier_id, price_cents, code_enc, code_hash, status, created_at) VALUES (?, ?, ?, 'x', ?, 'available', ?)`);
const list = (supplier, cents) => ins.run(pid, supplier, cents, `fee-h${n++}`, Date.now()).lastInsertRowid;
const clearShelf = () => db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();

test('fee is the configured percent of the order, at least the minimum per order', () => {
  assert.equal(config.shop.buyerFeePercent, 7.5);
  assert.equal(config.shop.buyerFeeMinUsd, 0.5);
  assert.equal(buyerFee(0), 0);
  assert.equal(buyerFee(20), 50, '20c cape pays the 50c minimum');
  assert.equal(buyerFee(60), 50, 'minimum is per order, not per cape');
  assert.equal(buyerFee(1000), 75);
  assert.equal(buyerFee(2718), 204);
  assert.equal(withFee(20), 70);
});

test('orders charge the fee on top, suppliers are paid from the cape price', () => {
  clearShelf();
  list('sA', 1000);
  list('sA', 1000);
  const o = orders.reserve('buyer1', pid, 2, 'ltc', 30);
  assert.equal(o.fee_cents, 150);
  assert.equal(o.total_cents, 2150);
  const done = orders.fulfill(o.id);
  const share = Math.floor((1000 * (100 - config.shop.houseCutPercent)) / 100);
  assert.deepEqual(done.shares.map((s) => s.share), [share, share], 'fee is not part of the supplier share');
});

test('payment screen shows price, service fee and total', () => {
  clearShelf();
  list('sA', 20);
  const o = orders.reserve('buyer2', pid, 1, 'ltc', 30);
  const txt = JSON.stringify(shop.orderCard(o).payload().components.map((c) => c.toJSON()));
  assert.match(txt, /Price: \*\*\$0\.20\*\*/);
  assert.match(txt, /Service fee \(7\.5%\): \*\*\$0\.50\*\*/);
  assert.match(txt, /Total: \*\*\$0\.70\*\*/);
});

test('shop panel and picker list the price before the fee (the total shows before Open order)', () => {
  clearShelf();
  list('sA', 20);
  const panel = JSON.stringify(shop.shopPanel().payload().components.map((c) => c.toJSON()));
  assert.match(panel, /from \*\*\$0\.20\*\*/);
  assert.match(panel, /before our 7\.5% service fee/);
  const pick = JSON.stringify(shop.chooser('buyer3', pid).components.map((c) => (c.toJSON ? c.toJSON() : c)));
  assert.match(pick, /1 for \$0\.20/);
});

test('a supplier buying never gets their own codes', () => {
  clearShelf();
  list('sMe', 20); // cheapest, but it's theirs
  const other = list('sOther', 30);
  assert.equal(products.cheapest(pid, 5, 'sMe').length, 1);
  const o = orders.reserve('sMe', pid, 1, 'ltc', 30);
  const got = db.prepare(`SELECT id FROM codes WHERE order_id = ?`).all(o.id).map((r) => r.id);
  assert.deepEqual(got, [other]);
  assert.equal(orders.reserve('sMe', pid, 1, 'ltc', 30), null, 'only their own code left: out of stock for them');
  const someoneElse = orders.reserve('buyer4', pid, 1, 'ltc', 30);
  assert.ok(someoneElse, 'everyone else can still buy it');
});

test('staff logs go to their own channel, or system-logs when that one is not set', async () => {
  const sent = [];
  const client = { channels: { fetch: async (id) => ({ send: async () => sent.push(id) }) } };
  guild.set('staffLog', 'SYS');
  guild.set('logActions', 'ACT');
  guild.set('logOrders', 'ORD');
  await guild.log(client, {}, 'actions');
  await guild.log(client, {}, 'orders');
  await guild.log(client, {}, 'suppliers'); // not set: falls back
  await guild.log(client, {});
  assert.deepEqual(sent, ['ACT', 'ORD', 'SYS', 'SYS']);
  await new Promise((r) => setTimeout(r, 3500)); // shop refreshes run 3s later
  db.close();
});
