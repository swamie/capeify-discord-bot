// A website cart with several capes in one order: from the shelf to the codes, the suppliers' money and the reports.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cart-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const config = require('../config.json');
config.store.maintenance = false;

const { products, codes, orders, suppliers, vouches, db } = require('../src/db');
const { withFee, buyerFee } = require('../src/fees');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const email = require('../src/store/email');
const skins = require('../src/store/skins');
const store = require('../src/store/server');
const { report, orderPage } = require('../src/store/report');

for (const k of ['logActions', 'logOrders', 'logSuppliers', 'vouches']) guild.set(k, k);
const posted = [];
const words = (x) => JSON.stringify(x);
const client = {
  user: { id: 'bot' },
  channels: { fetch: async (id) => ({ id, send: async (p) => { posted.push({ to: id, text: words(p) }); return { id: `m${posted.length}`, channelId: id }; } }) },
  users: { fetch: async (id) => ({ id, send: async (p) => { posted.push({ to: id, text: words(p) }); return {}; } }) },
};
codecheck.checkOrder = async () => ({ bad: [], unknown: [] });

let server;
let base;
before(async () => {
  server = store.createStore({
    client, screen: async () => ({ ok: true }),
    provider: { name: 'wallet', create: async (o) => ({ paymentId: `ltc:${o.id}:1`, address: `ltc1q${o.id}`, amount: '0.1', url: null }) },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
let ip = 0;
/** Two fresh capes: A sells for 100, 100 and 150 cents, B for 1000 and 1200. */
function shelf() {
  n++;
  const make = (name, supplier, list) => {
    const id = products.add(`${name}${n} Cape`, '', '');
    suppliers.setStatus(supplier, 'approved');
    list.forEach((cents, i) => codes.add(id, supplier, cents, [`${name}${n}-${i}-AAAAA-AAAAA`]));
    return id;
  };
  return { a: make('Alpha', 'supA', [100, 100, 150]), b: make('Beta', 'supB', [1000, 1200]) };
}
const buy = async (items, cents, extra = {}) => {
  const r = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': `10.1.0.${++ip}` },
    body: JSON.stringify({ items, coin: 'ltc', expectedTotalCents: cents, acceptTerms: true, ...extra }) });
  return { status: r.status, ...(await r.json()) };
};
const page = (token) => fetch(`${base}/api/order`, { headers: { 'x-order-token': token, 'x-real-ip': '10.2.0.1' } }).then((r) => r.json());
const held = (id) => db.prepare(`SELECT product_id pid, COUNT(*) n FROM codes WHERE order_id = ? AND status = 'reserved' GROUP BY 1 ORDER BY 1`).all(id).map((r) => [r.pid, r.n]);
const settle = () => new Promise((r) => setTimeout(r, 20));

test('one order takes the cheapest codes of each cape, with one service fee', async () => {
  const { a, b } = shelf();
  const sub = 100 + 100 + 1000;
  const r = await buy([{ productId: a, quantity: 2 }, { productId: b, quantity: 1 }], withFee(sub));
  assert.equal(r.status, 201);
  const o = orders.get(r.ref);
  assert.deepEqual([o.total_cents, o.fee_cents, o.quantity], [withFee(sub), buyerFee(sub), 3]);
  assert.deepEqual(held(o.id), [[a, 2], [b, 1]]);
  await settle();
  const v = await page(r.token);
  assert.equal(v.state, 'waiting');
  assert.deepEqual(v.items.map((i) => [i.product, i.quantity]), [[`Alpha${n} Cape`, 2], [`Beta${n} Cape`, 1]]);
  assert.equal(orders.release(o.id, 'cancelled'), true);
  assert.deepEqual(held(o.id), []);
});

test('if one cape is short, nothing is held', async () => {
  const { a, b } = shelf();
  assert.equal((await buy([{ productId: a, quantity: 1 }, { productId: b, quantity: 3 }], 99999)).error, 'out_of_stock');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM codes WHERE product_id IN (?, ?) AND status != 'available'`).get(a, b).n, 0);
});

test('a price that went up on any cape stops the order', async () => {
  const { a, b } = shelf();
  const r = await buy([{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }], withFee(1050));
  assert.deepEqual([r.status, r.error, r.totalCents], [409, 'price_changed', withFee(1100)]);
});

test('carts that make no sense are refused', async () => {
  const { a, b } = shelf();
  const one = { productId: a, quantity: 1 };
  for (const items of [[], [one, one], [{ productId: a, quantity: 0 }], [{ productId: a, quantity: -1 }, { productId: b, quantity: 2 }], [{ productId: a, quantity: 1.5 }], [null], [{ productId: a, quantity: 13 }, { productId: b, quantity: 13 }]]) {
    assert.equal((await buy(items, 5000)).error, 'bad_request', words(items));
  }
  assert.equal((await buy([one, { productId: 999999, quantity: 1 }], 5000)).error, 'not_found');
});

test('a page from before the cart can still order one cape', async () => {
  const { a } = shelf();
  const r = await buy(undefined, withFee(100), { productId: a, quantity: 1 });
  assert.equal(r.status, 201);
  assert.equal(orders.get(r.ref).items, null);
});

test('a code that fails its check is swapped for one of the same cape', () => {
  const { a, b } = shelf();
  const o = orders.reserveItems('web:swap', [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }], 'ltc', 30);
  const bad = db.prepare(`SELECT id FROM codes WHERE order_id = ? AND product_id = ?`).get(o.id, b).id;
  assert.ok(orders.swapBad(o.id, bad, true) > 0);
  assert.deepEqual(held(o.id), [[a, 1], [b, 1]]);
  assert.equal(orders.get(o.id).total_cents, withFee(1300));
  // No third Beta: the order must not be filled with an Alpha instead.
  const next = db.prepare(`SELECT id FROM codes WHERE order_id = ? AND product_id = ? AND status = 'reserved'`).get(o.id, b).id;
  assert.equal(orders.swapBad(o.id, next, false), null);
  assert.equal(orders.topUp(o.id), false);
  assert.equal(orders.fulfill(o.id).short, true);
  assert.equal(orders.get(o.id).status, 'pending');
});

test('a late payment holds the same capes again, all or none', () => {
  const { a, b } = shelf();
  const items = [{ productId: a, quantity: 1 }, { productId: b, quantity: 2 }];
  const o = orders.reserveItems('web:late', items, 'ltc', 30);
  orders.release(o.id, 'expired');
  const other = orders.reserve('web:other', b, 1, 'ltc', 30);
  assert.equal(orders.rereserve(o.id), false);
  assert.deepEqual(held(o.id), []);
  orders.release(other.id, 'cancelled');
  assert.equal(orders.rereserve(o.id), true);
  assert.deepEqual(held(o.id), [[a, 1], [b, 2]]);
  orders.release(o.id, 'cancelled');
});

test('delivery: each code says its cape, and each supplier is paid and told for their own', async () => {
  const { a, b } = shelf();
  const r = await buy([{ productId: a, quantity: 2 }, { productId: b, quantity: 1 }], withFee(1200));
  await settle();
  const was = (id) => suppliers.get(id).balance_cents;
  const [beforeA, beforeB] = [was('supA'), was('supB')];
  posted.length = 0;
  assert.equal(await shop.deliver(client, r.ref), 'delivered');
  const v = await page(r.token);
  assert.deepEqual(v.codes.map((c) => [c.cape, c.code.split('-')[0].toUpperCase()]).sort(), [[`Alpha${n} Cape`, `ALPHA${n}`], [`Alpha${n} Cape`, `ALPHA${n}`], [`Beta${n} Cape`, `BETA${n}`]].sort());
  const share = (cents) => Math.floor((cents * (100 - config.shop.houseCutPercent)) / 100);
  assert.deepEqual([was('supA') - beforeA, was('supB') - beforeB], [2 * share(100), share(1000)]);
  const toA = posted.filter((m) => m.to === 'supA').map((m) => m.text).join();
  const toB = posted.filter((m) => m.to === 'supB').map((m) => m.text).join();
  assert.ok(toA.includes(`Alpha${n}`) && !toA.includes(`Beta${n}`));
  assert.ok(toB.includes(`Beta${n}`) && !toB.includes(`Alpha${n}`));

  const o = orders.get(r.ref);
  assert.match(email._test.build(o).text, new RegExp(`Beta${n} Cape: BETA${n}-`, 'i'));
  assert.equal(orderPage(1).orders.find((x) => x.id === o.id).item, `3x mixed capes (2x Alpha${n} Cape, 1x Beta${n} Cape)`);
  assert.ok(await shop.webVouch(client, o, 'nice capes'));
  assert.match(vouches.public({ limit: 1 })[0].item, /^3x mixed capes/);

  // The service fee is split over the capes and none of it goes missing.
  const kept = (id) => report(7).capes.find((c) => c.productId === id).keptCents;
  assert.equal(kept(a) + kept(b), o.total_cents - 2 * share(100) - share(1000));
  assert.ok(kept(b) > kept(a));
});

test('a bad code is replaced by the same cape, never by the first one in the order', () => {
  const { a, b } = shelf();
  suppliers.setStatus('supC', 'approved');
  codes.add(b, 'supC', 900, [`SPARE${n}-AAAAA-AAAAA`]);
  const o = orders.reserveItems('web:replace', [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }], 'ltc', 30);
  orders.fulfill(o.id);
  const list = shop.orderCodes(o.id);
  const r = shop.replaceCode(o.id, list.findIndex((c) => c.product_id === b) + 1);
  if (r.error) assert.match(r.error, /no other code/); // supC's was the cheapest, so it was the one sold
  else assert.equal(db.prepare('SELECT product_id p FROM codes WHERE id = ?').get(shop.orderCodes(o.id).at(-1).id).p, b);
  assert.ok(shop.orderCodes(o.id).filter((c) => c.product_id === a).length === 1);
});

test('try it on: skins come from Mojang only, and bad names never leave the server', async () => {
  const asked = [];
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);
  const pack = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
  let skinUrl = 'http://textures.minecraft.net/texture/abc123';
  skins._test.setFetch(async (url) => {
    asked.push(url);
    const ok = (x) => ({ ok: true, status: 200, json: async () => x, arrayBuffer: async () => png });
    if (url.includes('/lookup/name/nobody')) return { ok: false, status: 404 };
    if (url.includes('/lookup/name/')) return ok({ id: 'f00d', name: 'Steve' });
    if (url.includes('sessionserver')) return ok({ properties: [{ name: 'textures', value: pack({ textures: { SKIN: { url: skinUrl, metadata: { model: 'slim' } } } }) }] });
    return ok();
  });
  const ask = (name, from) => fetch(`${base}/api/skin?name=${encodeURIComponent(name)}`, { headers: { 'x-real-ip': from } }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const got = await ask('steve', '10.3.0.1');
  assert.deepEqual([got.status, got.name, got.slim], [200, 'Steve', true]);
  assert.ok(got.skin.startsWith('data:image/png;base64,'));
  assert.ok(asked.every((u) => /^https:\/\/(api\.minecraftservices|sessionserver\.mojang)\.com\/|^https:\/\/textures\.minecraft\.net\//.test(u)));
  const count = asked.length;
  await ask('STEVE', '10.3.0.1');
  for (const bad of ['', '../x', 'a b', 'x'.repeat(17), 'http://x']) assert.equal((await ask(bad, '10.3.0.1')).error, 'bad_name');
  assert.equal(asked.length, count, 'remembered, and nothing asked for bad names');
  assert.equal((await ask('nobody', '10.3.0.1')).error, 'no_player');
  skinUrl = 'http://169.254.169.254/latest';
  assert.equal((await ask('other', '10.3.0.1')).error, 'no_skin');
  assert.ok(!asked.some((u) => u.includes('169.254')));
  for (let i = 0; i < 25; i++) await ask('steve', '10.3.0.9');
  assert.equal((await ask('steve', '10.3.0.9')).status, 429);
});

test('try it on: a busy Mojang is asked again, one lookup serves everyone, and a failure is remembered for a bit', async () => {
  let calls = 0;
  let busy = 1;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);
  skins._test.setFetch(async (url) => {
    calls++;
    if (busy-- > 0) return { ok: false, status: 429 };
    if (url.includes('/lookup/name/')) return { ok: true, status: 200, json: async () => ({ id: 'f00d', name: 'Busy' }) };
    if (url.includes('sessionserver')) return { ok: true, status: 200, json: async () => ({ properties: [{ name: 'textures', value: Buffer.from(JSON.stringify({ textures: { SKIN: { url: 'http://textures.minecraft.net/texture/ab12' } } })).toString('base64') }] }) };
    return { ok: true, status: 200, arrayBuffer: async () => png };
  });
  const all = await Promise.all(Array.from({ length: 20 }, () => skins.skinOf('busy')));
  assert.ok(all.every((x) => x.name === 'Busy'));
  assert.equal(calls, 4, 'one refusal, then the three requests, once for all twenty');
  busy = 1000; calls = 0;
  for (let i = 0; i < 5; i++) await assert.rejects(skins.skinOf('down'));
  assert.equal(calls, 3);
});

test('an automatic vouch only lists the capes the buyer kept', async () => {
  const { a, b } = shelf();
  db.prepare(`UPDATE codes SET status = 'removed' WHERE product_id = ? AND price_cents = 1200`).run(b);
  const o = orders.reserveItems('web:auto', [{ productId: a, quantity: 2 }, { productId: b, quantity: 1 }], 'ltc', 30, { source: 'web' });
  orders.fulfill(o.id);
  assert.match(shop.replaceCode(o.id, shop.orderCodes(o.id).findIndex((c) => c.product_id === b) + 1).error, /no other code/);
  const at = config.shop.autoVouchHours * 3600000;
  db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(Date.now() - at - 1000, o.id);
  require('../src/db').setting.set('autovouch.from', 1);
  posted.length = 0;
  await shop.autoVouches(client);
  const card = posted.find((m) => m.to === 'vouches' && m.text.includes(`Alpha${n}`));
  assert.ok(card && !card.text.includes(`Beta${n}`) && !card.text.includes('mixed'));
});

test('every cape in the shop has its whole texture, and only those files are served', async () => {
  const list = (await fetch(`${base}/api/catalog`).then((r) => r.json())).products.filter((p) => config.defaultProducts.some((d) => d.name === p.name));
  assert.ok(list.length >= 8);
  for (const p of list) {
    assert.ok(p.full, p.name);
    const r = await fetch(base + p.full);
    assert.deepEqual([r.status, r.headers.get('content-type')], [200, 'image/png']);
  }
  assert.equal((await fetch(`${base}/capes/..%2Fapp.js`)).status, 404);
});

test('a replaced picture gets a new address, so nobody keeps seeing the old one', async () => {
  const file = path.join(__dirname, '..', 'src', 'store', 'public', 'capes', 'home.png');
  const { atime, mtime } = fs.statSync(file);
  const address = async () => (await fetch(`${base}/api/catalog`).then((r) => r.json())).products.find((p) => p.key === 'home').full;
  const was = await address();
  try {
    fs.utimesSync(file, atime, new Date(mtime.getTime() + 5000));
    assert.notEqual(await address(), was);
  } finally { fs.utimesSync(file, atime, mtime); }
});
