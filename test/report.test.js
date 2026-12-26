// The dashboard's numbers: they must match /wallet and /stats, and the notes must not read patterns into a handful of sales.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-report-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, payoutMath, db } = require('../src/db');
const commands = require('../src/commands');
const { report, notes, orderPage } = require('../src/store/report');

const DAY = 86400000;
const [home, heart, menace] = products.all().map((p) => p.id);
suppliers.setStatus('S', 'approved');
trust.setTrusted('S', true);
let seq = 0;

/** A sale that happened at `at`. Returns the order and the sold code ids. */
function sale(at, { from = 'S', cents = 1000, qty = 1, buyer = `b${++seq}`, pid = home, coin = 'ltc', source = 'discord' } = {}) {
  codes.add(pid, from, cents, Array.from({ length: qty }, () => `RPT-${++seq}`));
  const o = orders.reserve(buyer, pid, qty, coin, 30, { source });
  const f = orders.fulfill(o.id);
  db.prepare('UPDATE orders SET created_at = ?, paid_at = ? WHERE id = ?').run(at, at, o.id);
  db.prepare('UPDATE sales SET sold_at = ? WHERE order_id = ?').run(at, o.id);
  db.prepare('UPDATE codes SET sold_at = ? WHERE order_id = ?').run(at, o.id);
  return { ...f.order, codeIds: f.codes.map((c) => c.id) };
}
const clear = () => { for (const t of ['sales', 'ledger', 'codes', 'orders', 'payouts', 'payout_sales']) db.prepare(`DELETE FROM ${t}`).run(); db.prepare('UPDATE suppliers SET balance_cents = 0').run(); };
const sum = (rows, k) => rows.reduce((a, r) => a + r[k], 0);
const NOW = Date.parse('2026-12-26T15:00:00Z');

async function wallet() {
  const replies = [];
  await commands.run({ commandName: 'wallet', user: { id: '9' }, member: { permissions: { has: () => true } }, options: { getSubcommand: () => null }, reply: async (p) => replies.push(p) });
  const text = JSON.stringify(replies[0].components.map((c) => c.toJSON()));
  const cents = (label) => Math.round(Number(text.match(new RegExp(`${label}\\$(\\d+\\.\\d\\d)`))[1]) * 100);
  return { total: cents('# '), cut: cents('Our cut when suppliers sell a cape: \\*\\*'), fees: cents('Service fees buyers paid: \\*\\*') };
}

test('an empty shop gives zeros and one note, not an error', () => {
  clear();
  for (const days of [7, 30, 90, 0]) {
    const r = report(days);
    assert.equal(r.totals.paidCents + r.totals.keptCents + r.totals.orders + r.totals.avgOrderCents, 0);
    assert.equal(r.days.length, days || 1);
    assert.equal(r.capes.length, products.all().length);
    assert.equal(notes(r).length, 1);
    assert.match(notes(r)[0], /^No orders in this period/);
  }
});

test('all time says exactly what /wallet says, with fees, house stock and a refunded code in the mix', async () => {
  clear();
  const at = Date.now() - 3 * DAY;
  sale(at, { cents: 2000, qty: 2 });
  sale(at, { cents: 49 });
  sale(at, { from: 'house', cents: 700 });
  suppliers.setStatus('T', 'approved');
  suppliers.setStaff('T', true);
  sale(at, { from: 'T', cents: 102500 });
  trust.clawBack(sale(at, { cents: 1500 }).codeIds[0]);
  const r = report(0).totals;
  const w = await wallet();
  assert.deepEqual([r.keptCents, r.cutCents, r.feeCents], [w.total, w.cut, w.fees]);
  assert.equal(r.paidCents, r.keptCents + r.staffKeptCents + r.supplierCents + r.badCents, 'every dollar buyers paid is accounted for');
  assert.equal(r.staffSalesCents, 103200);
  assert.equal(r.orders, 5);
  assert.equal(r.codes, 5, 'the refunded code is not a sale');
});

test('the days and the capes add up to the totals, by day and by week', () => {
  clear();
  for (let i = 0; i < 60; i++) sale(NOW - i * 5 * DAY - i * 3600000, { cents: 500 + i * 7, pid: [home, heart, menace][i % 3], from: i % 4 ? 'S' : 'house', source: i % 5 ? 'discord' : 'web', coin: i % 2 ? 'ltc' : 'btc' });
  for (const days of [7, 30, 90, 0]) {
    const r = report(days, NOW);
    for (const k of ['paidCents', 'keptCents', 'orders', 'codes']) assert.equal(sum(r.days, k), r.totals[k], `${days} days: ${k}`);
    assert.equal(sum(r.capes, 'keptCents'), r.totals.keptCents);
    assert.equal(sum(r.capes, 'codes'), r.totals.codes);
    assert.equal(sum(r.coins, 'cents'), r.totals.paidCents);
    assert.equal(sum(r.sources, 'orders'), r.totals.orders);
    assert.equal(r.soldAt.length, r.totals.orders);
    assert.equal(sum(r.suppliers, 'earnedCents'), r.totals.supplierCents);
    const step = r.range.step === 'week' ? 7 * DAY : DAY;
    r.days.forEach((d, i) => { if (i) assert.equal(Date.parse(d.day) - Date.parse(r.days[i - 1].day), step, 'no gaps'); });
    assert.equal(r.days.length, days || 43, 'Monday 2 March to Monday 21 December');
  }
  assert.equal(report(90, NOW).range.step, 'day');
  assert.equal(report(0, NOW).range.step, 'week');
  assert.equal(new Date(report(0, NOW).days[0].day).getUTCDay(), 1, 'weeks start on Monday');
  assert.equal(report(0, NOW).previous, null);
});

test('the period before is the same length, straight before this one, and shares no sale with it', () => {
  clear();
  const from = report(7, NOW).range.from;
  assert.equal(new Date(from).toISOString(), '2026-12-20T00:00:00.000Z');
  sale(from, { cents: 1000 });
  sale(from - 1, { cents: 3000 });
  sale(from - (NOW - from), { cents: 5000 });
  sale(from - (NOW - from) - 1, { cents: 9000 });
  const r = report(7, NOW);
  assert.deepEqual([r.totals.orders, r.totals.supplierCents], [1, 900]);
  assert.deepEqual([r.previous.orders, r.previous.supplierCents], [2, 7200]);
});

test('buyers who came back, removed capes, stock and pace', () => {
  clear();
  sale(NOW - 40 * DAY, { buyer: 'regular' });
  sale(NOW - 2 * DAY, { buyer: 'regular', qty: 3 });
  sale(NOW - 2 * DAY, { buyer: 'new', pid: heart });
  codes.add(home, 'S', 1200, ['LEFT-1', 'LEFT-2']);
  products.setActive(heart, 0);
  try {
    const r = report(30, NOW);
    assert.deepEqual([r.totals.buyers, r.totals.repeatBuyers], [2, 1]);
    assert.equal(r.capes[0].productId, home);
    assert.deepEqual([r.capes[0].stock, r.capes[0].lowCents, r.capes[0].lastSoldAt], [2, 1200, NOW - 2 * DAY]);
    assert.equal(r.capes[0].perWeek, 0.7, '3 codes over a 30 day period');
    assert.equal(r.capes[0].weeksLeft, 2.8);
    assert.equal(r.capes.find((c) => c.productId === heart).active, false, 'a removed cape that sold is still counted');
    assert.equal(r.capes.find((c) => c.productId === menace).weeksLeft, null);
  } finally {
    products.setActive(heart, 1);
  }
});

test('money owed is balances, money on hold and open payout requests together', () => {
  clear();
  const at = Date.now() - 1000;
  sale(at, { cents: 10000 });
  sale(at, { cents: 2000 });
  db.prepare(`UPDATE ledger SET state = 'frozen' WHERE amount_cents = 1800`).run();
  db.prepare('UPDATE suppliers SET balance_cents = balance_cents - 1800 WHERE user_id = \'S\'').run();
  suppliers.requestPayout('S', 4000, 'ltc', 'addr');
  const { money } = report(7);
  assert.deepEqual(money, { owedCents: 10800, paidOutCents: 0, requestedCents: 4000 });
  assert.equal(money.owedCents, payoutMath.summary().total.owed);
});

test('orders are sorted into delivered, expired, cancelled, open and held', () => {
  clear();
  const open = () => { codes.add(home, 'S', 300, [`O-${++seq}`]); return orders.reserve(`u${seq}`, home, 1, 'ltc', 30).id; };
  sale(Date.now() - 1000);
  orders.release(open(), 'expired');
  orders.release(open(), 'cancelled');
  orders.update(open(), { last_status: 'check_hold' });
  orders.update(open(), { status: 'paid_no_stock' });
  open();
  assert.deepEqual(report(7, Date.now() + 1).outcomes, { delivered: 1, expired: 1, cancelled: 1, open: 1, held: 2 });
  assert.deepEqual(orderPage(1).orders.map((o) => o.status), ['open', 'held', 'held', 'cancelled', 'expired', 'delivered']);
});

test('all time counts orders opened before the first payment, the first sale included', () => {
  clear();
  const at = Date.now() - 3 * DAY;
  const first = sale(at);
  db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(at - 5 * 60000, first.id);
  codes.add(home, 'S', 1000, [`RPT-${++seq}`]);
  const gaveUp = orders.reserve('early', home, 1, 'ltc', 30);
  orders.release(gaveUp.id, 'cancelled');
  db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(at - 2 * DAY, gaveUp.id);
  const { outcomes } = report(0);
  assert.deepEqual([outcomes.delivered, outcomes.cancelled], [1, 1]);
});

test('orders come 25 to a page, newest first', () => {
  clear();
  for (let i = 0; i < 30; i++) sale(NOW - i);
  const [one, two] = [orderPage(1), orderPage(2)];
  assert.deepEqual([one.count, one.pages, one.orders.length, two.orders.length], [30, 2, 25, 5]);
  const ids = [...one.orders, ...two.orders].map((o) => o.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
});

// ---------- notes ----------
const base = (over = {}) => {
  const n = over.orders ?? 20;
  return {
    range: { days: 30, from: NOW - 30 * DAY, to: NOW, countedFrom: NOW - 30 * DAY },
    totals: { orders: n, codes: n, paidCents: 20000 }, previous: null, soldAt: [], capes: [], outcomes: { delivered: n, expired: 0, cancelled: 0, open: 0, held: 0 }, ...over,
  };
};
const capeRow = (name, over) => ({ name, active: true, codes: 0, stock: 0, perWeek: 0, weeksLeft: null, ...over });
const has = (list, re) => list.some((s) => re.test(s));

test('under 5 orders there is one note, whatever else is true', () => {
  const r = base({ orders: 4, previous: { orders: 50, paidCents: 1 }, soldAt: [NOW, NOW, NOW, NOW], capes: [capeRow('A', { codes: 4, stock: 1, weeksLeft: 0.1 })] });
  assert.deepEqual(notes(r).length, 1);
  assert.match(notes(r)[0], /^Only 4 orders in this period/);
});

test('the best seller is named with its share, and a tie names both', () => {
  assert.ok(has(notes(base({ capes: [capeRow('Home Cape', { codes: 9 }), capeRow('B', { codes: 3 })] })), /^Home Cape is the best seller with 9 of 20 codes \(45%\)\.$/));
  assert.ok(has(notes(base({ capes: [capeRow('A', { codes: 7 }), capeRow('B', { codes: 7 })] })), /^A and B are tied as best sellers with 7 codes each\.$/));
});

test('change is only compared when both periods have 5 orders', () => {
  assert.ok(has(notes(base({ previous: { orders: 5, paidCents: 16000 } })), /^Sales are up 25% on the previous 30 days \(\$160\.00\)\.$/));
  assert.ok(has(notes(base({ previous: { orders: 5, paidCents: 40000 } })), /Sales are down 50%/));
  assert.ok(!has(notes(base({ previous: { orders: 4, paidCents: 16000 } })), /Sales are/));
});

test('busy times need 10 orders, a real peak, and use the viewer\'s time zone', () => {
  const friday9pm = Date.parse('2026-12-25T21:30:00Z');
  const peak = Array.from({ length: 10 }, (_, i) => friday9pm - (i % 3) * 7 * DAY);
  const utc = notes(base({ soldAt: peak }), 'UTC');
  assert.ok(has(utc, /^Friday is the busiest weekday with 10 of 10 orders \(100%\)\.$/));
  assert.ok(has(utc, /Peak hours are 19:00 to 22:00 local time with 10 of 10/));
  assert.ok(has(notes(base({ soldAt: peak }), 'Australia/Sydney'), /^Saturday is the busiest weekday/));
  assert.ok(!has(notes(base({ soldAt: peak.slice(1) })), /busiest|Peak/), '9 orders say nothing');
  const even = Array.from({ length: 24 * 7 * 5 }, (_, i) => NOW - i * 3600000);
  assert.ok(!has(notes(base({ soldAt: even })), /busiest|Peak/), 'spread evenly: there is no busy time');
  const week = { days: 7, from: NOW - 6 * DAY, to: NOW, countedFrom: NOW - 6 * DAY };
  assert.ok(!has(notes(base({ range: week, soldAt: peak })), /busiest weekday/), 'one Friday says nothing about Fridays');
});

test('nearly out, sold out, not selling and unpaid orders each get a line', () => {
  const said = notes(base({
    capes: [capeRow('Fast', { codes: 9, stock: 2, perWeek: 4.5, weeksLeft: 0.4 }), capeRow('Fine', { codes: 5, stock: 50, perWeek: 2, weeksLeft: 25 }), capeRow('Gone', { codes: 4 }), capeRow('Quiet', { stock: 6 }), capeRow('Empty')],
    outcomes: { delivered: 20, expired: 12, cancelled: 8, open: 1, held: 0 },
  }));
  assert.ok(has(said, /^Fast has under 1 week of stock: 2 left at about 5 sales per week\.$/));
  assert.ok(has(said, /^Sold out despite recent sales: Gone\.$/));
  assert.ok(has(said, /^In stock with no sales in this period: Quiet\.$/));
  assert.ok(has(said, /^12 of 40 orders expired unpaid \(30%\)\.$/));
  assert.ok(!has(said, /Fine|Empty/));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
