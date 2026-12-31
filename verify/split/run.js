#!/usr/bin/env node
// Checks credit + crypto split order races (crypto landing at expiry) in Split.tla against src/.
//   npm run verify:split
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Split',
  scope: 'CONSTANTS',
  scopeWords: '1 split order (credit reserved + crypto invoice), expiry racing with crypto confirmation',
  FN: {
    release: ['src/db.js', /^\s+release\(id, status/],
    rereserve: ['src/db.js', /^\s+rereserve\(id\) \{/],
    fulfill: ['src/db.js', /^\s+fulfill\(id\) \{/],
    captureOrder: ['src/credit/ledger.js', /^function captureOrder\(/],
    releaseOrder: ['src/credit/ledger.js', /^function releaseOrder\(/],
  },
  GUARDS: {
    G_RELEASE_UNPAID: [['release', "AND pay_seen_at IS NULL AND COALESCE(last_status, '') != 'check_hold'"]],
    G_NO_RERESERVE_CREDIT: [['rereserve', 'if ((o.credit_cents || 0) > 0) return false;']],
    G_FULFILL_NEEDS_RESERVED: [
      ['fulfill', "if (o.credit_state === 'released') return { order: o, codes: rows, creditReleased: true };"],
      ['captureOrder', 'if (held !== amountCents || w.reserved_cents < amountCents)'],
    ],
    G_TX_IDEMPOTENT: [
      ['captureOrder', 'const dup = checkIdempotent(txKey);'],
      ['releaseOrder', 'const dup = checkIdempotent(txKey);'],
    ],
  },
  RULES: {
    NeverNegative: 'credit balances never go below zero',
    DeliveredNeedsBothParts: 'a split order is never delivered unless both crypto confirmed and credit was captured',
    ReleasedCreditNeverReused: 'credit released on expiry/cancel is never captured or reused later',
    ReservedSpentOrReleased: 'reserved credit is either captured or released, never both',
  },
  SAY: {
    Start: 'Split order opened with $6 credit reserved and crypto invoice waiting',
    CryptoSeen: 'crypto payment spotted in mempool (pay_seen_at set)',
    CryptoConfirms: 'crypto payment confirms on-chain',
    Expire: 'expiry timer fires and releases codes + reserved credit',
    LateRereserve: 'late crypto attempts rereserve on expired split order',
    Deliver: 'deliver() captures reserved credit and delivers codes',
    LateNoStock: 'late crypto on expired split order marked paid_no_stock for staff refund',
  },
  describe(v) {
    return `ord=${v.ordStatus} credit=${v.creditState} avail=${v.avail} res=${v.res} crypto=${v.cryptoPaid ? 'paid' : v.paySeen ? 'seen' : 'waiting'}`;
  },
});
