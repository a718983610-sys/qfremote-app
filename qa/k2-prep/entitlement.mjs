// 3.0 entitlement contract (K2.md item 2): ordinary pc2+mobile2 (iPad in
// mobile pool), Pro UNLIMITED; Pro expiry over quota -> excess paused,
// earliest legally-acquired bindings stay active. The current candidate
// license-core agrees on pc2/mobile2; alignment.test.mjs pins that contract.
// This isolated face does not establish production or real expiry acceptance.
export const CAPS_30 = Object.freeze({ pc: 2, mobile: 2 });
export function authorizeBind({ pro, bindings, kind }) {
  if (!['pc', 'mobile'].includes(kind)) return { ok: false, reason: 'BAD_KIND' };
  if (pro) return { ok: true, cap: 'UNLIMITED' };
  const used = bindings.filter(b => b.kind === kind && b.status === 'active').length;
  return used < CAPS_30[kind] ? { ok: true, cap: CAPS_30[kind], used } : { ok: false, reason: 'QUOTA_FULL', cap: CAPS_30[kind], used };
}
export function applyProExpiry(bindings) {
  const sorted = [...bindings].sort((a, b) => a.legalAcquiredAt - b.legalAcquiredAt || a.seq - b.seq);
  const kept = { pc: 0, mobile: 0 };
  return sorted.map(b => {
    if (kept[b.kind] < CAPS_30[b.kind]) { kept[b.kind]++; return { ...b, status: 'active' }; }
    return { ...b, status: 'paused-pro-expired' };
  });
}
