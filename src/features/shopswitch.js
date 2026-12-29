// /shop: pause everything that moves codes or money, and set how long an unpaid order holds its codes. Payout owners only.
const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { Card, note, t } = require('../ui');
const { db, shopSwitch, funds } = require('../db');
const guild = require('../guild');

const MIN_HOLD = 5;
const MAX_HOLD = 120;

const def = new SlashCommandBuilder().setName('shop').setDescription('Payout owners: pause the whole shop, or set how long unpaid orders hold codes')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addSubcommand((s) => s.setName('pause').setDescription('Stop new orders, deliveries, withdrawals and suppliers taking codes out')
    .addStringOption((o) => o.setName('reason').setDescription('Why (shows in the staff log)').setMaxLength(200)))
  .addSubcommand((s) => s.setName('resume').setDescription('Open the shop again and deliver what was paid meanwhile'))
  .addSubcommand((s) => s.setName('hold').setDescription('How long an unpaid order holds its codes')
    .addIntegerOption((o) => o.setName('minutes').setDescription('Minutes, for new orders (30 is normal)').setMinValue(MIN_HOLD).setMaxValue(MAX_HOLD).setRequired(true)))
  .addSubcommand((s) => s.setName('status').setDescription('Is the shop paused, and how long orders hold codes'));

/** Open orders by where their payment is. Part paid ones need more money and held ones need staff, so opening the shop doesn't deliver those. */
const openOrders = () => db.prepare(`SELECT COALESCE(SUM(pay_seen_at IS NULL AND COALESCE(last_status, '') != 'check_hold'), 0) unpaid,
  COALESCE(SUM(pay_seen_at IS NOT NULL AND COALESCE(last_status, '') NOT IN ('partial', 'check_hold')), 0) paid,
  COALESCE(SUM(last_status = 'partial'), 0) part, COALESCE(SUM(last_status = 'check_hold'), 0) held FROM orders WHERE status = 'pending'`).get();

async function command(interaction) {
  if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
  const sub = interaction.options.getSubcommand();
  const client = interaction.client;
  const by = `<@${interaction.user.id}>`;
  const log = (text) => guild.log(client, new Card().text(text).payload(), 'actions');
  const refresh = () => require('./shop').refreshShop(client);

  if (sub === 'status') {
    const n = openOrders();
    return interaction.reply(note([
      `### Shop is ${shopSwitch.paused() ? 'paused' : 'open'}`,
      `Unpaid orders hold their codes for **${shopSwitch.holdMinutes()} minutes**.`,
      `Open orders: **${n.unpaid}** unpaid, **${n.paid}** paid, **${n.part}** part paid, **${n.held}** on hold for staff.`,
    ].join('\n')));
  }
  if (sub === 'hold') {
    const minutes = interaction.options.getInteger('minutes');
    if (!Number.isInteger(minutes) || minutes < MIN_HOLD || minutes > MAX_HOLD) return interaction.reply(note(`Pick between ${MIN_HOLD} and ${MAX_HOLD} minutes.`));
    const was = shopSwitch.holdMinutes();
    shopSwitch.setHoldMinutes(minutes);
    await interaction.reply(note(`New unpaid orders now hold their codes for **${minutes} minutes** (was ${was}). Orders already open keep their own timer.${minutes < 15 ? '\nPayments sent from an exchange can take 10 minutes or more to show up. One that comes in late still gets its codes if they are in stock.' : ''}`));
    return log(`${by} set unpaid orders to hold codes for ${minutes} minutes (was ${was}).`);
  }
  const on = sub === 'pause';
  if (shopSwitch.paused() === on) return interaction.reply(note(on ? 'The shop is already paused. Run `/shop resume` to open it.' : "The shop isn't paused."));
  shopSwitch.setPaused(on);
  refresh();
  const reason = on ? interaction.options.getString('reason') : '';
  const waiting = openOrders().paid;
  await interaction.reply(note(on
    ? `### Shop paused\nNo new orders on Discord or the website, no deliveries, no withdrawals, and suppliers can't add, reprice or take out codes.\nPayments already on their way are still recorded and keep their codes. They deliver when you run \`/shop resume\`.${waiting ? `\n**${waiting}** paid order(s) are waiting now.` : ''}`
    : `### Shop open\nOrders, withdrawals and supplier desks work again.${waiting ? ` **${waiting}** paid order(s) will be delivered once their payment is confirmed.` : ''}${funds.paused() ? '\nSupplier payouts are still paused by `/funds pause`. Run `/funds resume` to open those too.' : ''}`));
  if (!on) require('./shop').finishDeliveries(client).catch((e) => console.error('finishDeliveries', e));
  await log(`${by} ${on ? 'paused' : 'opened'} the shop${reason ? ` (${reason})` : ''}.`);
}

module.exports = { def, command };
