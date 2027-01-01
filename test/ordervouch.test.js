// Tests for staff `/order vouch` (delivered cape orders and typed service sales).
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PermissionFlagsBits } = require('discord.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-ordervouch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, vouches, setting, db } = require('../src/db');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const commands = require('../src/commands');

const [pid] = products.all().map((p) => p.id);
const STAFF_ID = '9001';
const STAFF_ROLE = '7777';
const BUYER_ID = '5001';
const OTHER_ID = '5002';

for (const [k, v] of Object.entries({ vouches: 'vouches', logOrders: 'orders', staffRole: STAFF_ROLE })) guild.set(k, v);

const flat = (list) => list.flatMap((c) => [c, ...flat(c.components || [])]);
const words = (p) => flat(JSON.parse(JSON.stringify(p.components || []))).map((c) => c.content).filter(Boolean).join('\n');

const users = {
  [BUYER_ID]: { id: BUYER_ID, username: 'happybuyer', globalName: 'Happy Buyer', displayAvatarURL: () => 'https://cdn.example/buyer.png' },
  [OTHER_ID]: { id: OTHER_ID, username: 'servicebuyer', globalName: 'Service Buyer', displayAvatarURL: () => 'https://cdn.example/service.png' },
};

function world() {
  const sent = { vouches: [], orders: [] };
  const deleted = [];
  const refuse = new Set();
  const channel = (name) => ({
    id: name,
    isTextBased: () => true,
    send: async (payload) => {
      if (refuse.has(name)) throw new Error(`refused in ${name}`);
      const m = { id: `m${sent.vouches.length + sent.orders.length + 1}`, channelId: name, text: words(payload), payload };
      sent[name].push(m);
      return m;
    },
    messages: {
      delete: async (mid) => { deleted.push(mid); },
    },
  });
  const chans = { vouches: channel('vouches'), orders: channel('orders') };
  const client = {
    user: { id: 'bot' },
    channels: { fetch: async (id) => chans[id] || null },
    users: { fetch: async (id) => users[id] || null },
  };
  return { sent, deleted, refuse, client };
}

let seq = 0;
function makeOrder({ buyer = BUYER_ID, delivered = true, source = 'discord', qty = 1, price = 2500, agoMs = 0 } = {}) {
  seq++;
  codes.add(pid, 'house', price, Array.from({ length: qty }, (_, i) => `OV${String(seq).padStart(3, '0')}-AAAAA-BBBBB-CCCCC-${String(i).padStart(5, '0')}`));
  const o = orders.reserve(buyer, pid, qty, 'ltc', 30, { source });
  if (delivered) {
    orders.fulfill(o.id);
    const when = Date.now() - agoMs;
    db.prepare('UPDATE orders SET paid_at = ?1, told_at = ?1 WHERE id = ?2').run(when, o.id);
  }
  return orders.get(o.id);
}

async function runOrderVouch(w, { staff = true, userId = STAFF_ID, service = null, comment = null, id = null, buyer = null } = {}) {
  const replies = [];
  let deferred = false;
  const member = staff
    ? { permissions: { has: () => false }, roles: { cache: new Set([STAFF_ROLE]) } }
    : { permissions: { has: () => false }, roles: { cache: new Set() } };
  const interaction = {
    commandName: 'order',
    user: { id: userId, username: staff ? 'staffuser' : 'regularuser' },
    member,
    client: w.client,
    options: {
      getSubcommand: () => 'vouch',
      getString: (k) => ({ service, comment }[k] ?? null),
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

beforeEach(() => {
  db.exec("DELETE FROM vouches; DELETE FROM codes; DELETE FROM sales; DELETE FROM ledger; DELETE FROM orders; DELETE FROM customers; DELETE FROM settings WHERE key = 'autovouch.from'");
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
  assert.deepEqual(Object.keys(byName), ['service', 'comment', 'id', 'buyer']);
  assert.equal(byName.service.required, true);
  assert.equal(byName.service.max_length, 80);
  assert.equal(byName.comment.required, true);
  assert.equal(byName.comment.max_length, 120);
  assert.ok(!byName.id.required);
  assert.ok(!byName.buyer.required);
});

test('staff cape-order vouch with typed service uses up the one vouch, shows typed service, logs to orders, and populates website item', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  const { replies, deferred } = await runOrderVouch(w, {
    service: 'Snow Golem + Hero Cape',
    comment: 'quick and smooth',
    id: o.id,
  });

  assert.equal(deferred, true, 'order vouch is in SLOW');
  assert.match(replies[0], new RegExp(`Posted vouch #1 in <#vouches> for order #${o.id}`));
  assert.equal(w.sent.vouches.length, 1);

  const card = w.sent.vouches[0];
  assert.match(card.text, /Vouch #1/);
  assert.match(card.text, /\nSnow Golem \+ Hero Cape\n/);
  assert.doesNotMatch(card.text, /\*\*1x\*\*/, 'typed service is not forced into **1x** cape');
  assert.match(card.text, new RegExp(`<@${BUYER_ID}>`));
  assert.match(card.text, /happybuyer/);
  assert.match(card.text, /> quick and smooth/);
  assert.doesNotMatch(card.text, /\$/, 'no price on public card');
  assert.deepEqual(card.payload.allowedMentions, { parse: [] });

  assert.equal(orders.get(o.id).vouched, 1, 'uses up the order vouch flag');
  const row = db.prepare('SELECT * FROM vouches WHERE number = 1').get();
  assert.equal(row.order_id, o.id);
  assert.equal(row.user_id, BUYER_ID);
  assert.equal(row.item, 'Snow Golem + Hero Cape');
  assert.equal(row.amount_cents, o.total_cents);

  const pub = vouches.public();
  assert.equal(pub.length, 1);
  assert.equal(pub[0].item, 'Snow Golem + Hero Cape');
  assert.equal(pub[0].name, 'Happy Buyer');
  assert.equal(pub[0].comment, 'quick and smooth');

  assert.equal(w.sent.orders.length, 1);
  assert.match(w.sent.orders[0].text, new RegExp(`Vouch #1 posted by <@${STAFF_ID}> for <@${BUYER_ID}> on order #${o.id} \\(Snow Golem \\+ Hero Cape, paid \\$`));
});

test('already vouched cape order is rejected (whether vouched by buyer or staff)', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  await runOrderVouch(w, { service: 'Snow Golem + Hero Cape', comment: 'first', id: o.id });
  assert.equal(w.sent.vouches.length, 1);

  const second = await runOrderVouch(w, { service: 'Snow Golem + Hero Cape', comment: 'second', id: o.id });
  assert.match(second.replies[0], /already has a vouch/);
  assert.equal(w.sent.vouches.length, 1);

  // Buyer trying to vouch the same order after staff vouched is also blocked.
  const buyerReplies = [];
  await shop.handle({
    customId: `vouch:modal:${o.id}`,
    user: users[BUYER_ID],
    client: w.client,
    fields: { getTextInputValue: () => 'from buyer' },
    reply: async (p) => buyerReplies.push(words(p)),
  });
  assert.match(buyerReplies[0], /already vouched/);
  assert.equal(w.sent.vouches.length, 1);
});

test('not delivered or missing cape order is rejected without creating a vouch', async () => {
  const w = world();
  const pending = makeOrder({ buyer: BUYER_ID, delivered: false });
  const r1 = await runOrderVouch(w, { service: 'Home Cape', comment: 'nice', id: pending.id });
  assert.match(r1.replies[0], /Only delivered orders can be vouched/);
  assert.equal(w.sent.vouches.length, 0);
  assert.equal(orders.get(pending.id).vouched, 0);

  orders.release(pending.id, 'cancelled');
  const r2 = await runOrderVouch(w, { service: 'Home Cape', comment: 'nice', id: pending.id });
  assert.match(r2.replies[0], /Only delivered orders can be vouched/);

  const r3 = await runOrderVouch(w, { service: 'Home Cape', comment: 'nice', id: 999999 });
  assert.match(r3.replies[0], /No order with that number/);
  assert.equal(w.sent.vouches.length, 0);
});

test('non-staff cannot run /order vouch', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  const res = await runOrderVouch(w, {
    staff: false,
    userId: BUYER_ID,
    service: 'Snowball Showdown',
    comment: 'legit',
    id: o.id,
    buyer: users[BUYER_ID],
  });
  assert.match(res.replies[0], /Only staff can do that/);
  assert.equal(w.sent.vouches.length, 0);
  assert.equal(orders.get(o.id).vouched, 0);
});

test('neither id nor buyer tells staff to give one', async () => {
  const w = world();
  const res = await runOrderVouch(w, { service: 'Snowball Showdown', comment: 'all 4 capes' });
  assert.match(res.replies[0], /Give an order number or a buyer/);
  assert.equal(w.sent.vouches.length, 0);
});

test('service + buyer with no order posts numbered vouch without consuming any cape order vouch', async () => {
  const w = world();
  const openCapeOrder = makeOrder({ buyer: OTHER_ID, delivered: true });

  const res = await runOrderVouch(w, {
    service: 'Snowball Showdown',
    comment: 'all 4 capes',
    buyer: users[OTHER_ID],
  });
  const row = db.prepare('SELECT * FROM vouches ORDER BY number DESC LIMIT 1').get();
  assert.ok(row);
  assert.match(res.replies[0], new RegExp(`Posted vouch #${row.number} in <#vouches> for <@${OTHER_ID}>`));
  assert.equal(w.sent.vouches.length, 1);

  const card = w.sent.vouches[0];
  assert.match(card.text, new RegExp(`Vouch #${row.number}`));
  assert.match(card.text, /\nSnowball Showdown\n/);
  assert.doesNotMatch(card.text, /\*\*1x\*\*/);
  assert.match(card.text, new RegExp(`<@${OTHER_ID}>`));
  assert.match(card.text, /servicebuyer/);
  assert.match(card.text, /> all 4 capes/);
  assert.deepEqual(card.payload.allowedMentions, { parse: [] });

  // Existing delivered cape order for the same buyer still has its vouch available.
  assert.equal(orders.get(openCapeOrder.id).vouched, 0);
  assert.equal(row.order_id, null);
  assert.equal(row.user_id, OTHER_ID);
  assert.equal(row.item, 'Snowball Showdown');

  const pub = vouches.public();
  assert.equal(pub[0].item, 'Snowball Showdown');
  assert.equal(pub[0].name, 'Service Buyer');
  assert.equal(pub[0].comment, 'all 4 capes');

  assert.equal(w.sent.orders.length, 1);
  assert.match(w.sent.orders[0].text, new RegExp(`Vouch #${row.number} posted by <@${STAFF_ID}> for <@${OTHER_ID}> \\(Snowball Showdown\\)`));
});

test('if id is set, it is treated as a shop order vouch even when buyer is also passed', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  await runOrderVouch(w, {
    service: 'Snow Golem + Hero Cape',
    comment: 'fast',
    id: o.id,
    buyer: users[OTHER_ID],
  });
  assert.equal(orders.get(o.id).vouched, 1);
  const card = w.sent.vouches[0];
  assert.match(card.text, new RegExp(`<@${BUYER_ID}>`), 'uses the order buyer, not the extra buyer arg');
  assert.doesNotMatch(card.text, new RegExp(`<@${OTHER_ID}>`));
});

test('pasted mentions, markdown, and newlines in comment cannot ping', async () => {
  const w = world();
  await runOrderVouch(w, {
    service: 'Snowball Showdown',
    comment: 'ty @everyone @here <@123456> <@&7777>\n[click](https://evil.example) **bold**',
    buyer: users[OTHER_ID],
  });
  const card = w.sent.vouches[0];
  assert.deepEqual(card.payload.allowedMentions, { parse: [] });
  assert.match(card.text, /\\@everyone \\@here \\<\\@123456\\> \\<\\@&7777\\> \\\[click\\\]\\\(https\\:\/\/evil\.example\\\) \\\*\\\*bold\\\*\\\*/);
  assert.doesNotMatch(card.text, /> [^\n]*\n[^\n]*click/, 'collapsed to one line');
});

test('website order (source=web or web: user_id) shows Website buyer with no mention even if buyer arg passed', async () => {
  const w = world();
  const webBySource = makeOrder({ buyer: 'web:abc123', source: 'web', delivered: true });
  await runOrderVouch(w, {
    service: 'Experience Cape',
    comment: 'instant delivery',
    id: webBySource.id,
    buyer: users[OTHER_ID],
  });
  const card1 = w.sent.vouches[0];
  assert.match(card1.text, /Website buyer/);
  assert.doesNotMatch(card1.text, /<@|web:/);
  assert.match(w.sent.orders[0].text, new RegExp(`for a website buyer on order #${webBySource.id}`));

  const webByPrefix = makeOrder({ buyer: 'web:def456', source: 'discord', delivered: true });
  await runOrderVouch(w, {
    service: 'Home Cape',
    comment: 'worked great',
    id: webByPrefix.id,
  });
  const card2 = w.sent.vouches[1];
  assert.match(card2.text, /Website buyer/);
  assert.doesNotMatch(card2.text, /<@|web:/);
});

test('existing automatic vouch message is deleted when staff posts a real vouch for that order', async () => {
  const w = world();
  setting.set('autovouch.from', 0);
  const o = makeOrder({ buyer: BUYER_ID, delivered: true, agoMs: 26 * 3600000 });
  assert.equal(await shop.autoVouches(w.client), 1);
  const autoMsgId = orders.get(o.id).auto_vouch;
  assert.ok(autoMsgId);

  await runOrderVouch(w, {
    service: 'Snow Golem + Hero Cape',
    comment: 'super quick',
    id: o.id,
  });
  assert.deepEqual(w.deleted, [autoMsgId]);
  assert.equal(orders.get(o.id).vouched, 1);
});

test('failed Discord post rolls back service vouch and cape order vouch so staff can retry', async () => {
  const w = world();
  const o = makeOrder({ buyer: BUYER_ID, delivered: true });
  w.refuse.add('vouches');

  const failOrder = await runOrderVouch(w, { service: 'Hero Cape', comment: 'good', id: o.id });
  assert.match(failOrder.replies[0], /couldn't be posted/);
  assert.equal(orders.get(o.id).vouched, 0);
  assert.equal(vouches.publicCount(), 0);

  const failSvc = await runOrderVouch(w, { service: 'Snowball Showdown', comment: 'good', buyer: users[OTHER_ID] });
  assert.match(failSvc.replies[0], /couldn't be posted/);
  assert.equal(vouches.publicCount(), 0);

  w.refuse.clear();
  const okOrder = await runOrderVouch(w, { service: 'Hero Cape', comment: 'good', id: o.id });
  assert.match(okOrder.replies[0], /Posted vouch #/);
  assert.equal(orders.get(o.id).vouched, 1);
});
