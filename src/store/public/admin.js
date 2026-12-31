// The admin dashboard. Everything it shows comes from /api/admin, which checks the login again on every request.
// Names and reasons come from other people, so they only ever go in as text, never as HTML.
(function () {
  const $ = (id) => document.getElementById(id);
  const DAY = 86400000;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // ---------- small helpers ----------
  function el(tag, cls, ...kids) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids.filter((k) => k != null));
    return e;
  }
  function svg(tag, attrs, ...kids) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    e.append(...kids);
    return e;
  }
  const fill = (id, ...kids) => $(id).replaceChildren(...kids.filter((k) => k != null));
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const money = (cents) => usd.format(cents / 100);
  const num = (n) => n.toLocaleString('en-US');
  const count = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
  const share = (part, whole) => (part && part / whole < 0.005 ? 'under 1%' : `${Math.round((part / (whole || 1)) * 100)}%`);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const utcDay = (key) => { const d = new Date(`${key}T00:00:00Z`); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
  const salesTitle = (r) => (r.range.step === 'week' ? 'Weekly sales' : 'Daily sales');
  const when = (ms) => {
    const d = new Date(ms);
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === new Date().getFullYear() ? '' : ` ${d.getFullYear()}`}, ${time}`;
  };
  const ago = (ms) => {
    const days = Math.floor((Date.now() - ms) / DAY);
    return days < 1 ? 'Today' : days === 1 ? 'Yesterday' : days < 60 ? `${days} days ago` : `${Math.round(days / 30)} months ago`;
  };

  // ---------- talking to the server ----------
  const SIGNED_OUT = 'Session expired. Reload the page to sign in again.';
  const trouble = new Map(); // what failed to load -> why
  /** Shows the latest problem. Each part clears only its own, so orders loading doesn't hide that the report didn't. */
  function banner(part, why) {
    trouble.delete(part);
    if (why) trouble.set(part, why);
    $('banner').textContent = [...trouble.values()].at(-1) || '';
    $('banner').hidden = !trouble.size;
  }
  async function api(path, body) {
    let res;
    try {
      res = await fetch(`/api/admin/${path}`, {
        cache: 'no-store', redirect: 'manual',
        ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new Error('Could not reach the server. Check your connection and try again.');
    }
    // An expired Cloudflare login answers with a redirect to the login page.
    if (res.type === 'opaqueredirect' || res.status === 403) throw new Error(SIGNED_OUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) throw new Error(data.message || 'Something went wrong on the server. Try again.');
    return { status: res.status, data };
  }

  // ---------- tooltip ----------
  const tip = $('tip');
  function showTip(lines, x, y) {
    tip.replaceChildren(...lines.map(([value, label, colour]) => {
      const row = el('div', '', value ? el('b', '', value) : null, el('span', '', label));
      if (colour) { const key = el('i'); key.style.background = colour; row.prepend(key); }
      return row;
    }));
    tip.hidden = false;
    const box = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(x - box.width / 2, innerWidth - box.width - 8))}px`;
    tip.style.top = `${y - box.height - 12 < 8 ? y + 16 : y - box.height - 12}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  /** Hover, touch and arrow keys all read the same mark out. marks: [{ node, lines }], step: how far up and down move. */
  function readable(chart, marks, label, step = 1) {
    let at = -1;
    const show = (i, x, y) => {
      if (at >= 0) marks[at].node.classList.remove('on');
      at = i;
      marks[i].node.classList.add('on');
      const box = marks[i].node.getBoundingClientRect();
      showTip(marks[i].lines, x ?? box.left + box.width / 2, y ?? box.top);
    };
    const leave = () => { if (at >= 0) marks[at].node.classList.remove('on'); at = -1; hideTip(); };
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', label);
    chart.setAttribute('tabindex', '0');
    marks.forEach((m, i) => {
      m.node.addEventListener('pointermove', (e) => show(i, e.clientX, e.clientY));
      m.node.addEventListener('pointerdown', (e) => show(i, e.clientX, e.clientY));
    });
    chart.addEventListener('pointerleave', leave);
    chart.addEventListener('blur', leave);
    chart.addEventListener('keydown', (e) => {
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: step, ArrowUp: -step }[e.key];
      if (!move) return;
      e.preventDefault();
      show(at < 0 ? marks.length - 1 : Math.max(0, Math.min(marks.length - 1, at + move)));
    });
  }

  // ---------- charts ----------
  /** Round steps for the money axis: at most four lines above zero. */
  function ticks(max) {
    if (max <= 0) return [0];
    const raw = max / 4;
    const size = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * size).find((s) => s >= raw));
    return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
  }
  const axisMoney = (cents) => (cents >= 1000000 ? `$${num(cents / 100000)}K` : `$${num(cents / 100)}`);

  /** A bar with a round top and a flat foot. */
  const column = (x, y, w, h, cls) => {
    const r = Math.min(4, w / 2, h);
    return svg('path', { class: cls, d: `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z` });
  };

  function drawMoney(r) {
    const box = $('money-chart');
    if (!r.totals.orders) return box.replaceChildren(el('p', 'none', 'No sales in this period.'));
    const width = box.clientWidth;
    const W = { top: 18, bottom: 24, height: 250 };
    const top = Math.max(...r.days.map((d) => Math.max(d.paidCents, d.keptCents)), 0);
    const lines = ticks(top);
    const left = Math.max(...lines.map((c) => axisMoney(c).length)) * 7.5 + 10;
    const plotH = W.height - W.top - W.bottom;
    const y = (c) => W.top + plotH - (top ? (c / lines.at(-1)) * plotH : 0);
    const slot = (width - left) / r.days.length;
    const w = Math.min(24, Math.max(1.5, slot > 6 ? slot * 0.72 : slot - 1));
    const s = svg('svg', { viewBox: `0 0 ${width} ${W.height}`, height: W.height });
    for (const c of lines) {
      s.append(svg('line', { class: c ? 'grid' : 'base', x1: left, x2: width, y1: y(c), y2: y(c) }));
      s.append(svg('text', { x: left - 8, y: y(c) + 4, 'text-anchor': 'end' }, axisMoney(c)));
    }
    const week = r.range.step === 'week';
    const every = Math.ceil(r.days.length / Math.max(2, Math.floor((width - left) / 74)));
    const best = r.days.findIndex((d) => d.paidCents === top);
    const marks = r.days.map((d, i) => {
      const x = left + slot * i + (slot - w) / 2;
      const g = svg('g', { class: 'slot' }, svg('rect', { class: 'hit', x: left + slot * i, y: W.top, width: slot, height: plotH }));
      const kept = Math.max(0, d.keptCents);
      const whole = Math.max(d.paidCents, kept);
      const keptTop = y(kept);
      // Two pixels of air between the parts, unless the bar is too short to spare them.
      const gap = kept && whole > kept && keptTop - y(whole) > 5 ? 2 : 0;
      if (whole > kept) g.append(column(x, y(whole), w, keptTop - y(whole) - gap, 'fill-paid'));
      if (kept) g.append(whole > kept ? svg('rect', { class: 'fill-kept', x, y: keptTop, width: w, height: y(0) - keptTop }) : column(x, keptTop, w, y(0) - keptTop, 'fill-kept'));
      s.append(g);
      if ((r.days.length - 1 - i) % every === 0) {
        const mid = x + w / 2;
        const end = mid > width - 22;
        s.append(svg('text', { x: end ? width : Math.max(mid, left + 14), y: W.height - 4, 'text-anchor': end ? 'end' : 'middle' }, utcDay(d.day)));
      }
      if (i === best && top) {
        const text = money(top);
        const half = text.length * 3.6;
        s.append(svg('text', { class: 'cap', x: Math.max(left + half, Math.min(x + w / 2, width - half)), y: y(whole) - 6, 'text-anchor': 'middle' }, text));
      }
      return { node: g, lines: [['', week ? `Week of ${utcDay(d.day)}` : utcDay(d.day)], [money(d.paidCents), 'total sales', 'var(--paid)'], [money(d.keptCents), 'Capeify earnings', 'var(--kept)'], [num(d.orders), d.orders === 1 ? 'order' : 'orders'], [num(d.codes), d.codes === 1 ? 'code' : 'codes']] };
    });
    readable(s, marks, `${salesTitle(r)}: ${money(r.totals.paidCents)} total sales, ${money(r.totals.keptCents)} Capeify earnings.`);
    return box.replaceChildren(s);
  }

  // Few to many orders in an hour, one blue from dark to light. The first is an hour with none.
  const HEAT = ['var(--none)', '#194c70', '#1b6e9f', '#2191cf', '#4db8f5', '#a5defd'];
  const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WEEK_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const hour = (h) => `${String(h % 24).padStart(2, '0')}:00`;

  function busyGrid(soldAt) {
    const grid = WEEK.map(() => Array(24).fill(0));
    for (const ms of soldAt) { const d = new Date(ms); grid[(d.getDay() + 6) % 7][d.getHours()]++; }
    return grid;
  }
  function drawBusy(r) {
    const grid = busyGrid(r.soldAt);
    const most = Math.max(...grid.flat());
    const heat = (n) => (n ? HEAT[Math.min(5, Math.ceil((n / most) * 5))] : HEAT[0]);
    const box = $('busy-chart');
    const width = box.clientWidth;
    const left = 34;
    const cw = (width - left) / 24;
    const ch = Math.max(20, Math.min(26, cw));
    const s = svg('svg', { viewBox: `0 0 ${width} ${ch * 7 + 22}`, height: ch * 7 + 22 });
    const marks = [];
    grid.forEach((row, d) => {
      s.append(svg('text', { x: 0, y: ch * d + ch / 2 + 4 }, WEEK[d]));
      row.forEach((n, h) => {
        const node = svg('rect', { class: 'cell', x: left + cw * h + 1, y: ch * d + 1, width: cw - 2, height: ch - 2, rx: 2 });
        node.style.fill = heat(n);
        s.append(node);
        marks.push({ node, lines: [[count(n, 'order'), `${WEEK_LONG[d]} ${hour(h)} to ${hour(h + 1)}`]] });
      });
    });
    for (let h = 0; h < 24; h += width < 420 ? 6 : 3) s.append(svg('text', { x: left + cw * h + 1, y: ch * 7 + 18 }, hour(h)));
    readable(s, marks, `Orders by weekday and hour, ${count(r.totals.orders, 'order')} in total.`, 24);
    box.replaceChildren(s);
    $('busy-sub').textContent = r.totals.orders === 0 ? 'No orders in this period.' : r.totals.orders < 10 ? `Local time. At least 10 orders needed for a trend, ${num(r.totals.orders)} so far.` : 'Orders by weekday and hour, local time.';
    fill('busy-scale', ...(most ? [el('span', '', '1'), ...HEAT.slice(1).map((c) => { const i = el('i'); i.style.background = c; return i; }), el('span', '', `${num(most)} orders per hour`)] : []));
    if (most === 1) fill('busy-scale');
    fill('busy-table', table(['', ...Array.from({ length: 24 }, (_, h) => ({ text: String(h).padStart(2, '0'), right: true }))],
      grid.map((row, d) => [WEEK[d], ...row.map((n) => ({ text: num(n), right: true, soft: !n }))]), 'small'));
  }

  const bar = (part, whole) => {
    const s = svg('svg', { width: '100%', height: 10, 'aria-hidden': 'true' });
    if (part > 0) s.append(svg('rect', { class: 'fill-kept', width: `${Math.max(1, (part / whole) * 100)}%`, height: 10, rx: 3 }));
    return s;
  };
  /** Named bars on one scale: [name, size, text, extra]. */
  function bars(rows, none) {
    if (!rows.length || rows.every((r) => !r[1])) return el('p', 'none', none);
    const most = Math.max(...rows.map((r) => r[1]));
    return el('div', 'bars', ...rows.flatMap(([name, size, text, extra]) => [el('span', '', name), bar(size, most), el('span', 'n', text), el('span', 'n', extra)]));
  }

  // ---------- tables ----------
  /** Cells are text, a node, or { text | node, right, soft, cls, label }. On a phone a stacked table shows each header beside its cell. */
  function table(head, rows, cls) {
    const heads = head.map((h) => (typeof h === 'string' ? { text: h } : h));
    const cell = (c) => (c instanceof Node || typeof c !== 'object' ? { text: c } : c);
    return el('table', cls,
      el('thead', '', el('tr', '', ...heads.map((h) => el('th', h.right ? 'r' : '', h.text)))),
      el('tbody', '', ...rows.map((row) => {
        const tr = el('tr', row.cls || '');
        (row.cells || row).map(cell).forEach((c, i) => {
          const td = el('td', [c.right || heads[i].right ? 'r' : '', c.soft ? 'soft' : '', c.cls || ''].filter(Boolean).join(' '), c.text);
          if (i && heads[i].text && !/\bbar\b/.test(c.cls || '')) td.dataset.label = heads[i].text;
          tr.append(td);
        });
        return tr;
      })));
  }
  const R = (text) => ({ text, right: true });

  // ---------- the report ----------
  function tile(name, value, before, { big, extra } = {}) {
    return el('div', big ? 'tile big' : 'tile', el('h3', '', name), el('div', 'value', value), before, extra ? el('p', '', extra) : null);
  }
  function drawTiles(r) {
    const t = r.totals;
    const p = r.previous;
    // A percentage of a handful of orders swings wildly, so with few orders only the old number is shown.
    const fair = p && t.orders >= 5 && p.orders >= 5;
    const was = (key, show) => {
      if (!p || !p.orders) return null;
      const line = el('p', '');
      const change = fair && p[key] ? Math.round(((t[key] - p[key]) / p[key]) * 100) : 0;
      if (change) line.append(el('span', change > 0 ? 'up' : 'down', `${change > 0 ? '▲' : '▼'} ${num(Math.abs(change))}% `));
      line.append(`from ${show(p[key])}`);
      return line;
    };
    const parts = [[t.cutCents, 'supplier commission'], [t.feeCents, 'service fees']].filter(([c]) => c);
    fill('tiles',
      tile('Total sales', money(t.paidCents), was('paidCents', money), { big: true }),
      tile('Capeify earnings', money(t.keptCents), was('keptCents', money), { big: true, extra: parts.map(([c, what]) => `${money(c)} ${what}`).join(', ') }),
      tile('Orders', num(t.orders), was('orders', num)),
      tile('Codes sold', num(t.codes), was('codes', num)),
      tile('Buyers', num(t.buyers), was('buyers', num), { extra: t.repeatBuyers ? `${num(t.repeatBuyers)} repeat` : null }),
      tile('Average order value', money(t.avgOrderCents), was('avgOrderCents', money)));
    const b = (cents) => el('b', '', money(cents));
    fill('owed', 'Supplier earnings: ', b(t.supplierCents), '. Payouts: ', b(r.money.paidOutCents), '. ',
      ...(t.badCents ? ['Faulty codes: ', b(t.badCents), '. '] : []),
      ...(t.staffSalesCents ? ['Staff sales (excluded from earnings): ', b(t.staffSalesCents), '. '] : []),
      'Current supplier balance: ', b(r.money.owedCents), ...(r.money.requestedCents ? [', including ', b(r.money.requestedCents), ' in pending payouts'] : []), '.');
  }

  function lasts(c) {
    if (!c.active) return { text: 'Not listed', soft: true };
    if (!c.stock) return { text: 'Sold out', cls: c.codes ? 'low' : 'soft' };
    if (!c.codes) return { text: 'No sales', soft: true };
    if (c.codes < 2) return { text: 'Not enough data', soft: true };
    if (c.weeksLeft < 1) return { text: 'Under 1 week', cls: 'low' };
    return c.weeksLeft > 26 ? '6+ months' : `${count(Math.round(c.weeksLeft), 'week')}`;
  }
  function drawCapes(r) {
    const most = Math.max(1, ...r.capes.map((c) => c.codes));
    fill('capes', table(['Cape', 'Codes sold', { text: '', right: true }, { text: 'Sales', right: true }, { text: 'Earnings', right: true }, { text: 'Stock', right: true }, 'Est. supply', 'Last sale'],
      r.capes.map((c) => ({
        cls: c.codes ? '' : 'zero',
        cells: [{ text: c.name, cls: 'name' }, { text: bar(c.codes, most), cls: 'bar' }, { text: num(c.codes), label: 'Codes sold' }, money(c.salesCents), money(c.keptCents), num(c.stock), lasts(c), { text: c.lastSoldAt ? ago(c.lastSoldAt) : 'Never', soft: true }],
      })), 'stack'));
    for (const td of $('capes').querySelectorAll('td:nth-child(3)')) td.dataset.label = 'Codes sold';
  }

  const SOURCE = { discord: 'Discord', web: 'Website' };
  const OUTCOME = { delivered: 'Delivered', expired: 'Expired', cancelled: 'Cancelled', open: 'Open', held: 'On hold' };
  function drawLists(r) {
    const t = r.totals;
    const none = 'No sales in this period.';
    fill('notes', ...r.notes.map((n) => el('li', '', n)));
    const opened = Object.values(r.outcomes).reduce((a, b) => a + b, 0);
    fill('outcomes', bars(Object.entries(OUTCOME).map(([k, name]) => [name, r.outcomes[k], num(r.outcomes[k]), share(r.outcomes[k], opened)]).filter((x, i) => x[1] || i < 3), 'No orders in this period.'));
    fill('coins', bars(r.coins.map((c) => [c.label, c.cents, money(c.cents), count(c.orders, 'order')]), none));
    fill('sources', bars(r.sources.map((s) => [SOURCE[s.source] || s.source, s.cents, money(s.cents), count(s.orders, 'order')]), none));
    fill('suppliers', r.suppliers.length ? table(['Supplier', { text: 'Codes', right: true }, { text: 'Sales', right: true }, { text: 'Earnings', right: true }],
      r.suppliers.map((s) => [{ text: s.name, cls: 'name' }, num(s.codes), money(s.salesCents), money(s.own ? s.salesCents : s.earnedCents)]), 'stack') : el('p', 'none', none));
    fill('buyers', r.buyers.length ? table(['Buyer', { text: 'Orders', right: true }, { text: 'Codes', right: true }, { text: 'Spent', right: true }],
      r.buyers.map((b) => [{ text: b.name, cls: 'name' }, num(b.orders), num(b.codes), money(b.spentCents)]), 'stack') : el('p', 'none', none));
    fill('money-table', table([r.range.step === 'week' ? 'Week of' : 'Day', { text: 'Total sales', right: true }, { text: 'Earnings', right: true }, { text: 'Orders', right: true }, { text: 'Codes', right: true }],
      [...r.days].reverse().map((d) => [utcDay(d.day), money(d.paidCents), money(d.keptCents), num(d.orders), num(d.codes)]), 'small'));
    $('money-title').textContent = salesTitle(r);
    const day = (ms) => utcDay(new Date(ms).toISOString().slice(0, 10));
    $('range').textContent = t.orders || r.range.days ? `${day(r.range.from)} to ${day(r.range.to)} (UTC)` : '';
  }

  let shown = null;
  function drawCharts() {
    // A minimised window has no width to draw in. The resize when it comes back draws them.
    if (!shown || $('money-chart').clientWidth < 100) return;
    drawMoney(shown);
    drawBusy(shown);
  }

  const DAYS = [7, 30, 90, 0];
  const saved = Number(new URLSearchParams(location.search).get('days') ?? 30);
  let days = DAYS.includes(saved) ? saved : 30;
  let asked = 0;
  const pressPeriod = () => { for (const b of $('periods').children) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days)); };
  async function loadReport() {
    const mine = ++asked;
    const parts = document.querySelectorAll('.period-part');
    pressPeriod();
    parts.forEach((p) => p.classList.add('loading'));
    try {
      const { data } = await api(`report?days=${days}&tz=${encodeURIComponent(zone)}`);
      if (mine !== asked) return; // another period was picked meanwhile
      shown = data;
      banner('report');
      drawTiles(data);
      drawCapes(data);
      drawLists(data);
      drawCharts();
    } catch (e) {
      if (mine === asked) {
        banner('report', e.message);
        if (shown) days = shown.range.days; // the numbers on the page are still the old period's
        pressPeriod();
      }
    }
    if (mine === asked) parts.forEach((p) => p.classList.remove('loading'));
  }
  $('periods').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    days = Number(b.dataset.days);
    loadReport().then(() => history.replaceState(null, '', `?days=${days}${location.hash}`));
  });
  let drawnAt = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== drawnAt) { drawnAt = innerWidth; hideTip(); drawCharts(); } });
  addEventListener('scroll', hideTip, { passive: true });

  // ---------- stock ----------
  let stock = null;
  let said = {}; // what the last price change or take down did, shown under that cape
  const buyerPays = (cents) => cents + Math.max(Math.round((cents * stock.fee.percent) / 100), stock.fee.minCents);
  /** Only for the line under the box. The server reads the price again by its own rules. */
  function typedCents(text) {
    const s = text.trim().replace(/^\$\s*/, '').replace(/^(\d*),(\d{1,2})$/, '$1.$2');
    return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Math.round(Number(s) * 100) : null;
  }

  /** One line for our codes on sale, one for those pending verification, and one for each price in open orders. */
  function oursLines(ours) {
    const rows = (state) => ours.filter((r) => r.state === state);
    const line = (list, where, after = '') => {
      if (!list.length) return null;
      const [low, high] = [list[0].priceCents, list.at(-1).priceCents];
      const at = low === high ? `at ${money(low)}` : `from ${money(low)} to ${money(high)}`;
      return el('p', '', `Own stock: ${num(list.reduce((n, r) => n + r.count, 0))} ${where} ${at}${after}`);
    };
    const after = (r) => (r.leaving ? ', removed if the order is not completed' : r.nextCents ? `, then ${money(r.nextCents)} if the order is not completed` : '');
    return el('div', '', line(rows('available'), 'listed'), line(rows('review'), 'pending verification'), ...rows('reserved').map((r) => line([r], 'reserved', after(r))));
  }

  function priceSays(d) {
    const waiting = !d.inReview ? '' : d.inReview === d.count ? ', pending verification' : `, ${num(d.inReview)} pending verification`;
    return [
      d.count ? `${count(d.count, 'code')} now at ${money(d.priceCents)}${waiting}. Buyer price: ${money(buyerPays(d.priceCents))}.` : '',
      d.reserved ? `${count(d.reserved, 'reserved code')} will keep the old price unless the order is not completed.` : '',
    ].filter(Boolean).join(' ') || 'No own stock left for this cape.';
  }
  const pullSays = (d) => [
    d.count || !d.reserved ? `Removed ${count(d.count, 'code')}.` : '',
    d.reserved ? `${count(d.reserved, 'reserved code')} will be removed if the order is not completed.` : '',
  ].filter(Boolean).join(' ');

  function oursForm(c, answer) {
    const price = el('input');
    price.inputMode = 'decimal';
    price.placeholder = 'Price';
    price.setAttribute('aria-label', `New price for own ${c.name} stock`);
    const save = el('button', 'plain', 'Update price');
    const down = el('button', 'plain', 'Remove');
    down.type = 'button';
    const form = el('form', '', price, save, down);
    const act = async (path, body, tell) => {
      [save, down].forEach((b) => { b.disabled = true; });
      try {
        const { data } = await api(path, body);
        said = { productId: c.productId, text: tell(data) };
        answer.className = 'done-line';
        answer.textContent = said.text;
        await Promise.all([loadStock().catch((e) => banner('stock', e.message)), loadReport()]);
      } catch (e) {
        answer.className = 'done-line wrong';
        answer.textContent = e.message;
      }
      [save, down].forEach((b) => { b.disabled = false; });
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      act('price', { productId: c.productId, price: price.value }, priceSays);
    });
    let sure = false;
    down.addEventListener('click', () => {
      if (!sure) {
        sure = true;
        down.textContent = 'Confirm removal';
        down.classList.add('risky');
        setTimeout(() => { sure = false; down.textContent = 'Remove'; down.classList.remove('risky'); }, 5000);
        return;
      }
      act('pull', { productId: c.productId }, pullSays);
    });
    return form;
  }

  function stockRow(c) {
    const n = c.groups.reduce((a, g) => a + g.count, 0);
    const mine = (state) => c.ours.reduce((a, r) => a + (r.state === state ? r.count : 0), 0);
    const [reserved, inReview] = [c.reserved - mine('reserved'), c.inReview - mine('review')];
    const waiting = [reserved ? `${count(reserved, 'supplier code')} reserved` : '', inReview ? `${count(inReview, 'supplier code')} pending verification` : '', c.active ? '' : 'not listed'].filter(Boolean);
    const row = el('div', 'stock-row',
      el('div', 'stock-top', el('b', '', c.name), el('span', '', n ? `${num(n)} in stock, from ${money(c.groups[0].buyerCents)}` : 'Sold out')),
      waiting.length ? el('p', 'sub', waiting.join(', ')) : null);
    const answer = el('p', 'done-line', said.productId === c.productId ? said.text : '');
    answer.setAttribute('role', 'status');
    if (c.ours.length) {
      // Codes in an open order that already come off afterwards have nothing left to change.
      const canChange = c.ours.some((r) => r.state !== 'reserved' || !r.leaving);
      row.append(el('div', 'ours', oursLines(c.ours), canChange ? oursForm(c, answer) : null));
    }
    row.append(answer);
    if (n) {
      row.append(el('details', '', el('summary', '', `All prices (${num(c.groups.length)})`),
        table(['Seller', { text: 'List price', right: true }, { text: 'Buyer price', right: true }, { text: 'Codes', right: true }],
          c.groups.map((g) => [{ text: g.seller, cls: 'name' }, money(g.priceCents), money(g.buyerCents), num(g.count)]), 'small')));
    }
    return row;
  }

  async function loadStock() {
    const { data } = await api('stock');
    banner('stock');
    const first = !stock;
    stock = data;
    fill('stock-list', ...data.capes.map(stockRow));
    const picked = $('list-cape').value;
    fill('list-cape', ...data.capes.filter((c) => c.active).map((c) => { const o = el('option', '', c.name); o.value = c.productId; return o; }));
    if (picked) $('list-cape').value = picked;
    listHints();
    if (first && data.job) follow(data.job);
  }

  // ---------- listing codes ----------
  const pasted = () => [...new Set($('list-codes').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
  let checking = false;
  function listHints() {
    const cape = stock?.capes.find((c) => c.productId === Number($('list-cape').value));
    const cents = typedCents($('list-price').value);
    const lowest = cape?.groups[0];
    $('list-price-note').textContent = cents && stock ? `Buyer price: ${money(buyerPays(cents))} including service fee.${lowest ? ` Current lowest: ${money(lowest.buyerCents)}.` : ''}`
      : lowest ? `Current lowest list price: ${money(lowest.priceCents)}. Buyer price: ${money(lowest.buyerCents)}.` : cape ? 'Out of stock.' : '';
    const n = pasted().length;
    const max = stock?.maxCodes || 200;
    $('list-count').textContent = n > max ? `${num(n)} codes. Maximum ${max} per listing.` : n ? count(n, 'code') : '';
    $('list-count').classList.toggle('wrong', n > max);
    $('list-go').textContent = checking ? 'Verifying' : n ? `List ${count(n, 'code')}` : 'List codes';
    $('list-go').disabled = checking || n > max;
  }
  for (const id of ['list-cape', 'list-price', 'list-codes']) $(id).addEventListener('input', listHints);

  function jobSays(job) {
    if (job.state === 'checking') {
      const p = el('progress');
      p.max = job.total;
      p.value = job.done;
      return [el('p', '', `Verified ${num(job.done)} of ${count(job.total, 'code')}. Verification continues if you leave this page.`), p];
    }
    const r = job.result || {};
    if (job.state === 'failed') {
      return [el('p', 'wrong', r.error || (r.added ? `Listing interrupted. ${count(r.added, 'code')} listed. Paste the remaining codes again.` : 'Verification failed. No codes were listed. Try again in a minute.'))];
    }
    const lines = [
      r.held ? `${count(r.held, 'code')} pending verification. Valid codes are listed automatically.` : '',
      r.skipped ? `${count(r.skipped, 'code')} skipped (already listed).` : '',
      ...r.failed.map((why) => `Not listed: ${why}`),
      ...r.already.map((a) => `${a.code} not listed: ${a.why}${a.cape ? ` (${a.cape})` : ''}`),
    ].filter(Boolean);
    return [el('p', '', r.added ? `${count(r.added, 'code')} listed.` : 'No codes were listed.'), el('ul', '', ...lines.map((l) => el('li', '', l)))];
  }
  async function follow(id) {
    checking = true;
    listHints();
    let failed = 0;
    for (;;) {
      try {
        const { data } = await api(`jobs/${id}`);
        failed = 0;
        fill('job', ...jobSays(data));
        if (data.state !== 'checking') break;
      } catch (e) {
        if (++failed < 5) { await new Promise((r) => setTimeout(r, 2000)); continue; }
        fill('job', el('p', 'wrong', `${e.message} Check the inventory before pasting the codes again.`));
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    checking = false;
    listHints();
    loadStock().catch((e) => banner('stock', e.message));
    loadReport();
  }
  $('list-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    checking = true;
    listHints();
    fill('job');
    try {
      const { status, data } = await api('codes', { productId: Number($('list-cape').value), price: $('list-price').value, codes: $('list-codes').value });
      if (status === 409) banner('stock', data.message);
      else $('list-codes').value = '';
      follow(data.job);
    } catch (err) {
      checking = false;
      listHints();
      fill('job', el('p', 'wrong', err.message));
    }
  });

  // ---------- recent orders ----------
  const STATUS = { delivered: 'Delivered', expired: 'Expired', cancelled: 'Cancelled', open: 'Open', held: 'On hold' };
  let page = 0; // the page on screen, none yet
  let turning = false;
  async function loadOrders(want) {
    if (turning) return;
    turning = true;
    $('order-list').classList.add('loading');
    try {
      const { data } = await api(`orders?page=${want}`);
      page = data.page;
      banner('orders');
      fill('order-list', data.orders.length ? table(['Order', 'Buyer', 'Item', 'Status', { text: 'Total', right: true }, { text: 'Fee', right: true }, 'Payment', 'Channel', 'Vouched', 'Created'],
        data.orders.map((o) => [{ text: `#${o.id}`, cls: 'name' }, { text: o.buyer, cls: 'wrap' }, o.item, el('span', `state ${o.status}`, STATUS[o.status]), money(o.totalCents), money(o.feeCents), o.coin, SOURCE[o.source] || o.source, o.vouched ? 'Yes' : { text: 'No', soft: true }, { text: when(o.at), soft: true }]), 'orders') : el('p', 'none', 'No orders yet.'));
      $('page-at').textContent = `Page ${num(data.page)} of ${num(data.pages)}`;
      $('newer').disabled = data.page <= 1;
      $('older').disabled = data.page >= data.pages;
    } catch (e) {
      banner('orders', e.message);
    }
    $('order-list').classList.remove('loading');
    turning = false;
  }
  $('newer').addEventListener('click', () => loadOrders(page - 1));
  $('older').addEventListener('click', () => loadOrders(page + 1));

  // ---------- Capeify Credit & Gift Cards ----------
  async function loadCredit() {
    try {
      const { data } = await api('credit');
      const circ = (data.circulation?.available || 0) + (data.circulation?.reserved || 0);
      fill('credit-tiles',
        tile('Credit in circulation', money(circ), null, { extra: `${money(data.circulation?.available || 0)} avail · ${money(data.circulation?.reserved || 0)} reserved` }),
        tile('Total credit spent', money(data.spentTotalCents || 0), null),
        tile('Awarded credit spent (cost)', money(data.awardedSpentCents || 0), null, { extra: 'Real money cost from awards & giveaways' }),
        tile('Gift cards waiting', `${num(data.gcWaiting?.n || 0)} (${money(data.gcWaiting?.cents || 0)})`, null),
        tile('Gift card intake vs cap', `${money(data.intakeUsedCents || 0)} / ${money(data.intakeCapCents || 0)}`, null, { extra: (data.gcSinceReset || []).map((r) => `${r.card_type}: ${money(r.usd_cents)}`).join(', ') || 'None since reset' }),
        tile('Crypto owed to suppliers', money(data.totalSupplierCryptoOwed || 0), null, { extra: `Credit exposure: ${money(data.creditExposureCents || 0)}` }),
      );
      const warnEl = $('credit-warn');
      if (data.switches?.globalFrozen) {
        warnEl.textContent = `Capeify Credit is FROZEN: ${data.switches.globalFrozenReason || 'manual freeze'}`;
        warnEl.hidden = false;
      } else if (data.cryptoCoverWarning) {
        warnEl.textContent = `Reminder: ${money(data.intakeUsedCents)} sits in gift cards while suppliers are owed ${money(data.totalSupplierCryptoOwed)} in crypto. Ensure crypto reserves cover payouts.`;
        warnEl.hidden = false;
      } else {
        warnEl.hidden = true;
      }
      fill('credit-sources', data.bySource?.length
        ? table(['Credit source', { text: 'Total minted', right: true }], data.bySource.map((s) => [s.source, money(s.cents)]))
        : el('p', 'none', 'No credit minted yet.'));
      fill('credit-gc-list', data.recentGiftCards?.length
        ? table(['Ref', 'Buyer', 'Card', 'Ends', { text: 'Credit', right: true }, 'Status', 'Action'], data.recentGiftCards.map((g) => {
          const btn = g.status === 'credited' && !g.stolen_at
            ? (() => {
              const b = el('button', '', 'Mark stolen');
              b.type = 'button';
              b.addEventListener('click', async () => {
                if (!confirm(`Mark ${g.ref} as stolen/cancelled and freeze remaining credit + unpaid supplier shares?`)) return;
                await api('credit/stolen', { topupId: g.id, reason: 'Marked stolen from owner dashboard' });
                loadCredit();
              });
              return b;
            })()
            : { text: g.stolen_at ? 'Stolen' : '-', soft: true };
          return [g.ref, g.buyer, g.card_type, `…${g.code_last4}`, money(g.credit_cents), g.stolen_at ? 'stolen' : g.status, btn];
        }))
        : el('p', 'none', 'No gift card top-ups yet.'));
    } catch (e) {
      banner('credit', e.message);
    }
  }
  $('gc-balance-used')?.addEventListener('click', async () => {
    if (!confirm('Reset the $200 gift card intake counter (Balance used)?')) return;
    await api('credit/balance-used', {});
    loadCredit();
  });

  loadReport();
  loadStock().catch((e) => banner('stock', e.message));
  loadOrders(1);
  loadCredit();
})();
