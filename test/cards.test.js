// Card payments through Whop, against a pretend Whop. No network, no real keys.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cards-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.WHOP_API_KEY = 'test-key-never-shown';
process.env.WHOP_ACCOUNT_ID = 'biz_test';
process.env.STORE_ORIGIN = 'https://capeify.test';
delete process.env.WHOP_SANDBOX;
delete process.env.STORE_PORT;
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const config = require('../config.json');
const { products, codes, orders, suppliers, trust, setting, funds, db } = require('../src/db');
const guild = require('../src/guild');
const codecheck = require('../src/codecheck');
const payments = require('../src/payments');
const { t } = require('../src/content');
const shop = require('../src/features/shop');
const cardwatch = require('../src/features/cardwatch');
const panels = require('../src/features/panels');
const store = require('../src/store/server');
const { whop, wallet } = payments.providers;

codecheck.checkOrder = async (id) => ({ good: db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(id), bad: [], unknown: [] });
for (const k of ['logActions', 'logOrders', 'logSuppliers', 'staffLog']) guild.set(k, k);
suppliers.setStatus('S', 'approved');
trust.setTrusted('S', true);
const pid = products.all()[0].id;
wallet.strays = async () => [];

// ---------- a pretend Whop ----------
const W = { variants: new Set(), refuse: null, checkouts: new Map(), payments: [], calls: [], down: false };
const money = (c) => ({ amount: (c / 100).toFixed(2), currency: 'usd', decimals: 2, display_decimals: 2 });
const answer = (x, status = 200) => new Response(JSON.stringify(x), { status });
let seq = 0;
whop._test.setFetch(async (url, opts) => {
  const u = new URL(url);
  W.calls.push({ method: opts.method, path: u.pathname, body: opts.body && JSON.parse(opts.body), headers: opts.headers, query: u.searchParams, host: u.host });
  if (W.down) throw new Error('connect ETIMEDOUT');
  if (W.refuse?.(opts.method, u)) return answer({ error: { message: 'missing permission' } }, 403);
  const p = u.pathname.replace('/api/v1', '');
  if (opts.method === 'POST' && p === '/checkout_configurations') {
    const b = JSON.parse(opts.body);
    const n = ++seq;
    const c = { id: `ch_${n}`, purchase_url: `https://whop.com/checkout/ch_${n}`, metadata: b.metadata, variant: { id: `plan_${n}`, initial_price: b.variant.initial_price, currency: b.variant.currency }, ...W.next };
    W.checkouts.set(c.id, c);
    W.variants.add(c.variant?.id);
    return answer(c);
  }
  if (opts.method === 'DELETE') { const id = p.split('/').pop(); return (p.startsWith('/variants') ? W.variants : W.checkouts).delete(id) ? answer({ id, deleted: true }) : answer({ error: { message: 'not found' } }, 404); }
  if (opts.method === 'GET' && p === '/payments') {
    const q = u.searchParams;
    let data = W.payments;
    if (q.get('variant_id')) data = data.filter((x) => x.variant_id === q.get('variant_id'));
    if (q.get('refunded_after')) data = data.filter((x) => x.refunded_at);
    // The real list, from the error Whop's sandbox gave.
    const known = 'succeeded requires_capture pending failed blocked past_due canceled price_too_low uncollectible refunded auto_refunded partially_refunded dispute_warning dispute_needs_response dispute_warning_needs_response resolution_needs_response dispute_under_review dispute_warning_under_review resolution_under_review dispute_won dispute_warning_closed resolution_won dispute_lost dispute_closed resolution_lost drafted incomplete unresolved'.split(' ');
    if (q.getAll('substatuses').some((x) => !known.includes(x))) return answer({ error: { message: 'Invalid substatuses' } }, 400);
    if (q.getAll('substatuses').length) data = data.filter((x) => q.getAll('substatuses').includes(x.substatus));
    if (q.get('dispute_alerted_after')) data = data.filter((x) => x.dispute_alerted_at);
    if (q.get('dispute_created_after')) data = data.filter((x) => x.dispute_created_at);
    return answer({ data, page_info: { has_next_page: false, end_cursor: null } });
  }
  return answer({ error: { message: 'unknown call' } }, 400);
});
/** The buyer pays an order on Whop's page. */
function pay(o, cents = o.total_cents, over = {}) {
  const x = { id: `pay_${++seq}`, status: 'paid', substatus: 'succeeded', currency: 'usd', total: money(cents), subtotal: money(cents), tax: { behavior: null, amount: null }, variant_id: o.payment_id.split(':')[1], metadata: { capeify_order: String(o.id) }, checkout_configuration_id: o.payment_id.split(':')[0], refunded_at: null, refunded_amount: money(0), dispute_created_at: null, dispute_alerted_at: null, paid_at: new Date(Date.now()).toISOString(), ...over };
  W.payments.push(x);
  return x;
}

// ---------- a pretend Discord ----------
const sent = [];
const words = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c))) + (p.content || '');
const message = { edit: async (p) => sent.push({ to: 'edit', text: words(p) }) };
const channel = (id) => ({ id, send: async (p) => { sent.push({ to: id, text: words(p) }); return { id: 'm1', channelId: id }; }, messages: { fetch: async () => message }, delete: async () => {} });
const client = { channels: { fetch: async (id) => channel(id) }, users: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ to: `dm:${id}`, text: words(p) }); return { id: 'dm' }; } }) } };
const staffSaw = (re) => sent.filter((s) => s.to === 'logActions' && re.test(s.text)).length;

const cardsOn = (on = true, more = {}) => { config.cards = { enabled: on, provider: 'whop', minUsd: 5, maxUsd: 100, supplierHoldDays: 14, ...more }; };
beforeEach(() => { cardsOn(); W.payments.length = 0; W.calls.length = 0; W.next = {}; W.down = false; W.refuse = null; sent.length = 0; cardwatch._test.reset(); });

const stock = (cents, n = 1, from = 'S') => codes.add(pid, from, cents, Array.from({ length: n }, () => `CARD-${++seq}`));
async function open(cents = 2000, { coin = 'card', qty = 1 } = {}) {
  stock(cents, qty);
  const o = orders.reserve(`buyer${++seq}`, pid, qty, coin, 30);
  const made = await whop.create(o, payments.cards.CARD, { item: 'Menace Cape code', returnUrl: 'https://discord.com/x' });
  orders.update(o.id, { provider: 'whop', payment_id: made.paymentId, pay_amount: made.amount, pay_url: made.url, channel_id: `t${o.id}`, message_id: 'm1', last_status: 'waiting' });
  return orders.get(o.id);
}
const later = async (minutes, fn) => { const real = Date.now; Date.now = () => real() + minutes * 60000; try { return await fn(); } finally { Date.now = real; } };
const ledger = (o) => db.prepare('SELECT state FROM ledger WHERE order_id = ? ORDER BY id').all(o.id).map((r) => r.state).join();
async function delivered(cents, opts) {
  const o = await open(cents, opts);
  const p = pay(o);
  await shop.pollPayments(client);
  assert.equal(status(o), 'delivered');
  return { o, p };
}
const status = (o) => orders.get(o.id).status;
const clearShelf = () => db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();

test('with testers set only they can pay by card, and everyone else sees nothing about cards', async () => {
  cardsOn(true, { testers: ['tester'] });
  const has = (id) => payments.methods(id).some((c) => c.id === 'card');
  assert.deepEqual([has('tester'), has('someone'), has(undefined)], [true, false, false]);
  assert.match(t('faq.card_answer'), /Crypto only/);
  assert.match(words(panels.tosPanel().payload()), /Payment is in crypto only/);
  clearShelf();
  stock(2000);
  const act = (id, customId, values) => shop.handle({ customId, values, user: { id }, reply: async (p) => p, update: async (p) => p });
  for (const id of ['tester', 'someone']) assert.equal(/Apple Pay/.test(words(await act(id, 'shop:pick', [String(pid)]))), id === 'tester', id);
  // Someone who sends the choice anyway is put back at the menu.
  await act('someone', `shop:qty:${pid}`, ['1']);
  await act('someone', `shop:coin:${pid}`, ['card']);
  guild.set('tickets', 'x'); guild.set('staffRole', 'y');
  await act('someone', `shop:go:${pid}`);
  assert.equal(orders.openFor('someone'), undefined);
  guild.set('tickets', null); guild.set('staffRole', null);
  clearShelf();
});

test('a card order is never under the dollar Whop asks for, whatever the config says', () => {
  cardsOn(true, { minUsd: 0.5 });
  assert.deepEqual([99, 100].map(payments.cards.allowed), [false, true]);
});

test('cards need the switch and both keys', () => {
  cardsOn(false);
  assert.ok(!payments.methods().some((c) => c.id === 'card'));
  assert.match(t('faq.card_answer'), /Crypto only/);
  cardsOn();
  assert.ok(payments.methods().some((c) => c.id === 'card'));
  assert.match(t('faq.card_answer'), /Yes, by card/);
  const key = process.env.WHOP_API_KEY;
  delete process.env.WHOP_API_KEY;
  assert.ok(!payments.methods().some((c) => c.id === 'card'));
  process.env.WHOP_API_KEY = key;
  assert.equal(payments.providerFor('ltc').name, 'wallet');
  assert.equal(payments.providerFor('card').name, 'whop');
});

test('the checkout asks Whop for this order, this price, once, with a bank check', async () => {
  const o = await open(2000);
  const c = W.calls.find((x) => x.method === 'POST');
  assert.equal(c.host, 'api.whop.com');
  assert.equal(c.body.variant.initial_price, o.total_cents / 100);
  assert.equal(c.body.variant.stock, 1);
  assert.equal(c.body.variant.billing_type, 'one_time');
  assert.equal(c.body.three_ds_level, 'mandate_challenge');
  assert.deepEqual(c.body.payment_method_configuration, { enabled: ['card', 'apple_pay', 'google_pay'], disabled: [], include_platform_defaults: false });
  assert.deepEqual(c.body.metadata, { capeify_order: String(o.id) });
  assert.match(c.body.variant.title, /Menace Cape code/);
  assert.ok(c.headers['idempotency-key'] && c.headers['api-version-date']);
});

test('a checkout with another price or a link that is not on whop.com is refused', async () => {
  stock(2000);
  const o = orders.reserve('odd', pid, 1, 'card', 30);
  W.next = { variant: { id: 'plan_9', initial_price: 1, currency: 'usd' } };
  await assert.rejects(whop.create(o, payments.cards.CARD), /different price/);
  for (const url of ['https://whop.com.evil.example/x', 'http://whop.com/x', 'javascript:alert(1)', 'https://notwhop.com/x', null]) {
    W.next = { purchase_url: url };
    await assert.rejects(whop.create(o, payments.cards.CARD), /no checkout link/, String(url));
  }
  orders.release(o.id, 'cancelled');
});

test('money is read exactly, and anything odd is not money', () => {
  const { cents } = whop._test;
  assert.equal(cents({ amount: '19.99', currency: 'usd' }), 1999);
  assert.equal(cents({ amount: '20', currency: 'usd' }), 2000);
  assert.equal(cents({ amount: '20.5', currency: 'usd' }), 2050);
  assert.equal(cents({ amount: '20.5000', currency: 'usd' }), 2050);
  for (const bad of [{ amount: '20.00', currency: 'aud' }, { amount: '-5.00', currency: 'usd' }, { amount: '1e3', currency: 'usd' }, { amount: '19.999', currency: 'usd' }, { amount: 'NaN', currency: 'usd' }, null]) assert.equal(cents(bad), null);
});

test('a code goes out only for a whole, finished, untouched payment', async () => {
  const cases = [
    [{ status: 'open', substatus: 'pending' }, 'waiting'], [{ status: 'open', substatus: 'failed' }, 'waiting'], [{ status: 'pending', substatus: 'pending' }, 'waiting'],
    [{ status: 'authorized', substatus: 'requires_capture' }, 'waiting'], [{ status: 'void', substatus: 'canceled' }, 'waiting'], [{ status: 'brand_new_status', substatus: 'succeeded' }, 'waiting'],
    [{ substatus: 'refunded', refunded_at: '2026-12-28T00:00:00Z' }, 'failed'], [{ substatus: 'partially_refunded', refunded_at: '2026-12-28T00:00:00Z' }, 'failed'],
    [{ substatus: 'dispute_needs_response', dispute_created_at: '2026-12-28T00:00:00Z' }, 'failed'], [{ substatus: 'open_dispute' }, 'failed'],
    [{ currency: 'aud' }, 'partial'], [{ total: money(100), subtotal: money(100) }, 'partial'], [{ total: money(2149) }, 'partial'], [{ total: null }, 'partial'],
    [{ total: money(2365), tax: { behavior: 'exclusive', amount: money(215) } }, 'paid'], // tax on top, whole price paid
    [{ total: money(2364), tax: { behavior: 'exclusive', amount: money(215) } }, 'paid'], // rounded a cent apart
    [{ total: money(2150), tax: { behavior: 'exclusive', amount: money(195) } }, 'partial'], // only reaches the price with the tax counted in
    [{ metadata: null }, 'paid'], [{ metadata: { capeify_order: '999999' } }, 'waiting'], [{}, 'paid'],
  ];
  for (const [over, want] of cases) {
    const o = await open(2000);
    assert.equal(o.total_cents, 2150);
    W.payments.length = 0;
    pay(o, 2150, over);
    assert.equal(await whop.check(o), want, JSON.stringify(over));
    orders.release(o.id, 'cancelled');
  }
});

test('a payment for one order never pays for another', async () => {
  const a = await open();
  const b = await open();
  pay(a);
  assert.equal(await whop.check(a), 'paid');
  assert.equal(await whop.check(b), 'waiting');
  // Even if Whop answered with every payment there is.
  const all = whop._test.verdict(b, W.payments[0]);
  assert.equal(all, 'paid', 'the verdict alone looks at the money');
  orders.release(a.id, 'cancelled');
  orders.release(b.id, 'cancelled');
});

test('paid by card: delivered once, and the supplier waits 14 days for the share', async () => {
  const before = suppliers.get('S').balance_cents;
  const o = await open(2000);
  await shop.pollPayments(client);
  assert.equal(status(o), 'pending');
  pay(o);
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  assert.equal(status(o), 'delivered');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM codes WHERE order_id = ? AND status = 'sold'`).get(o.id).n, 1);
  const row = db.prepare('SELECT * FROM ledger WHERE order_id = ?').get(o.id);
  assert.equal(row.state, 'held');
  assert.ok(Math.abs(row.release_at - Date.now() - 14 * 86400000) < 60000);
  assert.equal(suppliers.get('S').balance_cents, before, 'nothing to cash out yet');
  assert.ok(sent.some((s) => /held for 14 days/.test(s.text)));
  assert.equal(sent.filter((s) => s.to === `dm:${o.user_id}` && /CARD-/.test(s.text)).length, 1);
});

test('coins are untouched: the supplier is still paid straight away', async () => {
  const before = suppliers.get('S').balance_cents;
  stock(2000);
  const o = orders.reserve('coinbuyer', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  assert.equal(db.prepare('SELECT state FROM ledger WHERE order_id = ?').get(o.id).state, 'released');
  assert.equal(suppliers.get('S').balance_cents, before + 1800);
});

test('paid twice: one delivery, and staff are told once to refund the other', async () => {
  const o = await open();
  pay(o); pay(o);
  await shop.pollPayments(client);
  assert.equal(status(o), 'delivered');
  await cardwatch.watch(client);
  await cardwatch.watch(client);
  assert.equal(staffSaw(/paid 2 times by card/), 1);
});

test('refunded before delivery: nothing goes out, the order ends and everyone is told', async () => {
  for (const seen of [null, 1]) {
    sent.length = 0;
    const o = await open();
    if (seen) orders.update(o.id, { pay_seen_at: seen, last_status: 'partial' });
    pay(o, o.total_cents, { substatus: 'refunded', refunded_at: '2026-12-28T00:00:00Z' });
    await shop.pollPayments(client);
    await shop.pollPayments(client);
    assert.equal(status(o), 'cancelled');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM codes WHERE order_id = ?').get(o.id).n, 0);
    assert.equal(orders.openFor(o.user_id), undefined, 'the buyer can order again');
    assert.equal(staffSaw(/refunded or disputed before its code went out/), 1);
    assert.equal(sent.filter((x) => x.to === `t${o.id}` && /this order is closed/.test(x.text)).length, 1);
  }
});

test('taken back while the codes are being checked: the last look stops it', async () => {
  const o = await open();
  const p = pay(o);
  const real = codecheck.checkOrder;
  codecheck.checkOrder = async (id) => { Object.assign(p, { substatus: 'refunded', refunded_at: '2026-12-28T00:00:00Z' }); return real(id); };
  try { await shop.pollPayments(client); } finally { codecheck.checkOrder = real; }
  assert.notEqual(status(o), 'delivered');
  await shop.pollPayments(client);
  assert.equal(status(o), 'cancelled');
});

test('charged back while on hold for staff: sending the code needs a clear yes from staff first', async () => {
  const o = await open();
  const p = pay(o);
  orders.update(o.id, { last_status: 'check_hold', pay_seen_at: 1 });
  Object.assign(p, { substatus: 'dispute_needs_response', dispute_created_at: '2026-12-29T00:00:00Z' });
  await cardwatch.watch(client);
  assert.equal(await shop.deliver(client, o.id, { force: true }), 'taken_back');
  assert.equal(status(o), 'pending');
  funds.releaseOrder(o.id);
  funds.markStaffHold(o.id);
  assert.equal(await shop.deliver(client, o.id, { force: true }), 'delivered');
  assert.equal(ledger(o), 'frozen', 'an order staff hold books its share frozen');
});

test('a wrong amount: staff get the message even if Discord refused it at first', async () => {
  const o = await open();
  pay(o, 100);
  const fetch = client.channels.fetch;
  client.channels.fetch = async () => null;
  try { await shop.pollPayments(client); } finally { client.channels.fetch = fetch; }
  assert.equal(staffSaw(/doesn't match its price/), 0);
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  assert.equal(staffSaw(/doesn't match its price/), 1);
  W.payments.length = 0; // Whop can't find it for a moment
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).last_status, 'partial');
  orders.release(o.id, 'cancelled');
});

test('a declined card changes nothing: the buyer can try again, cancel, or let it run out', async () => {
  const o = await open();
  const p = pay(o, o.total_cents, { status: 'pending', substatus: 'pending' });
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).pay_seen_at, null);
  orders.update(o.id, { expires_at: Date.now() - 1000 });
  await shop.pollPayments(client);
  await shop.expireOrders(client);
  assert.equal(status(o), 'pending', 'not ended while the bank is deciding');
  Object.assign(p, { status: 'open', substatus: 'failed' });
  assert.match(words(shop.orderCard(orders.get(o.id), 'order.status_waiting').payload()), /whop\.com/, 'the pay button is still there');
  await shop.pollPayments(client);
  await shop.expireOrders(client);
  assert.equal(status(o), 'expired');
  const again = await open();
  pay(again, again.total_cents, { status: 'open', substatus: 'failed' });
  pay(again);
  await shop.pollPayments(client);
  assert.equal(status(again), 'delivered');
});

test('every order that is over gets its link closed, however it ended, and it keeps trying', async () => {
  const live = (o) => W.checkouts.has(o.payment_id.split(':')[0]) || W.variants.has(o.payment_id.split(':')[1]);
  const [expired, seen, byHand, waiting] = [await open(), await open(), await open(), await open()];
  orders.release(expired.id, 'expired');
  orders.update(seen.id, { pay_seen_at: 1 });
  orders.release(seen.id, 'cancelled');
  orders.fulfill(byHand.id);
  db.prepare('UPDATE orders SET created_at = 1 WHERE id = ?').run(expired.id); // long past the day pollPayments looks back
  W.refuse = (m) => m === 'DELETE';
  await cardwatch.watch(client);
  assert.ok(live(expired) && live(seen) && live(byHand));
  assert.equal(staffSaw(/close old pay links/), 0);
  await later(61, () => cardwatch.watch(client));
  assert.equal(staffSaw(/close old pay links/), 1, 'staff hear about it after an hour');
  W.refuse = null;
  await cardwatch.watch(client);
  assert.ok(!live(expired) && !live(seen) && !live(byHand));
  assert.ok(live(waiting), 'an open order keeps its link');
  orders.release(waiting.id, 'cancelled');
});

test('an order cancelled while its checkout was being made still gets that link closed', async (tt) => {
  clearShelf();
  stock(2000);
  const o = orders.reserve('quick', pid, 1, 'card', 30);
  const server = store.createStore({ client, screen: async () => ({ ok: true }), provider: wallet });
  tt.after(() => server.close());
  const real = whop.create;
  whop.create = async (...a) => { const r = await real(...a); orders.release(o.id, 'cancelled'); return r; };
  try { await server._prepare(o); } finally { whop.create = real; }
  assert.ok(orders.get(o.id).payment_id);
  await cardwatch.watch(client);
  assert.ok(!W.checkouts.has(orders.get(o.id).payment_id.split(':')[0]));
});

test('a payment on an order that ended: delivered if it can be, otherwise staff are told', async () => {
  clearShelf();
  const o = await open();
  orders.release(o.id, 'expired');
  pay(o);
  await later(3, async () => { for (let i = 0; i < 8; i++) await shop.pollPayments(client); });
  assert.equal(status(o), 'delivered');
  // Cancelled by staff after a payment was seen: nothing polls these any more.
  const c = await open();
  orders.update(c.id, { pay_seen_at: 1 });
  orders.release(c.id, 'cancelled');
  pay(c, c.total_cents, { variant_id: null }); // Whop forgets the variant once it's deleted
  await cardwatch.watch(client);
  assert.equal(staffSaw(/a card payment for it came in/), 0, 'the normal check gets ten minutes first');
  await later(15, () => cardwatch.watch(client));
  await later(30, () => cardwatch.watch(client));
  assert.equal(staffSaw(/a card payment for it came in/), 1);
  assert.equal(sent.filter((x) => x.to === `t${c.id}` && /came in after the order ended/.test(x.text)).length, 1);
  assert.ok(setting.get(`latepay.${c.id}`), 'its ticket is kept');
  assert.equal(status(c), 'cancelled');
});

test('late card payment with nothing left: staff are told, no code is invented', async () => {
  clearShelf();
  const o = await open();
  orders.release(o.id, 'expired');
  clearShelf();
  pay(o);
  await shop.pollPayments(client);
  assert.equal(status(o), 'paid_no_stock');
  assert.ok(staffSaw(/no stock left/));
});

test('Whop down: the order does not expire and is delivered once it is back', async () => {
  const o = await open();
  pay(o);
  W.down = true;
  orders.update(o.id, { expires_at: Date.now() - 1000 });
  await shop.pollPayments(client);
  await shop.expireOrders(client);
  assert.equal(status(o), 'pending');
  W.down = false;
  await shop.pollPayments(client);
  assert.equal(status(o), 'delivered');
});

const dispute = { substatus: 'dispute_needs_response', dispute_created_at: '2026-12-29T00:00:00Z' };

test('a chargeback freezes the held share and tells staff once', async () => {
  const { o, p } = await delivered();
  assert.equal(ledger(o), 'held');
  Object.assign(p, dispute, { variant_id: null, metadata: null }); // found by its checkout alone
  await cardwatch.watch(client);
  await later(20, () => cardwatch.watch(client));
  assert.equal(staffSaw(/Chargeback\.\*\*/), 1);
  assert.equal(ledger(o), 'frozen');
  await later(30 * 1440, async () => suppliers.releaseMatured());
  assert.equal(ledger(o), 'frozen');
});

test('a chargeback while a buyer report is open stays frozen after the report is settled', async () => {
  const { o, p } = await delivered();
  funds.holdOrder(o.id); // what an open report does
  Object.assign(p, dispute);
  await cardwatch.watch(client);
  assert.equal(staffSaw(/is frozen/), 1);
  assert.equal(funds.releaseAfterReport(o.id), 0);
  assert.equal(ledger(o), 'frozen');
});

test('no replacement code once the money is gone', async () => {
  const { o, p } = await delivered();
  stock(1500, 1, 'house');
  Object.assign(p, dispute);
  await cardwatch.watch(client);
  const before = db.prepare('SELECT COUNT(*) n FROM codes WHERE order_id = ?').get(o.id).n;
  assert.match(shop.replaceCode(o.id, 1).error, /refunded or charged back/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM codes WHERE order_id = ?').get(o.id).n, before);
  clearShelf();
});

test('part of an order refunded: other suppliers keep their share, and a full refund later still counts', async () => {
  const { o, p } = await delivered(2000, { qty: 2 });
  Object.assign(p, { substatus: 'partially_refunded', refunded_at: '2026-12-29T00:00:00Z', refunded_amount: money(2150) });
  await cardwatch.watch(client);
  assert.equal(staffSaw(/\$21\.50 of the card payment/), 1);
  assert.equal(ledger(o), 'held,held');
  Object.assign(p, { substatus: 'refunded', refunded_amount: money(o.total_cents) });
  await later(20, () => cardwatch.watch(client));
  assert.equal(staffSaw(/refunded in full/), 1);
  assert.equal(ledger(o), 'frozen,frozen');
});

test('refunding an extra payment leaves the order alone', async () => {
  const { o, p } = await delivered();
  const extra = pay(o);
  Object.assign(extra, { substatus: 'refunded', refunded_at: '2026-12-29T00:00:00Z', refunded_amount: money(o.total_cents) });
  await cardwatch.watch(client);
  assert.equal(staffSaw(/An extra card payment/), 1);
  assert.equal(ledger(o), 'held');
  assert.ok(!cardwatch.moneyGone(o.id));
  Object.assign(p, dispute); // now the real one goes too
  await later(20, () => cardwatch.watch(client));
  assert.equal(ledger(o), 'frozen');
  assert.ok(cardwatch.moneyGone(o.id));
  funds.releaseOrder(o.id);
  assert.ok(!cardwatch.moneyGone(o.id));
});

test('a refund claim at Whop freezes the share too', async () => {
  const { o, p } = await delivered();
  p.substatus = 'resolution_needs_response';
  await cardwatch.watch(client);
  assert.equal(staffSaw(/Refund claim/), 1);
  assert.equal(ledger(o), 'frozen');
});

test('a disputed payment on an ended order never invites staff to deliver', async () => {
  const o = await open();
  pay(o, o.total_cents, dispute);
  orders.release(o.id, 'cancelled');
  await later(15, () => cardwatch.watch(client));
  assert.equal(staffSaw(/order deliver/), 0);
});

test('a chargeback warning tells staff early', async () => {
  const { o, p } = await delivered();
  Object.assign(p, { substatus: 'dispute_warning', dispute_alerted_at: '2026-12-29T00:00:00Z' });
  await cardwatch.watch(client);
  assert.equal(staffSaw(/Chargeback warning/), 1);
  assert.equal(ledger(o), 'frozen');
});

test('card shares are not paid out while chargebacks cannot be looked up, and coin shares still are', async () => {
  const { o } = await delivered();
  const { o: refunded, p } = await delivered();
  Object.assign(p, { substatus: 'refunded', refunded_at: '2026-12-29T00:00:00Z', refunded_amount: money(p.total.amount * 100) });
  W.refuse = (m, u) => u.searchParams.has('dispute_created_after');
  setting.set('cards.watched', null);
  await cardwatch.watch(client);
  assert.equal(ledger(refunded), 'frozen', 'the refund was still found');
  assert.equal(setting.get('cards.watched'), null);
  stock(2000);
  const coin = orders.reserve('coinbuyer2', pid, 1, 'ltc', 30);
  orders.fulfill(coin.id);
  db.prepare(`UPDATE ledger SET state = 'held', release_at = 1 WHERE order_id IN (?, ?)`).run(coin.id, o.id);
  suppliers.releaseMatured();
  assert.equal(ledger(coin), 'released');
  assert.equal(ledger(o), 'held');
  W.refuse = null;
  await later(20, () => cardwatch.watch(client));
  suppliers.releaseMatured();
  assert.equal(ledger(o), 'released');
});

test('test mode never sells: the shop hides cards while the key is a sandbox key', () => {
  process.env.WHOP_SANDBOX = '1';
  try { assert.ok(!payments.methods().some((c) => c.id === 'card')); } finally { delete process.env.WHOP_SANDBOX; }
});

test('Whop hanging does not hold up coin buyers for more than one answer', async () => {
  const list = [await open(), await open(), await open()];
  W.down = true;
  W.calls.length = 0;
  await shop.pollPayments(client);
  assert.equal(W.calls.length, 1);
  W.down = false;
  for (const o of list) orders.release(o.id, 'cancelled');
});

test('the shop only offers what fits: too small and too big card orders are refused', async () => {
  clearShelf();
  stock(100);
  const pick = (customId, values) => shop.handle({ customId, values, user: { id: 'picky' }, reply: async (p) => p, update: async (p) => p });
  await pick('shop:pick', [String(pid)]);
  await pick(`shop:qty:${pid}`, ['1']);
  const small = words(await pick(`shop:coin:${pid}`, ['card']));
  assert.match(small, /between \*\*\$5\*\* and \*\*\$100\*\*/);
  assert.match(small, /"custom_id":"shop:go:\d+"[^}]*"disabled":true|"disabled":true[^}]*"custom_id":"shop:go/);
  assert.doesNotMatch(words(await pick(`shop:coin:${pid}`, ['ltc'])), /between/);
  clearShelf();
});

test('the order card has a pay link and no address, and shows the link only while it can be used', async () => {
  const o = await open();
  const card = words(shop.orderCard(o, 'order.status_waiting').payload());
  assert.match(card, /https:\/\/whop\.com\/checkout\/ch_/);
  assert.doesNotMatch(card, /copyaddr|Network|exact amount/);
  assert.doesNotMatch(words(shop.orderCard({ ...o, pay_seen_at: 1 }, 'order.status_partial').payload()), /whop\.com|Pay by card/);
  orders.release(o.id, 'expired');
  assert.doesNotMatch(words(shop.orderCard(orders.get(o.id), 'order.status_expired').payload()), /whop\.com/);
});

test('no text about cards is missing, and none of them leaks a placeholder', () => {
  const v = { min: '$5', max: '$100', days: 14, amount: '$1', expires: 'x', id: 1, buyer: 'x', user: 'x', product: 'x', price: '1', order: 1, share: '1', count: 2, coins: 'x', qty: 1, name: 'x', sub: '1', pct: 1, feemin: '1', fee: '1', total: '1', reserve: 30, ref: 1 };
  const all = require('../src/content').all();
  for (const k of Object.keys(all).filter((x) => /_cards?$|card_/.test(x) && !/^banner/.test(x))) {
    assert.ok(all[k], k);
  }
  for (const k of ['shop.summary_card', 'shop.card_limits', 'order.pay_body_card', 'order.pay_note_card', 'supply.sold_dm_card', 'supply.sold_many_card', 'supply.card_rule', 'tos.paying', 'tos.card_hold']) assert.doesNotMatch(t(k, v), /\{\w+\}|\[\w+\.\w+\]/, k);
  for (const p of [panels.tosPanel(), panels.faqPanel(), panels.paymentsPanel(), panels.guidePanel(), panels.welcomePanel()]) assert.doesNotMatch(words(p.payload()) + (p.followUps || []).map((f) => words(f.payload())).join(), /\{\w+\}|\[\w+\.\w+\]/);
  cardsOn(false);
  assert.match(words(panels.tosPanel().payload()), /Payment is in crypto only/);
  assert.doesNotMatch(panels.tosPanel().followUps.map((f) => words(f.payload())).join(), /by card/);
});

test('website: order by card, pay link on the private page, no order token sent to Whop, code after payment', async (tt) => {
  clearShelf();
  stock(2000);
  const server = store.createStore({ client, screen: async () => ({ ok: true }), provider: wallet, vouch: async () => ({}), problem: async () => ({}) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  tt.after(() => server.close());
  const call = (method, p, { body, token } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port: server.address().port, method, path: p, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { 'x-order-token': token } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(s) }));
    });
    req.on('error', reject); req.end(body && JSON.stringify(body));
  });
  const cat = (await call('GET', '/api/catalog')).data;
  assert.deepEqual([cat.coins.at(-1).id, cat.coins.at(-1).minCents, cat.coins.at(-1).maxCents], ['card', 500, 10000]);
  const order = (over) => ({ productId: pid, quantity: 1, coin: 'card', expectedTotalCents: 2150, acceptTerms: true, email: 'a@example.com', ...over });
  assert.deepEqual((await call('POST', '/api/checkout', { body: order({ expectedTotalCents: 100 }) })).data, { error: 'card_limits' });
  const made = await call('POST', '/api/checkout', { body: order() });
  assert.equal(made.status, 201);
  let v;
  for (let i = 0; i < 40 && v?.state !== 'waiting'; i++) { v = (await call('GET', '/api/order', { token: made.data.token })).data; await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(v.state, 'waiting');
  assert.match(v.payUrl, /^https:\/\/whop\.com\//);
  assert.equal(v.address, undefined);
  assert.equal(v.reason, 'waiting_card');
  const asked = W.calls.find((c) => c.method === 'POST');
  assert.equal(asked.body.redirect_url, 'https://capeify.test/order');
  assert.ok(!JSON.stringify(W.calls).includes(made.data.token));
  const w = orders.get(made.data.ref);
  W.payments.length = 0;
  pay(w, 100);
  await shop.pollPayments(client);
  v = await call('GET', '/api/order', { token: made.data.token });
  assert.deepEqual([v.status, v.data.state, v.data.reason, v.data.payUrl], [200, 'partial', 'partial_card', undefined]);
  pay(w);
  await shop.pollPayments(client);
  v = (await call('GET', '/api/order', { token: made.data.token })).data;
  assert.equal(v.state, 'delivered');
  assert.match(v.codes[0].code, /^CARD-/);
  cardsOn(false);
  assert.equal((await call('POST', '/api/checkout', { body: order() })).data.error, 'bad_request', 'switched off means off');
});

test('the secret key never reaches a message, a page or an error', async () => {
  W.down = false;
  whop._test.setFetch(async () => answer({ error: { message: 'bad key' } }, 401));
  await assert.rejects(whop.check({ id: 1, status: 'pending', payment_id: 'ch_1:plan_1', total_cents: 1 }), (e) => /Whop 401: bad key/.test(e.message) && !e.message.includes(process.env.WHOP_API_KEY));
  assert.ok(!sent.some((s) => s.text.includes(process.env.WHOP_API_KEY)));
});
