// Payments that sit behind a full first page of newer rows, and Etherscan answers that must not stick.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-paypages-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
process.env.ETH_ADDRESS = '0x5h0p000000000000000000000000000000000003';
process.env.SOL_ADDRESS = 'ShopSolAddress';

const config = require('../config.json');
const { products, orders, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const payouts = require('../src/payments/payouts');

const pid = products.all()[0].id;
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
const nowS = () => Math.floor(Date.now() / 1000);
const ETH = config.coins.find((c) => c.id === 'eth');
let n = 0;
const addOrder = (f) => {
  const o = { user_id: `p${++n}`, product_id: pid, quantity: 1, total_cents: 500, coin: 'usdt', created_at: Date.now(), expires_at: Date.now() + 1e6, status: 'pending', provider: 'wallet', payment_id: null, ...f };
  const k = Object.keys(o);
  return orders.get(db.prepare(`INSERT INTO orders (${k}) VALUES (${k.map(() => '?')})`).run(...Object.values(o)).lastInsertRowid);
};
const pageOf = (url) => new URL(url).searchParams.get('page') || '1';
const dummy = (i) => ({ hash: `0xdummy${i}`, to: process.env.ETH_ADDRESS, value: '1', timeStamp: String(nowS()), confirmations: '20', isError: '0' });

test('a USDT payment on the second Etherscan page still marks the order paid', async () => {
  const pay = { hash: '0xpage2', to: process.env.ETH_ADDRESS, value: '5000000', timeStamp: String(nowS()), confirmations: '20', isError: '0' };
  wallet._test.setFetch(async (url) => {
    if (!url.includes('etherscan')) throw new Error(url);
    const page = pageOf(url);
    if (page === '1') return json({ status: '1', result: Array.from({ length: 100 }, (_, i) => dummy(i)) });
    if (page === '2') return json({ status: '1', result: [pay] });
    return json({ status: '0', message: 'No transactions found', result: [] });
  });
  assert.equal(await wallet.check(addOrder({ payment_id: 'usdt:-:5000000:1' })), 'paid');
});

test('an ETH payout that only appears as an internal transfer is marked paid', async () => {
  const addr = '0x1111111111111111111111111111111111111111';
  wallet._test.setFetch(async (url) => {
    if (url.includes('txlistinternal')) {
      return json({ status: '1', result: [{ hash: '0xinner', to: addr, value: '1000000000000000', timeStamp: String(nowS() - 600), isError: '0' }] });
    }
    return json({ status: '0', message: 'No transactions found', result: [] });
  });
  const r = await payouts.check({ id: 1, coin_units: '1000000000000000', approved_at: Date.now() - 3600000, address: addr }, ETH);
  assert.deepEqual(r, { state: 'paid', tx: '0xinner' });
});

test('an Etherscan rate-limit answer is not reused on the next check', async () => {
  let calls = 0;
  wallet._test.setFetch(async (url) => {
    if (!url.includes('etherscan')) throw new Error(url);
    calls++;
    if (calls === 1) return json({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' });
    return json({ status: '1', result: [{ hash: '0xok', to: process.env.ETH_ADDRESS, value: '5000000', timeStamp: String(nowS()), confirmations: '20', isError: '0' }] });
  });
  const o = addOrder({ payment_id: 'usdt:-:5000000:1' });
  await assert.rejects(wallet.check(o), /rate limit/);
  assert.equal(await wallet.check(o), 'paid');
  assert.equal(calls, 2);
});

test('a SOL payment behind 50 newer signatures still marks the order paid', async () => {
  const want = 2000000;
  const sigs = Array.from({ length: 51 }, (_, i) => ({ signature: `sig${i}`, blockTime: nowS(), confirmationStatus: 'finalized' }));
  wallet._test.setFetch(async (url, opts) => {
    const { method, params } = JSON.parse(opts.body);
    if (method === 'getSignaturesForAddress') return json({ result: sigs.slice(0, params[1].limit) });
    const i = Number(params[0].slice(3));
    const got = i === 50 ? want : 1;
    return json({ result: { transaction: { message: { accountKeys: [{ pubkey: 'Buyer' }, { pubkey: 'ShopSolAddress' }] } }, meta: { preBalances: [9e9, 1000], postBalances: [1, 1000 + got] } } });
  });
  assert.equal(await wallet.check(addOrder({ coin: 'sol', payment_id: `sol:-:${want}:1` })), 'paid');
});

test('ten full Etherscan pages is an error, not a silent miss', async () => {
  wallet._test.setFetch(async (url) => {
    if (!url.includes('etherscan')) throw new Error(url);
    return json({ status: '1', result: Array.from({ length: 100 }, (_, i) => dummy(i)) });
  });
  await assert.rejects(wallet.check(addOrder({ coin: 'usdt', payment_id: 'usdt:-:5000000:1' })), /more than 1000/);
});
