'use strict';

/*
 * The MCP usage sums and the connection figures (#1898) as a
 * backend-parameterized contract, beside oauth-contract.js.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { TOOLS } = require('../../lib/mcp/tool-names');

module.exports = function mcpUsageContract(repo) {
  const uniq = () => crypto.randomBytes(6).toString('hex');
  const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const figures = async () => (await repo.instanceMetrics()).mcp;

  test('mcp usage: calls add up per day and tool, windows cut by day, an unknown name is dropped', async () => {
    const before = await figures();
    const call = (day, tool, ok = true) => repo.countMcpCall({ day, tool, ok });
    await call(dayAgo(0), 'list_games');
    await call(dayAgo(0), 'list_games');
    await call(dayAgo(0), 'list_games', false);
    await call(dayAgo(6), 'get_game');
    await call(dayAgo(7), 'get_game');
    await call(dayAgo(29), 'get_round');
    await call(dayAgo(30), 'get_round');
    await call(dayAgo(0), 'drop_everything');
    const now = await figures();
    const d = (k) => now[k] - before[k];
    assert.deepEqual(
      { week: d('callsWeek'), month: d('callsMonth'), total: d('callsTotal'), failed: d('failedMonth'), reads: d('readsMonth'), writes: d('writesMonth') },
      { week: 4, month: 6, total: 7, failed: 1, reads: 6, writes: 0 },
    );
    const tool = (t) => now.byToolMonth[t] - before.byToolMonth[t];
    assert.deepEqual([tool('list_games'), tool('get_game'), tool('get_round')], [3, 2, 1]);
    assert.deepEqual(Object.keys(now.byToolMonth), TOOLS, 'keys come from the code, never from a row');
  });

  test('mcp usage: calls landing at once are all counted', async () => {
    const before = await figures();
    await Promise.all(Array.from({ length: 20 }, () => repo.countMcpCall({ day: dayAgo(0), tool: 'get_session', ok: true })));
    assert.equal((await figures()).byToolMonth.get_session - before.byToolMonth.get_session, 20);
  });

  test('mcp connections: accounts once each, by right and by recent use, never a demo or an excluded tenant', async () => {
    const before = await figures();
    const at = new Date().toISOString();
    async function account(tenantId, ...grants) {
      const u = uniq();
      const user = await repo.createUser({
        email: `${u}@example.com`, username: `mu${u}`, createdAt: at, tenantId,
        emailVerified: true, identities: [], verification: null, reset: null, refreshTokens: [],
      });
      for (const [scopes, lastUsedAt] of grants) {
        const id = `g-${uniq()}`;
        await repo.putOauthRecord({
          kind: 'Grant', id, grantId: id, userId: user.id, clientId: 'c', createdAt: at, expiresAt: null,
          data: { clientName: 'X', scopes, lastUsedAt, payload: {} },
        });
      }
    }
    const old = new Date(Date.now() - 20 * 86400000).toISOString();
    const hidden = `ex-${uniq()}`;
    await account(`t-${uniq()}`, [['read'], at], [['read', 'write'], old]);
    await account(`t-${uniq()}`, [['read'], old]);
    await account(`t-${uniq()}`, [['read'], null]);
    await account(`t-${uniq()}`);
    await account(`demo-${uniq()}`, [['read', 'write'], at]);
    await account(hidden, [['read', 'write'], at]);
    process.env.ADMIN_EXCLUDE_TENANTS = hidden;
    let now;
    try { now = await figures(); } finally { delete process.env.ADMIN_EXCLUDE_TENANTS; }
    const d = (k) => now[k] - before[k];
    assert.deepEqual([d('connections'), d('accounts'), d('accountsWrite'), d('accountsActiveWeek')], [4, 3, 1, 1]);
    assert.equal((await figures()).accounts - now.accounts, 1, 'the excluded one is back without the setting');
  });
};
