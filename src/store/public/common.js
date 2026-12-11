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
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    star: '<path fill="currentColor" d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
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

  // Orders opened on this device, so "My orders" can find them again. Only kept in this browser.
  const KEY = 'capeify.orders';
  C.savedOrders = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } };
  C.saveOrder = (o) => {
    const list = C.savedOrders().filter((x) => x.token !== o.token);
    list.unshift(o);
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20))); } catch (e) { /* private mode */ }
  };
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
