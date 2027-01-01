#!/usr/bin/env node
// Checks the payment matching rules in Payments.tla against the code as it is now.
//
//   npm run verify:payments
//
// See verify/tlc.js for what it does and its exit codes.
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Payments',
  scope: 'CONSTANTS Orders = {o1, o2}  TxIds = {p1, p2}  MaxDay = 2  None = none',
  extra: ['SYMMETRY Symmetry'],
  scopeWords: '2 orders on one shared address, 2 payments, 3 days',
  FN: {
    claim: ['src/payments/wallet.js', /^function claim\(txid, orderId\)/],
    matches: ['src/payments/wallet.js', /^const matches = /, 1],
    checkEvm: ['src/payments/wallet.js', /^async function checkEvm\(/],
    checkSol: ['src/payments/wallet.js', /^async function checkSol\(/],
    pickTag: ['src/payments/wallet.js', /^function pickTag\(/],
    strays: ['src/payments/wallet.js', /^async function strays\(/],
    watchable: ['src/db.js', /^\s+watchable: \(\) =>/, 4],
    actOnCheck: ['src/features/shop.js', /^async function actOnCheck\(/],
  },
  GUARDS: {
    G_CLAIM_ONCE: [['claim', 'if (seen) return seen.order_id === orderId;']],
    G_MATCH_WINDOW: [['matches', 'got >= want && got < want + stepOf(coin)']],
    G_SINCE: [['checkEvm', 'Number(r.timeStamp) >= since'], ['checkSol', '(s.blockTime && s.blockTime < since)) continue;']],
    G_TAG_KEEPS_ENDED: [['pickTag', "OR (status IN ('expired', 'cancelled', 'paid_no_stock'"]],
    G_TAG_KEEPS_DELIVERED: [['pickTag', "'paid_no_stock', 'delivered') AND created_at > ?))"]],
    G_WATCH_ENDED: [['watchable', "OR (status = 'expired' AND created_at > ?)"], ['watchable', "OR (status = 'cancelled' AND pay_seen_at IS NULL AND created_at > ?))"]],
    G_LATE_ALERT: [['actOnCheck', 'const k = `latepay.${o.id}`;'], ['actOnCheck', "there's no stock to hold for it at the price they paid"]],
    G_STRAY_ANY: [['strays', 'const ref = mine.length ? mine :']],
  },
  RULES: {
    OnePaymentOneOrder: 'each payment counts for at most one order',
    PaidInFull: 'an order is only delivered after a payment of at least its amount',
    RightOrder: 'a payment of the right amount, sent within a day of its order, never completes a different order',
    LateNeverDropped: 'a payment is never silently dropped: it is matched, or posted to staff, and a late one with no stock reaches staff',
  },
  SAY: {
    Start: 'No orders, nothing sent',
    Open: 'order x is made and gets the smallest free amount tag (pickTag)',
    EndsUnpaid: 'order x expires or the buyer cancels it, unpaid',
    StaffCancels: 'staff run /order cancel on order x',
    BuyerSends: 'payment x is sent to the shop address',
    Confirms: 'payment x confirms on the chain',
    DayPasses: '24 hours pass (day x starts)',
    Poll: 'pollPayments checks order x, finds a matching payment and acts on it',
    Strays: 'reportStrays looks for unmatched payments of the last day',
  },
  describe(v) {
    const ords = Object.entries(v.os).map(([id, o]) => `${id} ${o.st}${o.st !== 'none' ? ` tag ${o.tag} day ${o.born}${o.seen ? ' seen' : ''}${o.alert ? ' staff told' : ''}` : ''}`);
    const txs = Object.entries(v.tx).map(([id, t]) => (t.sent ? `${id} ${t.kind} for ${t.for} day ${t.day}${t.final ? ' confirmed' : ''}${v.claimed[id] !== 'none' ? ` taken by ${v.claimed[id]}` : ''}` : null)).filter(Boolean);
    return `day ${v.day}; ${ords.join(', ')}${txs.length ? `; ${txs.join(', ')}` : ''}`;
  },
});
