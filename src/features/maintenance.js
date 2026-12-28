// /maintenance on|off|status
// on:  hides every existing channel in an admin-only "archive" category and shows one read-only maintenance channel.
// off: deletes the maintenance channel, builds the channel layout from layout.json, posts every panel and saves /setup.
// Nothing old is ever deleted. Each channel's old parent and permissions are saved in the database (maint.snapshot).
// Both steps can be re-run safely if they stop halfway (eg the bot restarts).
const { SlashCommandBuilder, ChannelType, PermissionFlagsBits: P, ComponentType } = require('discord.js');
const { Card, button, note, ButtonStyle, asEdit } = require('../ui');
const ansi = require('../ansi');
const content = require('../content');
const { setting, db } = require('../db');
const guildCfg = require('../guild');
const LAYOUT = require('../../layout.json');

const CATEGORY_LIMIT = 50; // Discord's max channels per category
const REASON = 'Capeify maintenance mode';

// ---------- copy (from content.md, with fallbacks so it still works before the keys are added) ----------
const FALLBACK = {
  'maint.title': "### We're rebuilding",
  'maint.body': "Capeify is getting a fresh setup. The old channels are tucked away while we put the new shop together, so there's nothing to click just yet.\n\nStay in the server. The new channels will show up for you on their own once we're done.",
  'maint.footer': '-# Updates land here first. Staff only talk to you inside tickets, so ignore any DMs claiming otherwise.',
  'maint.topic': 'Capeify is being rebuilt. Back soon.',
};
const copy = (k) => (content.has(k) ? content.t(k) : FALLBACK[k]);
const S = {
  get: (k) => setting.get(`maint.${k}`),
  set: (k, v) => setting.set(`maint.${k}`, v),
  json: (k, d) => JSON.parse(setting.get(`maint.${k}`) || 'null') ?? d,
  setJson: (k, v) => setting.set(`maint.${k}`, JSON.stringify(v)),
};

const def = new SlashCommandBuilder().setName('maintenance').setDescription('Hide the old server behind a maintenance screen, then build the new layout')
  .setDefaultMemberPermissions(P.Administrator)
  .addSubcommand((s) => s.setName('on').setDescription('Archive every channel and show only a maintenance channel'))
  .addSubcommand((s) => s.setName('off').setDescription('Remove the maintenance channel and build the new Capeify channels')
    .addRoleOption((o) => o.setName('staff_role').setDescription('Staff role (needed the first time, sees tickets and staff channels)'))
    .addRoleOption((o) => o.setName('supplier_role').setDescription('Role given to approved suppliers')))
  .addSubcommand((s) => s.setName('status').setDescription('Is maintenance mode on, and what is archived'));

// ---------- helpers ----------
// Channels already moved out of the archive but not shown again yet, so a re-run still puts their old permissions back.
const waiting = () => new Set(S.json('waiting', []));
const setWaiting = (id, on) => { const w = waiting(); if (on) w.add(id); else w.delete(id); S.setJson('waiting', [...w]); };
const isArchive = (id) => S.json('archives', []).includes(id);
const fetchCh = (guild, id) => (id ? guild.channels.fetch(id).catch(() => null) : null);
const ow = (o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() });
const botAllow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels, P.ManageRoles, P.Connect];
const noTalk = [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];

function missingBotPerms(guild) {
  const me = guild.members.me;
  const need = { 'Manage Channels': P.ManageChannels, 'Manage Roles': P.ManageRoles };
  return Object.entries(need).filter(([, f]) => !me?.permissions.has(f)).map(([n]) => n);
}

/** Every normal channel that is not already archived and is not ours. */
function toArchive(guild) {
  const skip = new Set([S.get('channel')]);
  return [...guild.channels.cache.values()].filter((c) => c.type !== ChannelType.GuildCategory && !c.isThread?.()
    && !skip.has(c.id) && !isArchive(c.parentId))
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
}
/** Old categories (not archive, not built by us) that are still visible to @everyone. */
function oldCategories(guild) {
  const built = new Set(Object.values(S.json('built', {})));
  return [...guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildCategory && !isArchive(c.id) && !built.has(c.id));
}

/** An archive category with room for one more channel, creating "archive-2" etc when full. */
async function archiveWithRoom(guild) {
  const ids = S.json('archives', []);
  for (const id of ids) {
    const cat = await fetchCh(guild, id);
    if (!cat) continue;
    const used = guild.channels.cache.filter((c) => c.parentId === cat.id).size;
    if (used < CATEGORY_LIMIT) return cat;
  }
  const n = ids.length + 1;
  const cat = await guild.channels.create({
    name: n === 1 ? LAYOUT.archiveName : `${LAYOUT.archiveName}-${n}`,
    type: ChannelType.GuildCategory,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
      { id: guild.client.user.id, allow: botAllow },
    ],
    reason: REASON,
  });
  S.setJson('archives', [...S.json('archives', []).filter((id) => guild.channels.cache.has(id)), cat.id]);
  return cat;
}

function maintenanceCard() {
  return new Card().banner('maintenance').text(copy('maint.title')).text(copy('maint.body')).divider().text(copy('maint.footer'));
}

async function ensureMaintenanceChannel(guild) {
  const existing = await fetchCh(guild, S.get('channel'));
  if (existing) return existing;
  const ch = await guild.channels.create({
    name: LAYOUT.maintenanceChannel,
    type: ChannelType.GuildText,
    topic: copy('maint.topic'),
    position: 0,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, allow: [P.ViewChannel, P.ReadMessageHistory], deny: noTalk },
      { id: guild.client.user.id, allow: botAllow },
    ],
    reason: REASON,
  });
  S.set('channel', ch.id);
  await ch.send(maintenanceCard().payload());
  return ch;
}

// ---------- on ----------
async function enable(guild, progress = async () => {}) {
  await guild.channels.fetch();
  const failed = [];
  const snap = S.json('snapshot', {});
  const archived = new Set(S.json('archives', []));
  const save = (c) => {
    if (snap[c.id] && (archived.has(c.parentId) || waiting().has(c.id))) return; // still hidden: its real permissions are the saved ones
    snap[c.id] = { name: c.name, type: c.type, parent: c.parentId ?? null, position: c.rawPosition ?? 0, overwrites: c.permissionOverwrites.cache.map(ow) };
  };

  const mch = await ensureMaintenanceChannel(guild);
  const list = toArchive(guild);
  const cats = oldCategories(guild);
  list.forEach(save);
  cats.forEach(save);
  S.setJson('snapshot', snap);
  S.set('state', 'on');

  let moved = 0;
  let i = 0;
  for (const ch of list) {
    try {
      const arc = await archiveWithRoom(guild);
      await ch.edit({ parent: arc.id, lockPermissions: true, reason: REASON });
      moved++;
    } catch (e) {
      failed.push(`#${ch.name}: ${e.message}`);
    }
    if (++i % 10 === 0) await progress(i, list.length);
  }
  // empty old categories stay, just hidden
  for (const cat of cats) {
    const v = cat.permissionOverwrites.cache.get(gateRole());
    if (v?.allow.has(P.ViewChannel)) await v.edit({ ViewChannel: null }, REASON).catch((e) => failed.push(`category ${cat.name}: ${e.message}`));
    await cat.permissionOverwrites.edit(guild.roles.everyone.id, { ViewChannel: false }, { reason: REASON })
      .catch((e) => failed.push(`category ${cat.name}: ${e.message}`));
  }
  await mch.setPosition(0).catch(() => {});
  return { moved, total: list.length, categories: cats.length, failed, channel: mch };
}

// ---------- off ----------
// Verification (/setup verify): public channels are for the verified role only. In layout.json gate: true is the verify
// channel itself (verified members don't see it) and open: true stays visible to everyone.
const gateRole = () => guildCfg.get('verifiedRole');
/** A role is kept out of this channel. Discord lets a role's allow beat another role's deny, so letting the verified role in would undo that. */
const blocksRole = (ch) => ch.permissionOverwrites.cache.some((o) => o.type === 0 && o.id !== ch.guild.roles.everyone.id && o.deny.has(P.ViewChannel));
/** What verification has to put back on this channel when it's turned off. */
function rememberOpen(id, all) {
  const saved = JSON.parse(setting.get('verify.saved') || '{}');
  if (saved[id]) return;
  saved[id] = { all, role: null };
  setting.set('verify.saved', JSON.stringify(saved));
}

function categoryOverwrites(guild, cat, staffRole) {
  const list = [{ id: guild.client.user.id, allow: botAllow }];
  if (cat.private) {
    list.push({ id: guild.roles.everyone.id, deny: [P.ViewChannel] });
    if (staffRole) list.push({ id: staffRole, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] });
  } else if (gateRole()) {
    list.push({ id: guild.roles.everyone.id, deny: [P.ViewChannel] }, { id: gateRole(), allow: [P.ViewChannel] });
  }
  return list;
}
function channelOverwrites(guild, cat, ch, staffRole) {
  if (cat.private) return categoryOverwrites(guild, cat, staffRole);
  const role = gateRole();
  const locked = role && !ch.open && !ch.gate;
  if (locked && ch.chat) return categoryOverwrites(guild, cat, staffRole);
  const list = [{ id: guild.client.user.id, allow: botAllow }];
  if (!ch.chat) {
    list.push({ id: guild.roles.everyone.id, allow: locked ? [P.ReadMessageHistory] : [P.ViewChannel, P.ReadMessageHistory], deny: locked ? [P.ViewChannel, ...noTalk] : noTalk });
    if (staffRole) list.push({ id: staffRole, allow: [P.SendMessages] });
  }
  if (locked) list.push({ id: role, allow: [P.ViewChannel] });
  if (role && ch.gate) list.push({ id: role, deny: [P.ViewChannel] });
  return list;
}

/**
 * Brings the archived channels back with /layout sync, so members get the same channels, messages and panels as before.
 * Nothing is shown to members until every channel and panel is in place. A re-run picks up where this stopped.
 */
async function disable(guild, { staffRole, supplierRole } = {}, progress = async () => {}) {
  if (staffRole) guildCfg.set('staffRole', staffRole);
  if (supplierRole) guildCfg.set('supplierRole', supplierRole);
  const r = await sync(guild, { hide: true }, progress);
  if (!r.failed.length) await restoreTickets(guild, r);
  if (r.failed.length) return { ...r, done: false };

  const mch = await fetchCh(guild, S.get('channel'));
  // If the delete fails, keep the ID so the bot still knows the channel and the next cycle reuses it.
  if (!mch) S.set('channel', null);
  else await mch.delete(REASON).then(() => S.set('channel', null)).catch((e) => r.failed.push(`maintenance channel: ${e.message}`));
  const catCount = guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).size;
  const archives = S.json('archives', []);
  for (const id of archives) {
    const arc = await fetchCh(guild, id);
    if (arc) await arc.setPosition(catCount - 1).catch(() => {});
  }
  S.set('state', 'off');
  S.setJson('built', {}); // next maintenance cycle treats these as old channels
  const left = [...guild.channels.cache.values()].filter((c) => archives.includes(c.parentId)).map((c) => `#${c.name}`);
  return { ...r, done: true, left };
}

/** Order tickets and supplier desks aren't in layout.json: the archived ones go back where they were, with their old permissions. */
async function restoreTickets(guild, r) {
  const snap = S.json('snapshot', {});
  const [orderHome, deskHome] = ['tickets', 'supplierTickets'].map((k) => guildCfg.get(k));
  // Known by the bot too, in case the category was replaced since.
  const orderTickets = new Set(db.prepare('SELECT channel_id FROM orders WHERE channel_id IS NOT NULL').all().map((x) => x.channel_id));
  const desks = new Set(db.prepare("SELECT value FROM settings WHERE key LIKE 'supch.%' AND value IS NOT NULL").all().map((x) => x.value));
  for (const ch of [...guild.channels.cache.values()]) {
    const was = snap[ch.id]?.parent;
    let home = was && [orderHome, deskHome].includes(was) ? was : desks.has(ch.id) ? deskHome || orderHome : orderTickets.has(ch.id) ? orderHome : null;
    if (!snap[ch.id] || !home || !(isArchive(ch.parentId) || waiting().has(ch.id))) continue;
    if (ch.parentId !== home && guildCfg.categoryCount(guild, home) >= CATEGORY_LIMIT) home = null; // full: outside it, like a new ticket
    try {
      setWaiting(ch.id, true);
      if (ch.parentId !== home) await ch.setParent(home, { lockPermissions: false, reason: REASON });
      await restoreSnapshot(ch);
      setWaiting(ch.id, false);
      r.moved++;
    } catch (e) {
      r.failed.push(`#${ch.name}: ${e.message}`);
    }
  }
}

// ---------- sync: tidy an existing server to match layout.json ----------
// Finds each layout channel among the channels you already have, moves it into its category, puts categories and
// channels in layout order, and fixes the permissions the bot manages (@everyone, staff role, the bot). Other role
// overwrites are left alone. Only what has no match at all gets created. Nothing is deleted or renamed.
//
// Matching ignores emoji, separators ("🏦 | buy-cape-codes"), fancy fonts and case:
//   exact   the layout name ("rules")
//   alias   one of its aliases in layout.json ("tos" for terms)
//   close   contains a 2+ word layout name or alias ("buy-cape-codes" has "cape-codes")
// The channel the bot already uses for an entry (its /setup setting or saved panel channel) wins over any name.
// Exact matches are handed out first for every entry, then aliases, then close ones, so a close match never steals
// a channel that is exactly another entry. Channels hidden in the maintenance archive count too (yours come first).
const words = (s) => String(s || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const same = (a, b) => a.length === b.length && a.every((w, i) => w === b[i]);
const contains = (hay, n) => {
  for (let i = 0; i + n.length <= hay.length; i++) if (n.every((w, j) => hay[i + j] === w)) return true;
  return false;
};
/** 3 exact, 2 alias, 1 close, 0 no match. */
function score(name, def) {
  const have = words(name);
  if (!have.length) return 0;
  const own = words(def.name);
  if (same(have, own)) return 3;
  const al = (def.aliases || []).map(words);
  if (al.some((a) => same(have, a))) return 2;
  if ([own, ...al].some((n) => n.length >= 2 && contains(have, n))) return 1;
  return 0;
}
const matches = (have, want) => score(have, typeof want === 'string' ? { name: want } : want) > 0;
const HOW = { 3: 'exact', 2: 'alias', 1: 'close' };
const isVoice = (c) => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice;
const bits = (list) => Object.fromEntries(list.map((f) => [Object.keys(P).find((k) => P[k] === f), true]));
const nulls = (list) => Object.fromEntries(list.map((f) => [Object.keys(P).find((k) => P[k] === f), null]));

/** Hidden from members by its own permissions (the saved ones if maintenance is what hides it now). */
function wasPrivate(guild, ch) {
  const snap = (isArchive(ch.parentId) || waiting().has(ch.id)) && S.json('snapshot', {})[ch.id]?.overwrites;
  const all = guild.roles.everyone.id;
  const has = (id, k) => Boolean(BigInt((snap ? snap.find((o) => o.id === id)?.[k] : ch.permissionOverwrites.cache.get(id)?.[k].bitfield) || 0) & P.ViewChannel);
  if (gateRole() && has(gateRole(), 'allow')) return false; // only hidden from people who haven't verified
  return has(all, 'deny');
}

/** Which existing channel each layout entry gets. Pure, changes nothing. */
function plan(guild) {
  const archives = new Set(S.json('archives', []));
  const pool = [...guild.channels.cache.values()].filter((c) => !c.isThread?.() && c.id !== S.get('channel') && !archives.has(c.id));
  const entries = [];
  for (const cat of LAYOUT.categories) {
    entries.push({ kind: 'cat', cat, def: cat });
    for (const c of cat.channels) if (!c.gate || gateRole()) entries.push({ kind: 'ch', cat, def: c });
  }
  const fits = (e, c) => (e.kind === 'cat' ? c.type === ChannelType.GuildCategory
    : c.type !== ChannelType.GuildCategory && (e.def.voice ? isVoice(c) : !isVoice(c)));
  const used = new Set();
  const savedId = ({ def }) => (def.gate ? setting.get('verify.channel')
    : (def.setup && guildCfg.get(def.setup)) || ((def.panel || def.link) && setting.get(`panelch.${def.panel || def.link}`)));
  for (const e of entries) {
    const id = savedId(e);
    const hit = id && pool.find((c) => c.id === id && !used.has(c.id) && fits(e, c));
    if (!hit) continue;
    // A panel can have been posted anywhere. Never let that open a private channel, or take one that is plainly another entry's.
    if (!e.cat.private && !e.def.gate && wasPrivate(guild, hit)) continue;
    if (!e.def.gate && !score(hit.name, e.def) && entries.some((x) => x !== e && fits(x, hit) && score(hit.name, x.def) >= 2)) continue;
    used.add(hit.id);
    e.match = hit;
    e.how = score(hit.name, e.def) === 3 ? 'exact' : 'saved';
    e.archived = archives.has(hit.parentId);
  }
  for (const level of [3, 2, 1]) {
    for (const e of entries) {
      if (e.match || e.def.gate) continue; // the verify channel is only ever the bot's own
      const hit = pool.filter((c) => !used.has(c.id) && fits(e, c) && score(c.name, e.def) === level)
        .sort((a, b) => archives.has(a.parentId) - archives.has(b.parentId) || (a.rawPosition ?? 0) - (b.rawPosition ?? 0))[0];
      if (hit) {
        used.add(hit.id);
        e.match = hit;
        e.how = HOW[level];
        e.archived = archives.has(hit.parentId);
      }
    }
  }
  const ticketCats = new Set(['tickets', 'supplierTickets'].flatMap((k) => [entries.find((e) => e.kind === 'cat' && e.def.setup === k)?.match?.id, guildCfg.get(k)]).filter(Boolean));
  const extra = pool.filter((c) => !used.has(c.id) && c.type !== ChannelType.GuildCategory && !archives.has(c.parentId) && !ticketCats.has(c.parentId));
  return { entries, extra };
}

/** Sets only the overwrites the bot manages on a channel or category. */
async function applyManaged(guild, target, cat, ch, staff) {
  const everyone = guild.roles.everyone.id;
  await target.permissionOverwrites.edit(guild.client.user.id, bits(botAllow), { reason: REASON });
  if (cat.private) {
    await target.permissionOverwrites.edit(everyone, { ViewChannel: false }, { reason: REASON });
    if (staff) await target.permissionOverwrites.edit(staff, bits([P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks]), { reason: REASON });
    return;
  }
  const role = gateRole();
  const locked = role && !ch?.open && !ch?.gate && !blocksRole(target);
  if (locked) rememberOpen(target.id, ch && !ch.chat ? true : null);
  if (!ch) {
    // public category: clear anything that hides it from members
    if (locked) await target.permissionOverwrites.edit(role, { ViewChannel: true }, { reason: REASON });
    await target.permissionOverwrites.edit(everyone, { ViewChannel: locked ? false : null }, { reason: REASON });
    return;
  }
  if (ch.chat) {
    // members can talk here: undo any read-only deny the bot set before
    await target.permissionOverwrites.edit(everyone, { ...(locked ? {} : { ViewChannel: null }), ...nulls(noTalk) }, { reason: REASON });
  } else {
    await target.permissionOverwrites.edit(everyone, { ...(locked ? {} : { ViewChannel: true }), ReadMessageHistory: true, ...Object.fromEntries(Object.keys(bits(noTalk)).map((k) => [k, false])) }, { reason: REASON });
    if (staff) await target.permissionOverwrites.edit(staff, { SendMessages: true }, { reason: REASON });
  }
  // After the typing rules, so members never see a read-only channel they can type in. The role comes before the hiding,
  // so a failure in between never leaves verified members without the channel.
  if (locked) {
    await target.permissionOverwrites.edit(role, { ViewChannel: true }, { reason: REASON });
    await target.permissionOverwrites.edit(everyone, { ViewChannel: false }, { reason: REASON });
  } else if (role && ch.gate) await target.permissionOverwrites.edit(role, { ViewChannel: false }, { reason: REASON });
}

/** Puts back the permissions an archived channel had before /maintenance on. hidden: keep members out whatever they were. */
async function restoreSnapshot(ch, hidden = false) {
  const snap = S.json('snapshot', {})[ch.id];
  if (!snap?.overwrites) return;
  const all = ch.guild.roles.everyone.id;
  const list = snap.overwrites.filter((o) => o.type !== 0 || ch.guild.roles.cache.has(o.id)) // a role deleted since can't be set
    .map((o) => ({ id: o.id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) }));
  if (hidden) {
    const e = list.find((o) => o.id === all) || list[list.push({ id: all, type: 0, allow: 0n, deny: 0n }) - 1];
    e.allow &= ~P.ViewChannel;
    e.deny |= P.ViewChannel;
    const v = list.find((o) => o.id === gateRole());
    if (v) v.allow &= ~P.ViewChannel;
  }
  await ch.permissionOverwrites.set(list, REASON);
}

/** Someone lost access to a channel while it was archived: don't give it back when maintenance ends. */
function forgetMember(chId, uid) {
  const all = S.json('snapshot', {});
  if (!all[chId]?.overwrites?.some((o) => o.id === uid)) return;
  all[chId].overwrites = all[chId].overwrites.filter((o) => o.id !== uid);
  S.setJson('snapshot', all);
}

/** The shop panel message already in a channel, so the live stock refresh edits it. */
async function findShopPanel(ch, botId) {
  const recent = await ch.messages.fetch({ limit: 30 }).catch(() => null);
  return recent && [...recent.values()].find((m) => m.author.id === botId && JSON.stringify(m.components).includes('shop:pick'));
}

/** hide: members see nothing change until everything has worked, then it all opens (for /maintenance off). */
async function sync(guild, { postPanels = true, preview = false, hide = false } = {}, progress = async () => {}) {
  const { PANELS } = require('../commands');
  await guild.channels.fetch();
  const staff = guildCfg.get('staffRole');
  const { entries, extra } = plan(guild);
  const r = { moved: 0, created: 0, fixed: 0, panels: 0, failed: [], extra: extra.map((c) => `#${c.name}`), matched: [], made: [] };
  for (const e of entries) {
    const label = e.kind === 'cat' ? `category ${e.def.name}` : `#${e.def.name}`;
    if (e.match) r.matched.push({ label, got: e.kind === 'cat' ? e.match.name : `#${e.match.name}`, how: e.how, archived: e.archived });
    else r.made.push(label);
  }
  if (preview) return r;

  const opens = []; // [name, fn]: what makes each channel visible again
  const catOpens = []; // last: Discord also applies a category edit to channels in it with the same permissions
  const open = async (label, fn, list = opens) => (hide ? list.push([label, fn]) : fn());
  const panelChannels = [];
  let catPos = 0;
  let parent = null;
  let pos = 0;
  let n = 0;
  for (const e of entries) {
    try {
      if (e.kind === 'cat') {
        parent = e.match;
        pos = 0;
        if (!parent) {
          parent = await guild.channels.create({ name: e.def.name, type: ChannelType.GuildCategory, permissionOverwrites: categoryOverwrites(guild, e.cat, staff), reason: REASON });
          r.created++;
          if (gateRole() && !e.cat.private) rememberOpen(parent.id, null);
        } else {
          const cat = parent;
          await open(`category ${e.def.name}`, () => applyManaged(guild, cat, e.cat, null, staff), catOpens);
        }
        await parent.setPosition(catPos++, { reason: REASON }).catch(() => {});
        if (e.def.setup) guildCfg.set(e.def.setup, parent.id);
        continue;
      }
      if (!parent) throw new Error(`its category ${e.cat.name} could not be set up`);
      const c = e.def;
      let ch = e.match;
      if (!ch) {
        ch = await guild.channels.create({ name: c.name, type: c.voice ? ChannelType.GuildVoice : ChannelType.GuildText, parent: parent.id, permissionOverwrites: hide ? categoryOverwrites(guild, { private: true }, staff) : channelOverwrites(guild, e.cat, c, staff), reason: REASON });
        r.created++;
        if (c.gate) setting.set('verify.channel', ch.id);
        if (gateRole() && !e.cat.private && !c.open && !c.gate) rememberOpen(ch.id, c.chat ? null : true);
        if (hide) opens.push([`#${c.name}`, () => ch.permissionOverwrites.set(channelOverwrites(guild, e.cat, c, staff), REASON)]);
      } else {
        const back = e.archived || waiting().has(ch.id);
        if (back) setWaiting(ch.id, true);
        if (ch.parentId !== parent.id) {
          await ch.setParent(parent.id, { lockPermissions: false, reason: REASON });
          r.moved++;
        }
        const target = ch;
        await open(`#${c.name}`, async () => {
          if (back) await restoreSnapshot(target, true);
          await applyManaged(guild, target, e.cat, c, staff);
          setWaiting(target.id, false);
          r.fixed++;
        });
      }
      await ch.setPosition(pos++, { reason: REASON }).catch(() => {});
      if (c.setup) guildCfg.set(c.setup, ch.id);
      if (c.link) setting.set(`panelch.${c.link}`, ch.id);
      if (c.panel) panelChannels.push([c.panel, ch]);
    } catch (err) {
      r.failed.push(`${e.kind === 'cat' ? 'category ' : '#'}${e.def.name}: ${err.message}`);
      if (e.kind === 'cat') parent = null;
    }
    if (e.kind === 'ch') await progress(`Sorting channels (${++n})`);
  }
  for (const [k, ch] of panelChannels) setting.set(`panelch.${k}`, ch.id);
  for (const [k, ch] of panelChannels) {
    if (k !== 'shop' || !ch.isTextBased?.()) continue;
    const msg = await findShopPanel(ch, guild.client.user.id);
    if (msg) setting.set('panel.shop', `${ch.id}:${msg.id}`);
  }
  if (postPanels) {
    panelChannels.sort(([a], [b]) => (a === 'welcome') - (b === 'welcome'));
    for (const [k, ch] of panelChannels) {
      if (!PANELS[k] || !ch.isTextBased?.()) continue;
      const recent = await ch.messages.fetch({ limit: 30 }).catch(() => null);
      if (!recent) { r.failed.push(`panel ${k}: couldn't read #${ch.name} to see if it's already there`); continue; }
      if (recent.some((m) => m.author.id === guild.client.user.id)) continue; // already has a bot panel
      try {
        const card = PANELS[k]();
        const msg = await ch.send(card.payload());
        const parts = [msg];
        try {
          for (const more of card.followUps || []) parts.push(await ch.send(more.payload()));
        } catch (err) {
          for (const p of parts) await p.delete().catch(() => {}); // half a panel would count as posted next time
          throw err;
        }
        if (k === 'shop') setting.set('panel.shop', `${ch.id}:${msg.id}`);
        require('./panels').rememberService(k, ch.id, msg.id);
        r.panels++;
      } catch (err) {
        r.failed.push(`panel ${k}: ${err.message}`);
      }
    }
  }
  if (r.failed.length) return r;
  n = 0;
  for (const [label, fn] of opens) {
    try { await fn(); } catch (err) { r.failed.push(`${label}: ${err.message}`); }
    await progress(`Showing channels again (${++n}/${opens.length})`);
  }
  if (r.failed.length) return r;
  for (const [label, fn] of catOpens) {
    try { await fn(); } catch (err) { r.failed.push(`${label}: ${err.message}`); }
  }
  return r;
}

const layoutDef = new SlashCommandBuilder().setName('layout').setDescription('Admin: tidy the server to match layout.json')
  .setDefaultMemberPermissions(P.Administrator)
  .addSubcommand((s) => s.setName('sync').setDescription('Use your existing channels: right categories, right permissions. Deletes nothing')
    .addBooleanOption((o) => o.setName('preview').setDescription('Only show which channel it would use for each one, change nothing'))
    .addBooleanOption((o) => o.setName('post_panels').setDescription('Post panels in channels that have none (default yes)')));

const cut = (list, max = 30) => `${list.slice(0, max).join('\n')}${list.length > max ? `\n- and ${list.length - max} more` : ''}`;
function syncReport(r, preview) {
  const special = r.matched.filter((m) => m.how !== 'exact' || m.archived);
  const exact = r.matched.length - special.length;
  const out = [preview ? '### Preview, nothing changed yet' : '### Layout synced'];
  out.push(`Using **${r.matched.length}** of your channels (${exact} with the exact name).`);
  if (special.length) out.push(`**Matched by a different name:**\n${cut(special.map((m) => `- ${m.label} → ${m.got} (${m.how}${m.archived ? ', from the archive' : ''})`))}`);
  out.push(r.made.length ? `**${preview ? 'Would create' : 'Created'} (no match found):**\n${cut(r.made.map((x) => `- ${x}`))}` : 'Nothing needs creating.');
  if (!preview) out.push(`Moved **${r.moved}**, fixed permissions on **${r.fixed}**, posted **${r.panels}** missing panels. Nothing was deleted or renamed.`);
  if (r.extra.length) out.push(`**Not in layout.json, left alone:** ${r.extra.slice(0, 25).join(', ')}${r.extra.length > 25 ? ` and ${r.extra.length - 25} more` : ''}`);
  if (preview) out.push('-# Wrong pick? Rename that channel or add its name to `aliases` in layout.json, then preview again. Run `/layout sync` without preview to apply.');
  else out.push('-# Anything still pointing at the wrong place can be set by hand with `/setup channels`. Check with `/setup show`.');
  return `${out.join('\n\n')}${failList(r.failed)}`.slice(0, 3900);
}

async function layoutCommand(interaction) {
  const g = interaction.guild;
  if (!interaction.member?.permissions?.has(P.Administrator)) return interaction.reply(note('Only admins can use this.'));
  const preview = interaction.options.getBoolean('preview') ?? false;
  if (!preview) {
    const missing = missingBotPerms(g);
    if (missing.length) return interaction.reply(note(`The bot needs **${missing.join('** and **')}** first. Giving its role Administrator is simplest for this.`));
    if (!guildCfg.get('staffRole')) return interaction.reply(note('Set the staff role first with `/setup channels`, so private channels let staff in.'));
    if ((S.get('state') || 'off') === 'on') return interaction.reply(note('Maintenance mode is on. Use `/maintenance off` instead, it brings the channels back in the same layout.'));
  }
  await interaction.deferReply({ flags: 64 });
  const show = (s) => interaction.editReply(asEdit(new Card().text(s).payload())).catch(() => {});
  const r = await sync(g, { preview, postPanels: interaction.options.getBoolean('post_panels') ?? true }, show);
  return show(syncReport(r, preview));
}

// ---------- command ----------
const failList = (f) => (f.length ? `\n\n**Could not do ${f.length}:**\n${f.slice(0, 15).map((x) => `- ${x}`).join('\n')}${f.length > 15 ? `\n- and ${f.length - 15} more` : ''}` : '');

async function command(interaction) {
  const g = interaction.guild;
  if (!interaction.member?.permissions?.has(P.Administrator)) return interaction.reply(note('Only admins can use this.'));
  const sub = interaction.options.getSubcommand();
  const state = S.get('state') || 'off';

  if (sub === 'status') {
    await g.channels.fetch();
    const arcs = S.json('archives', []);
    const inArchive = g.channels.cache.filter((c) => arcs.includes(c.parentId)).size;
    if (ansi.enabled()) {
      const rows = [
        `Maintenance: ${state === 'off' ? ansi.green('off') : ansi.yellow('on')}`,
        `Archived:    ${inArchive} channels in ${arcs.length} hidden categor${arcs.length === 1 ? 'y' : 'ies'}`,
        state === 'on' ? `Unarchived:  ${ansi.yellow(String(toArchive(g).length))}` : null,
      ];
      return interaction.reply(new Card().color(state === 'off' ? ansi.NEON.green : ansi.NEON.yellow).text([
        '### Maintenance mode',
        S.get('channel') ? `Maintenance channel: <#${S.get('channel')}>` : '',
        ansi.block(rows),
      ].filter(Boolean).join('\n')).payload({ ephemeral: true }));
    }
    return interaction.reply(note([
      `### Maintenance mode is **${state}**`,
      S.get('channel') ? `Maintenance channel: <#${S.get('channel')}>` : '',
      `Archived channels: **${inArchive}** in ${arcs.length} hidden categor${arcs.length === 1 ? 'y' : 'ies'}`,
      state === 'on' ? `Still visible, not archived yet: **${toArchive(g).length}**` : '',
    ].filter(Boolean).join('\n')));
  }

  const missing = missingBotPerms(g);
  if (missing.length) return interaction.reply(note(`The bot needs **${missing.join('** and **')}** first. Giving its role Administrator is simplest for this.`));

  if (sub === 'on') {
    await g.channels.fetch();
    const list = toArchive(g);
    if (state === 'on' && !list.length) return interaction.reply(note('Maintenance mode is already on and everything is archived.'));
    const openOrders = db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'pending'").get().n;
    const openTickets = db.prepare("SELECT COUNT(*) n FROM tickets WHERE status = 'open'").get().n;
    const card = new Card().text([
      '### Turn on maintenance mode?',
      `**${list.length}** channels move into a hidden **${LAYOUT.archiveName}** category. Only admins will see them. Nothing gets deleted.`,
      'Everyone else sees one read-only **#' + LAYOUT.maintenanceChannel + '** channel.',
      openOrders || openTickets ? `\n**Heads up:** ${openOrders} unpaid orders and ${openTickets} open tickets will be hidden from buyers too.` : '',
      '-# Big servers take a few minutes because Discord rate limits channel edits.',
    ].filter(Boolean).join('\n')).row(button('maint:go', 'Turn it on', ButtonStyle.Danger), button('maint:cancel', 'Cancel'));
    const msg = await interaction.reply({ ...card.payload({ ephemeral: true }), withResponse: true }).then((r) => r.resource.message);
    const click = await msg.awaitMessageComponent({ componentType: ComponentType.Button, time: 60_000, filter: (i) => i.user.id === interaction.user.id }).catch(() => null);
    if (!click || click.customId === 'maint:cancel') {
      if (click) return click.update(asEdit(new Card().text('Cancelled. Nothing changed.').payload()));
      return interaction.editReply(asEdit(new Card().text('Timed out. Nothing changed.').payload())).catch(() => {});
    }
    await click.update(asEdit(new Card().text('Working on it. Archiving channels...').payload()));
    const show = (s) => click.editReply(asEdit(new Card().text(s).payload())).catch(() => {});
    const r = await enable(g, (done, total) => show(`Archiving channels... ${done}/${total}`));
    const done = `### Maintenance mode is on\nArchived **${r.moved}/${r.total}** channels and hid ${r.categories} old categories. Members now only see ${r.channel}.\nRun \`/maintenance off\` to bring them back.${failList(r.failed)}`;
    // the reply can only be edited for 15 minutes, so long runs get a DM instead
    return click.editReply(asEdit(new Card().text(done).payload())).catch(() => interaction.user.send(new Card().text(done).payload()).catch(() => {}));
  }

  if (sub === 'off') {
    if (state !== 'on') return interaction.reply(note('Maintenance mode is already off.'));
    const staffRole = interaction.options.getRole('staff_role')?.id;
    if (!staffRole && !guildCfg.get('staffRole')) return interaction.reply(note('Add the `staff_role` option so the bot knows who sees tickets and the staff channels.'));
    await interaction.deferReply({ flags: 64 });
    const show = (s) => interaction.editReply(asEdit(new Card().text(s).payload())).catch(() => {});
    const r = await disable(g, { staffRole, supplierRole: interaction.options.getRole('supplier_role')?.id }, show);
    if (!r.done) return show(`### Not finished yet\nMaintenance mode is still on, and members may only see some of the channels. Fix the items below and run \`/maintenance off\` again. It picks up where it stopped.${failList(r.failed)}`);
    return show(`### Maintenance mode is off\nYour channels are back with their messages (moved **${r.moved}**). Made **${r.created}** new ones and posted **${r.panels}** missing panels. Check with \`/setup show\`.${r.left.length ? `\n\n**Still hidden in ${LAYOUT.archiveName}, not in layout.json:** ${r.left.slice(0, 30).join(', ')}${r.left.length > 30 ? ` and ${r.left.length - 30} more` : ''}` : ''}${failList(r.failed)}`.slice(0, 3900));
  }
}

module.exports = { forgetMember, def, command, enable, disable, sync, layoutDef, layoutCommand, _matches: matches, _plan: plan, _score: score, _applyManaged: applyManaged, _blocksRole: blocksRole, _channelOverwrites: channelOverwrites };
