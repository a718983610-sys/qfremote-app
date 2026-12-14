(() => {
  'use strict';
  const box = document.getElementById('release-search');
  const input = document.getElementById('release-query');
  const clear = document.getElementById('release-clear');
  const status = document.getElementById('release-search-status');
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
  function filter() {
    const term = normalize(input.value);
    clear.disabled = !input.value;
    if (!term) {
      entries.forEach(({row}) => { row.hidden = false; });
      older.hidden = false;
      if (filtering) older.open = restoreOlder;
      filtering = false;
      status.textContent = '';
      return;
    }
    if (!filtering) restoreOlder = older.open;
    filtering = true;
    const exactVersion = /^v?\d+\.\d+\.\d+$/.test(term) ? term.replace(/^v/, '') : null;
    let found = 0, olderFound = 0;
    for (const entry of entries) {
      const hit = exactVersion ? entry.version === exactVersion : entry.text.includes(term);
      entry.row.hidden = !hit;
      if (hit) { found++; if (entry.older) olderFound++; }
    }
    older.hidden = olderFound === 0;
    older.open = olderFound > 0;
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

  input.addEventListener('input', event => { if (!event.isComposing) filter(); });
  input.addEventListener('compositionend', filter);
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || !input.value) return;
    event.preventDefault();
    event.stopPropagation();
    reset(true);
  });
  clear.addEventListener('click', () => reset(true));
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    if (link) reveal(link.hash);
  }, true);
  window.addEventListener('hashchange', () => reveal(location.hash));
  reveal(location.hash);
  box.hidden = false;
})();
