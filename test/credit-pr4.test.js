// PR 4 tests: Gift card top-ups, FX rate lock + 24h fallback, normalized duplicate hashing,
// 3-strike lock, $200 intake cap + Balance used, dual-owner claim/show/credit/reject/cancel races,
// stolen card clawback across /pay transfers + supplier holds, owner dashboard stats, and adversarial attacks.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-cr4-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.GIFTCARD_SECRET = 'giftcard-test-secret-long-enough';
process.env.CREDIT_OWNER_IDS = '192385710026784768,1225822912959742099';
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { db, products, codes, orders, suppliers, trust, setting } = require('../src/db');
const creditConfig = require('../src/credit/config');
const creditLedger = require('../src/credit/ledger');
const fx = require('../src/credit/fx');
const gc = require('../src/credit/giftcards');
const creditFeature = require('../src/features/credit');
const gcFeature = require('../src/features/giftcards');

const OWNER1 = '192385710026784768';
const OWNER2 = '1225822912959742099';
const ADMIN_NON_OWNER = '999999999999999999';
const SUP = '333333333333333333';

suppliers.setStatus(SUP, 'approved');
trust.setTrusted(SUP, true);
const pid = products.all()[0].id;

let seq = 0;
let fxFail = false;
fx._test.setFetch(async () => {
  if (fxFail) throw new Error('FX offline');
  return new Response(JSON.stringify({ rates: { USD: 1.275 } }), { status: 200 });
});

beforeEach(() => {
  fxFail = false;
  creditConfig.setGlobalFrozen(false);
  creditConfig.setSwitch('master', true);
  creditConfig.setSwitch('buying', true);
  creditConfig.setSwitch('pay', true);
  creditConfig.setSwitch('giftCards', true);
  gc.markBalanceUsed(OWNER1);
});

test('FX lock rounds down to cent, uses cached rate under 24h, pauses top-ups if older than 24h', async () => {
  // £15.00 * 1.275 = $19.125 -> rounded DOWN to $19.12 (1912 cents)
  assert.equal(fx.convertDownToCents(1500, 1275000), 1912);
  const live = await fx.getUsdRate('GBP');
  assert.equal(live.rateMicros, 1275000);
  assert.equal(live.stale, false);

  // Offline with fresh cache (< 24h) -> still works
  fxFail = true;
  setting.set('credit.fx.GBP.USD', JSON.stringify({ rateMicros: 1275000, at: Date.now() - 2 * 3600000 }));
  const cached = await fx.getUsdRate('GBP');
  assert.equal(cached.rateMicros, 1275000);
  assert.equal(cached.stale, true);

  // Offline with cache > 24h old -> returns null (pauses top-ups)
  setting.set('credit.fx.GBP.USD', JSON.stringify({ rateMicros: 1275000, at: Date.now() - 25 * 3600000 }));
  const paused = await fx.getUsdRate('GBP');
  assert.equal(paused, null);
});

test('normalized duplicate detection blocks same code with different spaces, dashes, or capitals; 3 bad codes trigger 24h lock', async () => {
  const buyer = `gcb${++seq}`;
  const s1 = gc.createSession(buyer, 'amazon_uk');
  assert.equal(s1.ok, true);
  const sub1 = await gc.submitTopup({ token: s1.token, claimedMajor: 10, rawCode: 'ab12-cd3456-ef78', accepted: true });
  assert.equal(sub1.ok, true);
  assert.equal(sub1.topup.code_last4, 'EF78');
  assert.ok(sub1.topup.code_enc); // encrypted while waiting

  // Same code with different spaces/dashes/case from another user -> duplicate_code!
  const other = `gcb${++seq}`;
  const s2 = gc.createSession(other, 'amazon_uk');
  const dup = await gc.submitTopup({ token: s2.token, claimedMajor: 10, rawCode: '  AB12 CD3456 EF78  ', accepted: true });
  assert.equal(dup.ok, false);
  assert.equal(dup.error, 'duplicate_code');

  // 2 more bad codes -> 3rd strike locks user for 24 hours
  const s3 = gc.createSession(other, 'amazon_uk');
  assert.equal((await gc.submitTopup({ token: s3.token, claimedMajor: 10, rawCode: 'BAD', accepted: true })).error, 'bad_format');
  const s4 = gc.createSession(other, 'amazon_uk');
  assert.equal((await gc.submitTopup({ token: s4.token, claimedMajor: 10, rawCode: 'BAD2', accepted: true })).error, 'bad_format');
  assert.ok(gc.badCodeLockUntil(other) > Date.now());
  assert.equal(gc.createSession(other, 'amazon_uk').error, 'user_locked');
});

test('dual-owner race, Show code audit, non-owner admin blocked, encrypted code wiped on credit/reject/cancel', async () => {
  const buyer = `gcrace${++seq}`;
  const s = gc.createSession(buyer, 'deliveroo_uk');
  const sub = await gc.submitTopup({ token: s.token, claimedMajor: 15, rawCode: 'DELI-1111-2222-3333', accepted: true });
  const tid = sub.topup.id;

  // Non-owner with full admin cannot claim, view code, or credit
  assert.equal(gc.claimTopup(tid, ADMIN_NON_OWNER).error, 'not_owner');
  assert.equal(gc.showCodeToOwner(tid, ADMIN_NON_OWNER).error, 'not_owner');
  assert.equal(gc.creditTopup({ topupId: tid, ownerId: ADMIN_NON_OWNER }).error, 'not_owner');

  // 50 concurrent Start presses by OWNER1 and OWNER2 -> exactly 1 succeeds
  const claims = await Promise.all(Array.from({ length: 50 }, (_, i) =>
    Promise.resolve(gc.claimTopup(tid, i % 2 === 0 ? OWNER1 : OWNER2)),
  ));
  assert.equal(claims.filter((r) => r.ok).length, 1);
  const claimer = gc.getTopup(tid).claimed_by;
  const otherOwner = claimer === OWNER1 ? OWNER2 : OWNER1;

  // Buyer cannot cancel once claimed; other owner cannot view code or credit
  assert.equal(gc.cancelByBuyer(tid, buyer).error, 'already_started');
  assert.equal(gc.showCodeToOwner(tid, otherOwner).error, 'not_claimer');
  assert.equal(gc.creditTopup({ topupId: tid, ownerId: otherOwner }).error, 'not_claimer');

  // Claiming owner views code -> logged in giftcard_code_views
  const shown = gc.showCodeToOwner(tid, claimer);
  assert.equal(shown.ok, true);
  assert.equal(shown.code, 'DELI111122223333');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM giftcard_code_views WHERE topup_id = ?').get(tid).n, 1);

  // 50 concurrent Credit presses -> minted ONCE, code_enc wiped to NULL!
  const creds = await Promise.all(Array.from({ length: 50 }, () =>
    Promise.resolve(gc.creditTopup({ topupId: tid, ownerId: claimer })),
  ));
  assert.equal(creds.filter((r) => r.ok && !r.idempotent).length, 1);
  const finalRow = gc.getTopup(tid);
  assert.equal(finalRow.status, 'credited');
  assert.equal(finalRow.code_enc, null); // encrypted code deleted!
  assert.equal(creditLedger.getWallet(buyer).available_cents, 1912); // floor(1500 * 1.275)
  assert.equal(creditLedger.reconcile().ok, true);
});

test('$200 global intake cap pauses new gift cards until owner presses Balance used', async () => {
  // Submit £75 ($95.62) + £75 ($95.62) = $191.24 -> OK; next £15 ($19.12) exceeds $200 cap!
  const u1 = `cap1_${++seq}`;
  const u2 = `cap2_${++seq}`;
  const u3 = `cap3_${++seq}`;
  const r1 = await gc.submitTopup({ token: gc.createSession(u1, 'amazon_uk').token, claimedMajor: 75, rawCode: 'AAAA1111222233', accepted: true });
  assert.equal(r1.ok, true);
  const r2 = await gc.submitTopup({ token: gc.createSession(u2, 'amazon_uk').token, claimedMajor: 75, rawCode: 'BBBB1111222233', accepted: true });
  assert.equal(r2.ok, true);
  const r3 = await gc.submitTopup({ token: gc.createSession(u3, 'amazon_uk').token, claimedMajor: 15, rawCode: 'CCCC1111222233', accepted: true });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, 'intake_cap_reached');

  // Owner presses "Balance used" -> intake resets, u3 can submit now
  assert.equal(gc.markBalanceUsed(ADMIN_NON_OWNER).error, 'not_owner');
  assert.equal(gc.markBalanceUsed(OWNER1).ok, true);
  const r3Retry = await gc.submitTopup({ token: gc.createSession(u3, 'amazon_uk').token, claimedMajor: 15, rawCode: 'CCCC1111222233', accepted: true });
  assert.equal(r3Retry.ok, true);
});

test('stolen gift card clawback freezes transferred credit on recipient, resets /pay limit, and freezes unpaid supplier share without going below zero', async () => {
  const thief = `thief${++seq}`;
  const mule = `mule${++seq}`;
  creditLedger.setPayLimit(thief, 10000, OWNER1); // elevated $100/day limit

  // Thief submits £50 Amazon UK card ($63.75), owner redeems it
  const sub = await gc.submitTopup({ token: gc.createSession(thief, 'amazon_uk').token, claimedMajor: 50, rawCode: 'STLN1111222233', accepted: true });
  const tid = sub.topup.id;
  gc.claimTopup(tid, OWNER1);
  gc.creditTopup({ topupId: tid, ownerId: OWNER1 }); // $63.75

  // Thief spends $21.50 on a cape from SUP (supplier share $18.00 held for 14 days!)
  codes.add(pid, SUP, 2000, [`STOLEN-CAPE-${++seq}`]);
  const ord = orders.reserveCreditOrder(thief, pid, 1, 30);
  const ful = orders.fulfill(ord.order.id);
  assert.equal(ful.shares[0].hold, 14 * 24);

  // After 24h, thief /pays $20.00 to mule
  db.prepare('UPDATE credit_lots SET transferable_at = ? WHERE user_id = ?').run(Date.now() - 1000, thief);
  const payRes = creditLedger.transfer({ txKey: `stolen-xfer-${++seq}`, fromUserId: thief, toUserId: mule, amountCents: 2000 });
  assert.equal(payRes.ok, true);
  assert.equal(creditLedger.getWallet(mule).available_cents, 2000);

  // Owner marks card stolen!
  const st = gc.markStolen(tid, OWNER1, 'Amazon clawed back card');
  assert.equal(st.ok, true);
  // Thief's wallet is frozen and elevated /pay limit dropped back to default ($25)
  assert.equal(creditLedger.getWallet(thief).frozen, 1);
  assert.equal(creditLedger.effectivePayLimitCents(thief), creditConfig.payDailyLimitCents());
  // Both thief's remaining credit AND mule's $20 transferred credit from that card are frozen (neither below 0!)
  assert.equal(creditLedger.getWallet(thief).available_cents, 0);
  assert.equal(creditLedger.getWallet(mule).available_cents, 0);
  // Unpaid supplier share ($18.00) on the order funded by the stolen card is now frozen!
  const supLed = db.prepare('SELECT state FROM ledger WHERE order_id = ?').get(ord.order.id);
  assert.equal(supLed.state, 'frozen');
  assert.equal(creditLedger.reconcile().ok, true);
});

test('interaction security: someone else pressing button, old button, renamed account, owner dashboard stats', async () => {
  const replies = [];
  const mkInt = (uid, customId) => ({
    customId,
    user: { id: uid, username: 'renamed_account_name' },
    reply: async (p) => replies.push(p),
    update: async (p) => replies.push(p),
  });

  // Someone else pressing user's /pay confirm button -> rejected
  await creditFeature.handle(mkInt('intruder', 'cr:pay:go:owner123:999'));
  assert.match(JSON.stringify(replies.at(-1)), /someone else/i);

  // Expired / old button -> rejected
  await creditFeature.handle(mkInt('owner123', 'cr:pay:go:owner123:999'));
  assert.match(JSON.stringify(replies.at(-1)), /expired/i);

  // Non-owner admin pressing owner approve button -> rejected
  await creditFeature.handle(mkInt(ADMIN_NON_OWNER, 'cr:lim:ok:1'));
  assert.match(JSON.stringify(replies.at(-1)), /Only the two Capeify owners/i);

  // Non-owner admin pressing giftcard Start button -> rejected
  await gcFeature.handle(mkInt(ADMIN_NON_OWNER, 'gc:start:1'));
  assert.match(JSON.stringify(replies.at(-1)), /Only the two Capeify owners/i);

  // Dashboard stats return circulation, source breakdown, awarded cost line, waiting cards, and supplier crypto owed
  const dash = gc.dashboardStats();
  assert.ok(typeof dash.circulation.available === 'number');
  assert.ok(typeof dash.awardedSpentCents === 'number');
  assert.ok(typeof dash.totalSupplierCryptoOwed === 'number');
  assert.ok(Array.isArray(dash.recentGiftCards));
});

test('/allocate: universal currency parsing, AED fallback FX, owner-only profit deduction, and /wallet update', async () => {
  // Parse all kinds of natural currency inputs
  assert.deepEqual(fx.parseCurrencyAmount('25 GBP'), { minorUnits: 2500, currency: 'GBP', displayAmount: '25' });
  assert.deepEqual(fx.parseCurrencyAmount('25 Great British pounds'), { minorUnits: 2500, currency: 'GBP', displayAmount: '25' });
  assert.deepEqual(fx.parseCurrencyAmount('£25.50'), { minorUnits: 2550, currency: 'GBP', displayAmount: '25.50' });
  assert.deepEqual(fx.parseCurrencyAmount('25 AED'), { minorUnits: 2500, currency: 'AED', displayAmount: '25' });
  assert.deepEqual(fx.parseCurrencyAmount('100 dirhams'), { minorUnits: 10000, currency: 'AED', displayAmount: '100' });
  assert.deepEqual(fx.parseCurrencyAmount('25 USD'), { minorUnits: 2500, currency: 'USD', displayAmount: '25' });
  assert.deepEqual(fx.parseCurrencyAmount('25'), { minorUnits: 2500, currency: 'USD', displayAmount: '25' });
  assert.deepEqual(fx.parseCurrencyAmount('€19.99'), { minorUnits: 1999, currency: 'EUR', displayAmount: '19.99' });
  assert.deepEqual(fx.parseCurrencyAmount('AUD 50'), { minorUnits: 5000, currency: 'AUD', displayAmount: '50' });
  assert.equal(fx.parseCurrencyAmount('-25 GBP'), null);
  assert.equal(fx.parseCurrencyAmount('0 GBP'), null);
  assert.equal(fx.parseCurrencyAmount('abc'), null);
  assert.equal(fx.parseCurrencyAmount('25.123 GBP'), null);

  // Non-ECB currency (AED): Frankfurter 404 -> falls back to open.er-api.com
  fx._test.setFetch(async (url) => {
    if (String(url).includes('frankfurter')) return { ok: false, status: 404, body: { cancel: async () => {} } };
    return { ok: true, json: async () => ({ result: 'success', rates: { AED: 3.6725, GBP: 0.785 } }) };
  });
  setting.set('credit.fx.AED.USD', null);
  const aedRate = await fx.getUsdRate('AED');
  assert.ok(aedRate);
  assert.equal(aedRate.rateMicros, Math.floor(1_000_000 / 3.6725));
  const aedCents = fx.convertDownToCents(2500, aedRate.rateMicros);
  assert.equal(aedCents, 680); // 25 AED / 3.6725 = $6.807 -> rounded down to $6.80

  // Non-owner admin cannot allocate
  const buyer = `allocbuyer${++seq}`;
  assert.equal(creditLedger.allocateFromProfit({
    txKey: `alloc-test-deny-${seq}`,
    userId: buyer,
    ownerId: ADMIN_NON_OWNER,
    originalMinor: 2500,
    currency: 'GBP',
    rateMicros: 1270000,
    usdCents: 3175,
    reason: 'Deliveroo gift card',
  }).error, 'not_owner');

  // Owner allocates 25 GBP ($31.75) -> mints giftcard credit, deducts from /wallet profit, idempotent on replay
  const beforeAlloc = creditLedger.totalAllocatedCents();
  const r1 = creditLedger.allocateFromProfit({
    txKey: `alloc-test-ok-${seq}`,
    userId: buyer,
    ownerId: OWNER1,
    originalMinor: 2500,
    currency: 'GBP',
    rateMicros: 1270000,
    usdCents: 3175,
    reason: 'Deliveroo gift card',
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.amountCents, 3175);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 3175);
  assert.equal(creditLedger.totalAllocatedCents(), beforeAlloc + 3175);

  // Idempotent replay does nothing twice
  const r2 = creditLedger.allocateFromProfit({
    txKey: `alloc-test-ok-${seq}`,
    userId: buyer,
    ownerId: OWNER1,
    originalMinor: 2500,
    currency: 'GBP',
    rateMicros: 1270000,
    usdCents: 3175,
    reason: 'Deliveroo gift card',
  });
  assert.equal(r2.idempotent, true);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 3175);
  assert.equal(creditLedger.totalAllocatedCents(), beforeAlloc + 3175);

  // Gift-card-backed allocation has 24h /pay transfer hold (spendable immediately, not transferable yet)
  assert.equal(creditLedger.transferableCents(buyer), 0);

  // /wallet text reflects the allocated deduction
  const statsFeature = require('../src/features/stats');
  const wText = statsFeature._test.walletText();
  assert.match(wText, /Allocated to Capeify Credit \(reserved for suppliers\): \*\*-\$31\.75\*\*/);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('/allocate is in the command list Discord registers', () => {
  const def = require('../src/commands').defs.map((d) => d.toJSON()).find((d) => d.name === 'allocate');
  assert.ok(def, 'defs must include allocate or Discord never shows it');
  const opts = Object.fromEntries((def.options || []).map((o) => [o.name, o]));
  assert.equal(opts.user?.type, 6);
  assert.equal(opts.user?.required, true);
  assert.equal(opts.amount?.type, 3);
  assert.equal(opts.amount?.required, true);
  assert.equal(opts.reason?.type, 3);
  assert.notEqual(opts.reason?.required, true);
});

