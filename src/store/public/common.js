// Shared helpers for the store pages. Order links and codes only ever go to our own API.
(function () {
  const C = { copy: {} };
  const ICONS = {
    'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    'message-circle': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    cart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    rotate: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  };
  C.icon = (name) => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'i');
    // Fixed markup from the table above, never user data.
    svg.innerHTML = ICONS[name] || '';
    return svg;
  };
  C.icons = (root) => (root || document).querySelectorAll('i[data-icon]').forEach((i) => {
    const s = C.icon(i.dataset.icon);
    if (i.className) s.setAttribute('class', 'i ' + i.className);
    i.replaceWith(s);
  });

  C.money = (cents) => '$' + (cents / 100).toFixed(2);
  C.t = (key, vars) => String(C.copy[key] || '').replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] != null ? vars[k] : all));
  C.api = async (path, opts) => {
    const res = await fetch(path, Object.assign({ cache: 'no-store' }, opts || {}));
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    return { status: res.status, ok: res.ok, data };
  };
  C.loadCopy = async () => { C.copy = (await C.api('/api/copy')).data || {}; };
  C.$ = (id) => document.getElementById(id);
  C.el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  /** Draws a cape's 10x16 front from rows of hex colours onto a canvas. */
  C.drawCape = (canvas, rows) => {
    canvas.width = 10;
    canvas.height = 16;
    const ctx = canvas.getContext('2d');
    if (!rows) {
      ctx.fillStyle = '#33BFFF';
      ctx.fillRect(0, 0, 10, 16);
      return;
    }
    rows.forEach((row, y) => {
      for (let x = 0; x < 10; x++) {
        ctx.fillStyle = '#' + row.slice(x * 6, x * 6 + 6);
        ctx.fillRect(x, y, 1, 1);
      }
    });
  };
  C.cape = (rows, cls) => {
    const c = C.el('canvas', cls || '');
    C.drawCape(c, rows);
    return c;
  };

  /** One vouch: who, when, what they bought and what they wrote. */
  C.vouchCard = (v) => {
    const card = C.el('div', 'vouch rounded-xl p-4');
    const top = C.el('div', 'flex items-center gap-2.5 mb-3');
    top.appendChild(C.el('div', 'ini w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 of', [...v.name][0].toUpperCase()));
    top.appendChild(C.el('span', 'text-xs font-bold text-white truncate of', v.name));
    top.appendChild(C.el('span', 'text-[11px] w30 ml-auto shrink-0 pj', new Date(v.at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })));
    card.appendChild(top);
    card.appendChild(C.el('p', 'say text-sm leading-relaxed w60 pj', v.comment));
    if (v.item) card.appendChild(C.el('p', 'text-[11px] mt-2 w30 pj', v.item));
    return card;
  };

  // Orders opened on this device, so "My orders" can find them again. Only kept in this browser.
  const KEY = 'capeify.orders';
  C.savedOrders = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } };
  C.saveOrder = (o) => {
    const list = C.savedOrders().filter((x) => x.token !== o.token);
    list.unshift(o);
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20))); } catch (e) { /* private mode */ }
  };

  // The cart: { product id: how many }. Only kept in this browser. Prices and stock always come fresh from the shop.
  const CART = 'capeify.cart';
  const isCount = (n) => Number.isInteger(n) && n > 0;
  function readCart() {
    try {
      const got = JSON.parse(localStorage.getItem(CART) || '{}');
      return Object.fromEntries(Object.entries(got || {}).filter(([id, n]) => /^\d+$/.test(id) && isCount(n)));
    } catch (e) { return {}; }
  }
  let cart = readCart();
  const cartWatchers = [];
  const cartChanged = () => cartWatchers.forEach((f) => f());
  C.cart = {
    has: (id) => cart[id] || 0,
    ids: () => Object.keys(cart).map(Number),
    count: () => Object.values(cart).reduce((a, n) => a + n, 0),
    set(id, n) {
      if (isCount(n)) cart[id] = n; else delete cart[id];
      try { localStorage.setItem(CART, JSON.stringify(cart)); } catch (e) { /* private mode: the cart lasts as long as the page */ }
      cartChanged();
    },
    clear() { cart = {}; try { localStorage.removeItem(CART); } catch (e) { /* private mode */ } cartChanged(); },
    /** Takes out capes the shop no longer sells. */
    keep(products) { C.cart.ids().filter((id) => !products.some((p) => p.id === id)).forEach((id) => C.cart.set(id, 0)); },
    /** Puts one more in, if there is stock for it and room in the order. Returns whether it did. */
    add(p, max) {
      if (C.cart.has(p.id) >= p.stock || C.cart.count() >= max) return false;
      C.cart.set(p.id, C.cart.has(p.id) + 1);
      return true;
    },
    watch(f) { cartWatchers.push(f); f(); },
  };
  window.addEventListener('storage', (e) => { if (e.key === CART) { cart = readCart(); cartChanged(); } });
  C.cart.watch(() => document.querySelectorAll('[data-cart-count]').forEach((b) => {
    b.textContent = String(C.cart.count());
    b.classList.toggle('hidden', !C.cart.count());
  }));

  C.copyText = async (text, btn) => {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        const old = btn.textContent;
        btn.textContent = C.t('copied');
        setTimeout(() => { btn.textContent = old; }, 1500);
      }
    } catch (e) { /* clipboard blocked */ }
  };

  // Nav goes solid once you scroll, like the old site.
  const nav = document.querySelector('.nav');
  if (nav && !nav.classList.contains('solid')) {
    const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 20);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
  C.icons();
  window.Capeify = C;
})();
