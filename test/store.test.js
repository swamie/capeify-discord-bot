// Website store tests: shared stock with Discord, no double sales, private order pages.
// Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-store-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
delete process.env.STORE_ORIGIN;

const dbm = require('../src/db');
const { withFee } = require('../src/fees');
const { products, orders, codes, db } = dbm;
const store = require('../src/store/server');
const config = require('../config.json');

// config.json ships with the website in maintenance. These tests cover the store itself, so it starts open.
config.store.maintenance = false;

let server;
let base;
let logs = [];
const provider = {
  name: 'wallet',
  qrFile: () => path.join(dir, 'none.png'),
  async create(o) {
    return { paymentId: `ltc:${o.id}:1000`, address: `ltc1qtest${o.id}`, amount: '0.01', url: null };
  },
};
const screenResult = { ok: true };

before(async () => {
  server = store.createStore({ screen: async () => screenResult, provider, log: (s) => logs.push(s) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
/** A fresh product with the given code prices, so tests don't share stock. */
function shelf(prices) {
  const id = products.add(`Test Cape ${++seq}`, '', '');
  prices.forEach((p, i) => codes.add(id, `sup${i % 3}`, p, [`CODE-${seq}-${i}-${Math.random().toString(36).slice(2)}`]));
  return id;
}
const post = (p, body, headers = {}) => {
  const b = p === '/api/checkout' && body.acceptTerms === undefined ? { ...body, acceptTerms: true } : body;
  return fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(b) });
};
const getOrder = (token) => fetch(`${base}/api/order`, { headers: { 'x-order-token': token } });
let ipN = 0;
/** Each test pretends to be a different visitor so the per-IP limits don't leak between tests. */
function asVisitor() {
  process.env.STORE_TRUST_PROXY = '1';
  return { 'x-real-ip': `10.0.0.${++ipN}` };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('website shows the same lowest price and stock as the Discord shop', async () => {
  const pid = shelf([500, 300, 300, 900]);
  const res = await fetch(`${base}/api/catalog`).then((r) => r.json());
  const p = res.products.find((x) => x.id === pid);
  const discord = products.stock().find((x) => x.id === pid);
  assert.equal(p.minPrice, withFee(discord.min_price), 'shown with the service fee included');
  assert.equal(p.minPrice, withFee(300));
  assert.equal(p.stock, discord.stock);
  assert.deepEqual(p.prices, products.cheapest(pid, 25).map((c) => c.price_cents));
});

test('capes are listed in the same order as the Discord shop panel, sold out ones last', async () => {
  const shop = require('../src/features/shop');
  shelf([700]);
  shelf([4000, 90]);
  shelf([700]);
  shelf([90000]);
  const { products: list } = await fetch(`${base}/api/catalog`).then((r) => r.json());
  const inStock = list.filter((p) => p.stock);
  const panel = JSON.parse(JSON.stringify(shop.shopPanel().payload().components));
  const menu = JSON.stringify(panel).match(/"options":(\[.*?\])/)[1];
  assert.deepEqual(inStock.map((p) => String(p.id)), JSON.parse(menu.replace(/,"emoji":\{[^}]*\}/g, '')).map((o) => o.value));
  const prices = inStock.map((p) => p.minPrice);
  assert.deepEqual(prices, [...prices].sort((a, b) => b - a), 'most expensive first');
  assert.ok(list.slice(inStock.length).every((p) => p.stock === 0) && list.length > inStock.length);
});

test('old links: /reviews moved to the vouches, creator links go home, unknown API paths do not', async () => {
  const go = async (p) => { const r = await fetch(base + p, { redirect: 'manual' }); return [r.status, r.headers.get('location')]; };
  assert.deepEqual(await go('/reviews'), [301, '/vouches']);
  assert.deepEqual(await go('/jooonah'), [302, '/']);
  assert.deepEqual(await go('/some/other/page?x=1'), [302, '/']);
  const api = await fetch(`${base}/api/nope`);
  assert.equal(api.status, 404);
  assert.equal((await api.json()).error, 'not_found');
});

test('last code: a website order blocks a Discord order', async () => {
  const pid = shelf([250]);
  const r = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(250) }, asVisitor());
  assert.equal(r.status, 201);
  assert.equal(orders.reserve('discord-user-1', pid, 1, 'ltc', 30), null, 'Discord must not get the code the website holds');
  const cat = await fetch(`${base}/api/catalog`).then((x) => x.json());
  assert.equal(cat.products.find((x) => x.id === pid).stock, 0);
});

test('last code: a Discord order blocks a website order', async () => {
  const pid = shelf([250]);
  assert.ok(orders.reserve('discord-user-2', pid, 1, 'ltc', 30));
  const r = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(250) }, asVisitor());
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, 'out_of_stock');
});

test('website and Discord racing from separate processes never share a code', async () => {
  const N = 40;
  const pid = shelf(Array.from({ length: N }, (_, i) => 100 + (i % 7)));
  const worker = (who) => new Worker(`
    const { workerData, parentPort } = require('node:worker_threads');
    const { orders } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db.js'))});
    let won = 0, lost = 0;
    for (let i = 0; i < 200; i++) {
      let o = null;
      try {
        o = orders.reserve(workerData.who + ':' + i, workerData.pid, 1, 'ltc', 30, workerData.who === 'web' ? { source: 'web' } : {});
      } catch (e) { if (!/race|not available|busy|locked/.test(e.message)) throw e; }
      if (o) won++; else lost++;
    }
    parentPort.postMessage({ won, lost });`, { eval: true, workerData: { who, pid }, env: process.env });
  const run = (w) => new Promise((res, rej) => { w.on('message', res); w.on('error', rej); });
  const [web, discord] = await Promise.all([run(worker('web')), run(worker('discord'))]);
  assert.equal(web.won + discord.won, N, 'every code reserved exactly once in total');
  const rows = db.prepare(`SELECT id, order_id FROM codes WHERE product_id = ?`).all(pid);
  assert.ok(rows.every((r) => r.order_id), 'all codes reserved');
  assert.equal(new Set(rows.map((r) => r.order_id)).size, N, 'no two codes in one single-code order');
  const perOrder = db.prepare(`SELECT o.id, COUNT(c.id) n FROM orders o JOIN codes c ON c.order_id = o.id WHERE o.product_id = ? GROUP BY o.id`).all(pid);
  assert.ok(perOrder.every((r) => r.n === 1));
});

test('the database refuses to hand a held or sold code to another order', () => {
  const pid = shelf([100]);
  const a = orders.reserve('u-a', pid, 1, 'ltc', 30);
  const code = db.prepare('SELECT id FROM codes WHERE order_id = ?').get(a.id);
  assert.throws(() => db.prepare(`UPDATE codes SET status = 'reserved', order_id = 999999 WHERE id = ?`).run(code.id), /not available/);
  assert.throws(() => db.prepare(`UPDATE codes SET status = 'sold', order_id = 999999 WHERE id = ?`).run(code.id), /another order/);
  orders.fulfill(a.id);
  assert.throws(() => db.prepare(`UPDATE codes SET order_id = 999999 WHERE id = ?`).run(code.id), /cannot move/);
  assert.equal(orders.rereserve(a.id), false, 'no stock left to re-reserve');
});

test('price went up between page load and checkout: nothing is reserved', async () => {
  const pid = shelf([200, 200]);
  const r = await post('/api/checkout', { productId: pid, quantity: 2, coin: 'ltc', expectedTotalCents: withFee(300) }, asVisitor());
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.error, 'price_changed');
  assert.equal(body.totalCents, withFee(400));
  assert.equal(products.cheapest(pid, 5).length, 2, 'codes still on the shelf');
});

test('private order page: payment screen, codes only after delivery, only with the token', async () => {
  const pid = shelf([150, 150]);
  const r = await post('/api/checkout', { productId: pid, quantity: 2, coin: 'ltc', expectedTotalCents: withFee(300) }, asVisitor());
  const { token, ref } = await r.json();
  await settle();
  const row = orders.get(ref);
  assert.equal(row.source, 'web');
  assert.notEqual(row.web_token_hash, token, 'only a hash of the link is stored');
  assert.ok(!JSON.stringify(row).includes(token));

  let v = await getOrder(token).then((x) => x.json());
  assert.equal(v.state, 'waiting');
  assert.equal(v.address, `ltc1qtest${ref}`);
  assert.ok(v.qr.startsWith('data:image/png;base64,'));
  assert.equal(v.codes, undefined, 'no codes before payment');
  assert.deepEqual([v.subtotalCents, v.feeCents, v.totalCents], [300, withFee(300) - 300, withFee(300)]);
  assert.equal(v.confirmations, 1);
  assert.deepEqual([v.canVouch, v.vouched, v.problemSent], [false, false, false]);

  assert.equal((await getOrder('x'.repeat(43))).status, 404);
  assert.equal((await fetch(`${base}/api/order`)).status, 404);

  orders.update(ref, { pay_seen_at: Date.now(), last_status: 'confirming' });
  v = await getOrder(token).then((x) => x.json());
  assert.equal(v.state, 'confirming');
  assert.equal(v.timerStopped, true);
  assert.equal(v.canCancel, false);

  orders.fulfill(ref);
  v = await getOrder(token).then((x) => x.json());
  assert.equal(v.state, 'delivered');
  assert.equal(v.codes.length, 2);
  assert.ok(v.codes.every((c) => /^CODE-/.test(c.code)));
  assert.ok(!logs.some((l) => /CODE-/.test(l)), 'codes never reach the staff log');
});

test('buyer can cancel before paying and the codes go straight back', async () => {
  const pid = shelf([120]);
  const h = asVisitor();
  const { token } = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(120) }, h).then((x) => x.json());
  await settle();
  assert.equal(products.cheapest(pid, 1).length, 0);
  const c = await post('/api/order/cancel', {}, { ...h, 'x-order-token': token });
  assert.equal(c.status, 200);
  assert.equal(products.cheapest(pid, 1).length, 1);
  assert.ok(orders.reserve('discord-after-cancel', pid, 1, 'ltc', 30), 'Discord can buy it now');
});

test('failed code check cancels the website order and frees the shelf', async () => {
  const pid = shelf([130]);
  screenResult.ok = false;
  const { token } = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(130) }, asVisitor()).then((x) => x.json());
  await settle();
  screenResult.ok = true;
  const v = await getOrder(token).then((x) => x.json());
  assert.equal(v.state, 'cancelled');
  assert.equal(v.reason, 'out_of_stock');
});

test('one visitor cannot hold the whole shelf', async () => {
  const pid = shelf([100, 100, 100, 100, 100]);
  const h = asVisitor();
  const codesSeen = [];
  for (let i = 0; i < 3; i++) codesSeen.push((await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(100) }, h)).status);
  assert.deepEqual(codesSeen, [201, 201, 429]);
  assert.equal(products.cheapest(pid, 5).length, 3);
});

test('cross-site POSTs are refused', async () => {
  const pid = shelf([100]);
  const r = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(100) }, { ...asVisitor(), origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const form = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'productId=1' });
  assert.equal(form.status, 403);
});

test('bad input is rejected', async () => {
  const pid = shelf([100]);
  for (const body of [{ productId: pid, quantity: 0, coin: 'ltc', expectedTotalCents: withFee(100) }, { productId: pid, quantity: 1, coin: 'doge', expectedTotalCents: withFee(100) }, { productId: pid, quantity: 999, coin: 'ltc', expectedTotalCents: withFee(100) }]) {
    assert.equal((await post('/api/checkout', body, asVisitor())).status, 400);
  }
});

test('pages are served with strict security headers and no em dashes', async () => {
  for (const p of ['/', '/checkout', '/order', '/vouches']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    const html = await r.text();
    assert.ok(!html.includes('—'));
    assert.ok(!/\{\{|\[web\./.test(html), 'every copy key exists in content.md');
  }
  const copy = await fetch(`${base}/api/copy`).then((r) => r.json());
  assert.ok(Object.values(copy).every((s) => !s.includes('—')));
});

test('website orders are not swept up as half-opened Discord orders', () => {
  assert.ok(orders.webUnpaid().open > 0, 'there are open website orders with no ticket');
  assert.equal(orders.halfOpened(Date.now()).filter((o) => o.source === 'web').length, 0);
});

test('terms must be accepted', async () => {
  const pid = shelf([100]);
  const r = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(100), acceptTerms: false }, asVisitor());
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'terms');
});

test('old site links still work: capes have their short key', async () => {
  const cat = await fetch(`${base}/api/catalog`).then((r) => r.json());
  const home = cat.products.find((p) => p.name === 'Home Cape');
  assert.equal(home.key, 'home');
  assert.ok(home.texture);
  assert.deepEqual(cat.vouches, { count: 0, latest: [] }, 'no vouches yet means none are shown, never made up ones');
});

test('email delivery: needs a valid email, and sends the codes once after delivery', async () => {
  const email = require('../src/store/email');
  process.env.RESEND_API_KEY = 're_test';
  const sent = [];
  email._test.setFetch(async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true }; });
  try {
    const pid = shelf([200]);
    const h = asVisitor();
    const bad = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(200), email: 'nope' }, h);
    assert.equal(bad.status, 400);
    const { token, ref } = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(200), email: 'Buyer@Example.com' }, h).then((x) => x.json());
    await settle();
    assert.equal(orders.get(ref).web_email, 'buyer@example.com');
    const v = await getOrder(token).then((x) => x.json());
    assert.equal(v.email, 'b***@example.com');
    assert.equal(await email.sendCodes(ref), false, 'nothing is sent before delivery');
    orders.fulfill(ref);
    assert.equal(await email.sendCodes(ref), true);
    assert.equal(await email.sendCodes(ref), false, 'only once');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body.to, ['buyer@example.com']);
    assert.match(sent[0].body.text, /CODE-/);
    assert.ok(sent[0].body.text.includes(`/order#${token}`), 'email links back to the private order page');
    assert.ok(!sent[0].body.text.includes('\u2014'));
  } finally {
    delete process.env.RESEND_API_KEY;
  }
});

async function inMaintenance(fn) {
  config.store.maintenance = true;
  try {
    await fn();
  } finally {
    config.store.maintenance = false;
  }
}

test('maintenance: every public page is the maintenance page, with 503 and Retry-After', async () => {
  await inMaintenance(async () => {
    for (const p of ['/', '/index.html', '/checkout', '/vouches', '/reviews', '/?cape=home', '/creators/x.jpg', '/no-such-page']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 503, p);
      assert.ok(Number(r.headers.get('retry-after')) > 0, `${p} has Retry-After`);
      assert.match(r.headers.get('content-type'), /text\/html/);
      assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
      const html = await r.text();
      assert.ok(html.includes('We&#39;re working on the new site'), p);
      assert.ok(html.includes('href="https://discord.gg/capeify"'), 'button to the Discord');
      assert.ok(html.includes('src="/favicon.svg"') && html.includes('Cape<span class="blue">ify</span>'), 'Capeify logo');
      assert.ok(!/\{\{|\[web\./.test(html), 'every copy key exists in content.md');
      assert.ok(!html.includes('\u2014'));
    }
    for (const f of ['/base.css', '/style.css', '/favicon.svg']) assert.equal((await fetch(base + f)).status, 200, `${f} loads for the maintenance page`);
  });
  assert.equal((await fetch(base + '/')).status, 200, 'the shop is back when the switch is off');
});

test('maintenance: new website orders and the catalog are refused on the server', async () => {
  const pid = shelf([100]);
  await inMaintenance(async () => {
    const r = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(100) }, asVisitor());
    assert.equal(r.status, 503);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    const body = await r.json();
    assert.equal(body.error, 'maintenance');
    assert.ok(body.message);
    assert.equal(products.cheapest(pid, 1).length, 1, 'nothing was reserved');
    const cat = await fetch(`${base}/api/catalog`);
    assert.equal(cat.status, 503);
    assert.equal((await cat.json()).error, 'maintenance');
    assert.equal((await fetch(`${base}/api/vouches`)).status, 503);
  });
});

test('maintenance: an order opened before the switch still loads, can be followed and gets its codes', async () => {
  const shop = require('../src/features/shop');
  const pid = shelf([140]);
  const { token, ref } = await post('/api/checkout', { productId: pid, quantity: 1, coin: 'ltc', expectedTotalCents: withFee(140) }, asVisitor()).then((x) => x.json());
  await settle();
  await inMaintenance(async () => {
    const pageRes = await fetch(`${base}/order`);
    assert.equal(pageRes.status, 200);
    assert.match(await pageRes.text(), /order\.js/);
    for (const f of ['/order.js', '/common.js', '/base.css', '/style.css']) assert.equal((await fetch(base + f)).status, 200, f);
    assert.equal((await fetch(`${base}/api/copy`)).status, 200);

    let v = await getOrder(token).then((x) => x.json());
    assert.equal(v.state, 'waiting');
    assert.equal(v.address, `ltc1qtest${ref}`);

    orders.update(ref, { pay_seen_at: Date.now(), last_status: 'confirming' });
    v = await getOrder(token).then((x) => x.json());
    assert.equal(v.state, 'confirming');

    // The same delivery the bot's payment loop runs once the payment confirms.
    const client = { channels: { fetch: async () => null }, users: { fetch: async () => ({ send: async () => ({}) }) } };
    assert.equal(await shop.deliver(client, ref, { force: true }), 'delivered');
    v = await getOrder(token).then((x) => x.json());
    assert.equal(v.state, 'delivered');
    assert.equal(v.codes.length, 1);
    assert.match(v.codes[0].code, /^CODE-/);
  });
});

test('every cape on sale has its own picture', () => {
  for (const name of ['Aurora Cape', 'Builder Cape', "Crafter's Cape", 'Copper Cape', 'Experience Cape', 'Followers Cape', 'Home Cape', 'Menace Cape', 'Moonlight Trail', 'Purple Heart Cape']) {
    if (!products.all().some((p) => p.name === name)) products.add(name, '', '');
  }
  const list = store.catalog().filter((p) => /Cape$|Trail$/.test(p.name) && p.texture);
  assert.ok(list.length >= 10);
  assert.equal(new Set(list.map((p) => p.texture.join())).size, list.length);
});
