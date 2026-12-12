// Renews the WLID token of one Microsoft checker account by signing it in again.
// Run by scripts/ms-renew.sh (the 6 hour timer) inside timeout 330 xvfb-run -a.
//
//   node scripts/ms-renew.js --due          prints the names of accounts due a renewal, one per line
//   node scripts/ms-renew.js <name>         renews that account (skips it if resting or needs attention)
//   node scripts/ms-renew.js <name> --force renews it anyway (used after fixing an account by hand)
//   node scripts/ms-renew.js <name> --timed-out  records a run that hit the 330 second limit
//
// Prints only the account name and the result. Never an email, password, 2FA secret or token.
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const store = require('../src/checkers/accounts');
const { getToken } = require('../src/checkers/signin');
const config = require('../config.json');

const R = config.codeCheck?.microsoft?.renew || {};
const TOO_MANY_WAIT = (R.tooManyTriesWaitHours ?? 12) * 3600000;
const FAILS_BEFORE_ATTENTION = R.failsBeforeAttention ?? 4;

/** Keeps known secrets out of an error message, and keeps it short. */
function scrub(msg, acc) {
  let s = String(msg || '').split('\n')[0];
  for (const v of [acc.email, acc.password, acc.totpSecret, acc.token]) if (v) s = s.split(v).join('***');
  return s.replace(/WLID1\.0=\S+/g, 'WLID1.0=***').slice(0, 160);
}

function due() {
  const now = Date.now();
  for (const a of store.load()) {
    if ((a.state || 'ok') !== store.STATES.ok) continue;
    if (a.restUntil && a.restUntil > now) continue;
    console.log(a.name);
  }
}

async function renew(name, force, timedOut = false) {
  const acc = store.find(store.load(), name);
  if (!acc) { console.log(`${name}: no account with that name`); return 1; }
  const now = Date.now();
  if (!force && !timedOut && (acc.state || 'ok') !== store.STATES.ok) { console.log(`${acc.name}: skipped, needs attention (${acc.note || 'see ms-accounts list'})`); return 0; }
  if (!force && !timedOut && acc.restUntil > now) { console.log(`${acc.name}: skipped, resting until ${new Date(acc.restUntil).toISOString()}`); return 0; }

  let token = null;
  let err = null;
  if (timedOut) {
    err = Object.assign(new Error('the run hit the 330 second limit'), { kind: 'time' });
  } else {
    try {
      token = await getToken(acc, store.profileDir(acc));
    } catch (e) {
      err = e;
    }
  }

  let line = '';
  let code = 0;
  store.update((list) => {
    const a = store.find(list, acc.name);
    if (!a) { line = `${acc.name}: removed while renewing, nothing saved`; return; }
    a.lastRunAt = Date.now();
    if (token) {
      Object.assign(a, { token, tokenAt: Date.now(), state: store.STATES.ok, note: '', fails: 0, restUntil: 0, lastResult: 'ok' });
      line = `${a.name}: ok, new token saved`;
      return;
    }
    const kind = err?.kind || 'error';
    const msg = err?.kind ? err.message : `unexpected error: ${scrub(err?.message, acc)}`;
    a.lastResult = msg;
    if (kind === 'setup') { line = `${a.name}: not run, ${msg}`; code = 2; return; }
    if (kind === 'person' || kind === 'login' || kind === 'code') {
      Object.assign(a, { state: store.STATES.attention, note: msg });
      line = `${a.name}: needs attention, ${msg}`;
      return;
    }
    if (kind === 'tries') {
      a.restUntil = Date.now() + TOO_MANY_WAIT;
      line = `${a.name}: failed, ${msg}. Resting it for ${Math.round(TOO_MANY_WAIT / 3600000)}h`;
      return;
    }
    a.fails = (a.fails || 0) + 1;
    if (a.fails >= FAILS_BEFORE_ATTENTION) {
      Object.assign(a, { state: store.STATES.attention, note: `failed ${a.fails} runs in a row (${msg})` });
      line = `${a.name}: needs attention, failed ${a.fails} runs in a row (${msg})`;
    } else {
      line = `${a.name}: failed (${msg}), will retry next run`;
    }
  });
  console.log(line);
  return code;
}

const [arg, flag] = process.argv.slice(2);
(async () => {
  if (!arg) { console.log('Usage: node scripts/ms-renew.js --due | <name> [--force]'); return 1; }
  if (arg === '--due') { due(); return 0; }
  return renew(arg, flag === '--force', flag === '--timed-out');
})().then((c) => process.exit(c || 0), (e) => { console.log(`error: ${String(e?.message || e).split('\n')[0].slice(0, 160)}`); process.exit(1); });
