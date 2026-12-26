'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const site = path.resolve(__dirname, '../website/official');

function read(rel) {
  return fs.readFileSync(path.join(site, rel), 'utf8');
}

test('the cancelled shot slots are gone from every public page', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.html')) files.push(full);
    }
  };
  walk(site);
  const slots = [];
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    const re = /<figure\b[^>]*data-slot="([^"]+)"[^>]*>[\s\S]*?<\/figure>/g;
    let match;
    while ((match = re.exec(html))) slots.push(match[0]);
  }
  assert.equal(slots.length, 0, 'cancelled placeholders must not remain on the public site');
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    assert.equal(/新版实拍待验收|待新版实拍/.test(html), false, file);
  }
});

test('the homepage recording slot is honest and 3.0 download is not a fake file', () => {
  const home = read('index.html');
  assert.match(home, /id="home-recording"/);
  assert.match(home, /同版本实录尚未放入/);
  assert.equal(/<video\b/.test(home), false);
  const preview = read('3.0/index.html');
  assert.match(preview, /API 与 Pro 规划功能尚未开放/);
  assert.equal(/href="[^"]*3\.0[^"]*\.(?:exe|apk|zip)"/i.test(preview), false);
  assert.equal(/href="[^"]*3\.0[^"]*\.(?:exe|apk|zip)"/i.test(read('download/index.html')), false);
});
