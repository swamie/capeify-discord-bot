const { Card, t } = require('../ui');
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

/** The extra line about held money in the trusted and untrusted notes. Empty when there is no hold. */
const holdNote = (hours) => (hours ? ` ${t('supply.hold_note', { hold: hours })}` : '');

module.exports = { holdNote, notifySupplier };
