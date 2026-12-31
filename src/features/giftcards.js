// Discord flows for Gift Card Top-Ups:
//   - Buyer picker ("Top up") -> private 15-minute one-time link to capeify.com/topup#<token>
//   - Private owners-only queue card (never shows code) with Start, Show code, Redeemed full/different, Already used, Invalid, Give back
//   - 30-minute escalation to second owner & 60-minute reminder to claiming owner (respecting quiet hours)
//   - "Get help" button for rejected cards opens a support ticket with the reference (never the code)
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, TextDisplayBuilder } = require('discord.js');
const { Card, button, linkButton, note, usdExact, ButtonStyle, asEdit } = require('../ui');
const { db, customers, tickets } = require('../db');
const guild = require('../guild');
const creditConfig = require('../credit/config');
const creditLedger = require('../credit/ledger');
const gc = require('../credit/giftcards');
const fx = require('../credit/fx');

const siteOrigin = () => (process.env.STORE_PUBLIC_URL || process.env.STORE_ORIGIN || 'https://capeify.com').split(',')[0].trim().replace(/\/$/, '');
const fmtMinor = (minor, cur) => `${cur === 'GBP' ? '£' : cur === 'EUR' ? '€' : '$'}${(minor / 100).toFixed(2)}`;
const fmtRate = (micros) => (micros / fx.ONE_MILLION).toFixed(4);
const logCredit = (client, text) => guild.log(client, new Card().text(text).payload(), 'credit');

function ownerList() {
  return [...creditConfig.ownerIds()];
}

// ---------- Buyer top-up picker ----------
function topupPickerCard(uid) {
  if (!creditConfig.canUse(uid, 'giftCards')) {
    return note('Gift card top-ups are currently switched off. You can still pay directly with crypto at checkout.');
  }
  const w = creditLedger.getWallet(uid);
  if (w.frozen) return note('Your Capeify Credit wallet is currently frozen.');
  const lockUntil = gc.badCodeLockUntil(uid);
  if (lockUntil) {
    return note(`Top-ups are temporarily locked after too many invalid codes. Try again <t:${Math.floor(lockUntil / 1000)}:R>.`);
  }
  const enabled = gc.enabledCardTypes();
  if (!enabled.length) return note('No gift card types are switched on right now. You can still pay directly with crypto.');
  const intakeUsed = gc.intakeSinceLastResetCents();
  const intakeCap = Math.round(Number(gc.gcConfig().totalIntakeCapUsd || 200) * 100);
  if (intakeUsed >= intakeCap) {
    return note('Gift card top-ups are temporarily paused while we clear our current gift card balance. You can still pay directly with crypto.');
  }

  const warning = gc.gcConfig().scamWarning || "Only send a gift card you bought yourself. If someone told you to buy one to pay them, it's a scam. Staff will never ask for a code in a DM.";
  const card = new Card()
    .text('### Top up Capeify Credit with a gift card')
    .text(`**Important:** ${warning}`)
    .text('Pick a gift card type below to get a private one-time link on **capeify.com** (valid for 15 minutes). Never paste a gift card code in a Discord channel, ticket, or DM.\n-# Prefer instant checkout? You can always pay directly with crypto.')
    .row(...enabled.slice(0, 5).map((c) => button(`gc:pick:${uid}:${c.id}`, `${c.name} (${c.currency})`, ButtonStyle.Primary)));
  return card.payload({ ephemeral: true });
}

// ---------- Owner queue card (NEVER shows raw code) ----------
function ownerQueueCard(topup, { pingIds = [], info = null } = {}) {
  const cardType = gc.cardTypeById(topup.card_type);
  const cust = info?.cust || customers.get(topup.user_id);
  const pastGc = db.prepare('SELECT COUNT(*) n FROM giftcard_topups WHERE user_id = ? AND id != ?').get(topup.user_id, topup.id).n;
  const pastBad = db.prepare('SELECT COUNT(*) n FROM giftcard_strikes WHERE user_id = ?').get(topup.user_id).n;
  const warnings = [];
  if (pastBad > 0) warnings.push(`${pastBad} past bad-code strike(s)`);
  if (info?.accountAgeDays != null && info.accountAgeDays < 30) warnings.push(`new Discord account (${info.accountAgeDays}d)`);

  const lines = [
    `### Gift card top-up \`${topup.ref}\``,
    `**Buyer:** <@${topup.user_id}> (\`${topup.user_id}\`)`,
    `**Card:** ${cardType?.name || topup.card_type} (${topup.currency}) · ends \`…${topup.code_last4}\``,
    `**Claimed value:** ${fmtMinor(topup.claimed_minor, topup.currency)} -> **${usdExact(topup.credit_cents)}** (rate ${fmtRate(topup.fx_rate_micros)})`,
    `**History:** ${cust.orders || 0} orders (${usdExact(cust.spent_cents || 0)}), ${pastGc} past gift card(s)`,
    `**Status:** ${topup.status}${topup.claimed_by ? ` by <@${topup.claimed_by}>` : ''}`,
  ];
  if (warnings.length) lines.push(`**Warnings:** ${warnings.join(', ')}`);

  const card = new Card().text(lines.join('\n'));
  if (topup.status === 'received') {
    card.row(button(`gc:start:${topup.id}`, 'Start', ButtonStyle.Primary));
  } else if (topup.status === 'claimed') {
    card.row(
      button(`gc:show:${topup.id}`, 'Show code', ButtonStyle.Primary),
      button(`gc:full:${topup.id}`, 'Redeemed (full value)', ButtonStyle.Success),
      button(`gc:diff:${topup.id}`, 'Redeemed (different amount)', ButtonStyle.Secondary),
    ).row(
      button(`gc:used:${topup.id}`, 'Already used', ButtonStyle.Danger),
      button(`gc:inv:${topup.id}`, 'Invalid', ButtonStyle.Danger),
      button(`gc:back:${topup.id}`, 'Give back to queue', ButtonStyle.Secondary),
    );
  }
  const payload = card.payload({ allowedMentions: { users: pingIds } });
  if (pingIds.length) payload.components.unshift(new TextDisplayBuilder().setContent(pingIds.map((id) => `<@${id}>`).join(' ')));
  return payload;
}

async function postToOwnerQueue(client, topup) {
  const owners = ownerList();
  const quiet = gc.isQuietHours();
  const pingIds = !quiet && owners[0] ? [owners[0]] : [];
  const msg = await guild.log(client, ownerQueueCard(topup, { pingIds }), 'actions');
  if (msg) db.prepare('UPDATE giftcard_topups SET staff_msg = ? WHERE id = ?').run(`${msg.channelId}:${msg.id}`, topup.id);
  return msg;
}

async function updateOwnerCard(client, topup) {
  if (!topup?.staff_msg) return;
  const [chId, msgId] = topup.staff_msg.split(':');
  const ch = await client.channels.fetch(chId).catch(() => null);
  const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
  if (msg) await msg.edit({ ...asEdit(ownerQueueCard(topup)), attachments: [] }).catch(() => {});
}

// ---------- Periodic 30-min escalation & 60-min claim reminder ----------
async function checkQueueTimers(client) {
  const owners = ownerList();
  const quiet = gc.isQuietHours();
  const t = Date.now();
  const escMs = Number(gc.gcConfig().escalateOwner2Minutes || 30) * 60000;
  const remMs = Number(gc.gcConfig().claimRemindMinutes || 60) * 60000;

  if (!quiet && owners.length >= 2) {
    const waiting = db.prepare(`SELECT * FROM giftcard_topups WHERE status = 'received' AND escalated_at IS NULL AND created_at <= ?`).all(t - escMs);
    for (const row of waiting) {
      db.prepare('UPDATE giftcard_topups SET escalated_at = ? WHERE id = ?').run(t, row.id);
      await guild.log(client, new Card().text(`<@${owners[1]}> Gift card top-up \`${row.ref}\` (${fmtMinor(row.claimed_minor, row.currency)}) has been waiting over 30 minutes without being started.`).payload({ allowedMentions: { users: [owners[1]] } }), 'actions').catch(() => {});
    }
  }

  if (!quiet) {
    const staleClaimed = db.prepare(`SELECT * FROM giftcard_topups WHERE status = 'claimed' AND reminded_at IS NULL AND claimed_at <= ?`).all(t - remMs);
    for (const row of staleClaimed) {
      db.prepare('UPDATE giftcard_topups SET reminded_at = ? WHERE id = ?').run(t, row.id);
      // Remind the claiming owner ONLY — never auto-release because it may already be redeemed!
      await guild.log(client, new Card().text(`<@${row.claimed_by}> Reminder: you claimed gift card \`${row.ref}\` over 60 minutes ago and haven't recorded the result yet.`).payload({ allowedMentions: { users: [row.claimed_by] } }), 'actions').catch(() => {});
    }
  }
}

// ---------- Interaction router (gc:*) ----------
async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;
  const parts = id.split(':');
  const [, action] = parts;

  if (action === 'open') {
    const targetUid = parts[2];
    if (targetUid && targetUid !== uid) return interaction.reply(note('That button belongs to someone else.'));
    return interaction.reply(topupPickerCard(uid));
  }

  if (action === 'pick') {
    const owner = parts[2];
    const cardId = parts[3];
    if (owner !== uid) return interaction.reply(note('That button belongs to someone else.'));
    const sess = gc.createSession(uid, cardId);
    if (!sess.ok) return interaction.reply(note(`Could not start top-up (${sess.error}).`));
    const url = `${siteOrigin()}/topup#${sess.token}`;
    const card = new Card()
      .text(`### ${sess.card.name} top-up link`)
      .text([
        `Open your private one-time top-up page below. It is tied to your Discord account and expires <t:${Math.floor(sess.expiresAt / 1000)}:R>.`,
        `-# ${sess.card.whereToBuy || ''}`,
        '**Never share this link or paste a gift card code in Discord.**',
      ].join('\n'))
      .row(linkButton(url, `Open ${sess.card.name} top-up page`));
    return interaction.update(asEdit(card.payload()));
  }

  if (action === 'help') {
    const ref = parts[2];
    const row = gc.getTopupByRef(ref);
    if (!row || row.user_id !== uid) return interaction.reply(note('That button belongs to someone else.'));
    if (!guild.ready()) return interaction.reply(note('Support tickets are not configured yet.'));
    await interaction.deferReply({ flags: 64 });
    const tid = tickets.add('giftcard_help', uid, { ref: row.ref, card_type: row.card_type });
    const ch = await guild.openTicket(interaction.guild, `gc-help-${row.ref.toLowerCase()}`, [uid]);
    tickets.setChannel(tid, ch.id);
    const role = guild.get('staffRole');
    await ch.send(new Card().text(`### Gift card help — \`${row.ref}\`\n<@${uid}> needs help with rejected gift card top-up \`${row.ref}\` (${row.card_type}, ends \`…${row.code_last4}\`, reason: ${row.reject_reason || 'rejected'}).\n-# Do not paste gift card codes in this channel.`).payload());
    if (role) await ch.send({ content: `<@&${role}>`, allowedMentions: { roles: [role] } });
    return interaction.editReply(asEdit(note(`Opened support ticket <#${ch.id}> with reference \`${row.ref}\`.`)));
  }

  // All remaining gc:* actions are strictly owner-ID only!
  if (!creditConfig.isOwner(uid)) return interaction.reply(note('Only the two Capeify owners can manage gift card top-ups.'));

  const topupId = Number(parts[2]);

  if (action === 'start') {
    const res = gc.claimTopup(topupId, uid);
    if (!res.ok) return interaction.reply(note(`Could not claim: ${res.error} (${res.status || ''})`));
    await updateOwnerCard(interaction.client, res.topup);
    await logCredit(interaction.client, `<@${uid}> claimed gift card top-up \`${res.topup.ref}\`.`);
    return interaction.reply(note(`Claimed \`${res.topup.ref}\`. Press **Show code** on the card to view it privately.`));
  }

  if (action === 'show') {
    const res = gc.showCodeToOwner(topupId, uid);
    if (!res.ok) return interaction.reply(note(`Cannot show code: ${res.error}`));
    await logCredit(interaction.client, `<@${uid}> viewed the code for gift card top-up \`${res.topup.ref}\`.`);
    return interaction.reply(note(`### Code for \`${res.topup.ref}\`\n\`${res.code}\`\n-# Redeem this on your own device, then tap the result on the queue card. This view has been logged.`));
  }

  if (action === 'back') {
    const res = gc.giveBackToQueue(topupId, uid);
    if (!res.ok) return interaction.reply(note(`Cannot release: ${res.error}`));
    await updateOwnerCard(interaction.client, res.topup);
    await logCredit(interaction.client, `<@${uid}> returned gift card top-up \`${res.topup.ref}\` to the queue.`);
    return interaction.reply(note(`Returned \`${res.topup.ref}\` to the queue.`));
  }

  if (action === 'full') {
    const row = gc.getTopup(topupId);
    if (!row || row.status !== 'claimed' || row.claimed_by !== uid) return interaction.reply(note('Only the claiming owner can confirm this card.'));
    const card = new Card()
      .text(`### Confirm gift card credit — \`${row.ref}\``)
      .text([
        `**Redeemed amount:** ${fmtMinor(row.claimed_minor, row.currency)}`,
        `**Locked FX rate:** ${fmtRate(row.fx_rate_micros)}`,
        `**Exact credit to issue:** **${usdExact(row.credit_cents)}** to <@${row.user_id}>`,
      ].join('\n'))
      .row(
        button(`gc:confirm:${row.id}:${row.claimed_minor}`, 'Confirm & Issue Credit', ButtonStyle.Success),
        button(`gc:cancelconf:${row.id}`, 'Cancel', ButtonStyle.Secondary),
      );
    return interaction.reply(card.payload({ ephemeral: true }));
  }

  if (action === 'diff') {
    const row = gc.getTopup(topupId);
    if (!row || row.status !== 'claimed' || row.claimed_by !== uid) return interaction.reply(note('Only the claiming owner can enter a different amount.'));
    return interaction.showModal(
      new ModalBuilder().setCustomId(`gc:diffmodal:${row.id}`).setTitle(`Actual amount for ${row.ref}`.slice(0, 45)).addLabelComponents(
        new LabelBuilder().setLabel(`Actual redeemed amount in ${row.currency} (e.g. 15 or 12.50)`).setTextInputComponent(
          new TextInputBuilder().setCustomId('amount').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12),
        ),
      ),
    );
  }

  if (action === 'diffmodal') {
    const row = gc.getTopup(topupId);
    if (!row || row.status !== 'claimed' || row.claimed_by !== uid) return interaction.reply(note('Only the claiming owner can confirm this card.'));
    const minor = creditConfig.parseStrictCents(interaction.fields.getTextInputValue('amount'));
    if (!minor) return interaction.reply(note('Enter a valid positive amount (up to 2 decimal places).'));
    const cents = fx.convertDownToCents(minor, row.fx_rate_micros);
    const card = new Card()
      .text(`### Confirm gift card credit — \`${row.ref}\``)
      .text([
        `**Actual redeemed amount:** ${fmtMinor(minor, row.currency)}`,
        `**Locked FX rate:** ${fmtRate(row.fx_rate_micros)}`,
        `**Exact credit to issue:** **${usdExact(cents)}** to <@${row.user_id}>`,
      ].join('\n'))
      .row(
        button(`gc:confirm:${row.id}:${minor}`, 'Confirm & Issue Credit', ButtonStyle.Success),
        button(`gc:cancelconf:${row.id}`, 'Cancel', ButtonStyle.Secondary),
      );
    return interaction.reply(card.payload({ ephemeral: true }));
  }

  if (action === 'cancelconf') {
    return interaction.update(asEdit(note('Confirmation cancelled.')));
  }

  if (action === 'confirm') {
    const actualMinor = Number(parts[3]);
    const res = gc.creditTopup({ topupId, ownerId: uid, actualMinor });
    if (!res.ok) return interaction.update(asEdit(note(`Could not issue credit: ${res.error}`)));
    await updateOwnerCard(interaction.client, res.topup);
    await logCredit(interaction.client, `<@${uid}> credited **${usdExact(res.amountCents)}** to <@${res.topup.user_id}> for gift card \`${res.topup.ref}\` (${fmtMinor(actualMinor, res.topup.currency)}).`);
    const u = await interaction.client.users.fetch(res.topup.user_id).catch(() => null);
    if (u) {
      await u.send(new Card().text(`### Gift card credited — \`${res.topup.ref}\`\n**${usdExact(res.amountCents)}** Capeify Credit has been added to your wallet.\nNew available balance: **${usdExact(res.balanceCents)}**\n-# You can spend it right away. Sending gift card credit via \`/pay\` unlocks after 24 hours.`).payload()).catch(() => {});
    }
    return interaction.update(asEdit(note(`Credited **${usdExact(res.amountCents)}** to <@${res.topup.user_id}> for \`${res.topup.ref}\`. Encrypted code deleted.`)));
  }

  if (action === 'used' || action === 'inv') {
    const reason = action === 'used' ? 'already_used' : 'invalid';
    const res = gc.rejectTopup(topupId, uid, reason);
    if (!res.ok) return interaction.reply(note(`Could not reject: ${res.error}`));
    await updateOwnerCard(interaction.client, res.topup);
    await logCredit(interaction.client, `<@${uid}> rejected gift card \`${res.topup.ref}\` from <@${res.topup.user_id}> (${reason}).`);
    const u = await interaction.client.users.fetch(res.topup.user_id).catch(() => null);
    if (u) {
      const msg = reason === 'already_used'
        ? `We checked your gift card top-up \`${res.topup.ref}\`, and the card showed as **already used**. No credit was added.`
        : `We checked your gift card top-up \`${res.topup.ref}\`, and the code showed as **invalid**. No credit was added.`;
      await u.send(new Card().text(`### Gift card update — \`${res.topup.ref}\`\n${msg}\nIf you think this is a mistake, press **Get help** below.`).row(button(`gc:help:${res.topup.ref}`, 'Get help', ButtonStyle.Secondary)).payload()).catch(() => {});
    }
    return interaction.reply(note(`Marked \`${res.topup.ref}\` as **${reason}**. Encrypted code deleted and buyer notified.`));
  }
}

module.exports = {
  topupPickerCard,
  ownerQueueCard,
  postToOwnerQueue,
  updateOwnerCard,
  checkQueueTimers,
  handle,
};
