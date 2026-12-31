// Website store: the Discord shop as a website, on the same server and database as the bot.
//
// Why it can never double sell: the website calls the exact same orders.reserve() the Discord shop uses. That is one
// SQLite transaction that picks the cheapest codes and marks them reserved, and database triggers (src/db.js) refuse
// to reserve or sell a code another order already holds. Prices come from the same shelf, so the website always shows
// the same lowest price as Discord.
//
// Buyers don't log in. Each order gets a long random private link (/order#<token>). The token sits after the #, so it
// never reaches the server's logs or any proxy; the page sends it in a header. Only a hash of it is stored, so nobody
// reading the database or the staff log can open the page. Codes only ever show on that page.
//
// Plain node:http, no framework. Only listens on localhost by default: put nginx or Caddy in front for HTTPS.
const http = require('node:http');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const config = require('../../config.json');
const content = require('../content');
const { products, orders, codes, vouches, setting, shopSwitch, db, crypt } = require('../db');
const { withFee } = require('../fees');
const { oneLine } = require('../buyertext');
const payments = require('../payments');
const { cards } = payments;
const { confirmationsNeeded, stillOwed } = payments.providers.wallet;
const email = require('./email');
const admin = require('./admin');
const skins = require('./skins');

const S = {
  port: 8080, host: '127.0.0.1', checkoutPerTenMinutes: 6,
  maxOpenPerIp: 2, maxOpenOrders: 60, maxOpenCodesPerIp: 25, maxOpenCodes: 100,
  maxUnpaidPerIpPerDay: 20, maxUnpaidPerDay: 400, maxUnpaidMessagesPerIp: 2, maxUnpaidMessages: 10,
  ...(config.store || {}),
};
const SHOP = config.shop;
const PUBLIC = path.join(__dirname, 'public');
const FONTS = path.join(__dirname, '..', '..', 'assets', 'fonts');
const TEXTURES = require('../../scripts/capes.json');
const maxQty = () => Math.max(SHOP.maxCustomQuantity || 25, SHOP.maxQuantity);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ipHash = (ip) => crypto.createHmac('sha256', process.env.CODE_SECRET || 'capeify').update(`ip:${ip}`).digest('hex');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- rate limiting (in memory, per visitor) ----------
const buckets = new Map();
function limited(ip, kind, max, windowMs) {
  const k = `${kind}:${ip}`;
  const t = Date.now();
  const b = buckets.get(k);
  if (!b || t - b.start > windowMs) {
    buckets.set(k, { start: t, n: 1 });
    return false;
  }
  b.n++;
  return b.n > max;
}
setInterval(() => {
  const t = Date.now();
  for (const [k, b] of buckets) if (t - b.start > 15 * 60000) buckets.delete(k);
}, 5 * 60000).unref();

// ---------- helpers ----------
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000',
};

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, 'content-length': buf.length, ...extra });
  res.end(buf);
}
const json = (res, status, obj) => send(res, status, obj, 'application/json; charset=utf-8', { 'cache-control': 'no-store' });

/** Who the limits count: an IPv4 address, or an IPv6 /64, because one home connection has a whole /64 to pick addresses from. */
function visitorOf(ip) {
  const v6 = ip.split('%')[0];
  if (!net.isIPv6(v6)) return ip;
  const [head, tail] = new URL(`http://[${v6}]`).hostname.slice(1, -1).split('::').map((s) => s.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (groups.slice(0, 6).join(':') !== '0:0:0:0:0:ffff') return `${groups.slice(0, 4).join(':')}::/64`;
  return groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.'); // ::ffff:1.2.3.4 is IPv4
}

function clientIp(req) {
  if (process.env.STORE_TRUST_PROXY === '1') {
    const real = req.headers['x-real-ip'];
    if (real) return visitorOf(String(real).trim());
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (fwd.length) return visitorOf(fwd[fwd.length - 1]);
  }
  return visitorOf(req.socket.remoteAddress || 'unknown');
}

function readJson(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('too big'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('bad json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/** POSTs must be JSON from our own pages. No cookies are used at all, so there is nothing for CSRF to ride on. */
function sameOrigin(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = (process.env.STORE_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.length) return allowed.includes(origin);
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** The short name the old site used in links (?cape=home), and the cape's real front texture. */
function capeKey(p) {
  const n = String(p.name).toLowerCase().replace(/minecraft|cape|[^a-z]/g, '');
  return Object.keys(TEXTURES).find((k) => k !== '_note' && n && (n.startsWith(k) || k.startsWith(n))) || null;
}
function textureFor(p) {
  const key = capeKey(p);
  return key ? TEXTURES[key] : null;
}

/** A picture's address, or null without the file. It changes with the file, because browsers and Cloudflare keep pictures for a day. */
function picture(folder, name) {
  const f = path.basename(name || '');
  const stat = f && fs.statSync(path.join(PUBLIC, folder, f), { throwIfNoEntry: false });
  return stat ? `/${folder}/${f}?v=${Math.round(stat.mtimeMs).toString(36)}` : null;
}

/** The cape's whole texture (front, back and edges) for the 3D view. Without one the page builds it from the front. */
const CAPE_FILES = new Set(fs.readdirSync(path.join(PUBLIC, 'capes')));
const fullTexture = (p) => picture('capes', `${capeKey(p)}.png`);

const VOUCHES_PER_PAGE = 30;
/** One page of vouches. A page past the end shows the last one. */
function vouchPage(asked) {
  const count = vouches.publicCount();
  const pages = Math.max(1, Math.ceil(count / VOUCHES_PER_PAGE));
  const page = Math.min(pages, /^[1-9]\d{0,8}$/.test(asked) ? Number(asked) : 1);
  return { count, page, pages, vouches: vouches.public({ offset: (page - 1) * VOUCHES_PER_PAGE, limit: VOUCHES_PER_PAGE }) };
}

const coinById = (id) => config.coins.find((c) => c.id === id) || (cards.isCard(id) ? cards.CARD : undefined);
/** The site's own address, from the same setting that says which pages may post to it. */
const siteOrigin = () => (process.env.STORE_ORIGIN || '').split(',')[0].trim() || 'https://capeify.com';
const feePublic = () => ({ percent: Number(config.shop.buyerFeePercent) || 0, minCents: Math.round((Number(config.shop.buyerFeeMinUsd) || 0) * 100) });
const coinsPublic = () => payments.methods().map((c) => ({
  id: c.id, label: c.label, name: c.name, color: c.color, ...(cards.isCard(c) ? { minCents: cards.minCents(), maxCents: cards.maxCents() } : {}),
}));

/** Same shelf, same order and same rule as the Discord panel: cheapest code first. prices[i] is the price of the (i+1)th cheapest code. */
function catalog() {
  return products.stock().sort(products.shelfOrder).map((p) => ({
    id: p.id,
    name: p.name,
    stock: p.stock,
    minPrice: p.min_price == null ? p.min_price : withFee(p.min_price),
    prices: p.stock ? products.cheapest(p.id, maxQty()).map((c) => c.price_cents) : [],
    key: capeKey(p) || String(p.id),
    texture: textureFor(p),
    full: fullTexture(p),
  }));
}

/** latepay: the payment came after the order ended and there was no stock left to hold for it (pollPayments). */
const paymentSeen = (o) => Boolean(o.pay_seen_at || setting.get(`latepay.${o.id}`));

// ---------- order view (what the buyer's private page shows) ----------
function viewOrder(o) {
  const items = orders.items(o).map((i) => ({ p: products.get(i.productId), quantity: i.quantity }));
  const coin = coinById(o.coin);
  let state;
  if (o.status === 'delivered') state = 'delivered';
  else if (o.status === 'pending' && o.last_status === 'check_hold') state = 'held';
  else if (o.status === 'pending' && !o.payment_id) state = 'preparing';
  else if (o.status === 'pending' && o.pay_seen_at) state = o.last_status === 'partial' ? 'partial' : 'confirming';
  else if (o.status === 'pending') state = 'waiting';
  else if (o.status === 'paid_no_stock') state = 'held';
  else state = o.status; // expired, cancelled
  const rows = o.status === 'delivered' ? codes.forOrder(o.id).filter((c) => c.sold_at && (c.status === 'sold' || c.status === 'bad')) : [];
  const v = {
    ref: o.id,
    state,
    product: orders.capeName(o, 'name'),
    items: items.map(({ p, quantity }) => ({ product: p?.name, texture: p ? textureFor(p) : null, quantity })),
    quantity: o.quantity,
    subtotalCents: o.total_cents - (o.fee_cents || 0),
    feeCents: o.fee_cents || 0,
    totalCents: o.total_cents,
    confirmations: confirmationsNeeded(coin),
    coin: coin ? { id: coin.id, label: coin.label, name: coin.name, network: cards.isCard(coin) ? null : content.t(`order.network_${coin.kind || 'utxo'}`, { name: coin.name }) } : null,
    createdAt: o.created_at,
    expiresAt: o.expires_at,
    timerStopped: Boolean(o.pay_seen_at),
    canVouch: o.status === 'delivered' && !o.vouched,
    vouched: Boolean(o.vouched),
    problemSent: orders.problemSent(o),
    canCancel: o.status === 'pending' && !o.pay_seen_at,
    email: o.web_email ? o.web_email.replace(/^(.)[^@]*(@.*)$/, '$1***$2') : null,
    reason: reasonFor(o, state, rows),
  };
  if (cards.isCard(o.coin)) {
    if (state === 'waiting') v.payUrl = o.pay_url;
  } else if (o.status === 'pending' && o.payment_id && state !== 'held') {
    v.address = o.pay_address;
    // Part paid: the full amount would have them pay twice, so only what is still missing is shown, if the wallet knows it.
    v.amount = state === 'partial' ? null : o.pay_amount;
    v.missing = state === 'partial' ? stillOwed(o.id) : null;
  }
  // Codes leave the database decrypted only here, only for the holder of the private link.
  if (o.status === 'delivered') {
    const cape = (c) => (items.length > 1 ? { cape: products.get(c.product_id)?.name } : {});
    v.codes = rows.map((c) => ({ ...cape(c), ...(c.status === 'sold' ? { code: codes.reveal(c) } : { [c.refund_owed ? 'refund' : 'replaced']: true }) }));
  }
  return v;
}

/** Why the order is in its state, when the page has something more exact to say (web.state_<reason>_body), else null. */
function reasonFor(o, state, rows) {
  if (state === 'confirming' && shopSwitch.paused()) return 'paused_order';
  if (cards.isCard(o.coin) && ['waiting', 'confirming', 'partial'].includes(state)) return `${state}_card`;
  if (state === 'partial') return stillOwed(o.id) ? 'partial_missing' : null;
  if (state === 'delivered') return rows.some((c) => c.status === 'sold') ? null : 'refund';
  if (cards.isCard(o.coin) && ['expired', 'cancelled'].includes(state) && setting.get(`cardback.before.${o.id}`)) return 'card_back';
  if (cards.isCard(o.coin) && state === 'expired' && paymentSeen(o)) return 'late_card';
  if (state !== 'cancelled') return null;
  if (paymentSeen(o)) return 'paid';
  return ['out_of_stock', 'setup_failed', 'price_changed'].includes(o.last_status) ? o.last_status : null;
}

async function qrFor(o, provider) {
  if (!o.payment_id || o.status !== 'pending' || ['check_hold', 'partial'].includes(o.last_status)) return null;
  const file = provider?.qrFile?.(o.id);
  if (file && fs.existsSync(file)) return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  return QRCode.toDataURL(o.pay_address || '', { width: 360, margin: 2 });
}

// ---------- pages ----------
// Read on every request so /reload (content.md) changes show straight away.
// Scripts and styles get a version from their contents, so nobody runs an old script on a new page.
const versionOf = (f) => (STATIC[f] ? `?v=${sha(fs.readFileSync(path.join(PUBLIC, f.slice(1)))).slice(0, 8)}` : '');
function page(name) {
  return fs.readFileSync(path.join(PUBLIC, name), 'utf8').replace(/(src|href)="(\/[\w.]+\.(?:js|css))"/g, (_, a, f) => `${a}="${f}${versionOf(f)}"`).replace(/\{\{([a-z0-9_.]+)\}\}/g, (_, k) => esc(content.t(k)));
}
const STATIC = { '/app.js': 'application/javascript', '/cape3d.js': 'application/javascript', '/checkout.js': 'application/javascript', '/order.js': 'application/javascript', '/vouches.js': 'application/javascript', '/common.js': 'application/javascript', '/topup.js': 'application/javascript', '/style.css': 'text/css', '/base.css': 'text/css', '/favicon.svg': 'image/svg+xml' };

// ---------- maintenance (config.store.maintenance) ----------
// Separate from the Discord /maintenance command. Read on every request so it can be flipped without a new server.
const inMaintenance = () => config.store?.maintenance === true;
const RETRY_AFTER_SECONDS = 3600;
const FULL_ALERT_EVERY_MS = 6 * 3600000;
const ORDER_CALLS = ['/api/order/cancel', '/api/order/vouch', '/api/order/problem'];
/** What an order opened before maintenance still needs to finish: its private page, the files it loads and its own API. */
function openInMaintenance(method, p) {
  if (method === 'POST') return ORDER_CALLS.includes(p);
  return method === 'GET' && (p === '/order' || p === '/api/order' || p === '/api/copy' || p === '/healthz' || Boolean(STATIC[p]) || p.startsWith('/fonts/'));
}
function sendMaintenance(res, p) {
  const extra = { 'cache-control': 'no-store', 'retry-after': String(RETRY_AFTER_SECONDS) };
  if (p.startsWith('/api/')) return send(res, 503, { error: 'maintenance', message: content.t('web.maintenance_body') }, 'application/json; charset=utf-8', extra);
  return send(res, 503, page('maintenance.html'), 'text/html; charset=utf-8', extra);
}
const MAX_CAPES_PER_ORDER = 25;
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;

function copyStrings() {
  const out = {};
  for (const [k, v] of Object.entries(content.shown())) if (k.startsWith('web.')) out[k.slice(4)] = v;
  return out;
}

// ---------- the store ----------
/**
 * hooks (wired to the bot in src/index.js, stubbed in tests):
 *   client                   the Discord client, for the dashboard
 *   screen(order)            -> Promise<{ ok }>   check 1 of 2: checks the codes before the buyer pays (swaps bad ones)
 *   provider                 -> payment provider ({ name, create(order, coin), qrFile })
 *   refresh()                -> re-render the Discord shop panel after stock changes
 *   log(text)                -> staff log line (never includes codes or tokens)
 *   alert(text)              -> message in staff actions, for something staff should act on
 *   vouch(order, comment)    -> Promise<{ error? }>   posts the order's vouch in Discord
 *   problem(order, message)  -> Promise<{ error? }>   tells staff the buyer needs help
 */
function createStore(hooks) {
  const { screen, refresh = () => {}, log = () => {}, alert = () => {} } = hooks;
  const dashboard = admin.createAdmin(hooks, { send, json, readJson, sameOrigin, limited });

  /** Runs after the order is reserved: checks codes, then makes the payment address. */
  async function prepare(o) {
    try {
      const first = await screen(o);
      if (!first.ok) {
        if (orders.release(o.id, 'cancelled')) orders.update(o.id, { last_status: first.priceChanged ? 'price_changed' : 'out_of_stock' });
        refresh();
        return;
      }
      const fresh = orders.get(o.id);
      if (fresh.status !== 'pending') return; // cancelled while checking
      const coin = coinById(o.coin);
      const card = cards.isCard(o.coin);
      if (card && !cards.allowed(fresh.total_cents)) throw new Error('the card total is outside its limits');
      const provider = card ? payments.providerFor(o.coin) : hooks.provider;
      // The return link carries no order token: it goes through the card company, and the token opens the codes.
      const pay = await provider.create(fresh, coin, card ? { item: o.items ? 'Minecraft cape codes' : `${orders.capeName(o, 'name')} code`, returnUrl: `${siteOrigin()}/order` } : undefined);
      if (orders.get(o.id).status !== 'pending') { // cancelled while the payment was being made
        if (card) return orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId }); // so its link gets closed
        const qr = provider.qrFile?.(o.id);
        if (qr) fs.rmSync(qr, { force: true });
        return;
      }
      orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId, pay_address: pay.address, pay_amount: pay.amount, pay_url: pay.url, last_status: 'waiting', expires_at: shopSwitch.holdUntil() });
      refresh();
    } catch (e) {
      console.error(`store prepare #${o.id}:`, e.message);
      if (orders.release(o.id, 'cancelled')) orders.update(o.id, { last_status: 'setup_failed' });
      refresh();
    }
  }

  let toldFullAt = 0;
  /** The shop-wide limits only fill up when someone opens orders without paying, and real buyers are turned away meanwhile. */
  function tellFull(all) {
    if (Date.now() - toldFullAt < FULL_ALERT_EVERY_MS) return;
    toldFullAt = Date.now();
    alert(`The website is turning buyers away because too many orders were opened without paying: ${all.open} open now holding ${all.codes} codes, ${all.ended} ended unpaid in the last 24 hours. The Discord shop still works. If this looks like someone doing it on purpose, close the website for a while: \`"maintenance": true\` under \`store\` in config.json, then restart the bot.`);
  }

  /** What the buyer wants: [{ productId, quantity }], each cape once, or null if it makes no sense. A page from before the cart sends one cape on its own. */
  function cartOf(body) {
    const list = Array.isArray(body.items) ? body.items : [body];
    if (!list.length || list.length > MAX_CAPES_PER_ORDER) return null;
    const items = list.map((i) => ({ productId: Number(i?.productId), quantity: Number(i?.quantity) }));
    if (!items.every((i) => Number.isInteger(i.productId) && Number.isInteger(i.quantity) && i.quantity >= 1)) return null;
    if (new Set(items.map((i) => i.productId)).size !== items.length) return null;
    return items.reduce((n, i) => n + i.quantity, 0) <= maxQty() ? items : null;
  }

  async function checkout(req, res, ip) {
    if (shopSwitch.paused()) return json(res, 503, { error: 'paused' });
    if (limited(ip, 'checkout', S.checkoutPerTenMinutes, 10 * 60000)) return json(res, 429, { error: 'slow_down' });
    const body = await readJson(req);
    const items = cartOf(body || {});
    const qty = items?.reduce((n, i) => n + i.quantity, 0);
    const coin = payments.methods().find((c) => c.id === body.coin);
    const expected = Number(body.expectedTotalCents);
    if (!items || !coin || !Number.isInteger(expected) || expected < 1) {
      return json(res, 400, { error: 'bad_request' });
    }
    if (cards.isCard(coin) && !cards.allowed(expected)) return json(res, 400, { error: 'card_limits' });
    let mail = null;
    if (email.enabled()) {
      mail = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(mail) || mail.length > 254) return json(res, 400, { error: 'bad_email' });
    }
    if (body.acceptTerms !== true) return json(res, 400, { error: 'terms' });
    if (!items.every((i) => products.get(i.productId)?.active)) return json(res, 404, { error: 'not_found', catalog: catalog() });
    // Stop one visitor (or a bot) from holding the whole shelf with unpaid orders.
    // Orders that ended unpaid count too: each keeps its payment amount and gets looked at for a day.
    const ih = ipHash(ip);
    const mine = orders.webUnpaid(ih);
    const all = orders.webUnpaid();
    if (mine.open >= S.maxOpenPerIp || mine.codes + qty > S.maxOpenCodesPerIp) return json(res, 429, { error: 'too_many_open' });
    if (mine.ended >= S.maxUnpaidPerIpPerDay) return json(res, 429, { error: 'too_many_unpaid' });
    if (all.open >= S.maxOpenOrders || all.codes + qty > S.maxOpenCodes || all.ended >= S.maxUnpaidPerDay) {
      tellFull(all);
      return json(res, 503, { error: 'busy' });
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const ref = crypto.randomBytes(9).toString('base64url');
    let o;
    try {
      o = orders.reserveItems(`web:${ref}`, items, coin.id, SHOP.reserveMinutes, { source: 'web', webTokenHash: sha(token), webIpHash: ih, maxTotalCents: expected });
    } catch (e) {
      if (/race|not available|another order/.test(e.message)) o = null;
      else throw e;
    }
    if (!o) return json(res, 409, { error: 'out_of_stock', catalog: catalog() });
    if (o.priceChanged) return json(res, 409, { error: 'price_changed', totalCents: o.total_cents, catalog: catalog() });
    if (mail) orders.update(o.id, { web_email: mail, web_token_enc: crypt.encrypt(token) });
    refresh();
    log(`Website order #${o.id} opened, ${qty}x ${orders.capeName(o, 'name')}, $${(o.total_cents / 100).toFixed(2)}, ${coin.label}`);
    prepare(o); // runs in the background, the page polls
    return json(res, 201, { token, ref: o.id });
  }

  function orderFromReq(req) {
    const token = String(req.headers['x-order-token'] || '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return orders.byWebToken(sha(token)) || null;
  }

  /** The order page's two boxes: a vouch and a message to staff. */
  async function tellDiscord(req, res, { field, max, send: post, refuse, full = () => false }) {
    const typed = (await readJson(req))?.[field];
    const o = orderFromReq(req);
    if (!o) return json(res, 404, { error: 'not_found' });
    const refused = refuse(o);
    if (refused) return json(res, 409, { error: refused });
    const text = typeof typed === 'string' ? oneLine(typed) : '';
    if (!text || text.length > max) return json(res, 400, { error: 'bad_text', max });
    if (full(o)) return json(res, 429, { error: 'too_many_messages' });
    const r = await post(o, text);
    if (r.error) return r.error === 'already' ? json(res, 409, { error: 'already' }) : json(res, 503, { error: 'not_sent' });
    return json(res, 200, { ok: true });
  }
  const vouchCall = { field: 'comment', max: 120, send: hooks.vouch, refuse: (o) => (o.status !== 'delivered' ? 'not_delivered' : o.vouched ? 'already' : null) };
  // Anyone can open an order, so without a payment on it only a few messages a day get to ping staff.
  const messagesFull = (o) => o.status !== 'delivered' && !paymentSeen(o)
    && (orders.webUnpaid(o.web_ip_hash).messages >= S.maxUnpaidMessagesPerIp || orders.webUnpaid().messages >= S.maxUnpaidMessages);
  const problemCall = { field: 'message', max: 300, send: hooks.problem, refuse: (o) => (orders.problemSent(o) ? 'already' : null), full: messagesFull };

  async function route(req, res) {
    const ip = clientIp(req);
    const url = new URL(req.url, 'http://store');
    const p = url.pathname;

    if (limited(ip, 'all', 240, 60000)) return json(res, 429, { error: 'slow_down' });
    if (await dashboard.route(req, res, { ip, url })) return;
    if (inMaintenance() && !openInMaintenance(req.method, p)) return sendMaintenance(res, p);

    if (req.method === 'GET') {
      if (p === '/' || p === '/index.html') return send(res, 200, page('index.html'), 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
      if (p === '/checkout') return send(res, 200, page('checkout.html'), 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
      if (p === '/vouches') return send(res, 200, page('vouches.html'), 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
      if (p === '/reviews') return send(res, 301, '', 'text/plain', { location: '/vouches' });
      if (p.startsWith('/creators/')) {
        const f = path.basename(p);
        const file = path.join(PUBLIC, 'creators', f);
        if (!/^[\w.-]+\.(jpg|jpeg|png|webp)$/.test(f) || !fs.existsSync(file)) return json(res, 404, { error: 'not_found' });
        return send(res, 200, fs.readFileSync(file), f.endsWith('png') ? 'image/png' : f.endsWith('webp') ? 'image/webp' : 'image/jpeg', { 'cache-control': 'public, max-age=86400' });
      }
      if (p.startsWith('/capes/')) {
        const f = path.basename(p);
        if (!CAPE_FILES.has(f)) return json(res, 404, { error: 'not_found' });
        return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'capes', f)), 'image/png', { 'cache-control': 'public, max-age=86400' });
      }
      if (p === '/order') return send(res, 200, page('order.html'), 'text/html; charset=utf-8', { 'cache-control': 'no-store' });
      if (p === '/topup') return send(res, 200, page('topup.html'), 'text/html; charset=utf-8', { 'cache-control': 'no-store' });
      if (STATIC[p]) return send(res, 200, fs.readFileSync(path.join(PUBLIC, p.slice(1))), STATIC[p], { 'cache-control': 'public, max-age=300' });
      if (p.startsWith('/fonts/')) {
        const f = path.basename(p);
        if (!/^[\w.-]+\.(woff2|otf|ttf)$/.test(f) || !fs.existsSync(path.join(FONTS, f))) return json(res, 404, { error: 'not_found' });
        return send(res, 200, fs.readFileSync(path.join(FONTS, f)), `font/${path.extname(f).slice(1)}`, { 'cache-control': 'public, max-age=86400' });
      }
      if (p === '/api/topup/session') {
        if (limited(ip, 'topup', 30, 60000)) return json(res, 429, { error: 'slow_down' });
        const gc = require('../credit/giftcards');
        const fx = require('../credit/fx');
        const tok = String(req.headers['x-topup-token'] || '');
        const sess = gc.getSessionByToken(tok);
        if (!sess) return json(res, 404, { error: 'invalid_session', message: 'This top-up link is invalid.' });
        if (!sess.used_at && sess.expires_at < Date.now()) return json(res, 410, { error: 'session_expired', message: 'This top-up link expired (15 minutes). Request a new one in Discord.' });
        const card = gc.cardTypeById(sess.card_type);
        if (!card) return json(res, 404, { error: 'card_disabled' });
        const rate = await fx.getUsdRate(card.currency);
        if (!rate) return json(res, 503, { error: 'fx_unavailable', message: 'Live exchange rate is unavailable right now. Top-ups are temporarily paused.' });
        const existing = sess.used_at
          ? db.prepare('SELECT ref, status, COALESCE(actual_credit_cents, credit_cents) creditCents, code_last4 last4, reject_reason rejectReason FROM giftcard_topups WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(sess.user_id)
          : null;
        return json(res, 200, {
          card: { id: card.id, name: card.name, currency: card.currency, allowedValues: card.allowedValues, guideText: card.guideText, whereToBuy: card.whereToBuy },
          rateMicros: rate.rateMicros,
          scamWarning: gc.gcConfig().scamWarning,
          existingTopup: existing,
        });
      }
      if (p === '/api/topup/status') {
        if (limited(ip, 'topup', 60, 60000)) return json(res, 429, { error: 'slow_down' });
        const gc = require('../credit/giftcards');
        const tok = String(req.headers['x-topup-token'] || '');
        const sess = gc.getSessionByToken(tok);
        if (!sess) return json(res, 404, { error: 'invalid_session' });
        const ref = String(url.searchParams.get('ref') || '').trim();
        const row = gc.getTopupByRef(ref);
        if (!row || row.user_id !== sess.user_id) return json(res, 404, { error: 'not_found' });
        return json(res, 200, { ref: row.ref, status: row.status, creditCents: row.actual_credit_cents || row.credit_cents, last4: row.code_last4, rejectReason: row.reject_reason });
      }
      if (p === '/api/catalog') {
        return json(res, 200, {
          products: catalog(), coins: coinsPublic(), fee: feePublic(), maxQuantity: maxQty(), reserveMinutes: shopSwitch.holdMinutes(), paused: shopSwitch.paused(),
          emailDelivery: email.enabled(), vouches: { count: vouches.publicCount(), latest: vouches.public({ limit: 3 }) },
          creators: (S.creators || []).map((c) => ({ ...c, image: picture('creators', c.image) })),
        });
      }
      if (p === '/api/vouches') return json(res, 200, vouchPage(url.searchParams.get('page')));
      if (p === '/api/skin') {
        if (limited(ip, 'skin', 20, 60000)) return json(res, 429, { error: 'slow_down' });
        const name = String(url.searchParams.get('name') || '').trim();
        if (!skins.NAME_RE.test(name)) return json(res, 400, { error: 'bad_name' });
        const got = await skins.skinOf(name).catch((e) => { console.error('store skin:', e.message); return { failed: true }; });
        if (got?.failed) return json(res, 503, { error: 'try_again' });
        return got?.skin ? json(res, 200, got) : json(res, 404, { error: got ? 'no_skin' : 'no_player' });
      }
      if (p === '/api/copy') return json(res, 200, copyStrings());
      if (p === '/api/order') {
        if (limited(ip, 'order', 60, 60000)) return json(res, 429, { error: 'slow_down' });
        const o = orderFromReq(req);
        if (!o) return json(res, 404, { error: 'not_found' });
        const v = viewOrder(o);
        v.qr = cards.isCard(o.coin) ? null : await qrFor(o, hooks.provider);
        return json(res, 200, v);
      }
      if (p === '/healthz') return json(res, 200, { ok: true });
      if (p.startsWith('/api/')) return json(res, 404, { error: 'not_found' });
      // Creators' links to the old site look like capeify.com/<name>.
      return send(res, 302, '', 'text/plain', { location: '/', 'cache-control': 'no-store' });
    }

    if (req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
      if (p === '/api/topup/submit') {
        if (limited(ip, 'topup_submit', 10, 60000)) return json(res, 429, { error: 'slow_down' });
        const gc = require('../credit/giftcards');
        const tok = String(req.headers['x-topup-token'] || '');
        const body = await readJson(req);
        const resObj = await gc.submitTopup({ token: tok, claimedMajor: body?.claimedMajor, rawCode: body?.rawCode, accepted: body?.accepted });
        if (!resObj.ok) return json(res, 400, { error: resObj.error, message: `Could not submit gift card (${resObj.error}).` });
        if (!resObj.autoCredited && hooks.onTopupSubmitted) await hooks.onTopupSubmitted(resObj.topup).catch(() => {});
        const row = resObj.topup;
        return json(res, 201, { ref: row.ref, status: row.status, creditCents: row.actual_credit_cents || row.credit_cents, last4: row.code_last4 });
      }
      if (p === '/api/topup/cancel') {
        if (limited(ip, 'topup_cancel', 10, 60000)) return json(res, 429, { error: 'slow_down' });
        const gc = require('../credit/giftcards');
        const tok = String(req.headers['x-topup-token'] || '');
        const sess = gc.getSessionByToken(tok);
        if (!sess) return json(res, 404, { error: 'invalid_session' });
        const body = await readJson(req);
        const row = gc.getTopupByRef(String(body?.ref || ''));
        if (!row || row.user_id !== sess.user_id) return json(res, 404, { error: 'not_found' });
        const canc = gc.cancelByBuyer(row.id, sess.user_id);
        if (!canc.ok) return json(res, 409, { error: canc.error, message: 'Cannot cancel once an owner has started checking this card.' });
        if (hooks.onTopupUpdated) await hooks.onTopupUpdated(canc.topup).catch(() => {});
        return json(res, 200, { ref: canc.topup.ref, status: canc.topup.status, creditCents: canc.topup.credit_cents, last4: canc.topup.code_last4 });
      }
      if (p === '/api/checkout') return checkout(req, res, ip);
      if (p === '/api/order/cancel') {
        if (limited(ip, 'cancel', 10, 60000)) return json(res, 429, { error: 'slow_down' });
        const o = orderFromReq(req);
        if (!o) return json(res, 404, { error: 'not_found' });
        if (o.status !== 'pending' || o.pay_seen_at) return json(res, 409, { error: 'cannot_cancel' });
        if (!orders.release(o.id, 'cancelled', { unpaid: true })) return json(res, 409, { error: 'cannot_cancel' });
        refresh();
        log(`Website order #${o.id} was cancelled by the buyer. Its codes are back on sale.`);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/order/vouch' || p === '/api/order/problem') {
        if (limited(ip, 'tell', 10, 60000)) return json(res, 429, { error: 'slow_down' });
        return tellDiscord(req, res, p === '/api/order/vouch' ? vouchCall : problemCall);
      }
      return json(res, 404, { error: 'not_found' });
    }
    return json(res, 405, { error: 'method' });
  }

  // Orders whose setup never finished (eg the bot restarted mid check) go back on the shelf.
  const sweep = () => {
    const stuck = db.prepare(`SELECT * FROM orders WHERE source = 'web' AND status = 'pending' AND payment_id IS NULL AND created_at < ?`).all(Date.now() - 5 * 60000);
    for (const o of stuck) {
      if (orders.release(o.id, 'cancelled', { unpaid: true })) orders.update(o.id, { last_status: 'setup_failed' });
    }
    if (stuck.length) refresh();
  };
  sweep();
  const sweeper = setInterval(sweep, 60000);
  sweeper.unref();

  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      // Never log request bodies, headers or codes. Just the message.
      console.error('store:', e.message);
      if (!res.headersSent) json(res, e.status || 500, { error: e.status ? 'bad_request' : 'server_error' });
    });
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 20000;
  server._prepare = prepare;
  server.on('close', () => clearInterval(sweeper));
  return server;
}

/** Starts the store if STORE_PORT is set or config.store.enabled is true. */
function start(hooks) {
  const port = Number(process.env.STORE_PORT || (S.enabled ? S.port : 0));
  if (!port) return null;
  const host = process.env.STORE_HOST || S.host;
  const server = createStore(hooks);
  server.on('error', (e) => {
    console.error(`Website store can't listen on ${host}:${port}: ${e.message}. Trying again in 15s.`);
    if (e.code === 'EADDRINUSE') setTimeout(() => server.listen(port, host), 15000);
  });
  server.listen(port, host, () => console.log(`Website store on http://${host}:${port}`));
  return server;
}

module.exports = { createStore, start, catalog, viewOrder, capeKey, _test: { resetLimits: () => buckets.clear() } };
