// Private dashboard for Capeify's admins, on the website's own server.
//
// Cloudflare Access is the login. Every request under the dashboard path and /api/admin is checked again here
// (src/store/access.js) before anything is read, the page's own script and stylesheet included.
// Off unless STORE_ADMIN_PATH, STORE_ACCESS_TEAM and STORE_ACCESS_AUD are all set.
//
// No answer from here ever contains a code. The most a code is shown is its last 5 characters.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../../config.json');
const { products } = require('../db');
const { feePercent } = require('../fees');
const { t } = require('../ui');
const { httpFetch } = require('../net');
const sup = require('../features/suppliers');
const report = require('./report');
const { createAccess } = require('./access');

const PUBLIC = path.join(__dirname, 'public');
const FILES = { '/admin.js': 'application/javascript', '/admin.css': 'text/css' };
const HOUSE = 'house';
const MAX_CODES = 200;
const MAX_CODES_BYTES = 32 * 1024;
const JOB_KEEP_MS = 3600000;
const NAME_WAIT_MS = 3000;

/** The three settings, or null when the dashboard is off. */
function settings(env = process.env) {
  const s = { path: env.STORE_ADMIN_PATH, team: env.STORE_ACCESS_TEAM, aud: env.STORE_ACCESS_AUD };
  if (!s.path || !s.team || !s.aud) return null;
  if (!/^(\/[\w-]+)+$/.test(s.path) || /^\/api(\/|$)/.test(s.path) || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(s.team)) {
    console.error('Dashboard is off: STORE_ADMIN_PATH should look like /name and STORE_ACCESS_TEAM like name.cloudflareaccess.com.');
    return null;
  }
  return s;
}

function timeZone(tz) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC' }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Shows Discord names for ids. Remembered while the bot runs, so a page of orders asks Discord once per person. */
function nameLookup(client) {
  const known = new Map([[HOUSE, 'Capeify']]);
  const say = (u) => u.globalName || u.username;
  return async (id) => {
    if (String(id).startsWith('web:')) return 'Website buyer';
    if (known.has(id)) return known.get(id);
    let timer;
    const late = new Promise((r) => { timer = setTimeout(r, NAME_WAIT_MS, null); });
    const asked = Promise.resolve(client?.users?.cache?.get(id) || client?.users?.fetch(id)).catch(() => null);
    const u = await Promise.race([asked, late]);
    clearTimeout(timer);
    if (!u) return `Discord user ${String(id).slice(-4)}`;
    known.set(id, say(u));
    return say(u);
  };
}

/** One listing at a time, kept in memory. The pasted codes are never put on the job. */
function jobList() {
  const jobs = new Map();
  let busy = null;
  return {
    get(id) {
      for (const [k, j] of jobs) if (j.endedAt && Date.now() - j.endedAt > JOB_KEEP_MS) jobs.delete(k);
      return jobs.get(id);
    },
    busy: () => busy,
    start(total, run) {
      const id = crypto.randomBytes(12).toString('base64url');
      const job = { state: 'checking', done: 0, total, result: null };
      jobs.set(id, job);
      busy = id;
      run((done, all) => { job.done = done; job.total = all; })
        .then((end) => Object.assign(job, end))
        .catch((e) => {
          console.error('Dashboard listing failed:', e.message);
          job.state = 'failed';
        })
        .finally(() => { job.endedAt = Date.now(); busy = null; });
      return id;
    },
  };
}

function createAdmin(hooks, { send, json, readJson, sameOrigin }) {
  const on = settings();
  const access = on && createAccess({ team: on.team, aud: on.aud, fetch: hooks.fetch || httpFetch });
  const { client } = hooks;
  const nameOf = nameLookup(client);
  const jobs = jobList();
  const noStore = { 'cache-control': 'no-store' };
  const bad = (res, error, message, status = 400) => json(res, status, { error, message });

  /** Swaps { id } for { name } so ids never leave the server. */
  const named = (rows) => Promise.all(rows.map(async ({ id, ...rest }) => ({ name: await nameOf(id), own: id === HOUSE, ...rest })));

  // ---------- reads ----------
  async function getReport(res, q) {
    const days = Number(q.get('days') ?? 30);
    const tz = timeZone(q.get('tz'));
    if (!report.PERIODS.includes(days)) return bad(res, 'bad_period', 'Pick 7, 30, 90 or 0 days.');
    if (!tz) return bad(res, 'bad_time_zone', 'That time zone is not one the server knows.');
    const r = report.report(days);
    return json(res, 200, { ...r, suppliers: await named(r.suppliers), buyers: await named(r.buyers), notes: report.notes(r, tz) });
  }

  async function getStock(res) {
    const capes = await Promise.all(report.stock().map(async (p) => ({
      ...p, groups: await Promise.all(p.groups.map(async ({ id, ...g }) => ({ seller: await nameOf(id), ...g }))),
    })));
    const fee = { percent: feePercent(), minCents: Math.round((Number(config.shop.buyerFeeMinUsd) || 0) * 100) };
    return json(res, 200, { capes, fee, maxCodes: MAX_CODES, job: jobs.busy() });
  }

  async function getOrders(res, q) {
    const page = Number(q.get('page') ?? 1);
    if (!Number.isInteger(page) || page < 1) return bad(res, 'bad_page', 'That page does not exist.');
    const r = report.orderPage(page);
    const orders = await Promise.all(r.orders.map(async ({ buyerId, ...o }) => ({ ...o, buyer: await nameOf(buyerId) })));
    return json(res, 200, { ...r, orders });
  }

  // ---------- house stock ----------
  /** The checker's answers come from outside, so make sure none of them repeats a whole code. */
  const hideCodes = (list) => (text) => list.reduce((s, c) => s.split(c).join(sup.maskCode(c)), String(text));
  const alreadyRow = ({ code, row }) => ({ code: sup.maskCode(code), why: sup.statusWhy[row.status] || row.status, cape: products.get(row.product_id)?.name || null });

  async function runListing(l, progress) {
    const hide = hideCodes(l.pasted);
    let r;
    try {
      r = await sup.listStock(client, HOUSE, l, { onProgress: progress });
    } catch (e) {
      console.error('Dashboard listing:', hide(e.message));
      return { state: 'failed', result: { added: l.added || 0 } };
    }
    if (r.error && !r.already?.length) return { state: 'failed', result: { added: 0, error: hide(r.error) } };
    const { added = 0, skipped = 0, failed = [], held = 0, already = [], status = null } = r;
    return { state: 'done', result: { added, skipped, failed: failed.map(hide), held, already: already.map(alreadyRow), status } };
  }

  function listCodes(res, body, p) {
    if (!p.active) return bad(res, 'bad_cape', 'That cape is not in the shop.');
    const cents = sup.parsePrice(body.price);
    if (!cents) return badPrice(res);
    if (typeof body.codes !== 'string') return bad(res, 'no_codes', 'Paste at least one code.');
    if (Buffer.byteLength(body.codes) > MAX_CODES_BYTES) return bad(res, 'too_big', 'That is too much text for one go. Split it up.', 413);
    const pasted = sup.splitCodes(body.codes);
    if (!pasted.length) return bad(res, 'no_codes', 'Paste at least one code.');
    if (pasted.length > MAX_CODES) return bad(res, 'too_many', `You can list up to ${MAX_CODES} codes at once. You pasted ${pasted.length}.`);
    if (jobs.busy()) return json(res, 409, { error: 'busy', message: 'Another listing is still being checked.', job: jobs.busy() });
    const job = jobs.start(pasted.length, (progress) => runListing({ pid: p.id, cents, pasted }, progress));
    return json(res, 202, { job });
  }

  const badPrice = (res) => bad(res, 'bad_price', t('supply.bad_price', { min: `$${config.shop.minPriceUsd}`, max: `$${config.shop.maxPriceUsd}` }));

  function setPrice(res, body, p) {
    const cents = sup.parsePrice(body.price);
    if (!cents) return badPrice(res);
    const r = sup.repriceStock(client, HOUSE, p, cents);
    if (r.count) sup.pingUndercut(client, p.id, cents, HOUSE).catch((e) => console.warn('undercut', e.message));
    return json(res, 200, { ...r, count: r.count + r.inReview, priceCents: cents });
  }

  const pull = async (res, body, p) => json(res, 200, await sup.pullStock(client, HOUSE, p));

  const POSTS = { '/api/admin/codes': listCodes, '/api/admin/price': setPrice, '/api/admin/pull': pull };

  // ---------- routing ----------
  async function api(req, res, url) {
    const p = url.pathname;
    if (req.method === 'POST') {
      if (!req.headers.origin || !sameOrigin(req)) return bad(res, 'forbidden', 'This can only be sent from the dashboard.', 403);
      if (p === '/api/admin/credit/balance-used') {
        const gc = require('../credit/giftcards');
        const creditConfig = require('../credit/config');
        const ownerId = [...creditConfig.ownerIds()][0];
        if (!ownerId) return bad(res, 'no_owners', 'CREDIT_OWNER_IDS is not configured.', 403);
        const r = gc.markBalanceUsed(ownerId);
        return json(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/admin/credit/stolen') {
        const gc = require('../credit/giftcards');
        const creditConfig = require('../credit/config');
        const ownerId = [...creditConfig.ownerIds()][0];
        if (!ownerId) return bad(res, 'no_owners', 'CREDIT_OWNER_IDS is not configured.', 403);
        const body = await readJson(req, 4096);
        const topupId = Number(body?.topupId);
        if (!Number.isInteger(topupId) || topupId <= 0) return bad(res, 'bad_topup', 'Invalid gift card ID.');
        const r = gc.markStolen(topupId, ownerId, String(body?.reason || 'Marked stolen on owner dashboard').slice(0, 300));
        return json(res, r.ok ? 200 : 400, r);
      }
      if (!Object.hasOwn(POSTS, p)) return json(res, 404, { error: 'not_found' });
      const body = await readJson(req, MAX_CODES_BYTES * 2); // line breaks take two bytes in JSON
      const cape = Number.isInteger(body?.productId) && products.get(body.productId);
      if (!cape) return bad(res, 'bad_cape', 'Pick a cape.');
      return POSTS[p](res, body, cape);
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'method' });
    if (p === '/api/admin/report') return getReport(res, url.searchParams);
    if (p === '/api/admin/stock') return getStock(res);
    if (p === '/api/admin/orders') return getOrders(res, url.searchParams);
    if (p === '/api/admin/credit') {
      const gc = require('../credit/giftcards');
      const data = gc.dashboardStats();
      const recent = await Promise.all(data.recentGiftCards.map(async ({ user_id, ...rest }) => ({ ...rest, buyer: await nameOf(user_id) })));
      return json(res, 200, { ...data, recentGiftCards: recent });
    }
    const job = p.startsWith('/api/admin/jobs/') && jobs.get(p.slice('/api/admin/jobs/'.length));
    if (job) return json(res, 200, { state: job.state, done: job.done, total: job.total, result: job.result });
    return json(res, 404, { error: 'not_found' });
  }

  function file(req, res, rest) {
    if (req.method !== 'GET') return json(res, 405, { error: 'method' });
    if (rest === '' || rest === '/') {
      const html = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8').replaceAll('{{path}}', on.path);
      return send(res, 200, html, 'text/html; charset=utf-8', noStore);
    }
    if (!Object.hasOwn(FILES, rest)) return json(res, 404, { error: 'not_found' });
    return send(res, 200, fs.readFileSync(path.join(PUBLIC, rest.slice(1))), FILES[rest], noStore);
  }

  /** Answers the request and returns true if it is for the dashboard, otherwise returns false. */
  async function route(req, res, { url }) {
    const p = url.pathname;
    const isApi = p === '/api/admin' || p.startsWith('/api/admin/');
    if (!on) {
      if (isApi) json(res, 404, { error: 'not_found' });
      return isApi;
    }
    const isPage = p === on.path || p.startsWith(`${on.path}/`);
    if (!isApi && !isPage) return false;
    if (!(await access.verify(req.headers['cf-access-jwt-assertion']))) json(res, 403, { error: 'forbidden' });
    else if (isApi) await api(req, res, url);
    else file(req, res, p.slice(on.path.length));
    return true;
  }

  return { route };
}

module.exports = { createAdmin };
