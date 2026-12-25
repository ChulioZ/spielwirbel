'use strict';

/*
 * OAuth records for the MCP server (#1898) — the JSON backend's store, spread
 * into lib/repo/json.js. Its own module for the push store's reason: a global,
 * account-keyed store that reads no round data. Its twin is
 * lib/repo/oauth-postgres.js; test/support/oauth-contract.js holds the two to
 * one answer.
 *
 * ONE collection for every kind oidc-provider persists (Client, Interaction,
 * Grant, AuthorizationCode, AccessToken, RefreshToken), because the library
 * treats them alike: put, find, consume, destroy, destroy-by-grant. The caller
 * (lib/oauth/adapter.js) hashes the id of everything that is a credential, so
 * no raw token ever reaches this file.
 *
 * A Grant row carries its own id as `grantId`: "everything belonging to this
 * grant" is then one predicate, and revoking cannot leave the grant behind.
 */

const { data, saveData } = require('../store');

const ensure = () => { if (!Array.isArray(data.oauthRecords)) data.oauthRecords = []; };
const clone = (v) => JSON.parse(JSON.stringify(v));

const find = (kind, id) => data.oauthRecords.find((r) => r.kind === kind && r.id === id);

function drop(predicate) {
  ensure();
  const before = data.oauthRecords.length;
  const keep = data.oauthRecords.filter((r) => !predicate(r));
  if (keep.length === before) return 0;
  data.oauthRecords = keep;
  saveData();
  return before - keep.length;
}

async function putOauthRecord({ kind, id, userId, grantId, clientId, data: body, createdAt, expiresAt }) {
  ensure();
  const row = find(kind, id);
  const next = {
    userId: userId || null, grantId: grantId || null, clientId: clientId || null,
    data: clone(body), expiresAt: expiresAt || null,
  };
  if (row) Object.assign(row, next);
  else data.oauthRecords.push({ kind, id, ...next, createdAt, consumedAt: null });
  saveData();
}

async function getOauthRecord(kind, id) {
  ensure();
  const row = find(kind, id);
  return row ? clone(row) : null;
}

// True for exactly ONE caller: the second use of a code or a refresh token must
// lose even when both arrive together.
async function consumeOauthRecord(kind, id, at) {
  ensure();
  const row = find(kind, id);
  if (!row || row.consumedAt) return false;
  row.consumedAt = at;
  saveData();
  return true;
}

async function deleteOauthRecord(kind, id) {
  return drop((r) => r.kind === kind && r.id === id) > 0;
}

// The Grant row and every code and token issued under it.
async function deleteOauthGrant(grantId) {
  return drop((r) => r.grantId === grantId) > 0;
}

const grantOut = (r) => clone({ id: r.id, clientId: r.clientId, createdAt: r.createdAt, ...pickGrant(r.data) });
const pickGrant = (d) => ({ clientName: d.clientName || null, scopes: d.scopes || [], lastUsedAt: d.lastUsedAt || null });

const grantsOf = (userId) => data.oauthRecords.filter((r) => r.kind === 'Grant' && r.userId === userId)
  .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));

async function listOauthGrants(userId) {
  ensure();
  return grantsOf(userId).map(grantOut);
}

async function touchOauthGrant(grantId, at) {
  ensure();
  const row = find('Grant', grantId);
  if (!row) return;
  row.data.lastUsedAt = at;
  saveData();
}

// One of the caller's own grants. An id another account holds is left alone.
async function revokeOauthGrant(userId, grantId) {
  ensure();
  const row = find('Grant', grantId);
  if (!row || row.userId !== userId) return false;
  return deleteOauthGrant(grantId);
}

// Every grant of the account, and anything else carrying its id. Answers how
// many grants went.
async function revokeOauthGrantsOf(userId) {
  ensure();
  const count = grantsOf(userId).length;
  drop((r) => r.userId === userId);
  return count;
}

/* The retention sweep. Four rules, in this order:
   - a record past its own expiry goes;
   - a grant older than `idleBefore` with no code or token left under it goes —
     nothing can use it any more, so it must not stay listed as connected;
   - a client registered before `clientsBefore` that no grant names goes;
   - of the clients no grant names, only the newest `keepUnused` stay. */
async function purgeOauthRecords({ now, idleBefore, clientsBefore, keepUnused = Infinity }) {
  let n = drop((r) => r.expiresAt && r.expiresAt <= now);
  const live = new Set(data.oauthRecords.filter((r) => r.kind !== 'Grant' && r.grantId).map((r) => r.grantId));
  n += drop((r) => r.kind === 'Grant' && r.createdAt < idleBefore && !live.has(r.id));
  const used = new Set(data.oauthRecords.filter((r) => r.kind === 'Grant').map((r) => r.clientId));
  const unused = data.oauthRecords.filter((r) => r.kind === 'Client' && !used.has(r.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const surplus = new Set(unused.filter((r, i) => i >= keepUnused || r.createdAt < clientsBefore));
  n += drop((r) => surplus.has(r));
  return n;
}

// Erasure: called from eraseAccount, which saves once at the end.
function eraseOauthOf(uid) {
  ensure();
  data.oauthRecords = data.oauthRecords.filter((r) => r.userId !== uid);
}

// The Art. 15/20 export: which apps, with which rights — never a token hash.
const exportGrant = ({ clientName, scopes, createdAt, lastUsedAt }) => ({ clientName, scopes, createdAt, lastUsedAt });

function exportOauthOf(uid) {
  ensure();
  return { connectedApps: grantsOf(uid).map(grantOut).map(exportGrant) };
}

module.exports = {
  api: {
    putOauthRecord,
    getOauthRecord,
    consumeOauthRecord,
    deleteOauthRecord,
    deleteOauthGrant,
    listOauthGrants,
    touchOauthGrant,
    revokeOauthGrant,
    revokeOauthGrantsOf,
    purgeOauthRecords,
  },
  eraseOauthOf,
  exportOauthOf,
  exportGrant,
  pickGrant,
};
