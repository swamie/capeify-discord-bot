// Checkout: pick a cape, quantity and coin. The server reserves the cheapest codes from the shared shelf.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  let cat = null;
  let current = null;
  let coin = null;
  let busy = false;

  const product = () => cat && cat.products.find((p) => p.id === current);
  const maxFor = (p) => Math.min(p.prices.length, cat.maxQuantity);
  const subFor = (p, n) => p.prices.slice(0, n).reduce((s, c) => s + c, 0);
  const feeFor = (sub) => (!sub || !cat.fee ? 0 : Math.max(Math.round((sub * (cat.fee.percent || 0)) / 100), cat.fee.minCents || 0));
  const totalFor = (p, n) => subFor(p, n) + feeFor(subFor(p, n));
  const qty = () => Math.max(1, parseInt($('qty').value, 10) || 1);

  function showErr(msg) {
    $('err').textContent = msg || '';
    $('err').classList.toggle('hidden', !msg);
  }

  function renderCapeList() {
    const list = $('capeList');
    list.textContent = '';
    for (const p of cat.products) {
      const b = C.el('button', 'flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm' + (p.id === current ? ' on' : ''));
      b.type = 'button';
      b.appendChild(C.cape(p.texture, 'mini-cape'));
      b.appendChild(C.el('span', 'flex-1 font-semibold text-white truncate of', p.name));
      b.appendChild(C.el('span', 'text-xs pj ' + (p.stock ? 'blue' : 'red'), p.stock ? C.money(p.minPrice) : C.t('sold_out')));
      b.addEventListener('click', () => {
        select(p.id);
        list.classList.add('hidden');
      });
      list.appendChild(b);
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
      b.addEventListener('click', () => { coin = c.id; renderCoins(); render(); });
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
    const p = product();
    if (!p) return;
    $('capeName').textContent = p.name;
    const mini = $('capeMini');
    mini.textContent = '';
    mini.appendChild(C.cape(p.texture, 'mini-cape'));
    const sum = $('sumCape');
    sum.textContent = '';
    sum.appendChild(C.cape(p.texture));
    $('sumName').textContent = p.name;

    const soldOut = !p.stock;
    $('qtyBox').classList.toggle('soldout', soldOut);
    $('qty').disabled = soldOut;
    if (soldOut) {
      showLimit('');
      $('qty').value = '0';
      $('qtyNote').textContent = C.t('sold_out');
      $('sumEach').textContent = C.t('sold_out');
      $('sumQty').textContent = '';
      $('sumSub').textContent = '-';
      $('sumTotal').textContent = '-';
      $('eachNote').classList.add('hidden');
      $('payBtn').disabled = true;
      $('payBtn').textContent = C.t('pay_button_sold_out');
      return;
    }
    const max = maxFor(p);
    const n = Math.min(max, qty());
    $('qty').value = String(n);
    $('qty').max = String(max);
    $('qtyNote').textContent = C.t('hero_in_stock', { stock: p.stock });
    const total = totalFor(p, n);
    $('sumEach').textContent = C.money(p.prices[0] || 0);
    $('sumQty').textContent = n > 1 ? 'x ' + n : C.t('summary_each');
    $('sumSub').textContent = C.money(subFor(p, n));
    $('sumFee').textContent = C.money(feeFor(subFor(p, n)));
    $('sumTotal').textContent = C.money(total);
    $('eachNote').classList.toggle('hidden', p.prices.slice(0, n).every((c) => c === p.prices[0]));
    const limits = limitNote(total);
    showLimit(limits);
    $('payBtn').disabled = busy || Boolean(limits);
    $('payBtn').textContent = C.t(coin === 'card' ? 'pay_button_card' : 'pay_button');
  }

  function select(id) {
    current = id;
    showErr('');
    $('qty').value = '1';
    const p = product();
    history.replaceState(null, '', '/checkout?cape=' + encodeURIComponent(p.key));
    renderCapeList();
    render();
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
    const p = product();
    if (!p || !p.stock || busy) return;
    showErr('');
    const mail = checkEmail();
    if (mail && mail.error) return showErr(mail.error);
    if (!$('terms').checked) return showErr(C.t('terms_needed'));
    if (!coin) return showErr(C.t('error'));
    const n = Math.min(maxFor(p), qty());
    $('qty').value = String(n);
    busy = true;
    $('payBtn').disabled = true;
    const r = await C.api('/api/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: p.id, quantity: n, coin, expectedTotalCents: totalFor(p, n), email: mail ? mail.email : undefined, acceptTerms: true }),
    });
    busy = false;
    if (r.status === 201) {
      C.saveOrder({ token: r.data.token, ref: r.data.ref, product: p.name, qty: n, at: Date.now() });
      location.href = '/order#' + r.data.token;
      return;
    }
    const err = r.data && r.data.error;
    if (r.data && r.data.catalog) cat.products = r.data.catalog;
    render();
    if (err === 'price_changed') showErr(C.t('price_changed', { total: C.money(r.data.totalCents) }));
    else if (err === 'out_of_stock') showErr(C.t('out_of_stock'));
    else if (err === 'too_many_open') showErr(C.t('too_many_open'));
    else if (err === 'too_many_unpaid') showErr(C.t('too_many_unpaid'));
    else if (err === 'slow_down') showErr(C.t('slow_down'));
    else if (err === 'busy') showErr(C.t('busy'));
    else if (err === 'card_limits') { load(); showErr(C.t('error')); }
    else if (err === 'bad_email') showErr(C.t('email_bad'));
    else showErr(C.t('error'));
  }

  async function load() {
    const r = await C.api('/api/catalog');
    if (!r.ok) return showErr(C.t('error'));
    const first = !cat;
    cat = r.data;
    if (first) {
      const want = new URLSearchParams(location.search).get('cape');
      const byKey = cat.products.find((p) => p.key === want);
      const firstIn = cat.products.find((p) => p.stock) || cat.products[0];
      current = (byKey || firstIn || {}).id;
      coin = cat.coins.length ? cat.coins[0].id : null;
      $('emailBlock').classList.toggle('hidden', !cat.emailDelivery);
      $('sub').textContent = cat.emailDelivery ? $('sub').dataset.email : $('sub').dataset.plain;
      renderCoins();
    } else if (!cat.coins.some((c) => c.id === coin)) {
      coin = cat.coins.length ? cat.coins[0].id : null; // cards were switched off while the page was open
      renderCoins();
    }
    renderCapeList();
    render();
  }

  $('capeBtn').addEventListener('click', (e) => { e.stopPropagation(); $('capeList').classList.toggle('hidden'); });
  document.addEventListener('click', (e) => { if (!$('capeList').contains(e.target)) $('capeList').classList.add('hidden'); });
  $('qtyMinus').addEventListener('click', () => { $('qty').value = String(qty() - 1); render(); });
  $('qtyPlus').addEventListener('click', () => { $('qty').value = String(qty() + 1); render(); });
  $('qty').addEventListener('change', render);
  $('payBtn').addEventListener('click', pay);

  C.loadCopy().then(() => {
    load();
    setInterval(load, 20000);
  });
})();
