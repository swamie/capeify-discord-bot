// Standard TOTP (RFC 6238): base32 secret, HMAC-SHA1, 30 second steps, 6 digits.
// Same codes an authenticator app shows for the account.
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Cleans a pasted secret: drops spaces, dashes and padding, upper cases it. */
const clean = (secret) => String(secret || '').replace(/[\s=-]/g, '').toUpperCase();

/** True for a usable base32 secret (the long key from authenticator setup, not a 6 digit code). */
const isSecret = (secret) => {
  const s = clean(secret);
  return s.length >= 16 && [...s].every((c) => ALPHABET.includes(c));
};

function base32(secret) {
  const s = clean(secret);
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error('The 2FA secret is not valid base32.');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for a given time (ms). digits 6, step 30 seconds. */
function code(secret, now = Date.now(), { digits = 6, step = 30, algorithm = 'sha1' } = {}) {
  const counter = Math.floor(now / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const key = typeof secret === 'string' ? base32(secret) : secret;
  const h = crypto.createHmac(algorithm, key).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

/** Seconds left before the current code changes. */
const secondsLeft = (now = Date.now(), step = 30) => step - (Math.floor(now / 1000) % step);

/** A fresh code. If fewer than minLeft seconds are left in this window, waits for the next one first. */
async function freshCode(secret, minLeft = 4) {
  const left = secondsLeft();
  if (left < minLeft) await new Promise((r) => setTimeout(r, left * 1000 + 250));
  return code(secret);
}

module.exports = { code, freshCode, secondsLeft, isSecret, clean };
