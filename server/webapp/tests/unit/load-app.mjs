import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const root = new URL('../../', import.meta.url);
export function loadApp(t, overrides = {}) {
  const dom = new JSDOM(fs.readFileSync(new URL('index.html', root), 'utf8'), { url: 'https://app.qfremote.top/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = async () => ({ status: 401, ok: false, text: async () => '{"ok":false}' });
  w.AbortController = AbortController;
  w.setInterval = () => 0;
  w.scrollTo = () => {};
  Object.assign(w, overrides);
  const context = dom.getInternalVMContext();
  const entry = fs.readFileSync(new URL('entry-contract.js', root), 'utf8');
  vm.runInContext(entry, context, { filename: 'entry-contract.js' });
  const tiles = fs.readFileSync(new URL('tile-plane.js', root), 'utf8');
  vm.runInContext(tiles, context, { filename: 'tile-plane.js' });
  const src = fs.readFileSync(new URL('app.js', root), 'utf8');
  vm.runInContext(src.slice(0, src.indexOf('(function boot()')), context, { filename: 'app.js' });
  return { w, run: (code) => vm.runInContext(code, context) };
}
export function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
export async function tick() { await new Promise(setImmediate); }
