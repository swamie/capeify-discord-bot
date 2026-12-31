// Capeify Credit commands and interactive flows:
//   /balance, /pay, higher /pay limit applications, /credit (give, remove, freeze, unfreeze, limit, switch, status).
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, MessageFlags } = require('discord.js');
const { Card, button, note, usd, usdExact, ButtonStyle, asEdit } = require('../ui');
const { db, customers, sales } = require('../db');
const guild = require('../guild');
const creditConfig = require('../credit/config');
const creditLedger = require('../credit/ledger');
const fx = require('../credit/fx');

const PENDING_MS = 10 * 60000;
const pendingPay = new Map(); // `${uid}:${nonce}` -> { from, to, amountCents, at }
const pendingGive = new Map(); // `${ownerId}:${nonce}` -> { ownerId, userId, amountCents, reason, at }
const pendingRemove = new Map(); // `${ownerId}:${nonce}` -> { ownerId, userId, amountCents, reason, at }
const pendingAllocate = new Map(); // `${ownerId}:${nonce}` -> { ownerId, userId, originalMinor, currency, displayAmount, rateMicros, usdCents, reason, at }
let seq = 0;

const fmtSigned = (cents) => (cents < 0 ? `-${usdExact(-cents)}` : usdExact(cents));

const stamp = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const logCredit = (client, text) => guild.log(client, new Card().text(text).payload(), 'credit');

function pendingGiftCardsCount(userId) {
  try {
    return db.prepare(`SELECT COUNT(*) n FROM giftcard_topups WHERE user_id = ? AND status IN ('received', 'checking', 'claimed')`).get(userId).n;
  } catch {
    return 0;
  }
}

function historyLine(h) {
  const sign = h.amount_cents >= 0 ? '+' : '-';
  const amt = `${sign}${usdExact(Math.abs(h.amount_cents))}`;
  const label = {
    mint_giftcard: 'Gift card top-up',
    mint_award: 'Award',
    mint_supplier_payout: 'Supplier payout',
    owner_remove: 'Adjustment',
    transfer: h.amount_cents >= 0 ? 'Received gift' : 'Sent gift',
    order_reserve: 'Reserved for order',
    order_capture: 'Order payment',
    order_release: 'Order reservation released',
    order_refund: 'Order refund',
    giveaway_win: 'Giveaway prize',
  }[h.kind] || h.kind;
  return `${amt} · ${label}${h.ref_type === 'order' ? ` (#${h.ref_id})` : ''} · ${stamp(h.created_at)}`;
}

// ---------- /balance ----------
function balanceCard(userId) {
  const w = creditLedger.getWallet(userId);
  const used24 = creditLedger.sentLast24h(userId);
  const limit = creditLedger.effectivePayLimitCents(userId);
  const gcWaiting = pendingGiftCardsCount(userId);
  const history = creditLedger.recentHistory(userId, 10);
  const maxTier = Math.max(...creditConfig.payTierLimitsCents());

  const lines = [
    `**Available:** ${usdExact(w.available_cents)}`,
    `**Reserved:** ${usdExact(w.reserved_cents)}`,
    `**Daily /pay limit:** ${usdExact(Math.max(0, limit - used24))} left of ${usdExact(limit)} (24h rolling)`,
  ];
  if (gcWaiting > 0) lines.push(`**Gift cards being checked:** ${gcWaiting}`);
  if (w.frozen) lines.push(`**Status:** Frozen${w.frozen_reason ? ` (${w.frozen_reason})` : ''}`);
  if (creditConfig.globalFrozen()) lines.push('**Notice:** Capeify Credit is temporarily paused for maintenance.');

  const card = new Card().text('### Your Capeify Credit').text(lines.join('\n')).divider();
  card.text(history.length ? `**Recent activity**\n${history.map(historyLine).join('\n')}` : '**Recent activity**\nNo credit activity yet.');

  const btns = [];
  if (creditConfig.canUse(userId, 'pay') && !w.frozen && limit < maxTier) {
    btns.push(button(`cr:lim:open:${userId}`, 'Apply for a higher limit', ButtonStyle.Secondary));
  }
  if (creditConfig.canUse(userId, 'giftCards') && !w.frozen) {
    btns.push(button(`gc:open:${userId}`, 'Top up', ButtonStyle.Primary));
  }
  if (btns.length) card.row(...btns);
  return card.payload({ ephemeral: true });
}

// ---------- /pay ----------
async function checkPayEligibility(interaction, targetUser, amountCents) {
  const uid = interaction.user.id;
  if (!creditConfig.canUse(uid, 'pay')) return { error: 'Sending Capeify Credit with `/pay` is currently switched off.' };
  if (!amountCents) return { error: 'Enter a valid dollar amount (up to 2 decimal places, e.g. `5` or `12.50`).' };
  if (amountCents < creditConfig.payMinCents()) return { error: `The minimum `/pay` amount is **${usdExact(creditConfig.payMinCents())}**.` };
  if (!targetUser || targetUser.id === uid) return { error: 'You cannot send Capeify Credit to yourself.' };
  if (targetUser.bot) return { error: 'You cannot send Capeify Credit to a bot.' };

  // Check if target is banned in this guild.
  if (interaction.guild?.bans?.fetch) {
    const banned = await interaction.guild.bans.fetch(targetUser.id).catch(() => null);
    if (banned) return { error: 'You cannot send Capeify Credit to a banned user.' };
  }

  // Account age >= 30 days & in server >= 7 days.
  const createdTs = interaction.user.createdTimestamp || 0;
  if (Date.now() - createdTs < creditConfig.payMinAccountAgeMs()) {
    return { error: `Your Discord account must be at least **${creditConfig.settings().payMinAccountAgeDays} days** old to use \`/pay\`.` };
  }
  const joinedTs = interaction.member?.joinedTimestamp || 0;
  if (!joinedTs || Date.now() - joinedTs < creditConfig.payMinServerAgeMs()) {
    return { error: `You must be in this server for at least **${creditConfig.settings().payMinServerAgeDays} days** to use \`/pay\`.` };
  }

  const fromW = creditLedger.getWallet(uid);
  const toW = creditLedger.getWallet(targetUser.id);
  if (fromW.frozen) return { error: 'Your Capeify Credit wallet is frozen.' };
  if (toW.frozen) return { error: 'That user\'s Capeify Credit wallet is frozen.' };
  if (fromW.available_cents < amountCents) {
    return { error: `Not enough available Capeify Credit (**${usdExact(fromW.available_cents)}** available).` };
  }
  const transferable = creditLedger.transferableCents(uid);
  if (transferable < amountCents) {
    return { error: `Credit from a gift card can be spent right away, but cannot be sent to anyone for **${creditConfig.settings().giftCardTransferHoldHours} hours**. Transferable now: **${usdExact(transferable)}**.` };
  }
  const limit = creditLedger.effectivePayLimitCents(uid);
  const used = creditLedger.sentLast24h(uid);
  if (used + amountCents > limit) {
    return {
      error: `That exceeds your 24-hour \`/pay\` limit of **${usdExact(limit)}** (${usdExact(Math.max(0, limit - used))} remaining).`,
      hitLimit: true,
    };
  }
  const cap = creditConfig.maxBalanceCents();
  if (toW.available_cents + toW.reserved_cents + amountCents > cap) {
    return { error: `That transfer would push <@${targetUser.id}> over the **${usdExact(cap)}** balance cap.` };
  }
  return { ok: true };
}

async function handlePayCommand(interaction) {
  const uid = interaction.user.id;
  const target = interaction.options.getUser('user');
  const rawAmt = interaction.options.getString('amount');
  const amountCents = creditConfig.parseStrictCents(rawAmt);
  const chk = await checkPayEligibility(interaction, target, amountCents);
  if (chk.error) {
    const card = new Card().text(chk.error);
    if (chk.hitLimit) card.row(button(`cr:lim:open:${uid}`, 'Apply for a higher limit', ButtonStyle.Primary));
    return interaction.reply(card.payload({ ephemeral: true }));
  }
  const nonce = String(++seq);
  pendingPay.set(`${uid}:${nonce}`, { from: uid, to: target.id, amountCents, at: Date.now() });
  const card = new Card()
    .text('### Confirm Capeify Credit gift')
    .text([
      `**To:** <@${target.id}>`,
      `**Amount:** ${usdExact(amountCents)}`,
      '',
      '**This can\'t be undone.**',
    ].join('\n'))
    .row(
      button(`cr:pay:go:${uid}:${nonce}`, 'Send credit', ButtonStyle.Success),
      button(`cr:pay:no:${uid}:${nonce}`, 'Cancel', ButtonStyle.Secondary),
    );
  return interaction.reply(card.payload({ ephemeral: true }));
}

// ---------- Higher /pay limit application ----------
function limitPickerCard(uid) {
  const current = creditLedger.effectivePayLimitCents(uid);
  const tiers = creditConfig.payTierLimitsCents().filter((c) => c > current);
  if (!tiers.length) return note(`You already have the highest daily \`/pay\` limit (**${usdExact(current)}**).`);
  const open = creditLedger.payLimitRequests.openFor(uid);
  if (open) return note(`You already have an open limit request (#${open.id} for **${usdExact(open.requested_cents)}/day**). Wait for an owner to review it.`);
  const lastNo = creditLedger.payLimitRequests.lastDeclined(uid);
  const cooldown = creditConfig.payLimitDeclineCooldownMs();
  if (lastNo && lastNo.decided_at && Date.now() - lastNo.decided_at < cooldown) {
    return note(`Your last limit request was declined. You can apply again ${stamp(lastNo.decided_at + cooldown)}.`);
  }
  const card = new Card()
    .text('### Apply for a higher /pay limit')
    .text(`Your current 24-hour limit is **${usdExact(current)}**. Pick the daily limit you want to apply for.\n-# Only the daily amount changes; the 24-hour gift card wait and all other checks still apply.`)
    .row(...tiers.map((c) => button(`cr:lim:tier:${uid}:${c}`, `${usd(c)} / day`, ButtonStyle.Primary)));
  return card.payload({ ephemeral: true });
}

function limitReasonModal(uid, cents) {
  return new ModalBuilder()
    .setCustomId(`cr:lim:modal:${uid}:${cents}`)
    .setTitle(`Apply for ${usd(cents)}/day limit`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Why do you need a higher daily /pay limit?')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(400).setRequired(true),
        ),
    );
}

function limitReviewCard(req, info) {
  const owners = [...creditConfig.ownerIds()];
  const text = [
    `### Higher /pay limit request #${req.id}`,
    `**Applicant:** <@${req.user_id}> (\`${req.user_id}\`)`,
    `**Requested limit:** ${usdExact(req.requested_cents)} / day (current: ${usdExact(info.currentLimit)})`,
    `**Reason:** ${req.reason}`,
    '---',
    `**Account age:** ${info.accountAgeDays}d · **In server:** ${info.serverAgeDays}d`,
    `**Orders:** ${info.orders} (${usdExact(info.spentCents)} spent)`,
    `**Credit wallet:** ${usdExact(info.availableCents)} avail, ${usdExact(info.reservedCents)} reserved${info.frozen ? ' (FROZEN)' : ''}`,
    `**Top /pay recipients:** ${info.topRecipients}`,
    `**Past limit requests:** ${info.pastRequests}`,
    `**Reports:** ${info.reports}`,
  ].join('\n');
  const card = new Card().text(text)
    .row(
      button(`cr:lim:ok:${req.id}`, 'Approve', ButtonStyle.Success),
      button(`cr:lim:no:${req.id}`, 'Decline', ButtonStyle.Danger),
    );
  const payload = card.payload({ allowedMentions: { users: owners } });
  if (owners.length) {
    const { TextDisplayBuilder } = require('discord.js');
    payload.components.unshift(new TextDisplayBuilder().setContent(owners.map((id) => `<@${id}>`).join(' ')));
  }
  return payload;
}

// ---------- /credit (owner & staff) ----------
async function handleCreditCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  const uid = interaction.user.id;
  const owner = creditConfig.isOwner(uid);
  const staff = guild.isStaff(interaction.member);

  if (sub === 'freeze') {
    if (!staff && !owner) return interaction.reply(note('Staff only.'));
    const target = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason') || 'Frozen by staff';
    creditLedger.freezeWallet(target.id, uid, reason);
    await logCredit(interaction.client, `<@${uid}> **froze** <@${target.id}>'s Capeify Credit wallet (any elevated /pay limit was reset). Reason: ${reason}`);
    return interaction.reply(note(`Froze <@${target.id}>'s Capeify Credit wallet. Their /pay limit has been reset to normal. Only an owner can unfreeze it.`));
  }

  // Every other /credit subcommand is strictly owner-ID only.
  if (!owner) return interaction.reply(note('Only the two Capeify owners can run this command.'));

  if (sub === 'unfreeze') {
    const target = interaction.options.getUser('user');
    const res = creditLedger.unfreezeWallet(target.id, uid);
    if (!res.ok) return interaction.reply(note('Only the two Capeify owners can unfreeze a wallet.'));
    await logCredit(interaction.client, `<@${uid}> **unfroze** <@${target.id}>'s Capeify Credit wallet.`);
    return interaction.reply(note(`Unfroze <@${target.id}>'s Capeify Credit wallet.`));
  }

  if (sub === 'give') {
    const target = interaction.options.getUser('user');
    const amountCents = creditConfig.parseStrictCents(interaction.options.getString('amount'));
    const reason = interaction.options.getString('reason').trim();
    if (!amountCents) return interaction.reply(note('Enter a valid positive dollar amount (up to 2 decimal places).'));
    const used24 = creditLedger.ownerAwardedLast24h(uid);
    const cap = creditConfig.ownerAwardDailyCapCents();
    if (used24 + amountCents > cap) {
      return interaction.reply(note(`Stopped: that exceeds your **${usdExact(cap)}** daily owner award cap (${usdExact(used24)} used in the last 24 hours).`));
    }
    const nonce = String(++seq);
    pendingGive.set(`${uid}:${nonce}`, { ownerId: uid, userId: target.id, amountCents, reason, at: Date.now() });
    const warn = amountCents > creditConfig.ownerAwardWarnCents()
      ? `\n\n**Warning:** this award is above **${usdExact(creditConfig.ownerAwardWarnCents())}**. Double-check the recipient and amount.`
      : '';
    const card = new Card()
      .text('### Confirm manual credit award')
      .text(`**User:** <@${target.id}>\n**Amount:** ${usdExact(amountCents)}\n**Reason:** ${reason}${warn}`)
      .row(
        button(`cr:give:go:${uid}:${nonce}`, 'Confirm award', ButtonStyle.Success),
        button(`cr:give:no:${uid}:${nonce}`, 'Cancel', ButtonStyle.Secondary),
      );
    return interaction.reply(card.payload({ ephemeral: true }));
  }

  if (sub === 'remove') {
    const target = interaction.options.getUser('user');
    const amountCents = creditConfig.parseStrictCents(interaction.options.getString('amount'));
    const reason = interaction.options.getString('reason').trim();
    if (!amountCents) return interaction.reply(note('Enter a valid positive dollar amount (up to 2 decimal places).'));
    const w = creditLedger.getWallet(target.id);
    if (w.available_cents < amountCents) {
      return interaction.reply(note(`Cannot remove **${usdExact(amountCents)}**: <@${target.id}> only has **${usdExact(w.available_cents)}** available (cannot go below $0.00).`));
    }
    const nonce = String(++seq);
    pendingRemove.set(`${uid}:${nonce}`, { ownerId: uid, userId: target.id, amountCents, reason, at: Date.now() });
    const card = new Card()
      .text('### Confirm credit removal')
      .text(`**User:** <@${target.id}>\n**Remove:** ${usdExact(amountCents)} (current available: ${usdExact(w.available_cents)})\n**Reason:** ${reason}`)
      .row(
        button(`cr:rem:go:${uid}:${nonce}`, 'Confirm removal', ButtonStyle.Danger),
        button(`cr:rem:no:${uid}:${nonce}`, 'Cancel', ButtonStyle.Secondary),
      );
    return interaction.reply(card.payload({ ephemeral: true }));
  }

  if (sub === 'limit') {
    const target = interaction.options.getUser('user');
    const raw = interaction.options.getString('amount');
    let cents = null;
    if (raw && raw.trim() !== '0' && raw.trim().toLowerCase() !== 'default') {
      cents = creditConfig.parseStrictCents(raw);
      if (!cents) return interaction.reply(note('Enter a valid dollar amount, or `0` to reset to the default limit.'));
    }
    creditLedger.setPayLimit(target.id, cents, uid);
    await logCredit(interaction.client, `<@${uid}> set <@${target.id}>'s daily \`/pay\` limit to **${cents ? usdExact(cents) : `default (${usdExact(creditConfig.payDailyLimitCents())})`}**.`);
    return interaction.reply(note(`Updated <@${target.id}>'s daily \`/pay\` limit to **${cents ? usdExact(cents) : `default (${usdExact(creditConfig.payDailyLimitCents())})`}**.`));
  }

  if (sub === 'switch') {
    const name = interaction.options.getString('feature');
    const on = interaction.options.getBoolean('enabled');
    if (name === 'global_freeze') {
      creditConfig.setGlobalFrozen(on, on ? `Frozen by owner ${uid}` : '');
      await logCredit(interaction.client, `<@${uid}> ${on ? '**froze** all Capeify Credit actions' : '**unfroze** Capeify Credit actions'}.`);
      return interaction.reply(note(on ? 'All Capeify Credit actions are now **frozen**. Crypto sales keep working.' : 'Capeify Credit global freeze **lifted**.'));
    }
    creditConfig.setSwitch(name, on);
    await logCredit(interaction.client, `<@${uid}> switched Capeify Credit \`${name}\` **${on ? 'ON' : 'OFF'}**.`);
    return interaction.reply(note(`Capeify Credit switch \`${name}\` is now **${on ? 'ON' : 'OFF'}**.`));
  }

  if (sub === 'status') {
    const s = creditConfig.switchSummary();
    const rec = creditLedger.reconcile();
    const totals = db.prepare('SELECT COALESCE(SUM(available_cents),0) avail, COALESCE(SUM(reserved_cents),0) res FROM credit_wallets').get();
    return interaction.reply(note([
      '### Capeify Credit status',
      `**Switches:** master=${s.master ? 'ON' : 'OFF'}, buying=${s.buying ? 'ON' : 'OFF'}, split=${s.split ? 'ON' : 'OFF'}, pay=${s.pay ? 'ON' : 'OFF'}, conversion=${s.conversion ? 'ON' : 'OFF'}, giftCards=${s.giftCards ? 'ON' : 'OFF'}`,
      `**Global freeze:** ${s.globalFrozen ? `FROZEN (${s.globalFrozenReason})` : 'none'}`,
      `**In circulation:** ${usdExact(totals.avail)} available, ${usdExact(totals.res)} reserved`,
      `**Ledger check:** ${rec.ok ? `OK (${rec.checkedUsers} wallets verified)` : `MISMATCH (${rec.discrepancies.length} issues)`}`,
    ].join('\n')));
  }
}

// ---------- Component & Modal Router (cr:*) ----------
async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;
  const parts = id.split(':');
  const [, area, action] = parts;

  // /pay confirm or cancel
  if (area === 'pay') {
    const owner = parts[3];
    const nonce = parts[4];
    if (uid !== owner) return interaction.reply(note('That button belongs to someone else.'));
    const key = `${owner}:${nonce}`;
    const p = pendingPay.get(key);
    if (action === 'no') {
      pendingPay.delete(key);
      return interaction.update(asEdit(note('Transfer cancelled.')));
    }
    if (!p || Date.now() - p.at > PENDING_MS) {
      pendingPay.delete(key);
      return interaction.update(asEdit(note('That confirmation expired. Run `/pay` again.')));
    }
    pendingPay.delete(key);
    if (!creditConfig.canUse(uid, 'pay')) return interaction.update(asEdit(note('Sending credit with `/pay` is currently switched off.')));
    const res = creditLedger.transfer({ txKey: `pay:${uid}:${nonce}`, fromUserId: p.from, toUserId: p.to, amountCents: p.amountCents });
    if (!res.ok) {
      const msg = res.error === 'daily_limit' ? `Daily \`/pay\` limit reached (${usdExact(res.remainingCents)} remaining).`
        : res.error === 'giftcard_transfer_hold' ? `Gift card credit cannot be sent for 24 hours (${usdExact(res.transferableCents)} transferable now).`
          : res.error === 'recipient_cap' ? `Recipient would exceed the ${usdExact(res.capCents)} balance cap.`
            : `Could not send credit (${res.error}).`;
      const card = new Card().text(msg);
      if (res.error === 'daily_limit') card.row(button(`cr:lim:open:${uid}`, 'Apply for a higher limit', ButtonStyle.Primary));
      return interaction.update(asEdit(card.payload()));
    }
    await interaction.update(asEdit(note(`Sent **${usdExact(p.amountCents)}** Capeify Credit to <@${p.to}>. Your new available balance is **${usdExact(res.fromBalanceCents)}**.`)));
    // DM both receipts; failure does not undo the payment.
    const sender = await interaction.client.users.fetch(p.from).catch(() => null);
    if (sender) await sender.send(new Card().text(`### Capeify Credit receipt\nYou sent **${usdExact(p.amountCents)}** to <@${p.to}>.\nNew balance: **${usdExact(res.fromBalanceCents)}**`).payload()).catch(() => {});
    const recip = await interaction.client.users.fetch(p.to).catch(() => null);
    if (recip) await recip.send(new Card().text(`### Capeify Credit received\n<@${p.from}> sent you **${usdExact(p.amountCents)}** Capeify Credit.\nNew balance: **${usdExact(res.toBalanceCents)}**`).payload()).catch(() => {});
    await logCredit(interaction.client, `<@${p.from}> sent **${usdExact(p.amountCents)}** Capeify Credit to <@${p.to}> via \`/pay\`.`);
    return;
  }

  // /credit give confirm or cancel — re-check owner ID on press!
  if (area === 'give') {
    const ownerId = parts[3];
    const nonce = parts[4];
    if (!creditConfig.isOwner(uid) || uid !== ownerId) return interaction.reply(note('Only the two Capeify owners can confirm this award.'));
    const key = `${ownerId}:${nonce}`;
    const p = pendingGive.get(key);
    if (action === 'no') {
      pendingGive.delete(key);
      return interaction.update(asEdit(note('Award cancelled.')));
    }
    if (!p || Date.now() - p.at > PENDING_MS) {
      pendingGive.delete(key);
      return interaction.update(asEdit(note('That confirmation expired.')));
    }
    pendingGive.delete(key);
    const res = creditLedger.ownerAward({ txKey: `award:${ownerId}:${nonce}`, ownerId: uid, userId: p.userId, amountCents: p.amountCents, reason: p.reason });
    if (!res.ok) return interaction.update(asEdit(note(`Award blocked: ${res.error}`)));
    await interaction.update(asEdit(note(`Awarded **${usdExact(p.amountCents)}** Capeify Credit to <@${p.userId}>. New balance: **${usdExact(res.balanceCents)}**.`)));
    await logCredit(interaction.client, `<@${uid}> awarded **${usdExact(p.amountCents)}** Capeify Credit to <@${p.userId}>. Reason: ${p.reason}`);
    const u = await interaction.client.users.fetch(p.userId).catch(() => null);
    if (u) await u.send(new Card().text(`You received **${usdExact(p.amountCents)}** Capeify Credit.\nReason: ${p.reason}`).payload()).catch(() => {});
    return;
  }

  // /credit remove confirm or cancel — re-check owner ID on press!
  if (area === 'rem') {
    const ownerId = parts[3];
    const nonce = parts[4];
    if (!creditConfig.isOwner(uid) || uid !== ownerId) return interaction.reply(note('Only the two Capeify owners can confirm this removal.'));
    const key = `${ownerId}:${nonce}`;
    const p = pendingRemove.get(key);
    if (action === 'no') {
      pendingRemove.delete(key);
      return interaction.update(asEdit(note('Removal cancelled.')));
    }
    if (!p || Date.now() - p.at > PENDING_MS) {
      pendingRemove.delete(key);
      return interaction.update(asEdit(note('That confirmation expired.')));
    }
    pendingRemove.delete(key);
    const res = creditLedger.ownerRemove({ txKey: `remove:${ownerId}:${nonce}`, ownerId: uid, userId: p.userId, amountCents: p.amountCents, reason: p.reason });
    if (!res.ok) return interaction.update(asEdit(note(`Removal blocked: ${res.error}`)));
    await interaction.update(asEdit(note(`Removed **${usdExact(p.amountCents)}** Capeify Credit from <@${p.userId}>. New balance: **${usdExact(res.balanceCents)}**.`)));
    await logCredit(interaction.client, `<@${uid}> removed **${usdExact(p.amountCents)}** Capeify Credit from <@${p.userId}>. Reason: ${p.reason}`);
    return;
  }

  // /allocate confirm or cancel — re-check owner ID on press!
  if (area === 'alloc') {
    const ownerId = parts[3];
    const nonce = parts[4];
    if (!creditConfig.isOwner(uid) || uid !== ownerId) return interaction.reply(note('Only the two Capeify owners can confirm this allocation.'));
    const key = `${ownerId}:${nonce}`;
    const p = pendingAllocate.get(key);
    if (action === 'no') {
      pendingAllocate.delete(key);
      return interaction.update(asEdit(note('Allocation cancelled.')));
    }
    if (!p || Date.now() - p.at > PENDING_MS) {
      pendingAllocate.delete(key);
      return interaction.update(asEdit(note('That confirmation expired. Run `/allocate` again.')));
    }
    pendingAllocate.delete(key);
    const res = creditLedger.allocateFromProfit({
      txKey: `alloc:${ownerId}:${nonce}`,
      userId: p.userId,
      ownerId: uid,
      originalMinor: p.originalMinor,
      currency: p.currency,
      rateMicros: p.rateMicros,
      usdCents: p.usdCents,
      reason: p.reason,
    });
    if (!res.ok) {
      const msg = res.error === 'balance_cap'
        ? `Allocation blocked: would exceed the **${usdExact(res.capCents)}** balance cap.`
        : `Allocation blocked: ${res.error}`;
      return interaction.update(asEdit(note(msg)));
    }
    const { orders, codes } = sales.stats(0);
    const profitNow = (orders.fees + codes.house) - creditLedger.totalAllocatedCents();
    await interaction.update(asEdit(note([
      `Allocated **${usdExact(p.usdCents)}** Capeify Credit (${p.displayAmount} ${p.currency}) to <@${p.userId}>.`,
      `**Their new balance:** ${usdExact(res.balanceCents)}`,
      `**Capeify main profit left (\`/wallet\`):** ${fmtSigned(profitNow)}`,
    ].join('\n'))));
    await logCredit(
      interaction.client,
      `<@${uid}> **allocated** **${usdExact(p.usdCents)}** Capeify Credit (${p.displayAmount} ${p.currency} @ ${(p.rateMicros / fx.ONE_MILLION).toFixed(4)}) to <@${p.userId}> from main profit. Reason: ${p.reason} · Profit left: **${fmtSigned(profitNow)}**`,
    );
    const u = await interaction.client.users.fetch(p.userId).catch(() => null);
    if (u) {
      await u.send(new Card().text([
        `You received **${usdExact(p.usdCents)}** in Capeify Credit${p.currency !== 'USD' ? ` (converted from ${p.displayAmount} ${p.currency})` : ''}.`,
        `**Available balance:** ${usdExact(res.balanceCents)}`,
        `-# You can spend it right away in the shop. Gift-card-backed credit has a ${creditConfig.settings().giftCardTransferHoldHours}-hour wait before it can be sent with \`/pay\`.`,
      ].join('\n')).payload()).catch(() => {});
    }
    return;
  }

  // Higher /pay limit application & owner review
  if (area === 'lim') {
    if (action === 'open') {
      const targetUid = parts[3];
      if (targetUid && targetUid !== uid) return interaction.reply(note('That button belongs to someone else.'));
      return interaction.reply(limitPickerCard(uid));
    }
    if (action === 'tier') {
      const owner = parts[3];
      const cents = Number(parts[4]);
      if (owner !== uid) return interaction.reply(note('That button belongs to someone else.'));
      if (!creditConfig.payTierLimitsCents().includes(cents)) return interaction.reply(note('Invalid limit tier.'));
      return interaction.showModal(limitReasonModal(uid, cents));
    }
    if (action === 'modal') {
      const owner = parts[3];
      const cents = Number(parts[4]);
      if (owner !== uid) return interaction.reply(note('That modal belongs to someone else.'));
      const reason = interaction.fields.getTextInputValue('reason').trim();
      const created = creditLedger.payLimitRequests.create(uid, cents, reason);
      if (!created.ok) {
        const msg = created.error === 'already_open' ? 'You already have an open limit request.'
          : `You can apply again ${stamp(created.retryAt)}.`;
        return interaction.reply(note(msg));
      }
      const req = created.request;
      const w = creditLedger.getWallet(uid);
      const cust = customers.get(uid);
      const top = creditLedger.topPayRecipients(uid, 5);
      const past = creditLedger.payLimitRequests.historyFor(uid).filter((r) => r.id !== req.id);
      const reps = db.prepare('SELECT COUNT(*) n FROM reports WHERE user_id = ?').get(uid).n;
      const info = {
        currentLimit: creditLedger.effectivePayLimitCents(uid),
        accountAgeDays: Math.floor((Date.now() - (interaction.user.createdTimestamp || Date.now())) / 86400000),
        serverAgeDays: interaction.member?.joinedTimestamp ? Math.floor((Date.now() - interaction.member.joinedTimestamp) / 86400000) : 0,
        orders: cust.orders || 0,
        spentCents: cust.spent_cents || 0,
        availableCents: w.available_cents,
        reservedCents: w.reserved_cents,
        frozen: Boolean(w.frozen),
        topRecipients: top.length ? top.map((t) => `<@${t.recipient_id}> (${usdExact(t.total_cents)})`).join(', ') : 'None',
        pastRequests: past.length ? past.map((r) => `${usd(r.requested_cents)}: ${r.status}`).join(', ') : 'None',
        reports: reps ? `${reps} report(s)` : 'None',
      };
      const msg = await guild.log(interaction.client, limitReviewCard(req, info), 'actions');
      if (msg) creditLedger.payLimitRequests.setMessageLoc(req.id, `${msg.channelId}:${msg.id}`);
      return interaction.reply(note(`Your request for a **${usdExact(cents)}/day** \`/pay\` limit has been sent to the owners. You'll receive a DM with their decision.`));
    }
    if (action === 'ok' || action === 'no') {
      if (!creditConfig.isOwner(uid)) return interaction.reply(note('Only the two Capeify owners can approve or decline `/pay` limit requests.'));
      const reqId = Number(parts[3]);
      const approve = action === 'ok';
      const dec = creditLedger.payLimitRequests.decide(reqId, approve, uid);
      if (!dec.ok) return interaction.reply(note('That request has already been decided.'));
      const req = dec.request;
      await interaction.update(asEdit(new Card().text(`Limit request #${req.id} for <@${req.user_id}> (**${usdExact(req.requested_cents)}/day**): **${approve ? 'Approved' : 'Declined'}** by <@${uid}>.`).payload()));
      await logCredit(interaction.client, `<@${uid}> **${approve ? 'approved' : 'declined'}** <@${req.user_id}>'s \`/pay\` limit request (#${req.id}) for **${usdExact(req.requested_cents)}/day**.`);
      const u = await interaction.client.users.fetch(req.user_id).catch(() => null);
      if (u) {
        await u.send(new Card().text(approve
          ? `Your request for a **${usdExact(req.requested_cents)}/day** \`/pay\` limit was **approved**!`
          : `Your request for a **${usdExact(req.requested_cents)}/day** \`/pay\` limit was **declined**. You can apply again in ${creditConfig.settings().payLimitDeclineCooldownDays} days.`).payload()).catch(() => {});
      }
      return;
    }
  }
}

// ---------- /allocate (owners only: any currency -> USD credit, deducted from main profit) ----------
async function handleAllocateCommand(interaction) {
  const uid = interaction.user.id;
  if (!creditConfig.isOwner(uid)) {
    return interaction.reply(note('Only the two Capeify owners can run `/allocate`.'));
  }
  const target = interaction.options.getUser('user');
  if (!target || target.bot) {
    return interaction.reply(note('Pick a valid Discord user (not a bot).'));
  }
  const rawAmt = interaction.options.getString('amount');
  const reason = (interaction.options.getString('reason') || 'Manual gift card allocation').trim();
  const parsed = fx.parseCurrencyAmount(rawAmt);
  if (!parsed) {
    return interaction.reply(note('Could not read that amount and currency. Try examples like `25 GBP`, `25 Great British pounds`, `25 AED`, `£25`, or `25 USD`.'));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const rate = await fx.getUsdRate(parsed.currency);
  if (!rate) {
    return interaction.editReply(asEdit(note(`Could not fetch a live USD exchange rate for **${parsed.currency}**. Double-check the currency code and try again.`)));
  }

  const usdCents = fx.convertDownToCents(parsed.minorUnits, rate.rateMicros);
  if (usdCents <= 0) {
    return interaction.editReply(asEdit(note(`**${parsed.displayAmount} ${parsed.currency}** converts to less than $0.01 USD.`)));
  }

  const w = creditLedger.getWallet(target.id);
  if (w.frozen) {
    return interaction.editReply(asEdit(note(`<@${target.id}>'s Capeify Credit wallet is currently frozen.`)));
  }
  const cap = creditConfig.maxBalanceCents();
  if (w.available_cents + w.reserved_cents + usdCents > cap) {
    return interaction.editReply(asEdit(note(`That would push <@${target.id}> over the **${usdExact(cap)}** balance cap (current balance: **${usdExact(w.available_cents + w.reserved_cents)}**).`)));
  }

  const { orders, codes } = sales.stats(0);
  const gross = orders.fees + codes.house;
  const allocatedBefore = creditLedger.totalAllocatedCents();
  const profitBefore = gross - allocatedBefore;
  const profitAfter = profitBefore - usdCents;

  const nonce = String(++seq);
  pendingAllocate.set(`${uid}:${nonce}`, {
    ownerId: uid,
    userId: target.id,
    originalMinor: parsed.minorUnits,
    currency: parsed.currency,
    displayAmount: parsed.displayAmount,
    rateMicros: rate.rateMicros,
    usdCents,
    reason,
    at: Date.now(),
  });

  const rateStr = `1 ${parsed.currency} = $${(rate.rateMicros / fx.ONE_MILLION).toFixed(4)} USD${rate.stale ? ' (cached)' : ''}`;
  const lines = [
    `**Recipient:** <@${target.id}>`,
    `**Amount:** ${parsed.displayAmount} ${parsed.currency}${parsed.currency !== 'USD' ? ` (${rateStr})` : ''}`,
    `**Capeify Credit to add:** **${usdExact(usdCents)}**`,
    `**Main profit (\`/wallet\`):** ${fmtSigned(profitBefore)} → **${fmtSigned(profitAfter)}** *(reserved for supplier payouts)*`,
    `**Reason:** ${reason}`,
  ];
  if (profitAfter < 0) {
    lines.push('', `⚠️ **Warning:** This exceeds Capeify's current available profit (${fmtSigned(profitBefore)}). Available profit will be **${fmtSigned(profitAfter)}** until more sales come in.`);
  }

  const card = new Card()
    .text('### Confirm Capeify Credit allocation')
    .text(lines.join('\n'))
    .row(
      button(`cr:alloc:go:${uid}:${nonce}`, 'Confirm & Allocate', ButtonStyle.Success),
      button(`cr:alloc:no:${uid}:${nonce}`, 'Cancel', ButtonStyle.Secondary),
    );
  return interaction.editReply(asEdit(card.payload()));
}

module.exports = {
  balanceCard,
  handlePayCommand,
  handleAllocateCommand,
  handleCreditCommand,
  handle,
  checkPayEligibility,
  limitPickerCard,
};
