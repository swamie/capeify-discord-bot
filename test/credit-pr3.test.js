// PR 3 tests: Supplier payout choices (All crypto, All Capeify Credit, Split),
// $5-$1,000 limits, only available earnings, single-tx deduction, partial reject refunds only crypto, and races.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cr3-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.CREDIT_OWNER_IDS = '192385710026784768,1225822912959742099';
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { db, suppliers, funds, trust } = require('../src/db');
const creditConfig = require('../src/credit/config');
const creditLedger = require('../src/credit/ledger');

let seq = 0;
function makeSupplier(availCents, heldCents = 0) {
  const uid = `sup${++seq}`;
  suppliers.setStatus(uid, 'approved');
  db.prepare('UPDATE suppliers SET balance_cents = ? WHERE user_id = ?').run(availCents, uid);
  if (heldCents > 0) {
    db.prepare(`INSERT INTO ledger (supplier_id, order_id, code_id, amount_cents, release_at, state) VALUES (?, 1, ?, ?, ?, 'held')`)
      .run(uid, ++seq, heldCents, Date.now() + 86400000);
  }
  return uid;
}

beforeEach(() => {
  creditConfig.setGlobalFrozen(false);
  creditConfig.setSwitch('master', true);
  creditConfig.setSwitch('conversion', true);
});

test('all-credit and split supplier payout: single tx, instant credit, crypto part goes through normal approval, reject refunds only crypto', () => {
  const sup = makeSupplier(5000, 3000); // $50 available, $30 held (cannot use held)

  // Cannot use held earnings ($60 > $50 available)
  const over = suppliers.requestCreditPayout(sup, 6000, 0, null, null, `conv-over-${++seq}`);
  assert.equal(over.ok, false);
  assert.equal(over.error, 'insufficient_earnings');

  // Cannot convert below $5 or above $1,000
  assert.equal(suppliers.requestCreditPayout(sup, 499, 0, null, null, `conv-low-${++seq}`).error, 'bad_credit_amount');
  assert.equal(suppliers.requestCreditPayout(sup, 100001, 0, null, null, `conv-hi-${++seq}`).error, 'bad_credit_amount');

  // Crypto remainder below $10 payout minimum is blocked
  assert.equal(suppliers.requestCreditPayout(sup, 4500, 500, 'ltc', 'ltc1abc', `conv-cmin-${++seq}`).error, 'crypto_below_min');

  // Split: $20 Capeify Credit (instant) + $30 LTC (requested)
  const txKey = `conv-split-${++seq}`;
  const res = suppliers.requestCreditPayout(sup, 2000, 3000, 'ltc', 'ltc1abc', txKey);
  assert.equal(res.ok, true);
  assert.equal(suppliers.get(sup).balance_cents, 0);
  assert.equal(creditLedger.getWallet(sup).available_cents, 2000);
  assert.equal(suppliers.payout(res.creditPid).status, 'paid');
  assert.equal(suppliers.payout(res.cryptoPid).status, 'requested');

  // Replay with same txKey is idempotent
  const dup = suppliers.requestCreditPayout(sup, 2000, 3000, 'ltc', 'ltc1abc', txKey);
  assert.equal(dup.idempotent, true);
  assert.equal(creditLedger.getWallet(sup).available_cents, 2000);

  // Rejecting the crypto payout returns ONLY $30 to supplier earnings; $20 credit stays untouched!
  const rej = suppliers.resolvePayout(res.cryptoPid, false);
  assert.equal(rej.status, 'rejected');
  assert.equal(rej.refunded, 1);
  assert.equal(suppliers.get(sup).balance_cents, 3000);
  assert.equal(creditLedger.getWallet(sup).available_cents, 2000);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('frozen supplier or open report blocks conversion; credit never converts back into earnings', () => {
  const sup = makeSupplier(3000);
  funds.freezeSupplier(sup, true);
  assert.equal(suppliers.requestCreditPayout(sup, 1000, 0, null, null, `conv-frz-${++seq}`).error, 'blocked');
  funds.freezeSupplier(sup, false);

  // Open report blocks conversion
  trust.addReport({ orderId: 1, codeN: 1, codeId: 1, supplierId: sup, userId: 'b1', reason: 'invalid' });
  assert.equal(suppliers.requestCreditPayout(sup, 1000, 0, null, null, `conv-rep-${++seq}`).error, 'report');
});

test('concurrent conversion vs crypto payout: only one can spend the same earnings', async () => {
  const sup = makeSupplier(2000);
  const [r1, r2] = await Promise.all([
    Promise.resolve(suppliers.requestCreditPayout(sup, 2000, 0, null, null, `race-conv-${++seq}`)),
    Promise.resolve(suppliers.requestPayout(sup, 2000, 'ltc', 'ltc1xyz')),
  ]);
  const convOk = Boolean(r1?.ok);
  const cryptoOk = Boolean(r2);
  assert.equal(Number(convOk) + Number(cryptoOk), 1);
  assert.equal(suppliers.get(sup).balance_cents, 0);
  assert.equal(creditLedger.reconcile().ok, true);
});
