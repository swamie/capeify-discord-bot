// PR 2 tests: Credit + crypto split checkout, crypto minimum adjustment, expiry/cancel release,
// late crypto arrival after expiry (never deliver with one part, never reuse released credit), and split refunds.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cr2-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.CREDIT_OWNER_IDS = '192385710026784768,1225822912959742099';
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { db, products, codes, orders, suppliers, trust } = require('../src/db');
const guild = require('../src/guild');
const codecheck = require('../src/codecheck');
const creditConfig = require('../src/credit/config');
const creditLedger = require('../src/credit/ledger');
require('../src/credit/giftcards');
const shop = require('../src/features/shop');
const trustFeature = require('../src/features/trust');

const OWNER1 = '192385710026784768';
const SUP = '333333333333333333';
codecheck.checkOrder = async (id) => ({ good: db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(id), bad: [], unknown: [] });
for (const k of ['logActions', 'logOrders', 'logSuppliers', 'logCredit', 'staffLog', 'tickets', 'staffRole']) guild.set(k, k);
suppliers.setStatus(SUP, 'approved');
trust.setTrusted(SUP, true);
const pid = products.all()[0].id;

let seq = 0;
const sent = [];
const words = (p) => JSON.stringify((p?.components || []).map((c) => (c.toJSON ? c.toJSON() : c))) + (p?.content || '');
const fakeChannel = (id) => ({
  id,
  send: async (p) => { sent.push({ to: id, text: words(p) }); return { id: `m${++seq}`, channelId: id }; },
  messages: { fetch: async () => ({ edit: async (p) => sent.push({ to: `edit:${id}`, text: words(p) }) }) },
  delete: async () => {},
});
const fakeClient = {
  channels: { fetch: async (id) => fakeChannel(id) },
  users: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ to: `dm:${id}`, text: words(p) }); return { id: `dm${++seq}` }; } }) },
};

beforeEach(() => {
  sent.length = 0;
  creditConfig.setGlobalFrozen(false);
  creditConfig.setSwitch('master', true);
  creditConfig.setSwitch('buying', true);
  creditConfig.setSwitch('split', true);
});

test('computeSplit reduces credit used when crypto remainder would fall below minimum ($1.00)', () => {
  // $10.00 order, $9.50 available -> uses $9.00 credit + $1.00 crypto (adjusted = true)
  const s1 = shop.computeSplit(1000, 950);
  assert.deepEqual(s1, { creditCents: 900, cryptoCents: 100, adjusted: true, minCryptoCents: 100 });

  // $10.00 order, $6.00 available -> uses $6.00 credit + $4.00 crypto (adjusted = false)
  const s2 = shop.computeSplit(1000, 600);
  assert.deepEqual(s2, { creditCents: 600, cryptoCents: 400, adjusted: false, minCryptoCents: 100 });

  // $0.80 order <= $1.00 minimum -> cannot split
  assert.equal(shop.computeSplit(80, 50), null);
});

test('split order: reserve credit + crypto confirm delivers and captures credit in one tx; split refund caps crypto', async () => {
  const buyer = `sb${++seq}`;
  creditLedger.mint({ txKey: `sb-f-${++seq}`, userId: buyer, amountCents: 600, source: 'giftcard', giftcardId: 501, actorId: OWNER1 });
  codes.add(pid, SUP, 1000, [`SPLIT-${++seq}`]); // $10.00 + $0.75 fee = $10.75

  const res = orders.reserveSplitOrder(buyer, pid, 1, 'ltc', 600, 30);
  assert.ok(res.order);
  assert.equal(res.order.credit_cents, 600);
  assert.equal(res.order.crypto_cents, res.order.total_cents - 600);
  assert.equal(res.order.credit_state, 'reserved');
  assert.equal(creditLedger.getWallet(buyer).available_cents, 0);
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 600);

  // Crypto confirms -> fulfill captures reserved credit & marks delivered + applies 14-day giftcard hold
  const ful = orders.fulfill(res.order.id);
  assert.ok(ful && ful.order.status === 'delivered');
  assert.equal(ful.order.credit_state, 'captured');
  assert.equal(ful.shares[0].hold, 14 * 24);
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 0);

  // Refund bad code ($10.00): returns $6.00 credit automatically + $4.00 crypto owed (<= crypto_cents $4.75)
  const ref = await trustFeature.refundOwed(fakeClient, ful.order, 1000, { codeId: ful.codes[0].id, actorId: OWNER1 });
  assert.equal(ref.creditBack, 600);
  assert.equal(ref.cryptoBack, 400);
  assert.ok(ref.cryptoBack <= ful.order.crypto_cents);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 600);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('split order expired/cancelled releases credit once; late crypto never reuses released credit or delivers', () => {
  const buyer = `sbexp${++seq}`;
  creditLedger.mint({ txKey: `sbexp-f-${++seq}`, userId: buyer, amountCents: 500, source: 'award', actorId: OWNER1 });
  codes.add(pid, SUP, 1000, [`SPLIT-EXP-${++seq}`]);

  const res = orders.reserveSplitOrder(buyer, pid, 1, 'ltc', 500, 30);
  const oid = res.order.id;
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 500);

  // Order expires -> credit released once
  assert.equal(orders.release(oid, 'expired', { unpaid: true }), true);
  assert.equal(orders.get(oid).credit_state, 'released');
  assert.equal(creditLedger.getWallet(buyer).available_cents, 500);
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 0);

  // Late crypto arrives -> orders.rereserve MUST return false (never reuse released credit!)
  assert.equal(orders.rereserve(oid), false);
  // Even if someone tried calling orders.fulfill directly on a released split order, it refuses to deliver!
  const ful = orders.fulfill(oid);
  assert.ok(!ful || ful.short || ful.creditReleased);
  assert.equal(orders.get(oid).status, 'expired');
  assert.equal(creditLedger.getWallet(buyer).available_cents, 500);
  assert.equal(creditLedger.reconcile().ok, true);
});
