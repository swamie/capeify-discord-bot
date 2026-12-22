const { Agent, fetch } = require('undici');

const make = () => new Agent({
  // Node gives each address only 250 ms to connect by default, so a slightly slow one failed as ETIMEDOUT.
  connect: { timeout: 10000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 2500 },
  headersTimeout: 20000,
  bodyTimeout: 20000,
  keepAliveTimeout: 4000,
  keepAliveMaxTimeout: 10000,
});
let agent = make();
const failuresInARow = new Map();
const REBUILD_POOL_AFTER_FAILURES = 3;
let rebuilds = 0;

function rebuildPool() {
  failuresInARow.clear();
  const old = agent;
  agent = make();
  rebuilds++;
  old.destroy().catch(() => {});
}

const isNetworkFailure = (e) => /timeout|ETIMEDOUT|aborted|socket|ECONNRESET|ECONNREFUSED|EAI_AGAIN|UND_ERR/i.test(`${e?.name} ${e?.message} ${e?.code} ${e?.cause?.code} ${e?.cause?.message}`);

async function httpFetch(url, opts = {}) {
  const host = new URL(url).host;
  try {
    const res = await fetch(url, { ...opts, dispatcher: agent });
    failuresInARow.delete(host);
    return res;
  } catch (e) {
    if (isNetworkFailure(e)) {
      const n = (failuresInARow.get(host) || 0) + 1;
      failuresInARow.set(host, n);
      if (n >= REBUILD_POOL_AFTER_FAILURES) {
        rebuildPool();
        console.warn(`Network: ${host} failed ${n} times in a row, rebuilt the connection pool`);
      }
    }
    throw e;
  }
}

/** Reads and drops a response body we don't need, so its connection goes back to the pool. */
const discard = (res) => res?.arrayBuffer?.().catch(() => {});

module.exports = { httpFetch, discard, _test: { rebuilds: () => rebuilds, isNetworkFailure } };
