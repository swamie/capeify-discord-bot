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
require('../src/guild').PAYERS.add('1'); // the test payer

const S = '900';
const SOL_ADDR = 'SupWa11et1111111111111111111111111111111111';
const LTC_ADDR = 'ltc1qsupplierwallet000000000000000000000000';
const ETH_ADDR = '0x1111111111111111111111111111111111111111';
const text = (payload) => JSON.stringify(payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));
const json = (x) => new Response(JSON.stringify(x), { status: 200 });

const chain = { sol: [], ltc: [], usdt: [] };
function stub() {
  wallet._test.setFetch(async (url, opts = {}) => {
    if (url.includes('coingecko')) return json({ solana: { usd: 100 }, litecoin: { usd: 80 }, bitcoin: { usd: 100000 }, ethereum: { usd: 3000 } });
    if (url.includes('litecoinspace')) return json(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : chain.ltc);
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
    customId, user: { id: member === admin ? '1' : '2' }, member, channelId: 'chan', message: { id: 'msg' },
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

test('a payout request mentions both payout owners directly, with no role needed', async () => {
  const g = require('../src/guild');
  const config = require('../config.json');
  const sent = [];
  const client = { channels: { fetch: async (id) => ({ id, send: async (p) => { sent.push(p); return { id: 'm1', channelId: id }; } }) }, users: { fetch: async () => null } };
  g.set('logActions', 'actions');
  g.set('actionsPingRole', '555');
  suppliers.setStatus('901', 'approved');
  require('../src/db').setting.set('suprules.901', Date.now());
  db.prepare('UPDATE suppliers SET balance_cents = 1500 WHERE user_id = ?').run('901');
  const replies = [];
  await sup.command({
    commandName: 'supply', user: { id: '901' }, member: nobody, client,
    options: { getSubcommand: () => 'payout', getString: (k) => (k === 'coin' ? 'sol' : SOL_ADDR) },
    reply: async (p) => replies.push(p),
  });
  assert.equal(sent.length, 0, 'staff hear nothing until the supplier confirms');
  await sup.handle({ customId: text(replies[0]).match(/sup:co:go:901:[0-9a-f]+/)[0], user: { id: '901' }, member: nobody, client, deferUpdate: async () => {}, editReply: async (p) => replies.push(p), update: async (p) => replies.push(p), reply: async (p) => replies.push(p) });
  assert.equal(sent.length, 1, text(replies.at(-1) || { components: [] }));
  for (const id of ['192385710026784768', '1225822912959742099']) {
    assert.ok(text(sent[0]).includes(`<@${id}>`), 'mentioned');
    assert.ok(sent[0].allowedMentions.users.includes(id), 'allowed to ping');
  }
  assert.deepEqual(sent[0].allowedMentions.roles, ['555'], 'the staff role is still pinged');
  assert.equal(config.shop.minPayoutUsd, 10);
  g.set('actionsPingRole', '');
  g.set('logActions', '');
  suppliers.resolvePayout(db.prepare("SELECT id FROM payouts WHERE supplier_id = '901'").get().id, false);
});

test('with no hold set, supplier texts say so instead of "0 hours"', () => {
  const config = require('../config.json');
  const was = [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours];
  const all = () => text(sup.supplierPanel().payload()) + text(sup._test.rulesCard('901').payload());
  try {
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = [12, 24];
    assert.match(all(), /held for 12 hours \(24 while you're new\)/);
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = [0, 0];
    assert.match(all(), /moves to your balance a few minutes after the sale/);
    assert.doesNotMatch(all(), /0 hours|\{holdline\}|\[supplier/);
  } finally {
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = was;
  }
});

test('new payout card offers Approve & pay, Mark paid and Reject', () => {
  const pid = newPayout('sol', SOL_ADDR);
  const s = text(sup.payoutCard(suppliers.payout(pid)).payload());
  for (const label of ['Approve & pay', 'Mark paid', 'Reject']) assert.ok(s.includes(label), label);
  assert.ok(!s.includes('[supply.'));
  suppliers.resolvePayout(pid, false);
});

test('only a payer can approve, and approving quotes the coin amount with a pay link and QR', async () => {
  const pid = newPayout('sol', SOL_ADDR);
  let r = press(`sup:payok:${pid}`, nobody);
  await sup.handle(r.i);
  assert.equal(suppliers.payout(pid).status, 'requested');

  r = press(`sup:payok:${pid}`);
  await sup.handle(r.i);
  const p = suppliers.payout(pid);
  assert.equal(p.status, 'approved');
  assert.equal(p.coin_units, '271800000');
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
  assert.match(text(c.edits.at(-1)), /Paid payout #\d+, \$27\.18 \(0\.2718 SOL\).*solscan\.io\/tx\/good/);
  assert.match(text(c.dms[0]), /0\.2718 SOL.*solscan\.io\/tx\/good/);
});

test('watcher: LTC and USDT payments are spotted, and one transaction never pays two payouts', async () => {
  const ltc = newPayout('ltc', LTC_ADDR, 4000);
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

  const again = newPayout('ltc', LTC_ADDR, 4000);
  await sup.handle(press(`sup:payok:${again}`).i);
  await sup.watchPayouts(fakeClient());
  assert.equal(suppliers.payout(again).status, 'approved');
  suppliers.resolvePayout(again, false);
});

test('Mark paid and Reject still work after Approve; manual vs auto refund toggle controls balance credit', async () => {
  const { funds } = require('../src/db');
  const before = suppliers.get(S).balance_cents;
  const pid = newPayout('sol', SOL_ADDR, 1200);
  await sup.handle(press(`sup:payok:${pid}`).i);
  const r = press(`sup:reject:${pid}`);
  await sup.handle(r.i);
  assert.equal(suppliers.payout(pid).status, 'rejected');
  assert.equal(suppliers.payout(pid).refunded, 0);
  assert.equal(suppliers.get(S).balance_cents, before, 'manual mode does not auto-credit balance on approved reject');
  assert.match(text(r.out.edits[0]), /Credit balance back/);
  assert.deepEqual(r.out.edits[0].attachments, [], 'the QR is taken off the card');

  const rRef = press(`sup:refund:${pid}`);
  await sup.handle(rRef.i);
  assert.equal(suppliers.payout(pid).refunded, 1);
  assert.equal(suppliers.get(S).balance_cents, before + 1200, 'manual credit puts the money back once confirmed');

  funds.setPayoutRefundMode('auto');
  try {
    const pidAuto = newPayout('sol', SOL_ADDR, 1100);
    await sup.handle(press(`sup:payok:${pidAuto}`).i);
    await sup.handle(press(`sup:reject:${pidAuto}`).i);
    assert.equal(suppliers.payout(pidAuto).status, 'rejected');
    assert.equal(suppliers.payout(pidAuto).refunded, 1);
    assert.equal(suppliers.get(S).balance_cents, before + 2300, 'auto mode credits balance back right away');
  } finally {
    funds.setPayoutRefundMode('manual');
  }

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
  await new Promise((res) => setTimeout(res, 3500));
  db.close();
});
