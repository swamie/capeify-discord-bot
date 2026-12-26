// Home page: hero carousel, cape cards, creators, vouches. Prices and stock come live from the shared shelf.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  let cat = null;
  let heroList = [];
  let heroAt = 0;
  let heroTimer = null;

  const checkoutUrl = (p) => '/checkout?cape=' + encodeURIComponent(p.key);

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
      buy.href = checkoutUrl(p);
      buy.classList.toggle('off', !p.stock);
      const box = $('heroCape');
      box.textContent = '';
      box.appendChild(C.cape(p.texture));
      $('heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('on', k === heroAt));
      $('heroText').classList.remove('out');
      box.classList.remove('out');
    };
    if (!animate) return apply();
    $('heroText').classList.add('out');
    $('heroCape').classList.add('out');
    setTimeout(apply, 350);
  }

  function renderHero() {
    const inStock = cat.products.filter((p) => p.stock);
    const next = (inStock.length ? inStock : cat.products).slice(0, 3);
    const same = next.map((p) => p.id).join() === heroList.map((p) => p.id).join();
    heroList = next;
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
    if (heroList.length > 1) heroTimer = setInterval(() => showHero(heroAt + 1, true), 6000);
  }

  function renderGrid() {
    const grid = $('grid');
    grid.textContent = '';
    for (const p of cat.products) {
      const a = C.el('a', 'cape-card rounded-2xl p-4 flex flex-col items-center text-center group' + (p.stock ? '' : ' out'));
      a.href = checkoutUrl(p);
      const art = C.el('div', 'flex-1 flex items-center justify-center');
      art.appendChild(C.cape(p.texture));
      a.appendChild(art);
      a.appendChild(C.el('h3', 'name text-sm font-bold text-white mb-1.5 leading-tight of', p.name));
      a.appendChild(C.el('span', 'text-xl font-black mb-3 blue of', p.stock ? C.money(p.minPrice) : C.t('sold_out')));
      a.appendChild(C.el('span', 'buy w-full py-2.5 rounded-xl text-xs font-semibold text-center transition-all of', p.stock ? C.t('buy_now') : C.t('sold_out')));
      grid.appendChild(a);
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
    renderHero();
    renderGrid();
    if (first) {
      if (location.hash === '#orders') $('orders').scrollIntoView();
      renderCreators();
      renderVouches();
    }
  }

  C.loadCopy().then(() => {
    renderOrders();
    load();
    setInterval(load, 20000); // stock and prices stay live, same as the Discord panel
  });
})();
