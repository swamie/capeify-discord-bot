// /shop: pausing everything, opening it again, and how long unpaid orders hold their codes.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-switch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const config = require('../config.json');
config.store.maintenance = false;

const { products, codes, orders, suppliers, funds, setting, shopSwitch, db } = require('../src/db');
const { withFee } = require('../src/fees');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const payments = require('../src/payments');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const shopswitch = require('../src/features/shopswitch');
const fundsFeature = require('../src/features/funds');
const store = require('../src/store/server');

const OWNER = [...guild.PAYERS][0];
for (const [k, v] of Object.entries({ logActions: 'logActions', logOrders: 'logOrders', logSuppliers: 'logSuppliers', tickets: 'cat', staffRole: 'staff' })) guild.set(k, v);
const posted = [];
const client = {
  user: { id: 'bot' },
  channels: { fetch: async (id) => ({ id, send: async (p) => { posted.push({ to: id, text: JSON.stringify(p) }); return { id: `m${posted.length}` }; }, messages: { fetch: async () => null } }) },
  users: { fetch: async (id) => ({ id, send: async () => ({}) }) },
};
codecheck.checkOrder = async () => ({ bad: [], unknown: [] });
const said = (x) => JSON.stringify(x?.components?.map((c) => c.toJSON?.() ?? c) ?? x);

const run = async (sub, { user = OWNER, opts = {}, feature = shopswitch, staff = true } = {}) => {
  let answer = null;
  await feature.command({
    client, user: { id: user, username: 'u' }, guild: null, member: { roles: { cache: { has: () => staff } }, permissions: { has: () => staff } },
    options: { getSubcommand: () => sub, getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null, getNumber: (k) => opts[k] ?? null },
    reply: async (p) => { answer ??= said(p); },
  });
  return answer;
};
const press = async (customId, user) => {
  const out = [];
  const say = (kind) => async (p) => { out.push(`${kind}:${said(p)}`); };
  await sup.handle({ customId, client, user: { id: user }, member: { roles: { cache: { has: () => false } }, permissions: { has: () => false } }, values: ['1'], reply: say('reply'), update: say('update'), showModal: async () => { out.push('modal'); }, deferUpdate: async () => {}, editReply: say('edit') });
  return out.join();
};

let server;
let base;
let pid;
before(async () => {
  server = store.createStore({ client, screen: async () => ({ ok: true }), provider: { name: 'wallet', create: async (o) => ({ paymentId: `ltc:${o.id}:1`, address: `ltc1q${o.id}`, amount: '0.1', url: null }) } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  pid = products.add('Switch Cape', '', '');
  suppliers.setStatus('sup', 'approved');
  setting.set('suprules.sup', '1');
  codes.add(pid, 'sup', 1000, Array.from({ length: 12 }, (_, i) => `SWITCH-${i}-AAAAA`));
});
beforeEach(() => { shopSwitch.setPaused(false); funds.setPaused(false); setting.set('shop.hold_minutes', null); posted.length = 0; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let ip = 0;
const buy = async () => {
  const r = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': `10.5.0.${++ip}` }, body: JSON.stringify({ items: [{ productId: pid, quantity: 1 }], coin: 'ltc', expectedTotalCents: withFee(1000), acceptTerms: true }) });
  return { status: r.status, ...(await r.json()) };
};
const page = (token) => fetch(`${base}/api/order`, { headers: { 'x-order-token': token } }).then((r) => r.json());

test('only the two payout owners can use it, staff or not', async () => {
  for (const sub of ['pause', 'resume', 'hold', 'status']) await run(sub, { user: '999', opts: { minutes: 5 } });
  assert.deepEqual([shopSwitch.paused(), shopSwitch.holdMinutes()], [false, config.shop.reserveMinutes]);
  for (const user of guild.PAYERS) { await run('pause', { user }); assert.equal(shopSwitch.paused(), true); await run('resume', { user }); assert.equal(shopSwitch.paused(), false); }
  assert.ok(posted.some((m) => m.to === 'logActions' && m.text.includes('paused the shop')));
});

test('paused: no new orders on the website or in Discord', async () => {
  await run('pause');
  assert.deepEqual([(await buy()).error, orders.reserve('someone', pid, 1, 'ltc', 30)], ['paused', null]);
  assert.equal((await fetch(`${base}/api/catalog`).then((r) => r.json())).paused, true);
  const panel = said(shop.shopPanel().payload());
  assert.match(panel, /shop is paused/i);
  assert.match(panel, /"disabled":true/);
  let answer;
  await shop.handle({ customId: 'shop:pick', values: [String(pid)], user: { id: 'someone' }, client, reply: async (p) => { answer = said(p); } });
  assert.match(answer, /shop is paused/i);
  await run('resume');
  const r = await buy();
  assert.equal(r.status, 201);
  orders.release(r.ref, 'cancelled');
});

test('a payment that arrives during the pause keeps its codes, and delivers by itself after', async () => {
  const r = await buy();
  await new Promise((x) => setTimeout(x, 20));
  await run('pause');
  const real = payments.providers.wallet.check;
  payments.providers.wallet.check = async () => 'paid';
  try {
    await shop.pollPayments(client);
    let o = orders.get(r.ref);
    assert.equal(o.status, 'pending');
    assert.ok(o.pay_seen_at, 'the payment is on record, so the order never runs out');
    assert.equal(orders.expired().some((x) => x.id === o.id), false);
    const v = await page(r.token);
    assert.deepEqual([v.state, v.reason, v.codes], ['confirming', 'paused_order', undefined]);
    for (const force of [true, false]) assert.equal(await shop.deliver(client, o.id, { force }), 'paused');
    assert.equal(codes.forOrder(o.id)[0].status, 'reserved');

    await run('resume');
    await shop.pollPayments(client);
    o = orders.get(r.ref);
    assert.equal(o.status, 'delivered');
    assert.equal((await page(r.token)).codes.length, 1);
  } finally { payments.providers.wallet.check = real; }
});

test('a pause pressed while the codes are being checked still stops the delivery', async () => {
  const o = orders.reserve('racer', pid, 1, 'ltc', 30);
  const real = codecheck.checkOrder;
  codecheck.checkOrder = async () => { shopSwitch.setPaused(true); return { bad: [], unknown: [] }; };
  try { assert.equal(await shop.deliver(client, o.id), 'paused'); } finally { codecheck.checkOrder = real; }
  assert.equal(orders.get(o.id).status, 'pending');
  shopSwitch.setPaused(false);
  orders.release(o.id, 'cancelled');
});

test('a Discord buyer who paid is told once in their ticket', async () => {
  const o = orders.reserve('waiter', pid, 1, 'ltc', 30);
  orders.update(o.id, { channel_id: 'ticket-1', pay_seen_at: Date.now() });
  shopSwitch.setPaused(true);
  for (let i = 0; i < 3; i++) await shop.deliver(client, o.id);
  assert.equal(posted.filter((m) => m.to === 'ticket-1').length, 1);
  shopSwitch.setPaused(false);
  orders.release(o.id, 'cancelled');
});

test('paused: suppliers can look but not change, take out or cash out anything', async () => {
  db.prepare(`UPDATE suppliers SET balance_cents = 5000 WHERE user_id = 'sup'`).run();
  const onSale = () => db.prepare(`SELECT COUNT(*) n FROM codes WHERE supplier_id = 'sup' AND status = 'available'`).get().n;
  const was = onSale();
  shopSwitch.setPaused(true);
  for (const id of ['sup:p:add:sup', 'sup:p:pull:sup', 'sup:p:price:sup', 'sup:p:wallets:sup', 'sup:p:cashout:sup', 'sup:pullcape:sup', `sup:pm:pick:${pid}`, 'sup:pm:pull', 'sup:pm:price', 'sup:pm:wallet', 'sup:pm:cashout', 'sup:addmodal', 'sup:addmodal:edit', 'sup:list:go:sup:1', 'sup:list:edit:sup:1', 'sup:co:go:sup']) {
    const out = await press(id, 'sup');
    assert.match(out, /shop is paused/i, id);
    assert.ok(!out.includes('modal'), id);
  }
  for (const id of ['sup:p:market:sup', 'sup:p:sales:sup', 'sup:p:guide:sup']) assert.doesNotMatch(await press(id, 'sup'), /shop is paused, so listings/i, id);
  for (const sub of ['add', 'price', 'remove', 'payout']) assert.match(await run(sub, { user: 'sup', feature: sup, opts: { cape: String(pid), price: 5, coin: 'ltc', address: 'x' } }), /shop is paused/i, sub);
  assert.match(await sup.payout(client, 'sup', config.coins[0], 'ltc1qxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'), /on hold right now/);
  assert.deepEqual([onSale(), suppliers.get('sup').balance_cents], [was, 5000]);
});

test('staff can not open the shop with /funds resume, and /shop resume leaves their own pause alone', async () => {
  funds.setPaused(true);
  await run('pause');
  assert.match(await run('resume', { user: '999', feature: fundsFeature }), /whole shop is paused/);
  assert.equal(funds.paused(), true);
  await run('resume');
  assert.equal(funds.paused(), false);
  funds.setPaused(true);
  await run('pause');
  assert.match(await run('resume'), /funds resume/);
  assert.equal(funds.paused(), true);
});

test('hold: new orders get the new time, open ones keep theirs', async () => {
  const before_ = await buy();
  const minutes = (id) => { const o = orders.get(id); return (o.expires_at - o.created_at) / 60000; };
  await run('hold', { opts: { minutes: 5 } });
  const after_ = await buy();
  assert.deepEqual([minutes(before_.ref), minutes(after_.ref)], [30, 5]);
  assert.equal((await fetch(`${base}/api/catalog`).then((r) => r.json())).reserveMinutes, 5);
  for (const bad of [0, 4, 121, null]) await run('hold', { opts: { minutes: bad } });
  assert.equal(shopSwitch.holdMinutes(), 5);
});
