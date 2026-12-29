// Emails a website buyer their codes once the order is delivered, the same way the old capeify.com did.
// Off unless RESEND_API_KEY is set (Resend is what receipt.capeify.com is already set up for).
//   RESEND_API_KEY     key from resend.com
//   STORE_EMAIL_FROM   sender, default "Capeify <receipts@receipt.capeify.com>"
//   STORE_PUBLIC_URL   site address for the order link, default https://capeify.com
// The email is the only other place codes go. Nothing about it is logged except "sent" or the error message.
const content = require('../content');
const { products, codes, orders, db, crypt } = require('../db');

let fetchImpl = (...a) => fetch(...a);
const enabled = () => Boolean((process.env.RESEND_API_KEY || '').trim());

function build(o) {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'sold' ORDER BY sold_at, id`).all(o.id);
  const base = (process.env.STORE_PUBLIC_URL || 'https://capeify.com').replace(/\/$/, '');
  let link = `${base}/`;
  try { if (o.web_token_enc) link = `${base}/order#${crypt.decrypt(o.web_token_enc)}`; } catch {}
  const vars = {
    ref: o.id, qty: o.quantity, product: orders.capeName(o, 'name'), link, discord: content.t('web.discord_url'),
    codes: rows.map((c, i) => `${i + 1}. ${o.items ? `${products.get(c.product_id)?.name || 'Cape'}: ` : ''}${codes.reveal(c)}`).join('\n'),
  };
  return { subject: content.t('web.email_subject', vars), text: content.t('web.email_body', vars) };
}

/** Sends the codes email once per order (or again when force is true, e.g. after /order replace). Returns true if sent. */
async function sendCodes(orderId, { force = false } = {}) {
  const o = orders.get(orderId);
  if (!enabled() || !o || o.source !== 'web' || !o.web_email || o.status !== 'delivered') return false;
  const key = `webmail.${o.id}`;
  if (!force && db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key)) return false;
  const { subject, text } = build(o);
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: process.env.STORE_EMAIL_FROM || 'Capeify <receipts@receipt.capeify.com>', to: [o.web_email], subject, text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(Date.now()));
  return true;
}

module.exports = { enabled, sendCodes, _test: { build, setFetch: (f) => { fetchImpl = f; } } };
