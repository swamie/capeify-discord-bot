// The numbers behind the admin dashboard. Reads the same tables as /stats and /wallet, so they always agree.
// Money kept by Capeify = service fees on delivered orders + the cut on sold codes, without sales by staff (sales.stats).
const config = require('../../config.json');
const { db, sales, orders, products } = require('../db');
const { withFee } = require('../fees');

const DAY = 86400000;
const WEEK = 7 * DAY;
const PERIODS = [7, 30, 90, 0]; // 0 is all time
const WEEKLY_OVER_DAYS = 120;
const TOP = 10;
const startOfDay = (ms) => Math.floor(ms / DAY) * DAY;
const startOfWeek = (ms) => startOfDay(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DAY; // Monday
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const round1 = (n) => Math.round(n * 10) / 10;

const PAID = `status = 'delivered' AND paid_at >= ? AND paid_at < ?`;
const SOLD = 'bad = 0 AND sold_at >= ? AND sold_at < ?';
/** How an order stands, in the five words the dashboard uses. */
const OUTCOME = `CASE WHEN o.status = 'delivered' THEN 'delivered' WHEN o.status = 'expired' THEN 'expired' WHEN o.status = 'cancelled' THEN 'cancelled'
  WHEN o.status = 'paid_no_stock' OR o.last_status = 'check_hold' THEN 'held' ELSE 'open' END`;

function totals(from, to) {
  const s = sales.stats(from, to);
  const buyers = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(orders > 1),0) again FROM (SELECT COUNT(*) orders, MAX(paid_at) last FROM orders
    WHERE status = 'delivered' AND paid_at < ? GROUP BY user_id) WHERE last >= ?`).get(to, from);
  return {
    paidCents: s.orders.paid, keptCents: s.orders.fees + s.codes.house, feeCents: s.orders.fees, cutCents: s.codes.house, staffSalesCents: s.staff.gross, staffKeptCents: s.staff.kept,
    supplierCents: s.codes.suppliers, badCents: s.bad.cents, orders: s.orders.n, codes: s.codes.n, buyers: buyers.n, repeatBuyers: buyers.again,
    avgOrderCents: s.orders.n ? Math.round(s.orders.paid / s.orders.n) : 0,
  };
}

/** One row per day (or per week, from Monday) with nothing missing in between. */
function timeline(from, to, weekly) {
  const start = weekly ? startOfWeek : startOfDay;
  const rows = new Map();
  for (let d = start(from); d <= to; d += weekly ? WEEK : DAY) rows.set(d, { day: dayKey(d), paidCents: 0, keptCents: 0, orders: 0, codes: 0 });
  const byDay = (col) => `date(${col} / 1000, 'unixepoch') day`;
  const at = (day) => rows.get(start(Date.parse(`${day}T00:00:00Z`)));
  for (const r of db.prepare(`SELECT ${byDay('paid_at')}, COUNT(*) n, SUM(total_cents) paid, SUM(COALESCE(fee_cents,0) - COALESCE(staff_fee_cents,0)) fees FROM orders WHERE ${PAID} GROUP BY day`).all(from, to)) {
    const d = at(r.day);
    d.paidCents += r.paid; d.keptCents += r.fees; d.orders += r.n;
  }
  for (const r of db.prepare(`SELECT ${byDay('sold_at')}, COUNT(*) n, SUM(CASE WHEN staff THEN 0 ELSE house_cents END) house FROM sales WHERE ${SOLD} GROUP BY day`).all(from, to)) {
    const d = at(r.day);
    d.keptCents += r.house; d.codes += r.n;
  }
  return [...rows.values()];
}

/** A mixed order's kept service fee, split between its capes by what each one's own (non staff) codes sold for. The last cape takes the rounding. */
function feeByCape(o) {
  const kept = (o.fee_cents || 0) - (o.staff_fee_cents || 0);
  const parts = db.prepare('SELECT product_id id, SUM(price_cents) cents FROM sales WHERE order_id = ? AND bad = 0 AND staff = 0 GROUP BY product_id').all(o.id);
  const all = parts.reduce((s, x) => s + x.cents, 0);
  if (!all) return [[o.product_id, kept]];
  let left = kept;
  return parts.map((x, i) => {
    const cents = i === parts.length - 1 ? left : Math.round((kept * x.cents) / all);
    left -= cents;
    return [x.id, cents];
  });
}

/** Every cape in the shop, plus any removed one that sold in the period, best seller first. */
function capes(from, to) {
  const sold = new Map(db.prepare(`SELECT product_id id, COUNT(*) n, SUM(price_cents) cents, SUM(CASE WHEN staff THEN 0 ELSE house_cents END) house FROM sales WHERE ${SOLD} GROUP BY product_id`).all(from, to).map((r) => [r.id, r]));
  const fees = new Map(db.prepare(`SELECT product_id id, SUM(COALESCE(fee_cents,0) - COALESCE(staff_fee_cents,0)) c FROM orders WHERE ${PAID} AND items IS NULL GROUP BY product_id`).all(from, to).map((r) => [r.id, r.c]));
  for (const o of db.prepare(`SELECT * FROM orders WHERE ${PAID} AND items IS NOT NULL`).all(from, to)) for (const [id, cents] of feeByCape(o)) fees.set(id, (fees.get(id) || 0) + cents);
  const last = new Map(db.prepare('SELECT product_id id, MAX(sold_at) at FROM sales WHERE bad = 0 GROUP BY product_id').all().map((r) => [r.id, r.at]));
  const weeks = Math.max(1, (to - from) / WEEK);
  const shop = products.stock();
  const gone = [...sold.keys()].filter((id) => !shop.some((p) => p.id === id)).map((id) => products.get(id)).filter(Boolean);
  return [...shop, ...gone].map((p) => {
    const s = sold.get(p.id) || { n: 0, cents: 0, house: 0 };
    const stock = p.stock || 0;
    return {
      productId: p.id, name: p.name, active: Boolean(p.active), codes: s.n, salesCents: s.cents, keptCents: s.house + (fees.get(p.id) || 0), stock, lowCents: p.min_price ?? null,
      lastSoldAt: last.get(p.id) ?? null, perWeek: round1(s.n / weeks), weeksLeft: s.n ? round1(stock / (s.n / weeks)) : null,
    };
  }).sort((a, b) => b.codes - a.codes || b.salesCents - a.salesCents || a.name.localeCompare(b.name));
}

const firstOrder = () => db.prepare('SELECT MIN(created_at) at FROM orders').get().at;
const firstSale = () => db.prepare(`SELECT MIN(paid_at) at FROM orders WHERE status = 'delivered'`).get().at;

/** Everything on the page except names: sellers and buyers come back as { id }. */
function report(days, now = Date.now()) {
  const first = firstSale() ?? now;
  // A period counts today and the days before it, so 7 days is 7 bars.
  const from = days ? startOfDay(now) - (days - 1) * DAY : Math.min(firstOrder() ?? now, first, now);
  const to = now;
  const weekly = (to - startOfDay(from)) / DAY > WEEKLY_OVER_DAYS;
  const s = sales.stats(from, to);
  const range = (sql) => db.prepare(sql).all(from, to);
  const outcomes = { delivered: 0, expired: 0, cancelled: 0, open: 0, held: 0 };
  for (const r of range(`SELECT ${OUTCOME} k, COUNT(*) n FROM orders o WHERE o.created_at >= ? AND o.created_at < ? GROUP BY k`)) outcomes[r.k] = r.n;
  return {
    // countedFrom: the shop's first sale if that is inside the period, so a new shop's pace isn't spread over days before it opened.
    range: { days, from, to, step: weekly ? 'week' : 'day', countedFrom: Math.max(from, first) },
    totals: totals(from, to),
    previous: days ? totals(from - (to - from), from) : null,
    money: { owedCents: s.owed.balance + s.owed.held + s.owed.requested, paidOutCents: s.paidOut.cents, requestedCents: s.owed.requested },
    days: timeline(from, to, weekly),
    capes: capes(Math.max(from, first), to),
    soldAt: range(`SELECT paid_at FROM orders WHERE ${PAID} ORDER BY paid_at`).map((r) => r.paid_at),
    coins: s.coins.map((c) => ({ coin: c.coin, label: config.coins.find((x) => x.id === c.coin)?.label || String(c.coin).toUpperCase(), orders: c.n, cents: c.cents })),
    sources: range(`SELECT COALESCE(source, 'discord') source, COUNT(*) orders, SUM(total_cents) cents FROM orders WHERE ${PAID} GROUP BY 1 ORDER BY cents DESC`),
    outcomes,
    suppliers: range(`SELECT supplier_id id, COUNT(*) codes, SUM(price_cents) salesCents, SUM(supplier_cents) earnedCents FROM sales
      WHERE ${SOLD} GROUP BY supplier_id ORDER BY salesCents DESC LIMIT ${TOP}`),
    buyers: range(`SELECT user_id id, COUNT(*) orders, SUM(quantity) codes, SUM(total_cents) spentCents FROM orders WHERE ${PAID} GROUP BY user_id ORDER BY spentCents DESC LIMIT ${TOP}`),
  };
}

// ---------- notes ----------
const MIN_ORDERS = 5;
const MIN_ORDERS_FOR_TIMES = 10;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const BUSY_HOURS = 3;
const NEARLY_OUT_WEEKS = 1;

const money = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const pct = (part, whole) => `${Math.round((part / whole) * 100)}%`;
const list = (names, max = 4) => {
  const shown = names.slice(0, max);
  const more = names.length - shown.length;
  if (more) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
};
/** Far enough above an even spread that it isn't just luck. */
const standsOut = (count, even) => count - even >= 2.5 * Math.sqrt(even);
const hourName = (h) => `${String(h % 24).padStart(2, '0')}:00`;

function busyNotes(soldAt, tz, spanDays) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', hour: 'numeric', hourCycle: 'h23' });
  const byDay = Array(7).fill(0);
  const byHour = Array(24).fill(0);
  for (const ms of soldAt) {
    const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]));
    byDay[WEEKDAYS.indexOf(parts.weekday)]++;
    byHour[Number(parts.hour)]++;
  }
  const out = [];
  const n = soldAt.length;
  const day = byDay.indexOf(Math.max(...byDay));
  // One week holds each weekday once, so a busy Friday there says nothing about Fridays.
  if (spanDays >= 14 && standsOut(byDay[day], n / 7)) out.push(`${WEEKDAYS[day]} is the busiest weekday with ${byDay[day]} of ${plural(n, 'order')} (${pct(byDay[day], n)}).`);
  const windows = byHour.map((_, h) => Array.from({ length: BUSY_HOURS }, (_x, i) => byHour[(h + i) % 24]).reduce((a, b) => a + b));
  const h = windows.indexOf(Math.max(...windows));
  if (standsOut(windows[h], (n * BUSY_HOURS) / 24)) out.push(`Peak hours are ${hourName(h)} to ${hourName(h + BUSY_HOURS)} local time with ${windows[h]} of ${plural(n, 'order')} (${pct(windows[h], n)}).`);
  return out;
}

/** Plain sentences about what stands out in a report. Says nothing where there isn't enough to go on. */
function notes(r, tz = 'UTC') {
  const { totals: t, previous: before, outcomes: o } = r;
  if (t.orders < MIN_ORDERS) {
    return [`${t.orders ? `Only ${plural(t.orders, 'order')}` : 'No orders'} in this period. Insights need at least ${MIN_ORDERS}.`];
  }
  const spanDays = (r.range.to - r.range.countedFrom) / DAY;
  const out = [];
  const top = r.capes.filter((c) => c.codes && c.codes === r.capes[0].codes);
  if (top.length === 1) out.push(`${top[0].name} is the best seller with ${top[0].codes} of ${plural(t.codes, 'code')} (${pct(top[0].codes, t.codes)}).`);
  else if (top.length > 1) out.push(`${list(top.map((c) => c.name))} are tied as best sellers with ${plural(top[0].codes, 'code')} each.`);

  if (before && before.orders >= MIN_ORDERS && before.paidCents) {
    const change = Math.round(((t.paidCents - before.paidCents) / before.paidCents) * 100);
    const was = `the previous ${r.range.days} days (${money(before.paidCents)})`;
    out.push(change ? `Sales are ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% on ${was}.` : `Sales are level with ${was}.`);
  }
  if (r.soldAt.length >= MIN_ORDERS_FOR_TIMES) out.push(...busyNotes(r.soldAt, tz, spanDays));

  const selling = r.capes.filter((c) => c.active && c.codes >= 2);
  for (const c of selling.filter((x) => x.stock && x.weeksLeft < NEARLY_OUT_WEEKS).slice(0, 3)) {
    out.push(`${c.name} has under 1 week of stock: ${c.stock} left at about ${Math.round(c.perWeek)} sales per week.`);
  }
  const soldOut = selling.filter((c) => !c.stock);
  if (soldOut.length) out.push(`Sold out despite recent sales: ${list(soldOut.map((c) => c.name))}.`);
  const quiet = r.capes.filter((c) => c.stock && !c.codes);
  if (quiet.length && spanDays >= 7) out.push(`In stock with no sales in this period: ${list(quiet.map((c) => c.name))}.`);

  const ended = o.delivered + o.expired + o.cancelled;
  if (o.expired && ended >= MIN_ORDERS) out.push(`${o.expired} of ${plural(ended, 'order')} expired unpaid (${pct(o.expired, ended)}).`);
  return out;
}

// ---------- stock and orders ----------
/**
 * What is on the shelf now, grouped by seller and price. Capes that left the shop show only while they still have codes.
 * ours is every live house code, the ones not on sale yet too. nextCents and leaving say what a code in an open order does if the order falls through.
 */
function stock() {
  const rows = db.prepare(`SELECT product_id pid, supplier_id id, price_cents priceCents, COUNT(*) count FROM codes WHERE status = 'available'
    GROUP BY product_id, supplier_id, price_cents ORDER BY price_cents, count DESC`).all();
  const counts = db.prepare(`SELECT product_id pid, SUM(status = 'reserved') reserved, SUM(status = 'review') review FROM codes GROUP BY product_id`).all();
  const house = db.prepare(`SELECT product_id pid, status state, price_cents priceCents, pending_price_cents nextCents, pull_on_release leaving, COUNT(*) count FROM codes
    WHERE supplier_id = 'house' AND status IN ('available', 'review', 'reserved') GROUP BY 1, 2, 3, 4, 5 ORDER BY price_cents`).all();
  return db.prepare('SELECT id, name, active FROM products ORDER BY name').all().map((p) => {
    const c = counts.find((x) => x.pid === p.id);
    return {
      productId: p.id, name: p.name, active: Boolean(p.active), reserved: c?.reserved || 0, inReview: c?.review || 0,
      groups: rows.filter((r) => r.pid === p.id).map(({ id, priceCents, count }) => ({ id, own: id === 'house', priceCents, buyerCents: withFee(priceCents), count })),
      ours: house.filter((r) => r.pid === p.id).map(({ pid, leaving, ...r }) => ({ ...r, leaving: Boolean(leaving) })),
    };
  }).filter((p) => p.active || p.reserved || p.inReview || p.groups.length);
}

const ORDERS_PER_PAGE = 25;
function orderPage(page) {
  const count = db.prepare('SELECT COUNT(*) n FROM orders').get().n;
  const pages = Math.max(1, Math.ceil(count / ORDERS_PER_PAGE));
  const at = Math.min(page, pages);
  const rows = db.prepare(`SELECT o.id, o.created_at, o.user_id, o.quantity, o.product_id, o.items, o.total_cents, o.fee_cents, o.coin, o.source, o.vouched, ${OUTCOME} status
    FROM orders o ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(ORDERS_PER_PAGE, (at - 1) * ORDERS_PER_PAGE);
  return {
    count, page: at, pages,
    orders: rows.map((o) => ({
      id: o.id, at: o.created_at, buyerId: o.user_id, item: `${o.quantity}x ${orders.capeName(o, 'name')}`, totalCents: o.total_cents, feeCents: o.fee_cents || 0,
      coin: config.coins.find((c) => c.id === o.coin)?.label || String(o.coin).toUpperCase(), source: o.source || 'discord', status: o.status, vouched: Boolean(o.vouched),
    })),
  };
}

module.exports = { PERIODS, report, notes, stock, orderPage };
