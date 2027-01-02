// The website order page's vouch and Get staff boxes, and the vouches the website shows.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-webvouch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const config = require('../config.json');
config.store.maintenance = false;
config.shop.supplierHoldHours = 24;
config.trust.newSupplierHoldHours = 24;

const { products, codes, orders, suppliers, vouches, funds, db } = require('../src/db');
const { withFee } = require('../src/fees');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const store = require('../src/store/server');

for (const [k, v] of Object.entries({ vouches: 'vouches', logActions: 'actions', logOrders: 'orders', staffRole: '777' })) guild.set(k, v);

// Slow enough that things sent together are all in flight at once.
const slow = () => new Promise((r) => setTimeout(r, 30));
// Discord as the bot sees it: every message sent, and channels that can be made to refuse.
const discord = { sent: [], refuse: new Set(), names: {} };
const client = {
  user: { id: 'bot' },
  channels: { fetch: async (id) => { await slow(); return { id, send: async (p) => {
    await slow();
    if (discord.refuse.has(id)) throw new Error(`refused in ${id}`);
    const m = { id: `m${discord.sent.length + 1}`, to: id, text: words(p), payload: p };
    discord.sent.push(m);
    return m;
  } }; } },
  users: { fetch: async (id) => { if (!discord.names[id]) throw new Error('Unknown User'); return discord.names[id]; } },
};
const flat = (list) => list.flatMap((c) => [c, ...flat(c.components || [])]);
const parts = (p) => flat(JSON.parse(JSON.stringify(p.components)));
const words = (p) => parts(p).map((c) => c.content).filter(Boolean).join('\n');
const buttons = (p) => parts(p).filter((c) => c.type === 2).map((c) => c.custom_id);
const inChannel = (id) => discord.sent.filter((m) => m.to === id);

let server;
let base;
before(async () => {
  server = store.createStore({
    client,
    screen: async () => ({ ok: true }),
    provider: { name: 'wallet', create: async (o) => ({ paymentId: `ltc:${o.id}`, address: 'ltc1qtest', amount: '0.01', url: null }) },
    vouch: (o, comment) => shop.webVouch(client, o, comment),
    problem: (o, message) => shop.webProblem(client, o, message),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  discord.sent = [];
  discord.refuse.clear();
  db.exec('DELETE FROM vouches; DELETE FROM past_vouches');
});

let n = 0;
let code;
const call = (p, token, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-order-token': token, 'x-real-ip': `10.1.0.${n}`, ...headers }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, ...(await r.json()) }));
const view = (token) => fetch(`${base}/api/order`, { headers: { 'x-order-token': token } }).then((r) => r.json());
/** A website order made through the checkout, delivered unless told otherwise. */
async function webOrder({ delivered = true, by = 'sup1', qty = 1 } = {}) {
  n++;
  if (!suppliers.get(by)) db.prepare(`INSERT INTO suppliers (user_id, status, created_at) VALUES (?, 'approved', 1)`).run(by);
  const pid = products.add(`Vouch Cape ${n}`, '', '');
  code = `AB${String(n).padStart(3, '0')}-CDEFG-HJKLM-NPQRS-TVWX`;
  codes.add(pid, by, 1000, Array.from({ length: qty }, (_, i) => code + i));
  const { token, ref } = await call('/api/checkout', '', { productId: pid, quantity: qty, coin: 'ltc', expectedTotalCents: withFee(1000 * qty), acceptTerms: true });
  if (delivered) await shop.deliver(client, ref, { force: true });
  discord.sent = [];
  return { token, id: ref };
}

test('a delivered website order can vouch once: the normal card, no mention, nobody pinged', async () => {
  const { token, id } = await webOrder({ qty: 2 });
  assert.equal((await view(token)).canVouch, true);
  assert.deepEqual(await call('/api/order/vouch', token, { comment: '  very\nquick  ' }), { status: 200, ok: true });
  const [card] = inChannel('vouches');
  assert.match(card.text, /Vouch #\d+/);
  assert.match(card.text, /\*\*2x\*\* Vouch Cape/);
  assert.match(card.text, /Website buyer/);
  assert.match(card.text, /> very quick/);
  assert.doesNotMatch(card.text, /<@|web:|\$/);
  assert.deepEqual(card.payload.allowedMentions, { parse: [] });
  assert.match(inChannel('orders')[0].text, new RegExp(`website buyer for order #${id}`));

  const v = await view(token);
  assert.deepEqual([v.canVouch, v.vouched], [false, true]);
  assert.equal((await call('/api/order/vouch', token, { comment: 'again' })).status, 409);
  assert.equal(inChannel('vouches').length, 1);
});

test('the site and Discord share one claim: an order never vouches twice, however they race', async () => {
  const { token, id } = await webOrder();
  const press = (o) => {
    const said = [];
    return shop.handle({ customId: `vouch:modal:${o.id}`, client, said, user: { id: o.user_id, username: 'x', displayAvatarURL: () => 'https://cdn.example/a.png' },
      fields: { getTextInputValue: () => 'from discord' }, reply: async (p) => said.push(words(p)) }).then(() => said);
  };
  const o = orders.get(id);
  const [a, said, b] = await Promise.all([call('/api/order/vouch', token, { comment: 'one' }), press(o), call('/api/order/vouch', token, { comment: 'two' })]);
  assert.equal(inChannel('vouches').length, 1);
  assert.equal(vouches.publicCount(), 1);
  assert.equal([a.status === 200, /Your vouch is up/.test(said[0]), b.status === 200].filter(Boolean).length, 1);
});

test('Discord refuses the card: nothing is shown and the buyer can try again, from the site and from Discord', async () => {
  const { token, id } = await webOrder();
  discord.refuse.add('vouches');
  assert.deepEqual(await call('/api/order/vouch', token, { comment: 'nice' }), { status: 503, error: 'not_sent' });
  assert.equal((await view(token)).canVouch, true);
  assert.equal(vouches.publicCount(), 0);

  const said = [];
  const modal = { customId: `vouch:modal:${id}`, client, user: { id: orders.get(id).user_id, username: 'x', displayAvatarURL: () => 'https://cdn.example/a.png' }, fields: { getTextInputValue: () => 'hi' }, reply: async (p) => said.push(words(p)) };
  await shop.handle(modal);
  assert.match(said[0], /couldn't be posted/);

  discord.refuse.clear();
  assert.equal((await call('/api/order/vouch', token, { comment: 'nice' })).status, 200);
  assert.equal(inChannel('vouches').length, 1);
});

test('what a visitor types reaches Discord as plain text, without codes or order links', async () => {
  const { token } = await webOrder();
  await call('/api/order/vouch', token, { comment: `@everyone <@123> [x](https://bad.example) **b** ${code}0 ${token}` });
  const { text } = inChannel('vouches')[0];
  assert.match(text, /\\@everyone \\<\\@123\\> \\\[x\\\]\\\(https\\:\/\/bad\.example\\\) \\\*\\\*b\\\*\\\*/);
  const page = await fetch(`${base}/api/vouches`).then((r) => r.text());
  for (const out of [text, page]) assert.ok(!out.includes(code) && !out.includes(token));

  await call('/api/order/problem', token, { message: `${code}0 is used, <@&888> @here` });
  const [staff] = inChannel('actions');
  assert.ok(!staff.text.includes(code));
  assert.deepEqual(staff.payload.allowedMentions, { parse: [], roles: ['777'] }, 'only the staff role can be pinged');
});

test('vouches and messages need the private link, a delivered order for a vouch, and sensible text', async () => {
  const open = await webOrder({ delivered: false });
  assert.deepEqual(await call('/api/order/vouch', open.token, { comment: 'hi' }), { status: 409, error: 'not_delivered' });
  const { token } = await webOrder();
  for (const p of ['vouch', 'problem']) assert.equal((await call(`/api/order/${p}`, 'x'.repeat(43), { comment: 'hi', message: 'hi' })).status, 404);
  for (const comment of ['', '  \n ', '\u200b', 'a'.repeat(121), 5, null, { a: 1 }]) assert.equal((await call('/api/order/vouch', token, { comment })).status, 400, JSON.stringify(comment));
  assert.equal((await call('/api/order/problem', open.token, { message: 'a'.repeat(301) }, { 'x-real-ip': '10.9.9.9' })).status, 400);
  assert.equal((await call('/api/order/vouch', token, { comment: 'hi' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal(discord.sent.length, 0);
  assert.equal((await call('/api/order/vouch', token, { comment: 'a'.repeat(120) }, { 'x-real-ip': '10.9.9.9' })).status, 200);
});

test('Get staff before delivery: staff are pinged once with the order and the message, no money is touched', async () => {
  const { token, id } = await webOrder({ delivered: false });
  assert.equal((await call('/api/order/problem', token, { message: 'I sent it\n10 minutes ago' })).status, 200);
  const [m] = inChannel('actions');
  assert.match(m.text, /<@&777>/);
  assert.match(m.text, new RegExp(`order #${id} .*not paid yet`));
  assert.match(m.text, /> I sent it 10 minutes ago/);
  assert.deepEqual(buttons(m.payload), []);
  assert.equal((await view(token)).problemSent, true);
  assert.deepEqual(await call('/api/order/problem', token, { message: 'hello?' }), { status: 409, error: 'already' });
  assert.equal(inChannel('actions').length, 1);

  const o = orders.get((await webOrder({ delivered: false })).id);
  await Promise.all([shop.webProblem(client, o, 'one'), shop.webProblem(client, o, 'two')]);
  assert.equal(inChannel('actions').length, 1, 'two sent at once are one message');
});

test("Get staff after delivery: the supplier's money is held and staff get the same report card a Discord buyer's report makes", async () => {
  const { token, id } = await webOrder();
  assert.equal(funds.frozenForOrder(id), 0);
  assert.equal((await call('/api/order/problem', token, { message: 'already used' })).status, 200);
  assert.ok(funds.frozenForOrder(id) > 0);
  const [m] = inChannel('actions');
  assert.match(m.text, /\$9 frozen/);
  const { id: rep } = db.prepare(`SELECT id FROM reports WHERE order_id = ? AND status = 'open'`).get(id);
  assert.deepEqual(buttons(m.payload), [`rep:replace:${rep}`, `rep:refund:${rep}`, `rep:dismiss:${rep}`]);
});

test('asking for staff before delivery does not use up the message for a bad code after it', async () => {
  const { token, id } = await webOrder({ delivered: false });
  assert.equal((await call('/api/order/problem', token, { message: 'where is it' })).status, 200);
  await new Promise((r) => setTimeout(r, 5));
  await shop.deliver(client, id, { force: true });
  assert.equal((await view(token)).problemSent, false);

  discord.sent = [];
  discord.refuse.add('actions');
  assert.equal((await call('/api/order/problem', token, { message: 'already used' })).status, 503);
  discord.refuse.clear();
  assert.equal((await call('/api/order/problem', token, { message: 'already used' })).status, 200);
  assert.ok(funds.frozenForOrder(id) > 0);
  assert.equal((await view(token)).problemSent, true);
  assert.equal((await call('/api/order/problem', token, { message: 'hello?' })).status, 409);
});

test('Get staff after 24 hours is refused and the order can still be reported inside the window', async () => {
  const late = await webOrder();
  db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(Date.now() - 25 * 3600000, late.id);
  assert.deepEqual(await call('/api/order/problem', late.token, { message: 'already used' }), { status: 409, error: 'late' });
  assert.equal((await view(late.token)).problemSent, false);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM reports WHERE order_id = ?`).get(late.id).n, 0);

  const fresh = await webOrder();
  assert.equal((await call('/api/order/problem', fresh.token, { message: 'already used' })).status, 200);
});

test('Get staff that never reached Discord can be sent again', async () => {
  const { token } = await webOrder();
  discord.refuse.add('actions');
  assert.deepEqual(await call('/api/order/problem', token, { message: 'help' }), { status: 503, error: 'not_sent' });
  assert.equal((await view(token)).problemSent, false);
  discord.refuse.clear();
  assert.equal((await call('/api/order/problem', token, { message: 'help' })).status, 200);
  assert.equal(inChannel('actions').length, 1);
});

test('maintenance: an order opened before it can still vouch and get staff, the vouches page is closed', async () => {
  const { token } = await webOrder();
  config.store.maintenance = true;
  try {
    assert.equal((await call('/api/order/vouch', token, { comment: 'ok' })).status, 200);
    assert.equal((await call('/api/order/problem', token, { message: 'help' })).status, 200);
    assert.equal((await fetch(`${base}/vouches`)).status, 503);
  } finally {
    config.store.maintenance = false;
  }
});

test('the site shows Discord vouches and older ones, newest first, 30 a page, with no ids or amounts', async () => {
  const { id } = await webOrder({ qty: 2 });
  const past = db.prepare('INSERT INTO past_vouches (ref, name, comment, created_at) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= 31; i++) past.run(`DISCORD-VOUCH-${i}`, `old${i}`, `past ${i}`, 1000 * i);
  past.run('blank', 'x', '  ', 5);
  vouches.claim({ ...orders.get(id), user_id: '4242424242' }, 'hey <@4242424242> <:pog:99887766> nice', 'Steve');

  const get = (q) => fetch(`${base}/api/vouches${q}`).then((r) => r.json());
  const one = await get('');
  assert.deepEqual([one.count, one.page, one.pages, one.vouches.length], [32, 1, 2, 30]);
  assert.deepEqual(one.vouches[0], { name: 'Steve', comment: 'hey :pog: nice', at: one.vouches[0].at, item: `2x ${products.get(orders.get(id).product_id).name}` });
  assert.deepEqual(one.vouches[1], { name: 'old31', comment: 'past 31', at: 31000, item: null });
  assert.doesNotMatch(JSON.stringify(one), /4242424242|DISCORD-VOUCH|web:/);
  const two = await get('?page=2');
  assert.deepEqual(two.vouches.map((v) => v.name), ['old2', 'old1']);
  assert.equal((await get('?page=99')).page, 2, 'past the end shows the last page');
  for (const bad of ['0', '-1', 'x', '1.5', '']) assert.equal((await get(`?page=${bad}`)).page, 1);

  const cat = await fetch(`${base}/api/catalog`).then((r) => r.json());
  assert.deepEqual(cat.vouches, { count: 32, latest: one.vouches.slice(0, 3) });
});

test('vouches from before names were saved get one from Discord; ones it cannot find are tried again next time', async () => {
  vouches.add(1, '11', 100, 'a');
  vouches.add(1, '11', 100, 'b');
  vouches.add(1, '22', 100, 'c');
  discord.names = { 11: { username: 'eleven', globalName: 'Eleven' } };
  await shop.fillVouchNames(client);
  const names = () => Object.fromEntries(vouches.public().map((v) => [v.comment, v.name]));
  assert.deepEqual(names(), { a: 'Eleven', b: 'Eleven', c: 'Capeify buyer' });
  discord.names = { 11: { username: 'renamed' }, 22: { username: 'twentytwo', globalName: null } };
  await shop.fillVouchNames(client);
  assert.deepEqual(names(), { a: 'Eleven', b: 'Eleven', c: 'twentytwo' });
});

test('import-vouches copies the old site once, reads it only, and prints counts only', () => {
  const old = path.join(dir, 'old.db');
  const src = new DatabaseSync(old);
  src.exec(`CREATE TABLE reviews (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL UNIQUE, discord_id TEXT, username TEXT, rating INTEGER, text TEXT, created_at TEXT);
    INSERT INTO reviews (order_id, discord_id, username, rating, text, created_at) VALUES
      ('DISCORD-VOUCH-046', '123456789', 'Alex', 5, '+vouch <@555> fast', '2026-03-04 05:06:07'),
      ('DISCORD-VOUCH-047', '123456789', 'Sam', 5, 'legit', '2026-03-05 05:06:07'),
      ('DISCORD-VOUCH-048', '123456789', 'Bad', 5, 'no date', 'yesterday')`);
  src.close();
  const before = fs.readFileSync(old);
  const target = path.join(dir, 'target.db');
  const run = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'import-vouches.js'), old, ...args], { env: { ...process.env, DB_PATH: target }, encoding: 'utf8' });

  assert.match(run('--dry'), /Would copy 2\. 0 already here\. 1 skipped/);
  assert.equal(fs.existsSync(target), false, 'a dry run does not even create the database');
  const out = run();
  assert.match(out, /Copied 2\./);
  assert.doesNotMatch(out, /Alex|Sam|legit/);
  assert.match(run('--dry'), /Would copy 0\. 2 already here/);
  assert.match(run(), /Copied 0\. 2 already here/);
  const t = new DatabaseSync(target, { readOnly: true });
  assert.deepEqual(t.prepare('SELECT * FROM past_vouches ORDER BY ref').all().map((r) => ({ ...r })), [
    { ref: 'DISCORD-VOUCH-046', name: 'Alex', comment: '+vouch fast', created_at: Date.UTC(2026, 2, 4, 5, 6, 7) },
    { ref: 'DISCORD-VOUCH-047', name: 'Sam', comment: 'legit', created_at: Date.UTC(2026, 2, 5, 5, 6, 7) }]);
  t.close();
  assert.deepEqual(fs.readFileSync(old), before);
});
