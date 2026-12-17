// Own wallet payments. No middleman, no fees beyond the network fee.
//
// The bot never holds a private key. It only knows:
//   BTC_XPUB / LTC_XPUB  the wallet's public key (zpub, xpub, Ltub, Mtub all work). Every order gets a fresh address.
//   ETH_ADDRESS          one Ethereum address for ETH, USDT, USDC and DAI.
//   SOL_ADDRESS          one Solana address for SOL.
// For ETH, the tokens and SOL every order gets a unique amount (the last digits differ), which is how the bot
// tells payments apart on a shared address.
//
// It watches the chains through free public APIs:
//   BTC  mempool.space        LTC  litecoinspace.org        prices  CoinGecko (stablecoins count as $1)
//   ETH and tokens  Etherscan (free key: ETHERSCAN_API_KEY)  SOL  Solana RPC (SOLANA_RPC, public one by default)
const fs = require('node:fs');
const path = require('node:path');
const { HDKey } = require('@scure/bip32');
const { bech32, createBase58check } = require('@scure/base');
const { sha256 } = require('@noble/hashes/sha2.js');
const { ripemd160 } = require('@noble/hashes/legacy.js');
const QRCode = require('qrcode');
const config = require('../../config.json');
const { db, setting } = require('../db');

const W = config.wallet || {};
const b58 = createBase58check(sha256);
const env = (k) => (process.env[k] || '').trim();

db.exec(`CREATE TABLE IF NOT EXISTS wallet_seen (txid TEXT PRIMARY KEY, order_id INTEGER NOT NULL, seen_at INTEGER NOT NULL)`);

// ---------- helpers ----------
const { httpFetch, discard } = require('../net');
let fetchImpl = (...a) => httpFetch(...a);
const cache = new Map();
async function getJson(url, opts = {}, ttlMs = 15000) {
  const key = url + (opts.body || '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(15000) });
  if (!res.ok) { await discard(res); throw new Error(`${new URL(url).host} ${res.status}`); }
  const data = await res.json();
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** Turns base units (bigint) into a plain decimal string. */
function fmt(units, decimals) {
  const s = units.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, -decimals) || '0';
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

// ---------- prices ----------
async function usdPrice(coin) {
  if (coin.stable) return 1;
  const ids = config.coins.filter((c) => c.gecko && !c.stable).map((c) => c.gecko).join(',');
  const headers = env('COINGECKO_API_KEY') ? { 'x-cg-demo-api-key': env('COINGECKO_API_KEY') } : {};
  const data = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`, { headers }, 60000);
  const p = data?.[coin.gecko]?.usd;
  if (!p) throw new Error(`No price for ${coin.label}`);
  return p;
}

/** USD cents to base units of the coin, rounded up. */
function toUnits(cents, price, decimals) {
  // work in micro-cents to stay exact enough without floats drifting
  const scaled = BigInt(Math.ceil((cents / 100 / price) * 1e8));
  return decimals >= 8 ? scaled * 10n ** BigInt(decimals - 8) : (scaled + 10n ** BigInt(8 - decimals) - 1n) / 10n ** BigInt(8 - decimals);
}

// ---------- BTC / LTC: fresh address per order ----------
const CHAINS = {
  btc: { hrp: 'bc', env: 'BTC_XPUB', api: 'https://mempool.space/api', scheme: 'bitcoin' },
  ltc: { hrp: 'ltc', env: 'LTC_XPUB', api: 'https://litecoinspace.org/api', scheme: 'litecoin' },
};

/** Accepts zpub/xpub/Ltub/Mtub etc. by swapping the version bytes to plain xpub. */
function accountKey(extended) {
  const raw = b58.decode(extended);
  const fixed = new Uint8Array(raw);
  fixed.set([0x04, 0x88, 0xb2, 0x1e], 0);
  return HDKey.fromExtendedKey(b58.encode(fixed));
}

function deriveAddress(chain, extended, index) {
  const pub = accountKey(extended).deriveChild(0).deriveChild(index).publicKey;
  const h160 = ripemd160(sha256(pub));
  return bech32.encode(CHAINS[chain].hrp, [0, ...bech32.toWords(h160)]);
}

function nextIndex(chain) {
  const k = `wallet.index.${chain}`;
  const start = Number(W.startIndex?.[chain] || 0);
  const i = Math.max(Number(setting.get(k) ?? start), start);
  setting.set(k, i + 1);
  return i;
}

async function checkUtxo(order, coin) {
  const [, , expected] = order.payment_id.split(':');
  const want = BigInt(expected);
  const tol = BigInt(Math.round((W.underpayTolerancePercent ?? 0.5) * 100));
  const enough = (got) => got * 10000n >= want * (10000n - tol);
  const a = await getJson(`${CHAINS[coin.chain].api}/address/${order.pay_address}`);
  const confirmed = BigInt(a.chain_stats.funded_txo_sum);
  const pending = BigInt(a.mempool_stats.funded_txo_sum);
  if (enough(confirmed)) return 'paid';
  if (enough(confirmed + pending)) return 'confirming';
  // Dust (under a tenth of the amount) doesn't count as part paid: it would hold the codes forever.
  if ((confirmed + pending) * 10n >= want) return 'partial';
  return 'waiting';
}

// ---------- ETH, tokens, SOL: one address, unique amount ----------
/**
 * The lowest tag 1..999 whose final amount no other live order on this coin uses (open, or ended in the last day and
 * still watched). It's the amount that must be unique, not the tag: two orders with different totals or prices can
 * land on the same amount with different tags. Synchronous, so the caller can save it before anything else runs.
 */
function pickTag(coin, base) {
  const used = new Set(db.prepare(`SELECT payment_id FROM orders WHERE coin = ? AND provider = 'wallet' AND payment_id IS NOT NULL
    AND (status = 'pending' OR (status IN ('expired', 'cancelled', 'paid_no_stock') AND created_at > ?))`).all(coin.id, Date.now() - 24 * 3600000)
    .map((r) => r.payment_id.split(':')[2]));
  for (let tag = 1; tag < 1000; tag++) if (!used.has(taggedUnits(base, coin, tag).toString())) return tag;
  throw new Error(`Too many open ${coin.label} orders`);
}

/** Base amount rounded up to the shown decimals, plus the tag in the last shown digits. */
function taggedUnits(base, coin, tag) {
  const step = 10n ** BigInt(coin.decimals - coin.showDecimals);
  const rounded = ((base + step - 1n) / step) * step;
  return rounded + BigInt(tag) * step;
}

/** The smallest amount step shown to buyers. An order's amount is unique to within one step (the tag sits there). */
const stepOf = (coin) => 10n ** BigInt(coin.decimals - coin.showDecimals);
/** A payment matches if it's the exact amount, or a hair over it (less than one step, so it can't be another order's tag). */
const matches = (got, want, coin) => got >= want && got < want + stepOf(coin);

function claim(txid, orderId) {
  const seen = db.prepare('SELECT order_id FROM wallet_seen WHERE txid = ?').get(txid);
  if (seen) return seen.order_id === orderId;
  db.prepare('INSERT INTO wallet_seen (txid, order_id, seen_at) VALUES (?, ?, ?)').run(txid, orderId, Date.now());
  return true;
}

async function etherscan(params) {
  const key = env('ETHERSCAN_API_KEY');
  if (!key) throw new Error('ETHERSCAN_API_KEY is missing from .env');
  const q = new URLSearchParams({ chainid: '1', module: 'account', page: '1', offset: '100', sort: 'desc', apikey: key, ...params });
  const data = await getJson(`https://api.etherscan.io/v2/api?${q}`);
  if (data.status === '1') return data.result;
  // "No transactions found" is a real empty answer. Anything else (rate limit, bad key) is an error, never "nothing came in".
  if (/no transactions found/i.test(data.message || '') || (Array.isArray(data.result) && !data.result.length && !/notok/i.test(data.message || ''))) return [];
  throw new Error(`Etherscan: ${data.message || 'error'}${typeof data.result === 'string' ? ` (${data.result})` : ''}`);
}

async function checkEvm(order, coin) {
  const want = BigInt(order.payment_id.split(':')[2]);
  const addr = env('ETH_ADDRESS').toLowerCase();
  const since = Math.floor(order.created_at / 1000) - 120;
  const rows = coin.kind === 'erc20'
    ? await etherscan({ action: 'tokentx', address: addr, contractaddress: coin.contract })
    : await etherscan({ action: 'txlist', address: addr });
  // Every candidate, not just the first: an older payment of the same amount may already belong to another order.
  const hit = rows.find((r) => r.to?.toLowerCase() === addr && matches(BigInt(r.value || 0), want, coin) && Number(r.timeStamp) >= since && r.isError !== '1' && claim(r.hash, order.id));
  if (!hit) return 'waiting';
  return Number(hit.confirmations) >= (W.confirmations?.eth ?? 12) ? 'paid' : 'confirming';
}

const solSeen = new Map(); // signature -> lamports received by our address
async function solRpc(method, params) {
  const rpc = env('SOLANA_RPC') || 'https://api.mainnet-beta.solana.com';
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const data = await getJson(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  if (data.error) throw new Error(`Solana RPC: ${data.error.message}`);
  return data.result;
}

async function checkSol(order, coin) {
  const want = BigInt(order.payment_id.split(':')[2]);
  const addr = env('SOL_ADDRESS');
  const since = Math.floor(order.created_at / 1000) - 120;
  const sigs = await solRpc('getSignaturesForAddress', [addr, { limit: 50, commitment: 'confirmed' }]);
  for (const s of sigs) {
    if (s.err || (s.blockTime && s.blockTime < since)) continue;
    if (!solSeen.has(s.signature)) {
      const tx = await solRpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
      if (!tx) continue;
      const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
      const i = keys.indexOf(addr);
      solSeen.set(s.signature, i < 0 ? 0n : BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]));
    }
    if (matches(solSeen.get(s.signature), want, coin) && claim(s.signature, order.id)) {
      return s.confirmationStatus === 'finalized' ? 'paid' : 'confirming';
    }
  }
  return 'waiting';
}

/**
 * Payments into the shared ETH/token/SOL addresses in the last day that no order claimed (wrong amount, an exchange took
 * its fee out, or paid after a cancel). Each comes back once, with the open order whose amount is closest, so staff can
 * sort it out by hand. Only looks at coins that have an order from the last day.
 */
async function strays() {
  const out = [];
  const dayAgo = Math.floor(Date.now() / 1000) - 86400;
  const settled = Math.floor(Date.now() / 1000) - 120; // give the order loop two minutes to claim it first
  // Orders the money could have been meant for: not delivered yet, from the last day.
  const recent = db.prepare(`SELECT * FROM orders WHERE provider = 'wallet' AND payment_id IS NOT NULL AND status != 'delivered' AND created_at > ?`).all(Date.now() - 86400000);
  for (const coin of config.coins.filter((c) => c.kind !== 'utxo')) {
    const mine = recent.filter((o) => o.coin === coin.id);
    if (!mine.length) continue;
    const minWant = mine.reduce((m, o) => { const w = BigInt(o.payment_id.split(':')[2]); return m === null || w < m ? w : m; }, null);
    let incoming = [];
    if (coin.kind === 'sol') {
      const addr = env('SOL_ADDRESS');
      if (!addr) continue;
      const sigs = await solRpc('getSignaturesForAddress', [addr, { limit: 50, commitment: 'confirmed' }]);
      incoming = sigs.filter((x) => !x.err && x.blockTime && x.blockTime > dayAgo && x.blockTime < settled && solSeen.has(x.signature))
        .map((x) => ({ tx: x.signature, units: solSeen.get(x.signature) }));
    } else {
      const addr = env('ETH_ADDRESS').toLowerCase();
      if (!addr || !env('ETHERSCAN_API_KEY')) continue;
      const rows = coin.kind === 'erc20'
        ? await etherscan({ action: 'tokentx', address: addr, contractaddress: coin.contract })
        : await etherscan({ action: 'txlist', address: addr });
      incoming = rows.filter((r) => r.to?.toLowerCase() === addr && r.isError !== '1' && Number(r.timeStamp) > dayAgo && Number(r.timeStamp) < settled)
        .map((r) => ({ tx: r.hash, units: BigInt(r.value || 0) }));
    }
    for (const x of incoming) {
      // Ignore dust and address-poisoning transfers: anything under a fifth of the smallest order.
      if (x.units <= 0n || x.units * 5n < minWant) continue;
      if (db.prepare('SELECT 1 FROM wallet_seen WHERE txid = ?').get(x.tx)) continue;
      const k = `stray.${x.tx}`;
      if (setting.get(k)) continue;
      setting.set(k, '1');
      const dist = (o) => { const d = BigInt(o.payment_id.split(':')[2]) - x.units; return d < 0n ? -d : d; };
      const closest = mine.reduce((b, o) => (!b || dist(o) < dist(b) ? o : b), null);
      out.push({ coin, tx: x.tx, amount: fmt(x.units, coin.decimals), closest, closestAmount: closest && fmt(BigInt(closest.payment_id.split(':')[2]), coin.decimals) });
    }
  }
  return out;
}

// ---------- payment link + QR ----------
function payUri(coin, address, units) {
  if (coin.kind === 'utxo') return `${CHAINS[coin.chain].scheme}:${address}?amount=${fmt(units, coin.decimals)}`;
  if (coin.kind === 'eth') return `ethereum:${address}@1?value=${units}`;
  if (coin.kind === 'erc20') return `ethereum:${coin.contract}@1/transfer?address=${address}&uint256=${units}`;
  if (coin.kind === 'sol') return `solana:${address}?amount=${fmt(units, coin.decimals)}`;
  return address;
}

const QR_DIR = path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'x')), 'qr');
const qrFile = (orderId) => path.join(QR_DIR, `order-${orderId}.png`);
async function makeQr(orderId, uri) {
  fs.mkdirSync(QR_DIR, { recursive: true });
  await QRCode.toFile(qrFile(orderId), uri, { width: 360, margin: 2, errorCorrectionLevel: 'M' });
}

// ---------- provider ----------
const wallet = {
  name: 'wallet',
  qrFile,
  async create(order, coin) {
    let address;
    let units;
    let paymentId;
    if (coin.kind === 'utxo') {
      const xpub = env(CHAINS[coin.chain].env);
      if (!xpub) throw new Error(`${CHAINS[coin.chain].env} is missing from .env`);
      units = toUnits(order.total_cents, await usdPrice(coin), coin.decimals);
      const index = nextIndex(coin.chain);
      address = deriveAddress(coin.chain, xpub, index);
      paymentId = `${coin.id}:${index}:${units}`;
    } else {
      const envKey = coin.kind === 'sol' ? 'SOL_ADDRESS' : 'ETH_ADDRESS';
      address = env(envKey);
      if (!address) throw new Error(`${envKey} is missing from .env`);
      const base = toUnits(order.total_cents, await usdPrice(coin), coin.decimals);
      // No await between choosing the amount and saving it, so two orders opened at once can't get the same one.
      const tag = pickTag(coin, base);
      units = taggedUnits(base, coin, tag);
      paymentId = `${coin.id}:-:${units}:${tag}`;
      db.prepare('UPDATE orders SET provider = ?, payment_id = ? WHERE id = ?').run('wallet', paymentId, order.id);
    }
    const uri = payUri(coin, address, units);
    await makeQr(order.id, uri);
    return { paymentId, address, amount: fmt(units, coin.decimals), url: null, uri };
  },
  /** 'waiting' | 'confirming' | 'partial' | 'paid' */
  async check(order) {
    const coin = config.coins.find((c) => c.id === order.coin);
    if (!coin || !order.payment_id) return 'waiting';
    if (coin.kind === 'utxo') return checkUtxo(order, coin);
    if (coin.kind === 'sol') return checkSol(order, coin);
    return checkEvm(order, coin);
  },
  strays,
  /** Warns at startup about coins that can't work with the current .env. */
  missing() {
    const out = [];
    for (const c of config.coins) {
      const k = c.kind === 'utxo' ? CHAINS[c.chain].env : c.kind === 'sol' ? 'SOL_ADDRESS' : 'ETH_ADDRESS';
      if (!env(k)) out.push(`${c.label} needs ${k}`);
      else if (c.kind === 'utxo') {
        try { accountKey(env(k)); } catch { out.push(`${k} doesn't look like a valid public key`); }
      }
    }
    if (config.coins.some((c) => c.kind === 'eth' || c.kind === 'erc20') && !env('ETHERSCAN_API_KEY')) out.push('ETH and tokens need ETHERSCAN_API_KEY');
    return out;
  },
  /** Shared pieces for supplier payouts (src/payments/payouts.js). */
  lib: { usdPrice, toUnits, fmt, payUri, getJson, solRpc, etherscan, CHAINS, QR_DIR },
  _test: { deriveAddress, toUnits, taggedUnits, pickTag, fmt, payUri, matches, strays, setFetch: (f) => { fetchImpl = f; cache.clear(); } },
};

module.exports = wallet;
