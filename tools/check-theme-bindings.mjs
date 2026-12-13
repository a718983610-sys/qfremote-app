// S-132: scope-aware registry binding checks. No browser or external dependency.
// Deliberately excludes unrelated component selectors and legacy Windows BG1.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function auditThemeBindings({tokens, manifest, index, generated, active, windows, dart}) {
  const errors = [];
  const check = (condition, message) => { if (!condition) errors.push(message); };
  // Only top-level, unconditional registry declarations. Keep the last value
  // per mode, and do not count the other mode or a comment as a match.
  function registry(css, selector) {
    const result = {};
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (match[1].trim() !== selector) continue;
      for (const decl of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+?)(?:;|$)/g)) {
        result[decl[1]] = decl[2].trim().toLowerCase();
      }
    }
    return result;
  }
  const mapping = {brand:'--brand',danger:'--danger',info:'--info',lineDefault:'--line',
    link:'--link',linkUnderline:'--link-underline',success:'--success',surface0:'--surface-0',
    surface1:'--surface-1',textPrimary:'--text-1',textSecondary:'--text-2',warning:'--warning'};
  const winMapping = {...mapping, surface0:'--bg0'};
  // Windows legacy surface-1 is BG1, an explicitly distinct older W3
  // structural role. Do not silently equate it to S-132 semantic surface1.
  delete winMapping.surface1;
  const file = manifest.files?.['qf-tokens.css'];
  check(typeof file === 'string' && /^qf-tokens-[0-9a-f]+\.css$/.test(file), 'manifest token asset missing/invalid');
  const links = [...index.matchAll(/<link\b[^>]*\bhref\s*=\s*["'](qf-tokens-[0-9a-f]+\.css)["'][^>]*>/gi)].map(m => m[1]);
  check(links.length === 1 && links[0] === file, 'HTML token asset does not match manifest exactly once');
  for (const [label, css, map, darkSelector] of [
    ['generated CSS',generated,mapping,'[data-theme="dark"]'],
    ['active Web CSS',active,mapping,'[data-theme="dark"]'],
    ['Windows CSS',windows,winMapping,'html[data-theme="dark"]'],
  ]) {
    for (const mode of ['light','dark']) {
      const vars = registry(css,mode === 'light' ? ':root' : darkSelector);
      for (const [key, name] of Object.entries(map)) {
        const expected = tokens.color[key][mode].toLowerCase();
        check(vars[name] === expected, label+' '+mode+' '+name+' expected '+expected+' actual '+(vars[name] ?? 'MISSING'));
      }
    }
  }
  for (const [key, value] of Object.entries(tokens.color)) for (const mode of ['light','dark']) {
    const name = key+mode[0].toUpperCase()+mode.slice(1);
    const matches = [...dart.matchAll(new RegExp('\\bstatic\\s+const\\s+Color\\s+'+name+'\\s*=\\s*Color\\(0xFF([0-9a-fA-F]{6})\\)\\s*;', 'g'))];
    check(matches.length===1 && '#'+matches[0][1].toLowerCase()===value[mode].toLowerCase(), 'generated Dart '+name+' mismatch');
  }
  for (const group of ['fontSize','spacing','radius','motion']) for (const [key,value] of Object.entries(tokens[group])) {
    const matches = [...dart.matchAll(new RegExp('\\bstatic\\s+const\\s+(?:int|double)\\s+'+key+'\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*;', 'g'))];
    check(matches.length===1 && Number(matches[0][1])===value, 'generated Dart '+key+' mismatch');
  }
  return errors;
}

export function checkThemeBindings(root) {
  const read = rel => readFileSync(join(root, rel), 'utf8');
  const tokens = JSON.parse(read('design-tokens/tokens.json'));
  const manifest = JSON.parse(read('server/webapp/ASSETS.json'));
  const file = manifest.files?.['qf-tokens.css'];
  if (typeof file !== 'string' || !/^qf-tokens-[0-9a-f]+\.css$/.test(file)) {
    return ['manifest token asset missing/invalid'];
  }
  return auditThemeBindings({
    tokens, manifest, index: read('server/webapp/index.html'),
    generated: read('server/webapp/qf-tokens-generated.css'),
    active: read('server/webapp/'+file),
    windows: read('windows/shared.css'),
    dart: read('android-app/lib/ui/generated_tokens.dart'),
  });
}
