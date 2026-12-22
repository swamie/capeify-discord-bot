// Regression tests for the December 2026 audit.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-audit3-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
process.env.ETH_ADDRESS = '0x5h0p000000000000000000000000000000000002';

const { products, codes, orders, suppliers, trust, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const shop = require('../src/features/shop');
const vet = require('../src/features/trust');
const store = require('../src/store/server');
const emoji = require('../src/features/emoji');
const ms = require('../src/checkers/microsoft');

const [pid] = products.all().map((p) => p.id);
const clear = () => db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
for (const u of ['901', '902']) suppliers.setStatus(u, 'approved');
require('../src/guild').PAYERS.add('9');
const client = {
  channels: { fetch: async (id) => ({ id, send: async () => ({ id: 'm', channelId: id }), messages: { fetch: async () => null } }) },
  users: { fetch: async (id) => ({ id, send: async () => ({}) }), cache: new Map() },
};

test('an order cancelled while its payment is being made stays cancelled, with no address and no QR file', async () => {
  clear();
  codes.add(pid, 'house', 400, ['AUDIT-A0001-11111-22222-33333']);
  const o = orders.reserve('web:a', pid, 1, 'ltc', 30, { source: 'web' });
  const qr = path.join(dir, 'qr.png');
  const provider = {
    name: 'wallet',
    qrFile: () => qr,
    create: async () => {
      fs.writeFileSync(qr, 'x');
      assert.ok(orders.release(o.id, 'cancelled', { unpaid: true }));
      return { paymentId: 'ltc:1:1000', address: 'ltc1q', amount: '0.01', url: null };
    },
  };
  const server = store.createStore({ screen: async () => ({ ok: true }), provider });
  await server._prepare(o);
  server.emit('close');
  const after = orders.get(o.id);
  assert.deepEqual([after.status, after.payment_id, after.pay_address, after.last_status], ['cancelled', null, null, null]);
  assert.ok(!fs.existsSync(qr));
  assert.equal(codes.find('AUDIT-A0001-11111-22222-33333').status, 'available');
});

test('codes keep their numbers after a replacement, and the new supplier\'s sale is counted', () => {
  clear();
  codes.add(pid, '901', 500, ['AUDIT-B0001-11111-22222-33333']);
  codes.add(pid, '901', 300, ['AUDIT-B0002-11111-22222-33333']);
  const o = orders.reserve('buyerN', pid, 2, 'ltc', 30);
  const first = orders.fulfill(o.id).codes.map((c) => c.id);
  assert.deepEqual(codes.forOrder(o.id).map((c) => c.id), first, 'the DM and every later list agree');
  codes.add(pid, '902', 200, ['AUDIT-B0003-11111-22222-33333']);
  db.prepare('UPDATE codes SET sold_at = sold_at - 1000 WHERE order_id = ?').run(o.id);
  const before = suppliers.get('902').sold_count;
  const r = shop.replaceById(o.id, first[0]);
  assert.equal(r.code, 'AUDIT-B0003-11111-22222-33333');
  assert.equal(r.n, 3);
  assert.deepEqual(codes.forOrder(o.id).slice(0, 2).map((c) => c.id), first, 'the first two do not move');
  assert.match(shop.codeLines(o.id)[r.n - 1], /AUDIT-B0003/, 'the number in the DM is the number behind Reveal');
  assert.equal(suppliers.get('902').sold_count, before + 1);
});

test('two staff pressing Refund and Replace on one report: one result, one strike', async () => {
  clear();
  codes.add(pid, '901', 500, ['AUDIT-C0001-11111-22222-33333']);
  const o = orders.reserve('buyerR', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  const [c] = codes.forOrder(o.id);
  codes.add(pid, 'house', 400, ['AUDIT-C0002-11111-22222-33333']);
  const id = trust.addReport({ orderId: o.id, codeN: 1, codeId: c.id, supplierId: '901', userId: 'buyerR', reason: 'invalid', note: 'x' });
  const strikes = suppliers.get('901').strikes || 0;
  const replies = [];
  const press = () => ({ user: { id: '9' }, client, deferUpdate: async () => {}, editReply: async () => {}, followUp: async (p) => replies.push(p), reply: async (p) => replies.push(p) });
  await Promise.all([vet.decideReport(press(), 'refund', id), vet.decideReport(press(), 'replace', id)]);
  assert.equal(replies.length, 1, 'the second click is told it was handled');
  assert.equal(trust.report(id).status, 'refunded');
  assert.equal(suppliers.get('901').strikes, strikes + 1);
  assert.equal(codes.find('AUDIT-C0002-11111-22222-33333').status, 'available', 'nothing was sent as a replacement too');
});

test('an ETH payment already matched to another order does not hide a second one of the same amount', async () => {
  const t = Date.now();
  const add = (user) => orders.get(db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, coin, created_at, expires_at, status, provider, payment_id)
    VALUES (?, ?, 1, 500, 'eth', ?, ?, 'pending', 'wallet', 'eth:-:2000000000000000000:1')`).run(user, pid, t, t + 1e6).lastInsertRowid);
  const row = (hash) => ({ hash, to: process.env.ETH_ADDRESS, value: '2000000000000000000', timeStamp: String(Math.floor(t / 1000)), isError: '0', confirmations: '50' });
  wallet._test.setFetch(async () => new Response(JSON.stringify({ status: '1', message: 'OK', result: [row('0xnew'), row('0xold')] })));
  assert.equal(await wallet.check(add('ethA')), 'paid');
  assert.equal(await wallet.check(add('ethB')), 'paid');
  assert.equal(await wallet.check(add('ethC')), 'waiting', 'both transactions are used up');
});

test('the wallet cache stays bounded and keeps the newest answers', async () => {
  const { cache, CACHE_MAX, setFetch } = wallet._test;
  setFetch(async () => new Response('{}'));
  for (let i = 0; i < CACHE_MAX + 20; i++) await wallet.lib.getJson(`https://example.test/${i}`);
  assert.equal(cache.size, CACHE_MAX);
  assert.ok(cache.has(`https://example.test/${CACHE_MAX + 19}`));
  assert.ok(!cache.has('https://example.test/0'));
});

test('a Microsoft 5xx does not mark a token as working', async () => {
  ms._test.reset();
  ms.addTokens('WLID1.0=untested');
  ms._test.setFetch(async () => new Response('', { status: 503 }));
  assert.equal((await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')).state, 'unknown');
  assert.notEqual(ms.summary()[0].health, 'working');
  assert.ok(!ms.summary()[0].checkedAt);
  ms.removeTokens('all');
});

test('/stealemoji stops reading an image once it passes 256 KB', async () => {
  let sent = 0;
  let stopped = false;
  const big = () => new Response(new ReadableStream({
    pull(c) { sent += 65536; c.enqueue(new Uint8Array(65536)); },
    cancel() { stopped = true; },
  }), { headers: { 'content-type': 'image/png' } });
  emoji._test.setFetch(async () => big());
  assert.match((await emoji.getImage({ url: 'https://example.test/a.png' })).error, /over the 256 KB limit/);
  assert.ok(stopped && sent < 1024 * 1024, `stopped after ${sent} bytes`);
  emoji._test.setFetch(async (url) => (url.includes('size=128') ? big() : new Response(new Uint8Array(10), { headers: { 'content-type': 'image/png' } })));
  assert.equal((await emoji.getImage({ id: '123456789012345678', animated: false })).buf.length, 10, 'tries the next size down');
});
