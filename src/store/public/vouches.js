// Every vouch, newest first, a page at a time.
(function () {
  const C = window.Capeify;
  const $ = C.$;

  function link(a, page, pages) {
    const there = page >= 1 && page <= pages;
    if (there) a.href = '/vouches?page=' + page;
    a.classList.toggle('gone', !there);
  }

  C.loadCopy().then(async () => {
    const want = new URLSearchParams(location.search).get('page') || '1';
    const r = await C.api('/api/vouches?page=' + encodeURIComponent(want));
    if (!r.ok) {
      $('note').textContent = C.t('error');
      return;
    }
    const v = r.data;
    $('note').textContent = C.t('vouches_none');
    $('note').classList.toggle('hidden', v.count > 0);
    if (v.count) $('count').textContent = String(v.count);
    for (const one of v.vouches) $('vouchList').appendChild(C.vouchCard(one));
    $('pager').classList.toggle('hidden', v.pages < 2);
    $('pager').classList.toggle('flex', v.pages > 1);
    $('pageNo').textContent = C.t('vouches_page', { page: v.page, pages: v.pages });
    link($('newer'), v.page - 1, v.pages);
    link($('older'), v.page + 1, v.pages);
  });
})();
