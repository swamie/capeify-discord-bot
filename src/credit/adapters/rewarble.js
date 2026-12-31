// Example automated gift card adapter for Rewarble (switched OFF by default).
// Official API docs: https://docs.rewarble.com/client/overview
//
// Every auto adapter implements three methods:
//   check(code, cardCfg)       -> Promise<{ ok, valid, minorUnits?, currency?, reason? }>
//   redeem(code, cardCfg, ref) -> Promise<{ ok, redeemed, minorUnits?, currency?, providerRef?, reason? }>
//   lookup(ref, cardCfg)       -> Promise<{ ok, status: 'redeemed'|'not_found'|'failed', minorUnits?, currency? }>
//
// If redeem() fails or times out, the caller ALWAYS runs lookup(ref) first before handing the card
// to the owner queue, so a card is never redeemed twice.

async function check(/* code, cardCfg */) {
  return { ok: false, valid: false, reason: 'Rewarble adapter not configured (set REWARBLE_API_KEY in .env).' };
}

async function redeem(/* code, cardCfg, ref */) {
  return { ok: false, redeemed: false, reason: 'Rewarble adapter not configured.' };
}

async function lookup(/* ref, cardCfg */) {
  return { ok: false, status: 'not_found' };
}

module.exports = { name: 'rewarble', check, redeem, lookup };
