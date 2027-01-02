require('dotenv').config({ quiet: true });
const { Client, GatewayIntentBits, Events, REST, Routes, MessageFlags } = require('discord.js');
const config = require('../config.json');
const { t, asEdit, note, Card } = require('./ui');
const { orders, suppliers, trust } = require('./db');
const guild = require('./guild');
const commands = require('./commands');
const shop = require('./features/shop');
const supplierFeature = require('./features/suppliers');
const panels = require('./features/panels');
const payments = require('./payments');
const { routeFor } = require('./routes');

for (const k of ['DISCORD_TOKEN', 'CODE_SECRET']) {
  if (!process.env[k]) {
    console.error(`Missing ${k} in .env. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
}

// Work the bot was in the middle of when it stopped. Read before login, so nothing that starts now is mistaken for it.
const unfinished = { deliveries: orders.untold(), reports: trust.halfReports() };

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
  await panels.ensureCapeRoles(client).catch((e) => console.warn('Cape ping roles:', e.message));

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

  const safe = (fn) => () => fn().catch((e) => console.error(e));
  setInterval(safe(() => shop.pollPayments(client)), config.payments.pollSeconds * 1000);
  setInterval(safe(() => shop.expireOrders(client)), 60 * 1000);
  setInterval(safe(() => require('./features/cardwatch').watch(client)), 2 * 60 * 1000);
  setInterval(safe(() => require('./features/prices').flush(client)), 30 * 1000);
  setInterval(safe(() => shop.clearDeadTickets(client)), 5 * 60 * 1000);
  setInterval(safe(() => require('./features/trust').recheckHeld(client)), 60 * 1000);
  setInterval(safe(() => require('./features/trust').postMissingReports(client)), 60 * 1000);
  setInterval(safe(() => supplierFeature.watchPayouts(client)), 60 * 1000);
  setInterval(safe(() => supplierFeature.bumpPanels(client)), 60 * 60 * 1000);
  setInterval(safe(() => require('./features/stats').dailyRecap(client)), 10 * 60 * 1000);
  setInterval(safe(() => require('./credit/ledger').hourlyReconcile(client)), 60 * 60 * 1000);
  setInterval(safe(async () => {
    for (const id of suppliers.releaseMatured()) await supplierFeature.refreshPanel(client, id).catch(() => {});
    for (const id of trust.promote()) {
      await guild.log(client, new Card().text(`<@${id}> is now trusted. Listings skip review.`).payload(), 'suppliers');
      const { notifySupplier, holdNote } = require('./features/notify');
      await notifySupplier(client, id, t('supply.trusted_note', { holdnote: holdNote(trust.holdHours(id)) }));
    }
  }), 5 * 60 * 1000);
  try { await shop.clearHalfOpened(client); } catch (e) { console.error('clearHalfOpened', e); }
  await shop.finishDeliveries(client, unfinished.deliveries).catch((e) => console.error('finishDeliveries', e));
  await shop.finishCreditOrders(client).catch((e) => console.error('finishCreditOrders', e));
  await require('./features/trust').recoverReports(client, unfinished.reports).catch((e) => console.error('recoverReports', e));
  shop.refreshShop(client);
  shop.redoVouchCards(client).catch((e) => console.warn('Vouch cards:', e.message));
  shop.fillVouchNames(client).catch((e) => console.warn('Vouch names:', e.message));
  supplierFeature.refreshRulesCards(client).catch((e) => console.warn('Supplier rules:', e.message));

  try {
    const giftcards = require('./features/giftcards');
    require('./store/server').start({
      client,
      screen: (o) => shop.screenOrder(client, o, true, { maxTotalCents: o.total_cents }),
      provider: payments.active(),
      refresh: () => shop.refreshShop(client),
      log: (text) => guild.log(client, new Card().text(text).payload(), 'orders').catch(() => {}),
      alert: (text) => guild.log(client, new Card().text(text).payload(), 'actions').catch(() => {}),
      vouch: (o, comment) => shop.webVouch(client, o, comment),
      problem: (o, message) => shop.webProblem(client, o, message),
      onTopupSubmitted: (topup) => giftcards.postToOwnerQueue(client, topup),
      onTopupUpdated: (topup) => giftcards.updateOwnerCard(client, topup),
    });
    setInterval(safe(() => giftcards.checkQueueTimers(client)), 5 * 60 * 1000);
  } catch (e) {
    console.error('Website store failed to start:', e);
  }

  setInterval(safe(() => panels.endGiveaways(client)), 30 * 1000);
  setInterval(safe(() => panels.checkTagEntries(client)), 5 * 60 * 1000);
  const tag = require('./features/tag');
  setTimeout(safe(() => tag.syncRole(client)), 60 * 1000);
  const { syncStaffSellers } = require('./features/stats');
  const { catchUpCustomerRoles } = require('./features/tiers');
  safe(() => syncStaffSellers(client))();
  setInterval(safe(() => syncStaffSellers(client)), 10 * 60 * 1000);
  safe(() => catchUpCustomerRoles(client))();
  setInterval(safe(() => catchUpCustomerRoles(client)), 60 * 60 * 1000);
  setInterval(safe(() => shop.autoVouches(client)), 10 * 60 * 1000);
  setInterval(safe(() => tag.syncRole(client)), Math.max(5, config.giveaways?.tagRoleSyncMinutes || 30) * 60 * 1000);
});


client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) return await commands.autocomplete(interaction);
    if (interaction.isChatInputCommand()) return await commands.run(interaction);
    if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
      const handle = routeFor(interaction.customId);
      if (handle) return await handle(interaction);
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
