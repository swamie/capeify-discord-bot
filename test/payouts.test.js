// Supplier payouts: Approve & pay quotes the coin amount with a pay link and QR, then the bot spots the payment.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-pay-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';

const { suppliers, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const payouts = require('../src/payments/payouts');
const sup = require('../src/features/suppliers');

const S = '900';
const SOL_ADDR = 'SupWa11et1111111111111111111111111111111111';
const LTC_ADDR = 'ltc1qsupplierwallet000000000000000000000000';
const ETH_ADDR = '0x1111111111111111111111111111111111111111';
const text = (payload) => JSON.stringify(payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));
const json = (x) => new Response(JSON.stringify(x), { status: 200 });

// One fake for every chain API. `chain` holds what each "network" has seen so far.
const chain = { sol: [], ltc: [], usdt: [] };
function stub() {
  wallet._test.setFetch(async (url, opts = {}) => {
    if (url.includes('coingecko')) return json({ solana: { usd: 100 }, litecoin: { usd: 80 }, bitcoin: { usd: 100000 }, ethereum: { usd: 3000 } });
    if (url.includes('litecoinspace')) return json(chain.ltc);
    if (url.includes('etherscan')) return json({ status: chain.usdt.length ? '1' : '0', result: chain.usdt });
    const body = JSON.parse(opts.body || '{}');
    if (body.method === 'getSignaturesForAddress') return json({ result: chain.sol.map((t) => t.sig) });
    if (body.method === 'getTransaction') return json({ result: chain.sol.find((t) => t.sig.signature === body.params[0]).tx });
    throw new Error(`unexpected fetch ${url}`);
  });
}
stub();

function newPayout(coin, address, cents = 2718) {
  suppliers.setStatus(S, 'approved');
  db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE user_id = ?').run(cents, S);
  return suppliers.requestPayout(S, cents, coin, address);
}

const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const nobody = { permissions: { has: () => false }, roles: { cache: new Map() } };
function press(customId, member = admin) {
  const out = { replies: [], edits: [], follow: [] };
  const i = {
    customId, user: { id: '1' }, member, channelId: 'chan', message: { id: 'msg' },
    isButton: () => true, isModalSubmit: () => false, isStringSelectMenu: () => false,
    client: { channels: { fetch: async () => null }, users: { fetch: async () => null } },
    reply: async (p) => out.replies.push(p), update: async (p) => out.edits.push(p), deferUpdate: async () => {},
    editReply: async (p) => out.edits.push(p), followUp: async (p) => out.follow.push(p),
  };
  return { i, out };
}

function fakeClient() {
  const edits = [];
  const dms = [];
  return {
    edits, dms,
    channels: { fetch: async () => ({ messages: { fetch: async () => ({ edit: async (p) => edits.push(p) }) } }) },
    users: { fetch: async () => ({ send: async (p) => dms.push(p) }) },
  };
}

test('new payout card offers Approve & pay, Mark paid and Reject', () => {
  const pid = newPayout('sol', SOL_ADDR);
  const s = text(sup.payoutCard(suppliers.payout(pid)).payload());
  for (const label of ['Approve & pay', 'Mark paid', 'Reject']) assert.ok(s.includes(label), label);
  assert.ok(!s.includes('[supply.'));
  suppliers.resolvePayout(pid, false);
});

test('only staff can approve, and approving quotes the coin amount with a pay link and QR', async () => {
  const pid = newPayout('sol', SOL_ADDR);
  let r = press(`sup:payok:${pid}`, nobody);
  await sup.handle(r.i);
  assert.equal(suppliers.payout(pid).status, 'requested');

  r = press(`sup:payok:${pid}`);
  await sup.handle(r.i);
  const p = suppliers.payout(pid);
  assert.equal(p.status, 'approved');
  assert.equal(p.coin_units, '271800000'); // $27.18 at $100 = 0.2718 SOL
  assert.equal(p.msg, 'chan:msg');
  const card = r.out.edits[0];
  const s = text(card);
  assert.ok(s.includes('0.2718 SOL'), s);
  assert.ok(s.includes(`solana:${SOL_ADDR}?amount=0.2718`));
  assert.ok(s.includes('New quote') && s.includes('Mark paid'));
  assert.ok(!s.includes('[supply.') && !s.includes('⚠️'));
  assert.deepEqual(card.files.map((f) => f.name), ['payout-qr.png']);
  assert.ok(fs.existsSync(payouts.qrFile(pid)));
});

test('watcher: SOL payment seen, then marked paid with the transaction, and the supplier is told', async () => {
  const p = suppliers.approvedPayouts().find((x) => x.coin === 'sol');
  const now = Math.floor(Date.now() / 1000);
  const tx = (delta) => ({ transaction: { message: { accountKeys: [{ pubkey: 'Staff' }, { pubkey: SOL_ADDR }] } }, meta: { preBalances: [5e9, 1e9], postBalances: [5e9 - delta, 1e9 + delta] } });
  // an old payment of the right size and a new one that is too small don't count
  chain.sol = [
    { sig: { signature: 'old', blockTime: now - 3600, confirmationStatus: 'finalized' }, tx: tx(271800000) },
    { sig: { signature: 'small', blockTime: now, confirmationStatus: 'finalized' }, tx: tx(100000000) },
  ];
  stub();
  const c = fakeClient();
  await sup.watchPayouts(c);
  assert.equal(suppliers.payout(p.id).status, 'approved');
  assert.equal(c.edits.length, 0);

  chain.sol.unshift({ sig: { signature: 'good', blockTime: now, confirmationStatus: 'confirmed' }, tx: tx(271800000) });
  stub();
  await sup.watchPayouts(c);
  assert.equal(suppliers.payout(p.id).status, 'approved');
  assert.match(text(c.edits[0]), /Payment seen/);
  await sup.watchPayouts(c);
  assert.equal(c.edits.length, 1, 'the seen card is only posted once');

  chain.sol[0].sig.confirmationStatus = 'finalized';
  stub();
  await sup.watchPayouts(c);
  const done = suppliers.payout(p.id);
  assert.equal(done.status, 'paid');
  assert.equal(done.tx, 'good');
  assert.match(text(c.edits.at(-1)), /Paid payout #\d+ · \$27\.18 \(0\.2718 SOL\).*solscan\.io\/tx\/good/);
  assert.match(text(c.dms[0]), /0\.2718 SOL.*solscan\.io\/tx\/good/);
});

test('watcher: LTC and USDT payments are spotted, and one transaction never pays two payouts', async () => {
  const ltc = newPayout('ltc', LTC_ADDR, 4000); // $40 at $80 = 0.5 LTC
  const usdt = newPayout('usdt', ETH_ADDR, 1500);
  for (const pid of [ltc, usdt]) await sup.handle(press(`sup:payok:${pid}`).i);
  assert.equal(suppliers.payout(ltc).coin_units, '50000000');
  assert.equal(suppliers.payout(usdt).coin_units, '15000000');

  chain.ltc = [{ txid: 'ltctx', status: { confirmed: true, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: LTC_ADDR, value: 49800000 }] }];
  chain.usdt = [{ hash: '0xusdt', to: ETH_ADDR, value: '15000000', timeStamp: String(Math.floor(Date.now() / 1000)), confirmations: '20' }];
  stub();
  await sup.watchPayouts(fakeClient());
  assert.equal(suppliers.payout(ltc).status, 'paid', '0.4% short still counts');
  assert.equal(suppliers.payout(ltc).tx, 'ltctx');
  assert.equal(suppliers.payout(usdt).status, 'paid');

  // a second LTC payout to the same wallet can't reuse the first transaction
  const again = newPayout('ltc', LTC_ADDR, 4000);
  await sup.handle(press(`sup:payok:${again}`).i);
  await sup.watchPayouts(fakeClient());
  assert.equal(suppliers.payout(again).status, 'approved');
  suppliers.resolvePayout(again, false);
});

test('Mark paid and Reject still work after Approve; Reject puts the money back', async () => {
  const before = suppliers.get(S).balance_cents;
  const pid = newPayout('sol', SOL_ADDR, 1200);
  await sup.handle(press(`sup:payok:${pid}`).i);
  const r = press(`sup:reject:${pid}`);
  await sup.handle(r.i);
  assert.equal(suppliers.payout(pid).status, 'rejected');
  assert.equal(suppliers.get(S).balance_cents, before + 1200);
  assert.deepEqual(r.out.edits[0].attachments, [], 'the QR is taken off the card');

  const pid2 = newPayout('sol', SOL_ADDR, 1000);
  await sup.handle(press(`sup:payok:${pid2}`).i);
  await sup.handle(press(`sup:paid:${pid2}`).i);
  assert.equal(suppliers.payout(pid2).status, 'paid');
  const r2 = press(`sup:payok:${pid2}`);
  await sup.handle(r2.i);
  assert.match(text(r2.out.replies[0]), /Already handled/);
});

test('a wallet the chain API cannot read shows a warning on the card', async () => {
  const pid = newPayout('ltc', 'not-a-real-address', 1000);
  wallet._test.setFetch(async (url) => (url.includes('coingecko') ? json({ litecoin: { usd: 80 } }) : new Response('Invalid address', { status: 400 })));
  const r = press(`sup:payok:${pid}`);
  await sup.handle(r.i);
  assert.match(text(r.out.edits[0]), /couldn't look up this wallet/);
  stub();
  suppliers.resolvePayout(pid, false);
  await new Promise((res) => setTimeout(res, 3500)); // let the debounced shop refresh finish before closing
  db.close();
});
