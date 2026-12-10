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

async function handle(interaction) {
  if (interaction.customId !== 'tiers:check') return;
  const c = customers.get(interaction.user.id);
  const { cur, next } = tierFor(c.spent_cents);
  const nextTxt = next ? t('tiers.next', { needed: usd(next.minSpendUsd * 100 - c.spent_cents), name: next.name }) : '';
  return interaction.reply(note(t('tiers.mine', { spent: usd(c.spent_cents), orders: c.orders, tier: cur ? cur.name : t('tiers.none'), next: nextTxt })));
}

module.exports = { applyTier, tierFor, handle };
