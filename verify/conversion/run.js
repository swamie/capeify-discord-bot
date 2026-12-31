#!/usr/bin/env node
// Checks supplier payout conversion vs concurrent crypto payout in Conversion.tla against src/db.js.
//   npm run verify:conversion
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Conversion',
  scope: 'CONSTANTS',
  scopeWords: '1 supplier ($50 earnings), concurrent split conversion ($20 credit + $30 crypto) vs $50 crypto payout, plus crypto reject',
  FN: {
    requestPayout: ['src/db.js', /^\s+requestPayout\(id, cents, coin, address\) \{/],
    requestCreditPayout: ['src/db.js', /^\s+requestCreditPayout\(id, creditCents, cryptoCents, coin, address, txKey\) \{/],
    resolvePayout: ['src/db.js', /^\s+resolvePayout\(pid, paid/],
  },
  GUARDS: {
    G_ATOMIC_TX: [
      ['requestCreditPayout', 'return tx(() => {'],
      ['requestPayout', 'return tx(() => {'],
    ],
    G_CHECK_EARNINGS: [
      ['requestCreditPayout', 'if (s.balance_cents < totalCents)'],
      ['requestPayout', 'if (!s || cents <= 0 || s.balance_cents < cents) return null;'],
    ],
    G_IDEMPOTENT_CONV: [
      ['requestCreditPayout', "const existing = db.prepare('SELECT result_json FROM credit_tx WHERE tx_key = ?').get(txKey);"],
    ],
    G_REJECT_CRYPTO_ONLY: [
      ['resolvePayout', "if (!p || !['requested', 'approved'].includes(p.status)) return null;"],
      ['requestCreditPayout', "VALUES (?, ?, 'credit', 'capeify-credit', 'paid', ?, ?)"],
    ],
  },
  RULES: {
    EarningsNeverNegative: 'supplier earnings and credit balances never go below zero',
    NoDoubleCashout: 'earnings + credit + open crypto payout + paid crypto always equals initial earnings',
    CreditNeverBecomesEarnings: 'once earnings convert to credit, credit never turns back into earnings even if the crypto part is rejected',
  },
  SAY: {
    Start: 'Supplier has $50 available earnings, $0 credit',
    SplitConvert: 'supplier converts $20 to credit + requests $30 crypto payout',
    FullCryptoPayout: 'supplier requests $50 full crypto payout',
    PayCrypto: 'owners pay the crypto payout',
    RejectCrypto: 'owners reject the crypto payout (returns only crypto part to earnings)',
  },
  describe(v) {
    return `earnings=${v.earnings} credit=${v.creditBal} openCrypto=${v.cryptoPayout} paidCrypto=${v.cryptoPaid}`;
  },
});
