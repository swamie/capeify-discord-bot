// Paying suppliers from your own wallet, with no private key on the server.
//
// Staff press Approve on a payout request. The bot locks in the coin amount at the current price and shows a
// pay link and QR code for it. Staff send that from their own wallet. The bot then watches the supplier's
// address and marks the payout paid by itself once a matching payment lands there.
const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const config = require('../../config.json');
const { db } = require('../db');
const { lib } = require('./wallet');

const W = config.wallet || {};
// A wallet or exchange can shave a little off (withdrawal fees), so a payment this close still counts.
const tolBp = () => BigInt(Math.round((W.payoutTolerancePercent ?? 1) * 100));
// And at most 10% over: a payment that much bigger belongs to something else (another payout, or the supplier's own money).
const enough = (got, want) => got * 10000n >= want * (10000n - tolBp()) && got * 100n <= want * 110n;

const EXPLORER = { btc: 'https://mempool.space/tx/', ltc: 'https://litecoinspace.org/tx/', eth: 'https://etherscan.io/tx/', sol: 'https://solscan.io/tx/' };
const explorerKey = (coin) => (coin.kind === 'utxo' ? coin.chain : coin.kind === 'sol' ? 'sol' : 'eth');
const txLink = (coin, tx) => `${EXPLORER[explorerKey(coin)]}${tx}`;

const qrFile = (pid) => path.join(lib.QR_DIR, `payout-${pid}.png`);
const amountOf = (p, coin) => lib.fmt(BigInt(p.coin_units), coin.decimals);
const uriOf = (p, coin) => lib.payUri(coin, p.address, BigInt(p.coin_units));

/** Coin amount for the payout at today's price, rounded up to the shown decimals, plus its QR code. */
async function quote(p, coin) {
  let units = lib.toUnits(p.amount_cents, await lib.usdPrice(coin), coin.decimals);
  const step = 10n ** BigInt(coin.decimals - (coin.showDecimals ?? Math.min(coin.decimals, 8)));
  units = ((units + step - 1n) / step) * step;
  const uri = lib.payUri(coin, p.address, units);
  fs.mkdirSync(lib.QR_DIR, { recursive: true });
  await QRCode.toFile(qrFile(p.id), uri, { width: 360, margin: 2, errorCorrectionLevel: 'M' });
  return { units: units.toString(), amount: lib.fmt(units, coin.decimals), uri };
}

/** A transaction can only pay one payout. */
const taken = (tx, pid) => Boolean(db.prepare('SELECT 1 FROM payouts WHERE tx = ? AND id != ?').get(tx, pid));
const sameAddr = (a, b) => Boolean(a) && (a === b || a.toLowerCase() === b.toLowerCase());

async function checkUtxo(p, coin, want, since) {
  const txs = await lib.getJson(`${lib.CHAINS[coin.chain].api}/address/${p.address}/txs`);
  for (const tx of txs) {
    // Sent from that address (the supplier moving their own coins, the change comes back): not a payout.
    if ((tx.vin || []).some((i) => sameAddr(i.prevout?.scriptpubkey_address, p.address))) continue;
    const got = tx.vout.filter((o) => sameAddr(o.scriptpubkey_address, p.address)).reduce((a, o) => a + BigInt(o.value), 0n);
    if (!got || !enough(got, want)) continue;
    if (tx.status?.confirmed && tx.status.block_time < since) continue;
    if (taken(tx.txid, p.id)) continue;
    return { state: tx.status?.confirmed ? 'paid' : 'confirming', tx: tx.txid };
  }
  return { state: 'waiting' };
}

async function checkEvm(p, coin, want, since) {
  const rows = coin.kind === 'erc20'
    ? await lib.etherscan({ action: 'tokentx', address: p.address, contractaddress: coin.contract })
    : await lib.etherscan({ action: 'txlist', address: p.address });
  const hit = rows.find((r) => sameAddr(r.to, p.address) && enough(BigInt(r.value), want) && Number(r.timeStamp) >= since && r.isError !== '1' && !taken(r.hash, p.id));
  if (!hit) return { state: 'waiting' };
  return { state: Number(hit.confirmations) >= (W.confirmations?.eth ?? 12) ? 'paid' : 'confirming', tx: hit.hash };
}

const solGot = new Map(); // `${signature}:${address}` -> lamports that address received
async function checkSol(p, want, since) {
  const sigs = await lib.solRpc('getSignaturesForAddress', [p.address, { limit: 25, commitment: 'confirmed' }]);
  for (const s of sigs) {
    if (s.err || (s.blockTime && s.blockTime < since)) continue;
    const key = `${s.signature}:${p.address}`;
    if (!solGot.has(key)) {
      const tx = await lib.solRpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
      if (!tx) continue;
      const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
      const i = keys.indexOf(p.address);
      solGot.set(key, i < 0 ? 0n : BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]));
    }
    const got = solGot.get(key);
    if (got > 0n && enough(got, want) && !taken(s.signature, p.id)) {
      return { state: s.confirmationStatus === 'finalized' ? 'paid' : 'confirming', tx: s.signature };
    }
  }
  return { state: 'waiting' };
}

/** { state: 'waiting' | 'confirming' | 'paid', tx? } for an approved payout. Throws if the chain API can't read the address. */
async function check(p, coin) {
  const want = BigInt(p.coin_units);
  const since = Math.floor(p.approved_at / 1000) - 120;
  if (coin.kind === 'utxo') return checkUtxo(p, coin, want, since);
  if (coin.kind === 'sol') return checkSol(p, want, since);
  return checkEvm(p, coin, want, since);
}

module.exports = { quote, check, qrFile, txLink, amountOf, uriOf };
