// Tests for staff `/order vouch`: post the delivered + Vouch panels, buyer writes the vouch.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-ordervouch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, vouches, tickets, serviceVouches, setting, db } = require('../src/db');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const commands = require('../src/commands');

const [pid] = products.all().map((p) => p.id);
const STAFF_ID = '9001';
const STAFF_ROLE = '7777';
const BUYER_ID = '5001';
const OTHER_ID = '5002';
const TICKET = 'ticket';

for (const [k, v] of Object.entries({ vouches: 'vouches', logOrders: 'orders', staffRole: STAFF_ROLE })) guild.set(k, v);

const flat = (list) => list.flatMap((c) => [c, ...flat(c.components || [])]);
const words = (p) => flat(JSON.parse(JSON.stringify(p.components || []))).map((c) => c.content).filter(Boolean).join('\n');
const buttons = (p) => flat(JSON.parse(JSON.stringify(p.components || []))).filter((c) => c.type === 2);

const users = {
  [BUYER_ID]: { id: BUYER_ID, username: 'happybuyer', globalName: 'Happy Buyer', displayAvatarURL: () => 'https://cdn.example/buyer.png' },
  [OTHER_ID]: { id: OTHER_ID, username: 'servicebuyer', globalName: 'Service Buyer', displayAvatarURL: () => 'https://cdn.example/service.png' },
};

function world() {
  const sent = { vouches: [], orders: [], ticket: [] };
  const deleted = [];
  const refuse = new Set();
  const channel = (name) => ({
    id: name,
    isTextBased: () => true,
    send: async (payload) => {
      if (refuse.has(name)) throw new Error(`refused in ${name}`);
      const m = { id: `m${sent.vouches.length + sent.orders.length + sent.ticket.length + 1}`, channelId: name, text: words(payload), payload };
      sent[name].push(m);
      return m;
    },
    messages: {
      delete: async (mid) => { deleted.push(mid); },
      edit: async () => ({}),
    },
  });
  const chans = { vouches: channel('vouches'), orders: channel('orders'), ticket: channel(TICKET) };
  const client = {
    user: { id: 'bot' },
    channels: { fetch: async (id) => chans[id] || null },
    users: { fetch: async (id) => users[id] || null },
  };
  return { sent, deleted, refuse, client, ticket: chans.ticket };
}

let seq = 0;
function makeOrder({ buyer = BUYER_ID, delivered = true, source = 'discord', qty = 1, price = 2500, agoMs = 0, channelId = TICKET } = {}) {
  seq++;
  codes.add(pid, 'house', price, Array.from({ length: qty }, (_, i) => `OV${String(seq).padStart(3, '0')}-AAAAA-BBBBB-CCCCC-${String(i).padStart(5, '0')}`));
  const o = orders.reserve(buyer, pid, qty, 'ltc', 30, { source });
  orders.update(o.id, { channel_id: channelId });
  if (delivered) {
    orders.fulfill(o.id);
    const when = Date.now() - agoMs;
    db.prepare('UPDATE orders SET paid_at = ?1, told_at = ?1 WHERE id = ?2').run(when, o.id);
  }
  return orders.get(o.id);
}

function openServiceTicket(buyer = BUYER_ID) {
  const tid = tickets.add('support', buyer, { service: 'showdown' });
  tickets.setChannel(tid, TICKET);
  return tickets.byChannel(TICKET);
}

async function runOrderVouch(w, { staff = true, userId = STAFF_ID, service = null, id = null, buyer = null, channel = null } = {}) {
  const replies = [];
  let deferred = false;
  const member = staff
    ? { permissions: { has: () => false }, roles: { cache: new Set([STAFF_ROLE]) } }
    : { permissions: { has: () => false }, roles: { cache: new Set() } };
  const ch = channel || w.ticket;
  const interaction = {
    commandName: 'order',
    user: { id: userId, username: staff ? 'staffuser' : 'regularuser' },
    member,
    client: w.client,
    channel: ch,
    channelId: ch.id,
    options: {
      getSubcommand: () => 'vouch',
      getString: (k) => (k === 'service' ? service : null),
      getInteger: (k) => (k === 'id' ? id : null),
      getUser: (k) => (k === 'buyer' ? buyer : null),
    },
    deferReply: async () => { deferred = true; },
    reply: async (p) => replies.push(words(p)),
    editReply: async (p) => replies.push(words(p)),
  };
  await commands.run(interaction);
  return { replies, deferred };
}

async function buyerVouch(w, customId, { user = users[BUYER_ID], comment = 'fast and easy', message = null } = {}) {
  const replies = [];
  const modals = [];
  const press = {
    customId,
    user,
    client: w.client,
    message,
    reply: async (p) => replies.push(words(p)),
    showModal: async (m) => modals.push(m.toJSON().custom_id),
  };
  await shop.handle(press);
  if (modals[0]) {
    await shop.handle({
      customId: modals[0],
      user,
      client: w.client,
      message,
      fields: { getTextInputValue: () => comment },
      reply: async (p) => replies.push(words(p)),
    });
  }
  return { replies, modals };
}

beforeEach(() => {
  db.exec("DELETE FROM vouches; DELETE FROM service_vouches; DELETE FROM tickets; DELETE FROM codes; DELETE FROM sales; DELETE FROM ledger; DELETE FROM orders; DELETE FROM customers; DELETE FROM settings WHERE key = 'autovouch.from'");
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('/order vouch command definition matches spec', () => {
  const orderDef = commands.defs.map((d) => d.toJSON()).find((d) => d.name === 'order');
  assert.ok(orderDef);
  assert.equal(orderDef.default_member_permissions, String(PermissionFlagsBits.ManageMessages));
  const sub = orderDef.options.find((o) => o.name === 'vouch');
  assert.ok(sub, 'vouch subcommand exists under /order');
  const byName = Object.fromEntries(sub.options.map((o) => [o.name, o]));
  assert.deepEqual(Object.keys(byName), ['service', 'buyer', 'id']);
  assert.equal(byName.service.required, true);
  assert.equal(byName.service.max_length, 80);
  assert.ok(!byName.buyer.required);
  assert.ok(!byName.id.required);
  assert.equal(byName.comment, undefined);
});

test('staff /order vouch in a service ticket posts the two panels, buyer vouch shows the typed service', async () => {
  const w = world();
  const tk = openServiceTicket(BUYER_ID);
  const { replies, deferred } = await runOrderVouch(w, { service: 'Snowball Showdown' });

  assert.equal(deferred, true, 'order vouch is in SLOW');
  assert.match(replies[0], new RegExp(`Asked <@${BUYER_ID}> to vouch for \\*\\*Snowball Showdown\\*\\*`));
  assert.equal(w.sent.ticket.length, 2);
  assert.equal(w.sent.vouches.length, 0, 'staff do not post the numbered card');

  const [delivered, ask] = w.sent.ticket;
  assert.match(delivered.text, /Order delivered/);
  assert.match(delivered.text, new RegExp(`<@${BUYER_ID}> your \\*\\*Snowball Showdown\\*\\* is done`));
  assert.doesNotMatch(delivered.text, /codes/i);
  assert.deepEqual(buttons(delivered.payload).map((b) => b.custom_id), [`tk:problem:${tk.id}`, `tk:close:${tk.id}`]);
  assert.deepEqual(delivered.payload.allowedMentions, { users: [BUYER_ID] });

  assert.match(ask.text, /Thanks for buying from Capeify! Please leave a vouch with the button below/);
  const sale = serviceVouches.open(TICKET, BUYER_ID);
  assert.ok(sale);
  assert.equal(sale.service, 'Snowball Showdown');
  assert.deepEqual(buttons(ask.payload).map((b) => [b.custom_id, b.label, b.style]), [[`vouch:svc:${sale.id}`, 'Vouch', 3]]);

  const done = await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'all 4 capes' });
  assert.deepEqual(done.modals, [`vouch:svcmodal:${sale.id}`]);
  assert.match(done.replies.at(-1), /Thanks/);
  assert.equal(w.sent.vouches.length, 1);

  const card = w.sent.vouches[0];
  assert.match(card.text, /Vouch #1/);
  assert.match(card.text, /\nSnowball Showdown\n/);
  assert.doesNotMatch(card.text, /\*\*1x\*\*/);
  assert.match(card.text, new RegExp(`<@${BUYER_ID}>`));
  assert.match(card.text, /happybuyer/);
  assert.match(card.text, /> all 4 capes/);
  assert.doesNotMatch(card.text, /\$/);
  assert.deepEqual(card.payload.allowedMentions, { parse: [] });

  const row = db.prepare('SELECT * FROM vouches WHERE number = 1').get();
  assert.equal(row.order_id, null);
  assert.equal(row.user_id, BUYER_ID);
  assert.equal(row.item, 'Snowball Showdown');
  assert.equal(serviceVouches.get(sale.id).vouched, 1);

  const pub = vouches.public();
  assert.equal(pub[0].item, 'Snowball Showdown');
  assert.equal(pub[0].name, 'Happy Buyer');
  assert.equal(pub[0].comment, 'all 4 capes');
});

test('buyer option works when the command is not run in a ticket', async () => {
  const w = world();
  const elsewhere = { id: 'elsewhere', send: w.ticket.send };
  w.sent.ticket = [];
  const { replies } = await runOrderVouch(w, { service: 'Snowball Showdown', buyer: users[OTHER_ID], channel: elsewhere });
  assert.match(replies[0], new RegExp(`Asked <@${OTHER_ID}>`));
  const sale = db.prepare('SELECT * FROM service_vouches WHERE user_id = ?').get(OTHER_ID);
  assert.equal(sale.service, 'Snowball Showdown');
  const done = await buyerVouch(w, `vouch:svc:${sale.id}`, { user: users[OTHER_ID], comment: 'smooth' });
  assert.match(done.replies.at(-1), /Thanks/);
  assert.match(w.sent.vouches[0].text, /\nSnowball Showdown\n/);
  assert.match(w.sent.vouches[0].text, new RegExp(`<@${OTHER_ID}>`));
});

test('already vouched service sale is rejected', async () => {
  const w = world();
  openServiceTicket(BUYER_ID);
  await runOrderVouch(w, { service: 'Snowball Showdown' });
  const sale = serviceVouches.open(TICKET, BUYER_ID);
  await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'first' });
  assert.equal(w.sent.vouches.length, 1);

  const again = await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'second' });
  assert.match(again.replies[0], /already vouched/);
  assert.equal(w.sent.vouches.length, 1);
});

test('another member cannot press the service Vouch button', async () => {
  const w = world();
  openServiceTicket(BUYER_ID);
  await runOrderVouch(w, { service: 'Snowball Showdown' });
  const sale = serviceVouches.open(TICKET, BUYER_ID);
  const res = await buyerVouch(w, `vouch:svc:${sale.id}`, { user: users[OTHER_ID] });
  assert.match(res.replies[0], /That's not your order/);
  assert.equal(res.modals.length, 0);
  assert.equal(w.sent.vouches.length, 0);
});

test('non-staff cannot run /order vouch', async () => {
  const w = world();
  openServiceTicket(BUYER_ID);
  const res = await runOrderVouch(w, {
    staff: false,
    userId: BUYER_ID,
    service: 'Snowball Showdown',
  });
  assert.match(res.replies[0], /Only staff can do that/);
  assert.equal(w.sent.ticket.length, 0);
  assert.equal(w.sent.vouches.length, 0);
});

test('no ticket and no buyer tells staff to run it in the ticket', async () => {
  const w = world();
  const res = await runOrderVouch(w, { service: 'Snowball Showdown' });
  assert.match(res.replies[0], /ticket, or give a buyer/);
  assert.equal(w.sent.ticket.length, 0);
});

test('cape order ticket: staff panels, buyer vouch shows typed service and uses up the order vouch', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  const { replies } = await runOrderVouch(w, { service: 'Snow Golem + Hero Cape' });
  assert.match(replies[0], new RegExp(`Asked <@${BUYER_ID}> to vouch for \\*\\*Snow Golem \\+ Hero Cape\\*\\*`));
  assert.equal(w.sent.ticket.length, 2);
  assert.match(w.sent.ticket[0].text, /Order delivered/);
  assert.match(w.sent.ticket[0].text, new RegExp(`order #${o.id} is done`));
  assert.deepEqual(buttons(w.sent.ticket[1].payload).map((b) => b.custom_id), [`order:vouch:${o.id}`]);
  assert.equal(orders.get(o.id).vouch_item, 'Snow Golem + Hero Cape');
  assert.equal(orders.get(o.id).vouched, 0);

  const done = await buyerVouch(w, `order:vouch:${o.id}`, { comment: 'quick and smooth' });
  assert.deepEqual(done.modals, [`vouch:modal:${o.id}`]);
  assert.equal(orders.get(o.id).vouched, 1);
  const card = w.sent.vouches[0];
  assert.match(card.text, /\nSnow Golem \+ Hero Cape\n/);
  assert.doesNotMatch(card.text, /\*\*1x\*\*/);
  assert.equal(vouches.public()[0].item, 'Snow Golem + Hero Cape');
});

test('not delivered or missing cape order is rejected without posting panels', async () => {
  const w = world();
  const pending = makeOrder({ buyer: BUYER_ID, delivered: false });
  const r1 = await runOrderVouch(w, { service: 'Home Cape', id: pending.id });
  assert.match(r1.replies[0], /Only delivered orders can be vouched/);
  assert.equal(w.sent.ticket.length, 0);

  const r2 = await runOrderVouch(w, { service: 'Home Cape', id: 999999 });
  assert.match(r2.replies[0], /No order with that number/);
});

test('already vouched cape order is rejected', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  await runOrderVouch(w, { service: 'Hero Cape', id: o.id });
  await buyerVouch(w, `order:vouch:${o.id}`, { comment: 'first' });
  const second = await runOrderVouch(w, { service: 'Hero Cape', id: o.id });
  assert.match(second.replies[0], /already has a vouch/);
});

test('if id is set, it is treated as a shop order even when buyer is also passed', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  await runOrderVouch(w, {
    service: 'Snow Golem + Hero Cape',
    id: o.id,
    buyer: users[OTHER_ID],
  });
  assert.match(w.sent.ticket[0].text, new RegExp(`<@${BUYER_ID}>`));
  assert.doesNotMatch(w.sent.ticket[0].text, new RegExp(`<@${OTHER_ID}>`));
  await buyerVouch(w, `order:vouch:${o.id}`, { comment: 'fast' });
  assert.match(w.sent.vouches[0].text, new RegExp(`<@${BUYER_ID}>`));
});

test('service vouch does not consume a delivered cape order vouch for the same buyer', async () => {
  const w = world();
  const openCapeOrder = makeOrder({ buyer: OTHER_ID, delivered: true, channelId: 'cape-ticket' });
  openServiceTicket(OTHER_ID);
  await runOrderVouch(w, { service: 'Snowball Showdown' });
  const sale = serviceVouches.open(TICKET, OTHER_ID);
  await buyerVouch(w, `vouch:svc:${sale.id}`, { user: users[OTHER_ID], comment: 'all 4 capes' });
  assert.equal(orders.get(openCapeOrder.id).vouched, 0);
  assert.equal(w.sent.vouches[0] && db.prepare('SELECT order_id FROM vouches').get().order_id, null);
});

test('pasted mentions in the buyer comment cannot ping', async () => {
  const w = world();
  openServiceTicket(BUYER_ID);
  await runOrderVouch(w, { service: 'Snowball Showdown' });
  const sale = serviceVouches.open(TICKET, BUYER_ID);
  await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'ty @everyone <@123456>' });
  assert.deepEqual(w.sent.vouches[0].payload.allowedMentions, { parse: [] });
});

test('existing automatic vouch message is deleted when the buyer vouches after staff panels', async () => {
  const w = world();
  setting.set('autovouch.from', 0);
  const o = makeOrder({ buyer: BUYER_ID, delivered: true, agoMs: 26 * 3600000 });
  assert.equal(await shop.autoVouches(w.client), 1);
  const autoMsgId = orders.get(o.id).auto_vouch;
  assert.ok(autoMsgId);

  await runOrderVouch(w, { service: 'Snow Golem + Hero Cape', id: o.id });
  await buyerVouch(w, `order:vouch:${o.id}`, { comment: 'super quick' });
  assert.deepEqual(w.deleted, [autoMsgId]);
  assert.equal(orders.get(o.id).vouched, 1);
});

test('failed Discord post of the numbered card lets the buyer try again', async () => {
  const w = world();
  openServiceTicket(BUYER_ID);
  await runOrderVouch(w, { service: 'Snowball Showdown' });
  const sale = serviceVouches.open(TICKET, BUYER_ID);
  w.refuse.add('vouches');
  const fail = await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'good' });
  assert.match(fail.replies.at(-1), /couldn't be posted/);
  assert.equal(serviceVouches.get(sale.id).vouched, 0);
  assert.equal(vouches.publicCount(), 0);

  w.refuse.clear();
  const ok = await buyerVouch(w, `vouch:svc:${sale.id}`, { comment: 'good' });
  assert.match(ok.replies.at(-1), /Thanks/);
  assert.equal(serviceVouches.get(sale.id).vouched, 1);
});

test('failed panel post tells staff and does not mark a cape order vouched', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  w.refuse.add(TICKET);
  const fail = await runOrderVouch(w, { service: 'Hero Cape', id: o.id });
  assert.match(fail.replies[0], /Couldn't post/);
  assert.equal(orders.get(o.id).vouched, 0);
});
