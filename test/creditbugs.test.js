const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-creditbugs-')), 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.GIFTCARD_SECRET = 'giftcard-test-secret-long-enough';
process.env.CREDIT_OWNER_IDS = '192385710026784768,1225822912959742099';

const { db, products, codes, orders, suppliers, trust } = require('../src/db');
const creditConfig = require('../src/credit/config');
const creditLedger = require('../src/credit/ledger');
const fx = require('../src/credit/fx');
const gc = require('../src/credit/giftcards');
const codecheck = require('../src/codecheck');
const shop = require('../src/features/shop');
const commands = require('../src/commands');
const guild = require('../src/guild');

const OWNER = '192385710026784768';
const SUP = 'sup-bugs';
fx._test.setFetch(async () => new Response(JSON.stringify({ rates: { USD: 1.275 } }), { status: 200 }));
creditConfig.setSwitch('master', true);
creditConfig.setSwitch('buying', true);
creditConfig.setSwitch('pay', true);
creditConfig.setSwitch('giftCards', true);
gc.markBalanceUsed(OWNER);
suppliers.setStatus(SUP, 'approved');
trust.setTrusted(SUP, true);
codecheck.checkOrder = async () => ({ good: [], bad: [], unknown: [] });
guild.PAYERS.add(OWNER);
const pid = products.all()[0].id;
let seq = 0;

async function credited(user, major, code) {
  const sub = await gc.submitTopup({ token: gc.createSession(user, 'amazon_uk').token, claimedMajor: major, rawCode: code, accepted: true });
  assert.equal(sub.ok, true, sub.error);
  gc.claimTopup(sub.topup.id, OWNER);
  assert.equal(gc.creditTopup({ topupId: sub.topup.id, ownerId: OWNER }).ok, true);
  return sub.topup;
}

test('a stolen card freezes credit already reserved on an open order and cancels that order', async () => {
  const buyer = `stolen${++seq}`;
  const top = await credited(buyer, 50, `STOLENBUG${String(seq).padStart(2, '0')}001`);
  codes.add(pid, SUP, 2000, [`STOLEN-CAPE-${seq}`]);
  const ord = orders.reserveCreditOrder(buyer, pid, 1, 30);
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, ord.order.credit_cents);
  const st = gc.markStolen(top.id, OWNER, 'clawed back');
  assert.equal(st.ok, true);
  assert.equal(orders.get(ord.order.id).status, 'cancelled');
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 0);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 0);
  assert.notEqual(orders.fulfill(ord.order.id)?.order?.status, 'delivered');
  assert.equal(orders.get(ord.order.id).status, 'cancelled');
  assert.equal(creditLedger.reconcile().ok, true);
});

test('a cheaper swap lowers the credit taken for the order', () => {
  const buyer = `swap${++seq}`;
  creditLedger.mint({ txKey: `mint-swap-${seq}`, userId: buyer, amountCents: 5000, source: 'award' });
  db.prepare(`UPDATE codes SET status = 'removed' WHERE product_id = ? AND status = 'available'`).run(pid);
  codes.add(pid, SUP, 1000, [`SWAP-DEAR-${seq}`]);
  const ord = orders.reserveCreditOrder(buyer, pid, 1, 30);
  const dear = db.prepare('SELECT id FROM codes WHERE order_id = ?').get(ord.order.id);
  codes.add(pid, SUP, 400, [`SWAP-CHEAP-${seq}`]);
  assert.ok(orders.swapBad(ord.order.id, dear.id, true, 'bad', ord.order.total_cents) > 0);
  const after = orders.get(ord.order.id);
  assert.equal(after.total_cents, 450);
  assert.equal(after.credit_cents, 450);
  orders.fulfill(ord.order.id);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 4550);
  assert.equal(creditLedger.reconcile().ok, true);
});

test('a full-credit order left pending after its ticket opened is finished on the next pass', async () => {
  const buyer = `crash${++seq}`;
  creditLedger.mint({ txKey: `mint-crash-${seq}`, userId: buyer, amountCents: 5000, source: 'award' });
  codes.add(pid, SUP, 2000, [`CRASH-CAPE-${seq}`]);
  const ord = orders.reserveCreditOrder(buyer, pid, 1, 30);
  orders.update(ord.order.id, { provider: 'credit', channel_id: `ticket-${seq}`, pay_seen_at: Date.now(), expires_at: Date.now() - 1000 });
  assert.equal(orders.unfinishedCredit().some((o) => o.id === ord.order.id), true);
  const client = { channels: { fetch: async () => null }, users: { fetch: async () => ({ send: async () => ({}) }) } };
  await shop.finishCreditOrders(client);
  assert.equal(orders.get(ord.order.id).status, 'delivered');
  assert.equal(creditLedger.getWallet(buyer).reserved_cents, 0);
});

test('cancelling a full-credit order says the credit came back, not that staff must refund it', async () => {
  const buyer = `cancel${++seq}`;
  creditLedger.mint({ txKey: `mint-cancel-${seq}`, userId: buyer, amountCents: 5000, source: 'award' });
  codes.add(pid, SUP, 2000, [`CANCEL-CAPE-${seq}`]);
  const ord = orders.reserveCreditOrder(buyer, pid, 1, 30);
  orders.update(ord.order.id, { channel_id: `t-${seq}`, pay_seen_at: Date.now() });
  const said = [];
  await commands.run({
    commandName: 'order',
    user: { id: OWNER },
    member: { permissions: { has: () => true }, roles: { cache: new Map() } },
    options: { getSubcommand: () => 'cancel', getInteger: () => ord.order.id, getUser: () => null },
    client: { channels: { fetch: async () => null } },
    deferReply: async () => {},
    editReply: async (p) => said.push(JSON.stringify(p)),
    reply: async (p) => said.push(JSON.stringify(p)),
  });
  assert.match(said[0], /Capeify Credit was returned/);
  assert.doesNotMatch(said[0], /refund that by hand/);
  assert.equal(creditLedger.getWallet(buyer).available_cents, 5000);
});

test('cancelling a gift-card top-up lets the same unused code be submitted again', async () => {
  const buyer = `gccancel${++seq}`;
  const code = `CANCELCODE${String(seq).padStart(2, '0')}11`;
  const first = await gc.submitTopup({ token: gc.createSession(buyer, 'amazon_uk').token, claimedMajor: 10, rawCode: code, accepted: true });
  assert.equal(gc.cancelByBuyer(first.topup.id, buyer).ok, true);
  const again = await gc.submitTopup({ token: gc.createSession(buyer, 'amazon_uk').token, claimedMajor: 10, rawCode: code, accepted: true });
  assert.equal(again.ok, true, again.error);
});

test('a used top-up link stays on the card that link submitted', async () => {
  const buyer = `sess${++seq}`;
  const a = gc.createSession(buyer, 'amazon_uk');
  const b = gc.createSession(buyer, 'deliveroo_uk');
  const sa = await gc.submitTopup({ token: a.token, claimedMajor: 10, rawCode: `AMAZONSESS${seq}001`, accepted: true });
  const sb = await gc.submitTopup({ token: b.token, claimedMajor: 15, rawCode: `DELIVSESS${seq}0001`, accepted: true });
  assert.equal(sa.ok, true, sa.error);
  assert.equal(sb.ok, true, sb.error);
  const sess = gc.getSessionByToken(a.token);
  const row = db.prepare('SELECT ref FROM giftcard_topups WHERE id = ? AND user_id = ?').get(sess.topup_id, buyer);
  assert.equal(row.ref, sa.topup.ref);
  assert.notEqual(row.ref, sb.topup.ref);
});

test('refunded gift-card credit keeps the 24 hour send hold', async () => {
  const buyer = `hold${++seq}`;
  await credited(buyer, 20, `REFUNDHOLD${seq}001`);
  codes.add(pid, SUP, 500, [`HOLD-CAPE-${seq}`]);
  const ord = orders.reserveCreditOrder(buyer, pid, 1, 30);
  orders.fulfill(ord.order.id);
  creditLedger.refundOrder({ txKey: `refund-hold-${seq}`, userId: buyer, orderId: ord.order.id, amountCents: orders.get(ord.order.id).credit_cents });
  const pay = creditLedger.transfer({ txKey: `pay-hold-${seq}`, fromUserId: buyer, toUserId: `recv${seq}`, amountCents: 100 });
  assert.equal(pay.ok, false);
  assert.equal(pay.error, 'giftcard_transfer_hold');
});
