// The alt check on giveaways: who can enter, which groups are found, and who can still win at the draw. All accounts are made up.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-guard-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.CREDIT_OWNER_IDS = '100000000000000009';
const { giveaways, suppliers, db } = require('../src/db');
const guildCfg = require('../src/guild');
const panels = require('../src/features/panels');
const guard = require('../src/features/giveawayguard');
const alts = require('../src/altcheck');
guildCfg.set('logActions', 'actlog');
guildCfg.set('staffRole', 'staffrole');

const G = '100000000000000001';
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.now();
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
let serial = 0;
/** A Discord ID made at a time. */
const idAt = (ms) => String((BigInt(Math.round(ms) - 1420070400000) << 22n) + BigInt(++serial % 4096));
/** The same numbers every run. */
function dice(seed) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

function world() {
  const w = { members: new Map(), sources: new Map(), sent: [], edits: [], down: false, noInvites: false, notReady: 0 };
  w.add = (made, joined, f = {}) => {
    const id = idAt(made);
    w.members.set(id, { joined_at: new Date(joined).toISOString(), roles: f.roles || [], premium_since: f.boost ? 'x' : null,
      user: { id, username: f.name || `u${id.slice(-9)}`, avatar: f.avatar === false ? null : 'a', public_flags: f.flags || 0, primary_guild: { identity_guild_id: G, identity_enabled: !f.noTag } } });
    if (f.invite) w.sources.set(id, { source_invite_code: f.invite, inviter_id: f.inviter });
    return id;
  };
  /** n strangers: accounts from the last five years who joined over the last three months. */
  w.crowd = (n, seed = 1) => { const r = dice(seed); return Array.from({ length: n }, () => w.add(NOW - 40 * DAY - r() * 5 * 365 * DAY, NOW - 2 * DAY - r() * 90 * DAY)); };
  w.client = {
    guilds: { cache: new Map([[G, { ownerId: 'owner', roles: { cache: new Map([['adminrole', { id: 'adminrole', permissions: { has: () => true } }], ['plain', { id: 'plain', permissions: { has: () => false } }]]) } }]]) },
    rest: {
      get: async () => { if (w.down) throw new Error('503'); return [...w.members.values()]; },
      post: async (route) => { assert.match(route, /members-search$/); if (w.during) await w.during(); if (w.noInvites) throw new Error('404'); if (w.notReady-- > 0) return { code: 110000, retry_after: 0.01 }; return { members: [...w.members].map(([id, m]) => ({ member: m, ...(w.sources.get(id) || { source_invite_code: 'vanity' }) })) }; },
    },
    users: { fetch: async () => null },
    channels: { fetch: async (id) => ({ id, guildId: G, send: async (p) => { w.sent.push({ ch: id, text: text(p), mentions: p.allowedMentions }); return { id: 'm' }; }, messages: { fetch: async () => ({ edit: async (p) => w.edits.push(text(p)) }) } }) },
  };
  w.start = ({ winners = 1, tagOnly = false, ms = 3 * DAY } = {}) => { const g = giveaways.add('Cape', winners, 'host', NOW + ms, tagOnly); giveaways.setMessage(g, 'gw', 'm1'); return g; };
  w.enter = (g, ids) => ids.forEach((id) => giveaways.toggle(g, id));
  w.press = async (g, id, member = w.members.get(id)) => {
    let said = '';
    await panels.handle({ customId: `gw:enter:${g}`, guildId: G, member: { ...member, permissions: { has: () => false }, roles: { cache: { has: (r) => member.roles.includes(r) } } },
      user: { id, primaryGuild: { identityGuildId: G, identityEnabled: true } }, reply: async (p) => { said = text(p); }, message: { edit: async () => {} } });
    return said;
  };
  w.draw = async (g) => { db.prepare('UPDATE giveaways SET ends_at = ? WHERE id = ?').run(Date.now() - 1, g); await panels.endGiveaways(w.client); };
  w.review = (g) => guard.review(w.client, giveaways.get(g), giveaways.entries(g), [...w.members.values()], G);
  w.winners = (g) => db.prepare('SELECT user_id FROM giveaway_winners WHERE giveaway_id = ? ORDER BY slot').all(g).map((r) => r.user_id);
  w.staff = async (fn, options = {}) => {
    const said = [];
    await fn({ client: w.client, guildId: G, user: { id: 'mod' }, member: { permissions: { has: () => true } }, deferReply: async () => {}, reply: async (p) => said.push(text(p)), editReply: async (p) => said.push(text(p)),
      options: { getUser: () => ({ id: options.user }), getString: () => options.rule } });
    return said.at(-1);
  };
  return w;
}

test('new accounts and people who just joined are told why they can\'t enter', async () => {
  const w = world();
  const g = w.start();
  const fresh = w.add(NOW - 3 * DAY, NOW - 2 * DAY);
  assert.match(await w.press(g, fresh), /at least 30 days old/);
  const good = w.add(NOW - 400 * DAY, NOW - HOUR);
  assert.match(await w.press(g, good), /You're in/, 'joined an hour ago, but will be here a day before it ends');
  const soon = w.start({ ms: 5 * HOUR });
  assert.match(await w.press(soon, good), /24 hours before a giveaway ends/);
  assert.deepEqual(giveaways.entries(soon), []);
  assert.match(await w.press(g, good), /left the giveaway/, 'leaving always works');
  assert.match(await w.press(soon, w.add(NOW - 400 * DAY, NOW - HOUR, { roles: ['staffrole'] })), /You're in/);
});

test('strangers are left alone, in small and big giveaways', () => {
  for (const n of [50, 300, 1500]) {
    let found = 0;
    let big = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const w = world();
      w.crowd(n, seed * 7919);
      const gs = alts.groups([...w.members].map(([id, m]) => ({ id, made: alts.madeAt(id), joined: Date.parse(m.joined_at), name: m.user.username })));
      found += gs.length;
      big += gs.filter((x) => x.ids.length >= 3).length;
    }
    assert.ok(big <= 1, `${big} groups of three or more among ${n} strangers in 10 giveaways`);
    assert.ok(found <= 5, `${found} groups among ${n} strangers in 10 giveaways`);
  }
});

test('a big rush of newer accounts is not taken out in bulk, and a raid does not hold up the bot for long', () => {
  const people = (n, seed, ageDays, joined) => { const r = dice(seed); return Array.from({ length: n }, (_, i) => ({ id: `${seed}-${i}`, made: NOW - 5 * DAY - r() * ageDays * DAY, joined: joined(r), name: '' })); };
  for (const [members, rush] of [[283, 60], [1500, 200], [1500, 500]]) {
    let out = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const gs = alts.groups([...people(members, seed * 101, 2000, (r) => NOW - 6 * DAY - r() * 300 * DAY), ...people(rush, seed * 977, 365, (r) => NOW - 5 * DAY + r() * 10 * MIN)]);
      out += gs.filter((x) => x.ids.length >= 3).reduce((n, x) => n + x.ids.length, 0);
    }
    assert.ok(out / 8 <= rush * 0.05, `${out / 8} of ${rush} on average`);
  }
  const began = Date.now();
  const raid = people(600, 5, 1, () => NOW - 4 * DAY);
  const [g] = alts.groups([...people(6000, 7, 2000, (r) => NOW - 6 * DAY - r() * 300 * DAY), ...raid]);
  assert.ok(g.ids.length >= 590);
  assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
});

test('a rush of strangers right after an announcement is not a group', () => {
  const w = world();
  const r = dice(5);
  w.crowd(300);
  for (let i = 0; i < 60; i++) w.add(NOW - 40 * DAY - r() * 1500 * DAY, NOW - 3 * DAY + r() * 2 * MIN, { invite: 'posted', inviter: '1' });
  const gs = alts.groups([...w.members].map(([id, m]) => ({ id, made: alts.madeAt(id), joined: Date.parse(m.joined_at), name: m.user.username, invite: w.sources.get(id)?.source_invite_code, inviter: w.sources.get(id)?.inviter_id })), { inviteUses: new Map([['posted', 60]]) });
  assert.equal(gs.filter((x) => x.ids.length >= 3).length, 0);
});

test('old accounts made in one sitting are found even when they joined days apart, and none of them can win', async () => {
  const w = world();
  const people = w.crowd(300);
  const t = NOW - 900 * DAY;
  const farm = [0, 2, 9, 14, 20].map((m, i) => w.add(t + m * MIN, NOW - (20 + i * 5) * DAY));
  const g = w.start({ winners: 20 });
  w.enter(g, [...people, ...farm]);
  const r = await w.review(g);
  assert.deepEqual(farm.map((id) => r.out.get(id)), Array(5).fill('alts'));
  assert.ok(people.filter((id) => r.out.has(id)).length <= 2);
  await w.draw(g);
  assert.equal(w.winners(g).length, 20);
  assert.ok(!w.winners(g).some((id) => farm.includes(id)));
});

test('a batch counts when only one of it entered this giveaway', async () => {
  const w = world();
  const people = w.crowd(300);
  const farm = [0, 1, 2, 3, 4, 5].map((m) => w.add(NOW - 200 * DAY + m * MIN, NOW - 10 * DAY + m * MIN));
  const g = w.start();
  w.enter(g, [...people.slice(0, 50), farm[2]]);
  assert.equal((await w.review(g)).out.get(farm[2]), 'alts');
});

test('accounts one person invited in a row are out, and so is that person', async () => {
  const w = world();
  w.crowd(300);
  const owner = w.add(NOW - 1200 * DAY, NOW - 200 * DAY);
  const farm = [0, 7, 30, 62, 63].map((d, i) => w.add(NOW - 600 * DAY + d * DAY, NOW - 60 * DAY + i * 15000, { invite: 'mine', inviter: owner }));
  const host = w.add(NOW - 950 * DAY, NOW - 80 * DAY);
  const friends = [0, 313.3, 727.7, 1141.4, 1533.1].map((d, i) => w.add(NOW - 1700 * DAY + d * DAY, NOW - 50 * DAY + i * 15000, { invite: 'pals', inviter: host }));
  const g = w.start();
  w.enter(g, [owner, ...farm, ...friends]);
  const r = await w.review(g);
  assert.deepEqual([owner, ...farm].map((id) => r.out.get(id)), Array(6).fill('alts'));
  assert.ok(!friends.some((id) => r.out.has(id)), 'five friends with accounts of all ages are fine');
  w.noInvites = true;
  assert.ok((await w.review(g)).ok.includes(owner), 'without invites the other checks still run');
});

test('of two linked accounts the one that was here first still counts', async () => {
  const w = world();
  w.crowd(300);
  const second = w.add(NOW - 300 * DAY, NOW - 9 * DAY + 2 * MIN);
  const first = w.add(NOW - 300 * DAY + MIN, NOW - 9 * DAY);
  const g = w.start();
  w.enter(g, [second, first]);
  const r = await w.review(g);
  assert.equal(r.out.get(second), 'second');
  assert.ok(r.ok.includes(first));
  const a = w.add(NOW - 500 * DAY, NOW - 30 * DAY, { name: 'some_longname' });
  const b = w.add(NOW - 503 * DAY, NOW - 31 * DAY, { name: 'somelongname.77' });
  const c = w.add(NOW - 700.5 * DAY, NOW - 35 * DAY, { name: 'deleted_user_12' });
  const d = w.add(NOW - 701.9 * DAY, NOW - 36 * DAY, { name: 'deleted_user_99' });
  const same = ['sebastian', 'sebastian_07', 'sebastian.99'].map((name, i) => w.add(NOW - (900 + i * 310) * DAY, NOW - (40 + i * 60) * DAY, { name }));
  w.enter(g, [a, b, c, d, ...same]);
  const s = await w.review(g);
  assert.equal(s.out.get(a), 'second');
  assert.ok([b, c, d, ...same].every((id) => s.ok.includes(id)), 'a common name alone says nothing');
});

test('accounts that joined in one sitting are found, also with a rush around them, any invite and an older account among them', async () => {
  for (const [size, made, joined] of [[6, DAY, 9 * MIN], [30, 3 * DAY, 9 * MIN], [30, 60 * DAY, 2 * MIN]]) {
    const w = world();
    w.crowd(1500, size);
    const r = dice(size * 31);
    const rush = Array.from({ length: 60 }, () => w.add(NOW - 40 * DAY - r() * 1700 * DAY, NOW - 20 * DAY + r() * 10 * MIN, { invite: 'posted', inviter: '1' }));
    const farm = Array.from({ length: size }, () => w.add(NOW - 400 * DAY + r() * made, NOW - 20 * DAY + r() * joined));
    const g = w.start();
    w.enter(g, [...rush, ...farm]);
    const res = await w.review(g);
    const caught = farm.filter((id) => res.out.get(id) === 'alts').length;
    assert.ok(caught >= size * 0.8, `${caught} of ${size}`);
    // Someone who came in the same minutes with an account from the same weeks as thirty alts can't be told apart from them.
    assert.ok(rush.filter((id) => res.out.has(id)).length <= 6);
  }
  const w = world();
  w.crowd(1500);
  const farm = [0, 9, 30, 55].map((d, i) => w.add(NOW - 600 * DAY + d * DAY, NOW - 60 * DAY + i * 15000, { invite: 'mine', inviter: 'gone' }));
  const old = w.add(NOW - 1900 * DAY, NOW - 60 * DAY + 20000, { invite: 'mine', inviter: 'gone' });
  const g = w.start();
  w.enter(g, [...farm, old]);
  const res = await w.review(g);
  assert.deepEqual(farm.map((id) => res.out.get(id)), Array(4).fill('alts'));
});

test('strangers made hours from a batch, and someone whose link a batch used, keep their entry', async () => {
  const w = world();
  w.crowd(600);
  const t = NOW - 700 * DAY;
  const host = w.add(NOW - 1300 * DAY, NOW - 250 * DAY);
  for (let i = 0; i < 10; i++) w.add(NOW - (1500 + i * 37) * DAY, NOW - (240 - i * 20) * DAY, { invite: 'shared', inviter: host });
  [0, 1, 2, 3, 4, 5].forEach((m) => w.add(t + m * MIN, NOW - 15 * DAY + m * MIN, { invite: 'shared', inviter: host }));
  const near = [w.add(t - 2.6 * HOUR, NOW - 75 * DAY), w.add(t + 2.7 * HOUR, NOW - 68 * DAY)];
  const g = w.start();
  w.enter(g, [host, ...near]);
  assert.deepEqual([...(await w.review(g)).out], []);
});

test('the second account of a blocked or spam account is out too, even when the first one never entered', async () => {
  for (const how of ['block', 'spam']) {
    const w = world();
    w.crowd(300);
    const bad = w.add(NOW - 300 * DAY, NOW - 9 * DAY, { flags: how === 'spam' ? alts.SPAMMER : 0 });
    const other = w.add(NOW - 300 * DAY + MIN, NOW - 9 * DAY + 2 * MIN);
    if (how === 'block') guard.setRule(bad, 'block', 'mod');
    const g = w.start();
    w.enter(g, [other]);
    assert.equal((await w.review(g)).out.get(other), 'second', how);
    w.enter(g, [bad]);
    assert.equal((await w.review(g)).ok.length, 0, how);
  }
});

test('someone taken out at the draw stays out of rerolls after the account they were linked to left', async () => {
  const w = world();
  w.crowd(300);
  const pair = [w.add(NOW - 300 * DAY, NOW - 9 * DAY), w.add(NOW - 300 * DAY + MIN, NOW - 9 * DAY + 2 * MIN)];
  const g = w.start();
  w.enter(g, pair);
  await w.draw(g);
  assert.deepEqual(w.winners(g), [pair[0]]);
  w.members.delete(pair[0]);
  assert.match(await w.staff((i) => panels.rerollGiveaway(i, g)), /No remaining entrants/);
});

test('of a pair in a tag-only giveaway, the one still wearing the tag counts', async () => {
  const w = world();
  w.crowd(300);
  const a = w.add(NOW - 300 * DAY, NOW - 9 * DAY, { noTag: true });
  const b = w.add(NOW - 300 * DAY + MIN, NOW - 9 * DAY + 2 * MIN);
  const g = w.start({ tagOnly: true });
  w.enter(g, [a, b]);
  assert.match(await w.staff((i) => panels.checkGiveaway(i, g)), /\*\*1\*\* of \*\*2\*\* entries can win.*1 not wearing the server tag/);
  await w.draw(g);
  assert.deepEqual(w.winners(g), [b]);
});

test('a giveaway cancelled while its entries are checked is not drawn', async () => {
  const w = world();
  const g = w.start();
  w.enter(g, [w.add(NOW - 700 * DAY, NOW - 70 * DAY)]);
  w.during = async () => giveaways.end(g);
  await w.draw(g);
  assert.ok(!w.sent.some((m) => /Congrats/.test(m.text)));
  assert.deepEqual(w.winners(g), []);
});

test('the invite list is asked for again while Discord prepares it, and staff are told if it never comes', async () => {
  const w = world();
  const g = w.start();
  w.enter(g, [w.add(NOW - 700 * DAY, NOW - 70 * DAY)]);
  w.notReady = 2;
  assert.equal((await w.review(g)).invitesRead, true);
  w.noInvites = true;
  assert.match(await w.staff((i) => panels.checkGiveaway(i, g)), /didn't say which invites/);
});

test('a credit giveaway pays once, returns what nobody won, and can\'t be rerolled after that', async () => {
  const ledger = require('../src/credit/ledger');
  const w = world();
  const g = w.start({ winners: 3 });
  const people = [w.add(NOW - 700 * DAY, NOW - 70 * DAY), w.add(NOW - 800 * DAY, NOW - 80 * DAY), w.add(NOW - 2 * DAY, NOW - 2 * DAY)];
  w.enter(g, people);
  const [owner] = require('../src/credit/config').ownerIds();
  assert.ok(ledger.fundGiveaway({ txKey: `giveaway-fund:${g}`, giveawayId: g, ownerId: owner, totalCents: 1500 }).ok);
  db.prepare(`UPDATE giveaways SET credit_cents = 500, credit_status = 'funded' WHERE id = ?`).run(g);
  await w.draw(g);
  const has = (account) => db.prepare('SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger WHERE account = ?').get(account).s;
  assert.deepEqual(people.map((id) => has(`user:${id}:available`)), [500, 500, 0]);
  assert.equal(has(`giveaway:${g}`), 0);
  assert.match(w.sent.map((m) => m.text).join(), /credit is already paid/);
  assert.match(await w.staff((i) => panels.rerollGiveaway(i, g)), /can't be rerolled/);
  assert.equal(w.winners(g).length, 2);

  // One wallet is frozen at the draw: staff are told, and the prize is paid once that's sorted out.
  const v = world();
  const h = v.start({ winners: 2 });
  const two = [v.add(NOW - 700 * DAY, NOW - 70 * DAY), v.add(NOW - 800 * DAY, NOW - 80 * DAY)];
  v.enter(h, two);
  assert.ok(ledger.fundGiveaway({ txKey: `giveaway-fund:${h}`, giveawayId: h, ownerId: owner, totalCents: 1000 }).ok);
  db.prepare(`UPDATE giveaways SET credit_cents = 500, credit_status = 'funded' WHERE id = ?`).run(h);
  db.prepare('INSERT OR IGNORE INTO credit_wallets (user_id, updated_at) VALUES (?, ?)').run(two[0], NOW);
  db.prepare('UPDATE credit_wallets SET frozen = 1 WHERE user_id = ?').run(two[0]);
  await v.draw(h);
  assert.match(v.sent.map((m) => m.text).join(), new RegExp(`Couldn't pay the credit to <@${two[0]}>`));
  assert.equal(has(`giveaway:${h}`), 500);
  db.prepare('UPDATE credit_wallets SET frozen = 0 WHERE user_id = ?').run(two[0]);
  await v.staff((i) => panels.rerollGiveaway(i, h));
  assert.deepEqual(two.map((id) => has(`user:${id}:available`)), [500, 500]);
  assert.match(await v.staff((i) => panels.rerollGiveaway(i, h)), /already paid out|No remaining entrants/);
  assert.equal(has(`giveaway:${h}`), 0);
});

test('an error in the check never loses a giveaway: staff are told and it is tried again', async () => {
  const w = world();
  const g = w.start();
  w.enter(g, [w.add(NOW - 700 * DAY, NOW - 70 * DAY)]);
  const { cache } = w.client.guilds;
  w.client.guilds.cache = { get: () => { throw new Error('boom'); } };
  const real = console.error;
  console.error = () => {};
  try { await w.draw(g); } finally { console.error = real; }
  assert.equal(giveaways.get(g).ended, 0);
  assert.equal(w.sent.filter((m) => m.ch === 'actlog').length, 1);
  w.client.guilds.cache = cache;
  await w.draw(g);
  assert.equal(w.winners(g).length, 1);
});

test('the draw takes out new, late, gone, spam and blocked accounts, and keeps buyers, suppliers, boosters and allowed people', async () => {
  const w = world();
  const fresh = NOW - 2 * DAY;
  const out = {
    new: w.add(fresh, fresh),
    late: w.add(NOW - 500 * DAY, NOW + 2.5 * DAY),
    spam: w.add(NOW - 500 * DAY, NOW - 50 * DAY, { flags: alts.SPAMMER }),
    blocked: w.add(NOW - 501 * DAY, NOW - 51 * DAY),
    left: idAt(NOW - 502 * DAY),
  };
  guard.setRule(out.blocked, 'block', 'mod');
  const keep = [w.add(fresh, fresh), w.add(fresh + HOUR, fresh), w.add(fresh + 2 * HOUR, fresh, { boost: true }), w.add(fresh + 3 * HOUR, fresh), w.add(fresh + 4 * HOUR, fresh, { roles: ['adminrole'] })];
  db.prepare('INSERT INTO customers (user_id, spent_cents, orders) VALUES (?, 500, 1)').run(keep[0]);
  suppliers.setStatus(keep[1], 'approved');
  guard.setRule(keep[3], 'allow', 'mod');
  w.crowd(300);
  const g = w.start();
  w.enter(g, [...Object.values(out), ...keep]);
  const r = await w.review(g);
  assert.deepEqual(Object.fromEntries(Object.entries(out).map(([why, id]) => [why, r.out.get(id)])), { new: 'new', late: 'late', spam: 'spam', blocked: 'blocked', left: 'left' });
  assert.deepEqual(r.ok.sort(), [...keep].sort());
  assert.match(await w.press(w.start(), out.blocked), /can't enter giveaways here/);
  assert.match(await w.press(w.start(), keep[3]), /You're in/);
});

test('staff get the winners and the groups, members never see why someone was taken out', async () => {
  const w = world();
  w.crowd(300);
  const farm = [0, 1, 2, 3].map((m) => w.add(NOW - 200 * DAY + m * MIN, NOW - 10 * DAY + m * MIN));
  const young = w.add(NOW - 50 * DAY, NOW - 50 * DAY + HOUR, { avatar: false });
  const g = w.start();
  w.enter(g, [...farm, young]);
  await w.draw(g);
  const log = w.sent.filter((m) => m.ch === 'actlog').map((m) => m.text).join('\n');
  assert.match(log, new RegExp(`<@${young}>: account made .*account under 90 days old, joined within a day of making the account, no profile picture`));
  assert.match(log, /\*\*1\*\* of \*\*5\*\* entries can win/);
  assert.match(log, /4 part of a group of alt accounts/);
  assert.ok(farm.every((id) => log.includes(id)));
  const seen = w.sent.filter((m) => m.ch === 'gw').map((m) => m.text).join('\n') + w.edits.join('\n');
  assert.match(seen, new RegExp(`Congrats <@${young}>`));
  assert.ok(!farm.some((id) => seen.includes(id)));
  assert.match(await w.staff((i) => panels.checkGiveaway(i, g)), /Linked accounts/);
});

test('when nobody is left there is no winner, and when the members can\'t be read the draw waits', async () => {
  const w = world();
  const g = w.start();
  w.enter(g, [w.add(NOW - DAY, NOW - DAY)]);
  w.down = true;
  await w.draw(g);
  await w.draw(g);
  assert.equal(giveaways.get(g).ended, 0);
  assert.equal(w.sent.length, 1, 'staff are told once');
  w.down = false;
  await w.draw(g);
  assert.equal(giveaways.get(g).ended, 1);
  assert.match(w.edits.at(-1), /No entry met the giveaway rules/);
  assert.ok(!w.sent.some((m) => /Congrats/.test(m.text)));
});

test('a reroll uses the same check and never picks the same winner again', async () => {
  const w = world();
  w.crowd(300);
  const farm = [0, 1, 2, 3].map((m) => w.add(NOW - 200 * DAY + m * MIN, NOW - 10 * DAY + m * MIN));
  const [a, b] = [w.add(NOW - 700 * DAY, NOW - 70 * DAY), w.add(NOW - 800 * DAY, NOW - 80 * DAY)];
  const g = w.start({ tagOnly: true });
  w.enter(g, [...farm, a, b]);
  await w.draw(g);
  await w.staff((i) => panels.rerollGiveaway(i, g));
  assert.deepEqual(w.winners(g).sort(), [a, b].sort());
  assert.match(await w.staff((i) => panels.rerollGiveaway(i, g)), /No remaining entrants/);
  w.down = true;
  assert.match(await w.staff((i) => panels.rerollGiveaway(i, g)), /Couldn't read the member list/);
});

test('staff can allow, block and clear someone', async () => {
  const w = world();
  for (const [rule, now] of [['block', 'block'], ['allow', 'allow'], ['clear', null]]) {
    await w.staff(panels.giveawayMember, { user: '123', rule });
    assert.equal(guard.ruleFor('123'), now);
  }
});

test('the biggest possible report still fits in Discord messages', async () => {
  const w = world();
  w.crowd(300);
  const farms = Array.from({ length: 60 }, (_, f) => Array.from({ length: 9 }, (_, i) => w.add(NOW - (100 + f * 20) * DAY + i * MIN, NOW - (3 + f) * DAY + i * MIN))).flat();
  const good = Array.from({ length: 20 }, (_, i) => w.add(NOW - 45 * DAY - i * 7 * HOUR, NOW - 45 * DAY - i * 7 * HOUR + HOUR, { avatar: false, invite: `i${i}`, inviter: '123456789012345678' }));
  const g = w.start({ winners: 20 });
  w.enter(g, [...farms, ...good]);
  await w.draw(g);
  assert.ok(w.winners(g).length >= 15);
  const long = (s) => { let n = 0; JSON.parse(s, (k, v) => { if (k === 'content') n += v.length; return v; }); return n; };
  for (const m of w.sent) assert.ok(long(m.text) <= 4000, `${long(m.text)} characters`);
});
