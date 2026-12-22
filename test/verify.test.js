// Verification: people without the role see only the way in, and turning it off puts everything back.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-verify-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
const { Client, PermissionFlagsBits: P } = require('discord.js');
const { setting, db } = require('../src/db');
const maint = require('../src/features/maintenance');
const verify = require('../src/features/verify');

const [G, BOT, STAFF, BOTROLE, MEMBER, BUYER] = [1, 2, 3, 4, 5, 6].map((n) => `10000000000000000${n}`);
const deny = (id, f) => ({ id, type: id === BOT ? 1 : 0, allow: '0', deny: String(f) });
const allow = (id, f) => ({ id, type: id === BOT ? 1 : 0, allow: String(f), deny: '0' });
const NOTALK = P.SendMessages | P.AddReactions | P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;

function server() {
  let seq = 5000;
  const w = { chans: new Map(), msgs: new Map(), fail: () => {}, calls: 0 };
  const client = new Client({ intents: [1] });
  client.token = 'x';
  client.user = client.users._add({ id: BOT, username: 'bot', discriminator: '0', bot: true });
  w.add = (name, o = {}) => { const id = String(100000000000000000n + BigInt(++seq)); w.chans.set(id, { id, guild_id: G, name, type: 0, parent_id: null, position: seq, permission_overwrites: [], flags: 0, ...o }); return id; };
  const key = (c) => JSON.stringify(c.permission_overwrites.map((o) => [o.id, String(o.allow || 0), String(o.deny || 0)]).sort());
  const patch = (c, b) => { // like Discord: channels with the same permissions follow their category
    const same = c.type === 4 && b.permission_overwrites ? [...w.chans.values()].filter((x) => x.parent_id === c.id && key(x) === key(c)) : [];
    Object.assign(c, b);
    for (const s of same) { s.permission_overwrites = structuredClone(c.permission_overwrites); client.actions.ChannelUpdate.handle(structuredClone(s)); }
  };
  client.rest.request = async ({ method, fullRoute: r, body }) => {
    const b = body && JSON.parse(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
    w.fail(method, r, b);
    let m;
    if (r === `/guilds/${G}/channels`) {
      if (method === 'GET') return [...w.chans.values()].map((x) => structuredClone(x));
      if (method === 'PATCH') return undefined;
      return structuredClone(w.chans.get(w.add(b.name, b)));
    }
    if ((m = r.match(/^\/channels\/(\d+)$/))) { if (method === 'PATCH') patch(w.chans.get(m[1]), b); return structuredClone(w.chans.get(m[1])); }
    if ((m = r.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/))) {
      const c = w.chans.get(m[1]);
      patch(c, { permission_overwrites: [...c.permission_overwrites.filter((o) => o.id !== m[2]), { id: m[2], ...b }] });
      client.actions.ChannelUpdate.handle(structuredClone(c));
      return undefined;
    }
    if ((m = r.match(/^\/channels\/(\d+)\/messages$/))) {
      if (method === 'GET') return structuredClone(w.msgs.get(m[1]) || []);
      const msg = { id: String(++seq), channel_id: m[1], author: { id: BOT, username: 'bot', discriminator: '0' }, content: '', components: b.components || [], embeds: [], attachments: [], mentions: [], mention_roles: [], timestamp: new Date().toISOString(), type: 0, flags: 0 };
      w.msgs.set(m[1], [msg, ...(w.msgs.get(m[1]) || [])]);
      return msg;
    }
    throw new Error(`unhandled ${method} ${r}`);
  };
  w.boot = () => {
    const role = (id, permissions, position) => ({ id, name: id, permissions: String(permissions), position, color: 0, colors: { primary_color: 0 }, hoist: false, managed: false, mentionable: false, flags: 0 });
    w.guild = client.guilds._add({ id: G, name: 'g', owner_id: '9', roles: [role(G, P.ViewChannel | P.SendMessages | P.ReadMessageHistory, 0), role(MEMBER, 0n, 1), role(BUYER, 0n, 2), role(STAFF, P.ManageMessages, 3), role(BOTROLE, P.Administrator, 5), role('100000000000000077', 0n, 9)],
      channels: [...w.chans.values()].map((x) => structuredClone(x)), threads: [], members: [{ user: { id: BOT, username: 'bot', discriminator: '0', bot: true }, roles: [BOTROLE], joined_at: new Date().toISOString(), flags: 0 }], emojis: [], stickers: [], features: [] });
    return w.guild;
  };
  const base = { [G]: P.ViewChannel | P.SendMessages | P.ReadMessageHistory };
  /** What someone with these roles can do, worked out the way Discord does. */
  w.can = (id, flag, ...roles) => {
    const o = w.chans.get(id).permission_overwrites;
    const e = o.find((x) => x.id === G);
    let p = (base[G] & ~BigInt(e?.deny || 0)) | BigInt(e?.allow || 0);
    const mine = o.filter((x) => roles.includes(x.id));
    for (const x of mine) p &= ~BigInt(x.deny || 0);
    for (const x of mine) p |= BigInt(x.allow || 0);
    return Boolean(p & P.ViewChannel) && Boolean(p & flag);
  };
  w.sees = (id, ...roles) => w.can(id, P.ViewChannel, ...roles);
  return w;
}

/** Roughly the live server: public categories, read-only and chat channels, one the layout doesn't know, and private ones. */
function live() {
  const w = server();
  const ids = {};
  const RO = [{ id: G, type: 0, allow: String(P.ViewChannel | P.ReadMessageHistory), deny: String(NOTALK) }, allow(BOT, P.ViewChannel)];
  const PRIV = [deny(G, P.ViewChannel), allow(STAFF, P.ViewChannel), allow(BOT, P.ViewChannel)];
  const cat = (n, perms = []) => { ids[n] = w.add(n, { type: 4, permission_overwrites: perms }); return ids[n]; };
  const ch = (n, parent, perms) => { ids[n] = w.add(n, { parent_id: parent, permission_overwrites: perms }); };
  const info = cat('important');
  ch('welcome', info, RO); ch('rules', info, RO); ch('announcements', info, [deny(G, P.SendMessages)]);
  const shop = cat('shop');
  ch('buy-your-cape', shop, RO);
  ch('vouches', shop, [...RO, allow(BUYER, P.SendMessages)]);
  const com = cat('community');
  ch('general', com, []); ch('cape-showoff', com, []);
  const staff = cat('staff', PRIV);
  ch('staff-chat', staff, PRIV);
  const desks = cat('supplier tickets', PRIV);
  ch('supplier-joe', desks, [...PRIV, allow(BUYER, P.ViewChannel)]);
  for (const n of ['welcome', 'rules']) setting.set(`panelch.${n}`, ids[n]);
  setting.set('guild.staffRole', STAFF);
  w.boot();
  w.ids = ids;
  w.role = () => w.guild.roles.cache.get(MEMBER);
  w.verifyCh = () => setting.get('verify.channel');
  return w;
}
const PUBLIC = ['welcome', 'announcements', 'buy-your-cape', 'vouches', 'general', 'cape-showoff'];
const PRIVATE = ['staff-chat', 'supplier-joe', 'staff', 'supplier tickets'];
const views = (w) => Object.fromEntries(Object.entries(w.ids).map(([n, id]) => [n, [w.sees(id), w.sees(id, MEMBER), w.can(id, P.SendMessages), w.can(id, P.SendMessages, MEMBER), w.sees(id, STAFF)]]));
beforeEach(() => db.prepare('DELETE FROM settings').run());

function locked(w) {
  for (const n of PUBLIC) {
    assert.ok(!w.sees(w.ids[n]), `no role: #${n} is hidden`);
    assert.ok(w.sees(w.ids[n], MEMBER), `verified: sees #${n}`);
  }
  for (const n of PRIVATE) assert.ok(!w.sees(w.ids[n], MEMBER), `#${n} did not open up to verified members`);
  assert.ok(w.sees(w.ids.rules) && w.sees(w.verifyCh()), 'the way in is visible');
  assert.ok(!w.can(w.verifyCh(), P.SendMessages));
  assert.ok(!w.sees(w.verifyCh(), MEMBER), 'gone once verified');
}

test('no role sees only verify and rules, verified members keep exactly what they had, private stays private', async () => {
  const w = live();
  const before = views(w);
  const r = await verify.turnOn(w.guild, w.role());
  assert.deepEqual(r.failed, []);
  locked(w);
  const after = views(w);
  for (const n of [...PUBLIC, ...PRIVATE]) assert.deepEqual([after[n][1], after[n][3]], [before[n][0], before[n][2]], `#${n} for a verified member`);
  assert.ok(w.can(w.ids.vouches, P.SendMessages, MEMBER, BUYER), 'buyers can still vouch');
  assert.equal(w.msgs.get(w.verifyCh()).length, 1);
});

test('turning it off puts every channel back, but one made private meanwhile stays private', async () => {
  const w = live();
  const before = views(w);
  await verify.turnOn(w.guild, w.role());
  const c = w.chans.get(w.ids.general);
  c.permission_overwrites = [deny(G, P.ViewChannel)];
  const r = await verify.turnOff(w.guild);
  assert.deepEqual(r.failed, []);
  assert.ok(!w.sees(w.ids.general, MEMBER));
  const after = views(w);
  delete before.general; delete after.general;
  assert.deepEqual(after, before);
  assert.equal(setting.get('guild.verifiedRole'), null);
  assert.ok(!w.sees(w.verifyCh()));
});

test('if Discord fails partway, running it again finishes, and off still restores the original permissions', async () => {
  const w = live();
  const before = views(w);
  let n = 0;
  w.fail = (method) => { if (method === 'PUT' && ++n % 4 === 0) throw new Error('Discord is down'); };
  assert.ok((await verify.turnOn(w.guild, w.role())).failed.length);
  w.fail = () => {};
  assert.deepEqual((await verify.turnOn(w.guild, w.role())).failed, []);
  locked(w);
  assert.equal([...w.chans.values()].filter((c) => c.name === 'verify').length, 1);
  await verify.turnOff(w.guild);
  assert.deepEqual(views(w), before);
  for (const id of Object.values(w.ids)) assert.ok(!w.chans.get(id).permission_overwrites.some((o) => o.id === MEMBER && BigInt(o.allow || 0)), 'nothing left behind for the role');
  assert.deepEqual((await verify.turnOn(w.guild, w.role())).failed, [], 'on again');
  locked(w);
});

test('nothing is hidden when the verify panel cannot be posted', async () => {
  const w = live();
  const before = views(w);
  w.fail = (method, r) => { if (method === 'POST' && /messages$/.test(r)) throw new Error('Discord is down'); };
  await assert.rejects(verify.turnOn(w.guild, w.role()));
  assert.deepEqual(views(w), before);
  assert.ok(!setting.get('guild.verifiedRole'));
});

test('/layout sync and maintenance on and off keep the server locked', async () => {
  const w = live();
  await verify.turnOn(w.guild, w.role());
  let r = await maint.sync(w.guild, { postPanels: false });
  assert.deepEqual(r.failed, []);
  locked(w);
  assert.equal([...w.chans.values()].filter((c) => c.name === 'welcome').length, 1, 'locked channels are still matched');
  for (const c of w.chans.values()) if (/^(faq|terms|tag-perks)$/.test(c.name)) assert.ok(!w.sees(c.id) && w.sees(c.id, MEMBER) && !w.can(c.id, P.SendMessages, MEMBER), `new #${c.name}`);

  await maint.enable(w.guild);
  for (const [n, id] of Object.entries(w.ids)) assert.ok(!w.sees(id) && !w.sees(id, MEMBER), `#${n} hidden in maintenance`);
  r = await maint.disable(w.guild);
  assert.deepEqual(r.failed, []);
  for (const n of ['welcome', 'buy-your-cape', 'vouches', 'general']) assert.ok(!w.sees(w.ids[n]) && w.sees(w.ids[n], MEMBER), `#${n} after maintenance`);
  assert.ok(w.sees(w.ids.rules) && w.sees(w.verifyCh()));
});

test('the button gives the role once, and unsafe roles are refused', async () => {
  const w = live();
  const has = new Set();
  let said = '';
  const press = () => verify.handle({ inGuild: () => true, user: { id: 'u1' }, deferReply: async () => {}, editReply: async (p) => { said = JSON.stringify(p.components.map((c) => c.toJSON())); },
    guild: { members: { fetch: async () => ({ roles: { cache: has, add: async (id) => { if (w.broken) throw new Error('Missing Permissions'); has.add(id); } } }) } } });
  await press();
  assert.match(said, /off right now/);
  setting.set('guild.verifiedRole', MEMBER);
  w.broken = true; await press(); assert.match(said, /didn't work/);
  w.broken = false; await press(); assert.match(said, /You're verified/); assert.ok(has.has(MEMBER));
  await press(); assert.match(said, /already verified/);
  assert.equal(verify.badRole(w.guild, w.role()), null);
  for (const id of [G, STAFF, BOTROLE, '100000000000000077']) assert.ok(verify.badRole(w.guild, w.guild.roles.cache.get(id)), id);
});

test('a maintenance off that fails partway shows verified members nothing either', async () => {
  const w = live();
  await verify.turnOn(w.guild, w.role());
  await maint.enable(w.guild);
  // each channel gets its old permissions first; stop right after that for one of them
  w.fail = (method, r) => { if (method === 'PUT' && r.startsWith(`/channels/${w.ids['buy-your-cape']}/permissions/`)) throw new Error('Discord is down'); };
  assert.equal((await maint.disable(w.guild)).done, false);
  assert.ok(!w.sees(w.ids['buy-your-cape'], MEMBER));
  w.fail = () => {};
  assert.deepEqual((await maint.disable(w.guild)).failed, []);
  assert.ok(w.sees(w.ids['buy-your-cape'], MEMBER) && !w.sees(w.ids['buy-your-cape']));
});

test('a locked panel channel with a name the layout does not know is still used, not replaced', async () => {
  const w = live();
  w.chans.get(w.ids['buy-your-cape']).name = 'the-cape-place';
  setting.set('panelch.shop', w.ids['buy-your-cape']);
  w.boot();
  await verify.turnOn(w.guild, w.role());
  assert.deepEqual((await maint.sync(w.guild, { postPanels: false })).failed, []);
  assert.equal(setting.get('panelch.shop'), w.ids['buy-your-cape']);
  assert.ok(![...w.chans.values()].some((c) => c.name === 'buy-your-cape'));
});

test('channels that only share a name are never opened or taken over', async () => {
  const w = live();
  const priv = [deny(G, P.ViewChannel), allow(STAFF, P.ViewChannel)];
  const old = w.add('verify', { permission_overwrites: priv });
  w.chans.get(w.ids.rules).name = 'info';
  setting.set('panelch.rules', null);
  const secret = w.add('staff-server-rules', { permission_overwrites: priv });
  setting.set('panelch.verify', w.ids.general); // someone ran /panel verify in a public channel
  w.boot();
  await verify.turnOn(w.guild, w.role());
  for (const id of [old, secret]) assert.ok(!w.sees(id) && !w.sees(id, MEMBER));
  assert.ok(![old, w.ids.general].includes(w.verifyCh()));
  assert.ok(w.sees(w.ids.general, MEMBER) && !w.sees(w.ids.general));
  await verify.turnOff(w.guild);
  assert.ok(w.sees(w.ids.general));
});

test('off still works after the verified role was deleted', async () => {
  const w = live();
  const before = views(w);
  await verify.turnOn(w.guild, w.role());
  for (const c of w.chans.values()) c.permission_overwrites = c.permission_overwrites.filter((o) => o.id !== MEMBER);
  w.guild.roles.cache.delete(MEMBER);
  assert.deepEqual((await verify.turnOff(w.guild)).failed, []);
  assert.deepEqual(views(w), before);
});

test('a role that is blocked from a channel stays blocked', async () => {
  const w = live();
  const muted = '100000000000000088';
  w.chans.get(w.ids.general).permission_overwrites = [deny(muted, P.ViewChannel)];
  const r = await verify.turnOn(w.guild, w.role());
  assert.deepEqual(r.skipped, ['#general']);
  assert.ok(!w.sees(w.ids.general, MEMBER, muted) && w.sees(w.ids.general, MEMBER));
  await maint.sync(w.guild, { postPanels: false });
  assert.ok(!w.sees(w.ids.general, MEMBER, muted));
});

test('verified members never lose a channel, whichever call to Discord fails', async () => {
  for (const run of ['turnOn', 'sync', 'turnOff']) {
    for (let stop = 1; stop < 80; stop++) {
      db.prepare('DELETE FROM settings').run();
      const w = live();
      const before = views(w);
      if (run === 'turnOff') await verify.turnOn(w.guild, w.role());
      if (run === 'sync') setting.set('guild.verifiedRole', MEMBER);
      let n = 0;
      let hit = false;
      const check = () => { for (const p of PUBLIC) assert.ok(w.sees(w.ids[p], MEMBER), `${run}, call ${n}: #${p}`); for (const p of PRIVATE) assert.ok(!w.sees(w.ids[p], MEMBER), `${run}: #${p} opened`); };
      w.fail = (method) => { check(); if (method !== 'GET' && ++n === stop) { hit = true; throw new Error('Discord is down'); } };
      const go = () => (run === 'sync' ? maint.sync(w.guild, { postPanels: false }) : verify[run](w.guild, w.role()));
      await go().catch(() => {});
      check();
      if (!hit) break;
      w.fail = () => {};
      if (run !== 'turnOff' || setting.get('guild.verifiedRole')) assert.deepEqual((await go()).failed, []);
      if (run === 'turnOff') {
        assert.deepEqual(views(w), before);
        for (const id of Object.values(w.ids)) assert.ok(!w.chans.get(id).permission_overwrites.some((o) => o.id === MEMBER && BigInt(o.allow || 0)), 'nothing left for the role');
      }
    }
  }
});
