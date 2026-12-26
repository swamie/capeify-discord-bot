// What happens around a finished sale: the customer role, the automatic vouch, who counts as staff and who hears about a lower price.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-aftersale-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.GUILD_ID = 'G';
const config = require('../config.json');

const { products, codes, orders, suppliers, trust, setting, vouches, customers, db } = require('../src/db');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const tiers = require('../src/features/tiers');
const stats = require('../src/features/stats');
const { pingUndercut } = require('../src/features/suppliers');

for (const [k, v] of Object.entries({ vouches: 'vouches', logActions: 'actions', logOrders: 'orders', staffRole: '777' })) guild.set(k, v);
const HOUR = 3600000;
const flat = (list) => list.flatMap((c) => [c, ...flat(c.components || [])]);
const words = (p) => flat(JSON.parse(JSON.stringify(p.components || []))).map((c) => c.content).filter(Boolean).join('\n');

let sent = [];
let deleted = [];
let refuse = false;
const roles = new Map(); // member id -> Set of role ids
const client = {
  user: { id: 'bot' },
  guilds: { cache: new Map(), fetch: async () => ({ members: { fetch: async (q) => {
    const id = q.user || q;
    if (!roles.has(id)) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
    return { permissions: { has: () => false }, roles: { cache: roles.get(id), add: async (r) => { if (refuse) throw new Error('Missing Permissions'); roles.get(id).add(r); } } };
  } } }) },
  channels: { fetch: async (id) => ({ id, send: async (p) => { if (refuse) throw new Error('refused'); sent.push({ to: id, text: words(p), payload: p }); return { id: `m${sent.length}`, channelId: id }; }, messages: { delete: async (mid) => deleted.push(mid) } }) },
  users: { fetch: async (id) => ({ id, username: `u${id}`, send: async (p) => { sent.push({ to: `dm:${id}`, text: words(p), payload: p }); return { id: 'dm' }; } }) },
};
const to = (where) => sent.filter((m) => m.to === where);
beforeEach(() => { sent = []; deleted = []; refuse = false; db.exec("DELETE FROM reports; DELETE FROM vouches; DELETE FROM codes; DELETE FROM sales; DELETE FROM ledger; DELETE FROM orders; DELETE FROM customers; DELETE FROM settings WHERE key = 'autovouch.from'"); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
const pid = products.all()[0].id;
function sold({ buyer = `${1000 + ++n}`, source = 'discord', ago = 0, qty = 1 } = {}) {
  suppliers.setStatus('S', 'approved');
  codes.add(pid, 'S', 1000, Array.from({ length: qty }, () => `AFTER-${++n}`));
  const o = orders.reserve(buyer, pid, qty, 'ltc', 30, { source });
  orders.fulfill(o.id);
  db.prepare('UPDATE orders SET paid_at = ?1, told_at = ?1 WHERE id = ?2').run(Date.now() - ago, o.id);
  return orders.get(o.id);
}

test('a delivered Discord order gives the buyer the customer role', async () => {
  roles.set('501', new Set());
  codes.add(pid, 'S', 1000, ['ROLE-1']);
  const o = orders.reserve('501', pid, 1, 'ltc', 30);
  await shop.deliver(client, o.id, { force: true });
  assert.ok(roles.get('501').has(config.shop.customerRoleId));
  assert.deepEqual(customers.withoutRole(), []);
});

test('earlier buyers and failed tries are caught up once, and a role taken away later stays away', async () => {
  roles.set('502', new Set());
  sold({ buyer: '502' });
  sold({ buyer: 'web:abc', source: 'web' });
  sold({ buyer: '503' }); // left the server
  refuse = true;
  await tiers.catchUpCustomerRoles(client);
  assert.equal(roles.get('502').size, 0);
  refuse = false;
  await tiers.catchUpCustomerRoles(client);
  assert.ok(roles.get('502').has(config.shop.customerRoleId));
  assert.deepEqual(customers.withoutRole(), ['503']);
  roles.get('502').clear();
  await tiers.catchUpCustomerRoles(client);
  assert.equal(roles.get('502').size, 0);
});

test('no vouch after 24 hours: one automatic post that says so and names nobody', async () => {
  setting.set('autovouch.from', 0);
  const o = sold({ buyer: '601', ago: 25 * HOUR, qty: 2 });
  sold({ buyer: '602', ago: 23 * HOUR });
  assert.equal(await shop.autoVouches(client), 1);
  assert.equal(await shop.autoVouches(client), 0);
  const [post] = to('vouches');
  assert.match(post.text, /Automatic vouch/);
  assert.match(post.text, /\*\*2x\*\*/);
  assert.match(post.text, /Verified purchase/);
  assert.match(post.text, /Posted automatically because the buyer didn't leave a vouch within 24 hours/);
  assert.doesNotMatch(post.text, /601|<@/);
  assert.equal(orders.get(o.id).vouched, 0, 'the buyer can still vouch');
  assert.equal(vouches.publicCount(), 0, 'the website only shows what buyers wrote');
});

test('a vouch the buyer leaves later replaces the automatic one', async () => {
  setting.set('autovouch.from', 0);
  const o = sold({ buyer: 'web:late', source: 'web', ago: 30 * HOUR });
  await shop.autoVouches(client);
  const id = orders.get(o.id).auto_vouch;
  assert.ok((await shop.webVouch(client, orders.get(o.id), 'all good')).number);
  assert.deepEqual(deleted, [id]);
});

test('no automatic vouch for orders that vouched, are reported, were refunded or finished before this existed', async () => {
  const old = sold({ ago: 48 * HOUR });
  assert.equal(await shop.autoVouches(client), 0, 'the first run leaves the past alone');
  assert.equal(orders.get(old.id).auto_vouch, null);

  setting.set('autovouch.from', Date.now() - 40 * HOUR);
  orders.update(sold({ ago: 25 * HOUR }).id, { told_at: null }); // paid, but the codes never reached the buyer
  vouches.claim(sold({ ago: 25 * HOUR }), 'hi', 'x');
  const reported = sold({ ago: 25 * HOUR });
  const code = codes.forOrder(reported.id)[0];
  const rid = trust.addReport({ orderId: reported.id, codeN: 1, codeId: code.id, supplierId: 'S', userId: 'x', reason: 'other' });
  db.prepare(`UPDATE codes SET status = 'bad' WHERE order_id = ?`).run(sold({ ago: 25 * HOUR }).id);
  assert.equal(await shop.autoVouches(client), 0);
  trust.closeReport(rid, 'dismissed');
  assert.equal(await shop.autoVouches(client), 1, 'a report staff turned down no longer holds it back');
});

test('an automatic vouch Discord refused is tried again', async () => {
  setting.set('autovouch.from', 0);
  sold({ ago: 25 * HOUR });
  refuse = true;
  assert.equal(await shop.autoVouches(client), 0);
  refuse = false;
  assert.equal(await shop.autoVouches(client), 1);
});

test('sellers with the staff role are marked staff, and unmarked when they lose it', async () => {
  suppliers.setStatus('701', 'approved');
  suppliers.setStatus('702', 'approved');
  roles.set('701', new Map([['777', 1]]));
  roles.set('702', new Map());
  await stats.syncStaffSellers(client);
  assert.deepEqual([suppliers.isStaff('701'), suppliers.isStaff('702'), suppliers.isStaff('house')], [true, false, true]);
  roles.delete('701');
  await stats.syncStaffSellers(client);
  assert.equal(suppliers.isStaff('701'), false, 'left the server');
});

test('sales from before the update are sorted once every seller could be looked up, fees included', async () => {
  setting.set('staffsales.past', null);
  for (const s of ['711', '712']) suppliers.setStatus(s, 'approved');
  const make = (by) => { codes.add(pid, by, 1000, [`PAST-${++n}`]); const o = orders.reserve(`p${n}`, pid, 1, 'ltc', 30); orders.fulfill(o.id); return o.id; };
  const a = make('711');
  const b = make('712');
  const h = make('house');
  db.exec("UPDATE orders SET staff_fee_cents = 0; UPDATE suppliers SET status = 'removed' WHERE user_id = '711'");
  roles.set('711', new Map([['777', 1]]));
  const { fetch } = client.guilds;
  client.guilds.fetch = async () => { const g = await fetch(); return { members: { fetch: async (q) => { if (q.user === '712') throw new Error('503'); return g.members.fetch(q); } } }; };
  await stats.syncStaffSellers(client);
  assert.equal(orders.get(h).staff_fee_cents, 0, 'waits until everyone is known');
  client.guilds.fetch = fetch;
  await stats.syncStaffSellers(client);
  assert.deepEqual([a, b, h].map((id) => orders.get(id).staff_fee_cents === orders.get(id).fee_cents), [true, false, true]);
  const s = require('../src/db').sales.stats(0, Date.now() + 1000);
  assert.deepEqual([s.codes.house, s.orders.fees, s.staff.n], [100, orders.get(b).fee_cents, 2]);
});

test('a replacement from the other kind of seller moves the fee with it', () => {
  suppliers.setStatus('721', 'approved');
  suppliers.setStatus('722', 'approved');
  suppliers.setStaff('721', true);
  codes.add(pid, '721', 1000, ['SWAP-1']);
  const o = orders.reserve('swap', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  assert.equal(orders.get(o.id).staff_fee_cents, o.fee_cents);
  codes.add(pid, '722', 1000, ['SWAP-2']);
  assert.ok(shop.replaceCode(o.id, 1).code);
  assert.equal(orders.get(o.id).staff_fee_cents, 0);
});

test('a refund on an order from two kinds of seller moves the whole fee to the code that is left', () => {
  suppliers.setStatus('731', 'approved');
  for (const [bad, left] of [['house', 0], ['731', 1]]) {
    codes.add(pid, 'house', 1000, [`TWO-${++n}`]);
    codes.add(pid, '731', 1000, [`TWO-${++n}`]);
    const o = orders.reserve(`two${n}`, pid, 2, 'ltc', 30);
    const { codes: got } = orders.fulfill(o.id);
    assert.equal(orders.get(o.id).staff_fee_cents, o.fee_cents / 2);
    trust.clawBack(got.find((c) => c.supplier_id === bad).id);
    assert.equal(orders.get(o.id).staff_fee_cents, left * o.fee_cents);
  }
});

test('a deleted Discord account does not hold up sorting the past sales', async () => {
  setting.set('staffsales.past', null);
  suppliers.setStatus('741', 'approved');
  const { fetch } = client.guilds;
  client.guilds.fetch = async () => ({ members: { fetch: async () => { throw Object.assign(new Error('Unknown User'), { code: 10013 }); } } });
  try { await stats.syncStaffSellers(client); } finally { client.guilds.fetch = fetch; }
  assert.equal(setting.get('staffsales.past'), '1');
});

test('cancelling an order stops its code checks', async () => {
  const microsoft = require('../src/checkers/microsoft');
  const codecheck = require('../src/codecheck');
  const real = { check: microsoft.check, tokenCount: microsoft.tokenCount, enabled: config.codeCheck.microsoft.enabled };
  suppliers.setStatus('751', 'approved');
  codes.add(pid, '751', 1000, Array.from({ length: 25 }, () => `STOP-${++n}`));
  const o = orders.reserve('stop', pid, 25, 'ltc', 30);
  let asked = 0;
  config.codeCheck.microsoft.enabled = true;
  microsoft.tokenCount = () => 1;
  microsoft.check = async () => { if (++asked === 3) orders.release(o.id, 'cancelled', { unpaid: true }); return { state: 'ok', item: products.get(pid).name }; };
  try {
    const r = await shop.screenOrder(client, o, true);
    assert.equal(asked, 3);
    assert.equal(r.ok, false);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM codes WHERE supplier_id = '751' AND status = 'available'`).get().n, 25, 'every code is back on sale');
    assert.deepEqual(sent, [], 'and nobody is told their code failed');
    assert.ok(codecheck.useMicrosoft());
  } finally {
    Object.assign(microsoft, { check: real.check, tokenCount: real.tokenCount });
    config.codeCheck.microsoft.enabled = real.enabled;
  }
});

test('a lower price only pings suppliers when it is the one that sells first', async () => {
  for (const s of ['801', '802', '803']) suppliers.setStatus(s, 'approved');
  codes.add(pid, '801', 1, ['CHEAP-1']);
  codes.add(pid, '802', 49, ['MID-1']);
  codes.add(pid, '803', 20, ['NEW-1']);
  await pingUndercut(client, pid, 20, '803');
  assert.deepEqual(sent, [], 'a 1 cent code still sells first');

  codes.pull('801', pid);
  await pingUndercut(client, pid, 20, '803');
  assert.deepEqual(to('dm:802').length, 1);

  sent = [];
  codes.add(pid, 'house', 20, ['SAME-1']);
  await pingUndercut(client, pid, 20, 'house');
  assert.deepEqual(sent, [], 'the older code at the same price still sells first');
});
