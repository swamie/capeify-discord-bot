// Cape services (golem + hero, Snowball Showdown): their tickets can hold login details, so none of that may be stored.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-svc-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { db, setting, tickets } = require('../src/db');
const guildCfg = require('../src/guild');
const panels = require('../src/features/panels');
const transcripts = require('../src/features/transcripts');
const content = require('../src/content');

const SECRET = 'steve@example.com hunter2 482913';
const textOf = (card) => JSON.stringify(card.payload().components.map((c) => c.toJSON()));

test('both service panels fit in a message, mention nobody and open their own ticket form', async () => {
  for (const [key, card] of [['golemhero', panels.golemheroPanel()], ['showdown', panels.showdownPanel()]]) {
    const p = card.payload();
    assert.deepEqual(p.allowedMentions, { parse: [] });
    const all = [];
    const walk = (c) => { if (c.type === 10) all.push(c.content); (c.components || []).forEach(walk); };
    p.components.map((c) => c.toJSON()).forEach(walk);
    assert.ok(all.join('').length < 4000);
    assert.ok(!all.some((x) => /^\[[a-z_.]+\]$/.test(x)), 'a text is missing in content.md');
    assert.match(textOf(card), new RegExp(`support:open:${key}`));
    let modal;
    await panels.handle({ customId: `support:open:${key}`, user: { id: '1' }, showModal: (m) => { modal = m.toJSON(); } });
    assert.equal(modal.custom_id, `support:modal:${key}`);
    assert.match(JSON.stringify(modal), /Don't write any code, email or password/);
  }
});

test('what a service buyer types in the form is not stored in the database', async () => {
  guildCfg.set('tickets', '901');
  guildCfg.set('staffRole', '902');
  const sent = [];
  const guild = { client: { user: { id: '9' } }, roles: { everyone: { id: '0' } }, channels: { cache: new Map(), create: async () => ({ id: '77', send: async (m) => sent.push(m) }) } };
  guild.channels.cache.filter = () => ({ size: 0 });
  await panels.handle({ customId: 'support:modal:showdown', user: { id: '1', username: 'steve' }, guild, fields: { getTextInputValue: (k) => { assert.equal(k, 'q1'); return SECRET; } }, deferReply: async () => {}, editReply: async () => {}, reply: async () => {} });
  const tk = tickets.byChannel('77');
  assert.deepEqual(JSON.parse(tk.data), { service: 'showdown' });
  assert.equal(sent.length, 2);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all(), (k, v) => (typeof v === 'bigint' ? String(v) : v)).includes('hunter2'), name);
  }
});

const message = (id, author, text, files = []) => ({ id, createdAt: new Date(1798480000000 + Number(id)), author: { id: author, username: `u${author}`, bot: author === '9' }, member: null, content: text, components: [], embeds: [], attachments: new Map(files.map((f, i) => [i, f])) });
const channel = (list) => ({ name: 'support-1-steve', messages: { fetch: async () => { const m = new Map(list.map((x) => [x.id, x]).reverse()); m.last = () => list[0]; return m; } } });

test('a service ticket transcript keeps staff messages and leaves out the buyer and the bot', async () => {
  const list = [message('1', '9', `Issue: ${SECRET}`), message('2', '1', SECRET, [{ name: 'login-hunter2.png', url: 'https://x/hunter2.png' }]), message('3', '5', 'Confirmed, about 2 hours')];
  const who = { ownerId: '1', ownerName: 'steve', closedBy: 'staff' };
  const hidden = await transcripts.build(channel(list), { ...who, hideOwner: true });
  for (const out of [hidden.txt, hidden.html]) {
    assert.doesNotMatch(out, /hunter2|482913|steve@example/);
    assert.match(out, /Confirmed, about 2 hours/);
  }
  assert.match((await transcripts.build(channel(list), who)).txt, /hunter2/, 'normal tickets are saved as before');
});

test('the Close button uses the hidden transcript for service tickets only', async () => {
  const real = transcripts.closeTicket;
  const seen = [];
  transcripts.closeTicket = async (i, owner, ms, opts) => { seen.push(opts.hideOwner); return true; };
  try {
    for (const [ch, data] of [['81', { service: 'golemhero' }], ['82', { q1: 'x', q2: '-' }]]) {
      tickets.setChannel(tickets.add('support', '1', data), ch);
      await panels.handle({ customId: 'tk:close:1', user: { id: '5' }, member: { permissions: { has: () => true } }, channel: { id: ch }, reply: async () => {} });
    }
  } finally { transcripts.closeTicket = real; }
  assert.deepEqual(seen, [true, false]);
});

test('/reload puts new text on the posted message', async () => {
  panels.rememberService('golemhero', '50', '60');
  assert.equal(setting.get('panel.golemhero'), '50:60');
  const all = content.all();
  const old = all['golemhero.title'];
  all['golemhero.title'] = 'NEW TEXT';
  const edits = [];
  await panels.refreshServices({ channels: { fetch: async (c) => { assert.equal(c, '50'); return { messages: { fetch: async (m) => { assert.equal(m, '60'); return { edit: async (p) => edits.push(p) }; } } }; } } });
  all['golemhero.title'] = old;
  assert.equal(edits.length, 1);
  assert.match(JSON.stringify(edits[0].components.map((c) => c.toJSON())), /NEW TEXT/);
  assert.deepEqual(edits[0].allowedMentions, { parse: [] });
});
