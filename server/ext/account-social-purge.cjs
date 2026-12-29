'use strict';

// Account-deletion social purge. Friend graph and forum posts may live in
// another process. This module can purge a local JSON file when one exists.
// A missing file is an empty graph, not a failure. MeshCentral is not called.
// The ext sweep stays off unless QFEXT_ACCOUNT_DELETE_EXECUTE=1.
// Social stays off unless QFEXT_SOCIAL_DELETE=1 and both delete keys exist.
// A missing remote purge is a failure, not an empty success.

const fs = require('node:fs');
const DELETED_AUTHOR = 'deleted-account';

function norm(account) {
  return String(account || '').trim().toLowerCase();
}

function deleteMatchingKeys(obj, me) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 0;
  let n = 0;
  for (const k of Object.keys(obj)) {
    if (norm(k) === me) {
      delete obj[k];
      n += 1;
    }
  }
  return n;
}

function purgeFriendState(state, account) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { ok: false, code: 'VALIDATION' };
  const me = norm(account);
  if (!me) return { ok: false, code: 'VALIDATION' };
  if (!state.friends || typeof state.friends !== 'object' || Array.isArray(state.friends)) state.friends = {};
  let friends = 0;
  for (const key of Object.keys(state.friends)) {
    if (norm(key) === me) {
      const mine = state.friends[key] && typeof state.friends[key] === 'object' ? state.friends[key] : {};
      for (const other of Object.keys(mine)) {
        delete mine[other];
        const otherNorm = norm(other);
        for (const okKey of Object.keys(state.friends)) {
          if (norm(okKey) === otherNorm && state.friends[okKey] && typeof state.friends[okKey] === 'object') {
            deleteMatchingKeys(state.friends[okKey], me);
          }
        }
        friends += 1;
      }
      delete state.friends[key];
    }
  }
  for (const other of Object.keys(state.friends)) {
    const row = state.friends[other];
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      friends += deleteMatchingKeys(row, me);
    }
  }
  const requestsIn = Array.isArray(state.requests) ? state.requests : [];
  const requests = requestsIn.filter((r) => r && (norm(r.from) === me || norm(r.to) === me)).length;
  state.requests = requestsIn.filter((r) => r && norm(r.from) !== me && norm(r.to) !== me);
  let shares = 0;
  if (Array.isArray(state.shares)) {
    for (const share of state.shares) {
      if (!share || share.status !== 'active') continue;
      if (norm(share.owner) !== me && norm(share.grantee) !== me) continue;
      share.status = 'revoked';
      share.revokeReason = 'account-delete';
      shares += 1;
    }
  }
  if (state.blocks && typeof state.blocks === 'object' && !Array.isArray(state.blocks)) {
    deleteMatchingKeys(state.blocks, me);
    for (const from of Object.keys(state.blocks)) {
      if (state.blocks[from] && typeof state.blocks[from] === 'object') deleteMatchingKeys(state.blocks[from], me);
    }
  }
  for (const key of ['onboarded', 'searchWindows', 'requestDays']) {
    deleteMatchingKeys(state[key], me);
  }
  let sessionsCleared = 0;
  if (state.sessions && typeof state.sessions === 'object' && !Array.isArray(state.sessions)) {
    sessionsCleared += deleteMatchingKeys(state.sessions, me);
    for (const id of Object.keys(state.sessions)) {
      const row = state.sessions[id];
      if (row && norm(row.user) === me) {
        delete state.sessions[id];
        sessionsCleared += 1;
      }
    }
  }
  return { ok: true, account: me, friends, requests, shares, sessionsCleared };
}

function anonymizeForum(db, account) {
  if (!db || typeof db !== 'object' || Array.isArray(db)) return { ok: false, code: 'VALIDATION' };
  const me = norm(account);
  if (!me || me === DELETED_AUTHOR) return { ok: false, code: 'VALIDATION' };
  function rewrite(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return 0;
    let n = 0;
    for (const item of Object.values(map)) {
      if (!item || typeof item !== 'object') continue;
      if (norm(item.author) === me) {
        item.author = DELETED_AUTHOR;
        item.authorAnonymized = true;
        n += 1;
      }
      if (norm(item.replyToAuthor) === me) item.replyToAuthor = DELETED_AUTHOR;
    }
    return n;
  }
  const posts = rewrite(db.posts);
  const replies = rewrite(db.replies);
  const profileRemoved = deleteMatchingKeys(db.profiles, me) > 0;
  let sessionsCleared = 0;
  if (db.sessions && typeof db.sessions === 'object' && !Array.isArray(db.sessions)) {
    for (const id of Object.keys(db.sessions)) {
      const row = db.sessions[id];
      if (row && norm(row.user) === me) {
        delete db.sessions[id];
        sessionsCleared += 1;
      }
    }
  }
  return { ok: true, account: me, posts, replies, profileRemoved, sessionsCleared, author: DELETED_AUTHOR };
}

function purgeStoredJson(file, account, kind) {
  if (!file) return { ok: true, code: 'NO_LOCAL_GRAPH', kind: kind || '' };
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return { ok: true, code: 'NO_LOCAL_GRAPH', kind: kind || '' };
    return { ok: false, code: 'SOCIAL_IO', kind: kind || '' };
  }
  const out = kind === 'forum' ? anonymizeForum(parsed, account) : purgeFriendState(parsed, account);
  if (!out.ok) return out;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(parsed));
  fs.renameSync(tmp, file);
  return out;
}

function createDeleteSocialStep({ postFriends, postForum, enabled } = {}) {
  async function deleteSocial(username) {
    if (typeof enabled !== 'function' || enabled() !== true) return { ok: false, code: 'NOT_ARMED' };
    const me = norm(username);
    if (!me) return { ok: false, code: 'VALIDATION' };
    if (typeof postFriends !== 'function' || typeof postForum !== 'function') return { ok: false, code: 'NOT_RUN' };
    let friends;
    let forum;
    try { friends = await postFriends(me); }
    catch (e) { friends = { ok: false, code: 'FRIENDS_IO' }; }
    try { forum = await postForum(me); }
    catch (e) { forum = { ok: false, code: 'FORUM_IO' }; }
    const friendsOk = !!(friends && friends.ok === true);
    const forumOk = !!(forum && forum.ok === true);
    const ok = friendsOk && forumOk;
    return {
      ok,
      code: ok ? 'SOCIAL_PURGED' : 'SOCIAL_INCOMPLETE',
      friendsOk,
      forumOk,
      friendsCode: friends && friends.code ? String(friends.code) : (friendsOk ? 'OK' : 'FRIENDS_IO'),
      forumCode: forum && forum.code ? String(forum.code) : (forumOk ? 'OK' : 'FORUM_IO'),
    };
  }
  deleteSocial.available = () => typeof enabled === 'function' && enabled() === true;
  return deleteSocial;
}

module.exports = {
  DELETED_AUTHOR,
  purgeFriendState,
  anonymizeForum,
  purgeStoredJson,
  createDeleteSocialStep,
};
