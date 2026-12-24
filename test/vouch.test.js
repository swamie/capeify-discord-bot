const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-vouch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, vouches, db } = require('../src/db');
const shop = require('../src/features/shop');
const guild = require('../src/guild');

const [pid] = products.all().map((p) => p.id);
const text = (payload) => JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const BUYER = '501';
const user = { id: BUYER, username: 'happybuyer', displayAvatarURL: () => 'https://cdn.example/a.png' };

function world() {
  const sent = { vouches: [], orders: [] };
  const posted = new Map();
  const channel = (name) => ({
    id: name,
    isTextBased: () => true,
    send: async (payload) => {
      const m = { id: `m${posted.size + 1}`, channelId: name, author: { id: 'bot' }, payload, edit: async (p) => { m.payload = p; m.edits = (m.edits || 0) + 1; } };
      posted.set(m.id, m);
      sent[name].push(m);
      return m;
    },
    messages: { fetch: async (id) => { if (!posted.has(id)) throw Object.assign(new Error('Unknown Message'), { code: 10008 }); return posted.get(id); } },
  });
  const chans = { vouches: channel('vouches'), orders: channel('orders') };
  return { sent, posted, client: { user: { id: 'bot' }, channels: { fetch: async (id) => chans[id] || null }, users: { fetch: async () => user } } };
}

test('a vouch post shows the cape and the comment but not what the buyer paid; staff and the database keep the amount', async () => {
  guild.set('vouches', 'vouches');
  guild.set('logOrders', 'orders');
  codes.add(pid, 'house', 2500, ['VOUCH-00001']);
  const o = orders.reserve(BUYER, pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  const w = world();
  const replies = [];
  await shop.handle({ customId: `vouch:modal:${o.id}`, user, client: w.client, fields: { getTextInputValue: () => 'fast and easy' }, reply: async (p) => replies.push(p) });
  const post = text(w.sent.vouches[0].payload);
  assert.match(post, /Vouch #1/);
  assert.match(post, /\*\*1x\*\* /);
  assert.match(post, /fast and easy/);
  assert.match(post, /<@501>/);
  assert.doesNotMatch(post, /\$/, 'no dollar amount anywhere on the public post');
  assert.equal(db.prepare('SELECT amount_cents FROM vouches WHERE number = 1').get().amount_cents, o.total_cents);
  assert.match(text(w.sent.orders[0].payload), new RegExp(`Vouch #1 .*paid \\$${(o.total_cents / 100).toFixed(2)}`));
});

test('vouch cards posted before the change lose the amount; posts by people and unknown messages are never edited', async () => {
  const w = world();
  const ch = await w.client.channels.fetch('vouches');
  const oldCard = await ch.send({ components: [{ toJSON: () => ({ content: '**$26.88** · 1x Experience Cape' }) }] });
  const byPerson = await ch.send({ content: '+vouch paid $30, legit' });
  byPerson.author = { id: 'someone' };
  const n1 = vouches.add(1, BUYER, 2688, 'easy and quick');
  db.prepare('UPDATE vouches SET message_id = ?, card_v = 1 WHERE number = ?').run(oldCard.id, n1);
  const n2 = vouches.add(1, BUYER, 3000, 'x');
  db.prepare('UPDATE vouches SET message_id = ?, card_v = 1 WHERE number = ?').run(byPerson.id, n2);
  const n3 = vouches.add(1, BUYER, 3000, 'deleted since');
  db.prepare('UPDATE vouches SET message_id = ?, card_v = 1 WHERE number = ?').run('gone', n3);

  assert.equal(await shop.redoVouchCards(w.client, 0), 1);
  assert.doesNotMatch(text(oldCard.payload), /\$/);
  assert.match(text(oldCard.payload), /easy and quick/);
  assert.equal(byPerson.edits, undefined, 'a message the bot did not write is left alone');
  assert.equal(await shop.redoVouchCards(w.client, 0), 0, 'done once');
  assert.equal(oldCard.edits, 1);
  assert.equal(db.prepare('SELECT amount_cents FROM vouches WHERE number = ?').get(n1).amount_cents, 2688, 'amount stays in the database');
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
