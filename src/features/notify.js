// Supplier notices. Anything that touches a supplier's stock or money pings them in their private desk
// channel, so they always know what's going on: listings approved or rejected, sales, payouts,
// reports, strikes, freezes, trust changes, codes pulled because they failed the check.
// Someone with no desk (removed, banned, or the channel is gone) gets a DM instead.
const { Card } = require('../ui');
const { setting, suppliers } = require('../db');

async function notifySupplier(client, uid, text) {
  if (!uid || uid === 'house' || !client) return false;
  const mention = `<@${uid}>`;
  const body = text.includes(mention) ? text : `${mention} ${text}`;
  const card = new Card().text(body);
  const s = suppliers.get(uid);
  const chId = s?.status === 'approved' ? setting.get(`supch.${uid}`) : null;
  const ch = chId && (await client.channels.fetch(chId).catch(() => null));
  if (ch && (await ch.send({ ...card.payload(), allowedMentions: { users: [uid] } }).then(() => true).catch(() => false))) return true;
  const u = await client.users.fetch(uid).catch(() => null);
  return Boolean(u && (await u.send(card.payload()).then(() => true).catch(() => false)));
}

module.exports = { notifySupplier };
