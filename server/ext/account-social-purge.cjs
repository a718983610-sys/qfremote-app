'use strict';

// Account-deletion social purge. Friend graph and forum posts are not in the
// ext process. This module is the shared decision: remove that account from
// the friend state, and replace the forum author with a constant so the
// login name is gone. It does not call MeshCentral. The friends service
// must revoke live shares before it asks this module to drop the graph.
// The ext sweep stays disarmed until QFEXT_SOCIAL_DELETE=1, so a missing
// social process cannot start the other deletion steps.

const DELETED_AUTHOR = 'deleted-account';

function norm(account) {
  return String(account || '').trim().toLowerCase();
}

function purgeFriendState(state, account) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { ok: false, code: 'VALIDATION' };
  const me = norm(account);
  if (!me) return { ok: false, code: 'VALIDATION' };
  if (!state.friends || typeof state.friends !== 'object' || Array.isArray(state.friends)) state.friends = {};
  let friends = 0;
  const mine = state.friends[me] && typeof state.friends[me] === 'object' ? state.friends[me] : {};
  for (const other of Object.keys(mine)) {
    delete mine[other];
    if (state.friends[other] && typeof state.friends[other] === 'object') delete state.friends[other][me];
    friends += 1;
  }
  delete state.friends[me];
  for (const other of Object.keys(state.friends)) {
    const row = state.friends[other];
    if (row && Object.prototype.hasOwnProperty.call(row, me)) {
      delete row[me];
      friends += 1;
    }
  }
  const requestsIn = Array.isArray(state.requests) ? state.requests : [];
  const requests = requestsIn.filter((r) => r && (r.from === me || r.to === me)).length;
  state.requests = requestsIn.filter((r) => r && r.from !== me && r.to !== me);
  let shares = 0;
  if (Array.isArray(state.shares)) {
    for (const share of state.shares) {
      if (!share || share.status !== 'active') continue;
      if (share.owner !== me && share.grantee !== me) continue;
      share.status = 'revoked';
      share.revokeReason = 'account-delete';
      shares += 1;
    }
  }
  if (state.blocks && typeof state.blocks === 'object' && !Array.isArray(state.blocks)) {
    delete state.blocks[me];
    for (const from of Object.keys(state.blocks)) {
      if (state.blocks[from] && typeof state.blocks[from] === 'object') delete state.blocks[from][me];
    }
  }
  for (const key of ['onboarded', 'searchWindows', 'requestDays']) {
    if (state[key] && typeof state[key] === 'object' && !Array.isArray(state[key])) delete state[key][me];
  }
  if (state.sessions && typeof state.sessions === 'object' && !Array.isArray(state.sessions)) {
    delete state.sessions[me];
    for (const id of Object.keys(state.sessions)) {
      const row = state.sessions[id];
      if (row && norm(row.user) === me) delete state.sessions[id];
    }
  }
  return { ok: true, account: me, friends, requests, shares };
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
      if (item.author === me) {
        item.author = DELETED_AUTHOR;
        item.authorAnonymized = true;
        n += 1;
      }
      if (item.replyToAuthor === me) item.replyToAuthor = DELETED_AUTHOR;
    }
    return n;
  }
  const posts = rewrite(db.posts);
  const replies = rewrite(db.replies);
  let profileRemoved = false;
  if (db.profiles && typeof db.profiles === 'object' && !Array.isArray(db.profiles) && db.profiles[me]) {
    delete db.profiles[me];
    profileRemoved = true;
  }
  return { ok: true, account: me, posts, replies, profileRemoved, author: DELETED_AUTHOR };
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
    const ok = !!(friends && friends.ok === true && forum && forum.ok === true);
    return {
      ok,
      code: ok ? 'SOCIAL_PURGED' : 'SOCIAL_INCOMPLETE',
      friendsOk: !!(friends && friends.ok === true),
      forumOk: !!(forum && forum.ok === true),
    };
  }
  deleteSocial.available = () => typeof enabled === 'function' && enabled() === true;
  return deleteSocial;
}

module.exports = {
  DELETED_AUTHOR,
  purgeFriendState,
  anonymizeForum,
  createDeleteSocialStep,
};
