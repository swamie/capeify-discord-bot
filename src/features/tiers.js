// Cosmetic spend tiers. Roles update by themselves after each order (no #tiers channel any more).
const config = require('../../config.json');
const { Card, button, note, usd, ButtonStyle, t } = require('../ui');
const { customers } = require('../db');

const TIERS = [...config.tiers].sort((a, b) => a.minSpendUsd - b.minSpendUsd);

function tierFor(cents) {
  let cur = null;
  for (const tier of TIERS) if (cents >= tier.minSpendUsd * 100) cur = tier;
  const next = TIERS.find((x) => cents < x.minSpendUsd * 100) || null;
  return { cur, next };
}

async function applyTier(guild, userId) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;
  const { cur } = tierFor(customers.get(userId).spent_cents);
  for (const tier of TIERS) {
    if (!tier.roleId) continue;
    const should = cur && tier.name === cur.name;
    const has = member.roles.cache.has(tier.roleId);
    if (should && !has) await member.roles.add(tier.roleId).catch(() => {});
    if (!should && has) await member.roles.remove(tier.roleId).catch(() => {});
  }
}

/** Gives a buyer the customer role. Runs after each purchase; the hourly catch-up only tries buyers who never got it. */
async function giveCustomerRole(client, userId) {
  const role = config.shop.customerRoleId;
  if (!role || String(userId).startsWith('web:')) return false; // a website buyer has no Discord account
  const gid = process.env.GUILD_ID || client.guilds?.cache?.first()?.id;
  const guild = gid && (await client.guilds.fetch(gid).catch(() => null));
  const member = guild && (await guild.members.fetch(userId).catch(() => null));
  if (!member) return false;
  await member.roles.add(role);
  customers.roleGiven(userId);
  return true;
}

/** Buyers from before the role existed here, or whose turn failed. Someone who left the server is tried again. */
async function catchUpCustomerRoles(client) {
  for (const id of customers.withoutRole()) await giveCustomerRole(client, id).catch((e) => console.warn(`Customer role for ${id}:`, e.message));
}

async function handle(interaction) {
  if (interaction.customId !== 'tiers:check') return;
  const c = customers.get(interaction.user.id);
  const { cur, next } = tierFor(c.spent_cents);
  const nextTxt = next ? t('tiers.next', { needed: usd(next.minSpendUsd * 100 - c.spent_cents), name: next.name }) : '';
  return interaction.reply(note(t('tiers.mine', { spent: usd(c.spent_cents), orders: c.orders, tier: cur ? cur.name : t('tiers.none'), next: nextTxt })));
}

module.exports = { applyTier, giveCustomerRole, catchUpCustomerRoles, tierFor, handle };
