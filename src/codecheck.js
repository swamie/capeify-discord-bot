// Checks cape codes twice: when an order ticket opens, and right after payment, just before delivery.
//
// Every check does a record check: the code is still reserved for this order, it hasn't been
// flagged bad, and its supplier is still approved.
//
// If config.codeCheck.url is set, the bot also asks that service whether each code is still
// unredeemed. It POSTs {"code": "..."} and expects {"ok": true} or {"ok": false}. Anything else
// (timeout, error, odd reply) counts as "unknown".
const config = require('../config.json');
const { db, codes } = require('./db');

const CC = config.codeCheck || {};

async function liveCheck(code) {
  if (!CC.url) return 'skipped';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (CC.timeoutSeconds || 10) * 1000);
  try {
    const headers = { 'content-type': 'application/json' };
    if (process.env.CODE_CHECK_TOKEN) headers.authorization = `Bearer ${process.env.CODE_CHECK_TOKEN}`;
    const res = await fetch(CC.url, { method: 'POST', headers, body: JSON.stringify({ code }), signal: ctrl.signal });
    if (!res.ok) return 'unknown';
    const body = await res.json().catch(() => null);
    if (body?.ok === true) return 'ok';
    if (body?.ok === false) return 'bad';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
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
 * why is 'record' (bad record) or 'live' (the checker said it's used or invalid).
 */
async function checkOrder(orderId) {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved' ORDER BY price_cents, id`).all(orderId);
  const out = { good: [], bad: [], unknown: [] };
  for (const row of rows) {
    if (!recordOk(row, orderId)) {
      out.bad.push({ row, why: 'record' });
      continue;
    }
    const live = await liveCheck(codes.reveal(row));
    if (live === 'bad') out.bad.push({ row, why: 'live' });
    else if (live === 'unknown') out.unknown.push(row);
    else out.good.push(row);
  }
  return out;
}

module.exports = { checkOrder, liveCheck, enabled: () => Boolean(CC.url) };
