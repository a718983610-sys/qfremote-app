'use strict';

// Source-side isolation candidate for 14558cd VerifiedAccountSource.
// No endpoint, credentials, signing, mutable auth store, or real authority client.
const { validateLicenseSnapshot } = require('./license-snapshot.cjs');

const MAX_AGE_S = 30;
const CHECKPOINT_SCHEMA = 'qfr.account-authority.checkpoint.v1';
const READ_SCHEMA = 'qfr.account-authority.read.v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const PIN_FIELDS = ['kind', 'coordinator', 'mapping', 'login', 'binding', 'revocation', 'license'];
const CHECKPOINT_FIELDS = [
  'schema', 'kind', 'source_id', 'account_id', 'login_id', 'device_id',
  'mapping_revision', 'login_generation', 'binding_revision', 'license_revision',
  'revocation_sequence', 'observed_at_unix', 'valid_until_unix',
];
const REVISION_FIELDS = ['mapping_revision', 'login_generation', 'binding_revision',
  'license_revision', 'revocation_sequence'];
const READ_FIELDS = ['schema', 'kind', 'mapping', 'login', 'binding', 'revocation', 'license'];
const MAPPING_FIELDS = ['source_id', 'account_id', 'revision', 'status'];
const LOGIN_FIELDS = ['source_id', 'account_id', 'login_id', 'generation', 'status', 'expires_at_unix'];
const BINDING_FIELDS = ['source_id', 'account_id', 'device_id', 'revision', 'grant'];
const REVOCATION_FIELDS = ['source_id', 'account_id', 'login_id', 'login_generation',
  'device_id', 'binding_revision', 'sequence', 'state'];
const LICENSE_FIELDS = ['schema', 'kind', 'source_id', 'license_revision', 'account_id',
  'channel', 'state', 'tier', 'quota', 'entitlement_expires_at_ms',
  'observed_at_ms', 'valid_until_ms'];

const reject = (code) => ({ ok: false, code });
const isKind = (v) => v === 'fixture' || v === 'isolated';
const isId = (v) => typeof v === 'string' && ID.test(v) && v !== 'constructor';
const isPositive = (n) => Number.isSafeInteger(n) && n > 0;
const isClock = (n) => isPositive(n) && Number.isSafeInteger(n * 1000);
const isChannel = (v) => v === 'web' || v === 'software';

function record(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Reflect.ownKeys(input).length !== keys.length) return null;
  const output = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return null;
    output[key] = descriptor.value;
  }
  return output;
}

function pinsFrom(raw) {
  const pins = record(raw, PIN_FIELDS);
  if (!pins || !isKind(pins.kind)) return null;
  const sources = PIN_FIELDS.slice(1).map((field) => pins[field]);
  return sources.every((source) => isId(source) &&
    source.toLowerCase().startsWith('fixture-') === (pins.kind === 'fixture')) ? pins : null;
}

function readCheckpoint(raw, pins, selected) {
  const obj = record(raw, CHECKPOINT_FIELDS);
  if (!obj || obj.kind !== pins.kind || obj.schema !== CHECKPOINT_SCHEMA ||
      obj.source_id !== pins.coordinator || obj.device_id !== selected ||
      !isId(obj.account_id) || !isId(obj.login_id) ||
      !REVISION_FIELDS.every((key) => isPositive(obj[key]))) return null;
  return obj;
}

function recent(c, now) {
  return isClock(c.observed_at_unix) && isClock(c.valid_until_unix) &&
    c.observed_at_unix <= now && now - c.observed_at_unix < MAX_AGE_S &&
    now < c.valid_until_unix && c.valid_until_unix - c.observed_at_unix <= MAX_AGE_S;
}

function readGrant(raw) {
  const obj = record(raw, READ_FIELDS);
  if (!obj || obj.schema !== READ_SCHEMA) return null;
  const lic = record(obj.license, LICENSE_FIELDS);
  if (lic) lic.quota = record(lic.quota, ['pc_max', 'mobile_max']);
  return {
    kind: obj.kind, mapping: record(obj.mapping, MAPPING_FIELDS), login: record(obj.login, LOGIN_FIELDS),
    binding: record(obj.binding, BINDING_FIELDS), revocation: record(obj.revocation, REVOCATION_FIELDS),
    license: lic,
  };
}

function project(g, c, pins, now, channel) {
  const { mapping, login, binding, revocation, license } = g;
  if (!mapping || mapping.source_id !== pins.mapping || mapping.account_id !== c.account_id ||
      mapping.revision !== c.mapping_revision || mapping.status !== 'verified') {
    return reject('MAPPING_UNVERIFIED');
  }
  if (!login || login.source_id !== pins.login || login.account_id !== c.account_id ||
      login.login_id !== c.login_id || login.generation !== c.login_generation ||
      login.status !== 'active') return reject('LOGIN_UNVERIFIED');
  if (!isClock(login.expires_at_unix) || now >= login.expires_at_unix) return reject('LOGIN_EXPIRED');
  if (!binding || binding.source_id !== pins.binding || binding.account_id !== c.account_id ||
      binding.device_id !== c.device_id || binding.revision !== c.binding_revision ||
      !['owner', 'shared_readonly', 'denied'].includes(binding.grant)) return reject('BINDING_UNVERIFIED');
  if (!revocation || revocation.source_id !== pins.revocation ||
      revocation.account_id !== c.account_id || revocation.login_id !== c.login_id ||
      revocation.login_generation !== c.login_generation || revocation.device_id !== c.device_id ||
      revocation.binding_revision !== c.binding_revision || revocation.sequence !== c.revocation_sequence) {
    return reject('REVOCATION_UNCONFIRMED');
  }
  if (revocation.state === 'applied_revocation') {
    return { ok: false, code: 'REVOKED',
      revocation_ack: { sequence: c.revocation_sequence, state: 'policy_applied_deny' } };
  }
  if (revocation.state !== 'clear') return reject('REVOCATION_UNCONFIRMED');
  if (binding.grant === 'denied') return reject('BINDING_UNVERIFIED');
  const qualified = validateLicenseSnapshot(license, {
    kind: pins.kind, sourceId: pins.license, revision: c.license_revision,
    accountId: c.account_id, channel, nowMs: now * 1000,
  });
  if (!qualified.ok) return reject('LICENSE_UNVERIFIED');
  const expiry = Math.min(login.expires_at_unix, c.valid_until_unix, Math.floor(license.valid_until_ms / 1000));
  if (now >= expiry) return reject('LICENSE_UNVERIFIED');
  return {
    ok: true,
    verified_access: {
      account_id: c.account_id, login_id: c.login_id, login_generation: c.login_generation,
      binding_revision: c.binding_revision, session_expires_at: expiry,
      device_id: c.device_id, capabilities: ['ViewDesktop'],
    },
    revocation_ack: { sequence: c.revocation_sequence, state: 'clear_at_checkpoint' },
  };
}

/**
 * pins, ports and context originate in the approved backend, not an HTTP body.
 * context.loginHandle is an opaque host object independently validated by both ports.
 * The checkpoint port is the independently verified current authority view;
 * a copy of the bundled grant's own metadata is not a checkpoint.
 */
function createVerifiedAccountSource(configured, ports) {
  const pins = pinsFrom(configured);
  if (!pins || !ports || typeof ports.clock !== 'function' ||
      typeof ports.readCheckpoint !== 'function' || typeof ports.readVerifiedGrant !== 'function') {
    return { resolve: () => reject('SOURCE_UNAVAILABLE') };
  }
  const clock = ports.clock.bind(ports);
  const sample = ports.readCheckpoint.bind(ports);
  const verified = ports.readVerifiedGrant.bind(ports);
  return {
    resolve(selected, serverContext) {
      if (!isId(selected)) return reject('INVALID_DEVICE');
      const ctx = record(serverContext, ['loginHandle', 'channel']);
      if (!ctx || !ctx.loginHandle || typeof ctx.loginHandle !== 'object' ||
          Array.isArray(ctx.loginHandle) || !isChannel(ctx.channel)) {
        return reject('LOGIN_UNVERIFIED');
      }
      try {
        const started = clock();
        if (!isClock(started)) return reject('CLOCK_UNAVAILABLE');
        const first = readCheckpoint(sample(ctx.loginHandle, selected, started), pins, selected);
        if (!first) return reject('CHECKPOINT_UNVERIFIED');
        if (!recent(first, started)) return reject('CHECKPOINT_EXPIRED');
        const grant = readGrant(verified(ctx.loginHandle, selected, started));
        if (!grant || grant.kind !== pins.kind) return reject('SOURCE_UNAVAILABLE');
        const second = readCheckpoint(sample(ctx.loginHandle, selected, started), pins, selected);
        if (!second || CHECKPOINT_FIELDS.some((key) => first[key] !== second[key])) {
          return reject('CHECKPOINT_CHANGED');
        }
        const completed = clock();
        if (!isClock(completed) || completed < started) return reject('CLOCK_UNAVAILABLE');
        if (!recent(second, completed)) return reject('CHECKPOINT_EXPIRED');
        return project(grant, second, pins, completed, ctx.channel);
      } catch {
        return reject('SOURCE_UNAVAILABLE');
      }
    },
  };
}

module.exports = { createVerifiedAccountSource };
