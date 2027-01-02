// Private order page, the web version of the Discord order ticket: payment, live status, codes, vouch and Get staff.
(function () {
  const C = window.Capeify;
  const $ = C.$;
  const token = (location.hash || '').slice(1);
  let view = null;
  let poll = null;
  let every = 0;
  let codesShown = '';
  let cancelArmed = false;
  let helpOpen = false;
  const ENDED = ['delivered', 'expired', 'cancelled'];
  const STEP = { preparing: 1, waiting: 1, partial: 2, confirming: 2, held: 2, delivered: 3 };

  function setState(title, body, spinning) {
    $('stateTitle').textContent = title;
    $('stateBody').textContent = body || '';
    $('spin').classList.toggle('hidden', !spinning);
  }

  /** Never stops: a late payment can still deliver an order that ended, and staff can replace a code that went out. */
  function pollEvery(ms) {
    if (ms === every) return;
    clearInterval(poll);
    every = ms;
    poll = ms ? setInterval(refresh, ms) : null;
  }

  function tick() {
    if (!view || !(view.address || view.payUrl)) return;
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
    const sum = $('sumItems');
    sum.textContent = '';
    for (const i of v.items) {
      const li = C.el('li', 'line');
      const thumb = C.el('div', 'thumb rounded-lg flex-shrink-0 flex items-center justify-center');
      thumb.appendChild(C.cape(i.texture));
      const words = C.el('div', 'flex-1 min-w-0');
      words.appendChild(C.el('p', 'text-sm font-bold text-white of', i.product));
      words.appendChild(C.el('p', 'text-xs mt-0.5 w30 pj', C.t('order_summary_qty', { qty: i.quantity }) || ('x ' + i.quantity)));
      li.appendChild(thumb);
      li.appendChild(words);
      sum.appendChild(li);
    }
    $('sumCoin').textContent = !v.coin ? '' : v.coin.id === 'card' ? v.coin.label : v.coin.name + ' (' + v.coin.label + ')';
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
    const say = (key) => C.t(key, { amount: v.amount, missing: v.missing, coin: v.coin && v.coin.label, confirmations, ref: v.ref });
    const why = 'state_' + (v.reason || v.state);
    setState(say(why) || say('state_' + v.state), say(why + '_body') || say('state_' + v.state + '_body'), ['preparing', 'confirming'].includes(v.state));

    // Once the whole payment is seen there is nothing left to send, so the address goes away.
    const card = v.coin && v.coin.id === 'card';
    const paying = !card && (v.state === 'waiting' || v.state === 'partial');
    $('cardPay').classList.toggle('hidden', !v.payUrl);
    if (v.payUrl) { $('cardBtn').href = v.payUrl; $('cardAmount').textContent = C.money(v.totalCents); }
    $('pay').classList.toggle('hidden', !paying);
    $('pay').classList.toggle('flex', paying);
    // Part paid: the QR and the notes are for sending the whole amount at once, which would pay for the order twice.
    const whole = v.state === 'waiting';
    ['payNote', 'qr', 'qrNote'].forEach((id) => $(id).classList.toggle('hidden', !whole));
    $('amountRow').classList.toggle('hidden', !whole && !v.missing);
    $('amountLbl').textContent = C.t(whole ? 'amount_label' : 'missing_label');
    $('facts').classList.toggle('hidden', !v.address && !v.payUrl);
    $('netFacts').classList.toggle('hidden', !v.address);
    $('payNote').textContent = C.t(card ? 'pay_note_card' : 'pay_note');
    if (v.payUrl) tick();
    if (v.address) {
      if (v.qr && $('qr').src !== v.qr) $('qr').src = v.qr;
      $('amount').textContent = (v.missing || v.amount) + ' ' + v.coin.label;
      $('address').textContent = v.address;
      $('network').textContent = v.coin.network;
      $('confirmations').textContent = confirmations;
      tick();
    }

    const list = $('codes');
    const refunded = v.reason === 'refund'; // nothing on the order works any more, and the text above says so
    list.classList.toggle('hidden', !v.codes || refunded);
    list.classList.toggle('flex', Boolean(v.codes) && !refunded);
    if (v.codes && JSON.stringify(v.codes) !== codesShown) {
      codesShown = JSON.stringify(v.codes);
      list.textContent = '';
      v.codes.forEach((c, i) => {
        const li = C.el('li', 'code-row rounded-xl px-4 py-3 flex items-center gap-4' + (c.code ? '' : ' replaced'));
        li.appendChild(C.el('span', 'text-sm font-black green of', String(i + 1)));
        if (!c.code) {
          li.appendChild(C.el('span', 'text-sm ' + (c.refund ? 'w60' : 'w40') + ' pj', (c.cape ? c.cape + ': ' : '') + C.t(c.refund ? 'code_refund' : 'code_replaced', { ref: v.ref })));
        } else {
          if (c.cape) li.appendChild(C.el('span', 'code-cape text-xs w60 pj', c.cape));
          li.appendChild(C.el('code', 'flex-1 text-base font-bold text-white', c.code));
          const b = C.el('button', 'copy-btn shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold of', C.t('copy'));
          b.addEventListener('click', () => C.copyText(c.code, b));
          li.appendChild(b);
        }
        list.appendChild(li);
      });
    }
    $('saveCodes').classList.toggle('hidden', !(v.codes || []).some((c) => c.code));
    $('vouchBox').classList.toggle('hidden', !v.canVouch || refunded);
    $('vouched').classList.toggle('hidden', !v.vouched);
    $('helpBtn').classList.toggle('hidden', v.problemSent || helpOpen);
    $('helpBox').classList.toggle('hidden', v.problemSent || !helpOpen);
    $('helpSent').classList.toggle('hidden', !v.problemSent);
    $('helpSentBody').textContent = C.t('staff_sent_body', { ref: v.ref });
    $('cancelBtn').classList.toggle('hidden', !v.canCancel);
    pollEvery(ENDED.includes(v.state) ? 30000 : 5000);
  }

  async function refresh() {
    const r = await C.api('/api/order', { headers: { 'x-order-token': token } });
    if (r.status === 404) {
      pollEvery(0);
      setState(C.t('state_missing'), C.t('state_missing_body'));
      return;
    }
    if (r.ok) render(r.data);
  }

  $('saveCodes').addEventListener('click', () => {
    const lines = ['Capeify ' + C.t('order_title', { ref: view.ref }), view.quantity + ' x ' + view.product, '', ...view.codes.filter((c) => c.code).map((c) => (c.cape ? c.cape + ': ' : '') + c.code), '', C.t('order_save') + ': ' + location.href, ''];
    const a = C.el('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/plain' }));
    a.download = 'capeify-order-' + view.ref + '.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('copyLink').addEventListener('click', (e) => C.copyText(location.href, e.currentTarget));
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
    if (view) C.copyText(b.dataset.copy === 'amount' ? view.missing || view.amount : view.address, b);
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
  function box(formId, inputId, btnId, errId, path, field, sent) {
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
      if (r.status === 409 && r.data && r.data.error === 'late') return showErr(C.t('report_late'));
      if (r.ok || r.status === 409) {
        $(inputId).value = '';
        if (sent) sent();
        return refresh();
      }
      if (r.data && r.data.error === 'too_many_messages') return showErr(C.t('staff_full', { ref: view.ref }));
      showErr(C.t(r.status === 429 ? 'slow_down' : 'box_failed'));
    });
  }
  box('vouchBox', 'vouchText', 'vouchBtn', 'vouchErr', '/api/order/vouch', 'comment');
  box('helpBox', 'helpText', 'helpSend', 'helpErr', '/api/order/problem', 'message', () => { helpOpen = false; });
  $('helpBtn').addEventListener('click', () => {
    helpOpen = true;
    render(view);
    $('helpText').focus();
  });

  C.loadCopy().then(async () => {
    if (!token && C.savedOrders().length) return location.replace('/#orders');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return setState(C.t('state_missing'), C.t('state_missing_body'));
    await refresh();
    if (view) C.saveOrder({ token, ref: view.ref, product: view.product, qty: view.quantity, at: view.createdAt });
    setInterval(tick, 1000);
  });
})();
