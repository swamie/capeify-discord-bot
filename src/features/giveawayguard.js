// Keeps alt accounts from winning giveaways. Two rules are checked when someone presses Enter: account age and time in the
// server. Everything else is checked on the whole list right before winners are drawn (src/altcheck.js), and staff see the result.
const { PermissionsBitField } = require('discord.js');
const config = require('../../config.json');
const { db, customers, suppliers } = require('../db');
const { t } = require('../ui');
const guildCfg = require('../guild');
const alts = require('../altcheck');
const tag = require('./tag');

const DEFAULTS = { enabled: true, minAccountDays: 30, minServerHours: 24 };
const rules = () => ({ ...DEFAULTS, ...(config.giveaways?.guard || {}) });
const on = () => rules().enabled === true;
const HOUR = 3600000;
const YOUNG = 90 * alts.DAY;
const WHOLE_GROUP_OUT = 3; // from this many linked accounts on, all of them are out. Of two, which can be friends, one still counts

db.exec(`CREATE TABLE IF NOT EXISTS giveaway_members (
  user_id TEXT PRIMARY KEY, rule TEXT NOT NULL CHECK (rule IN ('allow', 'block')), set_by TEXT NOT NULL, set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS giveaway_out (giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (giveaway_id, user_id))`);
const ruleFor = (userId) => db.prepare('SELECT rule FROM giveaway_members WHERE user_id = ?').get(userId)?.rule || null;
function setRule(userId, rule, by) {
  if (rule === 'clear') db.prepare('DELETE FROM giveaway_members WHERE user_id = ?').run(userId);
  else db.prepare('INSERT OR REPLACE INTO giveaway_members (user_id, rule, set_by, set_at) VALUES (?, ?, ?, ?)').run(userId, rule, by, Date.now());
}
/** Keeps who was taken out as an alt at the draw, so a reroll can't pick them after the accounts they were linked to left. */
const saveOut = (giveawayId, out) => { for (const [id, why] of out) if (['alts', 'second', 'spam'].includes(why)) db.prepare('INSERT OR IGNORE INTO giveaway_out (giveaway_id, user_id, reason) VALUES (?, ?, ?)').run(giveawayId, id, why); };
const savedOut = (giveawayId) => db.prepare('SELECT user_id, reason FROM giveaway_out WHERE giveaway_id = ?').all(giveawayId);

/** Bought something, sells here, or staff vouch for them. Account checks don't apply to them. */
const known = (userId) => ruleFor(userId) === 'allow' || (customers.get(userId)?.orders || 0) > 0 || suppliers.get(userId)?.status === 'approved';

/** Why this person can't enter right now, as a text for them, or null. */
function refusal(interaction, g) {
  if (!on()) return null;
  const { id } = interaction.user;
  if (ruleFor(id) === 'block') return t('giveaway.blocked');
  const m = interaction.member;
  if (known(id) || m?.premiumSinceTimestamp || m?.premium_since || guildCfg.isStaff(m)) return null;
  const { minAccountDays, minServerHours } = rules();
  const oldEnough = alts.madeAt(id) + minAccountDays * alts.DAY;
  if (oldEnough > Date.now()) return t('giveaway.too_new', { days: minAccountDays, when: `<t:${Math.ceil(oldEnough / 1000)}:D>` });
  const joined = m?.joinedTimestamp ?? Date.parse(m?.joined_at);
  if (joined + minServerHours * HOUR > g.ends_at) return t('giveaway.joined_late', { hours: minServerHours });
  return null;
}

/**
 * Which invite brought each member in: user id -> { invite, inviter }. Discord shows this on its Members page but doesn't
 * document it for bots, so without an answer the other checks carry on alone: then the result is null.
 */
const TRIES = 4;
const MAX_WAIT_MS = 5000;
async function joinSources(client, guildId) {
  const out = new Map();
  try {
    for (let after; ;) {
      let page;
      for (let i = 0; i < TRIES && !Array.isArray(page?.members); i++) {
        if (page) await new Promise((res) => setTimeout(res, Math.min(MAX_WAIT_MS, (Number(page.retry_after) || 1) * 1000))); // Discord is still preparing the list
        page = await client.rest.post(`/guilds/${guildId}/members-search`, { body: { limit: 1000, sort: 1, ...(after ? { after } : {}) } });
      }
      if (!Array.isArray(page?.members)) throw new Error('no answer yet');
      const list = page.members;
      const before = out.size;
      for (const m of list) out.set(m.member.user.id, { invite: m.source_invite_code, inviter: m.inviter_id });
      if (list.length < 1000 || out.size === before) return out;
      const last = list.at(-1).member;
      after = { guild_joined_at: Date.parse(last.joined_at), user_id: last.user.id };
    }
  } catch (e) {
    console.warn('Giveaway check: could not read which invites members used:', e.message);
    return null;
  }
}

/**
 * Checks every entry of a giveaway against the member list. Returns { ok: [ids that can win], out: Map(id -> reason), groups, about(id), invitesRead }.
 * Reasons: blocked, left, spam, new, late, alts (one of three or more), second (the other of two).
 */
async function review(client, g, entries, list, guildId) {
  const read = await joinSources(client, guildId);
  const sources = read || new Map();
  const whole = { inviteUses: new Map(), invitedBy: new Map() };
  const add = (map, key) => { if (key) map.set(key, (map.get(key) || 0) + 1); };
  for (const s of sources.values()) { add(whole.inviteUses, s.invite); add(whole.invitedBy, s.inviter); }
  const members = new Map(list.filter((m) => m.user && !m.user.bot).map((m) => [m.user.id, m]));
  const person = (id) => {
    const m = members.get(id);
    return { id, made: alts.madeAt(id), joined: Date.parse(m.joined_at), name: m.user.username, ...sources.get(id) };
  };
  const server = client.guilds?.cache.get(guildId);
  const staffRoles = new Set([guildCfg.get('staffRole'), ...[...(server?.roles.cache.values() || [])].filter((r) => r.permissions.has(PermissionsBitField.Flags.Administrator)).map((r) => r.id)]);
  const exempt = (id) => known(id) || id === server?.ownerId || Boolean(members.get(id)?.premium_since) || Boolean(members.get(id)?.roles?.some((r) => staffRoles.has(r)));
  const banned = (id) => ruleFor(id) === 'block' || Boolean((members.get(id)?.user.public_flags || 0) & alts.SPAMMER && !exempt(id));
  const { minAccountDays, minServerHours } = rules();
  const at = Math.min(Date.now(), g.ends_at);
  const out = new Map();
  for (const id of entries) {
    const m = members.get(id);
    if (ruleFor(id) === 'block') out.set(id, 'blocked');
    else if (!m) out.set(id, 'left');
    else if (exempt(id)) continue;
    else if (banned(id)) out.set(id, 'spam');
    else if (alts.madeAt(id) + minAccountDays * alts.DAY > at) out.set(id, 'new');
    else if (Date.parse(m.joined_at) + minServerHours * HOUR > g.ends_at) out.set(id, 'late');
  }
  // Among the entries a pair stands out more; in the whole server a batch shows even if only some of it entered.
  const here = entries.filter((id) => members.has(id));
  const groups = [
    ...alts.groups([...members.keys()].map(person), whole).filter((x) => x.ids.length >= WHOLE_GROUP_OUT || x.ids.some(banned)),
    ...alts.groups(here.map(person), whole),
  ].map((x) => ({ ...x, entered: x.ids.filter((id) => entries.includes(id)) })).filter((x) => x.entered.length);
  const linked = new Map();
  for (const x of groups) {
    for (const id of x.entered) if (!linked.has(id) || linked.get(id).ids.length < x.ids.length) linked.set(id, x);
    if (x.ids.length >= WHOLE_GROUP_OUT) {
      for (const id of x.entered) if (!out.has(id) && !exempt(id)) out.set(id, 'alts');
    } else if (x.ids.some(banned)) {
      for (const id of x.entered) if (!out.has(id) && !exempt(id)) out.set(id, 'second');
    } else {
      const left = x.entered.filter((id) => !out.has(id)).sort((a, b) => exempt(b) - exempt(a) || person(a).joined - person(b).joined);
      for (const id of left.slice(1)) if (!exempt(id)) out.set(id, 'second');
    }
  }
  /** What staff should know about someone before handing over a prize. */
  const about = (id) => {
    const p = person(id);
    const m = members.get(id);
    const signs = [];
    if (Date.now() - p.made < YOUNG) signs.push('account under 90 days old');
    if (p.joined - p.made < alts.DAY) signs.push('joined within a day of making the account');
    if (!m.user.avatar) signs.push('no profile picture');
    const mates = linked.get(id)?.ids.filter((x) => x !== id) || [];
    if (mates.length) signs.push(`looks linked to ${mates.slice(0, 5).map((x) => `<@${x}>`).join(', ')}`);
    const sec = (ms) => Math.floor(ms / 1000);
    return `<@${id}>: account made <t:${sec(p.made)}:R>, joined <t:${sec(p.joined)}:R>${p.inviter ? `, invited by <@${p.inviter}>` : ''}.${signs.length ? ` **Worth a look:** ${signs.join(', ')}.` : ''}`;
  };
  const seen = new Set();
  const shown = groups.sort((a, b) => b.ids.length - a.ids.length).filter((x) => { const fresh = x.entered.some((id) => !seen.has(id)); x.entered.forEach((id) => seen.add(id)); return fresh; });
  for (const { user_id: id, reason } of savedOut(g.id)) if (entries.includes(id) && !out.has(id) && !exempt(id)) out.set(id, reason);
  return { ok: entries.filter((id) => !out.has(id)), out, groups: shown, about, invitesRead: Boolean(read) };
}

const REASONS = { new: 'account too new', late: 'joined the server too late', left: 'left the server', spam: 'marked as a spam account by Discord', blocked: 'blocked by staff', alts: 'part of a group of alt accounts', second: 'second account of a likely pair' };
const SIGNS = { made: 'made in one sitting', made_joined: 'made and joined together', joined: 'joined together with accounts of the same age', invite: 'came in together on one invite', name: 'same name', inviter: 'brought in by one of them' };
const TEXT_MAX = 3000; // a Discord message holds 4000
/** The check in words for staff. noTag: entries that don't wear the tag of a tag-only giveaway. */
function summary(r, entries, noTag = 0) {
  const count = new Map();
  for (const why of r.out.values()) count.set(why, (count.get(why) || 0) + 1);
  const lines = [`**${r.ok.length}** of **${entries}** entries can win.`];
  for (const [why, n] of [...count].sort((a, b) => b[1] - a[1])) lines.push(`- ${n} ${REASONS[why]}`);
  if (noTag) lines.push(`- ${noTag} not wearing the server tag`);
  if (!r.invitesRead) lines.push("Discord didn't say which invites members used, so that part of the check is missing.");
  if (r.groups.length) {
    lines.push('', '**Linked accounts**');
    let shown = 0;
    for (const x of r.groups) {
      if (lines.join('\n').length > TEXT_MAX) break;
      shown++;
      lines.push(`- ${x.entered.slice(0, 8).map((id) => `<@${id}>`).join(' ')}${x.entered.length > 8 ? ` and ${x.entered.length - 8} more` : ''}${x.ids.length > x.entered.length ? ` (${x.ids.length} in the server)` : ''}: ${[...x.why].map((w) => SIGNS[w]).join(', ')}`);
    }
    if (r.groups.length > shown) lines.push(`- and ${r.groups.length - shown} more groups`);
  }
  return lines.join('\n');
}

module.exports = { on, rules, refusal, review, summary, setRule, ruleFor, saveOut };
