const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-audit2-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
process.env.ETH_ADDRESS = '0x5h0p000000000000000000000000000000000002';

const { products, codes, orders, suppliers, trust, setting, funds, db } = require('../src/db');
const config = require('../config.json');
const wallet = require('../src/payments/wallet');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const { Card } = require('../src/ui');

const USDT = config.coins.find((c) => c.id === 'usdt');
const [pid] = products.all().map((p) => p.id);
const text = (payload) => JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
require('../src/guild').PAYERS.add('9'); // the test payer
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const member = { permissions: { has: () => false }, roles: { cache: new Map() } };
const client = {
  channels: { fetch: async (id) => ({ id, send: async () => ({ id: 'm', channelId: id }), messages: { fetch: async () => ({ edit: async () => ({}) }) } }) },
  users: { fetch: async (id) => ({ id, send: async () => ({}) }), cache: new Map() },
};
function press(customId, user, opts = {}) {
  const out = { replies: [], updates: [], follow: [] };
  const i = {
    customId, user: { id: user }, member: opts.member || member, client, channelId: 'c', message: { id: 'm' }, options: opts.options, fields: opts.fields, values: [],
    reply: async (p) => out.replies.push(p), update: async (p) => out.updates.push(p), deferUpdate: async () => { i.deferred = true; },
    deferReply: async () => { i.deferred = true; }, editReply: async (p) => out.updates.push(p), followUp: async (p) => out.follow.push(p), showModal: async () => {},
  };
  return { i, out };
}
const clear = () => db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
for (const u of ['801', '802']) { suppliers.setStatus(u, 'approved'); setting.set(`suprules.${u}`, Date.now()); }

test('an ETH/token amount is unique per order, not just its tag, and is saved before create() returns', async () => {
  const base = 5000000n;
  db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, coin, created_at, expires_at, status, provider, payment_id)
    VALUES ('x', ?, 1, 500, 'usdt', ?, ?, 'pending', 'wallet', ?)`).run(pid, Date.now(), Date.now() + 1e6, `usdt:-:${wallet._test.taggedUnits(base, USDT, 1)}:7`);
  assert.notEqual(wallet._test.pickTag(USDT, base), 1);

  clear();
  codes.add(pid, 'house', 400, ['HOUSE-A0001-11111-22222-33333']);
  const o = orders.reserve('buyerA', pid, 1, 'usdt', 30);
  const p = await wallet.create(o, USDT);
  assert.equal(orders.get(o.id).payment_id, p.paymentId, 'saved straight away');
  orders.release(o.id, 'cancelled');
});

test("ending an order only ever touches a still-open one: a delivered or paid order isn't expired", () => {
  clear();
  codes.add(pid, 'house', 400, ['HOUSE-B0001-11111-22222-33333', 'HOUSE-B0002-11111-22222-33333']);
  const a = orders.reserve('buyerB', pid, 1, 'ltc', 30);
  orders.fulfill(a.id);
  assert.equal(orders.release(a.id, 'expired', { unpaid: true }), false);
  assert.equal(orders.get(a.id).status, 'delivered');

  const b = orders.reserve('buyerC', pid, 1, 'ltc', 30);
  orders.update(b.id, { pay_seen_at: Date.now() });
  assert.equal(orders.release(b.id, 'expired', { unpaid: true }), false);
  assert.equal(orders.get(b.id).status, 'pending');
  assert.equal(codes.forOrder(b.id)[0].status, 'reserved', 'codes kept');
  assert.equal(orders.rereserve(b.id), false, 'never re-fills an order that still has its codes');
  assert.equal(orders.reserve('buyerC', pid, 1, 'ltc', 30), null, 'one open order per buyer');
  orders.release(b.id, 'cancelled');
});

test('a reported code is only replaced with one at the same price or less, never the buyer\'s own', () => {
  clear();
  suppliers.setStatus('803', 'approved');
  codes.add(pid, '801', 300, ['AAAAA-C0001-11111-22222-33333']);
  const o = orders.reserve('802', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  codes.add(pid, '803', 4000, ['CCCCC-C0001-11111-22222-33333']);
  codes.add(pid, '802', 100, ['BBBBB-C0001-11111-22222-33333']);
  const r = shop.replaceById(o.id, codes.forOrder(o.id)[0].id);
  assert.ok(r.error && r.bad, 'no fitting code: falls through to a refund');
  assert.equal(codes.find('CCCCC-C0001-11111-22222-33333').status, 'available');
  assert.equal(codes.find('BBBBB-C0001-11111-22222-33333').status, 'available');
});

test('payouts: Reject is refused when the chain can\'t be read, and Etherscan errors are errors', async () => {
  wallet._test.setFetch(async (url) => (url.includes('etherscan') ? json({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' }) : json({})));
  await assert.rejects(wallet.lib.etherscan({ action: 'txlist', address: '0x1' }), /rate limit/);
  db.prepare(`UPDATE suppliers SET balance_cents = 1500 WHERE user_id = '801'`).run();
  const id = suppliers.requestPayout('801', 1500, 'usdt', '0xsup0000000000000000000000000000000000801');
  suppliers.approvePayout(id, '15000000', '9');
  const rej = press(`sup:reject:${id}`, '9', { member: admin });
  await sup.handle(rej.i);
  assert.match(text(rej.out.follow[0]), /Couldn't read the USDT chain/);
  assert.equal(suppliers.payout(id).status, 'approved');
  assert.equal(suppliers.get('801').balance_cents, 0, 'not handed back');

  wallet._test.setFetch(async (url) => json({ status: '1', result: [{ to: '0xsup0000000000000000000000000000000000801', value: '15000000', hash: '0xpaid1', timeStamp: String(Math.floor(Date.now() / 1000)), confirmations: '3', isError: '0' }] }));
  await sup.handle(press(`sup:paid:${id}`, '9', { member: admin }).i);
  assert.equal(suppliers.payout(id).status, 'paid');
  assert.equal(suppliers.payout(id).tx, '0xpaid1');
});

test('Approve & pay after someone else rejected it: "Already handled", the supplier is not told it was approved', async () => {
  db.prepare(`UPDATE suppliers SET balance_cents = 1200 WHERE user_id = '802'`).run();
  const id = suppliers.requestPayout('802', 1200, 'usdt', '0xsup0000000000000000000000000000000000802');
  const payouts = require('../src/payments/payouts');
  const realQuote = payouts.quote;
  payouts.quote = async (...a) => { suppliers.resolvePayout(id, false); return realQuote(...a); };
  const ok = press(`sup:payok:${id}`, '9', { member: admin });
  await sup.handle(ok.i);
  payouts.quote = realQuote;
  assert.match(text(ok.out.follow[0]), /Already handled/);
  assert.equal(suppliers.payout(id).status, 'rejected');
});

test('/vet untrust sticks: the automatic promotion leaves them alone', () => {
  trust.setTrusted('801', false);
  trust.lockUntrusted('801', true);
  const need = config.trust.trustedAfterSales || 1;
  for (let i = 0; i < need; i++) db.prepare(`INSERT INTO ledger (supplier_id, order_id, code_id, amount_cents, release_at, state) VALUES ('801', 0, ?, 1, 0, 'released')`).run(9000 + i);
  db.prepare(`UPDATE suppliers SET strikes = 0 WHERE user_id = '801'`).run();
  assert.ok(!trust.promote().includes('801'));
  trust.lockUntrusted('801', false);
  assert.ok(trust.promote().includes('801'));
});

test('a staff freeze on money already frozen for a report survives the report being settled', async () => {
  const config = require('../config.json');
  const was = [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours];
  [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = [12, 24];
  try {
    clear();
    codes.add(pid, '802', 500, ['BBBBB-D0001-11111-22222-33333']);
    const o = orders.reserve('buyerD', pid, 1, 'ltc', 30);
    orders.fulfill(o.id);
    funds.holdOrder(o.id);
    const msg = await require('../src/features/funds').holdOrder(client, o.id, '9', 'looking into it');
    assert.match(msg, /stays frozen until staff release it/);
    assert.equal(funds.releaseAfterReport(o.id), 0);
  } finally {
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = was;
  }
});

test('pulling every code and listing again lower goes straight to the listing check', async () => {
  clear();
  codes.add(pid, '801', 500, ['AAAAA-E0001-11111-22222-33333']);
  codes.add(pid, '802', 900, ['BBBBB-E0001-11111-22222-33333']);
  const pull = press('x', '801', { options: { getSubcommand: () => 'remove', getString: () => String(pid) } });
  await sup.command(pull.i);
  const add = press('sup:addmodal:me', '801', { fields: { getTextInputValue: (k) => (k === 'price' ? '3' : 'AAAAA-E0001-11111-22222-33333'), getStringSelectValues: () => [String(pid)] } });
  await sup.handle(add.i);
  assert.match(text(add.out.replies[0]), /Check your listing/);
  await sup.handle(press('sup:list:cancel:801', '801').i);
});

test('List them says it is checking at once, shows progress, and a second click while it runs says hold on', async () => {
  clear();
  const codecheck = require('../src/codecheck');
  const real = codecheck.checkListing;
  let release;
  const gate = new Promise((r) => { release = r; });
  codecheck.checkListing = async (_pid, raw, onProgress) => { await onProgress?.(0, raw.length); await gate; return { good: raw, bad: [], unknown: [] }; };
  const fields = { getTextInputValue: (k) => (k === 'price' ? '4' : 'AAAAA-M0001-11111-22222-33333\nAAAAA-M0002-11111-22222-33333'), getStringSelectValues: () => [String(pid)] };
  await sup.handle(press('sup:addmodal:me', '801', { fields }).i);
  const go = press('sup:list:go:801', '801');
  const running = sup.handle(go.i);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(text(go.out.updates[0]), /Checking your \*\*2\*\* codes with Microsoft/);
  const again = press('sup:list:go:801', '801');
  await sup.handle(again.i);
  assert.match(text(again.out.replies[0]), /Still checking your codes, hold on/);
  release();
  await running;
  assert.match(text(go.out.updates.at(-1)), /Added \*\*2\*\* codes\..*Your price: \*\*\$4\.00\*\* · Buyer pays: \*\*\$4\.50\*\*/);
  codecheck.checkListing = real;
});

test('codes the checker could not answer for are tried again in the same run', async () => {
  const codecheck = require('../src/codecheck');
  codecheck._test.setRetryWaits([10, 10]);
  const calls = {};
  const r = await codecheck.checkWithRetries(['a', 'b', 'c'], async (x) => {
    calls[x] = (calls[x] || 0) + 1;
    if (x === 'b' && calls[x] < 3) return { state: 'unknown', reason: 'rate limited' };
    if (x === 'c') return { state: 'unknown', reason: 'rate limited' };
    return { state: 'ok' };
  });
  assert.deepEqual(r.map((x) => x.state), ['ok', 'ok', 'unknown']);
  assert.deepEqual(calls, { a: 1, b: 3, c: 3 });
});

test('a listing held because the checker could not answer is re-checked by itself: passed go on sale, failed come off', async () => {
  clear();
  const codecheck = require('../src/codecheck');
  const real = codecheck.checkListing;
  trust.setTrusted('801', true);
  const held = await vet.holdUnchecked(client, '801', pid, 450, ['AAAAA-R0001-11111-22222-33333', 'AAAAA-R0002-11111-22222-33333', 'AAAAA-R0003-11111-22222-33333'], 'rate limited');
  assert.equal(held, 3);
  const rid = db.prepare(`SELECT id FROM reviews WHERE supplier_id = '801' AND unchecked = 1 AND status = 'open' ORDER BY id DESC`).get().id;
  await vet.recheckHeld(client);
  assert.equal(codes.find('AAAAA-R0001-11111-22222-33333').status, 'review');
  db.prepare('UPDATE reviews SET recheck_at = 0 WHERE id = ?').run(rid);
  codecheck.checkListing = async (_p, list) => ({ good: [list[0]], bad: [{ code: list[1], why: 'already redeemed' }], unknown: [list[2]], unknownWhy: 'rate limited' });
  await vet.recheckHeld(client);
  assert.equal(codes.find('AAAAA-R0001-11111-22222-33333').status, 'available', 'passed: on sale (trusted supplier)');
  assert.equal(codes.find('AAAAA-R0002-11111-22222-33333').status, 'removed', 'failed: off');
  assert.equal(codes.find('AAAAA-R0003-11111-22222-33333').status, 'review', 'still unchecked: waits');
  let rv = trust.review(rid);
  assert.equal(rv.recheck_tries, 1);
  assert.ok(rv.recheck_at > Date.now(), 'tried again later');
  db.prepare('UPDATE reviews SET recheck_at = 0 WHERE id = ?').run(rid);
  codecheck.checkListing = async (_p, list) => ({ good: list, bad: [], unknown: [] });
  await vet.recheckHeld(client);
  assert.equal(codes.find('AAAAA-R0003-11111-22222-33333').status, 'available');
  rv = trust.review(rid);
  assert.equal(rv.status, 'approved');
  assert.equal(rv.unchecked, 0);
  codecheck.checkListing = real;
  trust.setTrusted('801', false);
});

test('approving a listing whose codes were pulled meanwhile says so and announces nothing', async () => {
  const rid = trust.openReview('802', pid, 200);
  codes.add(pid, '802', 200, ['BBBBB-F0001-11111-22222-33333'], 'review', rid);
  trust.setReviewCount(rid, 1);
  db.prepare(`UPDATE codes SET status = 'removed' WHERE review_id = ?`).run(rid);
  const r = press(`vet:ok:${rid}`, '9', { member: admin });
  await vet.handle(r.i);
  assert.match(text(r.out.updates[0]), /nothing left to approve/);
});

test('a report on a code that was already replaced or refunded closes with no refund and no strike', async () => {
  clear();
  codes.add(pid, '802', 500, ['BBBBB-G0001-11111-22222-33333']);
  const o = orders.reserve('buyerG', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  const c = codes.forOrder(o.id)[0];
  db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(c.id);
  const strikes = suppliers.get('802').strikes || 0;
  const rep = trust.addReport({ orderId: o.id, codeN: 1, codeId: c.id, supplierId: '802', userId: 'buyerG', reason: 'used' });
  const r = press(`rep:refund:${rep}`, '9', { member: admin });
  await vet.handle(r.i);
  assert.equal(trust.report(rep).status, 'dismissed');
  assert.equal(suppliers.get('802').strikes || 0, strikes);
  assert.match(text(r.out.updates[0]), /already/);
});

test('a price change waits for codes in an open order, and applies if they come back', () => {
  clear();
  codes.add(pid, '801', 500, ['AAAAA-H0001-11111-22222-33333', 'AAAAA-H0002-11111-22222-33333']);
  const o = orders.reserve('buyerH', pid, 1, 'ltc', 30);
  assert.equal(codes.reprice('801', pid, 800), 1);
  assert.equal(codes.forOrder(o.id)[0].price_cents, 500, 'the buyer keeps the price they saw');
  orders.release(o.id, 'expired');
  assert.equal(codes.find('AAAAA-H0001-11111-22222-33333').price_cents, 800);
});

test('a text block over 4000 characters is cut instead of throwing', () => {
  const p = new Card().text('x'.repeat(5000)).payload();
  assert.ok(text(p).length < 4200);
});

test('a payout to a wallet the chain says is invalid can still be rejected and refunded', async () => {
  wallet._test.setFetch(async (url) => (url.includes('etherscan') ? json({ status: '0', message: 'NOTOK', result: 'Error! Invalid address format' }) : json({})));
  db.prepare(`UPDATE suppliers SET balance_cents = 1100 WHERE user_id = '802'`).run();
  const id = suppliers.requestPayout('802', 1100, 'usdt', '0xtypo');
  suppliers.approvePayout(id, '11000000', '9');
  await sup.handle(press(`sup:reject:${id}`, '9', { member: admin }).i);
  assert.equal(suppliers.payout(id).status, 'rejected');
  assert.equal(suppliers.get('802').balance_cents, 0, 'manual mode holds refund until confirmed');
  await sup.handle(press(`sup:refund:${id}`, '9', { member: admin }).i);
  assert.equal(suppliers.get('802').balance_cents, 1100, 'money back in their balance after manual refund');
});

test("Open order on another cape's picker shows that cape fresh, not stuck in a loop", async () => {
  clear();
  codes.add(pid, 'house', 400, ['HOUSE-J0001-11111-22222-33333']);
  const [, pid2] = products.all().map((p) => p.id);
  const pick2 = press(`shop:coin:${pid2}`, 'buyerJ'); pick2.i.values = ['ltc'];
  await shop.handle(pick2.i);
  const go = press(`shop:go:${pid}`, 'buyerJ');
  await shop.handle(go.i);
  const shown = text(go.out.updates[0]);
  assert.doesNotMatch(shown, /Your order/, 'no summary carried over from the other cape');
  const again = press(`shop:go:${pid}`, 'buyerJ');
  await shop.handle(again.i);
  assert.match(text(again.out.replies[0]), /Something went wrong/, 'nothing picked yet for this cape: no loop');
});

test('a buyer whose last order is waiting on staff is told so, not "setting up"', async () => {
  clear();
  codes.add(pid, 'house', 400, ['HOUSE-K0001-11111-22222-33333', 'HOUSE-K0002-11111-22222-33333']);
  const o = orders.reserve('buyerK', pid, 1, 'ltc', 30);
  orders.update(o.id, { channel_id: 'gone-ticket', pay_seen_at: Date.now() });
  const goneClient = { ...client, channels: { fetch: async () => { const e = new Error('Unknown Channel'); e.code = 10003; throw e; } } };
  const open = await shop.liveOpenOrder(goneClient, 'buyerK');
  assert.ok(open?.held);
});

test('a desk redraws when a buyer\'s order takes or returns its codes, and Pull explains codes held in an order', async () => {
  clear();
  setting.set('suppanel.802', 'desk802:panel802');
  const edits = [];
  const deskClient = { ...client, channels: { fetch: async (id) => ({ id, send: async () => ({}), messages: { fetch: async (mid) => ({ id: mid, edit: async (p) => edits.push(text(p)) }) } }) } };
  codes.add(pid, '802', 700, ['BBBBB-Q0001-11111-22222-33333']);
  await sup.refreshChangedPanels(deskClient);
  const before = edits.length;
  await sup.refreshChangedPanels(deskClient);
  assert.equal(edits.length, before, 'nothing changed, nothing redrawn');
  const o = orders.reserve('buyerQ', pid, 1, 'ltc', 30);
  await sup.refreshChangedPanels(deskClient);
  assert.equal(edits.length, before + 1);
  assert.match(edits.at(-1), /On the shelf\*\* 0 codes.*In a buyer's open order\*\* 1/s);
  assert.doesNotMatch(edits.at(-1), /"custom_id":"sup:p:pull:802","disabled":true/, 'Pull stays usable to explain');
  const pull = press('sup:p:pull:802', '802');
  await sup.handle(pull.i);
  assert.match(text(pull.out.replies[0]), /in a buyer's open order right now/);
  orders.release(o.id, 'expired');
  await sup.refreshChangedPanels(deskClient);
  assert.match(edits.at(-1), /On the shelf\*\* 1 codes/, 'back on the shelf: the desk says so');
});

test('the hourly bump moves a desk to the bottom only when something was sent after it', async () => {
  clear();
  const { suppliers } = require('../src/db');
  const log = [{ id: 'm1' }];
  const sent = [];
  let onSend = () => {};
  let down = false;
  const drop = (id) => { const at = log.findIndex((m) => m.id === id); if (at < 0) throw Object.assign(new Error('Unknown Message'), { code: 10008 }); log.splice(at, 1); };
  const ch = {
    send: async (p) => { const m = { id: `new${sent.length + 1}`, delete: async () => drop(m.id) }; sent.push(p); log.push(m); onSend(); return m; },
    messages: { fetch: async () => { if (down) throw new Error('Discord is down'); return { first: () => log.at(-1) }; }, delete: async (id) => drop(id) },
  };
  const c = { ...client, channels: { fetch: async (id) => { if (id !== 'desk803') throw Object.assign(new Error('Unknown Channel'), { code: 10003 }); return ch; } } };
  suppliers.setStatus('803', 'approved');
  setting.set('suppanel.802', 'gone:gone'); // another supplier's deleted channel must not stop the run
  setting.set('suppanel.803', 'desk803:m1');
  const ids = () => log.map((m) => m.id);

  await sup.bumpPanels(c);
  assert.deepEqual([sent.length, ids()], [0, ['m1']], 'already the newest: left alone');

  log.push({ id: 'chat' });
  await sup.bumpPanels(c);
  assert.deepEqual(ids(), ['chat', 'new1'], 'posted at the bottom, old one removed');
  assert.equal(setting.get('suppanel.803'), 'desk803:new1');
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  assert.ok(sent[0].flags & 4096, 'silent');
  await sup.bumpPanels(c);
  assert.equal(sent.length, 1, 'the new one counts as the newest');

  log.push({ id: 'chat2' });
  down = true;
  await sup.bumpPanels(c);
  assert.equal(sent.length, 1, 'could not read the channel: nothing posted');
  down = false;

  onSend = () => setting.set('suppanel.803', null);
  await sup.bumpPanels(c);
  assert.ok(!setting.get('suppanel.803'), 'a ticket closed mid-bump stays closed');
  assert.ok(!ids().includes('new2'), 'and the late desk is taken back');
  onSend = () => {};

  log.splice(log.findIndex((m) => m.id === 'new1'), 1);
  setting.set('suppanel.803', 'desk803:new1');
  await sup.bumpPanels(c);
  assert.equal(setting.get('suppanel.803'), 'desk803:new3', 'a desk someone deleted comes back');
});

test('the payment connection pool rebuilds itself after a host stops answering three times', async () => {
  const http = require('node:http');
  const net = require('../src/net');
  const server = http.createServer(() => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const before = net._test.rebuilds();
  for (let i = 0; i < 3; i++) await net.httpFetch(url, { signal: AbortSignal.timeout(100) }).catch(() => {});
  assert.equal(net._test.rebuilds(), before + 1);
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

test('close', async () => {
  await new Promise((res) => setTimeout(res, 3500));
  db.close();
});
