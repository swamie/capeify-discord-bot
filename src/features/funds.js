// Staff money controls: freeze one order's supplier money, freeze a supplier, or pause all payouts.
const { Card, button, note, usd, ButtonStyle, asEdit, t } = require('../ui');
const ansi = require('../ansi');
const { funds, orders, suppliers } = require('../db');
const guild = require('../guild');

const freezeButton = (orderId) => button(`funds:hold:${orderId}`, 'Freeze supplier money (staff)', ButtonStyle.Secondary);
const releaseButton = (orderId) => button(`funds:release:${orderId}`, 'Release supplier money (staff)', ButtonStyle.Secondary);

/** Freezes an order's supplier money and logs it. Returns a short staff-facing line. */
async function holdOrder(client, orderId, by, reason, { quiet = false } = {}) {
  const r = funds.holdOrder(orderId);
  const staff = by !== 'bot';
  const alreadyFrozenForReport = staff && !r.frozen && funds.frozenForOrder(orderId) > 0;
  if (staff && (r.frozen || alreadyFrozenForReport)) funds.markStaffHold(orderId);
  if (alreadyFrozenForReport) return `Order #${orderId}: its money was already frozen for a buyer report. It now stays frozen until staff release it, whatever happens to the report.`;
  if (!r.frozen) {
    const already = funds.releasedForOrder(orderId);
    return already
      ? `Order #${orderId}: the money was already released to the supplier's balance. Use \`/funds freeze\` on the supplier to stop them cashing out.`
      : `Order #${orderId}: no supplier money on hold to freeze (house stock, already frozen, or not delivered yet).`;
  }
  if (!quiet) await guild.log(client, new Card().text(`Order #${orderId}: ${usd(r.cents)} of supplier money frozen by <@${by}>${reason ? ` (${reason})` : ''}. It won't be released until staff release it.`).payload(), 'suppliers');
  return `Frozen ${usd(r.cents)} of supplier money on order #${orderId}. It stays put until you release it.`;
}

async function releaseOrder(client, orderId, by) {
  const n = funds.releaseOrder(orderId);
  if (!n) return `Order #${orderId} has no frozen money.`;
  await guild.log(client, new Card().text(`Order #${orderId}: supplier money released by <@${by}>. It moves to their balance once its hold is up.`).payload(), 'suppliers');
  return `Released order #${orderId}. The money moves to the supplier's balance once its hold is up.`;
}

function statusCard() {
  const s = funds.summary();
  const mode = funds.payoutRefundMode();
  if (ansi.enabled()) {
    const head = ansi.block([
      `Payouts:          ${s.paused ? ansi.red('paused') : ansi.green('running')}`,
      `Reject refund:    ${mode === 'manual' ? ansi.green('manual') : ansi.yellow('auto')}`,
      `On hold:          ${s.heldCents > 0 ? ansi.yellow(usd(s.heldCents)) : usd(0)}`,
      `Payouts waiting:  ${s.openPayouts.n ? ansi.yellow(`${s.openPayouts.n} (${usd(s.openPayouts.s)})`) : '0 ($0)'}`,
    ]);
    const fo = s.frozenOrders.length
      ? ansi.block(s.frozenOrders.map((r) => `${ansi.red(`#${r.order_id}`)}  ${usd(r.cents)}`))
      : 'None';
    const fs = s.frozenSuppliers.length
      ? ansi.block(s.frozenSuppliers.map((r) => `${ansi.red(r.user_id)}  balance ${usd(r.balance_cents)}`))
      : 'None';
    const cardColor = s.paused || s.frozenOrders.length || s.frozenSuppliers.length ? ansi.NEON.red
      : s.openPayouts.n || s.heldCents > 0 ? ansi.NEON.yellow : ansi.NEON.green;
    return new Card().color(cardColor).text('### Supplier money').text(head).divider()
      .text(`**Frozen orders**\n${fo}`).text(`**Frozen suppliers**\n${fs}`).payload({ ephemeral: true });
  }
  const lines = [
    `**Payouts:** ${s.paused ? 'paused' : 'running'}`,
    `**Approved payout reject refund:** ${mode}`,
    `**On hold:** ${usd(s.heldCents)}`,
    `**Payout requests waiting:** ${s.openPayouts.n} (${usd(s.openPayouts.s)})`,
  ];
  const fo = s.frozenOrders.length ? s.frozenOrders.map((r) => `#${r.order_id}, ${usd(r.cents)}`).join('\n') : 'None';
  const fs = s.frozenSuppliers.length ? s.frozenSuppliers.map((r) => `<@${r.user_id}>, balance ${usd(r.balance_cents)}`).join('\n') : 'None';
  return new Card().text('### Supplier money').text(lines.join('\n')).divider()
    .text(`**Frozen orders**\n${fo}`).text(`**Frozen suppliers**\n${fs}`).payload({ ephemeral: true });
}

// ---------- /funds ----------
async function command(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const sub = interaction.options.getSubcommand();
  const by = interaction.user.id;
  const reason = interaction.options.getString('reason') || '';
  const client = interaction.client;

  if (sub === 'status') return interaction.reply(statusCard());
  if (sub === 'refund') {
    if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
    const mode = interaction.options.getString('mode') === 'auto' ? 'auto' : 'manual';
    funds.setPayoutRefundMode(mode);
    await guild.log(client, new Card().text(`Approved payout reject refund mode set to **${mode}** by <@${by}>.`).payload(), 'suppliers');
    return interaction.reply(note(mode === 'auto'
      ? 'Set to **auto**. Rejecting an approved payout now credits the supplier balance back automatically if the chain check shows no transfer.'
      : 'Set to **manual**. Rejecting an approved payout no longer credits the supplier balance back until a payout owner presses **Credit balance back**.'));
  }
  if (sub === 'hold' || sub === 'release') {
    const id = interaction.options.getInteger('order');
    if (!orders.get(id)) return interaction.reply(note('No order with that number.'));
    return interaction.reply(note(sub === 'hold' ? await holdOrder(client, id, by, reason) : await releaseOrder(client, id, by)));
  }
  if (sub === 'freeze' || sub === 'unfreeze') {
    const user = interaction.options.getUser('supplier');
    const on = sub === 'freeze';
    if (!suppliers.get(user.id)) return interaction.reply(note(`<@${user.id}> isn't a supplier.`));
    funds.freezeSupplier(user.id, on);
    await guild.log(client, new Card().text(`<@${user.id}>'s money ${on ? 'frozen' : 'unfrozen'} by <@${by}>${reason ? ` (${reason})` : ''}.`).payload(), 'suppliers');
    await require('./notify').notifySupplier(client, user.id, t(on ? 'supply.frozen_note' : 'supply.unfrozen_note', { reason: reason ? ` Reason: ${reason}` : '' }));
    return interaction.reply(note(on
      ? `Froze <@${user.id}>. Nothing moves to their balance and they can't cash out until you run \`/funds unfreeze\`.`
      : `Unfroze <@${user.id}>. Their held money releases as normal again.`));
  }
  if (sub === 'pause' || sub === 'resume') {
    const on = sub === 'pause';
    funds.setPaused(on);
    const shut = !on && funds.paused(); // the whole shop is paused, and only the payout owners can open that
    await guild.log(client, new Card().text(`${on ? 'All supplier payouts paused' : 'Supplier payouts resumed'} by <@${by}>${reason ? ` (${reason})` : ''}.`).payload(), 'suppliers');
    return interaction.reply(note(on
      ? 'Paused. No money moves to supplier balances and nobody can cash out until you run `/funds resume`. Sales keep running.'
      : shut ? 'Done, but the whole shop is paused, so payouts stay paused until a payout owner runs `/shop resume`.' : 'Resumed. Held money releases as normal again.'));
  }
}

// ---------- buttons ----------
async function handle(interaction) {
  const [, action, raw] = interaction.customId.split(':');
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const id = Number(raw);
  const msg = action === 'hold' ? await holdOrder(interaction.client, id, interaction.user.id, 'from the order ticket') : await releaseOrder(interaction.client, id, interaction.user.id);
  return interaction.reply(note(msg));
}

module.exports = { command, handle, holdOrder, releaseOrder, freezeButton, releaseButton, statusCard };
