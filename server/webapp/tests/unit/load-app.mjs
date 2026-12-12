import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadWebapp } from './load-webapp.mjs';
import { assetFile } from '../resolve-assets.mjs';

const WEBAPP = fileURLToPath(new URL('../../', import.meta.url));

// Load the production scripts, stopping before boot so tests control requests and identity.
export function loadApp(overrides) {
  const ctx = loadWebapp(overrides);
  for (const logical of ['qf-ui.js', 'app.js']) {
    const src = fs.readFileSync(path.join(WEBAPP, assetFile(WEBAPP, logical)), 'utf8');
    vm.runInContext(logical === 'app.js' ? src.slice(0, src.indexOf('(function boot()')) : src, ctx);
  }
  ctx.run = (src) => vm.runInContext(src, ctx);
  return ctx;
}

export function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
