const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-prices-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, suppliers, setting, db } = require('../src/db');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const prices = require('../src/features/prices');
const guild = require('../src/guild');

const [pid] = products.all().map((p) => p.id);
const A = '701';
const B = '702';
const text = (payload) => JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
for (const [u, desk] of [[A, '9001'], [B, '9002']]) {
  suppliers.setStatus(u, 'approved');
  setting.set(`supch.${u}`, desk);
  setting.set(`suprules.${u}`, Date.now());
}

function fakeClient() {
  const sent = [];
  return {
    sent,
    in: (ch) => sent.filter((m) => m.ch === ch),
    channels: { fetch: async (id) => ({ id, isTextBased: () => true, send: async (payload) => { sent.push({ ch: id, payload }); return { id: 'm', channelId: id }; }, messages: { fetch: async () => null } }) },
    users: { fetch: async (id) => ({ id, send: async () => ({}) }), cache: new Map() },
  };
}
const member = { permissions: { has: () => false }, roles: { cache: new Map() } };
function press(customId, user, opts = {}) {
  const out = { replies: [], updates: [] };
  const i = {
    customId, user: { id: user }, member, client: opts.client || fakeClient(), values: opts.values || [], options: opts.options, fields: opts.fields,
    reply: async (p) => out.replies.push(p), update: async (p) => out.updates.push(p), deferReply: async () => {}, editReply: async (p) => out.updates.push(p),
    showModal: async () => {},
  };
  return { i, out };
}
const setPrice = (u, dollars) => {
  const r = press('x', u, { options: { getSubcommand: () => 'price', getString: () => String(pid), getNumber: () => dollars } });
  return sup.command(r.i).then(() => text(r.out.replies[0]));
};

test('the shop shows what buyers pay (fee included), and the full breakdown once a coin and amount are picked', async () => {
  codes.add(pid, B, 4000, ['BBBBB-00001-11111-22222-33333', 'BBBBB-00002-11111-22222-33333']);
  const panel = text(shop.shopPanel().payload());
  assert.match(panel, /from \*\*\$43\.00\*\*/);
  assert.match(panel, /Prices include our 7\.5% service fee/);

  const r = press('shop:pick', 'buyer1', { values: [String(pid)] });
  await shop.handle(r.i);
  let card = text(r.out.replies[0]);
  assert.match(card, /Cheapest code right now is \*\*\$43\.00\*\*/);
  assert.match(card, /2 for \$86\.00/);
  assert.doesNotMatch(card, /Your order/, 'no total until coin and amount are picked');

  await shop.handle(press(`shop:coin:${pid}`, 'buyer1', { values: ['ltc'] }).i);
  const q = press(`shop:qty:${pid}`, 'buyer1', { values: ['2'] });
  await shop.handle(q.i);
  card = text(q.out.updates[0]);
  assert.match(card, /2x .* · \$80\.00/);
  assert.match(card, /Service fee \(7\.5%, at least \$0\.50\) · \$6\.00/);
  assert.match(card, /Total \$86\.00/);
  assert.match(card, /Paid in LTC/);
});

test("a supplier picking their own cape is told they can't buy it, not that it sold out", async () => {
  const r = press('shop:pick', B, { values: [String(pid)] });
  await shop.handle(r.i);
  assert.match(text(r.out.replies[0]), /You can't buy your own cape/);
});

test('a supplier can undercut their own price, even when they are already the cheapest or the only seller', async () => {
  codes.add(pid, A, 3000, ['AAAAA-00001-11111-22222-33333']);
  assert.match(await setPrice(A, 25), /Updated 1 of your/);
  assert.equal(codes.lowestOf(A, pid), 2500);
  assert.match(await setPrice(A, 35), /Updated 1 of your/);
  assert.match(await setPrice(B, 33), /Updated 2 of your/);
  assert.match(await setPrice(A, 33), /Updated/);
  assert.match(await setPrice(A, 32), /Updated/);
  const add = press('sup:addmodal:me', A, { fields: { getTextInputValue: (k) => (k === 'price' ? '20' : 'AAAAA-00009-11111-22222-33333'), getStringSelectValues: () => [String(pid)] } });
  await sup.handle(add.i);
  assert.match(text(add.out.replies[0]), /Check your listing/);
  await sup.handle(press(JSON.parse(text(add.out.replies[0])).flatMap((c) => c.components).flatMap((c) => c.components || []).find((b) => /sup:list:cancel/.test(b.custom_id)).custom_id, A).i);
  db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ?`).run(B);
  assert.match(await setPrice(A, 10), /Updated/);
  assert.match(await setPrice(A, 32), /Updated/);
});

test('an older check card cannot list the newer listing, and a removed supplier cannot list from an open card', async () => {
  const mk = (price) => ({ getTextInputValue: (k) => (k === 'price' ? price : 'AAAAA-N0001-11111-22222-33333'), getStringSelectValues: () => [String(pid)] });
  const first = press('sup:addmodal:me', A, { fields: mk('5') });
  await sup.handle(first.i);
  const oldGo = JSON.parse(text(first.out.replies[0])).flatMap((c) => c.components).flatMap((c) => c.components || []).find((b) => /sup:list:go/.test(b.custom_id)).custom_id;
  const second = press('sup:addmodal:me', A, { fields: mk('3') });
  await sup.handle(second.i);
  const old = press(oldGo, A);
  await sup.handle(old.i);
  assert.match(text(old.out.updates[0]), /older check/);
  assert.equal(codes.find('AAAAA-N0001-11111-22222-33333'), undefined);
  const newGo = JSON.parse(text(second.out.replies[0])).flatMap((c) => c.components).flatMap((c) => c.components || []).find((b) => /sup:list:go/.test(b.custom_id)).custom_id;
  suppliers.setStatus(A, 'removed');
  const go = press(newGo, A);
  await sup.handle(go.i);
  assert.match(text(go.out.updates[0]), /supplier|Apply/i);
  assert.equal(codes.find('AAAAA-N0001-11111-22222-33333'), undefined, 'nothing listed');
  suppliers.setStatus(A, 'approved');
});

test('listing check: Change opens the form filled in, Cancel lists nothing, someone else can\'t press it', async () => {
  const fields = { getTextInputValue: (k) => (k === 'price' ? '45' : 'AAAAA-L0001-11111-22222-33333'), getStringSelectValues: () => [String(pid)] };
  const add = press('sup:addmodal:me', A, { fields });
  await sup.handle(add.i);
  const check = text(add.out.replies[0]);
  assert.match(check, /Supplier cape price: \*\*\$45\.00\*\*.*Capeify fee.*\*\*\$3\.38\*\*.*Final price on market: \*\*\$48\.38\*\*.*You get per sale: \*\*\$40\.50\*\*/s);
  assert.match(check, /Nobody else is selling this cape right now/);
  const ids = JSON.parse(check).flatMap((c) => c.components).flatMap((c) => c.components || []).map((b) => b.custom_id).filter(Boolean);
  const idOf = (a) => ids.find((x) => x.startsWith(`sup:list:${a}:`));
  const other = press(idOf('go'), B);
  await sup.handle(other.i);
  assert.match(text(other.out.replies[0]), /isn't for you|not yours/i);
  let modal;
  const edit = press(idOf('edit'), A);
  edit.i.showModal = async (m) => { modal = m.toJSON(); };
  await sup.handle(edit.i);
  assert.match(JSON.stringify(modal), /"value":"45\.00"/);
  assert.match(JSON.stringify(modal), /AAAAA-L0001/);
  const cancel = press(idOf('cancel'), A);
  await sup.handle(cancel.i);
  assert.match(text(cancel.out.updates[0]), /Nothing was listed/);
  assert.equal(codes.find('AAAAA-L0001-11111-22222-33333'), undefined);
});

test('supplier-changes: who changed the price, from what to what, and who was cheapest before, as desk links', async () => {
  db.prepare(`UPDATE codes SET status = 'available' WHERE supplier_id = ?`).run(B);
  guild.set('logSupplierChanges', 'changes');
  const client = fakeClient();
  await prices.check(client);
  assert.match(await setPrice(B, 31), /Updated/);
  await prices.check(client);
  const posts = client.in('changes').map((m) => text(m.payload));
  assert.equal(posts.length, 1);
  assert.match(posts[0], /<#9002> changed .* from \*\*\$33\*\* to \*\*\$31\*\* \(2 codes\)/);
  assert.match(posts[0], /Lowest .* went \*\*\$32\*\* → \*\*\$31\*\*, cheapest now <#9002> \(before: <#9001>\)/);
  assert.doesNotMatch(posts[0], /<@/, 'no pings, desk links only');
  assert.match(await setPrice(A, 50), /Updated/);
  await prices.check(client);
  const last = text(client.in('changes').at(-1).payload);
  assert.match(last, /<#9001> changed .* from \*\*\$32\*\* to \*\*\$50\*\*/);
  assert.match(last, /still <#9002> at \$31/);
});

test('a cape price change pings that cape role in price-changes, and only that one', async () => {
  setting.set('panelch.prices', 'pricech');
  setting.set(`caperole.${pid}`, '777');
  const client = fakeClient();
  await prices.check(client);
  assert.match(await setPrice(B, 29), /Updated/);
  await prices.check(client);
  const [post] = client.in('pricech');
  assert.match(text(post.payload), /dropped to .*<@&777>/);
  assert.deepEqual(post.payload.allowedMentions.roles, ['777']);
  const panel = text(require('../src/features/panels').rolesPanel().payload());
  assert.match(panel, /Cape price pings/);
  assert.match(panel, new RegExp(`"custom_id":"rc:${pid}"`));
  assert.doesNotMatch(panel, /Store Sales|Discount Drops/);
  setting.set(`caperole.${pid}`, '');
});

test('every cape gets a ping role when the bot starts, Home Cape included, and a deleted role is made again', async () => {
  const panels = require('../src/features/panels');
  const made = [];
  const live = new Map([['777', { id: '777' }]]);
  const g = { roles: { cache: live, fetch: async (id) => (id ? live.get(id) || null : live), create: async ({ name, mentionable }) => { const role = { id: `r${made.length + 1}`, name, mentionable }; made.push(role); live.set(role.id, role); return role; } } };
  const client = { guilds: { cache: { first: () => ({ id: 'g' }) }, fetch: async () => g } };
  setting.set(`caperole.${pid}`, '777');
  const all = products.all();
  const home = all.find((p) => p.name === 'Home Cape');
  assert.ok(home, 'Home Cape is a default product');
  assert.equal(setting.get(`caperole.${home.id}`), null, 'no role yet: nobody pressed its button');
  const names = await panels.ensureCapeRoles(client);
  assert.equal(names.length, all.length - 1, 'every cape but the one that already had a role');
  assert.ok(made.some((r) => r.name === 'Home Cape pings' && r.mentionable === false));
  assert.equal(live.get(setting.get(`caperole.${home.id}`)).name, 'Home Cape pings');
  for (const p of all) assert.ok(setting.get(`caperole.${p.id}`), `${p.name} has a role`);
  assert.deepEqual(await panels.ensureCapeRoles(client), [], 'nothing to make the second time');
  live.delete(setting.get(`caperole.${home.id}`));
  assert.deepEqual(await panels.ensureCapeRoles(client), ['Home Cape']);
  setting.set(`caperole.${pid}`, '');
});

test('every staff-actions post pings the staff ping role; other logs do not', async () => {
  guild.set('logActions', 'actions');
  guild.set('logOrders', 'orders');
  guild.set('actionsPingRole', '555');
  const client = fakeClient();
  const { Card } = require('../src/ui');
  await guild.log(client, new Card().text('needs a look').payload(), 'actions');
  await guild.log(client, new Card().text('delivered').payload(), 'orders');
  const [a] = client.in('actions');
  assert.match(text(a.payload), /<@&555>.*needs a look/);
  assert.deepEqual(a.payload.allowedMentions.roles, ['555']);
  assert.doesNotMatch(text(client.in('orders')[0].payload), /<@&555>/);
  await new Promise((res) => setTimeout(res, 3500));
  db.close();
});
