'use strict';

// Candidate for one approved in-process isolation source. No listener, keys, writes,
// production defaults, or authority network client. Inputs are trusted service
// objects, not request-body fields. Failures return a bounded diagnostic.
const SCHEMA = 'qfr.license-snapshot.v1';
const MAX_AGE_MS = 30000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const PLAN_IDS = new Set(['permanent', 'trial', 'd1', 'd7', 'd30', 'pro1', 'pro7', 'pro30', 'reward3']);
const KNOWN_META_KEYS = ['kind', 'sourceId', 'revision', 'observedAtMs', 'validUntilMs'];
const KNOWN_SUBJECT_KEYS = ['accountId', 'ledgerSubject', 'revision'];
const KNOWN_SNAPSHOT_KEYS = ['schema', 'kind', 'source_id', 'license_revision', 'account_id',
  'channel', 'state', 'tier', 'quota', 'entitlement_expires_at_ms',
  'observed_at_ms', 'valid_until_ms'];

const isFreshInteger = (n) => Number.isSafeInteger(n) && n > 0;
const isKind = (v) => v === 'fixture' || v === 'isolated';
const isId = (v) => typeof v === 'string' && ID_PATTERN.test(v) && v !== 'constructor';
const isChannel = (v) => v === 'web' || v === 'software';
const fail = (code) => ({ ok: false, code });
const sameFields = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Reflect.ownKeys(obj).length === keys.length && keys.every((key) => {
    const property = Object.getOwnPropertyDescriptor(obj, key);
    return property && Object.hasOwn(property, 'value');
  });

function validExpected(e) {
  return !!e && isKind(e.kind) && isId(e.sourceId) && isId(e.accountId) &&
    isFreshInteger(e.revision) && isFreshInteger(e.nowMs) && isChannel(e.channel);
}

function approvedSource(kind, sourceId, revision, e) {
  return kind === e.kind && sourceId === e.sourceId && revision === e.revision &&
    sourceId.toLowerCase().startsWith('fixture-') === (kind === 'fixture');
}

function currentTimes(observedAtMs, validUntilMs, nowMs) {
  return isFreshInteger(observedAtMs) && isFreshInteger(validUntilMs) &&
    observedAtMs <= nowMs && nowMs - observedAtMs < MAX_AGE_MS &&
    nowMs < validUntilMs && validUntilMs - observedAtMs <= MAX_AGE_MS;
}

function validateLicenseSnapshot(snapshot, expected) {
  if (!validExpected(expected)) return fail('EXPECTED_SOURCE');
  if (!sameFields(snapshot, KNOWN_SNAPSHOT_KEYS) || snapshot.schema !== SCHEMA ||
      snapshot.state !== 'active' || !sameFields(snapshot.quota, ['pc_max', 'mobile_max'])) {
    return fail('SCHEMA');
  }
  if (!approvedSource(snapshot.kind, snapshot.source_id, snapshot.license_revision, expected)) {
    return fail('SOURCE_UNVERIFIED');
  }
  if (snapshot.account_id !== expected.accountId || snapshot.channel !== expected.channel) {
    return fail('SUBJECT_UNVERIFIED');
  }
  const { pc_max: pc, mobile_max: mobile } = snapshot.quota;
  if (!((snapshot.tier === 'pro' && pc === null && mobile === null) ||
        (snapshot.tier === 'standard' && pc === 2 && mobile === 2))) {
    return fail('PRO_STATE_UNVERIFIED');
  }
  const end = snapshot.entitlement_expires_at_ms;
  if (!currentTimes(snapshot.observed_at_ms, snapshot.valid_until_ms, expected.nowMs) ||
      (end !== null && (!isFreshInteger(end) || end < snapshot.valid_until_ms))) {
    return fail('SNAPSHOT_EXPIRED');
  }
  return { ok: true };
}

function metadata(source) {
  const value = source.readMetadata();
  return sameFields(value, KNOWN_META_KEYS) ? { ...value } : null;
}

function verifiedSubject(source, expected) {
  const entry = source.resolveVerifiedSubject(expected.accountId);
  if (!sameFields(entry, KNOWN_SUBJECT_KEYS) || entry.accountId !== expected.accountId ||
      entry.revision !== expected.revision || !isId(entry.ledgerSubject)) return null;
  return { ...entry };
}

function qualify(ledger, ledgerSubject, channel, nowMs) {
  const records = ledger.activeKeys(ledgerSubject, nowMs);
  if (!Array.isArray(records)) return fail('SOURCE_UNAVAILABLE');
  let until = 0;
  for (const key of records) {
    if (!key || key.lifecycle !== 'activated' || !PLAN_IDS.has(key.plan)) continue;
    // Frozen license-core.js L319–320 / L924–946: Web requires active paid
    // entitlement. The trial fallback is not emulated without a trusted record.
    if (channel === 'web' &&
        (key.plan === 'trial' || !(key.source === 'paid' || key.webEntitled === true))) continue;
    const expiry = ledger.effectiveExpiry(key, nowMs);
    if (expiry === Infinity && key.plan === 'permanent') until = Infinity;
    else if (isFreshInteger(expiry) && expiry > nowMs) until = Math.max(until, expiry);
  }
  return until ? { ok: true, until } : fail('LICENSE_NOT_ENTITLED');
}

function readLicenseSnapshot(source, trustRecord) {
  // No asynchronous callback or ledger helper can replace the check context.
  const expected = { ...trustRecord };
  if (!validExpected(expected)) return fail('EXPECTED_SOURCE');
  if (!source || !source.ledger) return fail('SOURCE_UNAVAILABLE');
  try {
    const start = metadata(source);
    if (!start || !approvedSource(start.kind, start.sourceId, start.revision, expected)) {
      return fail('SOURCE_UNVERIFIED');
    }
    const { nowMs, channel } = expected;
    if (!currentTimes(start.observedAtMs, start.validUntilMs, nowMs)) {
      return fail('SNAPSHOT_EXPIRED');
    }
    const subject = verifiedSubject(source, expected);
    if (!subject) return fail('SUBJECT_UNVERIFIED');

    const { ledger } = source;
    const bans = ledger.activeBansFor(subject.ledgerSubject, nowMs);
    if (!Array.isArray(bans)) return fail('SOURCE_UNAVAILABLE');
    if (bans.length) return fail('LICENSE_ACCOUNT_RESTRICTED');
    const admission = qualify(ledger, subject.ledgerSubject, channel, nowMs);
    if (!admission.ok) return admission;

    const pro = ledger.proState(subject.ledgerSubject, nowMs);
    if (!pro || typeof pro.proActive !== 'boolean' || typeof pro.permanent !== 'boolean') {
      return fail('PRO_STATE_UNVERIFIED');
    }
    let proUntil = Infinity;
    if (pro.proActive) {
      if (pro.pcMax !== null || pro.mobileMax !== null ||
          (pro.permanent && pro.proUntil !== null)) return fail('PRO_STATE_UNVERIFIED');
      if (!pro.permanent) {
        if (!isFreshInteger(pro.proUntil) || pro.proUntil <= nowMs) return fail('PRO_STATE_UNVERIFIED');
        proUntil = pro.proUntil;
      }
    } else if (pro.permanent || pro.pcMax !== 2 || pro.mobileMax !== 2 ||
               (pro.proUntil !== null && (!isFreshInteger(pro.proUntil) || pro.proUntil > nowMs))) {
      return fail('PRO_STATE_UNVERIFIED');
    }

    const confirmSubject = verifiedSubject(source, expected);
    const end = metadata(source);
    if (!confirmSubject || confirmSubject.ledgerSubject !== subject.ledgerSubject ||
        !end || KNOWN_META_KEYS.some((key) => start[key] !== end[key])) return fail('SOURCE_CHANGED');

    const quota = Object.freeze({ pc_max: pro.pcMax, mobile_max: pro.mobileMax });
    const snapshot = Object.freeze({
      schema: SCHEMA,
      kind: start.kind,
      source_id: start.sourceId,
      license_revision: start.revision,
      account_id: expected.accountId,
      channel,
      state: 'active',
      tier: pro.proActive ? 'pro' : 'standard',
      quota,
      entitlement_expires_at_ms: admission.until === Infinity ? null : admission.until,
      observed_at_ms: start.observedAtMs,
      valid_until_ms: Math.min(start.validUntilMs, admission.until, proUntil),
    });
    const check = validateLicenseSnapshot(snapshot, expected);
    return check.ok ? { ok: true, snapshot } : check;
  } catch {
    return fail('SOURCE_UNAVAILABLE');
  }
}

module.exports = { readLicenseSnapshot, validateLicenseSnapshot };
