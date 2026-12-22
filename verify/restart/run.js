#!/usr/bin/env node
// Checks the crash and restart rules in Restart.tla against the code as it is now.
//
//   npm run verify:restart
//
// See verify/tlc.js for what it does and its exit codes.
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Restart',
  scope: 'CONSTANTS MaxCrash = 1  MaxFails = 2',
  scopeWords: '1 order, 1 crash at any await, up to 2 failed Discord sends',
  FN: {
    ready: ['src/index.js', /^client\.once\(Events\.ClientReady/],
    clearHalfOpened: ['src/features/shop.js', /^function clearHalfOpened\(/],
    halfOpened: ['src/db.js', /^\s+halfOpened: \(before\) =>/, 2],
    openOrderNow: ['src/features/shop.js', /^async function openOrderNow\(/],
    deliver: ['src/features/shop.js', /^async function deliver\(/],
    handOver: ['src/features/shop.js', /^async function handOver\(/],
    watchable: ['src/db.js', /^\s+watchable: \(\) =>/, 4],
    commandsRun: ['src/commands.js', /^async function run\(interaction\)/],
  },
  GUARDS: {
    G_SAVE_BEFORE_CARD: [['openOrderNow', 'orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId', 'await channel.send(orderCard(fresh']],
    G_SOLD_BEFORE_DM: [['deliver', 'const res = orders.fulfill(orderId);', 'await handOver(client, o)'], ['handOver', 'await sendPrivately(client, o,']],
    G_WATCH_PENDING: [['watchable', "WHERE payment_id IS NOT NULL AND (status = 'pending'"]],
    G_CLEAR_HALF: [
      ['ready', 'await shop.clearHalfOpened(client)'],
      ['clearHalfOpened', "for (const o of stuck) orders.release(o.id, 'cancelled', { unpaid: true });"],
      ['halfOpened', "status = 'pending' AND channel_id IS NULL"],
    ],
    G_RESEND: [['commandsRun', "await shop.sendCodesToBuyer(interaction.client, o, { title: t('order.dm_intro', { id: o.id }), dmLines: shop.codeLines(o.id) });"]],
  },
  RULES: {
    CodesOnce: 'no code is sent twice: a restart never sells the order a second set',
    SoldBeforeSent: 'codes never reach the buyer before they are marked sold',
  },
  LIVE: {
    PaidGetsCodes: 'eventually, a paid order\'s buyer has their codes (DM or Reveal button), or staff are told there is no stock',
    HalfOpenEnds: 'eventually, an order stuck half set up is cancelled or finished, so its code goes back',
  },
  SAY: {
    Start: 'Bot running, no order yet',
    Crash: 'the bot stops (crash, deploy, restart): every await in flight is lost',
    Restart: 'the bot starts again (clearHalfOpened runs)',
    BuyerOpens: 'buyer presses Open order: orders.reserve, then the first code check',
    OpenScreened: 'the first code check answers',
    OpenTicketMade: 'the ticket channel is made; provider.create runs',
    OpenPaymentMade: 'provider.create answers: payment id and channel saved',
    OpenCardSent: 'the order card with the address is posted',
    BuyerPays: 'the buyer pays',
    Expire: 'the order expires (or is cancelled) unpaid',
    StaffForce: 'staff press Force: deliver(force) sells the codes',
    StaffResends: 'staff run /order deliver on the delivered order',
    ResendDM: "the re-send DM goes out (or the buyer's DMs are closed)",
    ResendNote: 'the re-send Reveal note goes in the ticket (or the send fails)',
    Poll: 'pollPayments sees the payment and starts deliver() (rereserve or paid_no_stock if it had ended)',
    DeliverScreened: 'the second code check answers: orders.fulfill sells the codes (or hold for staff)',
    DeliverCardEdited: 'the order card is edited to Paid',
    DeliverDM: "the codes DM goes out (or the buyer's DMs are closed)",
    DeliverSells: 'orders.fulfill sells the codes',
    DeliverNote: 'the delivered card with the Reveal button goes in the ticket (or the send fails)',
  },
  describe(v) {
    const busy = [['open', v.opc], ['deliver', v.dpc], ['resend', v.rpc]].filter(([, p]) => p !== 'idle').map(([k, p]) => `${k} at ${p}`);
    return `${v.up ? 'up' : 'DOWN'}; order ${v.st}${v.hold ? ' held' : ''}${v.seen ? ' seen' : ''}, chain ${v.chain}; buyer has ${v.dm || v.reveal ? [v.dm && 'DM', v.reveal && 'Reveal'].filter(Boolean).join('+') : 'no codes'}${busy.length ? `; ${busy.join(', ')}` : ''}`;
  },
});
