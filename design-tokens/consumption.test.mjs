import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('generate.mjs', import.meta.url)), '--check'],{ encoding:'utf8' });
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
  for (const [alias, level] of [['fast', 'd1'], ['normal', 'd3'], ['slow', 'd5']]) {
    assert.ok(core.includes(`static const Duration ${alias} = Duration(milliseconds: QfDesignTokens.${level}Ms);`));
  }
  assert.equal(Object.keys(t.android).some(key => key.startsWith('coreDuration')), false);
  assert.doesNotMatch(theme, /static const Duration (press|focus|fast|hover|medium|view|enter) = Duration\(milliseconds: \d+\)/);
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

test('Android source wiring: account-selected catalog reaches Material and fallback widgets', () => {
  const app = load('android-app/lib/main.dart');
  const host = load('android-app/lib/ui/themed_app.dart');
  const theme = load('android-app/lib/ui/theme.dart');
  const widgets = load('android-app/lib/ui/core/widgets.dart');
  assert.match(app, /_qfTheme\.value\s*=\s*\(mode: v, catalogId: _appearance\.themeId\)/);
  assert.match(app, /QfThemedApp\(selection: _qfTheme,/);
  assert.match(host, /ValueListenableBuilder<QfThemeSelection>/);
  assert.match(host, /isDark \? choice\.catalogId : 'classic'/);
  assert.match(host, /isDark \? 'classic' : choice\.catalogId/);
  assert.match(host, /themeAnimationStyle: AnimationStyle\.noAnimation/);
  assert.match(theme, /extensions: \[p\]/);
  assert.match(theme, /theme\.extension<QfPalette>\(\)/);
  assert.equal(widgets.match(/QfPalette\.of\(context\)/g)?.length, 4);
  assert.doesNotMatch(widgets, /_modeOf\(/);
});

test('Apple source wiring: both file-action groups share the adaptive layout and selection respects Reduce Motion', () => {
  const panels = load('AppleApp/Sources/RootNavigation.swift');
  const files = load('AppleApp/Sources/SystemIntegrationPanel.swift');
  const settings = load('AppleApp/Sources/AppearancePanel.swift');
  const pad = load('AppleApp/Sources/PadProfessionalWorkspace.swift');
  assert.equal(files.match(/PanelActions\s*\{/g)?.length, 2);
  assert.doesNotMatch(files, /func actionLayout/);
  assert.match(panels, /struct PanelActions[\s\S]+dynamicTypeSize\.isAccessibilitySize[\s\S]+ViewThatFits\(in: \.horizontal\)/);
  assert.match(panels, /shape\.strokeBorder\(\.tint, lineWidth: 2\)/);
  assert.match(panels, /QFDesignTokens\.d2Ms/);
  assert.match(panels, /\.animation\(reduceMotion \? nil : fade, value: selected\)/);
  assert.match(settings, /if isPro && currentTier == \.pro[\s\S]+\.panelCard\(selected: appearance\.wantsObsidian\)/);
  assert.match(pad, /\.panelCard\(selected: focus == slot && verifiedPro\)/);
});

test('native accents keep text contrast on page, card and selected controls', () => {
  const luminance = hex => {
    const [r, g, b] = hex.slice(1).match(/../g).map(s => parseInt(s, 16) / 255)
      .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const check = (fore, back) => {
    const pair = [fore, back].map(luminance).sort((a, b) => a - b);
    assert.ok((pair[1] + .05) / (pair[0] + .05) >= 4.5, fore + ' on ' + back);
  };
  const palettes = JSON.parse(load('server/ext/theme-palettes.generated.json'));
  for (const [id, p] of Object.entries(palettes)) {
    check(p.accent, p.bg);
    check(p.accent, p.surface);
    check(p.accent, t.catalog[id].mode === 'dark' ? '#000000' : '#ffffff');
  }
  for (const mode of ['dark', 'light']) {
    check(t.color.obsidianAccent[mode], t.color.surface0[mode]);
    check(t.color.obsidianAccent[mode], t.color.surface1[mode]);
  }
});

test('Android Material and reusable buttons share the same production action roles', () => {
  const theme = load('android-app/lib/ui/theme.dart');
  const widgets = load('android-app/lib/ui/core/widgets.dart');
  for (const [role, property] of [
    ['primaryActionFill', 'backgroundColor'],
    ['primaryActionInk', 'foregroundColor'],
    ['secondaryActionInk', 'foregroundColor'],
    ['secondaryActionFill', 'backgroundColor'],
  ]) {
    assert.match(theme, new RegExp(property + ': p\\.' + role));
    assert.match(widgets, new RegExp(property + ': palette\\.' + role));
  }
  assert.match(theme, /side: BorderSide\(color: p\.secondaryActionEdge\)/);
  assert.match(widgets, /side: BorderSide\(color: palette\.secondaryActionEdge\)/);
  assert.match(theme, /_catalog == null \? workAccent : brand/);
  assert.match(theme, /_catalog == null \? workAccentOn : onBrand/);
});

test('Apple responsive file actions keep a single user-initiated importer and local share guards', () => {
  const files = load('AppleApp/Sources/SystemIntegrationPanel.swift');
  assert.equal(files.match(/\.fileImporter\(/g)?.length, 1);
  assert.match(files, /Button \{ picking = true \} label: \{/);
  assert.match(files, /PasteButton\(payloadType: String\.self\)/);
  assert.match(files, /if !clipboardDraft\.isEmpty \{\s*ShareLink\(item: clipboardDraft\)/);
  assert.match(files, /未读取内容，未上传/);
});
