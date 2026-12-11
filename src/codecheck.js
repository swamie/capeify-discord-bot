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
    const res = await fetch(CC.url, { method: 'POST', headers, body: JSON.stringify({ code }), signal: AbortSignal.timeout((CC.timeoutSeconds || 10) * 1000) });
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

// ---------- does the item match the listing? ----------
const norm = (s) => String(s || '').toLowerCase().replace(/minecraft|cape|code|[^a-z0-9]/g, '');
/** The words a product's code must unlock. products.check_name if set, else the product name. */
const expectedFor = (product) => norm(product.check_name || product.name);
function itemMatches(product, item) {
  if (!item) return true; // checker didn't say, nothing to compare
  const want = expectedFor(product);
  const got = norm(item);
  if (!want || got.length < 3) return false;
  return got === want || got.includes(want) || (got.length >= 4 && want.includes(got));
}

/** Runs the live check and the item match for one code. Returns { state, why?, item? }. */
async function checkOne(code, product) {
  const r = await liveCheck(code);
  if (r.state === 'bad') return { state: 'bad', why: r.reason || 'used or invalid' };
  if (r.state === 'ok' && !itemMatches(product, r.item)) return { state: 'bad', why: `unlocks "${r.item}", not ${product.name}`, item: r.item, wrongItem: true };
  return { state: r.state, item: r.item, reason: r.reason };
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
async function checkOrder(orderId) {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved' ORDER BY price_cents, id`).all(orderId);
  const out = { good: [], bad: [], unknown: [] };
  for (const row of rows) {
    if (!recordOk(row, orderId)) {
      out.bad.push({ row, why: 'record' });
      continue;
    }
    const r = await checkOne(codes.reveal(row), products.get(row.product_id));
    if (r.state === 'bad') out.bad.push({ row, why: 'live', detail: r.why, wrongItem: r.wrongItem });
    else if (r.state === 'unknown') out.unknown.push(row);
    else out.good.push(row);
  }
  return out;
}

/**
 * Checks codes a supplier is about to list.
 * Returns { good: [code], bad: [{ code, why, wrongItem }], unknown: [code], unknownWhy }.
 * Unknown codes (checker down, no working tokens) are not put on sale. The caller sends them to staff review.
 */
async function checkListing(productId, list) {
  const product = products.get(productId);
  const out = { good: [], bad: [], unknown: [], unknownWhy: '' };
  if (!enabled()) return { good: list, bad: [], unknown: [] };
  for (const code of list) {
    const r = await checkOne(code, product);
    if (r.state === 'bad') out.bad.push({ code, why: r.why, wrongItem: r.wrongItem });
    else if (r.state === 'unknown') { out.unknown.push(code); out.unknownWhy ||= r.reason || "the checker didn't answer"; }
    else out.good.push(code);
  }
  return out;
}

module.exports = { checkOrder, checkListing, checkOne, liveCheck, itemMatches, enabled, useMicrosoft };
