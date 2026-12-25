'use strict';

/*
 * OAuth records for the MCP server (#1898) — the Postgres backend's store,
 * spread into lib/repo/postgres.js. The twin of lib/repo/oauth-json.js; see its
 * header.
 *
 * The table is global and outside RLS (migration 20261224120000_oauth_records.js),
 * so every statement is plain `knex`. A factory for the push store's reason: it
 * needs the backend's own knex instance rather than a second pool.
 */

const { exportGrant, pickGrant } = require('./oauth-json');

module.exports = function makeOauth({ knex, J }) {
  const T = 'oauth_records';
  const iso = (d) => (d ? new Date(d).toISOString() : null);

  async function putOauthRecord({ kind, id, userId, grantId, clientId, data, createdAt, expiresAt }) {
    await knex.raw(`
      INSERT INTO oauth_records (kind, id, user_id, grant_id, client_id, data, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?::jsonb, ?, ?)
      ON CONFLICT (kind, id) DO UPDATE SET user_id = EXCLUDED.user_id, grant_id = EXCLUDED.grant_id,
        client_id = EXCLUDED.client_id, data = EXCLUDED.data, expires_at = EXCLUDED.expires_at`,
    [kind, id, userId || null, grantId || null, clientId || null, J(data), createdAt, expiresAt || null]);
  }

  async function getOauthRecord(kind, id) {
    const r = await knex(T).where({ kind, id }).first();
    return r ? {
      kind: r.kind, id: r.id, userId: r.user_id, grantId: r.grant_id, clientId: r.client_id, data: r.data,
      createdAt: iso(r.created_at), expiresAt: iso(r.expires_at), consumedAt: iso(r.consumed_at),
    } : null;
  }

  // The `consumed_at IS NULL` in the UPDATE is the lock: of two racing uses,
  // exactly one matches a row.
  async function consumeOauthRecord(kind, id, at) {
    return (await knex(T).where({ kind, id }).whereNull('consumed_at').update({ consumed_at: at })) > 0;
  }

  async function deleteOauthRecord(kind, id) {
    return (await knex(T).where({ kind, id }).del()) > 0;
  }

  async function deleteOauthGrant(grantId) {
    return (await knex(T).where({ grant_id: grantId }).del()) > 0;
  }

  async function listOauthGrants(userId) {
    const rows = await knex(T).where({ kind: 'Grant', user_id: userId })
      .orderBy([{ column: 'created_at', order: 'desc' }, { column: 'id' }]);
    return rows.map((r) => ({ id: r.id, clientId: r.client_id, createdAt: iso(r.created_at), ...pickGrant(r.data) }));
  }

  async function touchOauthGrant(grantId, at) {
    await knex(T).where({ kind: 'Grant', id: grantId })
      .update({ data: knex.raw('data || ?::jsonb', [J({ lastUsedAt: at })]) });
  }

  async function revokeOauthGrant(userId, grantId) {
    const own = await knex(T).where({ kind: 'Grant', id: grantId, user_id: userId }).first('id');
    return own ? deleteOauthGrant(grantId) : false;
  }

  async function revokeOauthGrantsOf(userId) {
    const gone = await knex(T).where({ user_id: userId }).del().returning('kind');
    return gone.filter((r) => r.kind === 'Grant').length;
  }

  async function purgeOauthRecords({ now, idleBefore, clientsBefore, keepUnused }) {
    let n = await knex(T).where('expires_at', '<=', now).del();
    n += await knex(T).where({ kind: 'Grant' }).where('created_at', '<', idleBefore)
      .whereNotExists(knex(`${T} as t`).whereRaw(`t.grant_id = ${T}.id AND t.kind <> 'Grant'`)).del();
    const unused = () => knex(T).where({ kind: 'Client' })
      .whereNotExists(knex(`${T} as g`).whereRaw(`g.client_id = ${T}.id AND g.kind = 'Grant'`));
    n += await unused().where('created_at', '<', clientsBefore).del();
    if (keepUnused != null) {
      n += await unused().whereIn('id', unused().select('id').orderBy('created_at', 'desc').offset(keepUnused)).del();
    }
    return n;
  }

  async function eraseOauthOf(uid) {
    await knex(T).where({ user_id: uid }).del();
  }

  async function exportOauthOf(uid) {
    return { connectedApps: (await listOauthGrants(uid)).map(exportGrant) };
  }

  return {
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
  };
};
