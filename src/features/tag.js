const { Routes } = require('discord.js');
const config = require('../../config.json');
const guildCfg = require('../guild');

const bonusEntries = () => Math.max(0, Number(config.giveaways?.tagBonusEntries ?? 1) || 0);

const wearsRaw = (pg, guildId) => !!pg && pg.identity_guild_id === guildId && pg.identity_enabled !== false;
const wearsUser = (user, guildId) => {
  const pg = user?.primaryGuild;
  return !!pg && pg.identityGuildId === guildId && pg.identityEnabled !== false;
};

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

/** Every member as Discord's API gives them, or null if they can't be read. */
async function memberList(client, guildId) {
  try {
    return await members(client, guildId);
  } catch (e) {
    console.warn('Could not read the member list:', e.message);
    return null;
  }
}
const wearersIn = (list, guildId) => new Set(list.filter((m) => wearsRaw(m.user?.primary_guild, guildId)).map((m) => m.user.id));
async function wearers(client, guildId) {
  const list = await memberList(client, guildId);
  return list && wearersIn(list, guildId);
}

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

const cryptoRandom = () => require('node:crypto').randomInt(0, 1_000_000_000) / 1_000_000_000;

function drawWinners(pool, n, weightOf = () => 1, random = cryptoRandom) {
  const left = [...new Set(pool)];
  const winners = [];
  while (left.length && winners.length < n) {
    const total = left.reduce((sum, id) => sum + weightOf(id), 0);
    if (total <= 0) {
      const i = Math.min(left.length - 1, Math.floor(random() * left.length));
      winners.push(left.splice(i, 1)[0]);
      continue;
    }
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

module.exports = { bonusEntries, wearsRaw, wearsUser, wearers, memberList, wearersIn, syncRole, drawWinners };
