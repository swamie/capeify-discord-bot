// Slash command definitions and handlers.
const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const STAT_PERIODS = Object.entries(require('./features/stats').PERIODS).map(([value, p]) => ({ name: p.label, value }));
const config = require('../config.json');
const { Card, note, usd, usdExact, buyerTag, t, asEdit, capLines } = require('./ui');
const ansi = require('./ansi');
const content = require('./content');
const { products, orders, codes, setting, shopSwitch, db } = require('./db');
const guild = require('./guild');
const shop = require('./features/shop');
const suppliers = require('./features/suppliers');
const tiers = require('./features/tiers');
const panels = require('./features/panels');
const funds = require('./features/funds');
const vet = require('./features/trust');
const tokens = require('./features/tokens');
const maintenance = require('./features/maintenance');
const verify = require('./features/verify');
const shopswitch = require('./features/shopswitch');

const PANELS = {
  welcome: panels.welcomePanel,
  shop: shop.shopPanel,
  payments: panels.paymentsPanel,
  support: panels.supportPanel,
  faq: panels.faqPanel,
  supplier: suppliers.supplierPanel,
  vouches: panels.vouchesPanel,
  rules: panels.rulesPanel,
  tos: panels.tosPanel,
  roles: panels.rolesPanel,
  guide: panels.guidePanel,
  trading: panels.tradingPanel,
  middleman: panels.middlemanPanel,
  golemhero: panels.golemheroPanel,
  showdown: panels.showdownPanel,
  news: panels.newsPanel,
  tagperks: panels.tagperksPanel,
  giveaways: panels.giveawaysPanel,
  verify: verify.panel,
  prices: require('./features/prices').pricesPanel,
};

const coinChoices = config.coins.map((c) => ({ name: `${c.label} (${c.name})`, value: c.id }));

const defs = [
  new SlashCommandBuilder().setName('setup').setDescription('Set up the bot for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('channels').setDescription('Pick channels and roles')
      .addChannelOption((o) => o.setName('vouches').setDescription('Where vouch cards go').addChannelTypes(ChannelType.GuildText).setRequired(true))
      .addChannelOption((o) => o.setName('tickets').setDescription('Category for order and deal tickets').addChannelTypes(ChannelType.GuildCategory).setRequired(true))
      .addRoleOption((o) => o.setName('staff_role').setDescription('Staff role').setRequired(true))
      .addChannelOption((o) => o.setName('staff_log').setDescription('Private staff channel for system logs (and anything below that is not set)').addChannelTypes(ChannelType.GuildText).setRequired(true))
      .addRoleOption((o) => o.setName('supplier_role').setDescription('Role given to approved suppliers'))
      .addChannelOption((o) => o.setName('supplier_tickets').setDescription('Category for supplier application tickets and desks').addChannelTypes(ChannelType.GuildCategory))
      .addChannelOption((o) => o.setName('general').setDescription('General chat (linked from the welcome panel)').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('transcripts').setDescription('Where closed ticket transcripts are posted').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('staff_actions').setDescription('Logs that need a staff decision: reviews, payouts, reports, stuck orders').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('order_logs').setDescription('Order logs: deliveries and cancels').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('supplier_logs').setDescription('Supplier logs: accepted, declined, strikes, bans, money freezes').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('supplier_changes').setDescription('Staff view of price changes: who changed what, linked to their desk').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('credit_logs').setDescription('Private staff channel for Capeify Credit logs (awards, /pay, limits, freezes, top-ups)').addChannelTypes(ChannelType.GuildText))
      .addRoleOption((o) => o.setName('staff_actions_ping').setDescription('Role pinged on every new staff-actions post')))
    .addSubcommand((s) => s.setName('show').setDescription('Show current setup'))
    .addSubcommand((s) => s.setName('tagrole').setDescription('Role the bot gives to members wearing the server tag')
      .addRoleOption((o) => o.setName('role').setDescription('Leave empty to turn the tag role off')))
    .addSubcommand((s) => s.setName('verify').setDescription('Hide the server from new members until they press Verify')
      .addRoleOption((o) => o.setName('role').setDescription('Turn it on: the role members get for verifying'))
      .addBooleanOption((o) => o.setName('off').setDescription('Turn it off and put the channels back')))
    .addSubcommand((s) => s.setName('delivery').setDescription('Choose how buyers get their codes')
      .addStringOption((o) => o.setName('mode').setDescription('Where the codes go').setRequired(true).addChoices(
        { name: 'Both: DM + Reveal button in the ticket', value: 'both' },
        { name: 'Ticket: Reveal button only, no DM', value: 'ticket' },
        { name: 'DM: DMs only (Reveal button if DMs are closed)', value: 'dm' },
      ))),
  new SlashCommandBuilder().setName('panel').setDescription('Post a panel in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) => o.setName('name').setDescription('Which panel').setRequired(true).addChoices(...Object.keys(PANELS).map((k) => ({ name: k, value: k })))),
  new SlashCommandBuilder().setName('reload').setDescription('Reload the text from content.md').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('supply').setDescription('Supplier tools')
    .addSubcommand((s) => s.setName('add').setDescription('Add cape codes to the shop'))
    .addSubcommand((s) => s.setName('panel').setDescription('Open your supplier desk (your private channel with all your tools)'))
    .addSubcommand((s) => s.setName('list').setDescription('See your listed codes'))
    .addSubcommand((s) => s.setName('balance').setDescription('See your balance'))
    .addSubcommand((s) => s.setName('price').setDescription('Change the price of your codes')
      .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true))
      .addNumberOption((o) => o.setName('price').setDescription('New price per code in USD').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Pull your codes from the shop')
      .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('payout').setDescription('Cash out your balance')
      .addStringOption((o) => o.setName('coin').setDescription('Coin').setRequired(true).addChoices(...coinChoices))
      .addStringOption((o) => o.setName('address').setDescription('Your wallet address').setRequired(true))),
  new SlashCommandBuilder().setName('who').setDescription('See who is supplying a cape, with a link to their ticket')
    .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName('product').setDescription('Manage capes for sale').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('Add a cape type')
      .addStringOption((o) => o.setName('name').setDescription('Name, eg Migrator cape').setRequired(true).setMaxLength(80))
      .addStringOption((o) => o.setName('emoji').setDescription('Emoji')))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove a cape from the shop and give its codes back to suppliers')
      .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('hide').setDescription('Hide a cape type')
      .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('stock').setDescription('Stock overview'))
    .addSubcommand((s) => s.setName('checkname').setDescription('What the code checker must report for this cape')
      .addStringOption((o) => o.setName('cape').setDescription('Which cape').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('name').setDescription('Item name the checker returns, eg Crafter Cape').setRequired(true))),
  new SlashCommandBuilder().setName('order').setDescription('Staff order tools').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('info').setDescription('Look up an order').addIntegerOption((o) => o.setName('id').setDescription('Order number').setRequired(true)))
    .addSubcommand((s) => s.setName('deliver').setDescription('Mark paid and deliver now').addIntegerOption((o) => o.setName('id').setDescription('Order number').setRequired(true))
      .addBooleanOption((o) => o.setName('force').setDescription('Skip the code check (like the Force button), for orders stuck on hold')))
    .addSubcommand((s) => s.setName('recheck').setDescription('Look for the payment again. If it is there, the order is reopened and delivered')
      .addIntegerOption((o) => o.setName('id').setDescription('Order number').setRequired(true)))
    .addSubcommand((s) => s.setName('replace').setDescription('Swap a bad code for a fresh one')
      .addIntegerOption((o) => o.setName('id').setDescription('Order number').setRequired(true))
      .addIntegerOption((o) => o.setName('code').setDescription('Which code on the order (1, 2, ...)').setRequired(true)))
    .addSubcommand((s) => s.setName('cancel').setDescription('Cancel an unpaid order and put its codes back on sale')
      .addIntegerOption((o) => o.setName('id').setDescription('Order number'))
      .addUserOption((o) => o.setName('buyer').setDescription('Or: cancel this buyer\'s open order')))
    .addSubcommand((s) => s.setName('vouch').setDescription('Ask the buyer to vouch, showing this service on the card')
      .addStringOption((o) => o.setName('service').setDescription('Service or item shown on the vouch, eg Snowball Showdown').setRequired(true).setMaxLength(80))
      .addUserOption((o) => o.setName('buyer').setDescription('Buyer, if this is not their ticket'))
      .addIntegerOption((o) => o.setName('id').setDescription('Cape order number, if this is a cape order'))),
  new SlashCommandBuilder().setName('funds').setDescription('Staff: freeze or pause supplier money').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('hold').setDescription("Freeze one order's supplier money (deal gone wrong)")
      .addIntegerOption((o) => o.setName('order').setDescription('Order number').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why (shows in the staff log)')))
    .addSubcommand((s) => s.setName('release').setDescription("Unfreeze one order's supplier money")
      .addIntegerOption((o) => o.setName('order').setDescription('Order number').setRequired(true)))
    .addSubcommand((s) => s.setName('freeze').setDescription("Freeze all of one supplier's money and payouts")
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why (shows in the staff log)')))
    .addSubcommand((s) => s.setName('unfreeze').setDescription('Unfreeze a supplier')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true)))
    .addSubcommand((s) => s.setName('pause').setDescription('Pause every supplier payout')
      .addStringOption((o) => o.setName('reason').setDescription('Why (shows in the staff log)')))
    .addSubcommand((s) => s.setName('resume').setDescription('Resume supplier payouts'))
    .addSubcommand((s) => s.setName('refund').setDescription('Payout owners: set whether Reject on an approved payout refunds balance automatically')
      .addStringOption((o) => o.setName('mode').setDescription('manual (confirm before crediting back) or auto').setRequired(true)
        .addChoices({ name: 'manual', value: 'manual' }, { name: 'auto', value: 'auto' })))
    .addSubcommand((s) => s.setName('status').setDescription('What is held, frozen or paused')),
  new SlashCommandBuilder().setName('stats').setDescription('Staff: sales numbers').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('summary').setDescription('Money, orders, top capes, suppliers and buyers')
      .addStringOption((o) => o.setName('period').setDescription('Which period (default: last 7 days)').addChoices(...STAT_PERIODS)))
    .addSubcommand((s) => s.setName('money').setDescription('Per supplier: sold, kept by Capeify, paid out and still owed'))
    .addSubcommand((s) => s.setName('export').setDescription('Download every sale as a spreadsheet (CSV)')
      .addStringOption((o) => o.setName('period').setDescription('Which period (default: all time)').addChoices(...STAT_PERIODS))),
  new SlashCommandBuilder().setName('wallet').setDescription('Staff: how much Capeify has made from all sales').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
  new SlashCommandBuilder().setName('vet').setDescription('Staff: supplier trust, strikes and bans').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('info').setDescription('Strikes, sales, reports and money for a supplier')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true)))
    .addSubcommand((s) => s.setName('trust').setDescription('Skip listing review and use the normal money hold')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true)))
    .addSubcommand((s) => s.setName('untrust').setDescription('Back to new supplier rules')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true)))
    .addSubcommand((s) => s.setName('strike').setDescription('Give a strike (bans at the limit)')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why').setRequired(true)))
    .addSubcommand((s) => s.setName('ban').setDescription('Ban now: pull their codes and freeze their money')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove a pending or current supplier (no ban, they can apply again)')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier (pick them or paste their user ID)').setRequired(true)))
    .addSubcommand((s) => s.setName('payout').setDescription('Payout owners: pay out the balance of a removed or banned supplier')
      .addUserOption((o) => o.setName('supplier').setDescription('Supplier (pick them or paste their user ID)').setRequired(true))
      .addStringOption((o) => o.setName('coin').setDescription('Coin').setRequired(true).addChoices(...coinChoices))
      .addStringOption((o) => o.setName('address').setDescription('Their wallet (leave empty to use the one they saved)'))),
  new SlashCommandBuilder().setName('giveaway').setDescription('Giveaways').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('start').setDescription('Start a giveaway here')
      .addStringOption((o) => o.setName('prize').setDescription('Prize').setRequired(true))
      .addStringOption((o) => o.setName('duration').setDescription('eg 30m, 12h, 3d').setRequired(true))
      .addIntegerOption((o) => o.setName('winners').setDescription('Number of winners').setMinValue(1).setMaxValue(20))
      .addBooleanOption((o) => o.setName('tag_only').setDescription('Only members wearing the server tag can enter and win'))
      .addStringOption((o) => o.setName('credit_usd').setDescription('Optional Capeify Credit prize per winner in USD (requires owner approval)')))
    .addSubcommand((s) => s.setName('cancel').setDescription('Cancel a running giveaway')
      .addIntegerOption((o) => o.setName('id').setDescription('Giveaway ID').setRequired(true)))
    .addSubcommand((s) => s.setName('reroll').setDescription('Reroll an ended giveaway')
      .addIntegerOption((o) => o.setName('id').setDescription('Giveaway ID').setRequired(true)))
    .addSubcommand((s) => s.setName('check').setDescription('See which entries look like alt accounts')
      .addIntegerOption((o) => o.setName('id').setDescription('Giveaway ID').setRequired(true)))
    .addSubcommand((s) => s.setName('member').setDescription('Always allow someone in giveaways, or keep them out')
      .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
      .addStringOption((o) => o.setName('rule').setDescription('What to do with them').setRequired(true)
        .addChoices({ name: 'Always allow', value: 'allow' }, { name: 'Block', value: 'block' }, { name: 'Check like everyone else', value: 'clear' }))),
  new SlashCommandBuilder().setName('balance').setDescription('View your Capeify Credit balance, reserved credit, and recent history'),
  new SlashCommandBuilder().setName('topup').setDescription('Top up your Capeify Credit with a gift card'),
  new SlashCommandBuilder().setName('pay').setDescription('Send Capeify Credit to another user as a gift')
    .addUserOption((o) => o.setName('user').setDescription('Who to send credit to').setRequired(true))
    .addStringOption((o) => o.setName('amount').setDescription('Amount in USD (e.g. 5 or 12.50)').setRequired(true)),
  new SlashCommandBuilder().setName('allocate').setDescription('Owners: add Capeify Credit from main profit, any currency')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addUserOption((o) => o.setName('user').setDescription('Who to credit').setRequired(true))
    .addStringOption((o) => o.setName('amount').setDescription('Amount and currency, e.g. 25 GBP, £25, 25 AED').setRequired(true).setMaxLength(40))
    .addStringOption((o) => o.setName('reason').setDescription('Why (shown on the confirm card)').setMaxLength(300)),
  new SlashCommandBuilder().setName('credit').setDescription('Staff & owners: manage Capeify Credit')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('give').setDescription('Owners only: manually award Capeify Credit')
      .addUserOption((o) => o.setName('user').setDescription('Recipient').setRequired(true))
      .addStringOption((o) => o.setName('amount').setDescription('Amount in USD').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(300)))
    .addSubcommand((s) => s.setName('remove').setDescription('Owners only: remove Capeify Credit to fix a mistake')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addStringOption((o) => o.setName('amount').setDescription('Amount in USD').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(300)))
    .addSubcommand((s) => s.setName('freeze').setDescription('Staff: freeze a user\'s Capeify Credit wallet')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(300)))
    .addSubcommand((s) => s.setName('unfreeze').setDescription('Owners only: unfreeze a user\'s Capeify Credit wallet')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true)))
    .addSubcommand((s) => s.setName('limit').setDescription('Owners only: set or reset a user\'s daily /pay limit')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addStringOption((o) => o.setName('amount').setDescription('Daily limit in USD, or 0 to reset to default').setRequired(true)))
    .addSubcommand((s) => s.setName('switch').setDescription('Owners only: toggle Capeify Credit feature switches')
      .addStringOption((o) => o.setName('feature').setDescription('Which switch').setRequired(true).addChoices(
        { name: 'All of Credit (master)', value: 'master' },
        { name: 'Buying with credit', value: 'buying' },
        { name: 'Credit + crypto', value: 'split' },
        { name: '/pay transfers', value: 'pay' },
        { name: 'Supplier conversions', value: 'conversion' },
        { name: 'Gift card top-ups', value: 'giftCards' },
        { name: 'Global emergency freeze', value: 'global_freeze' },
      ))
      .addBooleanOption((o) => o.setName('enabled').setDescription('True = ON, False = OFF').setRequired(true)))
    .addSubcommand((s) => s.setName('status').setDescription('Owners only: view Capeify Credit switches and ledger check')),
  new SlashCommandBuilder().setName('codes').setDescription('Staff: look up or clear a cape code')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addSubcommand((s) => s.setName('lookup').setDescription('Where a code is: on sale, sold, flagged, who listed it')
      .addStringOption((o) => o.setName('code').setDescription('The cape code').setRequired(true)))
    .addSubcommand((s) => s.setName('forget').setDescription('Delete a code record so it can be listed again (eg after a test)')
      .addStringOption((o) => o.setName('code').setDescription('The cape code').setRequired(true))),
  new SlashCommandBuilder().setName('stealemoji').setDescription('Staff: copy emojis into this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuildExpressions)
    .addStringOption((o) => o.setName('emoji').setDescription('Paste emojis (up to 10), an emoji ID, or an image link').setRequired(true))
    .addStringOption((o) => o.setName('name').setDescription('New name (only when adding one emoji)').setMaxLength(32)),
  new SlashCommandBuilder().setName('tokens').setDescription('Admin: Microsoft tokens for the code checker').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('status').setDescription('Test every token and show which still work'))
    .addSubcommand((s) => s.setName('add').setDescription('Add tokens by hand (backup to the auto renewal, opens a private form)'))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove tokens added by hand')
      .addStringOption((o) => o.setName('which').setDescription('Which ones').setRequired(true)
        .addChoices({ name: 'Expired ones', value: 'expired' }, { name: 'One by number', value: 'number' }, { name: 'All of them', value: 'all' }))
      .addIntegerOption((o) => o.setName('number').setDescription('Token number from /tokens status').setMinValue(1)))
    .addSubcommand((s) => s.setName('test').setDescription('Check one code without redeeming it')
      .addStringOption((o) => o.setName('code').setDescription('The cape code').setRequired(true))
      .addStringOption((o) => o.setName('cape').setDescription('Cape it should be (optional)').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('learn').setDescription('Teach the checker which cape a code is (used codes work too)')
      .addStringOption((o) => o.setName('code').setDescription('A code you know the cape of').setRequired(true))
      .addStringOption((o) => o.setName('cape').setDescription('Which cape it is').setRequired(true).setAutocomplete(true))),
  maintenance.def,
  shopswitch.def,
  maintenance.layoutDef,
  new SlashCommandBuilder().setName('new').setDescription('Admin: feature switches').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommandGroup((g) => g.setName('debug').setDescription('Debug switches')
      .addSubcommand((s) => s.setName('formatting').setDescription('Toggle ANSI colored debug and status formatting (off by default for Discord Phoenix)')
        .addBooleanOption((o) => o.setName('enabled').setDescription('True = ANSI colors, False = standard formatting').setRequired(true)))),
];

// Admin commands check in code too, in case someone loosens the command permissions in Server Settings > Integrations.
const NEEDS = { setup: PermissionFlagsBits.Administrator, panel: PermissionFlagsBits.ManageGuild, reload: PermissionFlagsBits.ManageGuild, new: PermissionFlagsBits.Administrator };
// Commands that do slow Discord work (DMs, fetches, logs) before answering: answer "thinking" first so they can't time out.
const SLOW = new Set(['product remove', 'order cancel', 'order replace', 'order deliver', 'order vouch', 'codes forget', 'vet strike', 'vet ban', 'vet remove', 'vet trust', 'vet untrust',
  'supply price', 'supply remove', 'supply payout', 'funds hold', 'funds release', 'funds freeze', 'funds unfreeze', 'funds pause', 'shop pause', 'shop resume', 'shop hold', 'funds resume', 'funds refund', 'giveaway check', 'giveaway reroll', 'giveaway member']);

async function run(interaction) {
  const name = interaction.commandName;
  const staff = guild.isStaff(interaction.member);
  if (NEEDS[name] && !interaction.memberPermissions?.has(NEEDS[name])) return interaction.reply(note(t('common.no_permission')));
  const sub = interaction.options.getSubcommand(false);
  if (SLOW.has(`${name} ${sub}`)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    interaction.reply = (p) => interaction.editReply(asEdit(p));
  }

  if (name === 'new') {
    const group = interaction.options.getSubcommandGroup?.(false);
    if (group === 'debug' && sub === 'formatting') {
      const on = Boolean(interaction.options.getBoolean('enabled'));
      ansi.setEnabled(on);
      if (on) {
        return interaction.reply(new Card().color(ansi.NEON.green).text([
          '### Debug ANSI formatting enabled',
          ansi.block([
            `${ansi.green('OK')}      working / delivered / running`,
            `${ansi.yellow('WARN')}    stale / pending / rate limited`,
            `${ansi.red('ERROR')}   expired / failed / paused / banned`,
          ]),
          '-# Run `/new debug formatting enabled:False` to switch back (for Discord Phoenix).',
        ].join('\n')).payload({ ephemeral: true }));
      }
      return interaction.reply(note('Debug ANSI formatting **disabled**. Status and debug views now use standard formatting.'));
    }
    return interaction.reply(note(t('common.error')));
  }

  if (name === 'setup') {
    const DELIVERY = { both: 'DM + Reveal button in the ticket', ticket: 'Reveal button in the ticket only', dm: 'DMs only (Reveal button if DMs are closed)' };
    if (interaction.options.getSubcommand() === 'show') {
      if (ansi.enabled()) {
        const rows = guild.KEYS.map((k) => {
          const val = guild.get(k);
          return `${k.padEnd(18)} ${val ? `${ansi.green('set')} (${val})` : ansi.red('not set')}`;
        });
        rows.push(`${'delivery'.padEnd(18)} ${ansi.green(shop.deliveryMode())} (${DELIVERY[shop.deliveryMode()]})`);
        rows.push(`${'debug.ansi'.padEnd(18)} ${ansi.green('on')}`);
        return interaction.reply(note(`### Server setup\n${ansi.block(rows)}`));
      }
      const lines = guild.KEYS.map((k) => `**${k}**: ${guild.get(k) ? (k.endsWith('Role') ? `<@&${guild.get(k)}>` : `<#${guild.get(k)}>`) : 'not set'}`);
      lines.push(`**delivery**: ${shop.deliveryMode()} (${DELIVERY[shop.deliveryMode()]})`);
      return interaction.reply(note(lines.join('\n')));
    }
    if (interaction.options.getSubcommand() === 'verify') return verify.command(interaction);
    if (interaction.options.getSubcommand() === 'tagrole') {
      const role = interaction.options.getRole('role');
      guild.set('tagRole', role ? role.id : null);
      if (!role) return interaction.reply(note('Tag role turned off. Nobody loses the role, the bot just stops handing it out.'));
      await interaction.reply(note(`Saved. Members wearing the server tag get <@&${role.id}>, and lose it when they take the tag off. Syncing now...`));
      const r = await require('./features/tag').syncRole(interaction.client);
      return interaction.followUp(note(r ? `Done: ${r.added} added, ${r.removed} removed. It re-checks every ${config.giveaways?.tagRoleSyncMinutes || 30} minutes.` : 'Could not read the member list. Check the bot can see members and its role is above the tag role.'));
    }
    if (interaction.options.getSubcommand() === 'delivery') {
      const mode = interaction.options.getString('mode');
      if (!shop.DELIVERY_MODES.includes(mode)) return interaction.reply(note(t('common.error')));
      setting.set('delivery.mode', mode);
      return interaction.reply(note(`Saved. From now on codes go: **${DELIVERY[mode]}**. The ticket always gets a delivery message without the codes. Staff never see codes either way.`));
    }
    guild.set('vouches', interaction.options.getChannel('vouches').id);
    guild.set('tickets', interaction.options.getChannel('tickets').id);
    guild.set('staffRole', interaction.options.getRole('staff_role').id);
    guild.set('staffLog', interaction.options.getChannel('staff_log').id);
    const sr = interaction.options.getRole('supplier_role');
    if (sr) guild.set('supplierRole', sr.id);
    const st = interaction.options.getChannel('supplier_tickets');
    if (st) guild.set('supplierTickets', st.id);
    const gen = interaction.options.getChannel('general');
    if (gen) setting.set('panelch.general', gen.id);
    const tr = interaction.options.getChannel('transcripts');
    if (tr) guild.set('transcripts', tr.id);
    for (const [opt, key] of [['staff_actions', 'logActions'], ['order_logs', 'logOrders'], ['supplier_logs', 'logSuppliers'], ['supplier_changes', 'logSupplierChanges'], ['credit_logs', 'logCredit']]) {
      const c = interaction.options.getChannel(opt);
      if (c) guild.set(key, c.id);
    }
    const ping = interaction.options.getRole('staff_actions_ping');
    if (ping) guild.set('actionsPingRole', ping.id);
    return interaction.reply(note('Saved. Now post panels with `/panel`.'));
  }

  if (name === 'panel') {
    const key = interaction.options.getString('name');
    await interaction.deferReply({ flags: 64 });
    const card = PANELS[key]();
    const msg = await interaction.channel.send(card.payload());
    for (const extra of card.followUps || []) await interaction.channel.send(extra.payload());
    if (key === 'shop') setting.set('panel.shop', `${interaction.channel.id}:${msg.id}`);
    panels.rememberService(key, interaction.channel.id, msg.id);
    setting.set(`panelch.${key}`, interaction.channel.id);
    return interaction.editReply(asEdit(note(`Posted the **${key}** panel.`)));
  }

  if (name === 'reload') {
    const n = content.load();
    await require('./capes').sync(interaction.client).catch(() => {});
    shop.refreshShop(interaction.client);
    panels.refreshServices(interaction.client).catch((e) => console.error('service panels', e.message));
    return interaction.reply(note(`${t('common.reloaded')} (${n} entries)`));
  }

  if (name === 'who') return suppliers.whoCommand(interaction);
  if (name === 'supply') return suppliers.command(interaction);
  if (name === 'funds') return funds.command(interaction);
  if (name === 'stats') return require('./features/stats').command(interaction);
  if (name === 'wallet') return require('./features/stats').walletCommand(interaction);
  if (name === 'vet') return vet.command(interaction);
  if (name === 'tokens') return tokens.command(interaction);
  if (name === 'codes') {
    if (!staff) return interaction.reply(note(t('common.no_permission')));
    const code = interaction.options.getString('code').trim();
    const row = codes.find(code);
    const masked = `…${code.slice(-5)}`;
    if (!row) return interaction.reply(note(`\`${masked}\` has never been listed.`));
    const p = products.get(row.product_id);
    const who = row.supplier_id === 'house' ? 'house stock' : `<@${row.supplier_id}>`;
    if (interaction.options.getSubcommand() === 'forget') {
      if (row.status === 'reserved') return interaction.reply(note(`\`${masked}\` is in open order #${row.order_id}. Close or expire that order first.`));
      if (!codes.forget(row.id)) return interaction.reply(note(`\`${masked}\` was sold on order #${row.order_id}, so its record stays. The buyer's Reveal button and any report need it.`));
      require('./features/shop').refreshShop(interaction.client);
      await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> cleared code #${row.id} (\`${masked}\`, ${p?.label}, ${row.status}, from ${who}).`).payload());
      return interaction.reply(note(`Cleared \`${masked}\` (was ${row.status}, ${p?.label}). It can be listed again.`));
    }
    const lines = [
      `**Code:** \`${masked}\` (#${row.id})`,
      `**Status:** ${row.status}`,
      `**Listed as:** ${p?.label || 'unknown'} at ${usd(row.price_cents)}`,
      `**From:** ${who}`,
      row.order_id ? `**Order:** #${row.order_id}` : null,
      `**Listed:** <t:${Math.floor(row.created_at / 1000)}:f>`,
    ].filter(Boolean);
    return interaction.reply(note(lines.join('\n')));
  }
  if (name === 'stealemoji') return require('./features/emoji').command(interaction);
  if (name === 'maintenance') return maintenance.command(interaction);
  if (name === 'shop') return shopswitch.command(interaction);
  if (name === 'layout') return maintenance.layoutCommand(interaction);

  if (name === 'product') {
    if (!staff) return interaction.reply(note(t('common.no_permission')));
    const sub = interaction.options.getSubcommand();
    if (sub === 'add') {
      const newName = interaction.options.getString('name').trim();
      const same = db.prepare('SELECT * FROM products WHERE name = ? COLLATE NOCASE').get(newName);
      if (same?.active) return interaction.reply(note(`**${same.name}** is already in the shop.`));
      if (same) products.setActive(same.id, true); // removed or hidden before: bring it back
      else products.add(newName, interaction.options.getString('emoji'), '');
      shop.refreshShop(interaction.client);
      panels.ensureCapeRoles(interaction.client).catch((e) => console.warn('Cape ping roles:', e.message));
      return interaction.reply(note(same ? `**${same.name}** is back in the shop.` : `Added **${newName}** to the shop.`));
    }
    if (sub === 'remove') {
      const pid = Number(interaction.options.getString('cape'));
      const p = products.get(pid);
      if (!p) return interaction.reply(note('No cape with that name.'));
      const busy = db.prepare(`SELECT COUNT(DISTINCT order_id) n FROM codes WHERE product_id = ? AND status = 'reserved'`).get(pid).n;
      if (busy) return interaction.reply(note(`Can't remove **${p.label}** yet: it's in ${busy} open order(s). Wait for them to finish, or cancel them with \`/order cancel\`.`));
      const pulled = db.prepare(`SELECT supplier_id, COUNT(*) n FROM codes WHERE product_id = ? AND status IN ('available', 'review') GROUP BY supplier_id`).all(pid);
      db.prepare(`UPDATE codes SET status = 'removed' WHERE product_id = ? AND status IN ('available', 'review')`).run(pid);
      db.prepare(`UPDATE reviews SET status = 'rejected' WHERE product_id = ? AND status = 'open'`).run(pid);
      products.setActive(pid, false);
      shop.refreshShop(interaction.client);
      const total = pulled.reduce((a, r) => a + r.n, 0);
      for (const r of pulled.filter((x) => x.supplier_id !== 'house')) {
        const u = await interaction.client.users.fetch(r.supplier_id).catch(() => null);
        if (u) await u.send(asEdit(note(t('supply.cape_removed_dm', { count: r.n, product: p.name })))).catch(() => {});
      }
      await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> removed **${p.label}**. ${total} unsold code(s) returned.`).payload());
      return interaction.reply(note(`Removed **${p.label}** from the shop. ${total ? `${total} unsold code(s) went back to their suppliers (they can list them again if you bring the cape back with \`/product add\`).` : 'It had no unsold codes.'}`));
    }
    if (sub === 'hide') {
      products.setActive(Number(interaction.options.getString('cape')), false);
      shop.refreshShop(interaction.client);
      return interaction.reply(note('Cape hidden.'));
    }
    if (sub === 'checkname') {
      const pid = Number(interaction.options.getString('cape'));
      const p = products.get(pid);
      if (!p) return interaction.reply(note('No cape with that name.'));
      const name = interaction.options.getString('name').trim();
      db.prepare('UPDATE products SET check_name = ? WHERE id = ?').run(name, pid);
      return interaction.reply(note(`Codes listed as **${p.label}** must now unlock **${name}** when checked.`));
    }
    if (sub === 'stock') {
      const rows = db.prepare(`SELECT p.id AS pid, p.name, c.supplier_id, COUNT(*) n, MIN(c.price_cents) lo, MAX(c.price_cents) hi
        FROM codes c JOIN products p ON p.id = c.product_id WHERE c.status = 'available'
        GROUP BY p.id, c.supplier_id ORDER BY p.name, lo`).all();
      const lines = rows.map((r) => `**${products.get(r.pid)?.label || r.name}** · ${r.supplier_id === 'house' ? 'House' : `<@${r.supplier_id}>`} · ${r.n} codes · ${usd(r.lo)}${r.hi !== r.lo ? `-${usd(r.hi)}` : ''}`);
      const body = rows.length ? capLines(lines) : 'No stock.';
      return interaction.reply(note(body));
    }
  }

  if (name === 'order') {
    if (!staff) return interaction.reply(note(t('common.no_permission')));
    const sub = interaction.options.getSubcommand();
    if (sub === 'vouch') return shop.staffVouch(interaction);
    let id = interaction.options.getInteger('id');
    if (sub === 'cancel' && !id) {
      const buyer = interaction.options.getUser('buyer');
      if (!buyer) return interaction.reply(note('Give an order number or a buyer.'));
      const open = orders.openFor(buyer.id);
      if (!open) return interaction.reply(note(`<@${buyer.id}> has no open order.`));
      id = open.id;
    }
    const o = orders.get(id);
    if (!o) return interaction.reply(note('No order with that number.'));
    if (sub === 'cancel') {
      if (o.status !== 'pending' || !orders.release(o.id, 'cancelled')) return interaction.reply(note(`Order #${o.id} is ${orders.get(o.id).status}, only open orders can be cancelled.`));
      shop.refreshShop(interaction.client);
      const ch = o.channel_id && (await interaction.client.channels.fetch(o.channel_id).catch(() => null));
      if (ch && o.message_id) {
        const msg = await ch.messages.fetch(o.message_id).catch(() => null);
        if (msg) await msg.edit({ ...asEdit(shop.orderCard(orders.get(o.id), 'order.status_cancelled').payload()), attachments: [] }).catch(() => {});
      }
      await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> cancelled order #${o.id} for ${buyerTag(o.user_id)}.`).payload(), 'orders');
      const creditBack = (o.credit_cents || 0) > 0;
      const cryptoSeen = Boolean(o.pay_seen_at) && ((o.crypto_cents || 0) > 0 || !creditBack);
      return interaction.reply(note(`Cancelled order #${o.id}. Its codes are back on sale and ${buyerTag(o.user_id)} can open a new one.${creditBack ? ' Their Capeify Credit was returned.' : ''}${cryptoSeen ? ` A payment was already seen on it, so refund that by hand.${o.source === 'web' ? ' Their order page tells them they are owed it and to press Get staff or join the Discord.' : ''}` : ''}`));
    }
    if (sub === 'info') {
      const cs = codes.forOrder(id);
      const capeOf = (c) => (o.items ? `${products.get(c.product_id)?.name || 'cape'}  ` : ''); // which code is which, when the order mixes capes
      const sold = shop.orderCodes(id).map((c) => c.id); // the numbers the buyer sees, and the ones /order replace takes
      if (ansi.enabled()) {
        const stColor = o.status === 'delivered' ? ansi.green : o.status === 'pending' ? ansi.yellow : ansi.red;
        const codeColor = (st) => (st === 'sold' || st === 'available' ? ansi.green(st) : st === 'reserved' ? ansi.yellow(st) : ansi.red(st));
        const rows = [
          `Order   #${o.id}  ${stColor(o.status)}`,
          `Item    ${o.quantity}x ${orders.capeName(o, 'name')}  ${usdExact(o.total_cents)} in ${o.coin.toUpperCase()}`,
          `Payment ${o.provider || '-'} ${o.payment_id || ''}`.trimEnd(),
          ...cs.map((c) => `${sold.includes(c.id) ? `${sold.indexOf(c.id) + 1}.` : 'Never sent:'} ${codeColor(c.status)}  ${capeOf(c)}${usd(c.price_cents)}  ${c.supplier_id === 'house' ? 'House' : `supplier ${c.supplier_id}`}`),
        ];
        const cardColor = o.status === 'delivered' ? ansi.NEON.green : o.status === 'pending' ? ansi.NEON.yellow : ansi.NEON.red;
        return interaction.reply(new Card().color(cardColor).text([
          `### Order #${o.id}`,
          `Buyer: ${buyerTag(o.user_id)}${o.channel_id ? ` · Ticket: <#${o.channel_id}>` : ''}`,
          ansi.block(rows),
        ].join('\n')).payload({ ephemeral: true }));
      }
      return interaction.reply(note([
        `### Order #${o.id}`,
        `Buyer: ${buyerTag(o.user_id)}, status: **${o.status}**`,
        `${o.quantity}x ${orders.capeName(o, 'name')}, ${usdExact(o.total_cents)} in ${o.coin.toUpperCase()}`,
        `Payment: ${o.provider || '-'} ${o.payment_id || ''}`,
        o.channel_id ? `Ticket: <#${o.channel_id}>` : '',
        cs.map((c) => `${sold.includes(c.id) ? `${sold.indexOf(c.id) + 1}.` : 'Never sent:'} ${c.status} · ${capeOf(c)}${usd(c.price_cents)} · ${c.supplier_id === 'house' ? 'House' : `<@${c.supplier_id}>`}`).join('\n'),
      ].filter(Boolean).join('\n')));
    }
    if (sub === 'recheck') {
      if (shopSwitch.paused()) return interaction.reply(note(shop.PAUSED_TEXT));
      await interaction.reply(note(`Checking the payment for order #${id}.`));
      const r = await shop.recheck(interaction.client, id, { canMarkPaid: guild.canMarkPaid(interaction.user) });
      const owner = `<@${[...guild.MARK_PAID][0]}>`;
      const coin = o.coin.toUpperCase();
      const reached = o.source === 'web' || Boolean(orders.get(id).told_at);
      const watched = o.created_at > Date.now() - 24 * 3600000; // the bot looks at ended orders by itself for a day
      const text = {
        delivered: reached ? `The payment is there. Order #${id} is delivered and ${buyerTag(o.user_id)} has their codes.`
          : `The payment is there and order #${id} is marked delivered, but the bot couldn't reach ${buyerTag(o.user_id)}. Ask them to turn on DMs, then run \`/order deliver id:${id}\` to send the codes.`,
        delivered_before: `Order #${id} was already delivered. To send ${buyerTag(o.user_id)} the same codes again, run \`/order deliver id:${id}\`.`,
        waiting: `No ${coin} payment found for order #${id}. It expected **${o.pay_amount} ${coin}** to \`${o.pay_address}\`. If the buyer has a transaction, compare the address and amount with these. A payment sent in the last few minutes may not show yet.`,
        confirming: `The payment is there but not confirmed yet. Order #${id} is open, its codes are held, and it delivers by itself once the payment confirms.`,
        partial: `Only part of the payment arrived. Order #${id} is open and its codes are held. ${buyerTag(o.user_id)} can send the rest to the same address.`,
        no_stock: `The payment is there, but there's no stock left at the price they paid. Refund ${buyerTag(o.user_id)}, or ask ${owner} to run this again once there's stock.`,
        no_stock_yet: `The payment is there but not confirmed yet, and there's no stock to hold at the price they paid. ${watched ? 'If stock comes back the bot delivers it once it confirms.' : `Once it's confirmed and there's stock, ask ${owner} to run this again.`} If not, refund ${buyerTag(o.user_id)}.`,
        no_stock_partial: `Only part of the payment arrived, and there's no stock to hold at the price they paid. Refund the part that came in to ${buyerTag(o.user_id)}.`,
        short: t('order.force_short', { id }),
        held: `The payment is there, but the order is on hold for its code check. Run \`/order deliver id:${id} force:true\` to send it anyway once you've checked the code.`,
        maybe_refunded: `There is a payment for order #${id}, but staff were already told about it, so it may have been refunded. Only ${owner} can deliver it now.`,
        not_crypto: `Order #${id} has no crypto payment to check.`,
        credit_returned: `Order #${id} was part paid with credit, and that credit went back to ${buyerTag(o.user_id)} when it ended. It can't be reopened. Check the wallet for the ${coin} part and refund it if it came in.`,
        too_old: `Order #${id} is over a day old, and ${coin} payments can't be matched to an order that old. Check the wallet, then ask ${owner} to deliver it.`,
        unreachable: `The ${coin} payment services aren't answering right now. Try again in a few minutes.`,
        paused: shop.PAUSED_TEXT,
        busy: `The bot is already working on order #${id}. Check \`/order info id:${id}\` in a minute.`,
      }[r] || `Order #${id} changed while this ran. Check \`/order info id:${id}\`.`;
      if (!['waiting', 'delivered_before', 'not_crypto', 'unreachable', 'busy'].includes(r)) {
        await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> rechecked the payment for order #${id}. ${text}`).payload(), 'orders');
      }
      return interaction.editReply(asEdit(note(text)));
    }
    if (sub === 'deliver') {
      if (shopSwitch.paused()) return interaction.reply(note(shop.PAUSED_TEXT));
      if (o.status === 'delivered') {
        if (o.source === 'web') return interaction.reply(note("Already delivered. Website orders show their codes on the buyer's order page."));
        // The bot can stop, or Discord can refuse the DM and the ticket note, after the codes are sold: send the same codes again, to the buyer only.
        const sent = await shop.sendCodesToBuyer(interaction.client, o, { title: t('order.dm_intro', { id: o.id }), dmLines: shop.codeLines(o.id) });
        await interaction.reply(note(`Already delivered. Sent the same codes to ${buyerTag(o.user_id)} again (DM and a Reveal button in the ticket). Staff can't see them.`));
        if (sent.reached) await shop.askForVouch(interaction.client, o, sent.ticket);
        return;
      }
      if (!guild.canHandDeliver(interaction.user, o)) return interaction.reply(note(t('common.mark_paid_only', { user: [...guild.MARK_PAID][0] })));
      if (o.status !== 'pending' && !orders.rereserve(id)) return interaction.reply(note('Not enough stock to deliver this order at the price they paid.'));
      await interaction.reply(note('Delivering.'));
      const r = await shop.deliver(interaction.client, id, { force: interaction.options.getBoolean('force') ?? false });
      if (r === 'delivered') return interaction.editReply(asEdit(note(`Delivered order #${id}.`)));
      if (r === 'short') return interaction.editReply(asEdit(note(t('order.force_short', { id }))));
      if (r === 'taken_back') return interaction.editReply(asEdit(note(shop.takenBackText(id))));
      if (r === 'held') return interaction.editReply(asEdit(note(`Order #${id} is on hold: a code failed the check. Run \`/order deliver id:${id} force:true\` to send it anyway once you've checked the code.`)));
      return interaction.editReply(asEdit(note(`Order #${id} was already delivered or changed while this ran. Check \`/order info id:${id}\`.`)));
    }
    if (sub === 'replace') {
      if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
      const r = shop.replaceCode(id, interaction.options.getInteger('code'));
      if (r.error && !r.bad) return interaction.reply(note(r.error));
      if (r.supplier !== 'house') await suppliers.warnOpenPayouts(interaction.client, r.supplier);
      if (r.error) {
        // Nothing to swap in: the code is flagged and the supplier's share is back, so the buyer is owed a refund.
        await vet.refundOwed(interaction.client, o, r.bad.price_cents, { codeId: r.bad.id, actorId: interaction.user.id });
        return interaction.reply(note(`There's no other code at that price or less, so the buyer is owed a refund of ${usd(r.bad.price_cents)}. ${o.source === 'web' ? `They haven't been messaged, because it's a website order. Reach them through the Discord by order number: their order page says they are owed a refund and to give #${o.id}. It's in staff-actions too.` : "They've been told, and it's in staff-actions."}${r.clawed ? " The supplier's share was taken back." : ''}`));
      }
      // The new code goes to the buyer only (DM + Reveal button, or their order page). Staff never see it.
      const sent = await shop.sendCodesToBuyer(interaction.client, o, { title: t('order.replacement_title', { id: o.id }), dmLines: [t('order.delivered_code', { n: r.n, code: r.code })] });
      let deliveryNote = '';
      if (o.source === 'web') deliveryNote = ` Updated on their website order page${sent.mailed ? ' and emailed' : ''}.`;
      else if (!sent.reached) deliveryNote = ' Could not reach the buyer by DM or ticket: run `/order deliver` once their DMs are open.';
      shop.refreshShop(interaction.client);
      if (r.soldTo) await shop.tellSupplierSold(interaction.client, r.soldTo, o.id);
      return interaction.reply(note(`Replaced. ${r.clawed ? "The bad code's supplier share was clawed back." : r.supplier === 'house' ? 'Bad code was house stock.' : 'The bad code had no supplier money left to take back.'}${deliveryNote}`));
    }
  }

  if (name === 'balance') return interaction.reply(require('./features/credit').balanceCard(interaction.user.id));
  if (name === 'topup') return interaction.reply(require('./features/giftcards').topupPickerCard(interaction.user.id));
  if (name === 'pay') return require('./features/credit').handlePayCommand(interaction);
  if (name === 'allocate') return require('./features/credit').handleAllocateCommand(interaction);
  if (name === 'credit') return require('./features/credit').handleCreditCommand(interaction);
  if (name === 'giveaway') {
    if (sub === 'cancel') return panels.cancelGiveaway(interaction, interaction.options.getInteger('id'));
    if (sub === 'reroll') return panels.rerollGiveaway(interaction, interaction.options.getInteger('id'));
    if (sub === 'check') return panels.checkGiveaway(interaction, interaction.options.getInteger('id'));
    if (sub === 'member') return panels.giveawayMember(interaction);
    return panels.startGiveaway(interaction);
  }
}

async function autocomplete(interaction) {
  const q = String(interaction.options.getFocused() || '').toLowerCase();
  const list = products.all().filter((p) => p.name.toLowerCase().includes(q)).slice(0, 25);
  return interaction.respond(list.map((p) => ({ name: p.name.slice(0, 100), value: String(p.id) })));
}

module.exports = { defs, run, autocomplete, PANELS };
