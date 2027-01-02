const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-ltc-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, setting, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const shop = require('../src/features/shop');

for (const [k, v] of Object.entries({ staffLog: 'stafflog', logActions: 'actlog', logOrders: 'ordlog', staffRole: 'staff' })) guild.set(k, v);
codecheck.checkOrder = async () => ({ good: [], bad: [], unknown: [] });

const [pid] = products.all().map((p) => p.id);
const WANT = 50000000n; // 0.5 LTC
const TX = 'a'.repeat(64);
const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));

function fakeClient() {
  const c = { sent: [], edits: [], dms: [] };
  c.channels = { fetch: async (id) => ({
    id,
    send: async (p) => { c.sent.push({ ch: id, text: text(p) }); return { id: `m${c.sent.length}`, channelId: id }; },
    messages: { fetch: async (q) => ({ id: q, edit: async (p) => c.edits.push({ ch: id, text: text(p) }) }) },
  }) };
  c.users = { fetch: async (id) => ({ id, send: async (p) => { c.dms.push({ to: id, text: text(p) }); return {}; } }) };
  c.in = (id) => c.sent.filter((m) => m.ch === id).map((m) => m.text).join('\n');
  return c;
}

let seq = 0;
/** An open LTC order waiting for 0.5 LTC on its own address. */
function openOrder() {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  db.prepare(`UPDATE orders SET status = 'cancelled' WHERE status = 'pending'`).run();
  const n = ++seq;
  codes.add(pid, 'house', 3500, [`LTCT-${n}`]);
  const o = orders.reserve(`buyer${n}`, pid, 1, 'ltc', 30);
  orders.update(o.id, { provider: 'wallet', payment_id: `ltc:${n}:${WANT}`, pay_address: `ltc1qorder${n}`, pay_amount: '0.5', channel_id: `t${o.id}`, message_id: 'card' });
  return orders.get(o.id);
}

/** The chain as the first and last service see it; the ones between are down. first/second: { confirmed, pending } in litoshi, or a status code to fail with. behind/secondBehind: how old its newest block is, in ms. */
function chain(state) {
  const calls = { first: 0, second: 0 };
  wallet._test.setFetch(async (url) => {
    if (url.includes('litecoinspace.org')) {
      if (url.endsWith('/blocks')) {
        if (typeof state.first === 'number') { calls.first++; return json({}, state.first); }
        return json([{ timestamp: (Date.now() - (state.behind || 0)) / 1000 }]);
      }
      if (url.endsWith('/txs')) {
        if (typeof state.first === 'number') return json({}, state.first);
        const seen = state.first.confirmed + state.first.pending > 0n;
        return json(seen ? [{ txid: TX, fee: state.fee ?? 141, weight: 564, status: state.first.confirmed > 0n ? { confirmed: true, block_time: Math.floor(Date.now() / 1000) } : { confirmed: false }, vout: [{ scriptpubkey_address: state.address }] }] : []);
      }
      if (url.endsWith('/fees/recommended')) return json({ hourFee: 1 });
      calls.first++;
      if (typeof state.first === 'number') return json({}, state.first);
      return json({ chain_stats: { funded_txo_sum: Number(state.first.confirmed) }, mempool_stats: { funded_txo_sum: Number(state.first.pending) } });
    }
    if (url.includes('blockcypher.com')) {
      if (url.endsWith('/ltc/main')) {
        if (typeof state.second === 'number') { calls.second++; return json({}, state.second); }
        return json({ time: new Date(Date.now() - (state.secondBehind || 0)).toISOString() });
      }
      calls.second++;
      if (typeof state.second === 'number') return json({}, state.second);
      return json({ total_received: Number(state.second.confirmed), unconfirmed_balance: Number(state.second.pending) });
    }
    return json({}, 404);
  });
  return calls;
}

test('an unconfirmed LTC payment is seen at once but nothing is delivered until it confirms', async () => {
  const o = openOrder();
  const client = fakeClient();
  const state = { address: o.pay_address, first: { confirmed: 0n, pending: WANT }, second: 500 };
  chain(state);
  await shop.pollPayments(client);

  let cur = orders.get(o.id);
  assert.equal(cur.status, 'pending', 'not delivered on an unconfirmed payment');
  assert.ok(cur.pay_seen_at, 'the countdown is stopped');
  assert.equal(db.prepare(`SELECT status FROM codes WHERE order_id = ?`).get(o.id).status, 'reserved', 'the code is still only held');
  assert.equal(client.dms.length, 0, 'no code sent');
  assert.match(client.edits.at(-1).text, /Payment seen, waiting for confirmation \(0\/1\)/);
  assert.match(client.edits.at(-1).text, /the timer is stopped/);
  assert.match(client.in('ordlog'), new RegExp(`Payment seen for order #${o.id} \\(LTC\\), waiting for confirmation \\(0/1\\)\\. \\[View the transaction\\]\\(https://[^)]*${TX}\\)`), 'staff are told, with a link');
  assert.match(client.in(`t${o.id}`), /we've seen your \*\*LTC\*\* payment/);
  assert.equal(cur.pay_tx, TX, 'the transaction is saved on the order');

  await shop.pollPayments(client);
  assert.equal(client.sent.filter((m) => /Payment seen for order/.test(m.text)).length, 1, 'told once');

  state.first = { confirmed: WANT, pending: 0n };
  wallet._test.cache.clear();
  await shop.pollPayments(client);
  cur = orders.get(o.id);
  assert.equal(cur.status, 'delivered', 'delivered once it has its confirmation');
  assert.ok(cur.pay_confirmed_at, 'the confirmation time is saved');
  const line = await shop._test.logTimeline(o.id);
  assert.match(line, new RegExp(`Order #${o.id} timeline \\(ltc\\): opened .*payment seen \\+\\d+s, confirmed on chain \\+-?\\d+s, delivered \\+\\d+s.*tx ${TX}`));
});

test('when the first source is down, the second one is read, and the order still goes through', async () => {
  const o = openOrder();
  const client = fakeClient();
  const state = { address: o.pay_address, first: 503, second: { confirmed: 0n, pending: WANT } };
  const calls = chain(state);
  assert.equal(await wallet.check(o), 'confirming');
  assert.deepEqual(calls, { first: 1, second: 1 });
  state.second = { confirmed: WANT, pending: 0n };
  wallet._test.cache.clear();
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'delivered');

  const both = openOrder();
  chain({ address: both.pay_address, first: 503, second: 503 });
  await assert.rejects(wallet.check(both), /litecoinspace\.org 503/, 'both down is an error, never "nothing came in"');
});

test('the same payment reported by both sources counts once', async () => {
  const o = openOrder();
  const half = WANT * 6n / 10n;
  const calls = chain({ address: o.pay_address, first: { confirmed: half, pending: 0n }, second: { confirmed: half, pending: 0n } });
  assert.equal(await wallet.check(o), 'partial', '60% seen by both is 60%, not 120%');
  assert.equal(calls.second, 0, 'the second source is not even asked while the first answers');
});

test('an underpayment is never treated as paid, beyond the half percent allowed for wallet rounding', async () => {
  const o = openOrder();
  const at = async (units) => { chain({ address: o.pay_address, first: { confirmed: units, pending: 0n }, second: 500 }); return wallet.check(o); };
  assert.equal(await at(WANT), 'paid');
  assert.equal(await at(WANT * 996n / 1000n), 'paid', '0.4% short is inside the tolerance');
  assert.equal(await at(WANT * 99n / 100n), 'partial', '1% short is not paid');
  assert.equal(await at(WANT / 2n), 'partial');
  assert.equal(await at(0n), 'waiting');
  const client = fakeClient();
  chain({ address: o.pay_address, first: { confirmed: WANT / 2n, pending: 0n }, second: 500 });
  await shop.pollPayments(client);
  assert.equal(orders.get(o.id).status, 'pending');
  assert.equal(client.dms.length, 0, 'no code for half the money');
  assert.match(client.in('actlog'), /only part paid/);
});

test('a stuck first source is left alone for a minute', async () => {
  const o = openOrder();
  let tips = 0;
  wallet._test.setFetch(async (url) => {
    if (url.includes('litecoinspace.org') && url.endsWith('/blocks')) {
      tips++;
      return json([{ timestamp: (Date.now() - 2 * 24 * 3600000) / 1000 }]);
    }
    if (url.includes('blockcypher.com')) {
      if (url.endsWith('/ltc/main')) return json({ time: new Date().toISOString() });
      return json({ total_received: 0, unconfirmed_balance: Number(WANT) });
    }
    return json({}, 404);
  });
  assert.equal(await wallet.check(o), 'confirming');
  wallet._test.cache.clear();
  assert.equal(await wallet.check(o), 'confirming');
  assert.equal(tips, 1, 'the stuck source is not asked again straight away');
});

test('a second source that says "too many requests" is left alone for ten minutes', async () => {
  const o = openOrder();
  const calls = chain({ address: o.pay_address, first: 503, second: 429 });
  await assert.rejects(wallet.check(o));
  wallet._test.cache.clear();
  await assert.rejects(wallet.check(o));
  assert.deepEqual(calls, { first: 2, second: 1 });
});

test('still unconfirmed after 20 minutes: one note in the ticket, staff are told why, and the order stays open', async () => {
  const o = openOrder();
  const client = fakeClient();
  chain({ address: o.pay_address, first: { confirmed: 0n, pending: WANT }, second: 500, fee: 14 });
  await shop.pollPayments(client);
  assert.doesNotMatch(client.in('ordlog'), /still unconfirmed/);
  orders.update(o.id, { pay_seen_at: Date.now() - 21 * 60000 });
  await shop.pollPayments(client);
  await shop.pollPayments(client);
  assert.equal(client.sent.filter((m) => /still unconfirmed after 21 minutes/.test(m.text)).length, 1, 'one staff note');
  assert.match(client.in('ordlog'), /The buyer paid a low network fee \(0\.1 sat\/vB, the usual is 1\)/);
  assert.equal(client.sent.filter((m) => m.ch === `t${o.id}` && /hasn't been confirmed by the network yet/.test(m.text)).length, 1, 'one note in the ticket');
  assert.equal(orders.get(o.id).status, 'pending', 'never cancelled');
  assert.equal(setting.get(`payslow.${o.id}`), '1');
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
