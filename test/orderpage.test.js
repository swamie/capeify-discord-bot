// The buyer's order page: the real order.html and order.js against the real store server, in a small stand-in for a browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-orderpage-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const config = require('../config.json');
config.store.maintenance = false;

const { products, codes, orders, setting, db } = require('../src/db');
const { withFee } = require('../src/fees');
const wallet = require('../src/payments/wallet');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const store = require('../src/store/server');
const PUBLIC = path.join(__dirname, '..', 'src', 'store', 'public');

for (const k of ['logActions', 'logOrders', 'logSuppliers']) guild.set(k, k);
const sent = [];
const client = {
  channels: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ id, p }); return { id: `m${sent.length}`, channelId: id }; } }) },
  users: { fetch: async () => null },
};

let server;
let base;
before(async () => {
  server = store.createStore({
    client,
    screen: async () => ({ ok: true }),
    provider: { name: 'wallet', create: async (o) => ({ paymentId: `ltc:${o.id}:12500000`, address: `ltc1qpage${o.id}`, amount: '0.125', url: null }) },
    problem: (o, message) => shop.webProblem(client, o, message),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
async function webOrder(quantity = 1) {
  n++;
  const pid = products.add(`Page Cape ${n}`, '', '');
  codes.add(pid, `sup${n}`, 1000, Array.from({ length: quantity }, (_, i) => `PAGE${n}-AAAAA-AAAAA-AAAAA-AAAA${i}`));
  const r = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': `10.7.0.${n}` },
    body: JSON.stringify({ productId: pid, quantity, coin: 'ltc', expectedTotalCents: withFee(1000 * quantity), acceptTerms: true }) }).then((x) => x.json());
  await new Promise((res) => setTimeout(res, 20));
  return { token: r.token, id: r.ref, pid };
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5)); };

/** Opens an order's page. $(id).shown says whether the buyer sees it; pass(ms) lets that much time go by. */
async function open(token) {
  const make = (id, cls = '') => {
    const set = new Set(cls.split(' ').filter(Boolean));
    const on = {};
    return {
      id, value: '', textContent: '', src: '', dataset: {}, children: [], style: {}, on,
      classList: { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, want) => (want ?? !set.has(c) ? set.add(c) : set.delete(c)) },
      get shown() { return !set.has('hidden'); },
      appendChild(c) { this.children.push(c); },
      addEventListener: (k, fn) => { on[k] = fn; },
      focus() {},
    };
  };
  const html = fs.readFileSync(path.join(PUBLIC, 'order.html'), 'utf8');
  const els = new Map([...html.matchAll(/<\w+[^>]*\bid="(\w+)"[^>]*>/g)].map(([tag, id]) => [id, make(id, tag.match(/class="([^"]*)"/)?.[1])]));
  const $ = (id) => els.get(id);
  const list = $('codes');
  Object.defineProperty(list, 'textContent', { set() { list.children = []; }, get: () => list.children.flatMap((li) => li.children.map((c) => c.textContent)).join(' ') });
  const timers = new Map();
  let copy = {};
  const Capeify = {
    $, cape: () => ({}), money: String, saveOrder() {}, copyText: async (s) => { page.copied = s; },
    t: (key, vars) => String(copy[key] || '').replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] != null ? vars[k] : all)),
    el: (tag, cls, text) => Object.assign(make('', cls), { textContent: text ?? '' }),
    loadCopy: async () => { copy = await fetch(`${base}/api/copy`).then((r) => r.json()); },
    api: async (p, opts = {}) => { const r = await fetch(base + p, { ...opts, headers: { ...opts.headers, 'x-real-ip': `10.8.0.${n}` } }); return { status: r.status, ok: r.ok, data: await r.json() }; },
  };
  const copyBtns = ['amount', 'address'].map((k) => Object.assign(make(k), { dataset: { copy: k } }));
  const document = { title: '', querySelectorAll: (q) => (q === '[data-copy]' ? copyBtns : [make('a'), make('b'), make('c')]) };
  const page = {
    $, copied: null,
    pass: async (ms) => { for (const { fn, every } of [...timers.values()]) if (every <= ms) await fn(); await settle(); },
    copy: (k) => { copyBtns.find((b) => b.id === k).on.click(); return page.copied; },
    press: (id) => $(id).on.click({ currentTarget: $(id) }),
    submit: async (id) => { await $(id).on.submit({ preventDefault() {} }); await settle(); },
  };
  const window = { Capeify };
  vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'order.js'), 'utf8'), {
    window, document, location: { hash: `#${token}`, href: 'x' }, setTimeout, console, JSON, Date, Math, String,
    setInterval: (fn, every) => { const id = timers.size + 1 + Math.random(); timers.set(id, { fn, every }); return id; }, clearInterval: (id) => timers.delete(id),
  });
  await settle();
  return page;
}
const MINUTE = 60000;

for (const [how, status] of [['ran out', 'expired'], ['was cancelled by the buyer', 'cancelled']]) {
  test(`an order that ${how} and is then delivered shows its codes on the page left open`, async () => {
    const { token, id } = await webOrder();
    const page = await open(token);
    assert.equal(page.$('stateTitle').textContent, 'Waiting for payment');
    orders.release(id, status);
    await page.pass(5000);
    assert.match(page.$('stateTitle').textContent, /Order (expired|cancelled)/);
    await page.pass(MINUTE);
    orders.rereserve(id);
    await shop.deliver(client, id, { force: true });
    await page.pass(MINUTE);
    assert.equal(page.$('stateTitle').textContent, 'Your codes');
    assert.match(page.$('codes').textContent, new RegExp(`PAGE${n}-`));
  });
}

test('a replacement and a refund staff decide on later show on the page left open', async () => {
  const { token, id, pid } = await webOrder(2);
  await shop.deliver(client, id, { force: true });
  const page = await open(token);
  codes.add(pid, 'other', 900, ['NEWER-AAAAA-AAAAA-AAAAA-AAAAA']);
  assert.ok(shop.replaceCode(id, 1).code);
  await page.pass(MINUTE);
  assert.match(page.$('codes').textContent, /^1 Replaced by staff 2 PAGE.*AAAA1 Copy 3 NEWER-\S+ Copy$/);

  assert.ok(shop.replaceCode(id, 2).error, 'nothing left to swap in');
  await page.pass(MINUTE);
  assert.match(page.$('codes').textContent, new RegExp(`Replaced by staff 2 This code was bad\\. You are owed a refund.*#${id}\\. 3 NEWER-`));
  assert.equal(page.$('stateTitle').textContent, 'Your codes');

  shop.replaceCode(id, 3);
  await page.pass(MINUTE);
  assert.equal(page.$('stateTitle').textContent, 'Refund owed');
  assert.deepEqual([page.$('codes').shown, page.$('vouchBox').shown], [false, false]);
  assert.match(page.$('stateBody').textContent, new RegExp(`owed a refund.*order number, #${id}\\.`));
});

test('a sent message closes the Get staff form, so it does not come back filled in after delivery', async () => {
  const { token, id } = await webOrder();
  const page = await open(token);
  page.press('helpBtn');
  page.$('helpText').value = 'where is it';
  await page.submit('helpBox');
  assert.deepEqual([page.$('helpBox').shown, page.$('helpSent').shown], [false, true]);
  await new Promise((r) => setTimeout(r, 5));
  await shop.deliver(client, id, { force: true });
  await page.pass(5000);
  assert.equal(page.$('stateTitle').textContent, 'Your codes');
  assert.deepEqual([page.$('helpBox').shown, page.$('helpBtn').shown, page.$('helpText').value], [false, true, '']);
});

test('a report after 24 hours stays on the page and says the window is closed', async () => {
  const { token, id } = await webOrder();
  await shop.deliver(client, id, { force: true });
  db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(Date.now() - 25 * 3600000, id);
  const page = await open(token);
  page.press('helpBtn');
  page.$('helpText').value = 'already used';
  await page.submit('helpBox');
  assert.deepEqual([page.$('helpBox').shown, page.$('helpSent').shown, page.$('helpText').value], [true, false, 'already used']);
  assert.match(page.$('helpErr').textContent, /Reports are only open for 24 hours after delivery/);
});

test('messages used up without a payment: the page keeps the text and points to the Discord', async () => {
  const { token, id } = await webOrder();
  db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, coin, status, created_at, expires_at, source, web_ip_hash, web_problem_at)
    SELECT 'web:x' || value, 1, 1, 1, 'ltc', 'cancelled', ?, 1, 'web', (SELECT web_ip_hash FROM orders WHERE id = ?), ? FROM json_each('[1,2]')`).run(Date.now(), id, Date.now());
  const page = await open(token);
  page.press('helpBtn');
  page.$('helpText').value = 'hello';
  await page.submit('helpBox');
  assert.deepEqual([page.$('helpBox').shown, page.$('helpText').value], [true, 'hello']);
  assert.match(page.$('helpErr').textContent, new RegExp(`Join our Discord.*#${id}\\.`));
  db.exec(`DELETE FROM orders WHERE user_id LIKE 'web:x%'`);
});

/** One pass of the real wallet check over an LTC address that got `units`, then what pollPayments saves. */
async function partPaid(id, units) {
  wallet._test.setFetch(async (url) => new Response(JSON.stringify(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : { chain_stats: { funded_txo_sum: units }, mempool_stats: { funded_txo_sum: 0 } })));
  const status = await wallet.check(orders.get(id));
  orders.update(id, { last_status: status, pay_seen_at: Date.now() });
  return status;
}

test('part paid: the page asks for what is missing, never for the whole amount again', async () => {
  const { token, id } = await webOrder();
  const page = await open(token);
  assert.deepEqual([page.$('qr').shown, page.$('amount').textContent, page.copy('amount')], [true, '0.125 LTC', '0.125']);

  assert.equal(await partPaid(id, 12000000), 'partial');
  await page.pass(5000);
  assert.equal(page.$('stateTitle').textContent, 'Partially paid');
  assert.match(page.$('stateBody').textContent, /0\.005 LTC is still missing/);
  assert.deepEqual([page.$('amountLbl').textContent, page.$('amount').textContent, page.copy('amount')], ['Still missing', '0.005 LTC', '0.005']);
  assert.deepEqual(['address', 'pay', 'qr', 'qrNote', 'payNote'].map((k) => page.$(k).shown), [true, true, false, false, false]);
  const v = await fetch(`${base}/api/order`, { headers: { 'x-order-token': token } }).then((r) => r.json());
  assert.deepEqual([v.amount, v.qr], [null, null], 'the full amount is not even sent');

  await partPaid(id, 12400000);
  await page.pass(5000);
  assert.equal(page.$('amount').textContent, '0.001 LTC', 'follows the wallet as more arrives');
});

test('part paid without the wallet knowing how much: no amount and no QR, only the address', async () => {
  const { token, id } = await webOrder();
  orders.update(id, { last_status: 'partial', pay_seen_at: Date.now() });
  const page = await open(token);
  assert.deepEqual(['pay', 'amountRow', 'qr', 'qrNote', 'payNote'].map((k) => page.$(k).shown), [true, false, false, false, false]);
  assert.match(page.$('address').textContent, /^ltc1qpage/);
  assert.match(page.$('stateBody').textContent, /not all of it.*Get staff/);
});

test('an order cancelled after a payment came in says a refund is owed, not that nothing was charged', async () => {
  const seen = await webOrder();
  orders.update(seen.id, { pay_seen_at: Date.now(), last_status: 'partial' });
  orders.release(seen.id, 'cancelled');
  const late = await webOrder();
  orders.release(late.id, 'cancelled', { unpaid: true });
  setting.set(`latepay.${late.id}`, '1'); // the payment came after the cancel and there was nothing left to hold for it
  for (const o of [seen, late]) {
    const page = await open(o.token);
    assert.equal(page.$('stateTitle').textContent, 'Order cancelled');
    assert.match(page.$('stateBody').textContent, new RegExp(`owed a refund.*#${o.id}\\.`));
    assert.doesNotMatch(page.$('stateBody').textContent, /nothing was charged/i);
  }
  const plain = await webOrder();
  orders.release(plain.id, 'cancelled', { unpaid: true });
  assert.match((await open(plain.token)).$('stateBody').textContent, /nothing was charged/);
});
