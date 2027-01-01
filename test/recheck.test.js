// Payments the bot can miss: a service that stopped following the chain (order #79, 2027-01-01), and /order recheck.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-recheck-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETH_ADDRESS = '0x00000000000000000000000000000000000000aa';
process.env.ETHERSCAN_API_KEY = 'k';

const { products, codes, orders, setting, suppliers, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const payouts = require('../src/payments/payouts');
const config = require('../config.json');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const commands = require('../src/commands');

for (const [k, v] of Object.entries({ staffLog: 'stafflog', logActions: 'actlog', logOrders: 'ordlog', staffRole: 'staff' })) guild.set(k, v);
codecheck.checkOrder = async () => ({ good: [], bad: [], unknown: [] });

const [pid] = products.all().map((p) => p.id);
const WANT = 50000000n;
const OWNER = [...guild.MARK_PAID][0];
const TWO_DAYS = 2 * 86400000;
const NONE = { confirmed: 0n, pending: 0n };
const PAID = { confirmed: WANT, pending: 0n };
const UNCONFIRMED = { confirmed: 0n, pending: WANT };
const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));

function fakeClient() {
  const c = { sent: [], dms: [] };
  c.channels = { fetch: async (id) => ({
    id,
    send: async (p) => { c.sent.push({ ch: id, text: text(p) }); return { id: 'm' }; },
    messages: { fetch: async (q) => ({ id: q, edit: async () => {} }) },
  }) };
  c.users = { fetch: async (id) => ({ id, send: async (p) => { c.dms.push({ to: id, text: text(p) }); return {}; } }) };
  c.in = (id) => c.sent.filter((m) => m.ch === id).map((m) => m.text).join('\n');
  return c;
}

let seq = 0;
function openOrder(stock = 1) {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status IN ('available', 'reserved')`).run();
  db.prepare(`UPDATE orders SET status = 'cancelled', created_at = 1 WHERE status IN ('pending', 'expired')`).run();
  const n = ++seq;
  codes.add(pid, 'house', 3500, Array.from({ length: stock }, (_, i) => `RECH-${n}-${i}`));
  const o = orders.reserve(`buyer${n}`, pid, 1, 'ltc', 30);
  orders.update(o.id, { provider: 'wallet', payment_id: `ltc:${n}:${WANT}`, pay_address: `ltc1qorder${n}`, pay_amount: '0.5', channel_id: `t${o.id}`, message_id: 'card' });
  return orders.get(o.id);
}
/** What the four LTC services answer, by host. Each: { got: { confirmed, pending }, behind: ms }. One that isn't listed is down. */
function services(by) {
  const asked = [];
  wallet._test.setFetch(async (url) => {
    const host = Object.keys(by).find((h) => url.includes(h));
    const s = by[host];
    if (!s) return json({}, 503);
    const newest = Date.now() - (s.behind || 0);
    if (url.endsWith('/blocks')) return json([{ timestamp: newest / 1000 }]);
    if (url.endsWith('/api/v2')) return json({ blockbook: { inSync: !s.syncing, bestHeight: 1000, lastBlockTime: new Date(newest).toISOString() }, backend: { blocks: 1000, headers: 1000 + (s.blocksBehind || 0) } });
    if (url.endsWith('/ltc/main')) return json({ time: new Date(newest).toISOString() });
    asked.push(host);
    if (s.refuses) return json({}, 400);
    const [confirmed, pending] = [String(s.got.confirmed), String(s.got.pending)];
    if (host === 'litecoinspace') return url.endsWith('/txs') ? json(s.txs || []) : json({ chain_stats: { funded_txo_sum: Number(confirmed) }, mempool_stats: { funded_txo_sum: Number(pending) } });
    if (host === 'blockcypher') return json({ total_received: Number(confirmed), unconfirmed_balance: Number(pending) });
    const address = url.split('/address/')[1].split('?')[0];
    if (url.includes('details=txs')) return json({ transactions: s.txs || (s.got.pending ? [{ txid: 'u', confirmations: 0, fees: '100', vsize: 100, vin: [{ addresses: ['other'] }], vout: [{ value: '7', addresses: ['change'] }, { value: pending, addresses: [address] }] }] : []) });
    return json({ totalReceived: confirmed, unconfirmedTxs: s.got.pending ? 1 : 0, ...(s.noAmount ? {} : { unconfirmedBalance: pending }) });
  });
  return asked;
}
const due = (o) => orders.update(o.id, { expires_at: Date.now() - 1000 });
async function pass(client) {
  wallet._test.cache.clear();
  await shop.pollPayments(client);
  await shop.expireOrders(client);
}
/** Runs /order recheck and returns the last thing the person was told. */
async function recheck(client, o, { user = 'mod', staff = true } = {}) {
  const said = [];
  wallet._test.cache.clear();
  await commands.run({
    client, commandName: 'order', user: { id: user }, guild: { id: 'g' },
    member: { permissions: { has: () => false }, roles: { cache: { has: (r) => staff && r === 'staff' } } },
    options: { getSubcommand: () => 'recheck', getSubcommandGroup: () => null, getInteger: () => o.id },
    reply: async (p) => said.push(text(p)), editReply: async (p) => said.push(text(p)),
  });
  return said.at(-1);
}

test('a service stuck days in the past is skipped, so a paid order is delivered and not expired', async () => {
  const o = openOrder();
  const client = fakeClient();
  services({ litecoinspace: { got: NONE, behind: TWO_DAYS }, 'ltc.zelcore': { got: PAID } });
  await pass(client);
  assert.equal(orders.get(o.id).status, 'delivered');
  assert.equal(client.dms.filter((m) => m.to === o.user_id && /RECH-/.test(m.text)).length, 1);
});

test('when every service is stuck or down the order stays open, and expires once one works again and sees nothing', async () => {
  const o = openOrder();
  const client = fakeClient();
  due(o);
  services({ litecoinspace: { got: NONE, behind: TWO_DAYS }, 'ltc.zelcore': { got: NONE, syncing: true } });
  await assert.rejects(wallet.check(orders.get(o.id)), /litecoinspace\.org is stuck/);
  await pass(client);
  assert.equal(orders.get(o.id).status, 'pending');
  services({ 'ltc.zelcore': { got: NONE, blocksBehind: 900 } });
  await pass(client);
  assert.equal(orders.get(o.id).status, 'pending', 'one that is still catching up does not count');
  services({ 'ltc.zelcore': { got: NONE } });
  await pass(client);
  assert.equal(orders.get(o.id).status, 'pending', 'one answer is not enough yet');
  orders.update(o.id, { expires_at: Date.now() - 31 * 60000 });
  await pass(client);
  assert.equal(orders.get(o.id).status, 'expired', 'but the code is not held forever');
});

test('the last look before an order expires asks a second service', async () => {
  const client = fakeClient();
  const o = openOrder();
  const asked = services({ litecoinspace: { got: NONE }, 'ltc.zelcore': { got: PAID } });
  assert.equal(await wallet.check(o), 'waiting');
  assert.deepEqual(asked, ['litecoinspace'], 'one is enough while there is time left');
  due(o);
  await pass(client);
  assert.equal(orders.get(o.id).status, 'delivered');

  const unpaid = openOrder();
  due(unpaid);
  services({ litecoinspace: { got: NONE }, 'ltc.zelcore': { got: NONE } });
  await pass(client);
  assert.equal(orders.get(unpaid.id).status, 'expired');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM codes WHERE status = 'available'`).get().n, 1, 'its code is back on sale');
});

test('a check that began before the time ran out does not count as the last look', async () => {
  const o = openOrder();
  const client = fakeClient();
  orders.update(o.id, { expires_at: Date.now() + 40 });
  const real = wallet.check;
  wallet.check = async () => { await new Promise((r) => setTimeout(r, 80)); return 'waiting'; };
  try { await pass(client); } finally { wallet.check = real; }
  assert.equal(orders.get(o.id).status, 'pending');
});

test('an unconfirmed payment is seen on every kind of service, also one that only counts them', async () => {
  const o = openOrder();
  for (const by of [{ litecoinspace: { got: UNCONFIRMED } }, { 'ltc.zelcore': { got: UNCONFIRMED } }, { 'litecoin.atomicwallet': { got: UNCONFIRMED, noAmount: true } }, { blockcypher: { got: UNCONFIRMED } }]) {
    services(by);
    assert.equal(await wallet.check(o), 'confirming', Object.keys(by)[0]);
  }
  services({ 'ltc.zelcore': { got: UNCONFIRMED }, blockcypher: { got: PAID } });
  assert.equal(await wallet.check(o, { everySource: true }), 'paid', 'confirmed in one and unconfirmed in the other is one payment');
  services({ 'ltc.zelcore': { got: { confirmed: WANT * 6n / 10n, pending: 0n } }, blockcypher: { got: { confirmed: 0n, pending: WANT * 6n / 10n } } });
  assert.equal(await wallet.check(o, { everySource: true }), 'partial', 'never added up');
});

test('a supplier payout is not called unsent by a stuck service', async () => {
  suppliers.setStatus('sup', 'approved');
  const p = { id: 1, address: 'ltc1qsup', coin_units: '100', approved_at: Date.now() };
  services({ litecoinspace: { got: NONE, behind: TWO_DAYS } });
  const ltc = config.coins.find((c) => c.id === 'ltc');
  await assert.rejects(payouts.check(p, ltc), /stuck/);
  const block = Math.floor(Date.now() / 1000);
  services({ 'ltc.zelcore': { got: NONE }, 'litecoin.atomicwallet': { got: NONE, txs: [{ txid: 'paid-it', confirmations: 2, blockTime: block, fees: '1', vsize: 1, vin: [{ addresses: ['shop'] }], vout: [{ value: '100', addresses: ['ltc1qsup'] }] }] } });
  assert.deepEqual(await payouts.check(p, ltc), { state: 'paid', tx: 'paid-it' }, 'sent, even if only the second one knows');
  services({ litecoinspace: { got: NONE, behind: TWO_DAYS }, 'ltc.zelcore': { got: NONE, refuses: true } });
  await assert.rejects(payouts.check(p, ltc), / 400$/, 'a wrong address is still told apart from a service that is down');
});

test('a service that can\'t be reached is left alone for a minute', async () => {
  const o = openOrder();
  let tries = 0;
  wallet._test.setFetch(async (url) => {
    if (url.includes('litecoinspace')) { tries++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); }
    if (url.endsWith('/ltc/main')) return json({ time: new Date().toISOString() });
    return url.includes('blockcypher') ? json({ total_received: 0, unconfirmed_balance: 0 }) : json({}, 503);
  });
  for (let i = 0; i < 3; i++) { wallet._test.cache.clear(); assert.equal(await wallet.check(o), 'waiting'); }
  assert.equal(tries, 1);
});

test('a payment only the second service sees stays seen on the next look', async () => {
  const o = openOrder();
  const client = fakeClient();
  due(o);
  services({ litecoinspace: { got: NONE }, 'ltc.zelcore': { got: UNCONFIRMED } });
  await pass(client);
  await pass(client);
  assert.equal(orders.get(o.id).last_status, 'confirming');
});

test('/order recheck reopens an expired order that was paid and delivers it once', async () => {
  const o = openOrder();
  const client = fakeClient();
  orders.release(o.id, 'expired', { unpaid: true });
  orders.update(o.id, { created_at: Date.now() - 3 * 86400000 }); // the bot stopped looking by itself after a day
  services({ litecoinspace: { got: NONE }, blockcypher: { got: PAID } });
  const [a, b] = await Promise.all([recheck(client, o), recheck(client, o)]);
  assert.equal(orders.get(o.id).status, 'delivered');
  assert.equal(codes.forOrder(o.id).filter((c) => c.status === 'sold').length, 1);
  assert.equal(client.dms.filter((m) => m.to === o.user_id && /RECH-/.test(m.text)).length, 1, 'one code, sent once');
  assert.ok([a, b].some((x) => /The payment is there\. Order #\d+ is delivered/.test(x)), `${a}\n${b}`);
  assert.doesNotMatch(a + b + client.sent.map((m) => m.text).join(''), /RECH-/, 'staff and the ticket never see the code');
  assert.match(client.in('ordlog'), /<@mod> rechecked the payment/);
  assert.match(await recheck(client, o), /was already delivered/);
});

test('/order recheck without a confirmed payment delivers nothing', async () => {
  const o = openOrder();
  const client = fakeClient();
  orders.release(o.id, 'expired', { unpaid: true });
  services({ litecoinspace: { got: NONE } });
  const none = await recheck(client, o);
  assert.match(none, /No LTC payment found/);
  assert.match(none, new RegExp(`0\\.5 LTC.*${o.pay_address}`));
  assert.equal(orders.get(o.id).status, 'expired');
  services({ litecoinspace: { got: NONE, behind: TWO_DAYS } });
  assert.match(await recheck(client, o), /aren't answering/);
  services({ litecoinspace: { got: UNCONFIRMED } });
  assert.match(await recheck(client, o), /not confirmed yet/);
  assert.equal(orders.get(o.id).status, 'pending', 'open again, with a code held');
  assert.equal(codes.forOrder(o.id)[0].status, 'reserved');
  assert.equal(client.dms.length, 0);
});

test('/order recheck is for staff, and an order staff may have refunded is for the owner', async () => {
  const client = fakeClient();
  const o = openOrder();
  orders.release(o.id, 'expired', { unpaid: true });
  services({ litecoinspace: { got: PAID } });
  await recheck(client, o, { user: o.user_id, staff: false });
  assert.equal(orders.get(o.id).status, 'expired', 'a buyer can\'t run it');
  setting.set(`stray.utxo.${o.id}.${WANT}`, '1');
  assert.match(await recheck(client, o), /may have been refunded/);
  assert.equal(orders.get(o.id).status, 'expired');
  await recheck(client, o, { user: OWNER });
  assert.equal(orders.get(o.id).status, 'delivered');
});

test('/order recheck with no stock says so, and the owner can run it again after a restock', async () => {
  const client = fakeClient();
  const o = openOrder();
  orders.release(o.id, 'expired', { unpaid: true });
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  services({ litecoinspace: { got: PAID } });
  assert.match(await recheck(client, o), /no stock left/);
  assert.equal(orders.get(o.id).status, 'paid_no_stock');
  codes.add(pid, 'house', 3500, ['RECH-RESTOCK']);
  assert.match(await recheck(client, o), /may have been refunded/);
  await recheck(client, o, { user: OWNER });
  assert.equal(orders.get(o.id).status, 'delivered');
});

test('/order recheck reopens an order that was cancelled after its payment was seen, and it then delivers by itself', async () => {
  const client = fakeClient();
  const o = openOrder();
  services({ litecoinspace: { got: UNCONFIRMED } });
  await pass(client);
  orders.release(o.id, 'cancelled');
  assert.match(await recheck(client, o), /may have been refunded/);
  assert.match(await recheck(client, o, { user: OWNER }), /is open, its codes are held/);
  assert.equal(orders.get(o.id).status, 'pending');
  assert.equal(codes.forOrder(o.id)[0].status, 'reserved');
  services({ litecoinspace: { got: PAID } });
  await pass(client);
  assert.equal(orders.get(o.id).status, 'delivered');
});

test('/order recheck: once staff were told to refund a late payment, only the owner can deliver it', async () => {
  const client = fakeClient();
  const o = openOrder();
  orders.release(o.id, 'expired', { unpaid: true });
  orders.update(o.id, { created_at: Date.now() - TWO_DAYS });
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  services({ litecoinspace: { got: UNCONFIRMED } });
  assert.match(await recheck(client, o), new RegExp(`ask <@${OWNER}> to run this again`), 'the bot no longer looks at an order this old by itself');
  codes.add(pid, 'house', 3500, ['RECH-LATE']);
  services({ litecoinspace: { got: PAID } });
  assert.match(await recheck(client, o), /may have been refunded/);
  assert.equal(client.dms.length, 0);
  await recheck(client, o, { user: OWNER });
  assert.equal(orders.get(o.id).status, 'delivered');
});

test('/order recheck tells staff the truth about a part payment with no stock and a buyer it can\'t reach', async () => {
  const client = fakeClient();
  const o = openOrder();
  orders.release(o.id, 'expired', { unpaid: true });
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  services({ litecoinspace: { got: { confirmed: WANT * 3n / 10n, pending: 0n } } });
  assert.match(await recheck(client, o), /Only part of the payment arrived.*Refund the part/);

  const p = openOrder();
  orders.release(p.id, 'expired', { unpaid: true });
  services({ litecoinspace: { got: PAID } });
  client.channels.fetch = async (id) => { if (id === `t${p.id}`) throw new Error('Unknown Channel'); return { id, send: async () => ({ id: 'm' }) }; };
  client.users.fetch = async () => ({ send: async () => { throw new Error('DMs closed'); } });
  assert.match(await recheck(client, p), /couldn't reach/);
  assert.equal(orders.get(p.id).status, 'delivered');
});

test('/order recheck leaves credit orders and day old shared address orders alone', async () => {
  const client = fakeClient();
  const o = openOrder();
  orders.release(o.id, 'expired', { unpaid: true });
  services({ litecoinspace: { got: PAID } });
  orders.update(o.id, { credit_cents: 50 });
  assert.match(await recheck(client, o), /part paid with credit/);
  orders.update(o.id, { credit_cents: 0, coin: 'eth', created_at: Date.now() - TWO_DAYS });
  assert.match(await recheck(client, o), /over a day old/);
  orders.update(o.id, { provider: 'credit' });
  assert.match(await recheck(client, o), /no crypto payment/);
  assert.equal(orders.get(o.id).status, 'expired');
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
