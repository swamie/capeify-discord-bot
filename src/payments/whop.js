// Card payments through Whop (whop.com). The buyer pays on Whop's own page, so card details never touch this bot.
//
//   WHOP_API_KEY      secret key from Whop > Dashboard > Developer
//   WHOP_ACCOUNT_ID   starts with biz_
//   WHOP_SANDBOX=1    test mode: pretend money, and its own key and account from sandbox.whop.com. The shop never offers
//                     cards in test mode, because a test card would buy a real code. Use scripts/whop-check.js to try it.
//
// Permissions the key needs, and nothing more:
//   checkout_configuration:create, checkout_configuration:basic:read, checkout_configuration:delete, plan:create,
//   plan:basic:read, plan:delete, payment:basic:read, payment:dispute:read, payment:dispute_alert:read,
//   payment:resolution_center_case:read
// The Whop account has to settle in USD. Payments in another currency are held for staff instead of delivered.
//
// Every order gets its own checkout with its own one-off price, so a payment can only belong to one order. Nothing the
// buyer's browser says is trusted: an order counts as paid only when Whop's API, asked by this server, says so.
// API reference: https://docs.whop.com/api-reference/overview.md
const { httpFetch } = require('../net');

const API_VERSION = '2026-12-23';
const TIMEOUT_MS = 15000;
const METHODS = ['card', 'apple_pay', 'google_pay'];

const env = (k) => (process.env[k] || '').trim();
let fetchImpl = (...a) => httpFetch(...a);

const sandbox = () => env('WHOP_SANDBOX') === '1';
const base = () => (sandbox() ? 'https://sandbox-api.whop.com/api/v1' : 'https://api.whop.com/api/v1');
const missing = () => ['WHOP_API_KEY', 'WHOP_ACCOUNT_ID'].filter((k) => !env(k));

async function call(method, path, { body, idempotencyKey } = {}) {
  if (missing().length) throw new Error(`${missing().join(' and ')} missing from .env`);
  const res = await fetchImpl(base() + path, {
    method,
    headers: {
      authorization: `Bearer ${env('WHOP_API_KEY')}`,
      'api-version-date': API_VERSION,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const why = data?.error?.message || data?.message || data?.error?.code || '';
    throw Object.assign(new Error(`Whop ${res.status}${why ? `: ${String(why).slice(0, 200)}` : ''}`), { status: res.status });
  }
  if (!data || typeof data !== 'object') throw new Error('Whop sent an answer that could not be read');
  return data;
}

/** "12.34" as cents without going through a float. Null for anything that isn't plain dollars and cents. */
function cents(money) {
  if (!money || money.currency !== 'usd') return null;
  const m = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(money.amount));
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}

/** payment_id is "<checkout>:<variant>". The variant is made for this order alone, and it is how the order's payments are found. */
function idsOf(order) {
  const [checkout, variant] = String(order.payment_id || '').split(':');
  if (!/^ch_\w+$/.test(checkout || '') || !/^plan_\w+$/.test(variant || '')) throw new Error(`order #${order.id} has no Whop checkout`);
  return { checkout, variant };
}

/** Only Whop's own pages: this link is shown to buyers as the place to type their card. */
function checkoutUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  return u.protocol === 'https:' && (u.hostname === 'whop.com' || u.hostname.endsWith('.whop.com')) ? u.href : null;
}

/** item: what the buyer sees they are paying for. returnUrl: where Whop sends them afterwards. */
async function create(order, coin, { item = 'Minecraft cape code', returnUrl = null } = {}) {
  const metadata = { capeify_order: String(order.id) };
  const methods = { enabled: METHODS, disabled: [], include_platform_defaults: false };
  const made = await call('POST', '/checkout_configurations', {
    idempotencyKey: `capeify-order-${order.id}-${order.created_at}`,
    body: {
      account_id: env('WHOP_ACCOUNT_ID'),
      mode: 'payment',
      redirect_url: returnUrl,
      metadata,
      // A 3-D Secure check moves the loss from a stolen card to the card's bank.
      three_ds_level: 'mandate_challenge',
      payment_method_configuration: methods,
      variant: {
        // Said again here, because the variant can also be opened without the checkout around it.
        metadata,
        payment_method_configuration: methods,
        account_id: env('WHOP_ACCOUNT_ID'),
        billing_type: 'one_time',
        currency: 'usd',
        initial_price: order.total_cents / 100,
        title: `${order.quantity}x ${item}`.slice(0, 80),
        description: `Capeify order #${order.id}. Digital code, delivered online after payment.`,
        three_ds_level: 'mandate_challenge',
        stock: 1, // paid once, then the checkout is sold out
        unlimited_stock: false,
        visibility: 'quick_link',
        force_create_new_plan: true,
      },
    },
  });
  const url = checkoutUrl(made.purchase_url);
  const paymentId = `${made.id}:${made.variant?.id}`;
  idsOf({ id: order.id, payment_id: paymentId });
  if (!url) throw new Error('Whop sent no checkout link');
  if (Math.round(Number(made.variant.initial_price) * 100) !== order.total_cents || made.variant.currency !== 'usd') throw new Error('Whop made the checkout with a different price');
  return { paymentId, address: null, amount: (order.total_cents / 100).toFixed(2), url };
}

const gone = (e) => { if (e.status !== 404) throw e; };
/** Kills the link of an order that ended, so nobody pays for codes that were sold or went back on sale. Safe to run again. */
async function close(order) {
  const { checkout, variant } = idsOf(order);
  await call('DELETE', `/checkout_configurations/${checkout}`).catch(gone);
  await call('DELETE', `/variants/${variant}`).catch(gone); // the price behind the checkout has a link of its own
}

/** What the buyer paid towards the order, without tax that was added on top. Null if it can't be told. */
function paidCents(p) {
  const total = cents(p.total);
  const subtotal = cents(p.subtotal);
  if (total === null || subtotal === null) return null;
  const tax = p.tax?.behavior === 'exclusive' ? cents(p.tax.amount) : 0;
  // Total and tax are each rounded when the buyer pays in their own currency, so they can be a cent apart.
  return tax === null ? null : Math.min(subtotal, total - tax + (tax ? 1 : 0));
}

/** Anything refunded, disputed or claimed back, also in part and also when it isn't decided yet. */
const reversed = (p) => p.substatus !== 'succeeded' || Boolean(p.refunded_at || p.dispute_created_at);

/**
 * One payment of this order: paid, partial (wrong amount), reversed (taken back), started (the bank is still deciding) or waiting.
 * Only "paid" with nothing refunded or disputed counts. Anything unknown stays "waiting", so a new Whop status can never hand out a code.
 */
function verdict(order, p) {
  if (p.status === 'paid') {
    if (reversed(p)) return 'reversed';
    const got = p.currency === 'usd' ? paidCents(p) : null;
    return got !== null && got >= order.total_cents ? 'paid' : 'partial';
  }
  if (p.status === 'pending' || p.status === 'authorized') return 'started';
  return 'waiting';
}

async function paymentsOf(order) {
  const { checkout, variant } = idsOf(order);
  const q = new URLSearchParams({ account_id: env('WHOP_ACCOUNT_ID'), variant_id: variant, first: '20' });
  const { data } = await call('GET', `/payments?${q}`);
  if (!Array.isArray(data)) throw new Error('Whop sent a payment list that could not be read');
  // Whop already filtered by variant. Checked again, because a payment of another order must never pay for this one.
  return data.filter((p) => (p.variant_id === variant || p.checkout_configuration_id === checkout) && (p.metadata?.capeify_order == null || String(p.metadata.capeify_order) === String(order.id)));
}

const startedAt = new Map(); // order id -> when its unfinished payment was last seen
const STARTED_COUNTS_MS = 5 * 60000;

/**
 * Coins that were seen almost always arrive. Cards get declined all the time, so a payment the bank is still deciding on
 * changes nothing on the order: it can still be cancelled, retried and paid. It only keeps the timer from ending it (busy).
 */
async function check(order) {
  const all = (await paymentsOf(order)).map((p) => verdict(order, p));
  if (all.includes('started')) startedAt.set(order.id, Date.now());
  else startedAt.delete(order.id);
  if (all.includes('paid')) return 'paid';
  if (all.includes('partial')) return 'partial';
  return all.includes('reversed') && !all.includes('started') ? 'failed' : 'waiting';
}
/** A whole, untouched payment is still there for this order. */
const covered = async (order) => (await paymentsOf(order)).some((p) => verdict(order, p) === 'paid');
const busy = (orderId) => Date.now() - (startedAt.get(orderId) || 0) < STARTED_COUNTS_MS;

/** Everything that ties a payment to an order. More than one, because Whop drops the variant once it has been deleted. */
const tiesOf = (p) => ({ paymentId: p.id, variant: p.variant_id || null, checkout: p.checkout_configuration_id || null, orderId: Number(p.metadata?.capeify_order) || null });

async function* pages(filter) {
  let after = null;
  do {
    const q = new URLSearchParams([['account_id', env('WHOP_ACCOUNT_ID')], ['first', '50'], ...filter, ...(after ? [['after', after]] : [])]);
    const page = await call('GET', `/payments?${q}`);
    if (!Array.isArray(page.data)) throw new Error('Whop sent a payment list that could not be read');
    yield* page.data;
    after = page.page_info?.has_next_page ? page.page_info.end_cursor : null;
  } while (after);
}

/** Finished payments since then: tiesOf plus paidAt. */
async function recentPaid(sinceMs) {
  const out = [];
  for await (const p of pages([['created_after', new Date(sinceMs).toISOString()], ['status', 'paid']])) {
    if (p.status === 'paid' && !reversed(p)) out.push({ ...tiesOf(p), paidAt: Date.parse(p.paid_at || p.created_at) || 0 });
  }
  return out;
}

// What can go wrong after a code went out, and the list filter that finds it.
// Whop refuses the whole list if one word isn't on its own, and open_resolution isn't (tried in the sandbox).
// claim: the buyer asked Whop itself for the money back, which Whop decides if the two sides can't agree.
const TAKEN_BACK = {
  refund: (since) => [['refunded_after', since]],
  dispute: (since) => [['dispute_created_after', since]],
  warning: (since) => [['dispute_alerted_after', since]],
  claim: (since) => [['created_after', since], ...['resolution_needs_response', 'resolution_under_review', 'resolution_lost'].map((s) => ['substatuses', s])],
};
/** Payments taken back since then: tiesOf plus { kind, cents, whole }. cents: refunded so far, null if it can't be told. */
async function takenBack(kind, sinceMs) {
  const out = [];
  for await (const p of pages(TAKEN_BACK[kind](new Date(sinceMs).toISOString()))) {
    const back = cents(p.refunded_amount);
    out.push({ ...tiesOf(p), kind, cents: back, whole: kind !== 'refund' || /^(auto_)?refunded$/.test(p.substatus) || back === null || back >= (cents(p.total) ?? 0) });
  }
  return out;
}

module.exports = {
  name: 'whop',
  create, check, close, busy, covered, recentPaid, takenBack, missing, sandbox,
  kinds: Object.keys(TAKEN_BACK),
  ready: () => !missing().length && !sandbox(),
  _test: { setFetch: (f) => { fetchImpl = f; startedAt.clear(); }, cents, checkoutUrl, verdict },
};
