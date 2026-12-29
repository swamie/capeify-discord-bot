// Checkout: the cape you're looking at in 3D, the cart, and how to pay. The server reserves the cheapest codes from the shared shelf.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  const PLAYER = 'capeify.player';
  let cat = null;
  let looking = null; // the cape in the 3D view
  let coin = null;
  let busy = false;
  let stage = null;
  let shown = null;

  const productOf = (id) => cat.products.find((p) => p.id === id);
  const subFor = (p, n) => p.prices.slice(0, n).reduce((s, c) => s + c, 0);
  const feeFor = (sub) => (!sub || !cat.fee ? 0 : Math.max(Math.round((sub * (cat.fee.percent || 0)) / 100), cat.fee.minCents || 0));

  /** The cart as it can be bought right now: never more of a cape than is in stock, or more codes than one order takes. */
  function lines() {
    let room = cat.maxQuantity;
    return C.cart.ids().map(productOf).filter(Boolean).map((p) => {
      const n = Math.min(C.cart.has(p.id), p.prices.length, room);
      room -= n;
      return { p, n, cents: subFor(p, n), short: n < C.cart.has(p.id) };
    });
  }
  const buying = () => lines().filter((l) => l.n);
  const countOf = (list) => list.reduce((s, l) => s + l.n, 0);
  function totals(list) {
    const sub = list.reduce((s, l) => s + l.cents, 0);
    return { sub, fee: feeFor(sub), total: sub + feeFor(sub) };
  }

  function showErr(msg) {
    $('err').textContent = msg || '';
    $('err').classList.toggle('hidden', !msg);
  }

  /** Why one more of this cape can't go in, or '' if it can. */
  function fullFor(p) {
    if (!p.stock) return C.t('sold_out');
    if (C.cart.has(p.id) >= p.prices.length) return C.t('cart_all');
    return countOf(buying()) >= cat.maxQuantity ? C.t('cart_full', { max: cat.maxQuantity }) : '';
  }
  function add(p) {
    showErr('');
    if (!fullFor(p)) C.cart.set(p.id, Math.min(C.cart.has(p.id), p.prices.length) + 1);
  }

  function look(id) {
    looking = id;
    history.replaceState(null, '', '/checkout?view=' + encodeURIComponent(productOf(id).key));
    render();
  }

  function renderStage() {
    const p = productOf(looking);
    if (!p) return;
    if (shown !== p.id) {
      shown = p.id;
      if (stage) stage.cape(p);
      else { $('stage').textContent = ''; $('stage').appendChild(C.cape(p.texture, 'flat-cape')); }
    }
    $('viewName').textContent = p.name;
    $('viewPrice').textContent = p.stock ? C.money(p.minPrice) : '';
    $('viewStock').textContent = p.stock ? C.t('hero_in_stock', { stock: p.stock }) : C.t('sold_out');
    const n = C.cart.has(p.id);
    const full = fullFor(p);
    $('viewAdd').disabled = Boolean(full);
    $('viewAdd').textContent = full || (n ? C.t('add_another', { n }) : C.t('add_to_cart'));
  }

  function renderTiles() {
    const box = $('tiles');
    box.textContent = '';
    for (const p of cat.products) {
      const n = C.cart.has(p.id);
      const tile = C.el('div', 'tile rounded-xl flex items-center' + (p.id === looking ? ' on' : '') + (p.stock ? '' : ' out'));
      const see = C.el('button', 'see flex items-center gap-3 flex-1 min-w-0 text-left');
      see.type = 'button';
      see.dataset.k = 'see' + p.id;
      see.setAttribute('aria-pressed', String(p.id === looking));
      see.appendChild(C.cape(p.texture, 'mini-cape'));
      const words = C.el('span', 'min-w-0');
      words.appendChild(C.el('span', 'block text-sm font-semibold text-white truncate of', p.name));
      words.appendChild(C.el('span', 'block text-xs pj ' + (p.stock ? 'blue' : 'red'), p.stock ? C.money(p.minPrice) : C.t('sold_out')));
      see.appendChild(words);
      see.addEventListener('click', () => look(p.id));
      tile.appendChild(see);
      if (p.stock) {
        const plus = C.el('button', 'plus rounded-lg text-sm font-bold of' + (n ? ' in' : ''), n ? String(n) : '+');
        plus.type = 'button';
        plus.dataset.k = 'plus' + p.id;
        plus.disabled = Boolean(fullFor(p));
        plus.title = fullFor(p) || C.t('add_to_cart');
        plus.setAttribute('aria-label', C.t('add_to_cart') + ': ' + p.name);
        plus.addEventListener('click', () => { looking = p.id; add(p); });
        tile.appendChild(plus);
      }
      box.appendChild(tile);
    }
  }

  function renderLines(list) {
    const box = $('lines');
    box.textContent = '';
    if (!list.length) return box.appendChild(C.el('li', 'text-sm leading-relaxed w40 pj', C.t('cart_empty')));
    for (const { p, n, cents, short } of list) {
      const li = C.el('li', 'line');
      const thumb = C.el('button', 'thumb rounded-lg flex-shrink-0 flex items-center justify-center');
      thumb.type = 'button';
      thumb.dataset.k = 'thumb' + p.id;
      thumb.setAttribute('aria-label', p.name);
      thumb.appendChild(C.cape(p.texture));
      thumb.addEventListener('click', () => look(p.id));
      li.appendChild(thumb);
      const mid = C.el('div', 'flex-1 min-w-0');
      mid.appendChild(C.el('p', 'text-sm font-bold text-white truncate of', p.name));
      if (n) {
        const step = C.el('div', 'field steps rounded-lg mt-2');
        const btn = (k, text, label, to, off) => {
          const b = C.el('button', '', text);
          b.type = 'button';
          b.dataset.k = k + p.id;
          b.disabled = off;
          b.setAttribute('aria-label', label + ': ' + p.name);
          b.addEventListener('click', () => { showErr(''); C.cart.set(p.id, to); });
          return b;
        };
        step.append(btn('less', '\u2212', C.t('one_less'), n - 1, n < 2), C.el('span', 'text-sm font-bold text-white of', String(n)), btn('more', '+', C.t('one_more'), n + 1, Boolean(fullFor(p))));
        mid.appendChild(step);
      }
      if (short) mid.appendChild(C.el('p', 'text-xs mt-2 red pj', !p.stock ? C.t('sold_out') : n < p.prices.length ? C.t('cart_full', { max: cat.maxQuantity }) : C.t('only_left', { n: p.stock })));
      li.appendChild(mid);
      const end = C.el('div', 'line-end');
      end.appendChild(C.el('span', 'text-sm font-bold text-white of', n ? C.money(cents) : '-'));
      const del = C.el('button', 'back-link');
      del.type = 'button';
      del.dataset.k = 'del' + p.id;
      del.title = C.t('remove');
      del.setAttribute('aria-label', C.t('remove') + ': ' + p.name);
      del.appendChild(C.icon('x'));
      del.addEventListener('click', () => { showErr(''); C.cart.set(p.id, 0); });
      end.appendChild(del);
      li.appendChild(end);
      box.appendChild(li);
    }
  }

  function renderCoins() {
    const box = $('coins');
    box.textContent = '';
    for (const c of cat.coins) {
      const b = C.el('button', 'coin-btn rounded-xl p-4 text-left transition-all' + (c.id === coin ? ' on' : ''));
      b.type = 'button';
      const dot = C.el('span', 'coin-dot mb-2', c.label.slice(0, 1));
      dot.style.background = c.color || '#33BFFF';
      b.appendChild(dot);
      b.appendChild(C.el('p', 'text-sm font-bold ' + (c.id === coin ? 'text-white' : 'w60') + ' of', c.label));
      b.appendChild(C.el('p', 'text-[11px] mt-0.5 w25 pj', c.name));
      b.dataset.k = 'coin' + c.id;
      b.addEventListener('click', () => { coin = c.id; renderCoins(); render(); box.querySelector('[data-k="coin' + c.id + '"]').focus({ preventScroll: true }); });
      box.appendChild(b);
    }
  }

  /** Card orders have a smallest and a largest total. Says so instead of letting the order fail. */
  function limitNote(total) {
    const c = cat.coins.find((x) => x.id === coin);
    if (!c || !c.minCents || (total >= c.minCents && total <= c.maxCents)) return '';
    return C.t('card_limits', { min: C.money(c.minCents), max: C.money(c.maxCents) });
  }
  function showLimit(text) {
    $('limitNote').textContent = text;
    $('limitNote').classList.toggle('hidden', !text);
  }

  function render() {
    if (!cat) return;
    // The lists are drawn again from scratch, so whoever is using the keyboard gets their button back.
    const focused = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.k;
    const list = lines();
    const buy = list.filter((l) => l.n);
    const { sub, fee, total } = totals(buy);
    renderStage();
    renderTiles();
    renderLines(list);
    if (focused) { const b = document.querySelector('[data-k="' + focused + '"]'); if (b) b.focus({ preventScroll: true }); }
    const none = !buy.length;
    for (const id of ['sums', 'totalRow']) $(id).classList.toggle('hidden', none);
    $('sumSub').textContent = C.money(sub);
    $('sumFee').textContent = C.money(fee);
    $('sumTotal').textContent = C.money(total);
    $('eachNote').classList.toggle('hidden', buy.every((l) => l.p.prices[l.n - 1] === l.p.prices[0]));
    const limits = none ? '' : limitNote(total);
    showLimit(limits);
    $('paused').classList.toggle('hidden', !cat.paused);
    $('payBtn').disabled = busy || none || cat.paused || Boolean(limits);
    $('payBtn').textContent = C.t(coin === 'card' ? 'pay_button_card' : 'pay_button');
  }

  function checkEmail() {
    if (!cat.emailDelivery) return null;
    const a = $('email').value.trim().toLowerCase();
    const b = $('email2').value.trim().toLowerCase();
    $('email').classList.remove('bad');
    $('email2').classList.remove('bad');
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(a)) {
      $('email').classList.add('bad');
      return { error: C.t('email_bad') };
    }
    if (a !== b) {
      $('email2').classList.add('bad');
      return { error: C.t('email_mismatch') };
    }
    return { email: a };
  }

  async function pay() {
    const list = buying();
    if (!list.length || busy) return;
    showErr('');
    const mail = checkEmail();
    if (mail && mail.error) return showErr(mail.error);
    if (!$('terms').checked) return showErr(C.t('terms_needed'));
    if (!coin) return showErr(C.t('error'));
    busy = true;
    $('payBtn').disabled = true;
    const r = await C.api('/api/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: list.map((l) => ({ productId: l.p.id, quantity: l.n })), coin, expectedTotalCents: totals(list).total, email: mail ? mail.email : undefined, acceptTerms: true }),
    }).catch(() => ({ status: 0, data: {} }));
    busy = false;
    if (r.status === 201) {
      C.saveOrder({ token: r.data.token, ref: r.data.ref, product: list.length === 1 ? list[0].p.name : list.map((l) => l.n + 'x ' + l.p.name).join(', '), qty: countOf(list), at: Date.now() });
      C.cart.clear();
      location.href = '/order#' + r.data.token;
      return;
    }
    const err = r.data && r.data.error;
    if (r.data && r.data.catalog) cat.products = r.data.catalog;
    render();
    if (err === 'price_changed') showErr(C.t('price_changed', { total: C.money(r.data.totalCents) }));
    else if (err === 'card_limits') { load(); showErr(C.t('error')); }
    else if (err === 'paused') { cat.paused = true; render(); }
    else if (err === 'bad_email') showErr(C.t('email_bad'));
    else showErr(C.t(['out_of_stock', 'too_many_open', 'too_many_unpaid', 'slow_down', 'busy'].includes(err) ? err : 'error'));
  }

  // ---------- try it on ----------
  function tryErr(text) {
    $('tryErr').textContent = text;
    $('tryErr').classList.toggle('hidden', !text);
  }
  const remember = (name) => { try { if (name) localStorage.setItem(PLAYER, name); else localStorage.removeItem(PLAYER); } catch (e) { /* private mode */ } };
  let asked = 0;
  async function tryOn(name, quiet) {
    const mine = ++asked;
    tryErr('');
    $('tryBtn').disabled = true;
    const r = await C.api('/api/skin?name=' + encodeURIComponent(name)).catch(() => ({ status: 0, data: {} }));
    const drawn = r.ok && mine === asked && await stage.player(r.data).then(() => true, () => false);
    if (mine !== asked) return;
    $('tryBtn').disabled = false;
    if (drawn) {
      $('player').value = r.data.name;
      return remember(r.data.name);
    }
    if (quiet) return;
    const why = r.data && r.data.error;
    tryErr(C.t({ no_player: 'try_no_player', bad_name: 'try_no_player', no_skin: 'try_no_skin', slow_down: 'slow_down' }[why] || 'try_failed'));
  }
  $('tryForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('player').value.trim();
    if (name) return tryOn(name);
    // An empty name takes the skin off again.
    asked++;
    $('tryBtn').disabled = false;
    stage.player(null);
    remember('');
    tryErr('');
  });

  async function load() {
    const r = await C.api('/api/catalog').catch(() => ({ ok: false }));
    if (!r.ok) { if (!cat) showErr(C.t('error')); return; }
    const first = !cat;
    cat = r.data;
    C.cart.keep(cat.products);
    if (first) {
      const q = new URLSearchParams(location.search);
      const byKey = (k) => cat.products.find((p) => p.key === k);
      const wanted = byKey(q.get('cape'));
      if (wanted && !C.cart.has(wanted.id)) add(wanted);
      const inCart = C.cart.ids().map(productOf).filter(Boolean).pop();
      looking = (wanted || byKey(q.get('view')) || inCart || cat.products.find((p) => p.stock) || cat.products[0] || {}).id;
      // Out of the address, so a refresh doesn't put back a cape that was taken out of the cart.
      if (wanted) history.replaceState(null, '', '/checkout?view=' + encodeURIComponent(wanted.key));
      coin = cat.coins.length ? cat.coins[0].id : null;
      $('emailBlock').classList.toggle('hidden', !cat.emailDelivery);
      $('sub').textContent = cat.emailDelivery ? $('sub').dataset.email : $('sub').dataset.plain;
      renderCoins();
      C.cart.watch(render);
      let name = '';
      try { name = localStorage.getItem(PLAYER) || ''; } catch (e) { /* private mode */ }
      if (stage && name) tryOn(name, true);
    } else if (!cat.coins.some((c) => c.id === coin)) {
      coin = cat.coins.length ? cat.coins[0].id : null; // cards were switched off while the page was open
      renderCoins();
    }
    render();
  }

  stage = C.view3d($('stage'), { idle: true, zoom: 0.96 });
  for (const id of ['stageHint', 'tryForm']) $(id).classList.toggle('hidden', !stage);
  $('viewAdd').addEventListener('click', () => add(productOf(looking)));
  $('payBtn').addEventListener('click', pay);

  C.loadCopy().then(() => {
    load();
    setInterval(load, 20000);
  });
})();
