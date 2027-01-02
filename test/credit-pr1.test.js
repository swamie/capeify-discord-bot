// PR 1 tests: append-only credit ledger, FIFO provenance, full-credit checkout, /balance, /pay,
// higher /pay limits, owner awards/removals, freezes, credit giveaways, reconciliation, and abuse cases.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cr1-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.CREDIT_OWNER_IDS = '192385710026784768,1225822912959742099';
delete process.env.CREDIT_TESTERS;
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { db, products, codes, orders, suppliers, trust, setting } = require('../src/db');
const guild = require('../src/guild');
const codecheck = require('../src/codecheck');
const creditConfig = require('../src/credit/config');
const creditLedger = require('../src/credit/ledger');
require('../src/credit/giftcards');
const creditFeature = require('../src/features/credit');
const shop = require('../src/features/shop');
const panels = require('../src/features/panels');
const trustFeature = require('../src/features/trust');

const OWNER1 = '192385710026784768';
const OWNER2 = '1225822912959742099';
const ADMIN_NON_OWNER = '999999999999999999';
const ALICE = '111111111111111111';
const BOB = '222222222222222222';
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
  guildId: 'g1',
  send: async (p) => { sent.push({ to: id, text: words(p) }); return { id: `m${++seq}`, channelId: id }; },
  messages: { fetch: async () => ({ edit: async (p) => sent.push({ to: `edit:${id}`, text: words(p) }) }) },
  delete: async () => {},
});
const fakeClient = {
  channels: { fetch: async (id) => fakeChannel(id) },
  users: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ to: `dm:${id}`, text: words(p) }); return { id: `dm${++seq}` }; } }) },
  guilds: { fetch: async () => ({ id: 'g1', roles: { everyone: { id: 'e' } }, channels: { cache: new Map(), create: async () => fakeChannel(`t${++seq}`) } }) },
};

beforeEach(() => {
  sent.length = 0;
  process.env.CREDIT_OWNER_IDS = `${OWNER1},${OWNER2}`;
  creditConfig.setGlobalFrozen(false);
  creditConfig.setSwitch('master', true);
  creditConfig.setSwitch('buying', true);
  creditConfig.setSwitch('pay', true);
});

test('owner check: strict ID only, empty env denies everyone, admin non-owner denied', () => {
  assert.equal(creditConfig.isOwner(OWNER1), true);
  assert.equal(creditConfig.isOwner(OWNER2), true);
  assert.equal(creditConfig.isOwner(ADMIN_NON_OWNER), false);

  const prev = process.env.CREDIT_OWNER_IDS;
  process.env.CREDIT_OWNER_IDS = '';
  assert.equal(creditConfig.isOwner(OWNER1), false);
  assert.equal(creditConfig.isOwner(OWNER2), false);
  const denied = creditLedger.ownerAward({ txKey: `no-owner-${++seq}`, ownerId: OWNER1, userId: ALICE, amountCents: 100, reason: 'test' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'not_owner');
  process.env.CREDIT_OWNER_IDS = prev;

  const adminDenied = creditLedger.ownerAward({ txKey: `admin-denied-${++seq}`, ownerId: ADMIN_NON_OWNER, userId: ALICE, amountCents: 100, reason: 'hack' });
  assert.equal(adminDenied.ok, false);
  assert.equal(adminDenied.error, 'not_owner');
});

test('strict cent parser rejects negative, zero, huge, >2 decimals, and text', () => {
  assert.equal(creditConfig.parseStrictCents('5'), 500);
  assert.equal(creditConfig.parseStrictCents('$12.50'), 1250);
  assert.equal(creditConfig.parseStrictCents('0.10'), 10);
  assert.equal(creditConfig.parseStrictCents('0'), null);
  assert.equal(creditConfig.parseStrictCents('-5'), null);
  assert.equal(creditConfig.parseStrictCents('1.234'), null);
  assert.equal(creditConfig.parseStrictCents('1e5'), null);
  assert.equal(creditConfig.parseStrictCents('99999999999'), null);
  assert.equal(creditConfig.parseStrictCents('abc'), null);
  assert.equal(creditConfig.parseStrictCents('NaN'), null);
});

test('append-only ledger refuses UPDATE and DELETE via SQLite triggers and enforces zero-sum + idempotency', () => {
  const u = `u${++seq}`;
  const k = `mint-idemp-${++seq}`;
  const r1 = creditLedger.mint({ txKey: k, userId: u, amountCents: 1500, source: 'award', actorId: OWNER1, note: 'init' });
  const r2 = creditLedger.mint({ txKey: k, userId: u, amountCents: 1500, source: 'award', actorId: OWNER1, note: 'init' });
  assert.equal(r1.ok, true);
  assert.equal(r1.idempotent, false);
  assert.equal(r2.ok, true);
  assert.equal(r2.idempotent, true);
  assert.equal(creditLedger.getWallet(u).available_cents, 1500);

  // Append-only triggers
  assert.throws(() => db.prepare('UPDATE credit_ledger SET amount_cents = 999999 WHERE user_id = ?').run(u), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM credit_ledger WHERE user_id = ?').run(u), /append-only/);

  // Balance cap ($1,000)
  const overCap = creditLedger.mint({ txKey: `cap-${++seq}`, userId: u, amountCents: 100000, source: 'award', actorId: OWNER1 });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.error, 'balance_cap');

  // Cannot remove below zero
  const overRem = creditLedger.ownerRemove({ txKey: `rem-over-${++seq}`, ownerId: OWNER1, userId: u, amountCents: 2000, reason: 'fix' });
  assert.equal(overRem.ok, false);
  assert.equal(overRem.error, 'insufficient_balance');

  // Valid removal
  const rem = creditLedger.ownerRemove({ txKey: `rem-ok-${++seq}`, ownerId: OWNER1, userId: u, amountCents: 500, reason: 'fix' });
  assert.equal(rem.ok, true);
  assert.equal(creditLedger.getWallet(u).available_cents, 1000);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('50 concurrent /pay attempts with same txKey execute once; different txKeys never overdraft or exceed daily limit', async () => {
  const from = `from${++seq}`;
  const to = `to${++seq}`;
  creditLedger.mint({ txKey: `fund-${from}`, userId: from, amountCents: 2000, source: 'award', actorId: OWNER1 });

  // 50 double-clicks with same txKey -> only $10 moves
  const sameKey = `pay-dup-${++seq}`;
  const dupResults = await Promise.all(Array.from({ length: 50 }, () =>
    Promise.resolve(creditLedger.transfer({ txKey: sameKey, fromUserId: from, toUserId: to, amountCents: 1000 })),
  ));
  assert.equal(dupResults.filter((r) => r.ok && !r.idempotent).length, 1);
  assert.equal(creditLedger.getWallet(from).available_cents, 1000);
  assert.equal(creditLedger.getWallet(to).available_cents, 1000);

  // 50 distinct transfers of $5 each when only $10 left -> exactly 2 succeed, 48 fail
  const raceResults = await Promise.all(Array.from({ length: 50 }, (_, i) =>
    Promise.resolve(creditLedger.transfer({ txKey: `pay-race-${seq}-${i}`, fromUserId: from, toUserId: to, amountCents: 500 })),
  ));
  assert.equal(raceResults.filter((r) => r.ok).length, 2);
  assert.equal(creditLedger.getWallet(from).available_cents, 0);
  assert.equal(creditLedger.getWallet(to).available_cents, 2000);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('gift card credit: spendable immediately, 24h /pay hold, provenance preserved on transfer, 14-day supplier hold on spend', () => {
  const buyer = `gcbuyer${++seq}`;
  const friend = `gcfriend${++seq}`;
  // Mint $30 from gift card (24h transfer hold by default)
  const m = creditLedger.mint({ txKey: `gc-mint-${++seq}`, userId: buyer, amountCents: 3000, source: 'giftcard', giftcardId: 77, actorId: OWNER1 });
  assert.equal(m.ok, true);

  // Cannot /pay immediately
  const blocked = creditLedger.transfer({ txKey: `gc-pay-early-${++seq}`, fromUserId: buyer, toUserId: friend, amountCents: 1000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'giftcard_transfer_hold');

  // After 24h, can /pay and provenance (giftcard_id=77) follows to friend
  db.prepare('UPDATE credit_lots SET transferable_at = ? WHERE user_id = ?').run(Date.now() - 1000, buyer);
  const okPay = creditLedger.transfer({ txKey: `gc-pay-ok-${++seq}`, fromUserId: buyer, toUserId: friend, amountCents: 1500 });
  assert.equal(okPay.ok, true);
  const friendLot = db.prepare('SELECT * FROM credit_lots WHERE user_id = ?').get(friend);
  assert.equal(friendLot.source, 'gift');
  assert.equal(friendLot.origin_source, 'giftcard');
  assert.equal(friendLot.giftcard_id, 77);

  // Friend buys a $10 code (total $10.75 with 7.5% fee) -> supplier share gets 14-day hold!
  codes.add(pid, SUP, 1000, [`GC-CODE-${++seq}`]);
  const res = orders.reserveCreditOrder(friend, pid, 1, 30);
  assert.ok(res.order);
  assert.equal(res.hasGiftcard, true);
  const ful = orders.fulfill(res.order.id);
  assert.ok(ful && ful.codes.length === 1);
  assert.equal(ful.shares[0].hold, 14 * 24);
  const led = db.prepare('SELECT state, release_at FROM ledger WHERE order_id = ?').get(res.order.id);
  assert.equal(led.state, 'held');
  assert.ok(led.release_at > Date.now() + 13 * 86400000);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('full-credit checkout: atomic reserve + release returns exact credit once; self-buy blocked; refund returns credit only', async () => {
  const buyer = `cbuyer${++seq}`;
  creditLedger.mint({ txKey: `cbuy-fund-${++seq}`, userId: buyer, amountCents: 5000, source: 'award', actorId: OWNER1 });

  // Self-buy blocked when supplier only has own code
  suppliers.setStatus(buyer, 'approved');
  codes.add(pid, buyer, 100, [`SELF-CODE-${++seq}`]);
  // Add a higher-priced code from SUP so buyer skips their own $1 code
  codes.add(pid, SUP, 1000, [`OTHER-CODE-${++seq}`]);
  const res = orders.reserveCreditOrder(buyer, pid, 1, 30);
  assert.ok(res.order);
  const pickedCode = db.prepare('SELECT supplier_id FROM codes WHERE order_id = ?').get(res.order.id);
  assert.equal(pickedCode.supplier_id, SUP);

  // Release returns reserved credit once
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, res.order.total_cents);
  assert.equal(orders.release(res.order.id, 'cancelled'), true);
  assert.equal(orders.release(res.order.id, 'cancelled'), false);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 5000);
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 0);

  // Complete an order, then refund it via trustFeature.refundOwed -> credit returned, 0 crypto
  const res2 = orders.reserveCreditOrder(buyer, pid, 1, 30);
  const ful = orders.fulfill(res2.order.id);
  assert.ok(ful);
  const balAfterBuy = creditLedger.getWallet(buyer).available_cents;
  assert.equal(balAfterBuy, 5000 - res2.order.total_cents);

  const ref = await trustFeature.refundOwed(fakeClient, ful.order, ful.codes[0].price_cents, { codeId: ful.codes[0].id, actorId: OWNER1 });
  assert.equal(ref.creditBack, ful.codes[0].price_cents);
  assert.equal(ref.cryptoBack, 0);
  assert.equal(creditLedger.getWallet(buyer).available_cents, balAfterBuy + ful.codes[0].price_cents);

  // Duplicate refund with same codeId is idempotent
  const refDup = creditLedger.refundOrder({ txKey: `order-refund:${ful.order.id}:code:${ful.codes[0].id}`, userId: buyer, orderId: ful.order.id, amountCents: ful.codes[0].price_cents, actorId: OWNER1 });
  assert.equal(refDup.idempotent, true);
  assert.equal(creditLedger.getWallet(buyer).available_cents, balAfterBuy + ful.codes[0].price_cents);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('higher /pay limit requests: 1 open at a time, 7-day decline cooldown, owner-only decision, freeze resets limit', () => {
  const u = `lim${++seq}`;
  const r1 = creditLedger.payLimitRequests.create(u, 10000, 'Bulk buyer gifts');
  assert.equal(r1.ok, true);
  const rDup = creditLedger.payLimitRequests.create(u, 25000, 'Another');
  assert.equal(rDup.ok, false);
  assert.equal(rDup.error, 'already_open');

  // Non-owner cannot decide
  assert.equal(creditLedger.payLimitRequests.decide(r1.request.id, true, ADMIN_NON_OWNER).error, 'not_owner');

  // Owner declines -> 7-day cooldown
  const decNo = creditLedger.payLimitRequests.decide(r1.request.id, false, OWNER1);
  assert.equal(decNo.ok, true);
  const rCool = creditLedger.payLimitRequests.create(u, 5000, 'Retry too soon');
  assert.equal(rCool.ok, false);
  assert.equal(rCool.error, 'cooldown');

  // Simulate 8 days passing -> new request approved -> freeze resets limit
  db.prepare('UPDATE credit_pay_limit_requests SET decided_at = ? WHERE id = ?').run(Date.now() - 8 * 86400000, r1.request.id);
  const r2 = creditLedger.payLimitRequests.create(u, 10000, 'Retry after cooldown');
  assert.equal(r2.ok, true);
  const decOk = creditLedger.payLimitRequests.decide(r2.request.id, true, OWNER2);
  assert.equal(decOk.ok, true);
  assert.equal(creditLedger.effectivePayLimitCents(u), 10000);

  creditLedger.freezeWallet(u, ADMIN_NON_OWNER, 'Suspicious');
  assert.equal(creditLedger.getWallet(u).frozen, 1);
  assert.equal(creditLedger.effectivePayLimitCents(u), creditConfig.payDailyLimitCents());
  assert.equal(creditLedger.unfreezeWallet(u, ADMIN_NON_OWNER).error, 'not_owner');
  assert.equal(creditLedger.unfreezeWallet(u, OWNER1).ok, true);
});

test('hourly reconciliation detects tampering, freezes all credit actions, and alerts owners', async () => {
  const u = `rec${++seq}`;
  creditLedger.mint({ txKey: `rec-m-${++seq}`, userId: u, amountCents: 1000, source: 'award', actorId: OWNER1 });
  assert.equal(creditLedger.reconcile().ok, true);

  // Tamper wallet directly in SQLite (bypassing ledger)
  db.prepare('UPDATE credit_wallets SET available_cents = available_cents + 1 WHERE user_id = ?').run(u);
  const res = await creditLedger.hourlyReconcile(fakeClient);
  assert.equal(res.ok, false);
  assert.equal(creditConfig.globalFrozen(), true);
  assert.ok(sent.some((s) => s.to === `dm:${OWNER1}` && /FROZEN/.test(s.text)));
  assert.ok(sent.some((s) => s.to === `dm:${OWNER2}` && /FROZEN/.test(s.text)));

  // Restore wallet so subsequent tests have clean reconciliation
  db.prepare('UPDATE credit_wallets SET available_cents = available_cents - 1 WHERE user_id = ?').run(u);
  creditConfig.setGlobalFrozen(false);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('credit giveaway: owner approval funds pool, winner paid once, cancel returns unused pool', () => {
  const gid = db.prepare(`INSERT INTO giveaways (channel_id, prize, winners, host_id, ends_at, credit_cents, credit_status)
    VALUES ('ch1', '$10 Credit', 2, ?, ?, 1000, 'pending_approval')`).run(ADMIN_NON_OWNER, Date.now() - 1000).lastInsertRowid;

  // Non-owner cannot fund
  assert.equal(creditLedger.fundGiveaway({ txKey: `giveaway-fund:${gid}`, giveawayId: gid, ownerId: ADMIN_NON_OWNER, totalCents: 2000 }).error, 'not_owner');

  // Owner funds
  const f = creditLedger.fundGiveaway({ txKey: `giveaway-fund:${gid}`, giveawayId: gid, ownerId: OWNER1, totalCents: 2000 });
  assert.equal(f.ok, true);

  // Pay winner 1 once; replay is idempotent
  const w1 = `gw1_${++seq}`;
  const p1 = creditLedger.payGiveawayWinner({ txKey: `giveaway-win:${gid}:slot:1`, giveawayId: gid, userId: w1, amountCents: 1000 });
  const p1Dup = creditLedger.payGiveawayWinner({ txKey: `giveaway-win:${gid}:slot:1`, giveawayId: gid, userId: w1, amountCents: 1000 });
  assert.equal(p1.ok, true);
  assert.equal(p1Dup.idempotent, true);
  assert.equal(creditLedger.getWallet(w1).available_cents, 1000);

  // Cancel returns remaining $10
  const canc = creditLedger.cancelGiveawayPool({ txKey: `giveaway-cancel:${gid}`, giveawayId: gid, actorId: OWNER1 });
  assert.equal(canc.ok, true);
  assert.equal(canc.returnedCents, 1000);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('shop chooser includes Capeify Credit in payment dropdown and hides Card (Apple Pay / Google Pay)', () => {
  const shop = require('../src/features/shop');
  const payments = require('../src/payments');
  const pid = products.all()[0].id;
  const buyer = `chooser${++seq}`;
  codes.add(pid, `CHOOSE-${seq}-1`, 1000, 'house');
  creditLedger.mint({ txKey: `chooser-m-${++seq}`, userId: buyer, amountCents: 2500, source: 'award', actorId: OWNER1 });

  // Card (Apple Pay / Google Pay) is disabled in config.json
  assert.equal(payments.methods(buyer).some((m) => m.id === 'card'), false);

  // Capeify Credit appears in the shop:coin dropdown when buying is enabled
  const payload = shop.chooser(buyer, pid);
  const raw = JSON.stringify(payload);
  assert.ok(raw.includes('Capeify Credit (Store Balance)'), 'expected Capeify Credit in coin dropdown');
  assert.ok(!raw.includes('Apple Pay'), 'expected Apple Pay / Card to be absent');
});

