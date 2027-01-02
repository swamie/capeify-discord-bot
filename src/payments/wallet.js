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
//   When one of those two doesn't answer, or has stopped following the chain, the same address is read from the next
//   service in SOURCES. An unpaid order only expires after two of them answered, or half an hour later if only one does.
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
const PARTIAL_MIN_PERCENT = 10n;
const CLOCK_SLACK_SECONDS = 120;
const STRAY_GRACE_SECONDS = 120;
const STRAY_MIN_PERCENT = 20n;
const b58 = createBase58check(sha256);
const env = (k) => (process.env[k] || '').trim();

db.exec(`CREATE TABLE IF NOT EXISTS wallet_seen (txid TEXT PRIMARY KEY, order_id INTEGER NOT NULL, seen_at INTEGER NOT NULL)`);

// ---------- helpers ----------
const { httpFetch, discard } = require('../net');
let fetchImpl = (...a) => httpFetch(...a);
const cache = new Map();
const CACHE_MAX = 500;
const SOL_SEEN_MAX = 5000;
/** Sets a key as the newest one and drops the oldest ones over `max`. */
function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}
async function getJson(url, opts = {}, ttlMs = 15000) {
  const key = url + (opts.body || '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(15000) });
  if (!res.ok) { await discard(res); throw new Error(`${new URL(url).host} ${res.status}`); }
  const data = await res.json();
  remember(cache, key, { at: Date.now(), data }, CACHE_MAX);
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

/** An Esplora or mempool service. tip: when its newest block was made. */
const esplora = (api) => ({
  name: new URL(api).host,
  api,
  restMs: 10 * 60000,
  tip: async () => (await getJson(`${api}/blocks`, {}, 60000))[0].timestamp * 1000,
  async totals(address) {
    const a = await getJson(`${api}/address/${address}`);
    return { confirmed: BigInt(a.chain_stats.funded_txo_sum), pending: BigInt(a.mempool_stats.funded_txo_sum) };
  },
  async txs(address) {
    return (await getJson(`${api}/address/${address}/txs`)).map((x) => ({
      tx: x.txid,
      confirmedAt: x.status?.confirmed ? x.status.block_time * 1000 : null,
      feeRate: x.weight ? x.fee / (x.weight / 4) : null,
      from: (x.vin || []).map((v) => v.prevout?.scriptpubkey_address).filter(Boolean),
      to: (x.vout || []).map((v) => ({ address: v.scriptpubkey_address, units: BigInt(v.value || 0) })),
    }));
  },
});
const BLOCKS_BEHIND_OK = 3;
/** A Blockbook service. Its totalReceived leaves out what is still unconfirmed. */
function blockbook(api) {
  const txs = async (address) => ((await getJson(`${api}/v2/address/${address}?details=txs&pageSize=50`)).transactions || []).map((x) => ({
    tx: x.txid,
    confirmedAt: x.confirmations > 0 ? x.blockTime * 1000 : null,
    feeRate: x.vsize || x.size ? Number(x.fees) / (x.vsize || x.size) : null,
    from: (x.vin || []).flatMap((v) => v.addresses || []),
    to: (x.vout || []).map((v) => ({ address: v.addresses?.[0], units: BigInt(v.value || 0) })),
  }));
  return {
    name: new URL(api).host,
    restMs: 2 * 60000,
    async tip() {
      // lastBlockTime is when it read its newest block, so one that is still catching up needs the second test.
      const { blockbook: b, backend } = await getJson(`${api}/v2`, {}, 60000);
      return b.inSync && backend.headers - b.bestHeight <= BLOCKS_BEHIND_OK ? Date.parse(b.lastBlockTime) : 0;
    },
    async totals(address) {
      const a = await getJson(`${api}/v2/address/${address}?details=basic`);
      let pending = BigInt(a.unconfirmedBalance || 0);
      // Some of them only count the unconfirmed payments, without saying how much they are.
      if (a.unconfirmedBalance === undefined && a.unconfirmedTxs > 0) {
        pending = (await txs(address)).filter((x) => !x.confirmedAt).flatMap((x) => x.to).filter((v) => v.address === address).reduce((n, v) => n + v.units, 0n);
      }
      return { confirmed: BigInt(a.totalReceived), pending: pending > 0n ? pending : 0n };
    },
    txs,
  };
}
// Allows few requests an hour, so it is asked last and its newest block is looked up less often.
const blockcypher = {
  name: 'blockcypher.com',
  restMs: 10 * 60000,
  tip: async () => Date.parse((await getJson('https://api.blockcypher.com/v1/ltc/main', {}, 5 * 60000)).time),
  async totals(address) {
    const b = await getJson(`https://api.blockcypher.com/v1/ltc/main/addrs/${address}/balance`);
    const pending = BigInt(b.unconfirmed_balance);
    return { confirmed: BigInt(b.total_received), pending: pending > 0n ? pending : 0n };
  },
};
// Separate services that can read an address, in the order they are asked.
const SOURCES = {
  btc: [esplora(CHAINS.btc.api), blockbook('https://blockbook.btc.zelcore.io/api'), blockbook('https://bitcoin.atomicwallet.io/api'), esplora('https://blockstream.info/api')],
  ltc: [esplora(CHAINS.ltc.api), blockbook('https://blockbook.ltc.zelcore.io/api'), blockbook('https://litecoin.atomicwallet.io/api'), blockcypher],
};
// A service can stop following the chain and still answer "nothing came in" (litecoinspace.org, 2026-12-30). If its newest
// block is older than about twelve normal block times, its answers don't count.
const MAX_BLOCK_AGE_MS = { btc: 2 * 3600000, ltc: 30 * 60000 };
const UNREACHABLE_REST_MS = 60000;
const TELL_EVERY_MS = 10 * 60000;
const resting = new Map(); // source name -> when it may be asked again
const switchTold = new Map();
/** Asks a chain's services in order until `wanted` of them answered, and returns those answers. Throws if none did. */
async function askSources(chain, method, address, wanted = 1) {
  const answers = [];
  let failed = null;
  let refused = null;
  for (const s of SOURCES[chain]) {
    if (!s[method] || Date.now() < (resting.get(s.name) || 0)) continue;
    let upToDate = false;
    try {
      const tip = await s.tip();
      if (!(Date.now() - tip < MAX_BLOCK_AGE_MS[chain])) throw new Error(`${s.name} is stuck${tip ? `, its newest block is from ${new Date(tip).toISOString()}` : ''}`);
      upToDate = true;
      answers.push(await s[method](address));
      if (answers.length === 1 && failed && Date.now() - (switchTold.get(chain) || 0) > TELL_EVERY_MS) {
        switchTold.set(chain, Date.now());
        console.warn(`${chain.toUpperCase()} payments: ${failed.message}, reading from ${s.name} for now`);
      }
      if (answers.length >= wanted) break;
    } catch (e) {
      failed ??= e;
      if (upToDate && / (400|422)$/.test(e.message)) refused ??= e; // the address itself is wrong, which staff need to know
      if (/ 429$/.test(e.message)) resting.set(s.name, Date.now() + s.restMs);
      else if (e.name === 'TimeoutError' || e.cause || / is stuck/.test(e.message)) resting.set(s.name, Date.now() + UNREACHABLE_REST_MS);
    }
  }
  if (!answers.length) throw refused || failed || new Error(`every ${chain.toUpperCase()} service is resting`);
  return answers;
}
/**
 * What an order's own address has received: { confirmed, pending } in base units, and how many services answered.
 * With more than one answer the one that saw the most counts. They are never added up, so a payment all of them report counts once.
 */
async function utxoTotals(chain, address, wanted = 1) {
  const sum = (x) => x.confirmed + x.pending;
  const all = await askSources(chain, 'totals', address, wanted);
  const best = all.reduce((a, b) => (sum(b) > sum(a) || (sum(b) === sum(a) && b.confirmed > a.confirmed) ? b : a));
  return { ...best, answers: all.length };
}
/** The latest transactions of an address: [{ tx, confirmedAt, feeRate, from: [address], to: [{ address, units }] }]. From two services one can be in it twice. */
const utxoTxs = async (chain, address, wanted = 1) => (await askSources(chain, 'txs', address, wanted)).flat();

/** How many confirmations a coin's payment needs before the order is delivered. */
const confirmationsNeeded = (coin) => (coin?.kind === 'eth' || coin?.kind === 'erc20' ? Number(W.confirmations?.eth ?? 12) : 1);

/**
 * Best effort details of the payment an order received, for staff and the order's timeline:
 * { tx, confirmedAt (ms, or null while unconfirmed), feeRate, usualFeeRate } or null when they can't be read.
 */
async function paymentInfo(order) {
  const coin = config.coins.find((c) => c.id === order.coin);
  if (!coin) return null;
  try {
    if (coin.kind !== 'utxo') {
      const row = db.prepare('SELECT txid FROM wallet_seen WHERE order_id = ? ORDER BY seen_at LIMIT 1').get(order.id);
      return row ? { tx: row.txid.split(':')[0], confirmedAt: null, feeRate: null, usualFeeRate: null } : null;
    }
    const tx = (await utxoTxs(coin.chain, order.pay_address)).find((x) => x.to.some((v) => v.address === order.pay_address));
    if (!tx) return null;
    const usual = tx.confirmedAt ? null : await getJson(`${CHAINS[coin.chain].api}/v1/fees/recommended`, {}, 60000).then((f) => Number(f.hourFee) || null).catch(() => null);
    return { tx: tx.tx, confirmedAt: tx.confirmedAt, feeRate: tx.feeRate, usualFeeRate: usual };
  } catch {
    return null;
  }
}

const ONE_ANSWER_GRACE_MS = 30 * 60000;
const partPaid = new Map(); // order id -> what a part paid order still needs, from its last check
async function checkUtxo(order, coin, everySource) {
  const [, , expected] = order.payment_id.split(':');
  const want = BigInt(expected);
  const tol = BigInt(Math.round((W.underpayTolerancePercent ?? 0.5) * 100));
  const enough = (got) => got * 10000n >= want * (10000n - tol);
  // The last look before an unpaid order expires asks a second service too: one of them could have missed the payment.
  const lastLook = order.status === 'pending' && !order.pay_seen_at && Date.now() >= order.expires_at;
  // So does one whose payment was seen, so it isn't lost again when only one of them has it.
  const { confirmed, pending, answers } = await utxoTotals(coin.chain, order.pay_address, everySource ? Infinity : lastLook || order.pay_seen_at ? 2 : 1);
  if (enough(confirmed)) return 'paid';
  if (enough(confirmed + pending)) return 'confirming';
  if ((confirmed + pending) * 100n >= want * PARTIAL_MIN_PERCENT) {
    partPaid.set(order.id, fmt(want - confirmed - pending, coin.decimals));
    return 'partial';
  }
  if (lastLook && answers < 2 && Date.now() < order.expires_at + ONE_ANSWER_GRACE_MS) throw new Error(`only one ${coin.label} service answered, asking again before this order expires`);
  return 'waiting';
}

// ---------- ETH, tokens, SOL: one address, unique amount ----------
function claimAmount(order, coin, base) {
  const tag = pickTag(coin, base);
  const units = taggedUnits(base, coin, tag);
  const paymentId = `${coin.id}:-:${units}:${tag}`;
  db.prepare('UPDATE orders SET provider = ?, payment_id = ? WHERE id = ?').run('wallet', paymentId, order.id);
  return { units, paymentId };
}

function pickTag(coin, base) {
  // Delivered orders keep their amount for a day too, so a second payment for one can't complete the next order.
  const used = new Set(db.prepare(`SELECT payment_id FROM orders WHERE coin = ? AND provider = 'wallet' AND payment_id IS NOT NULL
    AND (status = 'pending' OR (status IN ('expired', 'cancelled', 'paid_no_stock', 'delivered') AND created_at > ?))`).all(coin.id, Date.now() - 24 * 3600000)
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

const stepOf = (coin) => 10n ** BigInt(coin.decimals - coin.showDecimals);
const matches = (got, want, coin) => got >= want && got < want + stepOf(coin);

function claim(txid, orderId) {
  const seen = db.prepare('SELECT order_id FROM wallet_seen WHERE txid = ?').get(txid);
  if (seen) return seen.order_id === orderId;
  db.prepare('INSERT INTO wallet_seen (txid, order_id, seen_at) VALUES (?, ?, ?)').run(txid, orderId, Date.now());
  return true;
}

let lastEtherscan = 0;
const ETHERSCAN_GAP_MS = 350;
const ETHERSCAN_PAGE = 100;
const ETHERSCAN_PAGES = 10;
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);
let etherQueue = Promise.resolve();
function etherscan(params) {
  const run = etherQueue.then(() => etherscanOnce(params));
  etherQueue = run.then(() => {}, () => {});
  return run;
}
async function etherscanOnce(params) {
  const key = env('ETHERSCAN_API_KEY');
  if (!key) throw new Error('ETHERSCAN_API_KEY is missing from .env');
  const q = new URLSearchParams({ chainid: '1', module: 'account', page: '1', offset: String(ETHERSCAN_PAGE), sort: 'desc', apikey: key, ...params });
  const url = `https://api.etherscan.io/v2/api?${q}`;
  const hit = cache.get(url);
  if (!(hit && Date.now() - hit.at < 15000)) {
    const wait = Math.min(ETHERSCAN_GAP_MS, lastEtherscan + ETHERSCAN_GAP_MS - monoMs());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastEtherscan = monoMs();
  }
  const data = await getJson(url);
  if (data.status === '1') return data.result;
  // "No transactions found" is a real empty answer. Anything else (rate limit, bad key) is an error, never "nothing came in".
  if (/no transactions found/i.test(data.message || '') || (Array.isArray(data.result) && !data.result.length && !/notok/i.test(data.message || ''))) return [];
  cache.delete(url);
  throw new Error(`Etherscan: ${data.message || 'error'}${typeof data.result === 'string' ? ` (${data.result})` : ''}`);
}
async function etherscanPages(params) {
  const out = [];
  for (let page = 1; page <= ETHERSCAN_PAGES; page++) {
    const rows = await etherscan({ ...params, page: String(page) });
    out.push(...rows);
    if (rows.length < ETHERSCAN_PAGE) return out;
  }
  throw new Error(`Etherscan: more than ${ETHERSCAN_PAGE * ETHERSCAN_PAGES} recent transactions`);
}

async function checkEvm(order, coin) {
  const want = BigInt(order.payment_id.split(':')[2]);
  const addr = env('ETH_ADDRESS').toLowerCase();
  const since = Math.floor(order.created_at / 1000) - CLOCK_SLACK_SECONDS;
  const rows = coin.kind === 'erc20'
    ? await etherscanPages({ action: 'tokentx', address: addr, contractaddress: coin.contract })
    : await etherscanPages({ action: 'txlist', address: addr });
  const hit = rows.find((r) => r.to?.toLowerCase() === addr && matches(BigInt(r.value || 0), want, coin) && Number(r.timeStamp) >= since && r.isError !== '1' && claim(r.hash, order.id));
  if (hit) return Number(hit.confirmations) >= (W.confirmations?.eth ?? 12) ? 'paid' : 'confirming';
  if (coin.kind !== 'eth') return 'waiting';
  const inner = (await contractEth(addr, rows)).find((r) => matches(r.units, want, coin) && r.time >= since && claim(r.id, order.id));
  if (!inner) return 'waiting';
  return Date.now() / 1000 - inner.time >= (W.confirmations?.eth ?? 12) * ETH_SAFE_BLOCK_SECONDS ? 'paid' : 'confirming';
}

// ETH that a contract sends on (smart wallets, some exchanges) is only in the internal list. That list has no
// confirmation count, so age stands in for it: twice the 12 seconds a block takes.
const ETH_SAFE_BLOCK_SECONDS = 24;
/** ETH that reached addr through a contract: [{ id, units, time }]. rows: the normal list, so nothing counts twice. */
async function contractEth(addr, rows) {
  const direct = new Set(rows.filter((r) => r.to?.toLowerCase() === addr).map((r) => r.hash));
  return (await etherscanPages({ action: 'txlistinternal', address: addr }))
    .filter((r) => r.to?.toLowerCase() === addr && r.isError !== '1' && !direct.has(r.hash))
    .map((r) => ({ id: `${r.hash}:${r.traceId ?? ''}`, units: BigInt(r.value || 0), time: Number(r.timeStamp) }));
}

const solSeen = new Map(); // signature -> lamports received by our address
async function solRpc(method, params) {
  const rpc = env('SOLANA_RPC') || 'https://api.mainnet-beta.solana.com';
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const data = await getJson(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  if (data.error) throw Object.assign(new Error(`Solana RPC: ${data.error.message}`), { rpcCode: data.error.code });
  return data.result;
}

const SOL_BAD_VERSION = -32015;
/** Lamports address gained in a transaction, null if it can't be looked up yet. Throws if the RPC fails. */
async function solGain(signature, address) {
  const tx = await solRpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  if (!tx) return null;
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
  const i = keys.indexOf(address);
  return i < 0 ? 0n : BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]);
}
/** Same, remembered. 'unreadable' if the transaction is in a format newer than the bot knows. */
async function solReceived(signature, addr) {
  if (solSeen.has(signature)) return solSeen.get(signature);
  let got;
  try { got = await solGain(signature, addr); } catch (e) {
    if (e.rpcCode !== SOL_BAD_VERSION) throw e;
    got = 'unreadable';
  }
  if (got !== null) remember(solSeen, signature, got, SOL_SEEN_MAX);
  return got;
}

async function checkSol(order, coin) {
  const want = BigInt(order.payment_id.split(':')[2]);
  const addr = env('SOL_ADDRESS');
  const since = Math.floor(order.created_at / 1000) - CLOCK_SLACK_SECONDS;
  const sigs = await solRpc('getSignaturesForAddress', [addr, { limit: 1000, commitment: 'confirmed' }]);
  let failed = null;
  for (const s of sigs) {
    if (s.err || (s.blockTime && s.blockTime < since)) continue;
    let got;
    try { got = await solReceived(s.signature, addr); } catch (e) {
      if (e.rpcCode === undefined) throw e; // the service is down or refusing: asking 50 more times won't help
      failed = e; // only this transaction: it must not hide the rest
      continue;
    }
    if (typeof got === 'bigint' && matches(got, want, coin) && claim(s.signature, order.id)) {
      return s.confirmationStatus === 'finalized' ? 'paid' : 'confirming';
    }
  }
  if (failed) throw failed; // not found, but not everything could be read: that isn't "nothing came in"
  return 'waiting';
}

/** Everything that reached the shop's address for this coin in the last day and has settled: [{ tx, units }]. */
async function incomingFor(coin, from, settled) {
  if (coin.kind === 'sol') {
    const addr = env('SOL_ADDRESS');
    if (!addr) return [];
    const sigs = (await solRpc('getSignaturesForAddress', [addr, { limit: 1000, commitment: 'confirmed' }]))
      .filter((x) => !x.err && x.blockTime && x.blockTime > from && x.blockTime < settled);
    const out = [];
    let lookups = 0;
    for (const x of sigs) {
      if (!solSeen.has(x.signature) && ++lookups > SOL_LOOKUPS_PER_RUN) break; // the rest next time
      const got = await solReceived(x.signature, addr).catch(() => null);
      if (got === 'unreadable') out.push({ tx: x.signature, units: null });
      else if (got !== null) out.push({ tx: x.signature, units: got });
    }
    return out;
  }
  const addr = env('ETH_ADDRESS').toLowerCase();
  if (!addr || !env('ETHERSCAN_API_KEY')) return [];
  const rows = coin.kind === 'erc20'
    ? await etherscanPages({ action: 'tokentx', address: addr, contractaddress: coin.contract })
    : await etherscanPages({ action: 'txlist', address: addr });
  const list = rows.filter((r) => r.to?.toLowerCase() === addr && r.isError !== '1').map((r) => ({ tx: r.hash, units: BigInt(r.value || 0), time: Number(r.timeStamp) }));
  if (coin.kind === 'eth') list.push(...(await contractEth(addr, rows)).map((r) => ({ tx: r.id, units: r.units, time: r.time })));
  return list.filter((r) => r.time > from && r.time < settled);
}

/** Orders an odd amount could be for: the last day's undelivered ones, older ones only if there are none. */
function likely(list) {
  const open = list.filter((o) => o.status !== 'delivered');
  const today = open.filter((o) => o.created_at > Date.now() - 86400000);
  return today.length ? today : open;
}

const SOL_LOOKUPS_PER_RUN = 10;
const wantOf = (o) => BigInt(o.payment_id.split(':')[2]);

/**
 * Payments no order counted: { key, coin, tx, amount, closest, closestAmount } or, for BTC/LTC, { key, coin, amount, order }.
 * amount is null for a transaction the bot can't read. They keep coming back until markStray(key), so one that couldn't be posted isn't lost.
 */
async function strays() {
  const out = [];
  const dayAgo = Math.floor(Date.now() / 1000) - 86400;
  const settled = Math.floor(Date.now() / 1000) - STRAY_GRACE_SECONDS;
  const recent = db.prepare(`SELECT * FROM orders WHERE provider = 'wallet' AND payment_id IS NOT NULL AND created_at > ?`).all(Date.now() - 30 * 86400000);
  for (const coin of config.coins.filter((c) => c.kind !== 'utxo')) {
    const mine = recent.filter((o) => o.coin === coin.id);
    // With no order of this coin from the last month, a late payment for an older one still has to reach staff.
    const ref = mine.length ? mine : db.prepare(`SELECT payment_id FROM orders WHERE coin = ? AND provider = 'wallet' AND payment_id IS NOT NULL ORDER BY id DESC LIMIT 1`).all(coin.id);
    if (!ref.length) continue;
    const minWant = ref.map(wantOf).reduce((m, w) => (w < m ? w : m));
    let incoming;
    try { incoming = await incomingFor(coin, dayAgo, settled); } catch (e) { console.warn(`stray payments, ${coin.label}: ${e.message}`); continue; }
    for (const x of incoming) {
      if (x.units !== null && (x.units <= 0n || x.units * 100n < minWant * STRAY_MIN_PERCENT)) continue;
      const key = `stray.${x.tx}`;
      if (setting.get(key) || db.prepare('SELECT 1 FROM wallet_seen WHERE txid = ?').get(x.tx)) continue;
      const dist = (o) => { const d = wantOf(o) - x.units; return d < 0n ? -d : d; };
      const closest = x.units === null ? null : likely(mine).reduce((b, o) => (!b || dist(o) < dist(b) ? o : b), null);
      out.push({ key, coin, tx: x.tx.split(':')[0], amount: x.units === null ? null : fmt(x.units, coin.decimals), closest, closestAmount: closest && fmt(wantOf(closest), coin.decimals) });
    }
  }
  return [...out, ...(await utxoExtras(recent))];
}
const markStray = (key) => setting.set(key, '1');

// BTC/LTC orders each have their own address. Once pollPayments stops watching one, money that still lands there shows up here.
const UTXO_LOOK_EVERY_MS = 3600000;
const UTXO_LOOKS_PER_RUN = 5;
const utxoLook = new Map();
async function utxoExtras(recent) {
  const out = [];
  const dayAgo = Date.now() - 86400000;
  const due = recent.filter((o) => {
    const coin = config.coins.find((c) => c.id === o.coin);
    if (coin?.kind !== 'utxo' || !o.pay_address) return false;
    if (o.status === 'expired') return o.created_at <= dayAgo;
    if (o.status === 'cancelled') return !o.pay_seen_at && o.created_at <= dayAgo; // with a payment seen, staff already know
    return o.status === 'delivered' || o.status === 'paid_no_stock';
  }).filter((o) => Date.now() - (utxoLook.get(o.id) || 0) >= UTXO_LOOK_EVERY_MS)
    .sort((a, b) => (utxoLook.get(a.id) || 0) - (utxoLook.get(b.id) || 0) || b.id - a.id).slice(0, UTXO_LOOKS_PER_RUN);
  for (const order of due) {
    const coin = config.coins.find((c) => c.id === order.coin);
    remember(utxoLook, order.id, Date.now(), 5000);
    try {
      const got = (await utxoTotals(coin.chain, order.pay_address)).confirmed;
      const extra = got - (['delivered', 'paid_no_stock'].includes(order.status) ? wantOf(order) : 0n);
      const key = `stray.utxo.${order.id}.${got}`;
      if (extra > 0n && extra * 100n >= wantOf(order) * STRAY_MIN_PERCENT && !setting.get(key)) out.push({ key, coin, amount: fmt(extra, coin.decimals), order });
    } catch (e) {
      console.warn(`extra payments, order #${order.id}: ${e.message}`);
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
    const dueCents = (order.crypto_cents || 0) > 0 ? order.crypto_cents : order.total_cents;
    let address;
    let units;
    let paymentId;
    if (coin.kind === 'utxo') {
      const xpub = env(CHAINS[coin.chain].env);
      if (!xpub) throw new Error(`${CHAINS[coin.chain].env} is missing from .env`);
      units = toUnits(dueCents, await usdPrice(coin), coin.decimals);
      const index = nextIndex(coin.chain);
      address = deriveAddress(coin.chain, xpub, index);
      paymentId = `${coin.id}:${index}:${units}`;
    } else {
      const envKey = coin.kind === 'sol' ? 'SOL_ADDRESS' : 'ETH_ADDRESS';
      address = env(envKey);
      if (!address) throw new Error(`${envKey} is missing from .env`);
      const base = toUnits(dueCents, await usdPrice(coin), coin.decimals);
      ({ units, paymentId } = claimAmount(order, coin, base));
    }
    const uri = payUri(coin, address, units);
    await makeQr(order.id, uri);
    return { paymentId, address, amount: fmt(units, coin.decimals), url: null, uri };
  },
  /** 'waiting' | 'confirming' | 'partial' | 'paid'. everySource: ask every BTC or LTC service, not only the first that answers. */
  async check(order, { everySource = false } = {}) {
    const coin = config.coins.find((c) => c.id === order.coin);
    if (!coin || !order.payment_id) return 'waiting';
    if (coin.kind === 'utxo') return checkUtxo(order, coin, everySource);
    if (coin.kind === 'sol') return checkSol(order, coin);
    return checkEvm(order, coin);
  },
  strays,
  markStray,
  paymentInfo,
  confirmationsNeeded,
  /** What a part paid order still needs, in coins. Null if no check since the bot started could tell. */
  stillOwed: (orderId) => partPaid.get(orderId) ?? null,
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
  lib: { usdPrice, toUnits, fmt, payUri, getJson, utxoTxs, solRpc, solGain, etherscan, etherscanPages, QR_DIR },
  _test: { deriveAddress, toUnits, taggedUnits, pickTag, fmt, payUri, matches, strays, utxoLook, solSeen, setFetch: (f) => { fetchImpl = f; cache.clear(); resting.clear(); switchTold.clear(); }, cache, CACHE_MAX },
};

module.exports = wallet;
