// Tag-only giveaways: the server tag has to be on when entering, while it runs and at the draw.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-giveaway-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
const { giveaways, db } = require('../src/db');
require('../config.json').giveaways.guard.enabled = false; // the alt check has its own tests in giveawayguard.test.js
const guild = require('../src/guild');
const panels = require('../src/features/panels');
guild.set('logActions', 'actlog');

const G = 'guild1';
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
/** worn = who wears the tag now, the only thing Discord's member list says about them. */
function world() {
  const w = { worn: new Set(), inServer: new Set(), sent: [], edits: [], down: false, reads: 0 };
  w.client = {
    rest: { get: async () => {
      w.reads++;
      if (w.gate) await w.gate;
      if (w.down) throw new Error('503');
      return [...w.inServer].map((id) => ({ roles: ['tagrole'], user: { id, primary_guild: w.worn.has(id) ? { identity_guild_id: G, identity_enabled: true } : null } }));
    } },
    channels: { fetch: async (id) => ({ id, guildId: G, send: async (p) => w.sent.push({ ch: id, text: text(p) }), messages: { fetch: async () => ({ edit: async (p) => w.edits.push(text(p)) }) } }) },
  };
  w.wear = (id) => { w.inServer.add(id); w.worn.add(id); };
  w.press = async (g, id) => {
    let said = '';
    await panels.handle({ customId: `gw:enter:${g}`, guildId: G, user: { id, primaryGuild: w.worn.has(id) ? { identityGuildId: G, identityEnabled: true } : null }, reply: async (p) => { said = text(p); }, message: { edit: async () => {} } });
    return said;
  };
  w.start = async (tagOnly, winners = 1) => {
    await panels.startGiveaway({
      member: { permissions: { has: () => true } }, user: { id: 'host' }, reply: async () => {},
      channel: { id: 'gw', send: async (p) => { w.card = text(p); w.mentions = p.allowedMentions; return { id: 'm1' }; } },
      options: { getString: (k) => ({ prize: 'Cape', duration: '1h' }[k]), getInteger: () => winners, getBoolean: (k) => (k === 'tag_only' ? tagOnly : null) },
    });
    return db.prepare('SELECT max(id) id FROM giveaways').get().id;
  };
  w.over = (g) => db.prepare('UPDATE giveaways SET ends_at = ? WHERE id = ?').run(Date.now() - 1, g);
  w.posts = () => w.sent.filter((m) => m.ch === 'gw').map((m) => m.text).join('\n');
  return w;
}

test('without the tag you cannot enter, and having the tag role is not enough', async () => {
  const w = world();
  const g = await w.start(true);
  assert.match(w.card, /Only for members wearing/);
  w.inServer.add('plain'); // the member list gives everyone the role
  assert.match(await w.press(g, 'plain'), /only for members wearing/);
  assert.deepEqual(giveaways.entries(g), []);
  w.wear('fan');
  assert.match(await w.press(g, 'fan'), /You're in/);
  w.worn.delete('fan');
  assert.match(await w.press(g, 'fan'), /left the giveaway/, 'leaving works without the tag');
});

test('tag on, enter, tag off: the entry cannot win', async () => {
  const w = world();
  const g = await w.start(true, 5);
  for (const u of ['cheat', 'gone', 'fan']) { w.wear(u); await w.press(g, u); }
  w.worn.delete('cheat');
  w.inServer.delete('gone');
  w.over(g);
  await panels.endGiveaways(w.client);
  assert.match(w.posts(), /<@fan>/);
  assert.doesNotMatch(w.posts(), /cheat|gone/);
});

test('taking the tag off while it runs loses the entry, and putting it back on does not bring it back', async () => {
  const w = world();
  const g = await w.start(true);
  for (const u of ['cheat', 'fan']) { w.wear(u); await w.press(g, u); }
  w.worn.delete('cheat');
  await panels.checkTagEntries(w.client);
  assert.deepEqual(giveaways.entries(g), ['fan']);
  assert.match(w.edits.at(-1), /\*\*1\*\* entries/);
  w.wear('cheat');
  await panels.checkTagEntries(w.client);
  assert.deepEqual(giveaways.entries(g), ['fan']);
  await w.press(g, 'cheat');
  assert.deepEqual(giveaways.entries(g).sort(), ['cheat', 'fan'], 'entering again is allowed');
});

test('if Discord does not answer, nobody loses an entry and the draw waits for a real check', async () => {
  const w = world();
  const g = await w.start(true);
  for (const u of ['cheat', 'fan']) { w.wear(u); await w.press(g, u); }
  w.worn.delete('cheat');
  w.down = true;
  await panels.checkTagEntries(w.client);
  assert.equal(giveaways.entries(g).length, 2);
  w.over(g);
  await panels.endGiveaways(w.client);
  await panels.endGiveaways(w.client);
  assert.equal(giveaways.get(g).ended, 0);
  assert.equal(w.posts(), '');
  assert.equal(w.sent.filter((m) => m.ch === 'actlog').length, 1, 'staff are told once');
  assert.match(await w.press(g, 'late'), /is over/);
  w.down = false;
  await panels.endGiveaways(w.client);
  assert.match(w.posts(), /<@fan>/);
  assert.equal(giveaways.get(g).ended, 1);
});

test('two overlapping runs draw once, and nobody left with the tag means no winner', async () => {
  const w = world();
  const g = await w.start(true);
  w.wear('fan'); await w.press(g, 'fan'); w.over(g);
  let go; w.gate = new Promise((r) => { go = r; });
  const runs = [panels.endGiveaways(w.client), panels.endGiveaways(w.client)];
  go(); await Promise.all(runs);
  assert.equal(w.sent.filter((m) => /Congrats/.test(m.text)).length, 1);
  const h = await w.start(true);
  await w.press(h, 'fan'); w.worn.clear(); w.over(h);
  await panels.endGiveaways(w.client);
  assert.match(w.edits.at(-1), /Nobody who entered was wearing the tag/);
  assert.equal(w.sent.filter((m) => /Congrats/.test(m.text)).length, 1);
});

test('normal giveaways are unchanged: no tag needed, and an outage does not hold up the draw', async () => {
  const w = world();
  const g = await w.start(false);
  assert.doesNotMatch(w.card, /Only for members wearing/);
  w.inServer.add('plain');
  assert.match(await w.press(g, 'plain'), /You're in/);
  await panels.checkTagEntries(w.client);
  assert.deepEqual(giveaways.entries(g), ['plain']);
  w.down = true; w.over(g);
  await panels.endGiveaways(w.client);
  assert.match(w.posts(), /<@plain>/);
});

test('a tag-only giveaway whose channel was deleted ends quietly instead of waiting for ever', async () => {
  const w = world();
  const g = await w.start(true);
  w.wear('fan'); await w.press(g, 'fan'); w.over(g);
  const real = w.client.channels.fetch;
  w.client.channels.fetch = async (id) => { if (id === 'gw') throw Object.assign(new Error('Unknown Channel'), { code: 10003 }); return real(id); };
  await panels.endGiveaways(w.client);
  assert.equal(giveaways.get(g).ended, 1);
  assert.deepEqual(w.sent, []);
});

test('a new giveaway pings the giveaway role and nothing else', async () => {
  const w = world();
  await w.start(true);
  assert.match(w.card, /<@&1477732025833226320>/);
  assert.deepEqual(w.mentions, { roles: ['1477732025833226320'] });
});
