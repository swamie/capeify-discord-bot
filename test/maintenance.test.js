// /maintenance off brings the archived channels back instead of building a second set.
// Runs the real discord.js client on a small fake of Discord's channel API.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-maint-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
const { Client, PermissionFlagsBits: P, PermissionsBitField } = require('discord.js');
const { setting, db } = require('../src/db');
const maint = require('../src/features/maintenance');
const LAYOUT = require('../layout.json');

const G = '100000000000000001';
const BOT = '100000000000000002';
const STAFF = '100000000000000003';
const USER = '100000000000000009';
let seq = 5000;
const nid = () => String(100000000000000000n + BigInt(++seq));
const bits = (...f) => String(f.reduce((a, b) => a | b, 0n));
const typeOf = (id) => (id === BOT || id === USER ? 1 : 0);
const deny = (id, ...f) => ({ id, type: typeOf(id), allow: '0', deny: bits(...f) });
const allow = (id, ...f) => ({ id, type: typeOf(id), allow: bits(...f), deny: '0' });
const HIDDEN = [deny(G, P.ViewChannel), allow(BOT, P.ViewChannel, P.SendMessages)];
const PRIVATE = [deny(G, P.ViewChannel), allow(STAFF, P.ViewChannel), allow(BOT, P.ViewChannel)];

/** A server whose channels are in `chans` (id -> raw channel). fail(method, route, body) can throw to break a call. */
function server() {
  const w = { chans: new Map(), msgs: new Map(), created: [], deleted: [], publicSends: [], fail: () => {} };
  const client = new Client({ intents: [1] });
  client.token = 'x';
  client.user = client.users._add({ id: BOT, username: 'bot', discriminator: '0', bot: true });
  const post = (ch, author = BOT, components = []) => {
    const m = { id: nid(), channel_id: ch, author: { id: author, username: 'x', discriminator: '0' }, content: '', components, embeds: [], attachments: [], mentions: [], mention_roles: [], timestamp: new Date().toISOString(), type: 0, flags: 0 };
    w.msgs.set(ch, [m, ...(w.msgs.get(ch) || [])]);
    return m;
  };
  w.post = post;
  w.add = (name, o = {}) => {
    const id = nid();
    w.chans.set(id, { id, guild_id: G, name, type: 0, parent_id: null, position: w.chans.size, permission_overwrites: [], flags: 0, ...o });
    return id;
  };
  client.rest.request = async ({ method, fullRoute: r, body }) => {
    const b = body && JSON.parse(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
    w.fail(method, r, b);
    let m;
    if (r === `/guilds/${G}/channels`) {
      if (method === 'GET') return [...w.chans.values()].map((x) => structuredClone(x));
      if (method === 'PATCH') return undefined;
      const id = w.add(b.name, { ...b, permission_overwrites: b.permission_overwrites || [] });
      w.created.push(b.name);
      return structuredClone(w.chans.get(id));
    }
    if ((m = r.match(/^\/channels\/(\d+)$/))) {
      const c = w.chans.get(m[1]);
      if (!c) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      if (method === 'DELETE') { w.chans.delete(m[1]); w.deleted.push(c.name); }
      if (method === 'PATCH') w.patch(c, b);
      return structuredClone(c);
    }
    if ((m = r.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/))) {
      const c = w.chans.get(m[1]);
      w.patch(c, { permission_overwrites: [...c.permission_overwrites.filter((o) => o.id !== m[2]), { id: m[2], ...b }] });
      client.actions.ChannelUpdate.handle(structuredClone(c));
      return undefined;
    }
    if ((m = r.match(/^\/channels\/(\d+)\/messages$/))) return method === 'GET' ? structuredClone(w.msgs.get(m[1]) || []) : post(m[1], BOT, b.components);
    throw new Error(`unhandled ${method} ${r}`);
  };
  // Like Discord: a category's new permissions also reach the channels in it that had the same ones.
  const key = (c) => JSON.stringify(c.permission_overwrites.map((o) => [o.id, String(o.allow || 0), String(o.deny || 0)]).sort());
  w.patch = (c, b) => {
    const synced = c.type === 4 && b.permission_overwrites ? [...w.chans.values()].filter((x) => x.parent_id === c.id && key(x) === key(c)) : [];
    Object.assign(c, b);
    for (const s of synced) { s.permission_overwrites = structuredClone(c.permission_overwrites); client.actions.ChannelUpdate.handle(structuredClone(s)); }
  };
  w.boot = () => {
    const role = (id, permissions) => ({ id, name: id, permissions: String(permissions), position: 1, color: 0, colors: { primary_color: 0 }, hoist: false, managed: false, mentionable: false, flags: 0 });
    w.guild = client.guilds._add({ id: G, name: 'g', owner_id: USER, roles: [role(G, P.ViewChannel | P.SendMessages | P.ReadMessageHistory), role(STAFF, 0n), role('100000000000000004', PermissionsBitField.All)], channels: [...w.chans.values()].map((x) => structuredClone(x)), threads: [], members: [{ user: { id: BOT, username: 'bot', discriminator: '0', bot: true }, roles: ['100000000000000004'], joined_at: new Date().toISOString(), flags: 0 }], emojis: [], stickers: [], features: [] });
    return w.guild;
  };
  w.sees = (id) => {
    const o = w.chans.get(id).permission_overwrites.find((x) => x.id === G);
    return !(BigInt(o?.deny || 0) & P.ViewChannel);
  };
  w.named = (name) => [...w.chans.values()].filter((c) => c.name === name);
  return w;
}

beforeEach(() => db.prepare('DELETE FROM settings').run());

/** The live server as it was on 22 December: every public channel archived under its own name, staff logs left out. */
function archivedServer() {
  const w = server();
  const ids = {};
  const snapshot = {};
  const old = w.add('important', { type: 4, permission_overwrites: [deny(G, P.ViewChannel)] });
  const arc = w.add('archive', { type: 4, permission_overwrites: HIDDEN });
  const mch = w.add('maintenance', { permission_overwrites: [allow(G, P.ViewChannel)] });
  const cats = {};
  for (const n of ['staff', 'tickets', 'supplier tickets']) cats[n] = w.add(n, { type: 4, permission_overwrites: PRIVATE });
  const put = (name, { parent = arc, was = old, perms = [], panel } = {}) => {
    const id = w.add(name, { parent_id: parent, permission_overwrites: parent === arc ? HIDDEN : perms });
    if (parent === arc) snapshot[id] = { name, parent: was, overwrites: perms };
    if (panel) w.post(id);
    ids[name] = id;
    return id;
  };
  for (const cat of LAYOUT.categories.filter((c) => !c.private)) {
    for (const c of cat.channels) {
      const id = put(c.name, { panel: Boolean(c.panel) });
      if (c.panel || c.link) setting.set(`panelch.${c.panel || c.link}`, id);
      if (c.setup) setting.set(`guild.${c.setup}`, id);
    }
  }
  for (const [n, k] of [['staff-actions', 'logActions'], ['order-logs', 'logOrders'], ['supplier-logs', 'logSuppliers'], ['supplier-changes', 'logSupplierChanges']]) setting.set(`guild.${k}`, put(n, { parent: cats.staff, perms: PRIVATE }));
  put('staff-chat', { was: cats.staff, perms: PRIVATE });
  setting.set('guild.staffLog', put('system-logs', { was: cats.staff, perms: PRIVATE })); // a name layout.json doesn't know
  setting.set('guild.tickets', cats.tickets);
  setting.set('guild.supplierTickets', cats['supplier tickets']);
  setting.set('guild.staffRole', STAFF);
  put('supplier-joe', { was: cats['supplier tickets'], perms: [deny(G, P.ViewChannel), allow(USER, P.ViewChannel)] });
  put('old-stuff');
  setting.set('maint.snapshot', JSON.stringify(snapshot));
  setting.set('maint.archives', JSON.stringify([arc]));
  setting.set('maint.channel', mch);
  setting.set('maint.state', 'on');
  w.boot();
  return { w, ids, arc, cats, mch };
}
const publicNames = LAYOUT.categories.filter((c) => !c.private).flatMap((c) => c.channels.map((x) => x.name));

test('/maintenance off brings the archived channels back: no duplicates, no second panels, saved channels still used', async () => {
  const { w, ids, arc, cats } = archivedServer();
  const r = await maint.disable(w.guild);
  assert.deepEqual(r.failed, []);
  assert.equal(r.done, true);
  for (const n of publicNames) {
    assert.equal(w.named(n).length, 1, `one #${n}`);
    assert.notEqual(w.chans.get(ids[n]).parent_id, arc, `#${n} left the archive`);
    assert.ok(w.sees(ids[n]), `members see #${n}`);
  }
  assert.ok(!w.created.some((n) => publicNames.includes(n)), `made: ${w.created}`);
  assert.equal(r.panels, 0);
  assert.equal(setting.get('guild.vouches'), ids.vouches);
  assert.equal(setting.get('panelch.shop'), ids['buy-your-cape']);
  assert.equal(setting.get('guild.staffLog'), ids['system-logs'], 'the log channel in use, not a new staff-log');
  assert.ok(!w.sees(ids['system-logs']) && !w.sees(ids['staff-chat']), 'staff channels stay private');
  assert.equal(w.chans.get(ids['supplier-joe']).parent_id, cats['supplier tickets']);
  assert.ok(w.chans.get(ids['supplier-joe']).permission_overwrites.some((o) => o.id === USER && BigInt(o.allow) & P.ViewChannel), 'the supplier sees their desk again');
  assert.deepEqual(r.left, ['#old-stuff']);
  assert.deepEqual(w.deleted, ['maintenance']);
  assert.equal(setting.get('maint.state'), 'off');
});

test('/maintenance off that fails partway shows members nothing, and the next run finishes with the old permissions', async () => {
  const { w, ids } = archivedServer();
  const custom = JSON.parse(setting.get('maint.snapshot'));
  custom[ids.rules].overwrites = [allow(USER, P.SendMessages)];
  setting.set('maint.snapshot', JSON.stringify(custom));
  w.fail = (method, r, b) => { if (method === 'PATCH' && r === `/channels/${ids.support}` && b.parent_id) throw new Error('Discord is down'); };
  const first = await maint.disable(w.guild);
  assert.equal(first.done, false);
  assert.equal(setting.get('maint.state'), 'on');
  assert.deepEqual(publicNames.filter((n) => w.sees(ids[n])), [], 'nothing visible yet');
  assert.deepEqual(w.deleted, []);

  w.fail = () => {};
  const second = await maint.disable(w.guild);
  assert.deepEqual(second.failed, []);
  assert.ok(publicNames.every((n) => w.sees(ids[n]) && w.named(n).length === 1));
  assert.ok(w.chans.get(ids.rules).permission_overwrites.some((o) => o.id === USER && BigInt(o.allow) & P.SendMessages), 'permissions from before maintenance are back');
});

test('/maintenance off makes a layout channel that is missing, with its panel', async () => {
  const { w, ids } = archivedServer();
  w.chans.delete(ids.faq);
  w.boot();
  const r = await maint.disable(w.guild);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(w.created.filter((n) => publicNames.includes(n)), ['faq']);
  const [faq] = w.named('faq');
  assert.equal(w.msgs.get(faq.id).length, 1);
  assert.ok(w.sees(faq.id));
});

test('a second /maintenance on after a failed off keeps the saved permissions', async () => {
  const { w, ids } = archivedServer();
  const before = JSON.parse(setting.get('maint.snapshot'))[ids.general];
  w.fail = (method, r, b) => { if (method === 'PATCH' && r === `/channels/${ids.support}` && b.parent_id) throw new Error('Discord is down'); };
  await maint.disable(w.guild);
  w.fail = () => {};
  await maint.enable(w.guild);
  assert.deepEqual(JSON.parse(setting.get('maint.snapshot'))[ids.general], before);
});

test('a panel once posted in a private or unrelated channel does not open it or take it over', async () => {
  const { w, ids } = archivedServer();
  setting.set('panelch.rules', ids['staff-chat']);
  setting.set('panelch.faq', ids['supplier-joe']);
  setting.set('panelch.news', ids['order-logs']);
  setting.set('panelch.shop', ids.general);
  const r = await maint.disable(w.guild);
  assert.deepEqual(r.failed, []);
  for (const n of ['staff-chat', 'supplier-joe', 'order-logs']) assert.ok(!w.sees(ids[n]), `#${n} stays private`);
  assert.equal(setting.get('panelch.rules'), ids.rules);
  assert.equal(setting.get('panelch.shop'), ids['buy-your-cape']);
  assert.ok(publicNames.every((n) => w.sees(ids[n]) && w.named(n).length === 1));
});

test('read-only channels are never open to type in while the server comes back, even if a step fails', async () => {
  const { w, ids } = archivedServer();
  const readOnly = ['rules', 'terms', 'faq', 'buy-your-cape'];
  const open = new Set();
  w.fail = (method, r) => {
    for (const n of readOnly) {
      const o = w.chans.get(ids[n]).permission_overwrites.find((x) => x.id === G);
      if (w.sees(ids[n]) && o && !(BigInt(o.deny || 0) & P.SendMessages)) open.add(n);
    }
    if (method === 'PUT' && r.startsWith(`/channels/${ids.terms}/permissions/`)) throw new Error('Discord is down');
  };
  assert.equal((await maint.disable(w.guild)).done, false);
  w.fail('GET', '');
  // rules gets its old (empty) permissions back one call before it is made read-only again; the category must not open the rest
  assert.ok(!open.has('faq') && !open.has('buy-your-cape'), [...open].join());
});

test('desks and order tickets come back when their category was replaced or is full, but not to a removed supplier', async () => {
  const { w, ids } = archivedServer();
  setting.set(`supch.${USER}`, ids['supplier-joe']);
  const full = w.add('new desks', { type: 4, permission_overwrites: PRIVATE });
  for (let i = 0; i < 50; i++) w.add(`supplier-${i}`, { parent_id: full, permission_overwrites: PRIVATE });
  setting.set('guild.supplierTickets', full);
  maint.forgetMember(ids['supplier-joe'], USER);
  w.boot();
  const r = await maint.disable(w.guild);
  assert.equal(r.done, true, r.failed.join());
  const desk = w.chans.get(ids['supplier-joe']);
  assert.ok(!desk.parent_id);
  assert.ok(!w.sees(desk.id));
  assert.ok(!desk.permission_overwrites.some((o) => o.id === USER));
});
