// Outbound HTTP for payment checks, price lookups and the code checker, on its own connection pool.
//
// On 2026-12-17 the live bot's requests to the Solana RPC started timing out every time (without even connecting)
// while a fresh process got answers in under a second, so SOL payments went unseen until a restart. To heal that by
// itself: when a host times out or drops the connection 3 times in a row, this pool is thrown away and rebuilt.
// Response bodies are always read or cancelled by the callers, so no connection is left half used.
const { Agent, fetch } = require('undici');

const make = () => new Agent({
  connect: { timeout: 10000 },
  headersTimeout: 20000,
  bodyTimeout: 20000,
  keepAliveTimeout: 4000,
  keepAliveMaxTimeout: 10000,
});
let agent = make();
const fails = new Map(); // host -> timeouts/drops in a row
const RESET_AFTER = 3;
let resets = 0;

const isNetworkFailure = (e) => /timeout|aborted|socket|ECONNRESET|ECONNREFUSED|EAI_AGAIN|UND_ERR/i.test(`${e?.name} ${e?.message} ${e?.code} ${e?.cause?.code} ${e?.cause?.message}`);

async function httpFetch(url, opts = {}) {
  const host = new URL(url).host;
  try {
    const res = await fetch(url, { ...opts, dispatcher: agent });
    fails.delete(host);
    return res;
  } catch (e) {
    if (isNetworkFailure(e)) {
      const n = (fails.get(host) || 0) + 1;
      fails.set(host, n);
      if (n >= RESET_AFTER) {
        fails.clear();
        const old = agent;
        agent = make();
        resets++;
        old.destroy().catch(() => {});
        console.warn(`Network: ${host} failed ${n} times in a row, rebuilt the connection pool`);
      }
    }
    throw e;
  }
}

/** Reads and drops a response body we don't need, so its connection goes back to the pool. */
const discard = (res) => res?.arrayBuffer?.().catch(() => {});

module.exports = { httpFetch, discard, _test: { resets: () => resets, fails } };
