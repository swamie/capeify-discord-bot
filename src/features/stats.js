const { Card, note, usd, usdExact, coinById, capLines } = require('../ui');
const { sales, products, setting, payoutMath, suppliers } = require('../db');
const guild = require('../guild');

const DAY = 86400000;
const startOfDay = (ms) => Math.floor(ms / DAY) * DAY;
const PERIODS = {
  today: { label: 'Today (UTC)', from: () => startOfDay(Date.now()) },
  '24h': { label: 'Last 24 hours', from: () => Date.now() - DAY },
  '7d': { label: 'Last 7 days', from: () => Date.now() - 7 * DAY },
  '30d': { label: 'Last 30 days', from: () => Date.now() - 30 * DAY },
  all: { label: 'All time', from: () => 0 },
};
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const who = (id) => (id === 'house' ? 'House stock' : String(id).startsWith('web:') ? `Website buyer ${String(id).slice(4, 10)}` : `<@${id}>`);
const capeName = (r) => products.get(r.product_id)?.label || r.product || 'Removed cape';
const capePlain = (r) => products.get(r.product_id)?.name || r.product || 'Removed cape';

function summaryText(s, title) {
  const kept = s.orders.fees + s.codes.house;
  const staff = s.staff.n ? `\n-# Staff sales, not counted in what Capeify kept: ${s.staff.n} code${s.staff.n === 1 ? '' : 's'}, ${usd(s.staff.gross)}` : '';
  const lines = [
    `### ${title}`,
    `-# ${s.from ? day(s.from) : 'start'} to ${day(s.to)} (UTC)`,
    `**Buyers paid** ${usd(s.orders.paid)} · **service fees** ${usd(s.orders.fees)} · **cape sales** ${usd(s.codes.gross)}`,
    `**Capeify kept** ${usd(kept)} (fees ${usd(s.orders.fees)} + cut ${usd(s.codes.house)}) · **suppliers earned** ${usd(s.codes.suppliers)}${staff}`,
    `**Orders** ${s.orders.n}${s.orders.web ? ` (${s.orders.web} from the website)` : ''} · **codes sold** ${s.codes.n} · **buyers** ${s.codes.buyers}${s.orders.n ? ` · **avg order** ${usd(Math.round(s.orders.paid / s.orders.n))}` : ''}`,
    `**Bad codes** ${s.bad.n}${s.bad.n ? ` (${usd(s.bad.cents)})` : ''} · **paid out to suppliers** ${usd(s.paidOut.cents)} (${s.paidOut.n})`,
    `-# Owed to suppliers right now: ${usd(s.owed.balance)} ready · ${usd(s.owed.held)} on hold · ${usd(s.owed.requested)} in payout requests`,
  ];
  if (!s.codes.n) return [...lines, '', 'No sales in this period.'].join('\n');
  lines.push('', '**Top capes**', ...s.products.map((r) => `${capeName(r)} · ${r.n} sold · ${usd(r.cents)}${r.low !== r.high ? ` · ${usd(r.low)} to ${usd(r.high)}` : ` · ${usd(r.low)}`}`));
  lines.push('', '**Top suppliers**', ...s.suppliers.map((r) => `${who(r.supplier_id)} · ${r.n} sold · ${usd(r.cents)} in sales${r.supplier_id === 'house' ? '' : ` · ${usd(r.earned)} theirs`}`));
  lines.push('', '**Top buyers**', ...s.buyers.map((r) => `${who(r.buyer_id)} · ${r.orders} order${r.orders === 1 ? '' : 's'} · ${r.n} codes · ${usd(r.cents)}`));
  if (s.coins.length) lines.push('', `**Coins** ${s.coins.map((c) => `${coinById(c.coin)?.label || c.coin.toUpperCase()} ${c.n} (${usd(c.cents)})`).join(' · ')}`);
  if (s.days.length > 1) lines.push('', '**By day**', ...s.days.map((d) => `${d.day} · ${d.n} codes · ${usd(d.cents)}`));
  return capLines(lines);
}

const csvCell = (v) => {
  let x = v === null || v === undefined ? '' : String(v);
  // A cell starting with = + - @ would run as a formula in Excel or Sheets (numbers like -1.00 are left alone).
  if (/^[=+\-@\t\r]/.test(x) && !/^-?\d+(\.\d+)?$/.test(x)) x = `'${x}`;
  return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
};
function csv(rows) {
  const head = ['sold_at_utc', 'order', 'cape', 'supplier_id', 'buyer_id', 'price_usd', 'supplier_usd', 'capeify_usd', 'coin', 'source', 'replacement', 'bad'];
  const out = rows.map((r) => [new Date(r.sold_at).toISOString(), r.order_id, capePlain(r), r.supplier_id, r.buyer_id,
    (r.price_cents / 100).toFixed(2), (r.supplier_cents / 100).toFixed(2), (r.house_cents / 100).toFixed(2), r.coin, r.source, r.replacement, r.bad].map(csvCell).join(','));
  return [head.join(','), ...out].join('\n');
}

/** Owner view of supplier money: sold, kept by Capeify, paid out and still owed, for all time and the last 30 days. */
function moneyText(at = Date.now()) {
  const block = (m, title) => {
    const lines = [
      `**${title}**`,
      `Total sold ${usd(m.total.sold)} (${m.total.n} codes) · Capeify kept ${usd(m.total.kept)} · paid out ${usd(m.paid_out ?? m.total.paid_out)}`,
      ...m.per.filter((x) => x.n || x.paid_out).map((x) => `${who(x.supplier_id)} · sold ${usd(x.sold)} (${x.n}) · kept ${usd(x.kept)} · paid out ${usd(x.paid_out)}`),
      `-# Buyer service fees, charged on top of the listed price and not part of the cut: ${usd(m.buyerFees)}`,
    ];
    if (m.house.n) lines.push(`-# House stock, all Capeify's: ${usd(m.house.sold)} (${m.house.n} codes)`);
    return lines;
  };
  const all = payoutMath.summary(0, at);
  const owing = all.per.filter((x) => x.owed);
  return capLines([
    '### Supplier money',
    '-# Sold is at the supplier\'s listed price. Capeify\'s cut comes off that when a code sells.',
    ...block(all, 'All time'),
    '',
    ...block(payoutMath.summary(at - 30 * DAY, at), 'Last 30 days'),
    '',
    `**Still owed right now** ${usd(all.total.owed)}`,
    ...(owing.length ? owing.map((x) => `${who(x.supplier_id)} · ${usd(x.owed)}`) : ['Nothing is owed.']),
    '-# Owed is the balance ready to cash out, money on hold and open payout requests.',
  ]);
}

const fmtSigned = (cents) => (cents < 0 ? `-${usdExact(-cents)}` : usdExact(cents));

/** What Capeify has made from every sale so far, in plain words. Sales by staff are left out. */
function walletText() {
  const { orders, codes, staff } = sales.stats(0);
  const creditLedger = require('../credit/ledger');
  const allocated = creditLedger.totalAllocatedCents();
  const gross = orders.fees + codes.house;
  const available = gross - allocated;
  const where = [
    `Our cut when suppliers sell a cape: **${usdExact(codes.house)}**`,
    `Service fees buyers paid: **${usdExact(orders.fees)}**`,
  ];
  if (allocated > 0) {
    where.push(`Allocated to Capeify Credit (reserved for suppliers): **-${usdExact(allocated)}**`);
  }
  return [
    "### Capeify's wallet",
    `# ${fmtSigned(available)}`,
    allocated > 0 ? `Main profit available after **${usdExact(allocated)}** allocated to Capeify Credit.` : 'This is everything Capeify has made so far.',
    '',
    '**Where it came from**',
    ...where,
    '',
    staff.n ? `-# Staff sales aren't counted: ${staff.n} code${staff.n === 1 ? '' : 's'} for ${usdExact(staff.gross)} so far, and the cut and fees on them.` : "-# Staff sales aren't counted.",
    "-# Suppliers' money isn't counted either. The crypto wallet itself will show a different amount, because it holds all of it and coin prices move.",
  ].join('\n');
}

/** Marks which suppliers are staff right now, so their next sales are left out of what Capeify made. */
async function syncStaffSellers(client, ids = suppliers.sellers()) {
  const gid = process.env.GUILD_ID || client.guilds?.cache?.first()?.id;
  const g = gid && (await client.guilds.fetch(gid).catch(() => null));
  if (!g) return;
  let all = true;
  for (const id of ids) {
    // 10007: not in the server. 10013: the account doesn't exist any more.
    const m = await g.members.fetch({ user: id, force: true }).catch((e) => ([10007, 10013].includes(e?.code) ? 'left' : null));
    if (m) suppliers.setStaff(id, m !== 'left' && guild.isStaff(m));
    else all = false;
  }
  if (all && ids.length === suppliers.sellers().length && !setting.get('staffsales.past')) {
    sales.markPastStaff();
    setting.set('staffsales.past', '1');
  }
}

async function walletCommand(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  return interaction.reply(note(walletText()));
}

async function command(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const sub = interaction.options.getSubcommand();
  if (sub === 'money') return interaction.reply(note(moneyText()));
  const key = interaction.options.getString('period') || (sub === 'export' ? 'all' : '7d');
  const period = PERIODS[key] || PERIODS['7d'];
  const from = period.from();
  if (sub === 'export') {
    const rows = sales.rows(from);
    const card = new Card().text(`${rows.length} sales · ${period.label}. Opens in Excel or Google Sheets.`)
      .file(Buffer.from(csv(rows)), `capeify-sales-${key}-${day(Date.now())}.csv`);
    return interaction.reply(card.payload({ ephemeral: true }));
  }
  return interaction.reply(note(summaryText(sales.stats(from), `Capeify stats · ${period.label}`)));
}

let recapping = false;
async function dailyRecap(client) {
  if (recapping) return;
  const today = startOfDay(Date.now());
  const firstUnposted = setting.get('stats.daily');
  if (firstUnposted === day(today)) return;
  if (!firstUnposted) return setting.set('stats.daily', day(today));
  recapping = true;
  try {
    for (let d = Math.max(Date.parse(`${firstUnposted}T00:00:00Z`), today - 7 * DAY); d < today; d += DAY) {
      const msg = await guild.log(client, new Card().text(summaryText(sales.stats(d, d + DAY), `Daily recap · ${day(d)}`)).payload(), 'orders');
      if (!msg) return;
      setting.set('stats.daily', day(d + DAY));
    }
  } finally {
    recapping = false;
  }
}

module.exports = { command, walletCommand, syncStaffSellers, dailyRecap, PERIODS, _test: { summaryText, csv, moneyText, walletText } };
