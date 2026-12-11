(function () {
  const C = window.Capeify;
  const $ = (id) => document.getElementById(id);
  const token = (location.hash || '').slice(1);
  let view = null;
  let timer = null;
  let poll = null;
  let cancelArmed = false;
  const DONE = ['delivered', 'expired', 'cancelled'];
  const STEP = { preparing: 1, waiting: 1, partial: 2, confirming: 2, held: 2, delivered: 3 };

  function setState(title, body) {
    $('stateTitle').textContent = title;
    $('stateBody').textContent = body || '';
  }

  function tick() {
    if (!view) return;
    if (view.timerStopped) {
      $('timerLbl').textContent = C.t('timer_stopped');
      $('timeLeft').textContent = '';
      $('timer').classList.add('stopped');
      return;
    }
    const ms = Math.max(0, view.expiresAt - Date.now());
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    $('timeLeft').textContent = m + ':' + String(s).padStart(2, '0');
    $('timer').classList.toggle('low', ms < 5 * 60000);
  }

  function render(v) {
    view = v;
    document.title = C.t('order_title', { ref: v.ref }) + ' · Capeify';
    $('title').textContent = C.t('order_title', { ref: v.ref });
    $('summary').textContent = C.t('order_summary', { qty: v.quantity, product: v.product }) + (v.coin ? ' · ' + v.coin.label : '');
    $('price').textContent = C.money(v.totalCents);
    C.drawCape($('cape'), v.texture);

    const step = STEP[v.state] || 0;
    const labels = [C.t('step_1'), C.t('step_2'), C.t('step_3')];
    document.querySelectorAll('#track li').forEach((li, i) => {
      li.textContent = labels[i];
      li.className = i + 1 < step || v.state === 'delivered' ? 'done' : i + 1 === step ? 'now' : '';
    });
    $('track').classList.toggle('hidden', !step);

    let body = C.t('state_' + v.state + '_body', { amount: v.amount, coin: v.coin && v.coin.label });
    if (v.state === 'cancelled' && v.reason) body = C.t('state_' + v.reason + '_body');
    setState(C.t('state_' + v.state), body);

    const paying = Boolean(v.address);
    $('pay').classList.toggle('hidden', !paying);
    if (paying) {
      if (v.qr) $('qr').src = v.qr;
      $('amount').textContent = v.amount + ' ' + v.coin.label;
      $('address').textContent = v.address;
      $('network').textContent = v.coin.network;
      tick();
    }

    const list = $('codes');
    list.classList.toggle('hidden', !v.codes);
    if (v.codes) {
      list.textContent = '';
      v.codes.forEach((c, i) => {
        const li = C.el('li', c.replaced ? 'replaced' : '');
        li.appendChild(C.el('span', 'n', String(i + 1)));
        if (c.replaced) {
          li.appendChild(C.el('span', 'muted', C.t('code_replaced')));
        } else {
          li.appendChild(C.el('code', null, c.code));
          const b = C.el('button', 'btn small', C.t('code_copy'));
          b.addEventListener('click', () => C.copyText(c.code, b));
          li.appendChild(b);
        }
        list.appendChild(li);
      });
    }
    $('cancelBtn').classList.toggle('hidden', !v.canCancel);
    if (DONE.includes(v.state)) stopPolling();
  }

  function stopPolling() {
    clearInterval(poll);
    poll = null;
  }

  async function refresh() {
    const r = await C.api('/api/order', { headers: { 'x-order-token': token } });
    if (r.status === 404) {
      stopPolling();
      setState(C.t('state_missing'), C.t('state_missing_body'));
      $('pay').classList.add('hidden');
      return;
    }
    if (r.ok) render(r.data);
  }

  $('copyLink').addEventListener('click', (e) => C.copyText(location.href, e.target));
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
    if (!view) return;
    C.copyText(b.dataset.copy === 'amount' ? view.amount : view.address, b);
  }));
  $('cancelBtn').addEventListener('click', async () => {
    const b = $('cancelBtn');
    if (!cancelArmed) {
      cancelArmed = true;
      b.textContent = C.t('cancel_confirm');
      setTimeout(() => { cancelArmed = false; b.textContent = C.t('cancel_order'); }, 4000);
      return;
    }
    b.disabled = true;
    await C.api('/api/order/cancel', { method: 'POST', headers: { 'content-type': 'application/json', 'x-order-token': token }, body: '{}' });
    b.disabled = false;
    refresh();
  });

  C.loadCopy().then(async () => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      setState(C.t('state_missing'), C.t('state_missing_body'));
      return;
    }
    await refresh();
    if (view) C.saveOrder({ token, ref: view.ref, product: view.product, qty: view.quantity, at: view.createdAt });
    if (view && !DONE.includes(view.state)) poll = setInterval(refresh, 5000);
    timer = setInterval(tick, 1000);
  });
})();
