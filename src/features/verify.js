// Verification: new members see only #verify and the rules until they press a button that gives them the verified role.
// /setup verify role:@Member turns it on, off:True puts every channel back how it was.
const { ChannelType, PermissionFlagsBits: P, Routes } = require('discord.js');
const { Card, button, note, ButtonStyle, t, asEdit } = require('../ui');
const { setting } = require('../db');
const guildCfg = require('../guild');
const maint = require('./maintenance');

const REASON = 'Member verification';
// A verified role is handed to anyone who presses a button, so it must not carry power.
const POWERS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageMessages', 'ManageWebhooks', 'ManageThreads', 'ManageNicknames', 'KickMembers', 'BanMembers', 'ModerateMembers', 'MentionEveryone', 'ViewAuditLog'];

const channelLink = (key) => (setting.get(`panelch.${key}`) ? `<#${setting.get(`panelch.${key}`)}>` : '#rules');
const panel = () => new Card().banner('verify').text(t('verify.body', { rules: channelLink('rules') }))
  .row(button('verify:go', t('verify.button'), ButtonStyle.Success)).text(t('brand.footer'));

async function handle(interaction) {
  await interaction.deferReply({ flags: 64 });
  const say = (key) => interaction.editReply(asEdit(note(t(key))));
  const role = guildCfg.get('verifiedRole');
  if (!role || !interaction.inGuild()) return say('verify.off');
  try {
    const member = await interaction.guild.members.fetch(interaction.user.id);
    if (member.roles.cache.has(role)) return say('verify.already');
    await member.roles.add(role, 'Pressed Verify');
  } catch (e) {
    console.error('verify role', e.message);
    return say('verify.error');
  }
  return say('verify.done');
}

/** Why this role can't be the verified role, or null. */
function badRole(guild, role) {
  if (role.id === guild.roles.everyone.id) return "Everyone already has that role, so it can't be used to verify.";
  if (role.managed) return 'A bot or Discord itself controls that role, so members can\'t be given it.';
  if (!role.editable) return "That role is above the bot's own role. Move the bot's role higher, then try again.";
  if ([guildCfg.get('staffRole'), guildCfg.get('supplierRole'), guildCfg.get('tagRole')].includes(role.id)) return 'The bot already uses that role for something else.';
  const powers = POWERS.filter((k) => role.permissions.has(P[k], false));
  return powers.length ? `That role has staff powers (${powers.join(', ')}). Anyone could get them by pressing Verify.` : null;
}

const saved = () => JSON.parse(setting.get('verify.saved') || '{}');
/** What a channel's own permissions say about seeing it: true, false or null (not set). */
function view(ch, id) {
  const o = ch.permissionOverwrites.cache.get(id);
  return o?.allow.has(P.ViewChannel) ? true : o?.deny.has(P.ViewChannel) ? false : null;
}
const show = (ch, id, value) => ch.permissionOverwrites.edit(id, { ViewChannel: value }, { reason: REASON });
const isCategory = (c) => c.type === ChannelType.GuildCategory;
const label = (c) => (isCategory(c) ? `category ${c.name}` : `#${c.name}`);

const canSee = (ch, role) => ch.permissionsFor(role).has(P.ViewChannel);

/** The bot's own #verify, never a channel that only shares the name: this one is opened to everyone. */
async function ensureChannel(guild) {
  const { entries } = maint._plan(guild);
  const e = entries.find((x) => x.def.gate);
  const staff = guildCfg.get('staffRole');
  let ch = e.match;
  if (!ch) {
    ch = await guild.channels.create({ name: e.def.name, type: ChannelType.GuildText, position: 0, permissionOverwrites: maint._channelOverwrites(guild, e.cat, e.def, staff), reason: REASON });
    setting.set('verify.channel', ch.id);
  } else await maint._applyManaged(guild, ch, e.cat, e.def, staff);
  const recent = await ch.messages.fetch({ limit: 30 });
  if (!recent.some((m) => m.author.id === guild.client.user.id && JSON.stringify(m.components).includes('verify:go'))) await ch.send(panel().payload());
  // A private channel with a name like the rules channel's stays private.
  const open = entries.filter((x) => x.def.open && x.match).map((x) => x.match)
    .filter((c) => canSee(c, guild.roles.everyone) || view(c, guildCfg.get('verifiedRole')) === true);
  return { ch, open };
}

/** Turns it on, or finishes a run that stopped halfway. The way in is working before anything is hidden. */
async function turnOn(guild, role) {
  await guild.channels.fetch();
  const before = guildCfg.get('verifiedRole');
  guildCfg.set('verifiedRole', role.id);
  let way;
  try {
    way = await ensureChannel(guild);
  } catch (e) {
    guildCfg.set('verifiedRole', before);
    throw e;
  }
  const stay = new Set([way.ch.id, ...way.open.map((c) => c.id)]);
  const all = guild.roles.everyone;
  // Only what members can see today. A private channel must not open up to the verified role.
  const seen = [...guild.channels.cache.values()].filter((c) => !c.isThread?.() && !stay.has(c.id) && canSee(c, all))
    .sort((x, y) => isCategory(y) - isCategory(x));
  const list = seen.filter((c) => !maint._blocksRole(c));
  const keep = saved();
  for (const c of [...list, ...way.open]) keep[c.id] ??= { all: view(c, all.id), role: view(c, role.id) };
  setting.set('verify.saved', JSON.stringify(keep));
  const r = { hidden: 0, failed: [], channel: way.ch, open: way.open, skipped: seen.filter((c) => maint._blocksRole(c)).map(label) };
  for (const c of list) {
    try {
      await show(c, role.id, true); // first, so verified members never lose the channel
      await show(c, all.id, false);
      if (!isCategory(c)) r.hidden++;
    } catch (e) {
      r.failed.push(`${label(c)}: ${e.message}`);
    }
  }
  // A category's new permissions also reach channels that had the same ones, which could have hidden these.
  for (const c of way.open) await show(c, all.id, true).catch((e) => r.failed.push(`${label(c)}: ${e.message}`));
  return r;
}

/** Puts channels back how they were. One that was made private in the meantime stays private. */
async function turnOff(guild) {
  await guild.channels.fetch();
  const role = guildCfg.get('verifiedRole');
  const roleGone = !guild.roles.cache.has(role); // Discord drops its permissions with it, so locked and made private look the same
  const all = guild.roles.everyone.id;
  const keep = saved();
  const list = [...guild.channels.cache.values()].filter((c) => !c.isThread?.()).sort((a, b) => isCategory(b) - isCategory(a));
  const r = { shown: 0, failed: [], roleGone, left: list.filter((c) => !keep[c.id] && view(c, role) === true && view(c, all) === false).map(label) };
  // Decided before the first edit: a category's change can reach the channels in it.
  const todo = list.filter((c) => keep[c.id] && (roleGone || view(c, all) !== false || view(c, role) === true));
  for (const c of todo) {
    const was = keep[c.id];
    try {
      await show(c, all, was.all);
      if (!roleGone) await show(c, role, was.role);
      delete keep[c.id];
      if (!isCategory(c)) r.shown++;
    } catch (e) {
      r.failed.push(`${label(c)}: ${e.message}`);
    }
  }
  const ch = guild.channels.cache.get(setting.get('verify.channel'));
  if (ch && !r.failed.length) await show(ch, all, false).catch((e) => r.failed.push(`${label(ch)}: ${e.message}`));
  setting.set('verify.saved', JSON.stringify(keep));
  if (r.failed.length) return r; // run again: only what's left is tried
  setting.set('verify.saved', null);
  guildCfg.set('verifiedRole', null);
  return r;
}

/** Who doesn't have the role: people, and bots that would need it to see the channels. Null if the member list can't be read. */
async function without(guild, roleId) {
  try {
    const n = { people: 0, bots: [] };
    const admin = (m) => m.roles.some((id) => guild.roles.cache.get(id)?.permissions.has(P.Administrator));
    for (let after = '0'; ;) {
      const page = await guild.client.rest.get(Routes.guildMembers(guild.id), { query: new URLSearchParams({ limit: '1000', after }) });
      for (const m of page) {
        if (m.roles.includes(roleId) || m.user.id === guild.client.user.id) continue;
        if (!m.user.bot) n.people++;
        else if (!admin(m)) n.bots.push(m.user.username);
      }
      if (page.length < 1000) return n;
      after = page[page.length - 1].user.id;
    }
  } catch { return null; }
}

let busy = false;
async function command(interaction) {
  const g = interaction.guild;
  if (!interaction.member?.permissions?.has(P.Administrator)) return interaction.reply(note('Only admins can use this.'));
  const role = interaction.options.getRole('role');
  const off = interaction.options.getBoolean('off') ?? false;
  const now = guildCfg.get('verifiedRole');
  if (!role && !off) return interaction.reply(note(now ? `Verification is **on**. New members get <@&${now}> in <#${setting.get('verify.channel')}>.` : 'Verification is **off**. Turn it on with `/setup verify role:`.'));
  if (role && off) return interaction.reply(note('Pick one: a role to turn it on, or `off:True`.'));
  if (off && !now) return interaction.reply(note('Verification is already off.'));
  if (role && now && now !== role.id) return interaction.reply(note(`It already uses <@&${now}>. Run \`/setup verify off:True\` first, then pick the new role.`));
  if (setting.get('maint.state') === 'on') return interaction.reply(note('Maintenance mode is on. Turn it off first.'));
  const bad = role && badRole(g, role);
  if (bad) return interaction.reply(note(bad));
  if (busy) return interaction.reply(note('Still working on the last one. Give it a minute.'));
  busy = true;
  try {
    await interaction.deferReply({ flags: 64 });
    const say = (s) => interaction.editReply(asEdit(note(s.slice(0, 3900))));
    const problems = (f) => (f.length ? `\n\n**Could not do ${f.length}:**\n${f.slice(0, 15).map((x) => `- ${x}`).join('\n')}\nRun the command again to finish.` : '');
    if (off) {
      const r = await turnOff(g);
      return say(`### Verification is ${r.failed.length ? 'only partly off' : 'off'}\n**${r.shown}** channels are open to everyone again.${r.roleGone ? '\nThe verified role was deleted, so check any channel you made private since.' : ''}${r.left.length ? `\nMade while it was on, so still only for <@&${now}>: ${r.left.slice(0, 20).join(', ')}` : ''}${problems(r.failed)}`);
    }
    let r;
    try {
      r = await turnOn(g, role);
    } catch (e) {
      return say(`Couldn't set up the verify channel, so nothing was hidden: ${e.message}`);
    }
    const n = await without(g, role.id);
    return say(`### Verification is on\nMembers without <@&${role.id}> now only see ${[r.channel, ...r.open].join(' and ')}. **${r.hidden}** channels were hidden from them.${n?.people ? `\n**${n.people}** people don't have the role yet. They need to press Verify.` : ''}${n?.bots.length ? `\nThese bots can't see the hidden channels until you give them the role: ${n.bots.slice(0, 15).join(', ')}` : ''}${r.skipped.length ? `\n**Not hidden**, because a role is blocked from seeing them and would get in: ${r.skipped.slice(0, 15).join(', ')}` : ''}${problems(r.failed)}`);
  } finally { busy = false; }
}

module.exports = { panel, handle, command, turnOn, turnOff, badRole };
