'use strict';

const CHANNELS = Object.freeze([
  { id: 'windows', release: '3.0' },
  { id: 'android', release: '3.0' },
  { id: 'web', release: '3.0' },
  { id: 'ios', release: '3.0.1' },
]);

const SITE_ALIGNMENT_RULING = Object.freeze({
  liveVersion: '2.4.4',
  candidateVersion: '3.0.0',
  candidateReleased: false,
  channels30: Object.freeze(['windows', 'android', 'web']),
  iosRelease: '3.0.1',
  w125: Object.freeze({ status: 'REGISTERED_ONLY', wordingInvented: false }),
  palette: Object.freeze({ monochromeOnly: true, brandBlueForbidden: true }),
});

function checkDownload(entry) {
  if (!entry || entry.version !== '3.0.0') return { ok: false, published: false, code: 'NOT_THIS_RELEASE' };
  if (entry.channel === 'ios') return { ok: false, published: false, code: 'IOS_LATER' };
  const bytes = Number(entry.bytes);
  if (!Number.isFinite(bytes) || bytes < 1 || typeof entry.sha256 !== 'string' || entry.sha256.length !== 64) {
    return { ok: false, published: false, code: 'MISSING_PACKAGE' };
  }
  return { ok: true, published: true, code: 'PRESENT' };
}

module.exports = { CHANNELS, SITE_ALIGNMENT_RULING, checkDownload };
