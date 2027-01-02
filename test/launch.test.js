// Regression tests for the launch check of December 2026: money, payments, delivery and tickets.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-launch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
process.env.ETH_ADDRESS = '0x5h0p000000000000000000000000000000000003';
process.env.SOL_ADDRESS = 'ShopSolAddress';
delete process.env.STORE_PORT;

const config = require('../config.json');
const { products, codes, orders, suppliers, trust, setting, funds, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const payouts = require('../src/payments/payouts');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const commands = require('../src/commands');

const PAYER = '9';
const MOD = '8'; // an admin who isn't a payout owner
guild.PAYERS.clear();
guild.PAYERS.add(PAYER);
for (const [k, v] of Object.entries({ staffLog: 'stafflog', logActions: 'actlog', logOrders: 'ordlog', logSuppliers: 'suplog', staffRole: 'staff' })) guild.set(k, v);
codecheck.checkOrder = async () => ({ good: [], bad: [], unknown: [] });

const [pid] = products.all().map((p) => p.id);
const HOUR = 3600000;
const nowS = () => Math.floor(Date.now() / 1000);
const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };

/** Discord with switches: gone = channels that don't exist, closed = users with DMs off, history = messages per channel. */
function fakeClient() {
  const c = { sent: [], dms: [], edits: [], deleted: [], gone: new Set(), closed: new Set(), history: {}, down: new Set() };
  c.channels = { fetch: async (id) => {
    if (c.gone.has(id)) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
    return {
      id,
      send: async (p) => { if (c.down.has(id)) throw new Error('500'); c.sent.push({ ch: id, text: text(p), payload: p }); return { id: `m${c.sent.length}`, channelId: id }; },
      delete: async () => { c.deleted.push(id); c.gone.add(id); },
      messages: { fetch: async (q) => (typeof q === 'object' ? new Map((c.history[id] || [{ author: { bot: true } }]).map((m, i) => [i, m])) : { id: q, edit: async (p) => c.edits.push({ ch: id, text: text(p) }) }) },
    };
  } };
  c.users = { fetch: async (id) => ({ id, send: async (p) => { if (c.closed.has(id)) throw new Error('DMs closed'); c.dms.push({ to: id, text: text(p) }); return {}; } }) };
  c.in = (id) => c.sent.filter((m) => m.ch === id).map((m) => m.text).join('\n');
  c.dmsTo = (id) => c.dms.filter((m) => m.to === id).map((m) => m.text).join('\n');
  return c;
}

function act(client, user, extra = {}) {
  const said = [];
  const i = {
    user: { id: user, username: `u${user}` }, member: admin, client, channelId: 'c', message: { id: 'm' }, channel: { id: 'c', send: async () => ({}) }, said,
    reply: async (p) => said.push(text(p)), update: async (p) => said.push(text(p)), followUp: async (p) => said.push(text(p)), editReply: async (p) => said.push(text(p)),
    deferUpdate: async () => { if (i.deferred || i.replied) throw new Error('InteractionAlreadyReplied'); i.deferred = true; },
    deferReply: async () => { if (i.deferred || i.replied) throw new Error('InteractionAlreadyReplied'); i.deferred = true; }, ...extra,
  };
  return i;
}
const press = (client, customId, user) => act(client, user, { customId });
function command(client, commandName, sub, user, o = {}) {
  return act(client, user, { commandName, options: { getSubcommand: () => sub, getString: (k) => o[k] ?? null, getInteger: (k) => o[k] ?? null, getBoolean: (k) => o[k] ?? null, getUser: (k) => (o[k] ? { id: o[k], username: 'x' } : null) } });
}

let n = 0;
const code = () => `LNCH-${String(++n).padStart(5, '0')}-11111-22222-33333`;
const clearShelf = () => db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
const supplier = (id, status = 'approved') => { suppliers.setStatus(id, status); setting.set(`supch.${id}`, `desk${id}`); setting.set(`suprules.${id}`, Date.now()); };
/** A delivered order of one code from this supplier, with the money already in their balance. */
function soldBy(id, buyer, cents = 2000) {
  clearShelf();
  codes.add(pid, id, cents, [code()]);
  const o = orders.reserve(buyer, pid, 1, 'ltc', 30);
  orders.update(o.id, { channel_id: `t${o.id}` });
  orders.fulfill(o.id);
  orders.markTold(o.id);
  db.prepare('UPDATE ledger SET release_at = 0 WHERE order_id = ?').run(o.id);
  suppliers.releaseMatured();
  return { o: orders.get(o.id), c: codes.forOrder(o.id)[0] };
}
const report = (o, c, supplierId) => trust.addReport({ orderId: o.id, codeN: 1, codeId: c.id, supplierId, userId: o.user_id, reason: 'invalid', note: 'x' });
const ltc = config.coins.find((c) => c.id === 'ltc');
const addOrder = (f) => {
  const o = { user_id: `w${++n}`, product_id: pid, quantity: 1, total_cents: 500, coin: 'eth', created_at: Date.now(), expires_at: Date.now() + 1e6, status: 'pending', provider: 'wallet', payment_id: null, ...f };
  const k = Object.keys(o);
  return orders.get(db.prepare(`INSERT INTO orders (${k}) VALUES (${k.map(() => '?')})`).run(...Object.values(o)).lastInsertRowid);
};

// ---------- 1. reported suppliers can't cash out ----------
test('a supplier with an open report cannot ask for a payout, and can once it is settled', async () => {
  supplier('101');
  const client = fakeClient();
  const { o, c } = soldBy('101', 'b1');
  assert.equal(suppliers.get('101').balance_cents, 1800);
  const id = report(o, c, '101');
  assert.match(await sup.payout(client, '101', ltc, 'ltc1qx'), /staff are still checking/);
  assert.equal(suppliers.get('101').balance_cents, 1800, 'nothing was taken');
  await vet.decideReport(press(client, 'x', PAYER), 'dismiss', id);
  assert.match(await sup.payout(client, '101', ltc, 'ltc1qx'), /Payout request for/);
});

test('a report that arrives after the payout request blocks approving it, and both payout owners are warned', async () => {
  supplier('102');
  const client = fakeClient();
  const { o, c } = soldBy('102', 'b2');
  await sup.payout(client, '102', ltc, 'ltc1qx');
  const pay = db.prepare(`SELECT * FROM payouts WHERE supplier_id = '102'`).get();
  const fields = { getStringSelectValues: (k) => [k === 'code' ? String(c.id) : 'invalid'], getTextInputValue: () => 'does not work' };
  await vet.submitReport(act(client, 'b2', { fields }), o.id);
  assert.match(client.in('actlog'), /Payout #\d+ \(\$18\): Don't send this yet/);
  assert.match(client.edits.at(-1).text, /Don't send this yet/, 'the payout card says so too');
  for (const b of ['payok', 'paid']) {
    const i = press(client, `sup:${b}:${pay.id}`, PAYER);
    await sup.handle(i);
    assert.match(i.said[0], /report on <@102> is still open/);
  }
  assert.equal(suppliers.payout(pay.id).status, 'requested');

  await vet.decideReport(press(client, 'x', PAYER), 'refund', db.prepare(`SELECT id FROM reports WHERE order_id = ?`).get(o.id).id);
  assert.equal(suppliers.get('102').balance_cents, -1800);
  const i = press(client, `sup:payok:${pay.id}`, PAYER);
  await sup.handle(i);
  assert.match(i.said[0], /owes \$18/, 'still refused: the balance is below zero');
  await sup.handle(press(client, `sup:reject:${pay.id}`, PAYER));
  assert.equal(suppliers.get('102').balance_cents, 0);
});

test('a report that arrives while the payout price is being fetched still blocks it', async () => {
  supplier('103');
  const client = fakeClient();
  const { o, c } = soldBy('103', 'b3');
  await sup.payout(client, '103', ltc, 'ltc1qx');
  const pay = db.prepare(`SELECT * FROM payouts WHERE supplier_id = '103'`).get();
  const real = payouts.quote;
  payouts.quote = async () => { report(o, c, '103'); return { units: '1', amount: '1', uri: 'x' }; };
  await sup.handle(press(client, `sup:payok:${pay.id}`, PAYER));
  payouts.quote = real;
  assert.equal(suppliers.payout(pay.id).status, 'requested');
});

// ---------- 2 and 7. /order replace and /codes forget ----------
test('/order replace is for payout owners only', async () => {
  supplier('104');
  const client = fakeClient();
  const { o, c } = soldBy('104', 'b4');
  codes.add(pid, 'house', 1500, [code()]);
  const i = command(client, 'order', 'replace', MOD, { id: o.id, code: 1 });
  await commands.run(i);
  assert.match(i.said[0], /Only the two payout owners/);
  assert.equal(codes.forOrder(o.id)[0].status, 'sold');
  await commands.run(command(client, 'order', 'replace', PAYER, { id: o.id, code: 1 }));
  assert.equal(db.prepare('SELECT status FROM codes WHERE id = ?').get(c.id).status, 'bad');
  assert.match(client.dmsTo('b4'), /LNCH-/);
});

test('/order replace with nothing to swap in tells the buyer and logs the refund owed', async () => {
  supplier('105');
  const client = fakeClient();
  const { o } = soldBy('105', 'b5');
  const i = command(client, 'order', 'replace', PAYER, { id: o.id, code: 1 });
  await commands.run(i);
  assert.match(i.said[0], /owed a refund of \$20/);
  assert.match(client.dmsTo('b5'), /Staff will refund \*\*\$20\*\*/);
  assert.match(client.in('actlog'), /Refund <@b5> \*\*\$20\*\*/);
});

test('a code that failed the check before the sale does not shift the numbers staff and buyers see', () => {
  clearShelf();
  codes.add(pid, 'house', 300, [code(), code()]);
  const o = orders.reserve('b6', pid, 1, 'ltc', 30);
  const failed = codes.forOrder(o.id)[0];
  orders.swapBad(o.id, failed.id, true);
  orders.fulfill(o.id);
  const list = shop.orderCodes(o.id);
  assert.equal(list.length, 1);
  assert.notEqual(list[0].id, failed.id, 'number 1 is the code the buyer got');
  assert.equal(shop.codeLines(o.id).length, 1);
});

test('/codes forget refuses a code a buyer was sold, good or replaced', async () => {
  supplier('106');
  const client = fakeClient();
  const { o, c } = soldBy('106', 'b7');
  const raw = codes.reveal(c);
  for (const status of ['sold', 'bad']) {
    db.prepare('UPDATE codes SET status = ? WHERE id = ?').run(status, c.id);
    const i = command(client, 'codes', 'forget', MOD, { code: raw });
    await commands.run(i);
    assert.match(i.said[0], new RegExp(`was sold on order #${o.id}`));
    assert.ok(codes.find(raw), `${status} code kept`);
  }
});

// ---------- 8. reports don't get stuck ----------
test('a Discord error on the button press leaves the report open', async () => {
  supplier('107');
  const client = fakeClient();
  const { o, c } = soldBy('107', 'b8');
  const id = report(o, c, '107');
  const i = press(client, 'x', PAYER);
  i.deferUpdate = async () => { throw new Error('Unknown interaction'); };
  await assert.rejects(vet.decideReport(i, 'refund', id));
  assert.equal(trust.report(id).status, 'open');
});

test('a report the bot was handling when it stopped is opened again, or closed with a note if the code was already taken back', async () => {
  supplier('108');
  const client = fakeClient();
  const one = soldBy('108', 'b9');
  const a = report(one.o, one.c, '108');
  trust.claimReport(a);
  const two = soldBy('108', 'b10');
  const b = report(two.o, two.c, '108');
  trust.claimReport(b);
  shop.replaceById(two.o.id, two.c.id);
  await vet.recoverReports(client);
  assert.equal(trust.report(a).status, 'open');
  assert.equal(trust.report(b).status, 'refunded');
  assert.match(client.in('actlog'), new RegExp(`Report #${a} .*open again`));
  assert.match(client.in('actlog'), new RegExp(`Report #${b} .*stopped halfway`));
});

// ---------- 11. trust ----------
test('suppliers become trusted only after the report window, and not with a report open', () => {
  supplier('109');
  const need = config.trust.trustedAfterSales;
  let last;
  for (let i = 0; i < need; i++) last = soldBy('109', `t${i}`);
  assert.equal(trust.cleanSales('109'), 0);
  assert.ok(!trust.promote().includes('109'), 'sold minutes ago');
  db.prepare(`UPDATE codes SET sold_at = ? WHERE supplier_id = '109' AND sold_at IS NOT NULL`).run(Date.now() - 25 * HOUR);
  const id = report(last.o, last.c, '109');
  assert.ok(!trust.promote().includes('109'), 'a report is open');
  trust.closeReport(id, 'dismissed');
  assert.ok(trust.promote().includes('109'));
});

// ---------- 12. removed suppliers ----------
test('/vet payout pays out a removed supplier, for payout owners only', async () => {
  supplier('110');
  const client = fakeClient();
  soldBy('110', 'b11', 500);
  const run = async (user, o = {}) => { const i = command(client, 'vet', 'payout', user, { supplier: '110', coin: 'ltc', address: 'ltc1qgone', ...o }); await commands.run(i); return i.said.at(-1); };
  assert.match(await run(PAYER), /still a supplier/);
  suppliers.setStatus('110', 'removed');
  assert.match(await run(MOD), /Only the two payout owners/);
  assert.match(await run(PAYER, { address: null }), /no saved LTC wallet/i);
  assert.match(await run(PAYER), /Payout request for \*\*\$4\.50/, 'the $10 minimum is for active suppliers');
  const p = db.prepare(`SELECT * FROM payouts WHERE supplier_id = '110'`).get();
  assert.deepEqual([p.amount_cents, p.address, p.status], [450, 'ltc1qgone', 'requested']);
  assert.equal(suppliers.get('110').balance_cents, 0, 'taken from the balance, so it cannot be paid twice');
  assert.match(await run(PAYER), /nothing to pay out/);
});

// ---------- 3. SOL ----------
const SOL = config.coins.find((c) => c.id === 'sol');
const solTx = (lamports) => ({ transaction: { message: { accountKeys: [{ pubkey: 'Buyer' }, { pubkey: 'ShopSolAddress' }] } }, meta: { preBalances: [9e9, 1000], postBalances: [1, 1000 + lamports] } });
/** txs: signature -> lamports, or a function that returns the RPC answer. */
function solChain(txs, seen = {}) {
  wallet._test.setFetch(async (url, opts) => {
    const { method, params } = JSON.parse(opts.body);
    if (method === 'getSignaturesForAddress') return json({ result: Object.keys(txs).map((signature) => ({ signature, blockTime: nowS() - (seen.age || 0), confirmationStatus: 'finalized' })) });
    seen.version = params[1].maxSupportedTransactionVersion;
    const v = txs[params[0]];
    return json(typeof v === 'function' ? v(params) : { result: solTx(v) });
  });
}
test('SOL: version 1 transactions are read, for orders and for payouts', async () => {
  const strict = (lamports) => (p) => (p[1].maxSupportedTransactionVersion >= 1 ? { result: solTx(lamports) } : { error: { code: -32015, message: 'Transaction version (1) is not supported' } });
  solChain({ v1a: strict(2000000) });
  assert.equal(await wallet.check(addOrder({ coin: 'sol', payment_id: 'sol:-:2000000:1' })), 'paid');
  const r = await payouts.check({ id: 999, coin_units: '2000000', approved_at: Date.now(), address: 'ShopSolAddress' }, SOL);
  assert.deepEqual(r, { state: 'paid', tx: 'v1a' });
});

test('SOL: one transaction that fails to load does not hide the payment behind it, and is not taken as "nothing came in"', async () => {
  const broken = () => ({ error: { code: -32005, message: 'node is behind' } });
  solChain({ brk: broken, good: 3000000 });
  assert.equal(await wallet.check(addOrder({ coin: 'sol', payment_id: 'sol:-:3000000:1' })), 'paid');
  await assert.rejects(wallet.check(addOrder({ coin: 'sol', payment_id: 'sol:-:4000000:1' })), /node is behind/);
});

// ---------- 10. payments that were missed ----------
test('ETH sent through a contract is matched once, and counts as paid when it is old enough', async () => {
  let age = 30;
  const row = () => ({ hash: '0xsmart', to: process.env.ETH_ADDRESS, value: '5000000000000000', timeStamp: String(nowS() - age), isError: '0', traceId: '0_1' });
  const chain = () => wallet._test.setFetch(async (url) => json(url.includes('txlistinternal') ? { status: '1', result: [row()] } : { status: '0', message: 'No transactions found', result: [] }));
  const o = addOrder({ payment_id: 'eth:-:5000000000000000:1', created_at: Date.now() - HOUR });
  chain();
  assert.equal(await wallet.check(o), 'confirming');
  age = 600;
  chain();
  assert.equal(await wallet.check(o), 'paid');
  assert.equal(await wallet.check(addOrder({ payment_id: 'eth:-:5000000000000000:1', created_at: Date.now() - HOUR })), 'waiting', 'not counted for a second order');
});

test('unmatched payments: one coin failing does not hide another, and staff are told even if the first post fails', async () => {
  db.prepare('DELETE FROM orders').run();
  addOrder({ coin: 'usdt', payment_id: 'usdt:-:5000000:1' });
  addOrder({ coin: 'sol', payment_id: 'sol:-:8000000:1' });
  wallet._test.solSeen.clear();
  wallet._test.setFetch(async (url, opts) => {
    if (url.includes('etherscan')) return json({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' });
    const { method } = JSON.parse(opts.body);
    return json({ result: method === 'getTransaction' ? solTx(7000000) : [{ signature: 'stray1', blockTime: nowS() - 600, confirmationStatus: 'finalized' }] });
  });
  const found = await wallet.strays();
  assert.deepEqual(found.map((x) => [x.coin.id, x.tx, x.amount]), [['sol', 'stray1', '0.007']], 'found although nothing had looked it up before');

  const client = fakeClient();
  client.down.add('actlog');
  const RealNow = Date.now;
  let skip = 0;
  Date.now = () => RealNow() + skip;
  try {
    await shop.pollPayments(client);
    assert.equal(client.in('actlog'), '');
    client.down.clear();
    skip = 3 * 60000;
    await shop.pollPayments(client);
    skip = 6 * 60000;
    await shop.pollPayments(client);
  } finally { Date.now = RealNow; }
  assert.equal(client.in('actlog').split('stray1').length - 1, 1, 'told once, after Discord came back');
});

test('BTC and LTC: money for an order that ended days ago, or on top of the price, reaches staff', async () => {
  db.prepare('DELETE FROM orders').run();
  const old = Date.now() - 48 * HOUR;
  const late = addOrder({ coin: 'ltc', payment_id: 'ltc:1:1000000', pay_address: 'ltcLate', status: 'expired', created_at: old });
  const extra = addOrder({ coin: 'btc', payment_id: 'btc:1:10000', pay_address: 'btcExtra', status: 'delivered', created_at: old });
  addOrder({ coin: 'btc', payment_id: 'btc:2:10000', pay_address: 'btcExact', status: 'delivered', created_at: old });
  addOrder({ coin: 'ltc', payment_id: 'ltc:2:1000000', pay_address: 'ltcNone', status: 'expired', created_at: old });
  const got = { ltcLate: 1000000, btcExtra: 20000, btcExact: 10000, ltcNone: 0 };
  wallet._test.setFetch(async (url) => json(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : { chain_stats: { funded_txo_sum: got[url.split('/').pop()] }, mempool_stats: { funded_txo_sum: 0 } }));
  const found = await wallet.strays();
  assert.deepEqual(found.map((x) => [x.order.id, x.amount]).sort((a, b) => a[0] - b[0]), [[late.id, '0.01'], [extra.id, '0.0001']]);
});

// ---------- 9. outages ----------
test('an order does not expire while its payment cannot be checked, and staff are told', async () => {
  db.prepare('DELETE FROM orders').run();
  clearShelf();
  codes.add(pid, 'house', 400, [code()]);
  const client = fakeClient();
  const o = orders.reserve('b12', pid, 1, 'sol', 30);
  orders.update(o.id, { provider: 'wallet', payment_id: 'sol:-:6000000:1', channel_id: 't12', message_id: 'card', expires_at: Date.now() - 1000 });
  wallet._test.setFetch(async () => json({}, 500));
  await shop.pollPayments(client);
  await shop.expireOrders(client);
  assert.equal(orders.get(o.id).status, 'pending');
  shop._test.coinDown.get('sol').since -= 6 * 60000;
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  assert.equal(client.in('actlog').split('payment checks failed').length - 1, 1, 'one alert per outage');
  solChain({});
  await shop.pollPayments(client);
  await shop.expireOrders(client);
  assert.equal(orders.get(o.id).status, 'expired', 'checked, nothing there: it ends as normal');
});

// ---------- 6. delivery ----------
function paidOrder(buyer, ch) {
  clearShelf();
  codes.add(pid, 'house', 400, [code()]);
  const o = orders.reserve(buyer, pid, 1, 'ltc', 30);
  orders.update(o.id, { channel_id: ch, message_id: 'card' });
  return o.id;
}
test('codes that reach nobody are reported to staff once, and go out after a restart', async () => {
  const client = fakeClient();
  const id = paidOrder('b13', 't13');
  client.closed.add('b13');
  client.gone.add('t13');
  await shop.deliver(client, id);
  assert.equal(orders.get(id).status, 'delivered');
  assert.match(client.in('actlog'), /b13> hasn't got their codes/);
  assert.deepEqual(orders.untold().map((o) => o.id), [id]);
  await shop.finishDeliveries(client);
  assert.equal(client.in('actlog').split("hasn't got").length - 1, 1, 'not repeated');
  client.closed.clear();
  await shop.finishDeliveries(client);
  assert.match(client.dmsTo('b13'), /LNCH-/);
  assert.equal(orders.untold().length, 0);
});

test('a bot that stops right after the sale sends the codes when it starts again, once', async () => {
  const client = fakeClient();
  const id = paidOrder('b14', 't14');
  orders.fulfill(id); // sold, then the process stops before any message
  await shop.finishDeliveries(client);
  await shop.finishDeliveries(client);
  assert.equal(client.dms.filter((d) => d.to === 'b14').length, 1);
  assert.match(client.in('t14'), new RegExp(`order:reveal:${id}`));
  assert.match(client.in('t14'), new RegExp(`order:problem:${id}`), 'the full delivery card');
});

// ---------- 4. tickets ----------
test('tickets of unpaid ended orders are deleted after an hour, but not ones with a payment or a conversation', async () => {
  db.prepare('DELETE FROM orders').run();
  setting.set('ticketsfull', null);
  const client = fakeClient();
  const ended = (ch, f = {}) => addOrder({ coin: 'ltc', status: 'expired', channel_id: ch, expires_at: Date.now() - 2 * HOUR, ...f });
  const dead = ended('dead');
  ended('fresh', { expires_at: Date.now() - 60000 });
  ended('paid', { status: 'cancelled', pay_seen_at: 1 });
  ended('talk');
  ended('done', { status: 'delivered' });
  client.history.talk = [{ author: { bot: true } }, { author: { bot: false } }];
  await shop.clearDeadTickets(client);
  await shop.clearDeadTickets(client);
  assert.deepEqual(client.deleted, ['dead']);
  assert.equal(orders.get(dead.id).ticket_closed, 1);
});

test('a full tickets category: the ticket opens outside it, and staff are warned once before that', async () => {
  const made = [];
  const channels = new Map(Array.from({ length: 50 }, (_, i) => [i, { parentId: 'tix' }]));
  channels.filter = (f) => { const l = [...channels.values()].filter(f); return { size: l.length }; };
  const g = { channels: { cache: channels, create: async (o) => { made.push(o); return { id: 'new' }; } }, roles: { everyone: { id: 'all' } }, client: { user: { id: 'bot' } } };
  guild.set('tickets', 'tix');
  await guild.openTicket(g, 'order-1-x', ['b']);
  assert.equal(made[0].parent, undefined);
  assert.ok(made[0].permissionOverwrites.some((o) => o.id === 'all' && o.deny.length), 'still private');
  channels.delete(0);
  await guild.openTicket(g, 'order-2-x', ['b']);
  assert.equal(made[1].parent, 'tix');

  const client = fakeClient();
  const fetch = client.channels.fetch;
  client.channels.fetch = async (id) => (id === 'tix' ? { guild: g } : fetch(id));
  await shop.clearDeadTickets(client);
  await shop.clearDeadTickets(client);
  assert.equal(client.in('actlog').split('Tickets category: 49/50').length - 1, 1);
});

// ---------- found in review ----------
test('a wrong amount is pinned on a buyer from today, not on an old order that happens to be closer', async () => {
  db.prepare('DELETE FROM orders').run();
  addOrder({ coin: 'usdt', payment_id: 'usdt:-:4980000:1', status: 'expired', created_at: Date.now() - 480 * HOUR });
  const today = addOrder({ coin: 'usdt', payment_id: 'usdt:-:5000000:1' });
  wallet._test.setFetch(async () => json({ status: '1', result: [{ hash: '0xodd', to: process.env.ETH_ADDRESS, value: '4985000', timeStamp: String(nowS() - 600), isError: '0', confirmations: '50' }] }));
  assert.equal((await wallet.strays()).find((x) => x.tx === '0xodd').closest.id, today.id);
});

test('tickets waiting for staff are kept: a late payment with no stock, or Get staff pressed', async () => {
  db.prepare('DELETE FROM orders').run();
  const client = fakeClient();
  const f = { coin: 'ltc', status: 'expired', expires_at: Date.now() - 2 * HOUR };
  const late = addOrder({ ...f, channel_id: 'late' });
  setting.set(`latepay.${late.id}`, '1');
  const help = addOrder({ ...f, channel_id: 'help' });
  await shop.handle(press(client, `order:problem:${help.id}`, help.user_id));
  addOrder({ ...f, channel_id: 'justended', ended_at: Date.now() - 60000 });
  await shop.clearDeadTickets(client);
  assert.deepEqual(client.deleted, []);
});

test('SOL: a service that refuses every call is asked once, not once per transaction', async () => {
  let calls = 0;
  wallet._test.solSeen.clear();
  wallet._test.setFetch(async (url, opts) => {
    if (JSON.parse(opts.body).method === 'getSignaturesForAddress') return json({ result: Array.from({ length: 50 }, (_, i) => ({ signature: `r${i}`, blockTime: nowS() })) });
    calls++;
    return json({}, 429);
  });
  await assert.rejects(wallet.check(addOrder({ coin: 'sol', payment_id: 'sol:-:9000000:1' })));
  assert.ok(calls <= 3, `${calls} calls`);
});

test('one failed payment check days ago is not an outage', async () => {
  db.prepare('DELETE FROM orders').run();
  const client = fakeClient();
  shop._test.coinDown.set('sol', { since: Date.now() - 48 * HOUR, last: Date.now() - 48 * HOUR, told: false });
  addOrder({ coin: 'sol', payment_id: 'sol:-:9000000:1' });
  wallet._test.setFetch(async () => json({}, 500));
  await shop.pollPayments(client);
  assert.equal(client.in('actlog'), '');
});

test('/order replace warns about a payout that is already approved, but not one already on the chain', async () => {
  supplier('111');
  const client = fakeClient();
  const { o } = soldBy('111', 'b20');
  await sup.payout(client, '111', ltc, 'ltc1qx');
  const p = db.prepare(`SELECT id FROM payouts WHERE supplier_id = '111'`).get();
  suppliers.approvePayout(p.id, '1000', PAYER);
  await commands.run(command(client, 'order', 'replace', PAYER, { id: o.id, code: 1 }));
  assert.match(client.in('actlog'), /Payout #\d+ .*owes \$18/);
  suppliers.setPayoutTx(p.id, 'seen');
  const before = client.sent.length;
  await sup.warnOpenPayouts(client, '111');
  assert.equal(client.sent.length, before);
});

// ---------- who may say an order is paid ----------
const OWNER = '1225822912959742099';
test('only one person can deliver an order the bot saw no payment for, admins included', async () => {
  assert.deepEqual([...guild.MARK_PAID], [OWNER]);
  const client = fakeClient();
  const open = (buyer, f = {}) => {
    clearShelf();
    codes.add(pid, 'house', 500, [code()]);
    const o = orders.reserve(buyer, pid, 1, 'ltc', 30);
    orders.update(o.id, { channel_id: `t${o.id}`, ...f });
    return orders.get(o.id);
  };
  const ways = [
    (o, who) => shop.handle(press(client, `order:paid:${o.id}`, who)),
    (o, who) => shop.handle(press(client, `order:force:${o.id}`, who)),
    (o, who) => commands.run(command(client, 'order', 'deliver', who, { id: o.id })),
    (o, who) => commands.run(command(client, 'order', 'deliver', who, { id: o.id, force: true })),
  ];
  for (const [i, way] of ways.entries()) {
    for (const who of [MOD, PAYER]) {
      const o = open(`mp${i}${who}`);
      await way(o, who);
      assert.equal(orders.get(o.id).status, 'pending', `way ${i} by ${who}`);
      orders.release(o.id, 'cancelled');
      if (i > 1) { await way(o, who); assert.equal(orders.get(o.id).status, 'cancelled', `way ${i} on a cancelled order`); }
    }
    const o = open(`mpowner${i}`);
    await way(o, OWNER);
    assert.equal(orders.get(o.id).status, 'delivered', `way ${i} by the owner`);
  }
  // Part paid is not paid.
  const part = open('mppart', { pay_seen_at: Date.now(), last_status: 'partial' });
  await ways[2](part, MOD);
  assert.equal(orders.get(part.id).status, 'pending');
  // A held order that was cancelled is no longer one staff can send.
  for (const i of [1, 2, 3]) {
    const gone = open(`mpgone${i}`, { pay_seen_at: Date.now(), last_status: 'check_hold' });
    orders.release(gone.id, 'cancelled');
    await ways[i](gone, MOD);
    assert.equal(orders.get(gone.id).status, 'cancelled', `way ${i} on a cancelled held order`);
  }
  // The bot saw the payment and only the code check is in the way: any staff can still send it.
  const held = open('mpheld', { pay_seen_at: Date.now(), last_status: 'check_hold' });
  await ways[1](held, MOD);
  assert.equal(orders.get(held.id).status, 'delivered');
});

test('a slow address gets 2.5 seconds to connect, and a connect timeout counts as a network failure', async () => {
  const net = require('node:net');
  const { httpFetch, _test } = require('../src/net');
  const real = net.connect;
  let opts;
  net.connect = (o) => { opts = o; throw new Error('stop here'); };
  try { await httpFetch('http://127.0.0.1:45999/').catch(() => {}); } finally { net.connect = real; }
  assert.equal(opts.autoSelectFamily, true);
  assert.equal(opts.autoSelectFamilyAttemptTimeout, 2500);
  assert.ok(_test.isNetworkFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT', message: '' } })));
});
