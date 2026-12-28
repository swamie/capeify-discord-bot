// Looks after card orders once they are no longer simply waiting to be paid (src/payments/whop.js):
//   - closes the pay link of every order that ended or was delivered, until it works
//   - finds payments nobody is waiting for: a second one, or one on an order that ended
//   - finds refunds, chargebacks and early warnings of them, and keeps the supplier's share from being paid out
const { Card, usd, buyerTag, t } = require('../ui');
const { db, orders, setting, funds } = require('../db');
const payments = require('../payments');
const guild = require('../guild');

const DAY = 86400000;
const PAID_LOOK_BACK_MS = 3 * DAY;
const TAKEN_BACK_LOOK_BACK_MS = 180 * DAY; // a buyer's bank can take a payment back months later
const TAKEN_BACK_EVERY_MS = 10 * 60000;
const TELL_AFTER_MS = 55 * 60000;
const CLOSE_PER_LOOK = 20;

/** The order a payment belongs to. payment_id is "<checkout>:<variant>", both made for that one order. */
const orderOf = (p) => db.prepare(`SELECT * FROM orders WHERE coin = 'card' AND payment_id IS NOT NULL
  AND (substr(payment_id, instr(payment_id, ':') + 1) = ? OR substr(payment_id, 1, instr(payment_id, ':') - 1) = ? OR (? IS NULL AND ? IS NULL AND id = ?))`)
  .get(p.variant, p.checkout, p.variant, p.checkout, p.orderId);
const where = (o) => (o.source === 'web' ? 'Website order, so the buyer has no ticket.' : `${buyerTag(o.user_id)}${o.channel_id ? ` <#${o.channel_id}>` : ''}`);
const tell = (client, text) => guild.log(client, new Card().text(text).payload(), 'actions');
/** Posts once per key, and tries again next time if Discord didn't take it. */
async function tellOnce(client, key, text) {
  if (setting.get(key)) return;
  if (await tell(client, text)) setting.set(key, '1');
}

/** In the ticket. A website buyer reads it on their order page. */
async function tellBuyer(client, o, text) {
  const ch = o.source !== 'web' && o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) await ch.send({ ...new Card().text(text).payload(), allowedMentions: { users: [o.user_id] } }).catch(() => {});
}

/** The payment of this order was refunded in full or charged back. */
const moneyGone = (orderId) => Boolean(setting.get(`cardgone.${orderId}`));

// Something that keeps failing is only noise in the log, so staff hear about it after an hour.
const failing = new Map();
async function attempt(client, what, fn) {
  try {
    await fn();
    failing.delete(what);
    return true;
  } catch (e) {
    const f = failing.get(what) || { since: Date.now(), told: false };
    failing.set(what, f);
    console.warn(`cards, ${what}: ${e.message}`);
    if (!f.told && Date.now() - f.since >= TELL_AFTER_MS) f.told = Boolean(await tell(client, `Card payments: the bot hasn't been able to ${what} for an hour (${e.message}). Check that the Whop key still works and has every permission listed in src/payments/whop.js.`));
    return false;
  }
}

/** The link of an order that is over must not take anyone's money. No time limit: it is tried until it works. */
async function closeLinks(prov) {
  const open = db.prepare(`SELECT * FROM orders o WHERE coin = 'card' AND provider = ? AND payment_id IS NOT NULL AND status != 'pending'
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'cardclosed.' || o.id AND value IS NOT NULL) ORDER BY id DESC LIMIT ?`).all(prov.name, CLOSE_PER_LOOK);
  let failed = null;
  for (const o of open) {
    try {
      if (orders.get(o.id).status === 'pending') continue; // a late payment opened it again meanwhile
      await prov.close(o);
      if (orders.get(o.id).status !== 'pending') setting.set(`cardclosed.${o.id}`, '1');
    } catch (e) { failed = e; }
  }
  if (failed) throw failed;
}

const POLL_HAD_TIME_MS = 10 * 60000;
/** pollPayments delivers most late payments by itself. This is for the ones it doesn't look at, or couldn't see. */
async function findExtraPayments(client, prov) {
  const perOrder = new Map();
  for (const p of await prov.recentPaid(Date.now() - PAID_LOOK_BACK_MS)) {
    const o = orderOf(p);
    if (o) perOrder.set(o.id, [...(perOrder.get(o.id) || []), p]);
  }
  for (const [id, paid] of perOrder) {
    const o = orders.get(id);
    if (o.status === 'delivered' && paid.length > 1) {
      await tellOnce(client, `paidtwice.${id}.${paid.length}`, `Order #${id} was paid ${paid.length} times by card and delivered once. Refund the extra payment in the Whop dashboard. ${where(o)}`);
    } else if (['expired', 'cancelled'].includes(o.status) && paid.some((p) => Date.now() - p.paidAt > POLL_HAD_TIME_MS)) {
      setting.set(`latepay.${id}`, '1'); // keeps the ticket, and the order page says a payment was seen
      if (!setting.get(`cardlate.${id}`)) await tellBuyer(client, o, t('order.card_late', { user: `<@${o.user_id}>`, id }));
      await tellOnce(client, `cardlate.${id}`, `Order #${id} is ${o.status}, but a card payment for it came in. Nothing was delivered. Refund it in the Whop dashboard, or use \`/order deliver id:${id}\`. ${where(o)}`);
    }
  }
}

/** Keeps whatever is still on hold for this order from being paid out. Returns the words for staff. */
function keepShare(o) {
  funds.holdOrder(o.id);
  funds.markStaffHold(o.id); // also when it was already frozen for a buyer's report, so settling the report doesn't free it
  const cents = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM ledger WHERE order_id = ? AND state = 'frozen'`).get(o.id).s;
  return cents ? ` The supplier's share (${usd(cents)}) is frozen. If the money comes back to you, \`/funds release order:${o.id}\` gives it to them.` : ' No supplier money was still on hold for it.';
}

const TEXT = {
  dispute: (o) => `**Chargeback.** The buyer of order #${o.id} (${usd(o.total_cents)}) asked their bank for the money back. Answer it in the Whop dashboard before its deadline.`,
  warning: (o) => `**Chargeback warning.** The bank of the buyer of order #${o.id} (${usd(o.total_cents)}) says a chargeback is coming. Refunding it in the Whop dashboard now can avoid the chargeback fee.`,
  claim: (o) => `**Refund claim.** The buyer of order #${o.id} (${usd(o.total_cents)}) asked Whop for their money back. Answer it in Whop's Resolution Center, or Whop decides without you.`,
  refund: (o) => `The card payment for order #${o.id} (${usd(o.total_cents)}) was refunded in full.`,
};
const EXTRA = { dispute: 'was charged back by their bank. Answer it in the Whop dashboard', warning: 'is about to be charged back', claim: 'has a refund claim open at Whop', refund: 'was refunded' };
async function handleTakenBack(client, prov, o, x) {
  // A refund can grow, so each amount counts as its own event.
  const key = `cardback.${x.kind}.${x.paymentId}${x.kind === 'refund' ? `.${x.whole ? 'all' : x.cents}` : ''}`;
  if (setting.get(key)) return;
  if (!x.whole) return tellOnce(client, key, `${usd(x.cents)} of the card payment for order #${o.id} (${usd(o.total_cents)}) was refunded. No supplier money was frozen for it. ${where(o)}`);
  // Paid twice, or a wrong amount next to the right one: the order itself is still paid for.
  if (o.status === 'delivered' && await prov.covered(o)) return tellOnce(client, key, `An extra card payment on order #${o.id} ${EXTRA[x.kind]}. The order's own payment is fine, so nothing was frozen. ${where(o)}`);
  if (['dispute', 'refund'].includes(x.kind)) setting.set(`cardgone.${o.id}`, x.kind);
  await tellOnce(client, key, `${TEXT[x.kind](o)}${keepShare(o)} ${where(o)}`);
}

let lastTakenBack = 0;
async function findTakenBack(client, prov) {
  if (Date.now() - lastTakenBack < TAKEN_BACK_EVERY_MS) return;
  const since = Date.now() - TAKEN_BACK_LOOK_BACK_MS;
  let all = true;
  for (const kind of prov.kinds) {
    all = (await attempt(client, `look for ${kind}s`, async () => {
      for (const x of await prov.takenBack(kind, since)) {
        const o = orderOf(x);
        if (o) await handleTakenBack(client, prov, o, x);
      }
    })) && all;
  }
  lastTakenBack = Date.now();
  if (all) setting.set('cards.watched', Date.now()); // the shares of card sales are only paid out while this is recent
}

/** The only payment was refunded or disputed before the code went out: the order ends, its codes go back, and everyone is told. */
async function takenBackBefore(client, o, editOrderCard) {
  if (orders.release(o.id, 'cancelled')) {
    setting.set(`cardback.before.${o.id}`, '1');
    await editOrderCard(client, orders.get(o.id), 'order.status_cancelled');
    require('./shop').refreshShop(client);
    await tellBuyer(client, o, t('order.card_back', { user: `<@${o.user_id}>`, id: o.id }));
  }
  await tellOnce(client, `cardbacktold.${o.id}`, `The card payment for order #${o.id} was refunded or disputed before its code went out. Nothing was delivered, the order is cancelled and its codes are back on sale. ${where(o)}`);
}

let watching = false;
/** Keeps running while cards are switched off, as long as the key is there: old card sales can still be charged back. */
async function watch(client) {
  const prov = payments.cardProvider();
  if (watching || !prov?.ready() || !db.prepare(`SELECT 1 FROM orders WHERE coin = 'card' LIMIT 1`).get()) return;
  watching = true;
  try {
    await attempt(client, 'close old pay links', () => closeLinks(prov));
    await attempt(client, 'look for late card payments', () => findExtraPayments(client, prov));
    await findTakenBack(client, prov);
  } finally {
    watching = false;
  }
}

module.exports = { watch, moneyGone, takenBackBefore, _test: { reset: () => { lastTakenBack = 0; failing.clear(); } } };
