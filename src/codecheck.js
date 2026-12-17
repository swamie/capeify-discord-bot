// Checks cape codes: when a supplier lists them, when an order ticket opens, and right after payment,
// just before delivery.
//
// Every check does a record check: the code is still reserved for this order, it hasn't been flagged bad,
// and its supplier is still approved.
//
// Live check (optional): plug in your own code checker in config.json > codeCheck, one of:
//   "url":     the bot POSTs {"code": "..."} (CODE_CHECK_TOKEN in .env is sent as a Bearer token)
//   "command": the bot runs the program with the code as its last argument, eg ["python3", "/opt/checker/check.py"]
// Either way it expects JSON back:
//   {"ok": true, "item": "Experience Cape"}   unused code, and what it unlocks
//   {"ok": false, "reason": "redeemed"}       used, invalid or expired
// Or Microsoft directly: set codeCheck.microsoft.enabled to true and put your account tokens in
// data/ms-tokens.txt (or add them with /tokens add). See src/checkers/microsoft.js.
// "item" is optional. When it's there, the bot makes sure it matches the cape the code is listed as,
// so nobody can sell an Aurora Cape code as an Experience Cape. Anything else (timeout, error, odd reply)
// counts as "unknown" and is left to staff.
const { execFile } = require('node:child_process');
const config = require('../config.json');
const { db, codes, products } = require('./db');

const CC = config.codeCheck || {};
const useMicrosoft = () => Boolean(CC.microsoft?.enabled);
const enabled = () => Boolean(useMicrosoft() || CC.url || (Array.isArray(CC.command) && CC.command.length));
const microsoft = () => require('./checkers/microsoft');

function parse(body) {
  if (body?.ok === true) return { state: 'ok', item: typeof body.item === 'string' ? body.item : null };
  if (body?.ok === false) return { state: 'bad', reason: body.reason || 'used or invalid' };
  return { state: 'unknown' };
}

function runCommand(code) {
  const [cmd, ...args] = CC.command;
  return new Promise((resolve) => {
    execFile(cmd, [...args, code], { timeout: (CC.timeoutSeconds || 10) * 1000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) return resolve({ state: 'unknown' });
      try {
        resolve(parse(JSON.parse(String(stdout).trim().split('\n').pop())));
      } catch {
        resolve({ state: 'unknown' });
      }
    });
  });
}

async function callUrl(code) {
  try {
    const headers = { 'content-type': 'application/json' };
    if (process.env.CODE_CHECK_TOKEN) headers.authorization = `Bearer ${process.env.CODE_CHECK_TOKEN}`;
    const res = await require('./net').httpFetch(CC.url, { method: 'POST', headers, body: JSON.stringify({ code }), signal: AbortSignal.timeout((CC.timeoutSeconds || 10) * 1000) });
    if (!res.ok) return { state: 'unknown' };
    return parse(await res.json().catch(() => null));
  } catch {
    return { state: 'unknown' };
  }
}

/** Asks the plugged in checker about one code. Returns { state: 'ok'|'bad'|'unknown'|'skipped', item?, reason? }. */
async function liveCheck(code) {
  if (useMicrosoft()) return microsoft().check(code);
  if (CC.url) return callUrl(code);
  if (Array.isArray(CC.command) && CC.command.length) return runCommand(code);
  return { state: 'skipped' };
}

// ---------- which cape is it? ----------
// A code only passes when the bot can tell which cape it unlocks AND that's the cape it's listed as.
// If it can't tell, the code is "unknown": listings go to staff review and deliveries wait for staff.
//
// How the bot tells, in order:
//   1. Product ids it has learned (/tokens learn) or set in codeCheck.microsoft.productIds
//   2. A cape name in the checker's reply, or from Microsoft's store catalog
const norm = (s) => String(s || '').toLowerCase().replace(/minecraft|cape|code|[^a-z0-9]/g, '');
/** The words a product's code must unlock. products.check_name if set, else the product name. */
const expectedFor = (product) => norm(product.check_name || product.name);
function itemMatches(product, item) {
  if (!item) return false; // no name means no match, never a free pass
  const want = expectedFor(product);
  const got = norm(item);
  if (!want || got.length < 3) return false;
  return got === want || got.includes(want) || (got.length >= 4 && want.includes(got));
}

/** The shop cape a name refers to, or null. Exact match wins over a partial one. */
function capeForName(name) {
  const all = products.all();
  const exact = all.find((p) => expectedFor(p) === norm(name));
  if (exact) return exact;
  const hits = all.filter((p) => itemMatches(p, name));
  return hits.sort((a, b) => expectedFor(b).length - expectedFor(a).length)[0] || null;
}

db.exec('CREATE TABLE IF NOT EXISTS cape_ids (sig TEXT PRIMARY KEY, product_id INTEGER NOT NULL, created_at INTEGER)');
const sigOf = (ids) => (ids?.productId ? (ids.skuId ? `${ids.productId}/${ids.skuId}` : ids.productId) : null);

/** Remembers that codes with these ids unlock this cape. */
function learn(ids, productId) {
  const sig = sigOf(ids);
  if (!sig) return null;
  db.prepare('INSERT INTO cape_ids (sig, product_id, created_at) VALUES (?, ?, ?) ON CONFLICT(sig) DO UPDATE SET product_id = excluded.product_id').run(sig, productId, Date.now());
  return sig;
}

function capeForIds(ids) {
  if (!ids?.productId) return null;
  const tries = [sigOf(ids), ids.productId];
  for (const sig of tries) {
    const row = db.prepare('SELECT product_id FROM cape_ids WHERE sig = ?').get(sig);
    if (row) return { product: products.get(row.product_id), how: `product id ${sig}` };
    const named = CC.microsoft?.productIds?.[sig];
    if (named) {
      const p = capeForName(named);
      if (p) return { product: p, how: `product id ${sig}` };
    }
  }
  return null;
}

/**
 * Works out which cape a checker reply is for.
 * Returns { product, how } when it knows, or { product: null, names, capeName } when it doesn't.
 * capeName is set when the reply names a cape the shop doesn't sell (still useful to catch fakes).
 */
function identify(r) {
  const byId = capeForIds(r.ids);
  if (byId?.product) return byId;
  const names = [r.item, ...(r.names || [])].filter(Boolean);
  for (const n of names) {
    const p = capeForName(n);
    if (p) return { product: p, how: `"${n}"` };
  }
  return { product: null, names, capeName: names.find((n) => /cape/i.test(n) && n.length <= 40 && !/redeem|unlock|code/i.test(n) && norm(n).length >= 3) || null };
}

/** Runs the live check and works out the cape for one code. Returns { state, why?, item?, wrongItem? }. */
async function checkOne(code, product) {
  const r = await liveCheck(code);
  if (r.state === 'bad') return { state: 'bad', why: r.reason || 'used or invalid' };
  if (r.state !== 'ok') return { state: r.state, reason: r.reason };
  const who = identify(r);
  if (who.product) {
    if (who.product.id === product.id) return { state: 'ok', item: who.product.name };
    return { state: 'bad', why: `unlocks ${who.product.name}, not ${product.name}`, item: who.product.name, wrongItem: true };
  }
  if (who.capeName) return { state: 'bad', why: `unlocks "${who.capeName}", not ${product.name}`, item: who.capeName, wrongItem: true };
  if (CC.requireCape === false) return { state: 'ok' };
  return { state: 'unknown', reason: r.ids?.productId ? `couldn't tell which cape it is (product id ${sigOf(r.ids)} isn't one the bot knows yet, teach it with /tokens learn)` : "couldn't tell which cape it is" };
}

function recordOk(row, orderId) {
  if (row.status !== 'reserved' || row.order_id !== orderId) return false;
  if (row.supplier_id === 'house') return true;
  const s = db.prepare('SELECT status FROM suppliers WHERE user_id = ?').get(row.supplier_id);
  return s?.status === 'approved';
}

/**
 * Checks every code reserved for an order.
 * Returns { good: [rows], bad: [{ row, why }], unknown: [rows] }.
 * why is 'record' (bad record) or 'live' (the checker said it's used, invalid or the wrong cape).
 */
/** How many codes to check at once: one per Microsoft token (each token has its own pace), else one. */
const lanes = () => (useMicrosoft() ? Math.max(1, microsoft().tokenCount()) : 1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Codes the checker couldn't answer for (rate limited, no token free, Microsoft down) are tried again a couple of
// times in the same run before giving up on them. Set codeCheck.retryWaitsSeconds to change the waits.
let RETRY_WAITS = (CC.retryWaitsSeconds || [5, 20]).map((s) => s * 1000);

// Worth trying again soon: a rate limit or Microsoft not answering. Not worth it: no tokens at all, or a code the bot
// can't match to a cape (that needs staff to run /tokens learn; the background re-check of held listings covers it).
const passing = (r) => r.state === 'unknown' && !/no (working )?Microsoft tokens|couldn't tell which cape/i.test(r.reason || '');

/** Checks items, then checks the ones that came back 'unknown' for a passing reason again after a short wait. */
async function checkWithRetries(items, run, onRetry = null) {
  const results = await pool(items, lanes(), run);
  for (const wait of RETRY_WAITS) {
    const again = results.map((r, i) => (passing(r) ? i : -1)).filter((i) => i >= 0);
    if (!again.length) break;
    if (onRetry) await Promise.resolve(onRetry(again.length)).catch(() => {});
    await sleep(wait);
    const redo = await pool(again, lanes(), (i) => run(items[i], i));
    again.forEach((i, k) => { results[i] = redo[k]; });
  }
  return results;
}

/** Runs fn over items with at most n at a time. Results keep the items' order. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      // One code going wrong mustn't stop the others (or leave them running after the caller gave up).
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        console.error('code check:', e.message);
        out[i] = { state: 'unknown', reason: 'the check failed' };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

async function checkOrder(orderId) {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved' ORDER BY price_cents, id`).all(orderId);
  const out = { good: [], bad: [], unknown: [] };
  const results = await checkWithRetries(rows, (row) => (recordOk(row, orderId) ? checkOne(codes.reveal(row), products.get(row.product_id)) : { state: 'record' }));
  rows.forEach((row, i) => {
    const r = results[i];
    if (r.state === 'record') out.bad.push({ row, why: 'record' });
    else if (r.state === 'bad') out.bad.push({ row, why: 'live', detail: r.why, wrongItem: r.wrongItem });
    else if (r.state === 'unknown') out.unknown.push(row);
    else out.good.push(row);
  });
  return out;
}

/**
 * Checks codes a supplier is about to list.
 * Returns { good: [code], bad: [{ code, why, wrongItem }], unknown: [code], unknownWhy }.
 * Unknown codes (checker down, no working tokens) are not put on sale. The caller sends them to staff review.
 */
/** About how long checking n codes takes, in seconds (Microsoft: one check per token every spacingSeconds). */
function estimateSeconds(n) {
  if (!enabled()) return 0;
  if (!useMicrosoft()) return n * 2;
  const tokens = Math.max(1, microsoft().tokenCount());
  // Each token checks one code per spacing (or per Microsoft's answer time, about 0.7s, if that's longer).
  return Math.ceil(n * Math.max(microsoft().spacingMs / 1000, 0.7) / tokens) + 2;
}

/** onProgress(done, total) runs after each code, so the supplier can see it moving. */
async function checkListing(productId, list, onProgress = null) {
  const product = products.get(productId);
  const out = { good: [], bad: [], unknown: [], unknownWhy: '' };
  if (!enabled()) return { good: list, bad: [], unknown: [] };
  const counted = new Set();
  const results = await checkWithRetries(list, async (code, i) => {
    const r = await checkOne(code, product);
    if (!counted.has(i)) { counted.add(i); if (onProgress) await Promise.resolve(onProgress(counted.size, list.length)).catch(() => {}); }
    return r;
  }, onProgress ? (n) => onProgress(-n, list.length) : null); // negative done: "trying n again"
  for (const [i, code] of list.entries()) {
    const r = results[i];
    if (r.state === 'bad') out.bad.push({ code, why: r.why, wrongItem: r.wrongItem });
    else if (r.state === 'unknown') { out.unknown.push(code); out.unknownWhy ||= r.reason || "the checker didn't answer"; }
    else out.good.push(code);
  }
  return out;
}

const _test = { setRetryWaits: (ms) => { RETRY_WAITS = ms; } };
module.exports = { _test, estimateSeconds, checkWithRetries, checkOrder, checkListing, checkOne, liveCheck, itemMatches, identify, learn, capeForName, enabled, useMicrosoft };
