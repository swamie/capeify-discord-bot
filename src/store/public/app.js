// Home page: hero carousel, cape cards, creators, vouches. Prices and stock come live from the shared shelf.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  let cat = null;
  let heroList = [];
  let heroAt = 0;
  let heroShown = null; // the one on screen, which trails heroAt while it fades
  let heroTimer = null;

  let heroView = null;
  let gridShown = '';
  let gridViews = [];

  /** ?cape= puts the cape in the cart, ?view= only opens it. */
  const buyUrl = (p) => '/checkout?cape=' + encodeURIComponent(p.key);
  const viewUrl = (p) => '/checkout?view=' + encodeURIComponent(p.key);

  /** Says on the button itself whether the cape went in. */
  function addToCart(p, btn) {
    const ok = C.cart.add(p, cat.maxQuantity);
    btn.textContent = C.t(ok ? 'added' : C.cart.has(p.id) >= p.stock ? 'cart_all' : 'cart_full', { max: cat.maxQuantity });
    clearTimeout(btn.back);
    btn.back = setTimeout(() => { btn.textContent = C.t('add_to_cart'); }, 1500);
  }

  /** "Purple Heart Cape" shows as Purple Heart / Cape, like the old site. */
  function splitName(name) {
    const m = /^(.*\S)\s+cape$/i.exec(name);
    return m ? [m[1], 'Cape'] : [name, ''];
  }

  function showHero(i, animate) {
    if (!heroList.length) return;
    heroAt = (i + heroList.length) % heroList.length;
    const p = heroList[heroAt];
    const apply = () => {
      heroShown = p;
      const [main, tail] = splitName(p.name);
      $('heroName').textContent = main;
      $('heroTail').textContent = '';
      if (tail) {
        $('heroTail').appendChild(document.createElement('br'));
        $('heroTail').appendChild(document.createTextNode(tail));
      }
      $('heroPrice').textContent = p.stock ? C.money(p.minPrice) : C.t('hero_out');
      const st = $('heroStock');
      st.textContent = p.stock ? C.t('hero_in_stock', { stock: p.stock }) : C.t('hero_out');
      st.classList.toggle('out', !p.stock);
      const buy = $('heroBuy');
      buy.href = p.stock ? buyUrl(p) : viewUrl(p);
      buy.classList.toggle('off', !p.stock);
      $('heroAdd').classList.toggle('hidden', !p.stock);
      const box = $('heroCape');
      if (heroView) heroView.cape(p);
      else { box.textContent = ''; box.appendChild(C.cape(p.texture)); }
      $('heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('on', k === heroAt));
      $('heroText').classList.remove('out');
      box.classList.remove('out');
    };
    if (!animate) return apply();
    $('heroText').classList.add('out');
    $('heroCape').classList.add('out');
    setTimeout(() => { if (heroView) heroView.reset(); apply(); }, 350);
  }

  function renderHero() {
    const inStock = cat.products.filter((p) => p.stock);
    const next = (inStock.length ? inStock : cat.products).slice(0, 3);
    const same = next.map((p) => p.id).join() === heroList.map((p) => p.id).join();
    heroList = next;
    if (!heroView) heroView = C.view3d($('heroCape'), { idle: true });
    $('heroHint').classList.toggle('hidden', !heroView);
    const dots = $('heroDots');
    if (!same) {
      dots.textContent = '';
      heroList.forEach((p, k) => {
        const b = C.el('button', 'dot rounded-full transition-all duration-500');
        b.setAttribute('aria-label', p.name);
        b.addEventListener('click', () => { showHero(k, true); restartTimer(); });
        dots.appendChild(b);
      });
      heroAt = 0;
    }
    dots.classList.toggle('hidden', heroList.length < 2);
    showHero(heroAt, false);
    if (!same) restartTimer();
  }

  function restartTimer() {
    clearInterval(heroTimer);
    if (heroList.length > 1) heroTimer = setInterval(() => { if (!(heroView && heroView.busy())) showHero(heroAt + 1, true); }, 6000);
  }

  function renderGrid() {
    // Only drawn again when something changed, so a cape someone is turning isn't swapped out under their mouse.
    const now = JSON.stringify(cat.products.map((p) => [p.id, p.name, p.stock > 0, p.minPrice]));
    if (now === gridShown) return;
    gridShown = now;
    gridViews.forEach((v) => v.remove());
    gridViews = [];
    const grid = $('grid');
    grid.textContent = '';
    for (const p of cat.products) {
      const card = C.el('div', 'cape-card rounded-2xl p-4 flex flex-col items-center text-center' + (p.stock ? '' : ' out'));
      const look = C.el('a', 'look flex-1 flex flex-col items-center w-full');
      look.href = viewUrl(p);
      look.draggable = false;
      const art = C.el('div', 'art');
      look.appendChild(art);
      look.appendChild(C.el('h3', 'name text-sm font-bold text-white mb-1.5 leading-tight of', p.name));
      look.appendChild(C.el('span', 'text-xl font-black mb-3 blue of', p.stock ? C.money(p.minPrice) : C.t('sold_out')));
      card.appendChild(look);
      const view = C.view3d(art, { hover: card, label: p.name });
      if (view) { view.cape(p); gridViews.push(view); } else art.appendChild(C.cape(p.texture));
      if (p.stock) {
        const buy = C.el('a', 'buy w-full py-2.5 rounded-xl text-xs font-semibold text-center transition-all of', C.t('buy_now'));
        buy.href = buyUrl(p);
        const add = C.el('button', 'add w-full py-2.5 mt-2 rounded-xl text-xs font-semibold text-center transition-all of', C.t('add_to_cart'));
        add.type = 'button';
        add.addEventListener('click', () => addToCart(cat.products.find((x) => x.id === p.id) || p, add));
        card.append(buy, add);
      }
      grid.appendChild(card);
    }
  }

  function renderCreators() {
    const box = $('creators');
    box.textContent = '';
    if (!cat.creators.length) return $('creatorsWrap').classList.add('hidden');
    for (const c of cat.creators) {
      const a = C.el('a', 'flex flex-col items-center text-center group');
      a.href = c.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const av = C.el('div', 'avatar w-20 h-20 rounded-full overflow-hidden mb-3 flex items-center justify-center transition-all duration-300');
      if (c.image) {
        const img = C.el('img', 'w-full h-full object-cover');
        img.src = c.image;
        img.alt = c.name;
        av.appendChild(img);
      } else {
        av.appendChild(C.el('span', 'font-black blue of', [...c.name][0].toUpperCase()));
      }
      a.appendChild(av);
      a.appendChild(C.el('p', 'text-sm font-bold text-white mb-0.5 of', c.name));
      if (c.subs) a.appendChild(C.el('p', 'text-xs w35 pj', C.t('creators_subs', { subs: c.subs })));
      box.appendChild(a);
    }
  }

  function renderVouches() {
    $('vouches').classList.toggle('hidden', !cat.vouches.count);
    const box = $('vouchList');
    box.textContent = '';
    for (const v of cat.vouches.latest) box.appendChild(C.vouchCard(v));
  }

  function renderOrders() {
    const list = C.savedOrders();
    if (!list.length) return;
    $('orders').classList.remove('hidden');
    $('navOrders').classList.remove('hidden');
    const box = $('orderList');
    box.textContent = '';
    for (const o of list.slice(0, 5)) {
      const a = C.el('a', 'order-link rounded-xl px-4 py-3 flex items-center gap-4 text-sm');
      a.href = '/order#' + o.token;
      a.appendChild(C.el('strong', 'text-white of', '#' + o.ref));
      a.appendChild(C.el('span', 'w60 pj flex-1 truncate', o.qty + ' x ' + o.product));
      a.appendChild(C.el('span', 'w30 pj text-xs', new Date(o.at).toLocaleDateString()));
      box.appendChild(a);
    }
  }

  async function load() {
    const r = await C.api('/api/catalog');
    if (!r.ok) return;
    const first = !cat;
    cat = r.data;
    C.cart.keep(cat.products);
    $('paused').classList.toggle('hidden', !cat.paused);
    renderHero();
    renderGrid();
    if (first) {
      if (location.hash === '#orders') $('orders').scrollIntoView();
      renderCreators();
      renderVouches();
    }
  }

  $('heroAdd').addEventListener('click', (e) => heroShown && addToCart(cat.products.find((p) => p.id === heroShown.id) || heroShown, e.currentTarget));
  C.loadCopy().then(() => {
    renderOrders();
    load();
    setInterval(load, 20000); // stock and prices stay live, same as the Discord panel
  });
})();
