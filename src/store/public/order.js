// Private order page, the web version of the Discord order ticket: payment, live status, codes, vouch and Get staff.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  const token = (location.hash || '').slice(1);
  let view = null;
  let poll = null;
  let clock = null;
  let cancelArmed = false;
  let helpOpen = false;
  const DONE = ['delivered', 'expired', 'cancelled'];
  const STEP = { preparing: 1, waiting: 1, partial: 2, confirming: 2, held: 2, delivered: 3 };

  function setState(title, body, spinning) {
    $('stateTitle').textContent = title;
    $('stateBody').textContent = body || '';
    $('spin').classList.toggle('hidden', !spinning);
  }

  function tick() {
    if (!view || !view.address) return;
    const t = $('timer');
    if (view.timerStopped) {
      $('timerLbl').textContent = C.t('timer_stopped');
      $('timeLeft').textContent = '';
      t.classList.add('stopped');
      return;
    }
    const ms = Math.max(0, view.expiresAt - Date.now());
    $('timeLeft').textContent = Math.floor(ms / 60000) + ':' + String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    t.classList.toggle('low', ms < 5 * 60000);
  }

  function render(v) {
    view = v;
    document.title = C.t('order_title', { ref: v.ref }) + ' | Capeify';
    $('title').textContent = C.t('order_title', { ref: v.ref });
    const sum = $('sumCape');
    sum.textContent = '';
    sum.appendChild(C.cape(v.texture));
    $('sumName').textContent = v.product;
    $('sumQty').textContent = C.t('order_summary_qty', { qty: v.quantity }) || ('x ' + v.quantity);
    $('sumCoin').textContent = v.coin ? v.coin.name + ' (' + v.coin.label + ')' : '';
    $('sumSub').textContent = C.money(v.subtotalCents);
    $('sumFee').textContent = C.money(v.feeCents);
    $('sumTotal').textContent = C.money(v.totalCents);
    if (v.email) {
      $('emailed').textContent = C.t('order_emailed', { email: v.email });
      $('emailed').classList.remove('hidden');
    }

    const step = STEP[v.state] || 0;
    const labels = [C.t('step_1'), C.t('step_2'), C.t('step_3')];
    document.querySelectorAll('#track li').forEach((li, i) => {
      li.textContent = labels[i];
      li.classList.toggle('done', i + 1 < step || v.state === 'delivered');
      li.classList.toggle('now', i + 1 === step && v.state !== 'delivered');
    });
    $('track').classList.toggle('hidden', !step);

    const confirmations = C.t(v.confirmations === 1 ? 'confirmations_one' : 'confirmations_many', { n: v.confirmations });
    let body = C.t('state_' + v.state + '_body', { amount: v.amount, coin: v.coin && v.coin.label, confirmations });
    if (v.state === 'cancelled' && v.reason) body = C.t('state_' + v.reason + '_body') || body;
    setState(C.t('state_' + v.state), body, ['preparing', 'confirming'].includes(v.state));

    // Once the whole payment is seen there is nothing left to send, so the address goes away.
    const paying = v.state === 'waiting' || v.state === 'partial';
    $('pay').classList.toggle('hidden', !paying);
    $('pay').classList.toggle('flex', paying);
    $('payNote').classList.toggle('hidden', !paying);
    $('facts').classList.toggle('hidden', !v.address);
    if (v.address) {
      if (v.qr && $('qr').src !== v.qr) $('qr').src = v.qr;
      $('amount').textContent = v.amount + ' ' + v.coin.label;
      $('address').textContent = v.address;
      $('network').textContent = v.coin.network;
      $('confirmations').textContent = confirmations;
      tick();
    }

    const list = $('codes');
    list.classList.toggle('hidden', !v.codes);
    list.classList.toggle('flex', Boolean(v.codes));
    if (v.codes) {
      list.textContent = '';
      v.codes.forEach((c, i) => {
        const li = C.el('li', 'code-row rounded-xl px-4 py-3 flex items-center gap-4' + (c.replaced ? ' replaced' : ''));
        li.appendChild(C.el('span', 'text-sm font-black green of', String(i + 1)));
        if (c.replaced) {
          li.appendChild(C.el('span', 'text-sm w40 pj', C.t('code_replaced')));
        } else {
          li.appendChild(C.el('code', 'flex-1 text-base font-bold text-white', c.code));
          const b = C.el('button', 'copy-btn shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold of', C.t('copy'));
          b.addEventListener('click', () => C.copyText(c.code, b));
          li.appendChild(b);
        }
        list.appendChild(li);
      });
    }
    $('vouchBox').classList.toggle('hidden', !v.canVouch);
    $('vouched').classList.toggle('hidden', !v.vouched);
    $('helpBtn').classList.toggle('hidden', v.problemSent || helpOpen);
    $('helpBox').classList.toggle('hidden', v.problemSent || !helpOpen);
    $('helpSent').classList.toggle('hidden', !v.problemSent);
    $('helpSentBody').textContent = C.t('staff_sent_body', { ref: v.ref });
    $('cancelBtn').classList.toggle('hidden', !v.canCancel);
    if (DONE.includes(v.state)) stop();
  }

  function stop() { clearInterval(poll); clearInterval(clock); poll = null; clock = null; }

  async function refresh() {
    const r = await C.api('/api/order', { headers: { 'x-order-token': token } });
    if (r.status === 404) {
      stop();
      setState(C.t('state_missing'), C.t('state_missing_body'));
      return;
    }
    if (r.ok) render(r.data);
  }

  $('copyLink').addEventListener('click', (e) => C.copyText(location.href, e.currentTarget));
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
    if (view) C.copyText(b.dataset.copy === 'amount' ? view.amount : view.address, b);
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

  /** Sends one of the two boxes to staff's Discord. The page then shows what the server says, so a second tab can't send it twice. */
  function box(formId, inputId, btnId, errId, path, field) {
    $(formId).addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $(inputId).value.trim();
      const showErr = (msg) => { $(errId).textContent = msg; $(errId).classList.toggle('hidden', !msg); };
      if (!text) return showErr(C.t('box_empty'));
      showErr('');
      $(btnId).disabled = true;
      const r = await C.api(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-order-token': token }, body: JSON.stringify({ [field]: text }) })
        .catch(() => ({ status: 0 }));
      $(btnId).disabled = false;
      if (r.ok || r.status === 409) return refresh();
      showErr(C.t(r.status === 429 ? 'slow_down' : 'box_failed'));
    });
  }
  box('vouchBox', 'vouchText', 'vouchBtn', 'vouchErr', '/api/order/vouch', 'comment');
  box('helpBox', 'helpText', 'helpSend', 'helpErr', '/api/order/problem', 'message');
  $('helpBtn').addEventListener('click', () => {
    helpOpen = true;
    render(view);
    $('helpText').focus();
  });

  C.loadCopy().then(async () => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return setState(C.t('state_missing'), C.t('state_missing_body'));
    await refresh();
    if (view) C.saveOrder({ token, ref: view.ref, product: view.product, qty: view.quantity, at: view.createdAt });
    if (view && !DONE.includes(view.state)) {
      poll = setInterval(refresh, 5000);
      clock = setInterval(tick, 1000);
    }
  });
})();
