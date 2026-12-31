// Client script for capeify.com/topup#<token>
// The one-time session token lives in the URL fragment (#) and is sent in x-topup-token, never in query strings.
(function () {
  const $ = (id) => document.getElementById(id);
  const token = location.hash.replace(/^#/, '').trim();
  let session = null;
  let pickedVal = null;
  let topupRef = null;
  let pollTimer = null;

  const showErr = (msg) => {
    $('errBox').textContent = msg;
    $('errBox').classList.toggle('hidden', !msg);
  };
  const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
  const curSym = (c) => (c === 'GBP' ? '£' : c === 'EUR' ? '€' : '$');

  async function api(path, method = 'GET', body = null) {
    const headers = { 'x-topup-token': token };
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return data;
  }

  function renderPreview() {
    if (!session || !pickedVal) return;
    const minor = pickedVal * 100;
    const cents = Math.floor((minor * session.rateMicros) / 1000000);
    const rate = (session.rateMicros / 1000000).toFixed(4);
    $('ratePreview').innerHTML = `<strong>${curSym(session.card.currency)}${pickedVal}</strong> at today's rate (${rate}) = <strong>${usd(cents)} Capeify Credit</strong><br><span style="font-size:12px;color:#98a0c0;">A person checks and redeems this card, so credit is not instant.</span>`;
  }

  function renderValues() {
    const box = $('valueBtns');
    box.innerHTML = '';
    for (const v of session.card.allowedValues) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${curSym(session.card.currency)}${v}`;
      b.style.cssText = 'padding:9px 14px;border-radius:8px;border:1px solid #3c4364;background:#1c2033;color:#fff;font-weight:600;cursor:pointer;';
      b.onclick = () => {
        pickedVal = v;
        for (const el of box.children) el.style.borderColor = '#3c4364';
        b.style.borderColor = '#6A2BFF';
        renderPreview();
      };
      box.appendChild(b);
    }
  }

  function showStatus(st) {
    $('formSection').classList.add('hidden');
    $('statusSection').classList.remove('hidden');
    $('refCode').textContent = st.ref;
    const labels = {
      received: 'Received — waiting in queue',
      checking: 'Being checked',
      claimed: 'Being checked by an owner',
      credited: 'Credited!',
      rejected: 'Rejected',
      cancelled: 'Cancelled',
    };
    $('statusBadge').textContent = labels[st.status] || st.status;
    $('statusDetail').textContent = st.status === 'credited'
      ? `${usd(st.creditCents)} Capeify Credit has been added to your wallet.`
      : st.status === 'rejected'
        ? `Reason: ${st.rejectReason || 'invalid or already used'}. Check your Discord DMs for a Get help button.`
        : st.status === 'cancelled'
          ? 'This top-up was cancelled and your code was deleted.'
          : `Expected credit: ${usd(st.creditCents)} (ends …${st.last4}). You can close this page — we'll DM you in Discord when it's done.`;
    $('cancelBtn').classList.toggle('hidden', st.status !== 'received');
    if (['credited', 'rejected', 'cancelled'].includes(st.status) && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function pollStatus() {
    if (!topupRef) return;
    try {
      const st = await api(`/api/topup/status?ref=${encodeURIComponent(topupRef)}`);
      showStatus(st);
    } catch {}
  }

  $('submitBtn').onclick = async () => {
    showErr('');
    if (!pickedVal) return showErr('Pick a card value first.');
    const rawCode = $('codeInput').value.trim();
    if (!rawCode) return showErr('Paste your gift card code.');
    if (!$('acceptBox').checked) return showErr('Tick the confirmation box first.');
    $('submitBtn').disabled = true;
    try {
      const res = await api('/api/topup/submit', 'POST', { claimedMajor: pickedVal, rawCode, accepted: true });
      $('codeInput').value = '';
      topupRef = res.ref;
      showStatus(res);
      pollTimer = setInterval(pollStatus, 8000);
    } catch (e) {
      showErr(e.message);
      $('submitBtn').disabled = false;
    }
  };

  $('cancelBtn').onclick = async () => {
    if (!topupRef) return;
    showErr('');
    try {
      const res = await api('/api/topup/cancel', 'POST', { ref: topupRef });
      showStatus(res);
    } catch (e) {
      showErr(e.message);
    }
  };

  async function init() {
    if (!token) {
      $('subtitle').textContent = 'Missing top-up link token. Open a fresh link from Discord.';
      return;
    }
    try {
      session = await api('/api/topup/session');
      $('title').textContent = `${session.card.name} Top-Up`;
      $('subtitle').textContent = 'Private one-time top-up session tied to your Discord account.';
      $('scamBox').textContent = session.scamWarning;
      $('guideText').textContent = session.card.guideText || '';
      $('whereToBuy').textContent = session.card.whereToBuy || '';
      if (session.existingTopup) {
        topupRef = session.existingTopup.ref;
        showStatus(session.existingTopup);
        pollTimer = setInterval(pollStatus, 8000);
      } else {
        renderValues();
        $('formSection').classList.remove('hidden');
      }
    } catch (e) {
      $('subtitle').textContent = 'This top-up link is invalid or has expired.';
      showErr(e.message);
    }
  }
  init();
})();
