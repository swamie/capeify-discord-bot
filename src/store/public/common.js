// Shared helpers for the store pages. No codes or order links are ever sent anywhere but our own API.
(function () {
  const C = { copy: {} };
  C.money = (cents) => '$' + (cents / 100).toFixed(2);
  C.t = (key, vars) => String(C.copy[key] || '').replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] != null ? vars[k] : all));
  C.api = async (path, opts) => {
    const res = await fetch(path, Object.assign({ cache: 'no-store' }, opts || {}));
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    return { status: res.status, ok: res.ok, data };
  };
  C.loadCopy = async () => {
    const r = await C.api('/api/copy');
    C.copy = r.data || {};
  };
  /** Draws a 10x16 cape front from rows of hex colours. */
  C.drawCape = (canvas, rows) => {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 10, 16);
    if (!rows) {
      ctx.fillStyle = '#33BFFF';
      ctx.fillRect(1, 1, 8, 14);
      return;
    }
    rows.forEach((row, y) => {
      for (let x = 0; x < 10; x++) {
        ctx.fillStyle = '#' + row.slice(x * 6, x * 6 + 6);
        ctx.fillRect(x, y, 1, 1);
      }
    });
  };
  C.el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  // Orders opened on this device, so "My orders" can find them again. Only kept in this browser.
  const KEY = 'capeify.orders';
  C.savedOrders = () => {
    try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; }
  };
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
  window.Capeify = C;
})();
