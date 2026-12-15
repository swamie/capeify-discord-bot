// Sales stats for staff. Every code sold is kept in the sales table (src/db.js), so these numbers
// survive codes being cleared or capes being removed.
//   /stats summary  money, orders, top capes, suppliers, buyers, coins and days for a period
//   /stats export   the raw sales as a CSV file
// A recap of the day before is posted in order logs every day just after midnight UTC.
const { AttachmentBuilder } = require('discord.js');
const { Card, note, usd, coinById } = require('../ui');
const { sales, products, setting } = require('../db');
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
const who = (id) => (id === 'house' ? 'House stock' : `<@${id}>`);
const capeName = (r) => products.get(r.product_id)?.label || r.product || 'Removed cape';

function summaryText(s, title) {
  const kept = s.orders.fees + s.codes.house;
  const lines = [
    `### 📊 ${title}`,
    `-# ${s.from ? day(s.from) : 'start'} to ${day(s.to)} (UTC)`,
    `**Buyers paid** ${usd(s.orders.paid)} · **service fees** ${usd(s.orders.fees)} · **cape sales** ${usd(s.codes.gross)}`,
    `**Capeify kept** ${usd(kept)} (fees ${usd(s.orders.fees)} + cut and house stock ${usd(s.codes.house)}) · **suppliers earned** ${usd(s.codes.suppliers)}`,
    `**Orders** ${s.orders.n}${s.orders.web ? ` (${s.orders.web} from the website)` : ''} · **codes sold** ${s.codes.n}${s.codes.house_codes ? ` (${s.codes.house_codes} house)` : ''} · **buyers** ${s.codes.buyers}${s.orders.n ? ` · **avg order** ${usd(Math.round(s.orders.paid / s.orders.n))}` : ''}`,
    `**Bad codes** ${s.bad.n}${s.bad.n ? ` (${usd(s.bad.cents)})` : ''} · **paid out to suppliers** ${usd(s.paidOut.cents)} (${s.paidOut.n})`,
    `-# Owed to suppliers right now: ${usd(s.owed.balance)} ready · ${usd(s.owed.held)} on hold · ${usd(s.owed.requested)} in payout requests`,
  ];
  if (!s.codes.n) return [...lines, '', 'No sales in this period.'].join('\n');
  lines.push('', '**Top capes**', ...s.products.map((r) => `${capeName(r)} · ${r.n} sold · ${usd(r.cents)}${r.low !== r.high ? ` · ${usd(r.low)} to ${usd(r.high)}` : ` · ${usd(r.low)}`}`));
  lines.push('', '**Top suppliers**', ...s.suppliers.map((r) => `${who(r.supplier_id)} · ${r.n} sold · ${usd(r.cents)} in sales${r.supplier_id === 'house' ? '' : ` · ${usd(r.earned)} theirs`}`));
  lines.push('', '**Top buyers**', ...s.buyers.map((r) => `${who(r.buyer_id)} · ${r.orders} order${r.orders === 1 ? '' : 's'} · ${r.n} codes · ${usd(r.cents)}`));
  if (s.coins.length) lines.push('', `**Coins** ${s.coins.map((c) => `${coinById(c.coin)?.label || c.coin.toUpperCase()} ${c.n} (${usd(c.cents)})`).join(' · ')}`);
  if (s.days.length > 1) lines.push('', '**By day**', ...s.days.map((d) => `${d.day} · ${d.n} codes · ${usd(d.cents)}`));
  return lines.join('\n').slice(0, 3900);
}

const csvCell = (v) => {
  const x = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
};
function csv(rows) {
  const head = ['sold_at_utc', 'order', 'cape', 'supplier_id', 'buyer_id', 'price_usd', 'supplier_usd', 'capeify_usd', 'coin', 'source', 'replacement', 'bad'];
  const out = rows.map((r) => [new Date(r.sold_at).toISOString(), r.order_id, capeName(r), r.supplier_id, r.buyer_id,
    (r.price_cents / 100).toFixed(2), (r.supplier_cents / 100).toFixed(2), (r.house_cents / 100).toFixed(2), r.coin, r.source, r.replacement, r.bad].map(csvCell).join(','));
  return [head.join(','), ...out].join('\n');
}

async function command(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const sub = interaction.options.getSubcommand();
  const key = interaction.options.getString('period') || (sub === 'export' ? 'all' : '7d');
  const period = PERIODS[key] || PERIODS['7d'];
  const from = period.from();
  if (sub === 'export') {
    const rows = sales.rows(from);
    const file = new AttachmentBuilder(Buffer.from(csv(rows)), { name: `capeify-sales-${key}-${day(Date.now())}.csv` });
    return interaction.reply({ ...note(`📄 ${rows.length} sales · ${period.label}. Opens in Excel or Google Sheets.`), files: [file] });
  }
  return interaction.reply(note(summaryText(sales.stats(from), `Capeify stats · ${period.label}`)));
}

/** Once a day, just after midnight UTC: yesterday's recap in order logs. */
async function dailyRecap(client) {
  const today = startOfDay(Date.now());
  const done = setting.get('stats.daily');
  if (done === day(today)) return;
  setting.set('stats.daily', day(today));
  if (!done) return; // first run after an install: start counting from tomorrow
  const s = sales.stats(today - DAY, today);
  await guild.log(client, new Card().text(summaryText(s, `Daily recap · ${day(today - DAY)}`)).payload(), 'orders');
}

module.exports = { command, dailyRecap, PERIODS, _test: { summaryText, csv } };
