const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-withdraw-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, funds, setting, payoutMath, db } = require('../src/db');
const config = require('../config.json');
const sup = require('../src/features/suppliers');
const stats = require('../src/features/stats');
const guild = require('../src/guild');

const [pid] = products.all().map((p) => p.id);
const text = (payload) => JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const ADDR = 'ltc1qsupplierwallet000000000000000000000000';
const LTC = config.coins.find((c) => c.id === 'ltc');
let buyerSeq = 0;
let codeSeq = 0;

function supplier(id) {
  suppliers.setStatus(id, 'approved');
  setting.set(`suprules.${id}`, Date.now());
  trust.setTrusted(id, true);
  suppliers.setAddress(id, 'ltc', ADDR);
}
/** One delivered sale of one code at `cents`. Returns the code id. */
function sell(id, cents) {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, id, cents, [`WD-${++codeSeq}`]);
  const o = orders.reserve(`buyer${++buyerSeq}`, pid, 1, 'ltc', 30);
  const done = orders.fulfill(o.id);
  return done.codes[0].id;
}
const balance = (id) => suppliers.get(id).balance_cents;
function fakeClient() {
  const sent = [];
  return { sent, channels: { fetch: async (id) => ({ id, send: async (p) => { sent.push(p); return { id: `m${sent.length}`, channelId: id }; }, messages: { fetch: async () => null } }) }, users: { fetch: async () => null } };
}
function press(customId, user, client, extra = {}) {
  const out = [];
  return { out, i: { customId, user: { id: user }, member: { permissions: { has: () => false }, roles: { cache: new Map() } }, client, deferUpdate: async () => {}, reply: async (p) => out.push(p), update: async (p) => out.push(p), editReply: async (p) => out.push(p), ...extra } };
}
guild.set('logActions', 'actions');

test('the cut is taken once, at the sale: a payout moves the balance and deducts nothing more', () => {
  supplier('A');
  sell('A', 2000);
  assert.equal(balance('A'), 1800, 'balance already has the 10% removed');
  const q = payoutMath.quote('A', 1800);
  assert.deepEqual({ n: q.n, sold: q.sold, kept: q.kept, receive: q.receive, other: q.other }, { n: 1, sold: 2000, kept: 200, receive: 1800, other: 0 });
  const id = suppliers.requestPayout('A', 1800, 'ltc', ADDR);
  const p = suppliers.payout(id);
  assert.equal(p.amount_cents, 1800, 'they receive the whole balance');
  assert.equal(balance('A'), 0);
  assert.deepEqual([p.sales_n, p.sold_cents, p.kept_cents, p.other_cents], [1, 2000, 200, 0]);
  assert.equal(p.sold_cents - p.kept_cents, p.amount_cents, 'sold minus the cut is exactly what is paid');
});

test('the example from the brief: 12 sales, $240.00 sold, Capeify keeps $24.00, the supplier receives $216.00', async () => {
  supplier('B');
  for (let i = 0; i < 12; i++) sell('B', 2000);
  const client = fakeClient();
  const card = text(sup._test.cashoutCard('B', LTC, ADDR));
  assert.match(card, /12 sales, \$240\.00 sold\. Capeify keeps \$24\.00 \(10%\)\. You receive \*\*\$216\.00\*\*/);
  assert.match(card, /already has it removed\. Nothing more is taken here/);
  assert.equal(balance('B'), 21600, 'showing the breakdown moves nothing');

  const view = press('sup:co:sales:B:0', 'B', client);
  await sup.handle(view.i);
  const list = text(view.out[0]);
  assert.match(list, /Page 1 of 1 · 12 sales/);
  assert.match(list, /sold \$20\.00 · Capeify kept \$2\.00 · supplier's share \$18\.00/);
  assert.doesNotMatch(list, /WD-|buyer\d/, 'no codes and no buyers');
  assert.equal(view.out[0].flags & 64, 64, 'private');

  const go = press(card.match(/sup:co:go:B:[0-9a-f]+/)[0], 'B', client);
  await sup.handle(go.i);
  assert.match(text(go.out[0]), /Payout request for \*\*\$216\*\*.*12 sales, \$240\.00 sold\. Capeify keeps \$24\.00/s);
  const staff = text(client.sent[0]);
  assert.match(staff, /12 sales, \$240\.00 sold\. Capeify keeps \$24\.00 \(10%\)\. They receive \*\*\$216\.00\*\*/, 'staff see the same figures on the approval card');
  assert.match(staff, /sup:ps:\d+:0/, 'and can open the sales');
});

test('two confirms at the same moment pay once', async () => {
  supplier('C');
  sell('C', 5000);
  const client = fakeClient();
  const id = text(sup._test.cashoutCard('C', LTC, ADDR)).match(/sup:co:go:C:[0-9a-f]+/)[0];
  const a = press(id, 'C', client);
  const b = press(id, 'C', client);
  await Promise.all([sup.handle(a.i), sup.handle(b.i)]);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM payouts WHERE supplier_id = 'C'`).get().n, 1);
  assert.equal(balance('C'), 0);
  assert.equal(client.sent.length, 1, 'one staff card');
  assert.equal(suppliers.requestPayout('C', 4500, 'ltc', ADDR), null, 'and the database itself refuses a second one');
});

test('each sale counts in one payout only, and a refunded payout gives its sales back', () => {
  supplier('D');
  sell('D', 1000);
  sell('D', 3000);
  const first = suppliers.requestPayout('D', balance('D'), 'ltc', ADDR);
  assert.equal(payoutMath.rows(first).length, 2);
  sell('D', 700);
  const second = suppliers.requestPayout('D', balance('D'), 'ltc', ADDR);
  assert.deepEqual(payoutMath.rows(second).map((x) => x.price_cents), [700], 'the two already paid are not counted again');
  suppliers.resolvePayout(second, false);
  assert.equal(balance('D'), 630);
  assert.deepEqual(payoutMath.quote('D', 630).rows.map((x) => x.price), [700], 'rejected and refunded: the sale is unpaid again');
  suppliers.resolvePayout(first, true, 'tx1');
  assert.equal(payoutMath.unpaid('D').length, 1);
  assert.deepEqual(payoutMath.rows(first).map((x) => x.price_cents), [1000, 3000], 'the paid record never changes');
});

test('a partial amount uses the oldest sales first and splits the last one, to the cent', () => {
  supplier('E');
  sell('E', 999);
  sell('E', 1000);
  sell('E', 2500);
  assert.equal(balance('E'), 899 + 900 + 2250, 'shares round to the nearest cent');
  const q = payoutMath.quote('E', 1500);
  assert.deepEqual(q.rows.map((x) => [x.price, x.part]), [[999, 899], [1000, 601]]);
  assert.equal(q.rows.reduce((s, x) => s + x.part, 0), 1500);
  assert.equal(q.kept, 100 + Math.floor((100 * 601) / 900));
  assert.equal(q.sold, 1500 + q.kept);
  const id = suppliers.requestPayout('E', 1500, 'ltc', ADDR);
  const rest = payoutMath.quote('E', balance('E'));
  assert.deepEqual(rest.rows.map((x) => [x.price, x.part]), [[1000, 299], [2500, 2250]], 'the rest of the split sale comes first next time');
  assert.equal(payoutMath.rows(id).reduce((s, x) => s + x.part_kept_cents, 0) + rest.kept, 100 + 100 + 250, 'the cut adds up to exactly what was kept, with no cent lost');
  assert.equal(rest.other, 0);
});

test('refunded, frozen and held sales are left out, and held money is its own line', () => {
  supplier('F');
  const bad = sell('F', 1000);
  sell('F', 2000);
  trust.clawBack(bad);
  assert.equal(balance('F'), 1800);
  assert.deepEqual(payoutMath.quote('F', 1800).rows.map((x) => x.price), [2000], 'the refunded sale is not counted');

  funds.freezeSupplier('F', true);
  sell('F', 4000);
  sell('F', 500);
  funds.freezeSupplier('F', false);
  funds.holdOrder(db.prepare(`SELECT order_id FROM ledger WHERE supplier_id = 'F' ORDER BY id DESC`).get().order_id);
  assert.deepEqual(db.prepare(`SELECT state FROM ledger WHERE supplier_id = 'F' ORDER BY id`).all().map((x) => x.state), ['reversed', 'released', 'held', 'frozen']);
  const q = payoutMath.quote('F', balance('F'));
  assert.deepEqual(q.rows.map((x) => x.price), [2000], 'held and frozen sales are not in the payout');
  assert.equal(q.held, 3600 + 450, 'held money is reported on its own');
  assert.match(text(sup._test.cashoutCard('F', LTC, ADDR)), /\$40\.50 is still on hold\. It is not part of this payout/);
});

test('a sale with no saved price or cut is listed, never guessed', () => {
  supplier('G');
  const id = sell('G', 1500);
  db.prepare('DELETE FROM sales WHERE code_id = ?').run(id);
  const q = payoutMath.quote('G', balance('G'));
  assert.deepEqual(q.unknown, [id]);
  assert.equal(q.n, 0);
  assert.equal(q.other, 1350, 'shown as money no sale explains');
});

test('the owner summary: sold, kept, paid out and still owed per supplier, with the buyer fee on its own line', () => {
  const s = payoutMath.summary(0);
  const b = s.per.find((x) => x.supplier_id === 'B');
  assert.deepEqual({ n: b.n, sold: b.sold, kept: b.kept, paid_out: b.paid_out, owed: b.owed }, { n: 12, sold: 24000, kept: 2400, paid_out: 0, owed: 21600 }, 'B has an open request for $216');
  const d = s.per.find((x) => x.supplier_id === 'D');
  assert.equal(d.paid_out, 3600);
  assert.equal(d.owed, 630);
  assert.equal(s.total.sold, s.per.reduce((a, x) => a + x.sold, 0));
  assert.ok(s.buyerFees > 0);
  const out = stats._test.moneyText();
  assert.match(out, /All time/);
  assert.match(out, /Last 30 days/);
  assert.match(out, /<@B> · sold \$240 \(12\) · kept \$24 · paid out \$0/);
  assert.match(out, /Still owed right now/);
  assert.match(out, /Buyer service fees, charged on top of the listed price and not part of the cut/);
  assert.equal(payoutMath.summary(Date.now() + 1000).total.sold, 0, 'the period is respected');
});

test('payouts from before this change get their sales worked out once, and balances are not touched', async () => {
  supplier('H');
  sell('H', 3020);
  const before = balance('H');
  db.prepare('UPDATE suppliers SET balance_cents = 0 WHERE user_id = ?').run('H');
  const old = db.prepare(`INSERT INTO payouts (supplier_id, amount_cents, coin, address, status, created_at) VALUES ('H', ?, 'ltc', ?, 'paid', 1)`).run(before, ADDR).lastInsertRowid;
  assert.equal(suppliers.payout(old).sales_n, null);
  const balances = db.prepare('SELECT user_id, balance_cents FROM suppliers ORDER BY user_id').all();
  assert.equal(payoutMath.backfill(), 1);
  assert.deepEqual([suppliers.payout(old).sales_n, suppliers.payout(old).sold_cents, suppliers.payout(old).kept_cents], [1, 3020, 302]);
  assert.deepEqual(db.prepare('SELECT user_id, balance_cents FROM suppliers ORDER BY user_id').all(), balances);
  assert.equal(payoutMath.backfill(), 0);
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
