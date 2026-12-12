// Server tag perks: who wears the Capeify server tag, bonus giveaway entries and the optional tag role.
// The tag role is set with /setup tagrole. Members wearing the tag get it, members who take the tag off lose it.
const { Routes } = require('discord.js');
const config = require('../../config.json');
const guildCfg = require('../guild');

const bonusEntries = () => Math.max(0, Number(config.giveaways?.tagBonusEntries ?? 1) || 0);

/** Raw API primary_guild object: is this person wearing this server's tag? */
const wearsRaw = (pg, guildId) => !!pg && pg.identity_guild_id === guildId && pg.identity_enabled !== false;
/** discord.js User: is this person wearing this server's tag? */
const wearsUser = (user, guildId) => {
  const pg = user?.primaryGuild;
  return !!pg && pg.identityGuildId === guildId && pg.identityEnabled !== false;
};

/** Every member of the server, straight from the API (it includes each person's server tag). */
async function members(client, guildId) {
  const out = [];
  let after = '0';
  for (;;) {
    const page = await client.rest.get(Routes.guildMembers(guildId), { query: new URLSearchParams({ limit: '1000', after }) });
    out.push(...page);
    if (page.length < 1000) return out;
    after = page[page.length - 1].user.id;
  }
}

/** Set of user IDs wearing the server's tag right now, or null if the member list can't be read. */
async function wearers(client, guildId) {
  try {
    const list = await members(client, guildId);
    return new Set(list.filter((m) => wearsRaw(m.user?.primary_guild, guildId)).map((m) => m.user.id));
  } catch (e) {
    console.warn('Server tag: could not read the member list:', e.message);
    return null;
  }
}

/** Gives the tag role to everyone wearing the tag and takes it from everyone who isn't. */
async function syncRole(client) {
  const role = guildCfg.get('tagRole');
  const guildId = process.env.GUILD_ID || client.guilds.cache.first()?.id;
  if (!role || !guildId) return null;
  let list;
  try {
    list = await members(client, guildId);
  } catch (e) {
    console.warn('Server tag role: could not read the member list:', e.message);
    return null;
  }
  const r = { added: 0, removed: 0 };
  for (const m of list) {
    if (!m.user || m.user.bot) continue;
    const wears = wearsRaw(m.user.primary_guild, guildId);
    const has = m.roles.includes(role);
    if (wears === has) continue;
    try {
      const route = Routes.guildMemberRole(guildId, m.user.id, role);
      if (wears) await client.rest.put(route, { reason: 'Wears the server tag' });
      else await client.rest.delete(route, { reason: 'Took the server tag off' });
      r[wears ? 'added' : 'removed']++;
    } catch (e) {
      console.warn(`Server tag role for ${m.user.id}:`, e.message);
    }
  }
  if (r.added || r.removed) console.log(`Server tag role: +${r.added} -${r.removed}`);
  return r;
}

/**
 * Picks up to n different winners from pool. weightOf(id) is how many entries that person has.
 * Pure apart from Math.random.
 */
function drawWinners(pool, n, weightOf = () => 1, random = Math.random) {
  const left = [...new Set(pool)];
  const winners = [];
  while (left.length && winners.length < n) {
    const total = left.reduce((sum, id) => sum + weightOf(id), 0);
    let ticket = random() * total;
    let i = 0;
    for (; i < left.length - 1; i++) {
      ticket -= weightOf(left[i]);
      if (ticket < 0) break;
    }
    winners.push(left.splice(i, 1)[0]);
  }
  return winners;
}

module.exports = { bonusEntries, wearsRaw, wearsUser, wearers, syncRole, drawWinners };
