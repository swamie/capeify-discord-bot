const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const config = require('../../config.json');
const { db } = require('../db');
const { lib } = require('./wallet');

const W = config.wallet || {};
// A wallet or exchange can shave a little off (withdrawal fees), so a payment this close still counts.
const tolBp = () => BigInt(Math.round((W.payoutTolerancePercent ?? 1) * 100));
const MAX_OVERPAY_PERCENT = 10n;
const CLOCK_SLACK_SECONDS = 120;
const enough = (got, want) => got * 10000n >= want * (10000n - tolBp()) && got * 100n <= want * (100n + MAX_OVERPAY_PERCENT);

const EXPLORER = { btc: 'https://mempool.space/tx/', ltc: 'https://blockchair.com/litecoin/transaction/', eth: 'https://etherscan.io/tx/', sol: 'https://solscan.io/tx/' };
const explorerKey = (coin) => (coin.kind === 'utxo' ? coin.chain : coin.kind === 'sol' ? 'sol' : 'eth');
const txLink = (coin, tx) => `${EXPLORER[explorerKey(coin)]}${tx}`;

const qrFile = (pid) => path.join(lib.QR_DIR, `payout-${pid}.png`);
const amountOf = (p, coin) => lib.fmt(BigInt(p.coin_units), coin.decimals);
const uriOf = (p, coin) => lib.payUri(coin, p.address, BigInt(p.coin_units));

async function quote(p, coin) {
  let units = lib.toUnits(p.amount_cents, await lib.usdPrice(coin), coin.decimals);
  const step = 10n ** BigInt(coin.decimals - (coin.showDecimals ?? Math.min(coin.decimals, 8)));
  units = ((units + step - 1n) / step) * step;
  const uri = lib.payUri(coin, p.address, units);
  fs.mkdirSync(lib.QR_DIR, { recursive: true });
  await QRCode.toFile(qrFile(p.id), uri, { width: 360, margin: 2, errorCorrectionLevel: 'M' });
  return { units: units.toString(), amount: lib.fmt(units, coin.decimals), uri };
}

const taken = (tx, pid) => Boolean(db.prepare('SELECT 1 FROM payouts WHERE tx = ? AND id != ?').get(tx, pid));
const sameAddr = (a, b, caseSensitive = false) => Boolean(a) && (a === b || (!caseSensitive && a.toLowerCase() === b.toLowerCase()));

async function checkUtxo(p, coin, want, since) {
  // Two services, because "not sent" is what lets staff pay it again or give the balance back.
  const txs = await lib.utxoTxs(coin.chain, p.address, 2);
  for (const x of [...txs.filter((t) => t.confirmedAt), ...txs.filter((t) => !t.confirmedAt)]) {
    // Sent from that address (the supplier moving their own coins, the change comes back): not a payout.
    if (x.from.some((a) => sameAddr(a, p.address))) continue;
    const got = x.to.filter((o) => sameAddr(o.address, p.address)).reduce((a, o) => a + o.units, 0n);
    if (!got || !enough(got, want)) continue;
    if (x.confirmedAt && x.confirmedAt / 1000 < since) continue;
    if (taken(x.tx, p.id)) continue;
    return { state: x.confirmedAt ? 'paid' : 'confirming', tx: x.tx };
  }
  return { state: 'waiting' };
}

async function checkEvm(p, coin, want, since) {
  const rows = coin.kind === 'erc20'
    ? await lib.etherscanPages({ action: 'tokentx', address: p.address, contractaddress: coin.contract })
    : await lib.etherscanPages({ action: 'txlist', address: p.address });
  const hit = rows.find((r) => sameAddr(r.to, p.address) && enough(BigInt(r.value), want) && Number(r.timeStamp) >= since && r.isError !== '1' && !taken(r.hash, p.id));
  if (hit) return { state: Number(hit.confirmations) >= (W.confirmations?.eth ?? 12) ? 'paid' : 'confirming', tx: hit.hash };
  if (coin.kind !== 'eth') return { state: 'waiting' };
  const inner = (await lib.etherscanPages({ action: 'txlistinternal', address: p.address }))
    .find((r) => sameAddr(r.to, p.address) && enough(BigInt(r.value), want) && Number(r.timeStamp) >= since && r.isError !== '1' && !taken(r.hash, p.id));
  if (!inner) return { state: 'waiting' };
  return { state: Date.now() / 1000 - Number(inner.timeStamp) >= (W.confirmations?.eth ?? 12) * 24 ? 'paid' : 'confirming', tx: inner.hash };
}

const SOL_GOT_MAX = 5000;
const solGot = new Map();
function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}
async function checkSol(p, want, since) {
  const sigs = await lib.solRpc('getSignaturesForAddress', [p.address, { limit: 25, commitment: 'confirmed' }]);
  let failed = null;
  for (const s of sigs) {
    if (s.err || (s.blockTime && s.blockTime < since)) continue;
    const key = `${s.signature}:${p.address}`;
    if (!solGot.has(key)) {
      let gain;
      try { gain = await lib.solGain(s.signature, p.address); } catch (e) {
        if (e.rpcCode === undefined) throw e; // the service is down, not this one transaction
        failed = e;
        continue;
      }
      if (gain === null) continue;
      remember(solGot, key, gain, SOL_GOT_MAX);
    }
    const got = solGot.get(key);
    if (got > 0n && enough(got, want) && !taken(s.signature, p.id)) {
      return { state: s.confirmationStatus === 'finalized' ? 'paid' : 'confirming', tx: s.signature };
    }
  }
  if (failed) throw failed; // not everything could be read, so "not sent" would be a guess
  return { state: 'waiting' };
}

async function check(p, coin) {
  const want = BigInt(p.coin_units);
  const since = Math.floor(p.approved_at / 1000) - CLOCK_SLACK_SECONDS;
  if (coin.kind === 'utxo') return checkUtxo(p, coin, want, since);
  if (coin.kind === 'sol') return checkSol(p, want, since);
  return checkEvm(p, coin, want, since);
}

module.exports = { quote, check, qrFile, txLink, amountOf, uriOf };
