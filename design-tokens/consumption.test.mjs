import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const load = path => readFileSync(new URL(path, root), 'utf8');
const t = JSON.parse(load('design-tokens/tokens.json'));
const w = 'server/webapp/';
const manifest = JSON.parse(load(w + 'ASSETS.json'));
const index = load(w + 'index.html');
const webName = manifest.files['qf-tokens.css'];
const web = load(w + webName);
const cssValue = (css, selector, key) => {
  const block = css.split(selector + ' {\n')[1]?.split('\n}')[0];
  return block?.split('\n').find(line => line.trimStart().startsWith(key + ': '))?.trim().slice(key.length + 2, -1);
};

test('generation is deterministic, checks actual shipped outputs, removes the orphan CSS', () => {
  const run = spawnSync(process.execPath, [new URL('generate.mjs', import.meta.url).pathname, '--check'],{ encoding:'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(webName, 'qf-tokens-' + createHash('sha256').update(web).digest('hex').slice(0,8) + '.css');
  assert.ok(index.includes('href="' + webName + '"'));
  assert.equal(existsSync(new URL(w+'qf-tokens-generated.css',root)),false);
});

test('Web and Windows effective selectors resolve the declared shared roles by mode', () => {
  const windows = load('windows/shared.css');
  for (const [mode, webSelector, winSelector] of [['light',':root',':root'],['dark','[data-theme="dark"]','html[data-theme="dark"]']]) {
    for (const [k, v] of Object.entries({'--bg0':'surface0','--link':'link','--link-underline':'linkUnderline','--line':'lineDefault','--text-1':'textPrimary','--text-2':'textSecondary','--brand':'brand','--success':'success','--danger':'danger','--warning':'warning','--info':'info'})) {
      assert.equal(cssValue(web,webSelector,k),t.color[v][mode]);
      assert.equal(cssValue(windows,winSelector,k),t.color[v][mode]);
    }
  }
  for (const f of ['devices','toolbar','loading','lock','session-bar']) {
    assert.match(load('windows/' + f + '.html'),/href="shared\.css"/);
  }
});

test('Android production QfPalette/QfScale/core aliases import and consume generated values', () => {
  const theme = load('android-app/lib/ui/theme.dart');
  for (const key of Object.keys(t.color).filter(key => key !== 'obsidianAccent')) {
    assert.match(theme,new RegExp('Color get '+key+'\\s*=>[^;]+QfDesignTokens\\.'+key+'Dark[^;]+QfDesignTokens\\.'+key+'Light;?'));
  }
  const core = load('android-app/lib/app/design_tokens.dart');
  assert.match(core,/import '\.\.\/ui\/generated_tokens\.dart'/);
  assert.match(core,/coreDurationNormalMs/);
  assert.match(theme,/buttonVisualHeight = QfDesignTokens\.buttonVisualHeight/);
  assert.match(theme,/minTouch = QfDesignTokens\.minTouch/);
  assert.equal(t.android.buttonVisualHeight,40);
  assert.equal(t.android.minTouch,44);
});

test('published theme catalog resolves to canonical standard and approved existing palette values', () => {
  const palettes = JSON.parse(load('server/ext/theme-palettes.generated.json'));
  const source = load('server/ext/theme-core.js');
  assert.match(source,/require\('\.\/theme-palettes\.generated\.json'\)/);
  assert.deepEqual(palettes['classic'],Object.fromEntries(Object.entries({bg:'surface0',surface:'surface1',text:'textPrimary',accent:'brand'}).map(([out,key]) => [out,t.color[key].light.toLowerCase()])));
  assert.equal(palettes['pro-black-gold'].accent,t.color.obsidianAccent.dark.toLowerCase());
  assert.equal(palettes['pro-gold-night'].accent,t.catalog['pro-gold-night'].accent);
  const windowsAccents=JSON.parse(load('windows/theme-accents.generated.json'));
  assert.deepEqual(windowsAccents,Object.fromEntries(Object.entries(palettes).map(([id,palette])=>[id,palette.accent])));
  assert.match(load('windows/theme-catalog.js'),/require\('\.\/theme-accents\.generated\.json'\)/);
  assert.ok(JSON.parse(load('windows/package.json')).build.files.includes('theme-accents.generated.json'));
});

test('Apple applies the shared contrast-safe Pro tint, without a second RGB literal', () => {
  const app = load('AppleApp/Sources/QFRemoteAppleApp.swift');
  assert.match(app,/\.tint\(obsidian \? Color\.qf\(\.obsidianAccent\) : Color\.qf\(\.brand\)\)/);
});
