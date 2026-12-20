(() => {
  'use strict';
  const box = document.getElementById('release-search');
  const input = document.getElementById('release-query');
  const clear = document.getElementById('release-clear');
  const status = document.getElementById('release-search-status');
  const actions = document.getElementById('release-search-actions');
  const preview = document.getElementById('release-preview-link');
  const older = document.getElementById('older-versions');
  const rows = [...document.querySelectorAll('main article.log-entry[id]')];
  if (!box || !input || !clear || !status || !older || !rows.length) return;

  const normalize = value => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const entries = rows.map(row => ({
    row, older: older.contains(row), text: normalize(row.textContent),
    version: normalize(row.querySelector('h2')?.textContent || '').replace(/^v/, ''),
  }));
  let filtering = false;
  let restoreOlder = false;
  let renderedInput = '';
  function filter() {
    renderedInput = input.value;
    const term = normalize(renderedInput);
    clear.disabled = !input.value;
    if (!term) {
      if (actions) actions.hidden = true;
      if (preview) preview.hidden = true;
      entries.forEach(({row}) => { row.hidden = false; });
      older.hidden = false;
      if (filtering) older.open = restoreOlder;
      status.textContent = filtering ? '已清除搜索，恢复全部已发布版本。' : '';
      filtering = false;
      return;
    }
    if (!filtering) restoreOlder = older.open;
    filtering = true;
    const criteria = term.split(' ').map(word => ({
      word, version: /^v?\d+\.\d+\.\d+$/.test(word) ? word.replace(/^v/, '') : null,
    }));
    let found = 0, olderFound = 0;
    for (const entry of entries) {
      const hit = criteria.every(({word, version}) => version === null ? entry.text.includes(word) : entry.version === version);
      entry.row.hidden = !hit;
      if (hit) { found++; if (entry.older) olderFound++; }
    }
    older.hidden = olderFound === 0;
    older.open = olderFound > 0;
    if (actions) actions.hidden = found !== 0;
    if (preview) preview.hidden = found !== 0 || !criteria.some(({word}) => /^v?3\.0(?:\.0)?$/.test(word));
    status.textContent = found ? '找到 ' + found + ' 条已发布版本记录。' : '未找到已发布版本。可换个关键词，或清除搜索。';
  }
  function reset(focus) {
    if (focus) input.focus();
    input.value = '';
    filter();
  }
  function reveal(hash) {
    let target;
    try { target = document.getElementById(decodeURIComponent(hash.slice(1))); }
    catch (_) { return; }
    if (!target || (target !== older && !rows.includes(target))) return;
    if (filtering && (target.hidden || (older.contains(target) && older.hidden))) reset(false);
    if (target === older || older.contains(target)) older.open = true;
  }

  const modified = event => event.altKey || event.ctrlKey || event.shiftKey || event.metaKey;
  let composing = false;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; filter(); });
  input.addEventListener('input', event => { if (!composing && !event.isComposing) filter(); });
  input.addEventListener('keydown', event => {
    if (event.defaultPrevented || modified(event) || composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      reset(true);
    } else if (event.key === 'Enter' && !event.repeat && normalize(input.value)) {
      filter();
      const match = entries.find(entry => !entry.row.hidden);
      if (match?.older) older.open = true;
      const target = match?.row.querySelector('h2') ||
        (!actions?.hidden ? actions?.querySelector('a:not([hidden])') : null);
      if (!target) return;
      event.preventDefault();
      if (match) target.tabIndex = -1;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest'});
    }
  });
  function returnFromSearch(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || composing ||
        modified(event) || !filtering) return;
    event.preventDefault();
    event.stopPropagation();
    reset(true);
  }
  for (const entry of entries) entry.row.querySelector('h2')?.addEventListener('keydown', returnFromSearch);
  actions?.addEventListener('keydown', returnFromSearch);
  clear.addEventListener('click', () => reset(true));
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || modified(event)) return;
    const link = event.target.closest('a[href^="#"]');
    if (link && (!link.target || link.target === '_self') && !link.hasAttribute('download')) reveal(link.hash);
  });
  window.addEventListener('hashchange', () => reveal(location.hash));
  // History traversal can restore the field after this script has initialized.
  // Reconcile only a changed field: do not reset a cached page, move focus,
  // or store the user's query in a URL or in browser storage.
  window.addEventListener('pageshow', () => {
    const syncRestoredField = () => {
      if (!composing && input.value !== renderedInput) filter();
    };
    syncRestoredField();
    requestAnimationFrame(syncRestoredField);
  });
  reveal(location.hash);
  box.hidden = false;
})();
