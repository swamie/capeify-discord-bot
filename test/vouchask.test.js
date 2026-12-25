const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { Client, ChannelType, MessageFlags } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-vouchask-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, setting, db } = require('../src/db');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const vet = require('../src/features/trust');
const commands = require('../src/commands');

const STAFF = '9';
guild.PAYERS.clear();
guild.PAYERS.add(STAFF);
for (const [k, v] of Object.entries({ vouches: 'vouches', logActions: 'actlog', logOrders: 'ordlog' })) guild.set(k, v);
codecheck.checkOrder = async () => ({ good: [], bad: [], unknown: [] });

const [pid] = products.all().map((p) => p.id);
const ASK = 'Thanks for buying from Capeify! Please leave a vouch with the button below.';
const theAsk = (to, body) => body.includes(ASK);
const askBeforeTold = (orderId) => (to, body) => theAsk(to, body) && !orders.get(orderId).told_at;
const allButTheAskTo = (...places) => (to, body) => places.includes(to) && !theAsk(to, body);
const raw = (p) => JSON.parse(JSON.stringify(p.components || []));
const text = (p) => JSON.stringify(raw(p));
const buttons = (list) => list.flatMap((c) => (c.type === 2 ? [c] : buttons(c.components || [])));

function world() {
  const w = { log: [], closed: new Set(), gone: new Set(), refuse: () => false };
  const send = (to) => async (p) => {
    if (w.closed.has(to) || w.refuse(to, text(p))) throw new Error(`refused in ${to}`);
    const m = { id: `m${w.log.length + 1}`, channelId: to, to, components: raw(p) };
    w.log.push(m);
    return m;
  };
  const edit = async (id, p) => { w.log.find((m) => m.id === id).components = raw(p); };
  w.client = {
    user: { id: 'bot' },
    channels: { fetch: async (id) => {
      if (w.gone.has(id)) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      return { id, send: send(id), messages: { edit, fetch: async (mid) => ({ id: mid, edit: async () => ({}) }) } };
    } },
    users: { fetch: async (id) => ({ id, username: `u${id}`, send: send(`dm:${id}`) }) },
  };
  w.in = (to) => w.log.filter((m) => m.to === to);
  w.asks = () => w.log.filter((m) => JSON.stringify(m.components).includes(ASK));
  return w;
}

let n = 0;
function paidOrder({ qty = 1, by = 'house' } = {}) {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, by, 400, Array.from({ length: qty }, () => `VASK-${String(++n).padStart(5, '0')}-11111-22222-33333`));
  const buyer = `b${n}`;
  const o = orders.reserve(buyer, pid, qty, 'ltc', 30);
  orders.update(o.id, { channel_id: `t${o.id}`, message_id: 'card' });
  return { id: o.id, buyer, ticket: `t${o.id}`, dm: `dm:${buyer}` };
}
const askedAt = (id) => orders.get(id).vouch_asked_at;

function act(w, userId, extra) {
  const said = [], modals = [];
  const i = {
    user: { id: userId, username: `u${userId}`, displayAvatarURL: () => 'https://cdn.example/a.png' }, client: w.client, said, modals,
    member: userId === STAFF ? { permissions: { has: () => true } } : null, channel: { id: 'c', send: async () => ({}) },
    reply: async (p) => said.push(text(p)), followUp: async (p) => said.push(text(p)), editReply: async (p) => said.push(text(p)), deferUpdate: async () => {}, deferReply: async () => {},
    showModal: async (m) => modals.push(m.toJSON().custom_id), ...extra,
  };
  return i;
}
const press = async (w, id, user, message) => { const i = act(w, user, { customId: `order:vouch:${id}`, message }); await shop.handle(i); return i; };
const submit = async (w, id, user, message, comment = 'fast and easy') => { const i = act(w, user, { customId: `vouch:modal:${id}`, message, fields: { getTextInputValue: () => comment } }); await shop.handle(i); return i; };
const staff = async (w, sub, o) => { const i = act(w, STAFF, { commandName: 'order', options: { getSubcommand: () => sub, getInteger: (k) => o[k] ?? null, getBoolean: () => null, getString: () => null, getUser: () => null } }); await commands.run(i); return i; };

test('one vouch message per order, right after the delivery card in the ticket, also for several codes', async () => {
  for (const qty of [1, 3]) {
    const w = world();
    const { id, ticket, dm } = paidOrder({ qty });
    w.refuse = askBeforeTold(id);
    assert.equal(await shop.deliver(w.client, id), 'delivered');
    const [card, ask, ...more] = w.in(ticket);
    assert.match(JSON.stringify(card.components), /Order delivered/);
    assert.deepEqual(buttons(card.components).map((b) => b.custom_id), [`order:reveal:${id}`, `order:problem:${id}`, `order:close:${id}`]);
    assert.deepEqual(ask.components[0].components.map((c) => c.content).filter(Boolean), [ASK]);
    assert.deepEqual(buttons(ask.components).map((b) => [b.custom_id, b.label, b.style]), [[`order:vouch:${id}`, 'Vouch', 3]]);
    assert.equal(more.length, 0);
    assert.equal(w.asks().length, 1);
    assert.equal(w.in(dm).length, 1, 'only the codes in the DM');
    assert.ok(askedAt(id));
  }
});

test('DMs closed: the card with Reveal, then the vouch message, both in the ticket', async () => {
  const w = world();
  const { id, ticket, dm } = paidOrder();
  w.closed.add(dm);
  await shop.deliver(w.client, id);
  assert.deepEqual(w.in(ticket).map((m) => buttons(m.components)[0].custom_id), [`order:reveal:${id}`, `order:vouch:${id}`]);
});

test('delivery mode dm with DMs open: codes in the DM, card and vouch message in the ticket', async () => {
  setting.set('delivery.mode', 'dm');
  try {
    const w = world();
    const { id, ticket, dm } = paidOrder();
    await shop.deliver(w.client, id);
    assert.equal(w.in(dm).length, 1);
    assert.deepEqual(w.in(ticket).map((m) => buttons(m.components)[0].custom_id), [`order:problem:${id}`, `order:vouch:${id}`]);
  } finally { setting.set('delivery.mode', null); }
});

test('no ticket to post in but the DM arrived: the vouch message follows the codes in the DM and its button closes there too', async () => {
  for (const broken of ['gone', 'closed']) {
    const w = world();
    const { id, buyer, ticket, dm } = paidOrder();
    w[broken].add(ticket);
    await shop.deliver(w.client, id);
    const [sent, ask] = w.in(dm);
    assert.match(JSON.stringify(sent.components), /VASK-/);
    assert.deepEqual(w.asks(), [ask]);
    await submit(w, id, buyer, ask);
    assert.deepEqual(buttons(ask.components).map((b) => [b.label, b.disabled]), [['Vouched, thank you', true]]);
  }
});

test('a delivery that reaches nobody asks for nothing; /order deliver then sends the codes and one vouch message', async () => {
  const w = world();
  const { id, ticket, dm } = paidOrder();
  w.refuse = allButTheAskTo(dm, ticket);
  await shop.deliver(w.client, id);
  assert.equal(w.asks().length, 0);
  assert.equal(askedAt(id), null);
  await staff(w, 'deliver', { id });
  assert.equal(w.asks().length, 0, 'the resend reached nobody either');
  w.refuse = () => false;
  const i = await staff(w, 'deliver', { id });
  assert.match(i.said[0], /Sent the same codes/);
  assert.match(JSON.stringify(w.in(dm)[0].components), /VASK-/);
  assert.deepEqual(w.in(ticket).map((m) => buttons(m.components)[0].custom_id), [`order:reveal:${id}`, `order:vouch:${id}`]);
  await staff(w, 'deliver', { id });
  assert.equal(w.in(dm).length, 2, 'the codes go out again');
  assert.equal(w.asks().length, 1, 'the vouch message does not');
});

test('/order deliver asks in the DM when the ticket is gone or refuses the note', async () => {
  for (const ticketIs of ['gone', 'closed']) {
    const w = world();
    const { id, ticket, dm } = paidOrder();
    w.closed.add(dm);
    w[ticketIs].add(ticket);
    await shop.deliver(w.client, id);
    w.closed.delete(dm);
    await staff(w, 'deliver', { id });
    assert.equal(w.in(dm).length, 2, ticketIs);
    assert.deepEqual(w.asks(), [w.in(dm)[1]]);
  }
});

test('a resend that fails to ask again keeps the first ask on record', async () => {
  const w = world();
  const { id, ticket } = paidOrder();
  await shop.deliver(w.client, id);
  w.gone.add(ticket);
  const { fetch } = w.client.users;
  let lookups = 0;
  w.client.users.fetch = async (...a) => { if (++lookups > 1) throw new Error('Discord is down'); return fetch(...a); };
  await staff(w, 'deliver', { id });
  assert.equal(lookups, 2, 'the codes went out, then the vouch message had nowhere to go');
  w.client.users.fetch = fetch;
  await staff(w, 'deliver', { id });
  assert.equal(w.asks().length, 1);
});

test('a restart or two hand overs at once never send a second vouch message', async () => {
  const w = world();
  const { id, dm } = paidOrder();
  await shop.deliver(w.client, id);
  db.prepare('UPDATE orders SET told_at = NULL WHERE id = ?').run(id);
  await shop.finishDeliveries(w.client);
  assert.equal(w.in(dm).length, 2, 'codes handed over again');
  assert.equal(w.asks().length, 1);

  const w2 = world();
  const two = paidOrder();
  orders.fulfill(two.id);
  await Promise.all([shop.finishDeliveries(w2.client), shop.finishDeliveries(w2.client)]);
  assert.equal(w2.in(two.dm).length, 2, 'both hand overs ran');
  assert.equal(w2.asks().length, 1);
});

test('only the vouch message fails: the order stays delivered, the supplier is credited and told, and it can still be asked later', async (t) => {
  suppliers.setStatus('701', 'approved');
  setting.set('supch.701', 'desk701');
  const w = world();
  const { id, ticket } = paidOrder({ by: '701' });
  w.refuse = theAsk;
  const logged = t.mock.method(console, 'error', () => {});
  assert.equal(await shop.deliver(w.client, id), 'delivered');
  assert.match(logged.mock.calls.map((c) => c.arguments.join(' ')).join(), new RegExp(`order #${id} vouch message`));
  logged.mock.restore();
  const o = orders.get(id);
  assert.equal(o.status, 'delivered');
  assert.ok(o.told_at);
  assert.equal(o.vouch_asked_at, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ledger WHERE order_id = ? AND amount_cents > 0').get(id).n, 1);
  assert.match(JSON.stringify(w.in('desk701').map((m) => m.components)), new RegExp(`#${id}`));
  assert.match(JSON.stringify(w.in('ordlog').map((m) => m.components)), new RegExp(`Delivered order #${id}`));
  assert.equal(w.in(ticket).length, 1);
  w.refuse = () => false;
  await staff(w, 'deliver', { id });
  assert.equal(w.asks().length, 1);
});

test('a replacement code never asks for a vouch, by command or from a report', async () => {
  suppliers.setStatus('702', 'approved');
  for (const how of ['command', 'report']) {
    const w = world();
    const { id, buyer, ticket, dm } = paidOrder();
    w.refuse = theAsk;
    await shop.deliver(w.client, id);
    w.refuse = () => false;
    codes.add(pid, '702', 400, [`VASK-NEW${how === 'command' ? 1 : 2}0-11111-22222-33333`]);
    if (how === 'command') await staff(w, 'replace', { id, code: 1 });
    else {
      const c = codes.forOrder(id)[0];
      const rep = trust.addReport({ orderId: id, codeN: 1, codeId: c.id, supplierId: 'house', userId: buyer, reason: 'invalid', note: 'x' });
      await vet.decideReport(act(w, STAFF), 'replace', rep);
    }
    assert.match(JSON.stringify(w.in(dm).at(-1).components), /VASK-NEW/, how);
    assert.equal(w.in(ticket).length, 2, 'delivery card and the replacement note');
    assert.equal(w.asks().length, 0, how);
    assert.equal(askedAt(id), null);
  }
});

test('/order replace tells staff when the new code reached nobody, and only then', async () => {
  for (const reachable of [true, false]) {
    const w = world();
    const { id, ticket, dm } = paidOrder();
    await shop.deliver(w.client, id);
    if (!reachable) w.refuse = (to) => [dm, ticket].includes(to);
    codes.add(pid, '702', 400, [`VASK-REACH${reachable ? 1 : 2}-11111-22222-33333`]);
    const i = await staff(w, 'replace', { id, code: 1 });
    assert.match(i.said.join(), /Replaced\./);
    assert.equal(/Could not reach the buyer/.test(i.said.join()), !reachable);
  }
});

test('one vouch per order, only by its buyer, and then the button is off', async () => {
  const w = world();
  const { id, buyer, ticket } = paidOrder();
  await shop.deliver(w.client, id);
  const [card, ask] = w.in(ticket);
  const before = JSON.stringify(card.components);

  const other = await press(w, id, 'stranger', ask);
  assert.deepEqual(other.modals, []);
  await submit(w, id, 'stranger', ask);
  assert.equal(w.in('vouches').length, 0);
  assert.equal(buttons(ask.components)[0].disabled ?? false, false);

  assert.deepEqual((await press(w, id, buyer, ask)).modals, [`vouch:modal:${id}`]);
  const done = await submit(w, id, buyer, ask);
  assert.match(done.said[0], /Your vouch is up/);
  assert.equal(w.in('vouches').length, 1);
  assert.deepEqual(buttons(ask.components).map((b) => [b.custom_id, b.label, b.disabled]), [[`order:vouch:${id}`, 'Vouched, thank you', true]]);
  assert.match(JSON.stringify(ask.components), new RegExp(ASK), 'the text stays');
  assert.equal(JSON.stringify(card.components), before);

  const again = await press(w, id, buyer, ask);
  assert.deepEqual(again.modals, []);
  assert.match(again.said[0], /already vouched/);
  assert.match((await submit(w, id, buyer, ask, 'second')).said[0], /already vouched/);
  assert.equal(w.in('vouches').length, 1);
});

test('two vouch forms sent at the same moment post one vouch', async () => {
  const w = world();
  const { id, buyer, ticket } = paidOrder();
  await shop.deliver(w.client, id);
  const ask = w.in(ticket)[1];
  const both = await Promise.all([submit(w, id, buyer, ask, 'one'), submit(w, id, buyer, ask, 'two')]);
  assert.equal(w.in('vouches').length, 1);
  assert.equal(both.filter((i) => /already vouched/.test(i.said[0])).length, 1);
});

test('a vouch still counts when its message is gone or was never known', async () => {
  for (const message of [null, { id: 'm404', channelId: 'deleted', components: [] }]) {
    const w = world();
    w.gone.add('deleted');
    const { id, buyer } = paidOrder();
    await shop.deliver(w.client, id);
    assert.match((await submit(w, id, buyer, message)).said[0], /Your vouch is up/);
    assert.equal(w.in('vouches').length, 1);
    assert.match(JSON.stringify(w.in('ordlog').at(-1).components), /Vouch #/, 'staff still see it');
  }
});

test('the button on an old delivery card still works, and only that button changes', async () => {
  const w = world();
  const { id, buyer } = paidOrder();
  await shop.deliver(w.client, id);

  const cdn = 'https://cdn.discordapp.com/attachments/100/200/strip-delivered.png?ex=1&is=2&hm=3';
  const row = [
    { type: 2, id: 6, custom_id: `order:vouch:${id}`, label: 'Vouch', style: 3 },
    { type: 2, id: 7, custom_id: `order:problem:${id}`, label: 'Report', style: 4 },
    { type: 2, id: 8, custom_id: `order:close:${id}`, label: 'Close', style: 2 },
  ];
  const card = (media, buttonRow) => [{ type: 17, id: 1, accent_color: 123, spoiler: false, components: [
    { type: 12, id: 2, items: [{ media, description: null, spoiler: false }] },
    { type: 10, id: 3, content: '### Order delivered' },
    { type: 14, id: 4, divider: true, spacing: 1 },
    { type: 12, id: 9, items: [{ media: { url: 'https://example.com/pic.png' }, description: null, spoiler: false }] },
    { type: 1, id: 5, components: buttonRow },
  ] }];
  const discord = new Client({ intents: [] });
  const requests = [];
  discord.rest.patch = async (route, { body, files }) => { requests.push({ route, body: JSON.parse(JSON.stringify(body)), files }); return { id: '300', channel_id: '100' }; };
  const ch = discord.channels._add({ id: '100', type: ChannelType.DM, recipients: [] }, null, { cache: true, allowUnknownGuild: true });
  // Discord leaves "attachments" empty on these messages and puts attachment_id on the media instead.
  const message = ch.messages._add({ id: '300', channel_id: '100', flags: MessageFlags.IsComponentsV2, attachments: [], embeds: [], mentions: [], mention_roles: [],
    components: card({ url: cdn, proxy_url: cdn, width: 600, height: 100, content_type: 'image/png', attachment_id: '200' }, row) });
  const fetch = w.client.channels.fetch;
  w.client.channels.fetch = async (cid) => (cid === '100' ? ch : fetch(cid));

  assert.deepEqual((await press(w, id, buyer, message)).modals, [`vouch:modal:${id}`]);
  await submit(w, id, buyer, message);
  assert.equal(w.in('vouches').length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].route, '/channels/100/messages/300');
  assert.equal(requests[0].body.flags, MessageFlags.IsComponentsV2);
  assert.ok(!('attachments' in requests[0].body), 'so the uploaded banner is kept');
  assert.deepEqual(requests[0].files, []);
  assert.deepEqual(requests[0].body.components, card({ url: 'attachment://strip-delivered.png' }, [{ ...row[0], label: 'Vouched, thank you', disabled: true }, row[1], row[2]]));
  await discord.destroy();
});

test('an older database: buyers who were told count as asked, the ones still waiting for their codes do not', () => {
  const file = path.join(dir, 'old.db');
  const start = () => execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db.js'))})`], { env: { ...process.env, DB_PATH: file } });
  start();
  const old = new DatabaseSync(file);
  old.exec('ALTER TABLE orders DROP COLUMN vouch_asked_at');
  const add = old.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, coin, status, created_at, expires_at, told_at) VALUES ('1', 1, 1, 100, 'ltc', ?, 1, 1, ?)`);
  add.run('delivered', 777);
  add.run('delivered', null);
  add.run('pending', null);
  old.close();
  start();
  start();
  const now = new DatabaseSync(file);
  assert.deepEqual(now.prepare('SELECT vouch_asked_at v FROM orders ORDER BY id').all().map((r) => r.v), [777, null, null]);
  now.close();
});

test('cleanup', async () => {
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
