#!/usr/bin/env node
// Checks the Capeify Credit ledger, order capture/release/refund, and concurrent /pay rules in Credit.tla.
//   npm run verify:credit
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Credit',
  scope: 'CONSTANTS',
  scopeWords: '2 users (A, B), 1 credit order (reserve/capture/release/refund), 2 concurrent /pay calls',
  FN: {
    postEntry: ['src/credit/ledger.js', /^function postEntry\(/],
    reserveForOrder: ['src/credit/ledger.js', /^function reserveForOrder\(/],
    captureOrder: ['src/credit/ledger.js', /^function captureOrder\(/],
    releaseOrder: ['src/credit/ledger.js', /^function releaseOrder\(/],
    refundOrder: ['src/credit/ledger.js', /^function refundOrder\(/],
    transfer: ['src/credit/ledger.js', /^function transfer\(/],
  },
  GUARDS: {
    G_TX_IDEMPOTENT: [
      ['reserveForOrder', 'const dup = checkIdempotent(txKey);'],
      ['captureOrder', 'const dup = checkIdempotent(txKey);'],
      ['releaseOrder', 'const dup = checkIdempotent(txKey);'],
      ['refundOrder', 'const dup = checkIdempotent(txKey);'],
      ['transfer', 'const dup = checkIdempotent(txKey);'],
    ],
    G_NON_NEGATIVE: [
      ['postEntry', 'if (next < 0) throw Object.assign(new Error'],
      ['transfer', 'if (fromW.available_cents < amountCents)'],
      ['reserveForOrder', 'if (w.available_cents < amountCents)'],
    ],
    G_CAPTURE_RESERVED: [
      ['captureOrder', "WHERE a.ref_type = 'order' AND a.ref_id = ? AND a.state = 'reserved'"],
      ['captureOrder', 'if (held !== amountCents || w.reserved_cents < amountCents)'],
    ],
    G_RELEASE_RESERVED: [
      ['releaseOrder', "WHERE ref_type = 'order' AND ref_id = ? AND state = 'reserved'"],
      ['releaseOrder', "UPDATE credit_lot_allocations SET state = 'released' WHERE id = ?"],
    ],
    G_REFUND_CAP: [
      ['refundOrder', 'if (amountCents > orderBal)'],
    ],
    G_DAILY_LIMIT: [
      ['transfer', 'if (usedToday + amountCents > dailyLimit)'],
    ],
  },
  RULES: {
    NeverNegative: 'credit balances (available, reserved, order) never go below zero',
    ConservationOfCredit: 'credit is conserved across all accounts: never created twice or lost',
    ReservedSpentOrReleasedNeverBoth: 'reserved credit for an order is either captured or released, never both',
    RefundAtMostOnce: 'an order is refunded at most once',
    PayLimitRespected: 'concurrent /pay transfers never exceed the rolling 24h daily limit',
  },
  SAY: {
    Start: 'User A starts with $30 credit, B has $0',
    ReserveOrder: 'x reserves $10 credit for an order',
    CaptureOrder: 'order capture takes reserved $10',
    ReleaseOrder: 'order cancel/release returns reserved $10',
    RefundOrder: 'order refund returns $10 credit',
    Pay: 'user A sends $15 via /pay (tx x)',
  },
  describe(v) {
    return `A=${v.avail?.A}/${v.res?.A} B=${v.avail?.B} ord=${v.ordState}(${v.ordCredit}) payUsed=${v.payUsed} refunds=${v.refundCount}`;
  },
});
