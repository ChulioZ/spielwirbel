'use strict';

/*
 * How often each MCP tool is called (#1898): the Postgres backend's store. The
 * twin of lib/repo/mcp-usage-json.js; see its header. `mcp_usage` is global and
 * outside RLS (it names no tenant), so every statement is plain `knex`.
 */

const { TOOLS } = require('../mcp/tool-names');
const { tallyMcpUsage, tallyMcpGrants } = require('./mcp-usage-json');

module.exports = function makeMcpUsage({ knex }) {
  // One atomic statement: two processes counting at once must both land.
  async function countMcpCall({ day, tool, ok }) {
    if (!TOOLS.includes(tool)) return;
    await knex.raw(`
      INSERT INTO mcp_usage (day, tool, calls, failed) VALUES (?, ?, 1, ?)
      ON CONFLICT (day, tool) DO UPDATE SET calls = mcp_usage.calls + 1, failed = mcp_usage.failed + EXCLUDED.failed`,
    [day, tool, ok ? 0 : 1]);
  }

  // `keepUsers(qb)` narrows a query on `users` to the accounts being measured.
  async function mcpFigures(keepUsers) {
    const grants = await knex('oauth_records').where({ kind: 'Grant' })
      .whereExists((qb) => keepUsers(qb.select(knex.raw('1')).from('users').whereRaw('users.id = oauth_records.user_id')))
      .select('user_id', 'data');
    const rows = await knex('mcp_usage').select('day', 'tool', 'calls', 'failed');
    return {
      ...tallyMcpGrants(grants.map((g) => ({ userId: g.user_id, scopes: g.data.scopes, lastUsedAt: g.data.lastUsedAt }))),
      ...tallyMcpUsage(rows),
    };
  }

  return { api: { countMcpCall }, mcpFigures };
};
