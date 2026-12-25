'use strict';

/*
 * OAuth records for the MCP server (issue #1898).
 *
 * One row per thing the authorization server persists: a registered client, a
 * pending consent, a grant, an authorization code, an access or refresh token.
 * They belong to an ACCOUNT (or, for a client, to nobody), never a tenant, so
 * — like `push_subscriptions` — the table is global and NOT under RLS, absent
 * from TENANT_METHODS, and reached only from lib/oauth/.
 *
 * `id` is a SHA-256 for every kind that is a credential (lib/oauth/adapter.js),
 * so reading this table yields no working token.
 */

exports.up = async (knex) => {
  await knex.raw(`
CREATE TABLE IF NOT EXISTS oauth_records (
  kind text NOT NULL,
  id text NOT NULL,
  user_id text,
  grant_id text,
  client_id text,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  consumed_at timestamptz,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS oauth_records_user_idx ON oauth_records(user_id);
CREATE INDEX IF NOT EXISTS oauth_records_grant_idx ON oauth_records(grant_id);
CREATE INDEX IF NOT EXISTS oauth_records_client_idx ON oauth_records(client_id);
CREATE INDEX IF NOT EXISTS oauth_records_expires_idx ON oauth_records(expires_at);
`);
};

exports.down = async (knex) => {
  await knex.raw('DROP TABLE IF EXISTS oauth_records');
};
