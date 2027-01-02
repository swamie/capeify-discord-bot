const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-e2e-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
const SHOP_ETH = '0x5h0p000000000000000000000000000000000001';
process.env.ETH_ADDRESS = SHOP_ETH;
delete process.env.STORE_PORT;

const { products, codes, orders, suppliers, trust, sales, setting, funds, db } = require('../src/db');
const config = require('../config.json');
const wallet = require('../src/payments/wallet');
const codecheck = require('../src/codecheck');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const stats = require('../src/features/stats');
const guild = require('../src/guild');

const USDT = config.coins.find((c) => c.id === 'usdt');
const STEP = 10n ** BigInt(USDT.decimals - USDT.showDecimals);
const [pid] = products.all().map((p) => p.id);
const A = '601';
const B = '602';
const BUYER = '777';
const SUP_ETH = '0x5up0000000000000000000000000000000000601';

for (const [u, desk] of [[A, 'deskA'], [B, 'deskB']]) {
  suppliers.setStatus(u, 'approved');
  setting.set(`supch.${u}`, desk);
  setting.set(`suprules.${u}`, Date.now());
}
guild.set('logSuppliers', 'suplog');
guild.set('logOrders', 'ordlog');
guild.set('logActions', 'actlog');
guild.set('staffLog', 'stafflog');

const bad = new Set();
codecheck.checkListing = async (_pid, raw) => ({ good: raw.filter((c) => !bad.has(c)), bad: raw.filter((c) => bad.has(c)).map((c) => ({ code: c, why: 'used' })), unknown: [] });
codecheck.checkOrder = async (orderId) => {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved' ORDER BY price_cents, id`).all(orderId);
  const out = { good: [], bad: [], unknown: [] };
  for (const row of rows) (bad.has(codes.reveal(row)) ? out.bad.push({ row, why: 'live', detail: 'already redeemed' }) : out.good.push(row));
  return out;
};

const transfers = [];
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
const fakeChain = async (url) => {
  if (url.includes('etherscan')) {
    const q = new URL(url).searchParams;
    const rows = transfers.filter((r) => r.to.toLowerCase() === q.get('address').toLowerCase());
    return json({ status: rows.length ? '1' : '0', result: rows.map((r) => ({ isError: '0', confirmations: '20', ...r, value: String(r.value) })) });
  }
  if (url.includes('coingecko')) return json({ ethereum: { usd: 3000 }, litecoin: { usd: 80 }, bitcoin: { usd: 100000 }, solana: { usd: 100 } });
  throw new Error(`unexpected fetch ${url}`);
};
wallet._test.setFetch(fakeChain);
let txn = 0;
const pay = (to, value) => { transfers.push({ to, value, hash: `0xtx${++txn}`, timeStamp: String(Math.floor(Date.now() / 1000)) }); wallet._test.setFetch(fakeChain); };

const text = (payload) => JSON.stringify(payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));
function fakeClient() {
  const sent = [];
  const dms = [];
  const edits = [];
  const ch = (id) => ({
    id, send: async (payload) => { sent.push({ ch: id, payload }); return { id: `m${sent.length}`, channelId: id }; },
    messages: { fetch: async (mid) => ({ id: mid, edit: async (p) => edits.push({ ch: id, mid, payload: p }) }) },
  });
  return {
    sent, dms, edits,
    in: (id) => sent.filter((m) => m.ch === id).map((m) => text(m.payload)),
    dmsTo: (id) => dms.filter((m) => m.to === id).map((m) => text(m.payload)),
    channels: { fetch: async (id) => ch(id) },
    users: { fetch: async (id) => ({ id, send: async (payload) => { dms.push({ to: id, payload }); return {}; } }) },
  };
}
const client = fakeClient();
require('../src/guild').PAYERS.add('9'); // the test payer
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const member = { permissions: { has: () => false }, roles: { cache: new Map() } };
function press(customId, user, opts = {}) {
  const out = { replies: [], modals: [], updates: [], follow: [] };
  const i = {
    customId, user: { id: user, username: `u${user}` }, member: opts.member || member, client, channelId: 'c', message: { id: opts.msg || 'm' },
    channel: { id: 'c', send: async () => ({}) }, values: opts.values || [], fields: opts.fields, options: opts.options,
    reply: async (p) => { i.replied = true; out.replies.push(p); }, showModal: async (m) => out.modals.push(m), update: async (p) => out.updates.push(p),
    deferUpdate: async () => { i.deferred = true; }, deferReply: async () => { i.deferred = true; },
    editReply: async (p) => out.updates.push(p), followUp: async (p) => out.follow.push(p),
  };
  return { i, out };
}
const modal = (vals, selects = {}) => ({ getTextInputValue: (k) => vals[k] ?? '', getStringSelectValues: (k) => selects[k] || [] });
const settle = () => new Promise((r) => setTimeout(r, 30));

async function openOrder(buyer, qty) {
  const o = orders.reserve(buyer, pid, qty, 'usdt', 30);
  assert.ok(o, 'stock to reserve');
  const p = await wallet.create(o, USDT);
  orders.update(o.id, { provider: 'wallet', payment_id: p.paymentId, pay_address: p.address, pay_amount: p.amount, channel_id: `ticket${o.id}`, message_id: 'card' });
  return { o: orders.get(o.id), want: BigInt(p.paymentId.split(':')[2]) };
}

const A_CODES = ['AAAAA-00001-11111-22222-33333', 'AAAAA-00002-11111-22222-33333', 'AAAAA-00003-11111-22222-33333'];

test('the whole lifecycle: list, review, buy, deliver, hold, cash out, pay, report', async () => {
  codes.add(pid, B, 1200, ['BBBBB-00001-11111-22222-33333', 'BBBBB-00002-11111-22222-33333']);

  const add = press('sup:addmodal:me', A, { fields: modal({ price: '10', codes: A_CODES.join('\n') }, { product: [String(pid)] }) });
  await sup.handle(add.i);
  const check = text(add.out.replies[0]);
  assert.match(check, /Your price: \*\*\$10\.00\*\*/);
  assert.match(check, /Capeify fee \(paid by the buyer, 7\.5%, at least \$0\.50 per order\): \*\*\$0\.75\*\*/);
  assert.match(check, /Buyer pays: \*\*\$10\.75\*\*/);
  assert.match(check, /You get per sale: \*\*\$9\.00\*\* \(after our 10% supplier fee\)/);
  assert.match(check, /cheapest on the market \(next cheapest: \$12\.90\)/);
  assert.equal(supCount(A, 'review'), 0, 'not listed yet');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM reviews WHERE supplier_id = ?`).get(A).n, 0, 'no staff review opened by the check');
  const go = press(`sup:list:go:${A}`, A);
  await sup.handle(go.i);
  assert.match(text(go.out.updates[0]), /Checking your \*\*3\*\* codes with Microsoft.*hold on/s, 'says straight away that it is checking');
  assert.match(text(go.out.updates.at(-1)), /staff check/);
  const again = press(`sup:list:go:${A}`, A);
  await sup.handle(again.i);
  assert.match(text(again.out.updates[0] || again.out.replies[0]), /timed out|Press \*\*Add codes\*\* again/, 'after it finished, the old button says so');
  assert.equal(supCount(A, 'review'), 3);
  const rid = db.prepare(`SELECT id FROM reviews WHERE supplier_id = ? AND status = 'open'`).get(A).id;

  await vet.handle(press(`vet:ok:${rid}`, '9', { member: admin }).i);
  await settle();
  assert.equal(supCount(A, 'available'), 3);
  assert.match(client.in('deskA').join(), /approved your listing/);
  assert.match(client.in('deskB').join(), /<@602>.*under your/);

  const { o, want } = await openOrder(BUYER, 2);
  assert.equal(o.total_cents, 2000 + Math.max(50, Math.round(2000 * 0.075)));
  pay(SHOP_ETH, want);
  await shop.pollPayments(client);

  const done = orders.get(o.id);
  assert.equal(done.status, 'delivered');
  assert.equal(codes.forOrder(o.id).filter((c) => c.status === 'sold').length, 2);
  assert.match(client.dmsTo(BUYER).join(), /AAAAA-00001/);
  const soldPings = client.in('deskA').filter((m) => m.includes('just sold'));
  assert.equal(soldPings.length, 1, 'one ping for the order, not one per code');
  assert.match(soldPings[0], new RegExp(`\\*\\*2\\*\\* of your .* just sold for \\*\\*\\$20\\*\\* in total \\(order #${o.id}\\)\\. Your \\*\\*\\$18\\*\\*`));
  assert.match(client.in('ordlog').join(), new RegExp(`Delivered order #${o.id}`));
  assert.equal(sales.stats(0).codes.n, 2);

  db.prepare('UPDATE ledger SET release_at = 0 WHERE supplier_id = ?').run(A);
  suppliers.releaseMatured();
  assert.equal(suppliers.get(A).balance_cents, 1800);

  const cash = press('x', A, { options: { getSubcommand: () => 'payout', getString: (k) => (k === 'coin' ? 'usdt' : SUP_ETH) } });
  await sup.command(cash.i);
  const cashCheck = text(cash.out.replies[0]);
  assert.match(cashCheck, /Cash out \$18\.00/);
  assert.match(cashCheck, /sold\. Capeify keeps \$2\.00 \(10%\)\. You receive \*\*\$18\.00\*\*/);
  assert.equal(suppliers.get(A).balance_cents, 1800, 'nothing moves until they confirm');
  const confirm = press(cashCheck.match(new RegExp(`sup:co:go:${A}:[0-9a-f]+`))[0], A);
  await sup.handle(confirm.i);
  assert.match(text(confirm.out.updates[0]), /Payout request for \*\*\$18/);
  assert.equal(suppliers.get(A).balance_cents, 0);
  const po = db.prepare('SELECT * FROM payouts WHERE supplier_id = ?').get(A);
  assert.ok(po.msg, 'the staff card location is saved');

  const ok = press(`sup:payok:${po.id}`, '9', { member: admin });
  await sup.handle(ok.i);
  const approved = suppliers.payout(po.id);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.coin_units, '18000000');
  assert.match(client.in('deskA').join(), /approved your payout/i);

  pay(SUP_ETH, 18000000n);
  await sup.watchPayouts(client);
  const paid = suppliers.payout(po.id);
  assert.equal(paid.status, 'paid');
  assert.ok(paid.tx);
  assert.match(client.in('deskA').join(), /payout #\d+ for \$18 was sent/);

  const code1 = codes.forOrder(o.id)[0];
  const repId = trust.addReport({ orderId: o.id, codeN: 1, codeId: code1.id, supplierId: A, userId: BUYER, reason: 'used' });
  funds.holdOrder(o.id);
  const r1 = press(`rep:refund:${repId}`, '9', { member: admin });
  const r2 = press(`rep:refund:${repId}`, '9', { member: admin });
  await Promise.all([vet.handle(r1.i), vet.handle(r2.i)]);
  assert.equal(trust.report(repId).status, 'refunded');
  assert.equal(suppliers.get(A).strikes, 1, 'one strike, not two');
  assert.equal(client.in('actlog').filter((m) => /Refund <@777>/.test(m)).length, 1);
  assert.match(text(r2.out.follow[0]), /Already handled/);
  assert.equal(suppliers.get(A).balance_cents, -900);
  assert.equal(sales.stats(0).bad.n, 1);

  const s = stats._test.summaryText(sales.stats(0), 'test');
  assert.match(s, /Bad codes\*\* 1/);
  assert.match(s, /paid out to suppliers\*\* \$18/);
});

function supCount(u, status) {
  return db.prepare('SELECT COUNT(*) n FROM codes WHERE supplier_id = ? AND status = ?').get(u, status).n;
}

test('a payment a hair over the amount still matches, a wrong one alerts staff once', async () => {
  codes.add(pid, 'house', 500, ['HOUSE-00001-11111-22222-33333', 'HOUSE-00002-11111-22222-33333']);
  const { o, want } = await openOrder('buyer2', 1);
  pay(SHOP_ETH, want + STEP - 1n);
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'delivered');

  const two = await openOrder('buyer3', 1);
  pay(SHOP_ETH, two.want - 3000n);
  await shop.pollPayments(client);
  assert.equal(orders.get(two.o.id).status, 'pending');
  transfers[transfers.length - 1].timeStamp = String(Math.floor(Date.now() / 1000) - 300);
  wallet._test.setFetch(fakeChain);
  const strays = await wallet._test.strays();
  assert.equal(strays.length, 1);
  assert.equal(strays[0].closest.id, two.o.id);
  assert.equal((await wallet._test.strays()).length, 1, 'kept until staff have been told');
  wallet.markStray(strays[0].key);
  assert.equal((await wallet._test.strays()).length, 0, 'told once');
  orders.release(two.o.id, 'cancelled');
});

test('paying after cancelling still delivers, and the tag is not handed to the next order', async () => {
  codes.add(pid, 'house', 500, ['HOUSE-00003-11111-22222-33333', 'HOUSE-00004-11111-22222-33333']);
  const { o, want } = await openOrder('buyer4', 1);
  orders.release(o.id, 'cancelled');
  const next = await openOrder('buyer5', 1);
  assert.notEqual(next.want, want, 'a new order never reuses a cancelled order amount');
  pay(SHOP_ETH, want);
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'delivered');
  assert.equal(orders.get(next.o.id).status, 'pending', 'the other order was not paid by it');
  assert.match(client.in('actlog').join(), new RegExp(`Order #${o.id} was cancelled, then a payment showed up`));
  orders.release(next.o.id, 'cancelled');
});

test('a code that fails after payment with no stock left: held once, not spammed, filled when stock comes', async () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['HOUSE-00005-11111-22222-33333']);
  const { o, want } = await openOrder('buyer6', 1);
  bad.add('HOUSE-00005-11111-22222-33333');
  pay(SHOP_ETH, want);
  const before = client.in('actlog').length;
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'pending');
  assert.equal(orders.get(o.id).last_status, 'check_hold');
  assert.equal(client.in('actlog').length - before, 1, 'one hold note, no repeats');
  codes.add(pid, 'house', 500, ['HOUSE-00006-11111-22222-33333']);
  wallet._test.setFetch(fakeChain);
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'pending', 'a held order is retried every 10 minutes, not on every poll');
  shop._test.holdRetry.clear();
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'delivered');
});

test('a late payment never hands out codes worth more than the buyer paid', async () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['HOUSE-00007-11111-22222-33333']);
  const { o } = await openOrder('buyer7', 1);
  orders.release(o.id, 'expired');
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, B, 5000, ['BBBBB-00009-11111-22222-33333']);
  assert.equal(orders.rereserve(o.id), false);
  codes.add(pid, B, 500, ['BBBBB-00010-11111-22222-33333']);
  assert.equal(orders.rereserve(o.id), true);
  orders.release(o.id, 'cancelled');
});

test('staff Force during a slow check: the check result is ignored once the order is delivered', async () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['HOUSE-00011-11111-22222-33333', 'HOUSE-00012-11111-22222-33333']);
  const o = orders.reserve('buyer8', pid, 1, 'usdt', 30);
  const row = codes.forOrder(o.id)[0];
  orders.fulfill(o.id);
  assert.deepEqual(orders.swapBad(o.id, row.id, false), { stale: true });
  assert.equal(codes.forOrder(o.id)[0].status, 'sold', 'the delivered code is untouched');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM codes WHERE status = 'reserved' AND order_id = ?`).get(o.id).n, 0, 'no stray code reserved');
});

test('dust does not count as part paid', async () => {
  const fetchLtc = (funded) => wallet._test.setFetch(async (url) => json(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : { chain_stats: { funded_txo_sum: funded }, mempool_stats: { funded_txo_sum: 0 } }));
  const order = { payment_id: 'ltc:0:1000000', pay_address: 'ltc1qtest' };
  fetchLtc(500);
  assert.equal(await wallet.check({ ...order, coin: 'ltc' }), 'waiting');
  fetchLtc(400000);
  assert.equal(await wallet.check({ ...order, coin: 'ltc', payment_id: 'ltc:0:1000001' }), 'partial');
  wallet._test.setFetch(fakeChain);
});

test('codes in an open order of a banned supplier come off sale when the order ends', async () => {
  suppliers.setStatus('603', 'approved');
  codes.add(pid, '603', 100, ['CCCCC-00001-11111-22222-33333']);
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available' AND supplier_id != '603'`).run();
  const o = orders.reserve('buyer9', pid, 1, 'ltc', 30);
  trust.ban('603');
  orders.release(o.id, 'expired');
  assert.equal(codes.find('CCCCC-00001-11111-22222-33333').status, 'removed');
});

test('settling one report keeps the other reported code frozen', async () => {
  const config = require('../config.json');
  const was = [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours];
  [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = [12, 24];
  try {
    suppliers.setStatus('604', 'approved');
    codes.add(pid, '604', 1000, ['DDDDD-00001-11111-22222-33333', 'DDDDD-00002-11111-22222-33333']);
    db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available' AND supplier_id != '604'`).run();
    const o = orders.reserve('buyer10', pid, 2, 'ltc', 30);
    orders.fulfill(o.id);
    const [c1, c2] = codes.forOrder(o.id);
    const r1 = trust.addReport({ orderId: o.id, codeN: 1, codeId: c1.id, supplierId: '604', userId: 'buyer10', reason: 'used' });
    trust.addReport({ orderId: o.id, codeN: 2, codeId: c2.id, supplierId: '604', userId: 'buyer10', reason: 'used' });
    funds.holdOrder(o.id);
    await vet.handle(press(`rep:dismiss:${r1}`, '9', { member: admin }).i);
    const states = Object.fromEntries(db.prepare('SELECT code_id, state FROM ledger WHERE order_id = ?').all(o.id).map((l) => [l.code_id, l.state]));
    assert.equal(states[c1.id], 'held');
    assert.equal(states[c2.id], 'frozen');
  } finally {
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = was;
  }
});

// Found by verify/payments (RightOrder): a delivered order's amount was free again at once.
test('a second payment for a just-delivered order does not complete the next order', async () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['VRFY1-00001-11111-22222-33333', 'VRFY1-00002-11111-22222-33333']);
  const one = await openOrder('buyer21', 1);
  pay(SHOP_ETH, one.want);
  await shop.pollPayments(client);
  assert.equal(orders.get(one.o.id).status, 'delivered');
  const two = await openOrder('buyer22', 1);
  assert.notEqual(two.want, one.want, 'the delivered order keeps its amount for a day');
  pay(SHOP_ETH, one.want);
  await shop.pollPayments(client);
  assert.equal(orders.get(two.o.id).status, 'pending');
  orders.release(two.o.id, 'cancelled');
});

// Found by verify/payments (LateNeverDropped): with no order of the coin from the last day, strays() never looked.
test('a payment for an old order still reaches staff when no recent order of that coin is open', async () => {
  db.prepare(`UPDATE orders SET created_at = created_at - 2 * 86400000 WHERE coin = 'usdt'`).run();
  pay(SHOP_ETH, 123456789n);
  const late = transfers[transfers.length - 1];
  late.timeStamp = String(Math.floor(Date.now() / 1000) - 300);
  wallet._test.setFetch(fakeChain);
  assert.ok((await wallet._test.strays()).some((x) => x.tx === late.hash && x.coin.id === 'usdt'));
});

// Found by verify/restart (PaidGetsCodes): sold, but the DM and the ticket note never reached the buyer.
test('/order deliver on a delivered order sends the same codes to the buyer again', async () => {
  const commands = require('../src/commands');
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['VRFY2-00001-11111-22222-33333']);
  const o = orders.reserve('buyer23', pid, 1, 'usdt', 30);
  orders.update(o.id, { channel_id: `ticket${o.id}` });
  orders.fulfill(o.id);
  const before = client.dmsTo('buyer23').length;
  const opts = { getSubcommand: () => 'deliver', getInteger: (k) => (k === 'id' ? o.id : null), getBoolean: () => null, getUser: () => null };
  const { i, out } = press('', '9', { member: admin, options: opts });
  i.commandName = 'order';
  await commands.run(i);
  const dms = client.dmsTo('buyer23');
  assert.equal(dms.length, before + 1);
  assert.match(dms.at(-1), /VRFY2-00001/);
  assert.ok(client.in(`ticket${o.id}`).some((m) => m.includes(`order:reveal:${o.id}`)), 'Reveal button in the ticket');
  assert.doesNotMatch(JSON.stringify(out), /VRFY2-00001/, 'staff never see the code');
  assert.equal(orders.get(o.id).status, 'delivered');
  assert.equal(codes.forOrder(o.id).filter((c) => c.status === 'sold').length, 1, 'no second code sold');
});

test('only the two payers can approve, mark paid, reject or refund, even as an admin', async () => {
  db.prepare('UPDATE suppliers SET balance_cents = 1500 WHERE user_id = ?').run(B);
  const pid = suppliers.requestPayout(B, 1500, 'usdt', '0x5up0000000000000000000000000000000000603');
  for (const act of ['payok', 'paid', 'reject']) {
    const r = press(`sup:${act}:${pid}`, '8', { member: admin });
    await sup.handle(r.i);
    assert.match(text(r.out.replies[0]), /payout owners/, `${act} refused`);
  }
  assert.equal(suppliers.payout(pid).status, 'requested');
  assert.equal(suppliers.get(B).balance_cents, 0, 'still held for the payout');
  for (const act of ['refund', 'replace']) {
    const r = press(`rep:${act}:1`, '8', { member: admin });
    await vet.handle(r.i);
    assert.match(text(r.out.replies[0]), /payout owners/, `${act} refused`);
  }
  const ok = press(`sup:reject:${pid}`, '9', { member: admin });
  await sup.handle(ok.i);
  assert.equal(suppliers.payout(pid).status, 'rejected');
});

test('reject is refused once the payout is already on its way', async () => {
  db.prepare('UPDATE suppliers SET balance_cents = 2000 WHERE user_id = ?').run(B);
  const pidOut = suppliers.requestPayout(B, 2000, 'usdt', '0x5up0000000000000000000000000000000000602');
  await sup.handle(press(`sup:payok:${pidOut}`, '9', { member: admin }).i);
  pay('0x5up0000000000000000000000000000000000602', 20000000n);
  const rej = press(`sup:reject:${pidOut}`, '9', { member: admin });
  await sup.handle(rej.i);
  assert.match(text(rej.out.follow[0]), /already on its way/);
  assert.equal(suppliers.payout(pidOut).status, 'approved');
  assert.equal(suppliers.get(B).balance_cents, 0, 'not handed back');
  await new Promise((res) => setTimeout(res, 3500));
  db.close();
});
