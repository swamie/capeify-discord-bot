(function () {
  const C = window.Capeify;
  const $ = (id) => document.getElementById(id);
  let cat = null;
  let current = null;
  let coin = null;

  function totalFor(p, n) {
    return p.prices.slice(0, n).reduce((s, c) => s + c, 0);
  }

  function renderHero() {
    const box = $('heroCapes');
    box.textContent = '';
    const withTex = cat.products.filter((p) => p.texture);
    withTex.slice(0, 3).forEach((p, i) => {
      const c = C.el('canvas', 'cape hero-cape h' + i);
      c.width = 10; c.height = 16;
      C.drawCape(c, p.texture);
      box.appendChild(c);
    });
  }

  function renderGrid() {
    const grid = $('grid');
    grid.textContent = '';
    if (!cat.products.length) {
      grid.appendChild(C.el('p', 'muted', C.t('empty')));
      return;
    }
    const sorted = cat.products.slice().sort((a, b) => (b.stock > 0) - (a.stock > 0));
    for (const p of sorted) {
      const card = C.el('article', 'card' + (p.stock ? '' : ' out'));
      const art = C.el('div', 'card-art');
      const cv = C.el('canvas', 'cape');
      cv.width = 10; cv.height = 16;
      C.drawCape(cv, p.texture);
      art.appendChild(cv);
      card.appendChild(art);
      card.appendChild(C.el('h3', null, p.name));
      const meta = C.el('div', 'card-meta');
      meta.appendChild(C.el('strong', 'price', p.stock ? C.t('from', { price: C.money(p.minPrice) }) : C.t('sold_out')));
      if (p.stock) meta.appendChild(C.el('span', 'muted small', C.t('left', { stock: p.stock })));
      card.appendChild(meta);
      const b = C.el('button', 'btn primary wide', p.stock ? C.t('buy') : C.t('sold_out'));
      b.disabled = !p.stock;
      b.addEventListener('click', () => openBuy(p.id));
      card.appendChild(b);
      grid.appendChild(card);
    }
  }

  function renderOrders() {
    const list = C.savedOrders();
    if (!list.length) return;
    $('orders').classList.remove('hidden');
    $('navOrders').classList.remove('hidden');
    const box = $('orderList');
    box.textContent = '';
    for (const o of list) {
      const a = C.el('a', 'order-link');
      a.href = '/order#' + o.token;
      a.appendChild(C.el('strong', null, '#' + o.ref));
      a.appendChild(C.el('span', null, o.qty + ' x ' + o.product));
      a.appendChild(C.el('span', 'muted', new Date(o.at).toLocaleString()));
      box.appendChild(a);
    }
  }

  async function load() {
    const r = await C.api('/api/catalog');
    if (!r.ok) {
      $('grid').textContent = C.t('error');
      return;
    }
    cat = r.data;
    if (!coin && cat.coins.length) coin = cat.coins[0].id;
    renderHero();
    renderGrid();
    if (current) refreshBuy();
  }

  // ---------- buy dialog ----------
  function maxFor(p) {
    return Math.min(p.prices.length, cat.maxQuantity);
  }

  function refreshBuy() {
    const p = cat.products.find((x) => x.id === current);
    if (!p || !p.stock) {
      showErr(C.t('out_of_stock'));
      $('payBtn').disabled = true;
      return;
    }
    const q = $('qty');
    const max = maxFor(p);
    q.max = String(max);
    let n = Math.max(1, Math.min(max, parseInt(q.value, 10) || 1));
    q.value = String(n);
    $('buyStock').textContent = C.t('left', { stock: p.stock });
    $('total').textContent = C.money(totalFor(p, n));
    const flat = p.prices.slice(0, n).every((c) => c === p.prices[0]);
    $('eachNote').classList.toggle('hidden', flat);
    $('payBtn').disabled = false;
  }

  function renderCoins() {
    const box = $('coins');
    box.textContent = '';
    for (const c of cat.coins) {
      const b = C.el('button', 'coin' + (c.id === coin ? ' on' : ''), c.label);
      b.type = 'button';
      b.title = c.name;
      b.style.setProperty('--coin', c.color || '#33BFFF');
      b.addEventListener('click', () => { coin = c.id; renderCoins(); });
      box.appendChild(b);
    }
  }

  function showErr(msg) {
    const e = $('buyErr');
    e.textContent = msg || '';
    e.classList.toggle('hidden', !msg);
  }

  function openBuy(pid) {
    const p = cat.products.find((x) => x.id === pid);
    if (!p) return;
    current = pid;
    $('buyName').textContent = p.name;
    C.drawCape($('buyCape'), p.texture);
    $('qty').value = '1';
    showErr('');
    renderCoins();
    refreshBuy();
    $('buy').showModal();
  }

  async function pay() {
    const p = cat.products.find((x) => x.id === current);
    const n = parseInt($('qty').value, 10) || 1;
    const btn = $('payBtn');
    btn.disabled = true;
    showErr('');
    const expected = totalFor(p, n);
    const r = await C.api('/api/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: p.id, quantity: n, coin, expectedTotalCents: expected }),
    });
    if (r.status === 201) {
      C.saveOrder({ token: r.data.token, ref: r.data.ref, product: p.name, qty: n, at: Date.now() });
      location.href = '/order#' + r.data.token;
      return;
    }
    btn.disabled = false;
    const err = r.data && r.data.error;
    if (r.data && r.data.catalog) { cat.products = r.data.catalog; renderGrid(); refreshBuy(); }
    if (err === 'price_changed') showErr(C.t('price_changed', { total: C.money(r.data.totalCents) }));
    else if (err === 'out_of_stock') showErr(C.t('out_of_stock'));
    else if (err === 'too_many_open') showErr(C.t('too_many_open'));
    else if (err === 'slow_down') showErr(C.t('slow_down'));
    else if (err === 'busy') showErr(C.t('busy'));
    else showErr(C.t('error'));
  }

  $('qtyMinus').addEventListener('click', () => { $('qty').value = String((parseInt($('qty').value, 10) || 1) - 1); refreshBuy(); });
  $('qtyPlus').addEventListener('click', () => { $('qty').value = String((parseInt($('qty').value, 10) || 1) + 1); refreshBuy(); });
  $('qty').addEventListener('change', refreshBuy);
  $('payBtn').addEventListener('click', pay);
  $('buy').addEventListener('close', () => { current = null; });

  C.loadCopy().then(() => {
    renderOrders();
    load();
    setInterval(load, 20000); // stock and prices stay live, same as the Discord panel
  });
})();
