// The admin dashboard: who gets in, what it answers, and listing Capeify's own codes from it.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-admin-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.STORE_TRUST_PROXY = '1';
delete process.env.STORE_ORIGIN;
const TEAM = 'example.cloudflareaccess.com';
const AUD = 'aud-of-the-test-app';
const PAGE = '/back-room';
Object.assign(process.env, { STORE_ADMIN_PATH: PAGE, STORE_ACCESS_TEAM: TEAM, STORE_ACCESS_AUD: AUD });

const { products, codes, orders, suppliers, trust, setting, db } = require('../src/db');
const config = require('../config.json');
const codecheck = require('../src/codecheck');
const guild = require('../src/guild');
const store = require('../src/store/server');
const { createAccess } = require('../src/store/access');
config.store.maintenance = false;

// ---------- a stand-in for Cloudflare's signing keys ----------
const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = { k1: pair(), k2: pair() };
const stranger = pair();
const jwk = (kid) => ({ ...keys[kid].publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const claims = (over = {}) => {
  const t = Math.floor(Date.now() / 1000);
  return { iss: `https://${TEAM}`, aud: [AUD], email: 'admin@example.test', iat: t, nbf: t, exp: t + 600, ...over };
};
const jwt = (payload = claims(), { kid = 'k1', key = keys[kid]?.privateKey, head = {} } = {}) => {
  const data = `${b64({ alg: 'RS256', typ: 'JWT', kid, ...head })}.${b64(payload)}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
};
const certs = { served: ['k1'], down: false, asked: 0 };
const certsFetch = async (url) => {
  certs.asked++;
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  if (certs.down) throw new Error('certs unreachable');
  return new Response(JSON.stringify({ keys: certs.served.map(jwk) }));
};

// ---------- a stand-in for Discord ----------
const posted = [];
const textOf = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c))).replaceAll('\u200e', '');
const client = {
  channels: { fetch: async (id) => ({ id, isTextBased: () => true, messages: { fetch: async () => null }, send: async (p) => { posted.push({ to: id, text: textOf(p) }); return { id: 'm1', channelId: id }; } }) },
  users: {
    cache: new Map([['700', { username: 'cachedname', globalName: 'Cached Name' }]]),
    fetch: async (id) => { if (id === '799') throw new Error('Unknown User'); return { username: `user${id}`, send: async (p) => posted.push({ to: `dm:${id}`, text: textOf(p) }) }; },
  },
};
guild.set('logSuppliers', 'supplier-log');
guild.set('logSupplierChanges', 'change-log');
guild.set('logActions', 'actions');

const servers = [];
async function serve(hooks = {}) {
  const server = store.createStore({ screen: async () => ({ ok: true }), provider: { name: 'x' }, client, fetch: certsFetch, ...hooks });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
let base;
const realCheck = codecheck.checkListing;
before(async () => { base = await serve(); });
after(async () => {
  servers.forEach((s) => s.close());
  await new Promise((r) => setTimeout(r, 3200)); // the shop panel refresh waits three seconds
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { store._test.resetLimits(); posted.length = 0; codecheck.checkListing = realCheck; });

const get = (p, token = jwt(), at = base) => fetch(at + p, { headers: token ? { 'cf-access-jwt-assertion': token } : {}, redirect: 'manual' });
const post = (p, body, { token = jwt(), origin = base, headers = {} } = {}) => fetch(base + p, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...(token ? { 'cf-access-jwt-assertion': token } : {}), ...(origin ? { origin } : {}), ...headers },
});
const ADMIN_GETS = [PAGE, `${PAGE}/`, `${PAGE}/admin.js`, `${PAGE}/admin.css`, `${PAGE}/nothing`, '/api/admin', '/api/admin/report', '/api/admin/stock', '/api/admin/orders', '/api/admin/jobs/abc', '/api/admin/nothing'];

let seq = 0;
const cape = () => products.add(`Admin Cape ${++seq}`, '', '');
const code = () => `AD${String(++seq).padStart(3, '0')}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
async function finished(id) {
  for (let i = 0; i < 200; i++) {
    const j = await (await get(`/api/admin/jobs/${id}`)).json();
    if (j.state !== 'checking') return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the listing never finished');
}
async function listAll(body) {
  const r = await post('/api/admin/codes', body);
  assert.equal(r.status, 202);
  return finished((await r.json()).job);
}

// ---------- login ----------
const badTokens = {
  missing: () => null,
  empty: () => ' ',
  garbage: () => 'not.a.token',
  'signed by someone else': () => jwt(claims(), { key: stranger.privateKey }),
  'body changed after signing': () => { const [h, , s] = jwt().split('.'); return `${h}.${b64(claims({ email: 'other@example.test' }))}.${s}`; },
  'signature cut off': () => `${jwt().split('.').slice(0, 2).join('.')}.`,
  'alg none': () => `${b64({ alg: 'none', kid: 'k1' })}.${b64(claims())}.`,
  'alg none with a signature': () => { const [, b, s] = jwt().split('.'); return `${b64({ alg: 'none', kid: 'k1' })}.${b}.${s}`; },
  'HS256 with the public key as the secret': () => {
    const data = `${b64({ alg: 'HS256', kid: 'k1' })}.${b64(claims())}`;
    const secret = keys.k1.publicKey.export({ type: 'spki', format: 'pem' });
    return `${data}.${crypto.createHmac('sha256', secret).update(data).digest('base64url')}`;
  },
  'a good signature under another algorithm name': () => jwt(claims(), { head: { alg: 'RS512' } }),
  'another app': () => jwt(claims({ aud: ['some-other-app'] })),
  'aud that only starts the same': () => jwt(claims({ aud: `${AUD}-2` })),
  'no aud': () => jwt(claims({ aud: undefined })),
  'another team': () => jwt(claims({ iss: 'https://evil.cloudflareaccess.com' })),
  'no issuer': () => jwt(claims({ iss: undefined })),
  expired: () => jwt(claims({ exp: Math.floor(Date.now() / 1000) - 61 })),
  'no expiry': () => jwt(claims({ exp: undefined })),
  'expiry as text': () => jwt(claims({ exp: '99999999999' })),
  'not valid yet': () => jwt(claims({ nbf: Math.floor(Date.now() / 1000) + 90 })),
  'no email': () => jwt(claims({ email: undefined })),
  'blank email': () => jwt(claims({ email: '  ' })),
  'unknown key id': () => jwt(claims(), { kid: 'k9', key: stranger.privateKey }),
  'no key id': () => jwt(claims(), { head: { kid: undefined } }),
};

test('a good login gets the page, its files and the numbers, none of it cached', async () => {
  for (const p of [PAGE, `${PAGE}/admin.js`, `${PAGE}/admin.css`, '/api/admin/report', '/api/admin/stock', '/api/admin/orders']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get('cache-control'), 'no-store', p);
  }
  assert.equal((await get('/api/admin/nothing')).status, 404);
  assert.equal((await get(`${PAGE}/server.js`)).status, 404);
});

test('without a good login every dashboard URL answers 403 and shows nothing', async () => {
  for (const [why, make] of Object.entries(badTokens)) {
    for (const p of ADMIN_GETS) {
      const r = await get(p, make());
      assert.equal(r.status, 403, `${why}: GET ${p}`);
      assert.equal(await r.text(), '{"error":"forbidden"}');
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    store._test.resetLimits();
    for (const p of ['/api/admin/codes', '/api/admin/price', '/api/admin/pull']) assert.equal((await post(p, {}, { token: make() })).status, 403, `${why}: POST ${p}`);
  }
});

test('the login only counts in the Cloudflare header, not in a cookie or an Authorization header', async () => {
  const token = jwt();
  const r = await fetch(`${base}/api/admin/report`, { headers: { authorization: `Bearer ${token}`, cookie: `CF_Authorization=${token}` } });
  assert.equal(r.status, 403);
});

test('the dashboard files are not on the public site', async () => {
  for (const p of ['/admin.js', '/admin.css', '/admin.html', '/admin', '/creators/admin.html', `${PAGE.toUpperCase()}`]) {
    const r = await get(p, null);
    assert.notEqual(r.status, 200, p);
  }
});

test('tokens up to a minute out are fine, and a single aud can be plain text', async () => {
  const access = createAccess({ team: TEAM, aud: AUD, fetch: certsFetch });
  const t = Math.floor(Date.now() / 1000);
  assert.deepEqual(await access.verify(jwt(claims({ exp: t - 50, nbf: t + 50, aud: AUD }))), { email: 'admin@example.test' });
});

test('a new signing key is picked up, but unknown key ids ask Cloudflare at most once a minute', async () => {
  let at = Date.now();
  let asked = 0;
  let served = ['k1'];
  const access = createAccess({ team: TEAM, aud: AUD, now: () => at, fetch: async () => { asked++; return new Response(JSON.stringify({ keys: served.map(jwk) })); } });
  const forever = (kid, key) => jwt(claims({ exp: 9999999999 }), { kid, key });
  assert.ok(await access.verify(forever('k1')));
  assert.ok(await access.verify(forever('k1')));
  assert.equal(asked, 1, 'saved keys are used');
  served = ['k2'];
  at += 61000;
  assert.ok(await access.verify(forever('k2')), 'the new key works straight away');
  assert.equal(asked, 2);
  assert.equal(await access.verify(forever('k1')), null, 'the old key was taken away');
  for (let i = 0; i < 20; i++) assert.equal(await access.verify(forever(`x${i}`, stranger.privateKey)), null);
  assert.equal(asked, 2, 'made up key ids do not reach Cloudflare again within the minute');
  at += 61000;
  await Promise.all(Array.from({ length: 5 }, (_, i) => access.verify(forever(`y${i}`, stranger.privateKey))));
  assert.equal(asked, 3, 'five at the same moment share one question');
  at += 3600001;
  assert.ok(await access.verify(forever('k2')));
  assert.equal(asked, 4, 'keys are asked for again after an hour');
});

test('Cloudflare keys unreachable, broken or gone: nobody gets in, and it works again afterwards', async () => {
  let at = Date.now();
  let answer = async () => { throw new Error('down'); };
  const access = createAccess({ team: TEAM, aud: AUD, now: () => at, fetch: (...a) => answer(...a) });
  const token = jwt(claims({ exp: 9999999999 }));
  for (const broken of [answer, async () => new Response('no', { status: 503 }), async () => new Response('<html>'), async () => new Response('{}'), async () => new Response('{"keys":[]}')]) {
    answer = broken;
    assert.equal(await access.verify(token), null);
    at += 61000;
  }
  answer = async () => new Response(JSON.stringify({ keys: [jwk('k1')] }));
  assert.ok(await access.verify(token));
  answer = async () => { throw new Error('down'); };
  at += 3600001;
  assert.equal(await access.verify(token), null, 'keys older than an hour are not trusted');

  certs.down = true;
  const cold = await serve();
  assert.equal((await get('/api/admin/report', jwt(), cold)).status, 403);
  certs.down = false;
});

test('any setting missing or malformed: the dashboard is off and looks like it does not exist', async () => {
  for (const [k, v] of [['STORE_ADMIN_PATH', ''], ['STORE_ACCESS_TEAM', ''], ['STORE_ACCESS_AUD', ''], ['STORE_ADMIN_PATH', '/'], ['STORE_ADMIN_PATH', '/api/admin'], ['STORE_ACCESS_TEAM', 'https://x.example']]) {
    const was = process.env[k];
    process.env[k] = v;
    const off = await serve();
    process.env[k] = was;
    const page = await get(PAGE, jwt(), off);
    const nothing = await get('/no-such-page', null, off);
    assert.equal(page.status, nothing.status, `${k}=${v}`);
    assert.equal(await page.text(), await nothing.text());
    for (const p of ['/api/admin/report', '/api/admin/stock']) {
      const r = await get(p, jwt(), off);
      assert.equal(r.status, 404, `${k}=${v}: ${p}`);
      assert.deepEqual(await r.json(), { error: 'not_found' });
    }
    config.store.maintenance = true;
    const closed = await get('/api/admin/report', jwt(), off);
    config.store.maintenance = false;
    assert.equal(closed.status, 404, 'in maintenance too, where the rest of the site answers 503');
  }
});

test('the dashboard works while the website is in maintenance', async () => {
  config.store.maintenance = true;
  try {
    assert.equal((await get('/', null)).status, 503);
    assert.equal((await get(PAGE)).status, 200);
    assert.equal((await get('/api/admin/report')).status, 200);
    assert.equal((await get('/api/admin/report', null)).status, 403);
    assert.equal((await post('/api/admin/pull', { productId: cape() })).status, 200);
  } finally {
    config.store.maintenance = false;
  }
});

test('changes need an Origin header from our own site', async () => {
  const productId = cape();
  codes.add(productId, 'house', 500, [code()]);
  assert.equal((await post('/api/admin/pull', { productId }, { origin: null })).status, 403);
  assert.equal((await post('/api/admin/pull', { productId }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/admin/pull', { productId }, { headers: { 'content-type': 'text/plain' } })).status, 403);
  assert.equal(codes.lowestOf('house', productId), 500, 'nothing was pulled');
  assert.equal((await post('/api/admin/pull', { productId })).status, 200);
  assert.equal(codes.lowestOf('house', productId), null);
});

// ---------- numbers ----------
test('report, stock and orders use names, and never show ids, codes, addresses or emails', async () => {
  suppliers.setStatus('700', 'approved');
  const pid = cape();
  const secret = [code(), code(), code()];
  codes.add(pid, '700', 1000, secret.slice(0, 2));
  codes.add(pid, 'house', 1500, secret.slice(2));
  const a = orders.reserve('799', pid, 1, 'ltc', 30);
  orders.update(a.id, { pay_address: 'ltc1qsecretaddress', web_email: 'buyer@example.test', web_token_hash: 'tokenhash', web_token_enc: 'tokenenc' });
  orders.fulfill(a.id);
  const b = orders.reserve('web:someref', pid, 1, 'btc', 30, { source: 'web' });
  orders.fulfill(b.id);
  orders.reserve('701', pid, 1, 'ltc', 30);
  await new Promise((r) => setTimeout(r, 5));

  const report = await (await get('/api/admin/report?days=7&tz=Europe/Oslo')).json();
  assert.ok(report.suppliers.some((s) => s.name === 'Cached Name'));
  assert.deepEqual(report.buyers.map((x) => x.name).sort(), ['Discord user 799', 'Website buyer']);
  const stock = await (await get('/api/admin/stock')).json();
  const mine = stock.capes.find((c) => c.productId === pid);
  assert.equal(mine.reserved, 1);
  const page = await (await get('/api/admin/orders?page=1')).json();
  assert.deepEqual(page.orders.slice(0, 3).map((o) => [o.buyer, o.status, o.source, o.item.slice(0, 3)]), [['user701', 'open', 'discord', '1x '], ['Website buyer', 'delivered', 'web', '1x '], ['Discord user 799', 'delivered', 'discord', '1x ']]);

  const all = JSON.stringify([report, stock, page]);
  for (const s of [...secret, 'ltc1qsecretaddress', 'buyer@example.test', 'tokenhash', 'tokenenc', 'someref', '"700"', '"799"']) assert.ok(!all.includes(s), `${s} must not be sent`);
});

test('stock groups by seller and price, with what the buyer pays', async () => {
  suppliers.setStatus('700', 'approved');
  const pid = cape();
  codes.add(pid, '700', 1000, [code(), code()]);
  codes.add(pid, 'house', 200, [code()]);
  codes.add(pid, 'house', 200, [code()], 'review');
  const { capes, fee } = await (await get('/api/admin/stock')).json();
  const c = capes.find((x) => x.productId === pid);
  assert.deepEqual(c.groups, [
    { seller: 'Capeify', own: true, priceCents: 200, buyerCents: 250, count: 1 },
    { seller: 'Cached Name', own: false, priceCents: 1000, buyerCents: 1075, count: 2 },
  ]);
  assert.equal(c.inReview, 1);
  assert.deepEqual(fee, { percent: 7.5, minCents: 50 });
});

test('bad questions get a 400, not a crash', async () => {
  for (const p of ['report?days=8', 'report?days=x', 'report?tz=Mars/Base', 'orders?page=0', 'orders?page=x']) assert.equal((await get(`/api/admin/${p}`)).status, 400, p);
  assert.equal((await get('/api/admin/orders?page=9999')).status, 200, 'past the end shows the last page');
});

// ---------- listing ----------
test('pasted codes are checked and go on sale as house stock, and the money is all Capeify\'s', async () => {
  const pid = cape();
  const [good, spaced] = [code(), code()];
  const { state, result } = await (async () => {
    codecheck.checkListing = async (_p, list, onProgress) => { await onProgress(list.length, list.length); return { good: list, bad: [], unknown: [] }; };
    return listAll({ productId: pid, price: '4,50', codes: `${good}\r\n\r\n  ${spaced} \n${good}` });
  })();
  assert.equal(state, 'done');
  assert.deepEqual(result, { added: 2, skipped: 0, failed: [], held: 0, already: [], status: 'available' });
  const row = codes.find(good);
  assert.deepEqual([row.supplier_id, row.price_cents, row.status], ['house', 450, 'available']);
  const o = orders.reserve('buyer-of-house', pid, 1, 'ltc', 30);
  assert.deepEqual(orders.fulfill(o.id).shares, [], 'no supplier is owed anything');
});

test('codes that fail, are already here, or could not be checked are each reported, with codes cut to 5 characters', async () => {
  const pid = cape();
  const [good, used, unsure, listed] = [code(), code(), code(), code()];
  codes.add(pid, '700', 900, [listed]);
  codecheck.checkListing = async (_p, list) => ({ good: [good], bad: [{ code: used, why: `${used} was already redeemed` }], unknown: list.filter((c) => c === unsure), unknownWhy: 'the checker is busy' });
  const r = await post('/api/admin/codes', { productId: pid, price: '3', codes: [good, used, unsure, listed].join('\n') });
  const { job } = await r.json();
  const j = await finished(job);
  const cut = (c) => `…${c.slice(-5)}`;
  assert.deepEqual(j.result, { added: 1, skipped: 0, failed: [`${cut(used)} was already redeemed`], held: 1, already: [{ code: cut(listed), why: 'already on sale', cape: products.get(pid).name }], status: 'available' });
  const everything = JSON.stringify([j, posted.filter((p) => p.to === 'actions')]);
  for (const c of [good, unsure, listed, used]) assert.ok(!everything.includes(c));
  assert.equal(codes.find(unsure).status, 'review', 'not on sale until it is checked');

  const again = await listAll({ productId: pid, price: '3', codes: listed });
  assert.deepEqual([again.state, again.result.added, again.result.already.length], ['done', 0, 1]);
});

test('house codes the checker could not answer for go on sale by themselves once it can', async () => {
  const pid = cape();
  const c = code();
  codecheck.checkListing = async (_p, list) => ({ good: [], bad: [], unknown: list, unknownWhy: 'busy' });
  await listAll({ productId: pid, price: '6', codes: c });
  db.prepare('UPDATE reviews SET recheck_at = 0').run();
  codecheck.checkListing = async (_p, list) => ({ good: list, bad: [], unknown: [] });
  posted.length = 0;
  await require('../src/features/trust').recheckHeld(client);
  assert.equal(codes.find(c).status, 'available');
  assert.ok(!JSON.stringify(posted).includes('<@house>'));
});

test('one listing at a time, and the page can follow the one that is running', async () => {
  const pid = cape();
  let release;
  const gate = new Promise((r) => { release = r; });
  codecheck.checkListing = async (_p, list, onProgress) => { await onProgress(1, list.length); await gate; return { good: list, bad: [], unknown: [] }; };
  const first = await post('/api/admin/codes', { productId: pid, price: '5', codes: `${code()}\n${code()}` });
  const { job } = await first.json();
  assert.deepEqual(await (await get(`/api/admin/jobs/${job}`)).json(), { state: 'checking', done: 1, total: 2, result: null });
  const second = await post('/api/admin/codes', { productId: pid, price: '5', codes: code() });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).job, job);
  assert.equal((await (await get('/api/admin/stock')).json()).job, job);
  release();
  assert.equal((await finished(job)).result.added, 2);
  assert.equal((await (await get('/api/admin/stock')).json()).job, null);
  assert.equal((await listAll({ productId: pid, price: '5', codes: code() })).result.added, 1, 'the next one can start');
});

test('a listing that breaks says so, says nothing about the code, and lets the next one start', async () => {
  const pid = cape();
  const c = code();
  codecheck.checkListing = async () => { throw new Error(`cannot reach checker for ${c}`); };
  const said = [];
  const real = console.error;
  console.error = (...a) => said.push(a.join(' '));
  const j = await listAll({ productId: pid, price: '5', codes: c }).finally(() => { console.error = real; });
  assert.deepEqual([j.state, j.result], ['failed', { added: 0 }]);
  assert.ok(said.length && !said.join().includes(c));
  codecheck.checkListing = async (_p, list) => ({ good: list, bad: [], unknown: [] });
  assert.equal((await listAll({ productId: pid, price: '5', codes: c })).result.added, 1);
});

test('a listing with something wrong in the form is refused before any code is checked', async () => {
  const pid = cape();
  const hidden = cape();
  products.setActive(hidden, 0);
  let checked = 0;
  codecheck.checkListing = async (_p, list) => { checked++; return { good: list, bad: [], unknown: [] }; };
  const ok = { productId: pid, price: '5', codes: code() };
  const wrong = [
    [{ price: '0' }, 400], [{ price: '3 99' }, 400], [{ price: '999999' }, 400], [{ price: null }, 400], [{ productId: 98765 }, 400], [{ productId: `${pid}` }, 400], [{ productId: hidden }, 400],
    [{ codes: ' \n ' }, 400], [{ codes: ['x'] }, 400], [{ codes: Array.from({ length: 201 }, code).join('\n') }, 400], [{ codes: 'x'.repeat(33 * 1024) }, 413],
  ];
  for (const [over, status] of wrong) assert.equal((await post('/api/admin/codes', { ...ok, ...over })).status, status, JSON.stringify(over).slice(0, 60));
  assert.equal(checked, 0);
  assert.equal((await listAll({ ...ok, codes: Array.from({ length: 200 }, code).join('\n') })).result.added, 200, '200 is allowed');
});

test('price and pull only touch house stock, and staff see "House stock" in the log', async () => {
  suppliers.setStatus('702', 'approved');
  const pid = cape();
  codes.add(pid, 'house', 500, [code(), code()]);
  codes.add(pid, '702', 800, [code()]);
  assert.equal((await post('/api/admin/price', { productId: pid, price: 'free' })).status, 400);
  const priced = await (await post('/api/admin/price', { productId: pid, price: '7' })).json();
  assert.deepEqual(priced, { count: 2, inReview: 0, reserved: 0, priceCents: 700 });
  const typo = await (await post('/api/admin/price', { productId: pid, price: '7.50' })).json();
  assert.equal(typo.count, 2, 'a wrong price can be fixed straight away');
  assert.equal(codes.lowestOf('702', pid), 800);
  const held = orders.reserve('buyer-x', pid, 1, 'ltc', 30);
  const pulled = await (await post('/api/admin/pull', { productId: pid })).json();
  assert.deepEqual(pulled, { count: 1, reserved: 1 });
  orders.release(held.id, 'expired');
  assert.equal(codes.lowestOf('house', pid), null, 'the one in an open order came off when the order ended');
  assert.equal(codes.lowestOf('702', pid), 800);
  await new Promise((r) => setTimeout(r, 30));
  const log = posted.filter((p) => p.to === 'supplier-log').map((p) => p.text).join();
  assert.match(log, /House stock pulled \*\*1x Admin Cape/);
  assert.ok(posted.some((p) => p.to === 'dm:702' && /under your cheapest code/.test(p.text)), 'the undercut supplier is told, like for anyone else');
  assert.ok(!JSON.stringify(posted).includes('@house'));
});

test('a wrong price on house codes waiting for a check can be seen and fixed before they go on sale', async () => {
  suppliers.setStatus('704', 'approved');
  const pid = cape();
  codes.add(pid, '704', 900, [code()]);
  codes.add(pid, '704', 850, [code()], 'review');
  const pasted = [code(), code()];
  codecheck.checkListing = async (_p, list) => ({ good: [], bad: [], unknown: list, unknownWhy: 'busy' });
  assert.equal((await listAll({ productId: pid, price: '0.39', codes: pasted.join('\n') })).result.held, 2);
  const ours = async () => (await (await get('/api/admin/stock')).json()).capes.find((c) => c.productId === pid).ours;
  assert.deepEqual(await ours(), [{ state: 'review', priceCents: 39, nextCents: null, leaving: false, count: 2 }], 'only our own codes, with their price');

  posted.length = 0;
  const priced = await (await post('/api/admin/price', { productId: pid, price: '3.99' })).json();
  assert.deepEqual(priced, { count: 2, inReview: 2, reserved: 0, priceCents: 399 });
  assert.deepEqual((await ours()).map((o) => [o.state, o.priceCents, o.count]), [['review', 399, 2]]);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(posted, [], 'nothing is on sale yet, so nobody is told they were undercut');

  db.prepare('UPDATE reviews SET recheck_at = 0').run();
  codecheck.checkListing = async (_p, list) => ({ good: list, bad: [], unknown: [] });
  await require('../src/features/trust').recheckHeld(client);
  assert.deepEqual(pasted.map((c) => [codes.find(c).status, codes.find(c).price_cents]), [['available', 399], ['available', 399]]);
});

test('house codes waiting for a check can be taken down, and a later check does not put them on sale', async () => {
  const pid = cape();
  const [waiting, onSale] = [code(), code()];
  codes.add(pid, 'house', 500, [onSale]);
  codecheck.checkListing = async (_p, list) => ({ good: [], bad: [], unknown: list, unknownWhy: 'busy' });
  await listAll({ productId: pid, price: '0.39', codes: waiting });
  const priced = await (await post('/api/admin/price', { productId: pid, price: '6' })).json();
  assert.deepEqual([priced.count, priced.inReview], [2, 1], 'one on sale and one waiting');
  assert.deepEqual(await (await post('/api/admin/pull', { productId: pid })).json(), { count: 2, reserved: 0 });
  db.prepare('UPDATE reviews SET recheck_at = 0').run();
  codecheck.checkListing = async (_p, list) => ({ good: list, bad: [], unknown: [] });
  await require('../src/features/trust').recheckHeld(client);
  assert.deepEqual([waiting, onSale].map((c) => codes.find(c).status), ['removed', 'removed']);
});

test('house codes in open orders are listed as such, with what happens to them if the order falls through', async () => {
  const pid = cape();
  codes.add(pid, 'house', 500, [code()]);
  const o = orders.reserve('buyer-y', pid, 1, 'ltc', 30);
  const ours = async () => (await (await get('/api/admin/stock')).json()).capes.find((c) => c.productId === pid).ours;
  const held = { state: 'reserved', priceCents: 500, nextCents: null, leaving: false, count: 1 };
  assert.deepEqual(await ours(), [held]);
  assert.deepEqual(await (await post('/api/admin/price', { productId: pid, price: '7' })).json(), { count: 0, inReview: 0, reserved: 1, priceCents: 700 });
  assert.deepEqual(await ours(), [{ ...held, nextCents: 700 }]);
  await post('/api/admin/pull', { productId: pid });
  assert.deepEqual(await ours(), [{ ...held, nextCents: 700, leaving: true }]);
  orders.release(o.id, 'expired');
  assert.equal(codes.lowestOf('house', pid), null);
});

test('/supply price and /supply remove still answer a Discord supplier in the same words and counts', async () => {
  suppliers.setStatus('705', 'approved');
  setting.set('suprules.705', Date.now());
  const pid = cape();
  codes.add(pid, '705', 1000, [code(), code()]);
  codes.add(pid, '705', 1000, [code()], 'review');
  const replies = [];
  const run = (sub, price) => require('../src/features/suppliers').command({
    client, user: { id: '705' }, reply: async (p) => replies.push(textOf(p)),
    options: { getSubcommand: () => sub, getString: () => String(pid), getNumber: () => price },
  });
  await run('price', 12);
  await run('remove');
  const label = products.get(pid).label;
  assert.ok(replies[0].includes(`Updated 2 of your ${label} codes.`), 'counts codes on sale only');
  assert.doesNotMatch(replies[0], /check|review/i);
  assert.ok(replies[1].includes(`Pulled 3 of your ${label} codes from the shop.`));
});

test('a Discord supplier listing codes that fail is still named in the staff log', async () => {
  suppliers.setStatus('703', 'approved');
  trust.setTrusted('703', true);
  setting.set('suprules.703', Date.now());
  const pid = products.all()[0].id;
  codecheck.checkListing = async (_p, list) => ({ good: [], bad: list.map((c) => ({ code: c, why: 'unlocks Home Cape', wrongItem: true })), unknown: [] });
  const replies = [];
  const press = (customId, fields) => ({
    customId, client, fields, user: { id: '703' }, member: { permissions: { has: () => false }, roles: { cache: new Map() } },
    reply: async (p) => replies.push(textOf(p)), update: async (p) => replies.push(textOf(p)), editReply: async (p) => replies.push(textOf(p)),
  });
  const sup = require('../src/features/suppliers');
  await sup.handle(press('sup:addmodal:me', { getStringSelectValues: () => [String(pid)], getTextInputValue: (k) => (k === 'price' ? '5' : code()) }));
  await sup.handle(press(replies[0].match(/sup:list:go:[^"]+/)[0]));
  assert.match(replies.at(-1), /Added \*\*0\*\* codes[\s\S]*didn't pass the check[\s\S]*unlocks Home Cape/);
  assert.match(posted.find((p) => p.to === 'supplier-log').text, /<@703> tried to list 1 .*Consider `\/vet strike`/);
  posted.length = 0;
  await listAll({ productId: pid, price: '5', codes: code() });
  const line = posted.find((p) => p.to === 'supplier-log').text;
  assert.match(line, /House stock tried to list 1/);
  assert.doesNotMatch(line, /strike/);
});
