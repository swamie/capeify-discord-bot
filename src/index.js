require('dotenv').config({ quiet: true });
const { Client, GatewayIntentBits, Events, REST, Routes, MessageFlags } = require('discord.js');
const config = require('../config.json');
const { t, asEdit, note, Card } = require('./ui');
const { suppliers, trust } = require('./db');
const guild = require('./guild');
const commands = require('./commands');
const shop = require('./features/shop');
const supplierFeature = require('./features/suppliers');
const tiers = require('./features/tiers');
const panels = require('./features/panels');
const payments = require('./payments');

for (const k of ['DISCORD_TOKEN', 'CODE_SECRET']) {
  if (!process.env[k]) {
    console.error(`Missing ${k} in .env. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  const rest = new REST().setToken(process.env.DISCORD_TOKEN);
  const body = commands.defs.map((d) => d.toJSON());
  try {
    if (process.env.GUILD_ID) await rest.put(Routes.applicationGuildCommands(c.user.id, process.env.GUILD_ID), { body });
    else await rest.put(Routes.applicationCommands(c.user.id), { body });
    console.log(`Registered ${body.length} commands${process.env.GUILD_ID ? ' to your server' : ' globally'}`);
  } catch (e) {
    console.error('Command registration failed:', e.message);
  }

  if (config.payments.provider === 'wallet') {
    const gaps = payments.providers.wallet.missing();
    if (gaps.length) console.warn(`Wallet setup: these coins won't work until you fill in .env:\n  ${gaps.join('\n  ')}`);
  }
  if (config.payments.provider === 'nowpayments') {
    payments.providers.nowpayments.verifyCoins()
      .then((bad) => bad.length && console.warn(`NOWPayments doesn't recognise these coin codes, fix them in config.json: ${bad.join(', ')}`))
      .catch((e) => console.warn('Could not check NOWPayments coins:', e.message));
  }

  const capes = require('./capes');
  const syncEmojis = () => capes.sync(client).then((n) => n).catch((e) => console.warn('Cape emojis:', e.message));
  await syncEmojis().then((n) => console.log(`Cape emojis: ${n ?? 0} server emojis loaded`));
  setInterval(syncEmojis, 10 * 60 * 1000);

  const codecheck = require('./codecheck');
  if (codecheck.useMicrosoft()) {
    const ms = require('./checkers/microsoft');
    const n = ms.tokenCount();
    console.log(`Code checker: Microsoft, ${n} token(s) in ${ms.tokenFile}`);
    if (!n) console.warn('Code checker: no Microsoft tokens yet. Add them with /tokens add. Until then new listings go to staff review and paid orders wait for staff.');
    const tokens = require('./features/tokens');
    tokens.wireAlerts(client, guild.log);
    tokens.startHealthChecks();
  }

  // Background jobs start before anything optional, so a failure there can't stop payments being watched.
  const safe = (fn) => () => fn().catch((e) => console.error(e));
  setInterval(safe(() => shop.pollPayments(client)), config.payments.pollSeconds * 1000);
  setInterval(safe(() => shop.expireOrders(client)), 60 * 1000);
  // Listings the checker couldn't check: re-check them until they pass or fail.
  setInterval(safe(() => require('./features/trust').recheckHeld(client)), 60 * 1000);
  // Approved supplier payouts: spot the staff payment on its chain and mark the payout paid.
  setInterval(safe(() => supplierFeature.watchPayouts(client)), 60 * 1000);
  // Yesterday's sales recap in order logs, just after midnight UTC.
  setInterval(safe(() => require('./features/stats').dailyRecap(client)), 10 * 60 * 1000);
  setInterval(safe(async () => {
    // Money that just cleared its hold: redraw those desks so Cash out lights up.
    for (const id of suppliers.releaseMatured()) await supplierFeature.refreshPanel(client, id).catch(() => {});
    for (const id of trust.promote()) {
      await guild.log(client, new Card().text(`✅ <@${id}> is now a trusted supplier (${config.trust.trustedAfterSales} clean sales, no strikes). Their listings skip review.`).payload(), 'suppliers');
      await require('./features/notify').notifySupplier(client, id, t('supply.trusted_note', { hold: trust.holdHours(id) }));
    }
  }), 5 * 60 * 1000);
  try { await shop.clearHalfOpened(client); } catch (e) { console.error('clearHalfOpened', e); }
  shop.refreshShop(client); // redraw the shop panel, so text and price changes show right after a restart

  // Website store (off unless STORE_PORT is set). Same process and database as the Discord shop.
  try {
    require('./store/server').start({
      screen: (o) => shop.screenOrder(client, o, true),
      provider: payments.active(),
      refresh: () => shop.refreshShop(client),
      log: (text) => guild.log(client, new Card().text(text).payload(), 'orders').catch(() => {}),
      nameOf: (id) => { const u = client.users.cache.get(id); return u ? (u.globalName || u.username) : null; },
    });
  } catch (e) {
    console.error('Website store failed to start:', e);
  }

  setInterval(safe(() => panels.endGiveaways(client)), 30 * 1000);
  const tag = require('./features/tag');
  setTimeout(safe(() => tag.syncRole(client)), 60 * 1000);
  setInterval(safe(() => tag.syncRole(client)), Math.max(5, config.giveaways?.tagRoleSyncMinutes || 30) * 60 * 1000);
});

const ROUTES = [
  ['shop:', shop.handle],
  ['order:', shop.handle],
  ['vouch:', shop.handle],
  ['sup:', supplierFeature.handle],
  ['tiers:', tiers.handle],
  ['mm:', panels.handle],
  ['tk:', panels.handle],
  ['gw:', panels.handle],
  ['rr:', panels.handle],
  ['support:', panels.handle],
  ['funds:', require('./features/funds').handle],
  ['rep:', require('./features/trust').handle],
  ['vet:', require('./features/trust').handle],
  ['tokens:', require('./features/tokens').handle],
];

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) return await commands.autocomplete(interaction);
    if (interaction.isChatInputCommand()) return await commands.run(interaction);
    if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
      const route = ROUTES.find(([p]) => interaction.customId.startsWith(p));
      if (route) return await route[1](interaction);
    }
  } catch (e) {
    console.error(`Interaction ${interaction.customId || interaction.commandName} failed:`, e);
    const payload = note(t('common.error'));
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else if (interaction.isRepliable()) await interaction.reply(payload).catch(() => {});
  }
});

process.on('unhandledRejection', (e) => console.error('Unhandled:', e));
client.login(process.env.DISCORD_TOKEN);
