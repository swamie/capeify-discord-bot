const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-fee-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const config = require('../config.json');
const { products, codes, orders, suppliers, payoutMath, setting, db } = require('../src/db');
const { buyerFee, withFee, supplierShare } = require('../src/fees');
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
  const share = supplierShare(1000);
  assert.deepEqual(done.shares.map((s) => s.share), [share, share], 'fee is not part of the supplier share');
});

test('a 1 cent sale pays the supplier a rounded cent, not zero', () => {
  clearShelf();
  list('sA', 1);
  const o = orders.reserve('buyer-cent', pid, 1, 'ltc', 30);
  const done = orders.fulfill(o.id);
  assert.equal(done.shares[0].price, 1);
  assert.equal(done.shares[0].share, 1, '90% of 1 cent rounds to 1 cent');
});

test('supplier share rounds to nearest cent across sales, payouts, replacements and listing preview', async () => {
  assert.equal(supplierShare(0), 0);
  assert.equal(supplierShare(1), 1);
  assert.equal(supplierShare(5), 5);
  assert.equal(supplierShare(6), 5);
  assert.equal(supplierShare(999), 899);
  assert.equal(supplierShare(1000), 900);

  clearShelf();
  suppliers.setStatus('sCent', 'approved');
  setting.set('suprules.sCent', Date.now());
  for (let i = 0; i < 7; i++) codes.add(pid, 'sCent', 1, [`CENT-${i}-AAAAA-AAAAA`]);
  for (let i = 0; i < 7; i++) {
    const o = orders.reserve(`buyer-cent-${i}`, pid, 1, 'ltc', 30);
    const done = orders.fulfill(o.id);
    assert.equal(done.shares[0].share, 1);
  }
  const totals = suppliers.soldTotals('sCent');
  assert.deepEqual({ ...totals }, { n: 7, gross: 7, earned: 7 });
  assert.equal(suppliers.get('sCent').balance_cents, 7);
  const q = payoutMath.quote('sCent', 7);
  assert.deepEqual({ n: q.n, sold: q.sold, kept: q.kept, receive: q.receive, other: q.other, unknown: q.unknown }, { n: 7, sold: 7, kept: 0, receive: 7, other: 0, unknown: [] });

  let preview;
  await require('../src/features/suppliers').handle({
    customId: 'sup:addmodal:me',
    user: { id: 'sCent' },
    fields: {
      getStringSelectValues: () => [String(pid)],
      getTextInputValue: (k) => (k === 'price' ? '0.01' : 'PREVIEW-1-AAAAA-AAAAA'),
    },
    reply: async (p) => { preview = p; },
  });
  assert.match(JSON.stringify(preview.components.map((c) => (c.toJSON ? c.toJSON() : c))), /You get per sale: \*\*\$0\.01\*\*/);

  clearShelf();
  suppliers.setStatus('sRep1', 'approved');
  suppliers.setStatus('sRep2', 'approved');
  codes.add(pid, 'sRep1', 1, ['REP1-AAAAA-AAAAA']);
  codes.add(pid, 'sRep2', 1, ['REP2-AAAAA-AAAAA']);
  const o = orders.reserve('buyer-rep', pid, 1, 'ltc', 30);
  const done = orders.fulfill(o.id);
  const rep = shop.replaceById(o.id, done.codes[0].id);
  assert.equal(rep.soldTo.share, 1);
  const sale = db.prepare('SELECT price_cents, supplier_cents, house_cents FROM sales WHERE order_id = ? AND replacement = 1').get(o.id);
  assert.equal(sale.supplier_cents, 1);
  assert.equal(sale.house_cents, 0);
  assert.equal(sale.supplier_cents + sale.house_cents, sale.price_cents);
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

test('shop panel and picker show the price buyers pay, fee included', () => {
  clearShelf();
  list('sA', 20);
  const panel = JSON.stringify(shop.shopPanel().payload().components.map((c) => c.toJSON()));
  assert.match(panel, /from \*\*\$0\.70\*\*/);
  assert.match(panel, /Prices include our 7\.5% service fee/);
  const pick = JSON.stringify(shop.chooser('buyer3', pid).components.map((c) => (c.toJSON ? c.toJSON() : c)));
  assert.match(pick, /1 for \$0\.70/);
});

test('an older order with a service fee discount keeps it if a bad code is swapped', () => {
  assert.equal(buyerFee(1000, 50), 38);
  assert.equal(buyerFee(20, 50), 25, 'half the minimum too');
  clearShelf();
  const bad = list('sA', 1000);
  list('sA', 1000);
  const o = orders.reserve('buyer-tag', pid, 1, 'ltc', 30, { feeDiscount: 50 });
  assert.equal(o.fee_cents, 38);
  assert.equal(o.total_cents, 1038);
  orders.swapBad(o.id, bad, true);
  assert.equal(orders.get(o.id).fee_cents, 38, 'a swapped code keeps the discount');
  const txt = JSON.stringify(shop.orderCard(orders.get(o.id)).payload().components.map((c) => c.toJSON()));
  assert.match(txt, /Service fee \(3\.75%\): \*\*\$0\.38\*\*/);
  orders.release(o.id, 'cancelled');
  clearShelf();
  list('sA', 1000);
  const pick = JSON.stringify(shop.chooser('buyer-tag2', pid).components.map((c) => (c.toJSON ? c.toJSON() : c)));
  assert.match(pick, /1 for \$10\.75/);
});

test('wearing the server tag gives no fee discount, on screen or on the order', async () => {
  clearShelf();
  list('sA', 1000);
  const user = { id: 'tagged', username: 'tagged', primaryGuild: { identityGuildId: 'g1', identityEnabled: true } };
  let shown;
  await shop.handle({ customId: 'shop:pick', values: [String(pid)], user, guildId: 'g1', member: {}, isFromMessage: () => false, reply: async (p) => { shown = p; }, update: async (p) => { shown = p; }, message: { edit: async () => {} } });
  const txt = JSON.stringify(shown.components.map((c) => (c.toJSON ? c.toJSON() : c)));
  assert.match(txt, /1 for \$10\.75/);
  assert.doesNotMatch(txt, /% off|server tag/);
  assert.doesNotMatch(JSON.stringify(require('../src/features/panels').tagperksPanel().payload().components.map((c) => c.toJSON())), /service fee|% off/);
});

test('a supplier buying never gets their own codes', () => {
  clearShelf();
  list('sMe', 20);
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
  await guild.log(client, {}, 'suppliers');
  await guild.log(client, {});
  assert.deepEqual(sent, ['ACT', 'ORD', 'SYS', 'SYS']);
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
