// /maintenance on|off|status
// on:  hides every existing channel in an admin-only "archive" category and shows one read-only maintenance channel.
// off: deletes the maintenance channel, builds the channel layout from layout.json, posts every panel and saves /setup.
// Nothing old is ever deleted. Each channel's old parent and permissions are saved in the database (maint.snapshot).
// Both steps can be re-run safely if they stop halfway (eg the bot restarts).
const { SlashCommandBuilder, ChannelType, PermissionFlagsBits: P, ComponentType } = require('discord.js');
const { Card, button, note, ButtonStyle, asEdit } = require('../ui');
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
  const save = (c) => {
    if (snap[c.id]) return;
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
    await cat.permissionOverwrites.edit(guild.roles.everyone.id, { ViewChannel: false }, { reason: REASON })
      .catch((e) => failed.push(`category ${cat.name}: ${e.message}`));
  }
  await mch.setPosition(0).catch(() => {});
  return { moved, total: list.length, categories: cats.length, failed, channel: mch };
}

// ---------- off ----------
function categoryOverwrites(guild, cat, staffRole) {
  const list = [{ id: guild.client.user.id, allow: botAllow }];
  if (cat.private) {
    list.push({ id: guild.roles.everyone.id, deny: [P.ViewChannel] });
    if (staffRole) list.push({ id: staffRole, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] });
  }
  return list;
}
function channelOverwrites(guild, cat, ch, staffRole) {
  const list = categoryOverwrites(guild, cat, staffRole);
  if (!cat.private && !ch.chat) {
    list.push({ id: guild.roles.everyone.id, allow: [P.ViewChannel, P.ReadMessageHistory], deny: noTalk });
    if (staffRole) list.push({ id: staffRole, allow: [P.SendMessages] });
  }
  return list;
}

async function disable(guild, { staffRole, supplierRole } = {}, progress = async () => {}) {
  const { PANELS } = require('../commands'); // lazy, avoids a require loop
  await guild.channels.fetch();
  const failed = [];
  const built = S.json('built', {});
  const remember = (k, id) => {
    built[k] = id;
    S.setJson('built', built);
  };
  const made = async (k, opts) => {
    const have = await fetchCh(guild, built[k]);
    if (have) return have;
    const ch = await guild.channels.create({ ...opts, reason: REASON });
    remember(k, ch.id);
    return ch;
  };

  if (staffRole) guildCfg.set('staffRole', staffRole);
  if (supplierRole) guildCfg.set('supplierRole', supplierRole);
  const staff = guildCfg.get('staffRole');

  // 1. channels
  const panelChannels = [];
  let n = 0;
  for (const cat of LAYOUT.categories) {
    let parent;
    try {
      parent = await made(`cat:${cat.name}`, { name: cat.name, type: ChannelType.GuildCategory, permissionOverwrites: categoryOverwrites(guild, cat, staff) });
      if (cat.setup) guildCfg.set(cat.setup, parent.id);
    } catch (e) {
      failed.push(`category ${cat.name}: ${e.message}`);
      continue;
    }
    for (const c of cat.channels) {
      try {
        const ch = await made(`ch:${cat.name}/${c.name}`, {
          name: c.name,
          type: c.voice ? ChannelType.GuildVoice : ChannelType.GuildText,
          parent: parent.id,
          permissionOverwrites: channelOverwrites(guild, cat, c, staff),
        });
        if (c.setup) guildCfg.set(c.setup, ch.id);
        if (c.link) setting.set(`panelch.${c.link}`, ch.id);
        if (c.panel) panelChannels.push([c.panel, ch]);
      } catch (e) {
        failed.push(`#${c.name}: ${e.message}`);
      }
      await progress(`Building channels (${++n})`);
    }
  }

  // 2. panels, welcome last so its channel links resolve
  panelChannels.sort(([a], [b]) => (a === 'welcome') - (b === 'welcome'));
  for (const [key, ch] of panelChannels) setting.set(`panelch.${key}`, ch.id);
  for (const [key, ch] of panelChannels) {
    if (built[`post:${key}`] === ch.id) continue;
    if (!PANELS[key]) {
      failed.push(`panel ${key}: no panel with that name`);
      continue;
    }
    try {
      const card = PANELS[key]();
      const msg = await ch.send(card.payload());
      for (const extra of card.followUps || []) await ch.send(extra.payload());
      if (key === 'shop') setting.set('panel.shop', `${ch.id}:${msg.id}`);
      remember(`post:${key}`, ch.id);
    } catch (e) {
      failed.push(`panel ${key}: ${e.message}`);
    }
    await progress(`Posting panels (${key})`);
  }

  // 3. only open the doors once everything is in place; a re-run picks up where this stopped
  if (failed.length) return { panels: panelChannels.length, failed, done: false };

  // 4. drop the maintenance channel, push archive to the bottom
  const mch = await fetchCh(guild, S.get('channel'));
  if (mch) await mch.delete(REASON).catch((e) => failed.push(`maintenance channel: ${e.message}`));
  S.set('channel', null);
  const catCount = guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).size;
  for (const id of S.json('archives', [])) {
    const arc = await fetchCh(guild, id);
    if (arc) await arc.setPosition(catCount - 1).catch(() => {});
  }
  S.set('state', 'off');
  S.setJson('built', {}); // next maintenance cycle treats these as old channels
  return { panels: panelChannels.length, failed, done: true, built: Object.keys(built).filter((k) => !k.startsWith('post:')).length };
}

// ---------- sync: tidy an existing server to match layout.json ----------
// Finds each layout channel by name (emoji or prefixes like "📜・rules" are fine), moves it into its category,
// puts categories and channels in layout order, and fixes the permissions the bot manages (@everyone, staff role,
// the bot). Other role overwrites are left alone. Missing channels and categories are created and missing panels
// posted. Nothing is deleted or renamed. Channels that aren't in layout.json are listed, not touched.
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Exact name, or the same name with a decorative prefix like "📜・" or "┃".
// Words before the name ("old-rules", "staff-chat") do not count.
const matches = (have, want) => {
  const b = key(want);
  if (!b) return false;
  if (key(have) === b) return true;
  const raw = String(have || '').toLowerCase();
  const m = raw.match(/[a-z0-9][a-z0-9-_]*$/);
  return Boolean(m) && !/[a-z0-9]/.test(raw.slice(0, m.index)) && key(m[0]) === b;
};
const bits = (list) => Object.fromEntries(list.map((f) => [Object.keys(P).find((k) => P[k] === f), true]));
const nulls = (list) => Object.fromEntries(list.map((f) => [Object.keys(P).find((k) => P[k] === f), null]));

/** Sets only the overwrites the bot manages on a channel or category. */
async function applyManaged(guild, target, cat, ch, staff) {
  const everyone = guild.roles.everyone.id;
  await target.permissionOverwrites.edit(guild.client.user.id, bits(botAllow), { reason: REASON });
  if (cat.private) {
    await target.permissionOverwrites.edit(everyone, { ViewChannel: false }, { reason: REASON });
    if (staff) await target.permissionOverwrites.edit(staff, bits([P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks]), { reason: REASON });
    return;
  }
  if (!ch) {
    // public category: clear anything that hides it from members
    await target.permissionOverwrites.edit(everyone, { ViewChannel: null }, { reason: REASON });
    return;
  }
  if (ch.chat) {
    // members can talk here: undo any read-only deny the bot set before
    await target.permissionOverwrites.edit(everyone, { ViewChannel: null, ...nulls(noTalk) }, { reason: REASON });
  } else {
    await target.permissionOverwrites.edit(everyone, { ViewChannel: true, ReadMessageHistory: true, ...Object.fromEntries(Object.keys(bits(noTalk)).map((k) => [k, false])) }, { reason: REASON });
    if (staff) await target.permissionOverwrites.edit(staff, { SendMessages: true }, { reason: REASON });
  }
}

async function sync(guild, { postPanels = true } = {}, progress = async () => {}) {
  const { PANELS } = require('../commands');
  await guild.channels.fetch();
  const staff = guildCfg.get('staffRole');
  const archives = new Set(S.json('archives', []));
  const all = () => [...guild.channels.cache.values()].filter((c) => !c.isThread?.() && !archives.has(c.id) && !archives.has(c.parentId) && c.id !== S.get('channel'));
  const used = new Set();
  const find = (want, type) => {
    const list = all().filter((c) => !used.has(c.id) && (type === 'cat' ? c.type === ChannelType.GuildCategory : c.type !== ChannelType.GuildCategory));
    const hit = list.find((c) => key(c.name) === key(want)) || list.find((c) => matches(c.name, want));
    if (hit) used.add(hit.id);
    return hit;
  };
  const r = { moved: 0, created: 0, fixed: 0, panels: 0, failed: [], extra: [] };
  const panelChannels = [];
  let catPos = 0;
  let n = 0;
  for (const cat of LAYOUT.categories) {
    let parent = find(cat.name, 'cat');
    try {
      if (!parent) {
        parent = await guild.channels.create({ name: cat.name, type: ChannelType.GuildCategory, permissionOverwrites: categoryOverwrites(guild, cat, staff), reason: REASON });
        used.add(parent.id);
        r.created++;
      } else {
        await applyManaged(guild, parent, cat, null, staff);
      }
      await parent.setPosition(catPos++, { reason: REASON }).catch(() => {});
      if (cat.setup) guildCfg.set(cat.setup, parent.id);
    } catch (e) {
      r.failed.push(`category ${cat.name}: ${e.message}`);
      continue;
    }
    let pos = 0;
    for (const c of cat.channels) {
      try {
        let ch = find(c.name, 'ch');
        if (!ch) {
          ch = await guild.channels.create({ name: c.name, type: c.voice ? ChannelType.GuildVoice : ChannelType.GuildText, parent: parent.id, permissionOverwrites: channelOverwrites(guild, cat, c, staff), reason: REASON });
          used.add(ch.id);
          r.created++;
        } else {
          if (ch.parentId !== parent.id) {
            await ch.setParent(parent.id, { lockPermissions: false, reason: REASON });
            r.moved++;
          }
          await applyManaged(guild, ch, cat, c, staff);
          r.fixed++;
        }
        await ch.setPosition(pos++, { reason: REASON }).catch(() => {});
        if (c.setup) guildCfg.set(c.setup, ch.id);
        if (c.link) setting.set(`panelch.${c.link}`, ch.id);
        if (c.panel) panelChannels.push([c.panel, ch]);
      } catch (e) {
        r.failed.push(`#${c.name}: ${e.message}`);
      }
      await progress(`Sorting channels (${++n})`);
    }
  }
  for (const [k, ch] of panelChannels) setting.set(`panelch.${k}`, ch.id);
  if (postPanels) {
    panelChannels.sort(([a], [b]) => (a === 'welcome') - (b === 'welcome'));
    for (const [k, ch] of panelChannels) {
      if (!PANELS[k] || !ch.isTextBased?.()) continue;
      const recent = await ch.messages.fetch({ limit: 30 }).catch(() => null);
      if (recent?.some((m) => m.author.id === guild.client.user.id)) continue; // already has a bot panel
      try {
        const card = PANELS[k]();
        const msg = await ch.send(card.payload());
        for (const extra of card.followUps || []) await ch.send(extra.payload());
        if (k === 'shop') setting.set('panel.shop', `${ch.id}:${msg.id}`);
        r.panels++;
      } catch (e) {
        r.failed.push(`panel ${k}: ${e.message}`);
      }
    }
  }
  // Anything left that isn't a layout channel, an archive or a ticket
  const tickets = guildCfg.get('tickets');
  r.extra = all().filter((c) => !used.has(c.id) && c.parentId !== tickets && c.type !== ChannelType.GuildCategory).map((c) => `#${c.name}`);
  return r;
}

const layoutDef = new SlashCommandBuilder().setName('layout').setDescription('Admin: tidy the server to match layout.json')
  .setDefaultMemberPermissions(P.Administrator)
  .addSubcommand((s) => s.setName('sync').setDescription('Put every channel in its category with the right permissions. Deletes nothing')
    .addBooleanOption((o) => o.setName('post_panels').setDescription('Post panels in channels that have none (default yes)')));

async function layoutCommand(interaction) {
  const g = interaction.guild;
  if (!interaction.member?.permissions?.has(P.Administrator)) return interaction.reply(note('Only admins can use this.'));
  const missing = missingBotPerms(g);
  if (missing.length) return interaction.reply(note(`The bot needs **${missing.join('** and **')}** first. Giving its role Administrator is simplest for this.`));
  if (!guildCfg.get('staffRole')) return interaction.reply(note('Set the staff role first with `/setup channels`, so private channels let staff in.'));
  if ((S.get('state') || 'off') === 'on') return interaction.reply(note('Maintenance mode is on. Use `/maintenance off` instead, it builds the layout.'));
  await interaction.deferReply({ flags: 64 });
  const show = (s) => interaction.editReply(asEdit(new Card().text(s).payload())).catch(() => {});
  const r = await sync(g, { postPanels: interaction.options.getBoolean('post_panels') ?? true }, show);
  const extra = r.extra.length ? `\n\n**Not in layout.json (left as they are):** ${r.extra.slice(0, 25).join(', ')}${r.extra.length > 25 ? ` and ${r.extra.length - 25} more` : ''}` : '';
  return show(`### Layout synced\nMoved **${r.moved}** channels into their categories, fixed permissions on **${r.fixed}**, created **${r.created}** missing, posted **${r.panels}** missing panels. Nothing was deleted or renamed.${extra}${failList(r.failed)}`);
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
    const done = `### Maintenance mode is on\nArchived **${r.moved}/${r.total}** channels and hid ${r.categories} old categories. Members now only see ${r.channel}.\nRun \`/maintenance off\` when you're ready for the new layout.${failList(r.failed)}`;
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
    if (!r.done) return show(`### Not finished yet\nMaintenance mode is still on, so members can't see a half-built server. Fix the items below and run \`/maintenance off\` again. It picks up where it stopped.${failList(r.failed)}`);
    return show(`### Maintenance mode is off\nBuilt **${r.built}** channels and categories from \`layout.json\` and posted **${r.panels}** panels. Setup is saved (check with \`/setup show\`). The old channels stay hidden in **${LAYOUT.archiveName}**.${failList(r.failed)}`);
  }
}

module.exports = { def, command, enable, disable, sync, layoutDef, layoutCommand, _matches: matches };
