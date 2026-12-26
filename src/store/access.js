// Checks the login token Cloudflare Access adds to every request it lets through (cf-access-jwt-assertion).
// Access already stops strangers, but a request could reach this server without passing it, so the server checks too.
// Anything that isn't clearly a good token counts as no login.
const crypto = require('node:crypto');

const LEEWAY_SECONDS = 60;
const KEYS_MS = 3600000;
const REFETCH_MS = 60000;

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

function createAccess({ team, aud, fetch = globalThis.fetch, now = Date.now }) {
  const issuer = `https://${team}`;
  let keys = new Map();
  let keysAt = -Infinity;
  let triedAt = -Infinity;
  let loading = null;

  async function load() {
    const res = await fetch(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`certs answered ${res.status}`);
    const next = new Map();
    for (const jwk of (await res.json()).keys) {
      if (jwk.kid && jwk.kty === 'RSA') next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    }
    keys = next;
    keysAt = now();
  }

  /** The key for this id. Asks Cloudflare when the saved keys are old or don't have it, at most once a minute. */
  async function keyFor(kid) {
    const fresh = () => (now() - keysAt < KEYS_MS ? keys.get(kid) : undefined);
    if (fresh()) return fresh();
    if (!loading && now() - triedAt >= REFETCH_MS) {
      triedAt = now();
      loading = load()
        .catch((e) => console.error('Dashboard login: could not get the Cloudflare keys:', e.message))
        .finally(() => { loading = null; });
    }
    await loading;
    return fresh();
  }

  /** Returns { email } for a good token, null for anything else. */
  async function verify(token) {
    try {
      const [head, body, sig, ...rest] = String(token || '').split('.');
      if (!head || !body || !sig || rest.length) return null;
      const { alg, kid } = decode(head);
      if (alg !== 'RS256' || typeof kid !== 'string') return null;
      const key = await keyFor(kid);
      if (!key || !crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(sig, 'base64url'))) return null;
      const c = decode(body);
      const t = now() / 1000;
      if (c.iss !== issuer || ![].concat(c.aud).includes(aud)) return null;
      if (typeof c.exp !== 'number' || t >= c.exp + LEEWAY_SECONDS) return null;
      if (c.nbf !== undefined && (typeof c.nbf !== 'number' || t < c.nbf - LEEWAY_SECONDS)) return null;
      const email = typeof c.email === 'string' ? c.email.trim() : '';
      return email ? { email } : null;
    } catch {
      return null;
    }
  }

  return { verify };
}

module.exports = { createAccess };
