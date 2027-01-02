// What one visitor, or a script, can take from the website without ever paying: codes, payment checks and staff pings.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-storelimits-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const config = require('../config.json');
config.store.maintenance = false;

const { products, codes, orders, setting, db } = require('../src/db');
const { withFee } = require('../src/fees');
const guild = require('../src/guild');
const payments = require('../src/payments');
const shop = require('../src/features/shop');
const store = require('../src/store/server');

guild.set('logActions', 'actions');
guild.set('logOrders', 'orders');
guild.set('staffRole', '777');
const HOUR = 3600000;
const sent = [];
const alerts = [];
const client = {
  channels: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ to: id, text: JSON.stringify(p.components) }); return { id: `m${sent.length}`, channelId: id }; } }) },
  users: { fetch: async () => null },
};
const pings = () => sent.filter((m) => m.to === 'actions').length;

let server;
let base;
before(async () => {
  server = store.createStore({
    client,
    screen: async () => ({ ok: true }),
    provider: { name: 'wallet', create: async (o) => ({ paymentId: `ltc:${o.id}:1`, address: 'ltc1qtest', amount: '0.01', url: null }) },
    problem: (o, message) => shop.webProblem(client, o, message),
    alert: (text) => alerts.push(text),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let pid;
beforeEach(() => {
  store._test.resetLimits();
  db.exec("DELETE FROM codes; DELETE FROM orders; DELETE FROM settings WHERE key LIKE 'latepay.%'");
  sent.length = 0;
  pid = products.add(`Limit Cape ${Math.random()}`, '', '');
  codes.add(pid, 'sup', 100, Array.from({ length: 300 }, (_, i) => `LIMIT-${pid}-${i}`));
});

const post = (p, body, ip, token = '') => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip, 'x-order-token': token }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, ...(await r.json()) }));
/** Checks out as ip, whatever it did in the last ten minutes. */
const checkout = async (ip, quantity = 1) => {
  store._test.resetLimits();
  const r = await post('/api/checkout', { productId: pid, quantity, coin: 'ltc', expectedTotalCents: withFee(100 * quantity), acceptTerms: true }, ip);
  await new Promise((res) => setTimeout(res, 3));
  return r;
};
const got = (r) => (r.status === 201 ? 201 : r.error);
const free = () => products.cheapest(pid, 1000).length;
/** Orders already in the database: made by ip's visitor, or by someone else. */
function past(n, { like = null, ago = HOUR, ...f } = {}) {
  const row = { user_id: '', product_id: pid, quantity: 1, total_cents: 150, coin: 'ltc', status: 'cancelled', provider: 'wallet', source: 'web', created_at: Date.now() - ago, expires_at: 1, ended_at: Date.now() - ago,
    web_ip_hash: like ? orders.get(like).web_ip_hash : 'someone', ...f };
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = { ...row, user_id: `web:p${Math.random()}` };
    const id = Number(db.prepare(`INSERT INTO orders (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`).run(...Object.values(r)).lastInsertRowid);
    orders.update(id, { payment_id: `ltc:${id}:1` });
    ids.push(id);
  }
  return ids;
}

test('every address in one IPv6 /64 is the same visitor, and so is one IPv4 address however it is written', async () => {
  const net = ['2001:db8:1:2::1', '2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:0DB8:0001:0002:0:0:0:9'];
  assert.deepEqual([got(await checkout(net[0])), got(await checkout(net[1])), got(await checkout(net[2]))], [201, 201, 'too_many_open']);
  assert.equal(got(await checkout('2001:db8:1:3::1')), 201, 'the /64 next to it is someone else');
  assert.equal(got(await checkout('2001:db8::1')), 201);

  assert.deepEqual([got(await checkout('203.0.113.9')), got(await checkout('::ffff:203.0.113.9')), got(await checkout('::ffff:cb00:7109'))], [201, 201, 'too_many_open']);

  store._test.resetLimits();
  const tries = [];
  for (let i = 0; i < 7; i++) tries.push((await post('/api/checkout', {}, `2001:db8:9:9::${i + 1}`)).status);
  assert.deepEqual(tries, [400, 400, 400, 400, 400, 400, 429], 'the ten minute limit counts the /64 too');
});

test('unpaid website orders hold at most 25 codes for one visitor', async () => {
  assert.equal(got(await checkout('198.51.100.1', 15)), 201);
  assert.equal(got(await checkout('198.51.100.1', 11)), 'too_many_open');
  assert.equal(free(), 285);
  assert.equal(got(await checkout('198.51.100.1', 10)), 201);
  assert.equal(got(await checkout('198.51.100.2', 25)), 201, 'someone else can still buy');
});

test('unpaid website orders hold at most 100 codes together, paid ones do not count', async () => {
  const ids = [];
  for (let i = 1; i <= 4; i++) ids.push((await checkout(`198.51.100.${i}`, 25)).ref);
  assert.deepEqual(alerts, []);
  assert.equal(got(await checkout('198.51.100.9')), 'busy');
  assert.equal(got(await checkout('198.51.100.8')), 'busy');
  assert.equal(alerts.length, 1, 'staff hear about it once, not for every buyer turned away');
  assert.match(alerts[0], /4 unpaid orders holding 100 codes/);
  assert.equal(free(), 200, 'the rest of the shelf is left for Discord');
  assert.ok(orders.reserve('discord-buyer', pid, 25, 'ltc', 30));
  orders.update(ids[0], { pay_seen_at: Date.now(), last_status: 'confirming' });
  assert.equal(got(await checkout('198.51.100.9', 25)), 201);
  assert.equal(got(await checkout('198.51.100.10')), 'busy');
});

test('a visitor can leave 20 orders unpaid in a day, counted in the database, and paid ones do not count', async () => {
  const first = await checkout('198.51.100.1');
  await post('/api/order/cancel', {}, '198.51.100.1', first.token);
  past(18, { like: first.ref });
  past(5, { like: first.ref, ago: 25 * HOUR });
  past(5, { like: first.ref, pay_seen_at: 1 });
  past(5, { like: first.ref, status: 'delivered' });
  const twentieth = await checkout('198.51.100.1');
  assert.equal(got(twentieth), 201);
  orders.release(twentieth.ref, 'expired');
  assert.equal(got(await checkout('198.51.100.1')), 'too_many_unpaid');
  assert.equal(got(await checkout('198.51.100.2')), 201);
  const copy = await fetch(`${base}/api/copy`).then((r) => r.json());
  assert.ok(copy.too_many_unpaid);
});

test('the website takes no more orders once 400 went unpaid in a day, well under the 999 amounts a coin has per price', async () => {
  past(399);
  past(50, { source: 'discord' });
  const last = await checkout('198.51.100.1');
  assert.equal(got(last), 201);
  orders.release(last.ref, 'cancelled');
  assert.equal(got(await checkout('198.51.100.2')), 'busy');
  assert.ok(orders.reserve('discord-buyer', pid, 1, 'ltc', 30), 'Discord is not affected');
});

test('without a payment, a visitor gets 2 messages to staff a day and everyone together 10', async () => {
  const ask = async (ip) => { const { token, ref } = await checkout(ip); const r = await post('/api/order/problem', { message: 'hi' }, ip, token); orders.release(ref, 'cancelled'); return r.status === 200 ? 200 : r.error; };
  assert.deepEqual([await ask('198.51.100.1'), await ask('198.51.100.1'), await ask('198.51.100.1')], [200, 200, 'too_many_messages']);
  assert.equal(pings(), 2);
  for (let i = 2; i <= 9; i++) assert.equal(await ask(`198.51.100.${i}`), 200);
  assert.equal(await ask('198.51.100.50'), 'too_many_messages');
  assert.equal(pings(), 10);

  // A payment seen, on hold, paid after it ended or delivered: always gets through.
  for (const f of [{ pay_seen_at: 1 }, { pay_seen_at: 1, last_status: 'check_hold' }, { pay_seen_at: 1, status: 'cancelled' }, { pay_seen_at: 1, status: 'paid_no_stock' }, { status: 'delivered', paid_at: 1 }]) {
    const { token, ref } = await checkout('198.51.100.60');
    orders.update(ref, f);
    assert.equal((await post('/api/order/problem', { message: 'hi' }, '198.51.100.60', token)).status, 200, JSON.stringify(f));
    orders.update(ref, { status: 'cancelled', pay_seen_at: 1 });
  }
  const late = await checkout('198.51.100.60');
  orders.release(late.ref, 'cancelled');
  setting.set(`latepay.${late.ref}`, '1');
  assert.equal((await post('/api/order/problem', { message: 'hi' }, '198.51.100.60', late.token)).status, 200, 'paid after it was cancelled');

  db.prepare('UPDATE orders SET web_problem_at = web_problem_at - ?').run(25 * HOUR);
  assert.equal(await ask('198.51.100.1'), 200, 'a day later it works again');
});

/** Runs payment polls with every lookup written down. paidId: the order the chain has a payment for. */
async function polls(n, paidId = null) {
  const { check } = payments.providers.wallet;
  const { now } = Date;
  const looks = [];
  let skip = 0;
  Date.now = () => now() + skip;
  payments.providers.wallet.check = async (o) => { looks.at(-1).push(o.id); return o.id === paidId ? 'paid' : 'waiting'; };
  try {
    for (let i = 0; i < n; i++) { looks.push([]); await shop.pollPayments(client); skip += 20000; }
  } finally {
    Date.now = now;
    payments.providers.wallet.check = check;
  }
  return looks;
}

test('the payment poll looks at open orders first and at 10 ended ones a pass, longest ago first, and misses none', async () => {
  const ended = past(35, { ago: 10 * HOUR });
  ended.forEach((id, i) => orders.update(id, { ended_at: Date.now() - (i + 1) * 60000 }));
  const open = [(await checkout('198.51.100.1')).ref, (await checkout('198.51.100.2')).ref];
  const looks = await polls(8);
  for (const pass of looks) {
    assert.deepEqual(pass.slice(0, 2), open);
    assert.ok(pass.length <= 12);
  }
  assert.deepEqual(looks.slice(0, 4).flatMap((p) => p.slice(2)), [...ended].reverse(), 'the one waiting longest first');
  assert.deepEqual(looks.slice(4, 6).map((p) => p.length), [2, 2], 'none is looked at twice in two minutes');
  assert.deepEqual(looks[6].slice(2).sort((a, b) => b - a), [...ended].reverse().slice(0, 10), 'then round again');
});

test('coins that share one lookup are all checked every two minutes, however many orders ended', async () => {
  past(30);
  const usdt = past(150, { coin: 'usdt' });
  const [first, , , , , , again] = await polls(7);
  assert.deepEqual(first.filter((id) => usdt.includes(id)).length, 150);
  assert.equal(first.length, 160, 'and 10 of the LTC ones');
  assert.deepEqual(again.filter((id) => usdt.includes(id)).length, 150);
});

test('a late payment is found behind 400 ended orders', async () => {
  past(200, { ago: 3 * HOUR });
  const late = await checkout('198.51.100.1');
  orders.release(late.ref, 'cancelled', { unpaid: true });
  past(200, { ago: 2 * HOUR });
  await polls(41, late.ref);
  assert.ok(orders.get(late.ref).pay_seen_at, 'the payment was seen');
  assert.equal(setting.get(`latepay.${late.ref}`), null);
});
