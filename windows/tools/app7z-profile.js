'use strict';

// Receives `7z l -slt` results. Only the archive header can prove the pack profile.
// A parser pass is NOT an integrity check or an installation/old-plugin smoke test.
function checkApp7zListing(status, stdout) {
  if (status !== 0 || typeof stdout !== 'string') return { ok: false, why: '7z l -slt failed or did not return text' };
  const lines = stdout.split(/\r?\n/);
  const end = lines.findIndex(line => /^-{10,}\s*$/.test(line));
  if (end < 0) return { ok: false, why: 'archive/member boundary missing' };
  const values = { Type: [], Method: [], Solid: [] };
  for (const line of lines.slice(0, end)) {
    const m = /^(Type|Method|Solid)[ \t]*=[ \t]*(.*)$/.exec(line);
    if (m) values[m[1]].push(m[2].trim());
  }
  if (Object.values(values).some(v => v.length !== 1)) return { ok: false, why: 'archive header incomplete or ambiguous' };
  if (values.Type[0] !== '7z' || values.Solid[0] !== '-') return { ok: false, why: 'requires a non-solid 7z archive' };
  const methods = values.Method[0].split(/\s+/).sort();
  if (methods.length !== 2 || methods[0] !== 'BCJ' || methods[1] !== 'LZMA2:20') return { ok: false, why: 'requires exactly BCJ and LZMA2:20' };
  return { ok: true, why: 'archive header: 7z, non-solid, BCJ + LZMA2:20' };
}
module.exports = { checkApp7zListing };
