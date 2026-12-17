// Microsoft checker accounts: TOTP, the encrypted store, the bot reading account tokens, alerts.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-ms-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const totp = require('../src/checkers/totp');
const store = require('../src/checkers/accounts');
const signin = require('../src/checkers/signin');
const ms = require('../src/checkers/microsoft');

const H = 3600000;
const acct = (o) => ({ name: 'checker1', email: 'someone@example.com', password: 'pw-SECRET-1', totpSecret: 'JBSWY3DPEHPK3PXP', token: '', tokenAt: 0, state: 'ok', note: '', fails: 0, restUntil: 0, ...o });
const reset = () => { fs.rmSync(store.FILE, { force: true }); ms._test.reset(); };

test('TOTP matches the RFC 6238 test values', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  assert.equal(totp.code(secret, 59000, { digits: 8 }), '94287082');
  assert.equal(totp.code(secret, 1111111109000), '081804');
  assert.equal(totp.code('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 1234567890000, { digits: 8 }), '89005924');
  assert.equal(totp.secondsLeft(1000 * 61), 29);
  assert.ok(totp.isSecret('JBSW Y3DP EHPK 3PXP'));
  assert.ok(!totp.isSecret('123456'));
});

test('account store is encrypted and the bot view has no secrets', () => {
  reset();
  store.update((l) => l.push(acct({ token: 'WLID1.0=abc-token', tokenAt: Date.now() })));
  const raw = fs.readFileSync(store.FILE, 'utf8');
  for (const s of ['someone@example.com', 'pw-SECRET-1', 'JBSWY3DPEHPK3PXP', 'abc-token', 'checker1']) assert.ok(!raw.includes(s), `${s} is in the file`);
  assert.equal((fs.statSync(store.FILE).mode & 0o777).toString(8), '600');
  assert.equal(store.load()[0].password, 'pw-SECRET-1');
  const bot = store.forBot()[0];
  assert.equal(bot.token, 'WLID1.0=abc-token');
  assert.equal(bot.email, undefined);
  assert.equal(bot.password, undefined);
  assert.equal(bot.totpSecret, undefined);
  assert.ok(!JSON.stringify(ms.accountSummary()).includes('abc-token'));
});

test('bot uses fresh account tokens, skips old ones, and manual remove leaves accounts alone', async () => {
  reset();
  store.update((l) => {
    l.push(acct({ token: 'WLID1.0=fresh', tokenAt: Date.now() - 2 * H }));
    l.push(acct({ name: 'checker2', email: 'b@example.com', token: 'WLID1.0=old', tokenAt: Date.now() - 30 * H }));
  });
  const used = [];
  ms._test.setFetch(async (url, opts) => {
    used.push(opts.headers.authorization);
    return new Response(JSON.stringify({ tokenState: 'Active', universalStoreSkuId: '9NXCM2N25KB0/0010' }), { status: 200 });
  });
  const r = await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  assert.equal(r.state, 'ok');
  assert.deepEqual(used, ['WLID1.0=fresh']);
  const s = ms.summary();
  assert.deepEqual(s.map((t) => t.label), ['checker1']);
  assert.equal(ms.removeTokens('all'), 0);
  assert.equal(ms.tokenCount(), 1);
});

test('a refused account token alerts once, by account name', async () => {
  reset();
  store.update((l) => l.push(acct({ token: 'WLID1.0=dead', tokenAt: Date.now() })));
  const alerts = [];
  ms.setAlert((m) => alerts.push(m));
  ms._test.setFetch(async () => new Response('', { status: 401 }));
  await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  const about = alerts.filter((m) => m.includes('**checker1**'));
  assert.equal(about.length, 1);
  assert.ok(!alerts.join(' ').includes('WLID1.0=dead'));
});

test('one alert per broken account, one when no token is fresh', () => {
  reset();
  const alerts = [];
  ms.setAlert((m) => alerts.push(m));
  store.update((l) => {
    l.push(acct({ token: 'WLID1.0=a', tokenAt: Date.now() - 20 * H, state: 'needs attention', note: 'Microsoft wants a puzzle solved' }));
    l.push(acct({ name: 'checker2', email: 'b@example.com', token: 'WLID1.0=b', tokenAt: Date.now() - 15 * H }));
  });
  ms.accountAlerts();
  ms.accountAlerts();
  assert.equal(alerts.length, 2);
  assert.ok(alerts[0].includes('checker1') && alerts[0].includes('puzzle'));
  assert.ok(alerts[1].includes('no checker account has a token'));
  // Fixed: fresh token again, no new alerts, and a later break alerts again.
  store.update((l) => { Object.assign(l[0], { state: 'ok', note: '', token: 'WLID1.0=c', tokenAt: Date.now() }); });
  ms.accountAlerts();
  assert.equal(alerts.length, 2);
  store.update((l) => { Object.assign(l[0], { state: 'needs attention', note: 'wrong email or password' }); });
  ms.accountAlerts();
  assert.equal(alerts.length, 3);
});

test('sign in helpers: token hosts and the signed in check', () => {
  assert.ok(signin.tokenHost('https://buynow.production.store-web.dynamics.com/v1/x'));
  assert.ok(signin.tokenHost('https://purchase.mp.microsoft.com/v7.0/tokenDescriptions/x'));
  assert.ok(signin.tokenHost('https://microsoft.com/'));
  assert.ok(!signin.tokenHost('https://evilmicrosoft.com/'));
  assert.ok(!signin.tokenHost('https://microsoft.com.evil.net/'));
  assert.ok(signin.isDone('https://account.microsoft.com/billing/redeem'));
  assert.ok(signin.isDone('https://redeem.microsoft.com/'));
  assert.ok(!signin.isDone('https://login.live.com/oauth20_authorize.srf'));
  assert.ok(!signin.isDone('https://account.microsoft.com/auth/complete-signin'));
  assert.match(signin.madeUpCode(), /^[BCDFGHJKMPQRTVWXY2346789]{25}$/);
});

test('renew script: due list and a timed out run, printing no secrets', () => {
  reset();
  store.update((l) => {
    l.push(acct({}));
    l.push(acct({ name: 'broken', email: 'c@example.com', state: 'needs attention' }));
    l.push(acct({ name: 'resting', email: 'd@example.com', restUntil: Date.now() + H }));
  });
  const run = (...a) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'ms-renew.js'), ...a], { env: process.env, encoding: 'utf8' });
  assert.equal(run('--due').trim(), 'checker1');
  let out = '';
  for (let i = 0; i < 4; i++) out += run('checker1', '--timed-out');
  assert.match(out, /checker1: needs attention, failed 4 runs in a row/);
  assert.ok(!/example\.com|pw-SECRET|JBSWY/.test(out));
  assert.equal(store.load()[0].state, 'needs attention');
  assert.match(run('broken'), /skipped, needs attention/);
});

test('tokens check side by side: N tokens run N codes at once, and one token is never used faster than its spacing', async () => {
  reset();
  store.update((l) => {
    for (let i = 1; i <= 4; i++) l.push(acct({ name: `c${i}`, email: `c${i}@example.com`, token: `WLID1.0=tok${i}`, tokenAt: Date.now() }));
  });
  let inFlight = 0;
  let most = 0;
  const uses = {}; // token -> times it was used
  ms._test.setFetch(async (url, opts) => {
    const tok = opts.headers.authorization;
    (uses[tok] ||= []).push(Date.now());
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 50)); // Microsoft's answer time
    inFlight--;
    return new Response('', { status: 404 });
  });
  const started = Date.now();
  const codes = Array.from({ length: 12 }, (_, i) => `ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZ${String(i).padStart(3, '0')}`);
  const results = await Promise.all(codes.map((c) => ms.check(c)));
  const took = Date.now() - started;
  assert.ok(results.every((r) => r.state === 'bad'));
  assert.equal(most, 4, 'all 4 tokens were working at the same time');
  assert.equal(Object.keys(uses).length, 4, 'every token took a share');
  for (const times of Object.values(uses)) {
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= ms.spacingMs - 15, `a token was used again after ${times[i] - times[i - 1]}ms`);
  }
  // 12 codes over 4 tokens is 3 rounds: about 2 spacings, not 11 as it was one at a time.
  assert.ok(took < 2 * ms.spacingMs + 1000, `took ${took}ms`);
});

test('a 429 rests the token once, queued requests skip it, and Microsoft not answering stops a code quickly', async () => {
  reset();
  store.update((l) => {
    l.push(acct({ name: 'a1', email: 'a1@example.com', token: 'WLID1.0=tokA', tokenAt: Date.now() }));
    l.push(acct({ name: 'a2', email: 'a2@example.com', token: 'WLID1.0=tokB', tokenAt: Date.now() }));
  });
  const sentTo = { 'WLID1.0=tokA': 0, 'WLID1.0=tokB': 0 };
  ms._test.setFetch(async (url, opts) => {
    const tok = opts.headers.authorization;
    sentTo[tok]++;
    if (tok === 'WLID1.0=tokA') return new Response('', { status: 429 });
    return new Response('', { status: 404 });
  });
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => ms.check(`TTTTT-TTTTT-TTTTT-TTTTT-TT${String(i).padStart(3, '0')}`)));
  assert.ok(results.every((r) => r.state === 'bad'), 'every code was answered by the other token');
  assert.equal(sentTo['WLID1.0=tokA'], 1, 'the rate-limited token got exactly one request, queued ones went elsewhere');

  reset();
  store.update((l) => l.push(acct({ name: 'a3', email: 'a3@example.com', token: 'WLID1.0=tokC', tokenAt: Date.now() })));
  let tries = 0;
  ms._test.setFetch(async () => { tries++; throw new Error('timeout'); });
  const r = await ms.check('UUUUU-UUUUU-UUUUU-UUUUU-UUUUU');
  assert.equal(r.state, 'unknown');
  assert.match(r.reason, /not answering/);
  assert.equal(tries, 2, 'gave up after two silent tries, not six');
});
