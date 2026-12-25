'use strict';

/*
 * The MCP usage sums, the connection figures and the tools' tenant isolation
 * (#1898) as a backend-parameterized contract, beside oauth-contract.js.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { TOOLS } = require('../../lib/mcp/tool-names');
const { TOOLS: tools, ToolError } = require('../../lib/mcp/tools');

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

  test('mcp tools: another tenant reaches nothing, a grant opens exactly the shared round', async () => {
    const owner = `t-${uniq()}`;
    const make = (name) => repo.createRound(owner, { name, members: ['Ann', 'Bo'], importFromRoundId: null });
    const [shared, secret] = [await make('Shared'), await make('Secret')];
    const game = await repo.createGame(owner, shared.id, { title: 'Azul', minPlayers: 2, maxPlayers: 4 });
    const stranger = { userId: `u-${uniq()}`, repo: repo.forTenant(`t-${uniq()}`) };
    const args = (roundId) => ({ roundId, gameId: game.id, sessionId: 'x' });
    const refused = async (ctx, tool, roundId) => assert.rejects(tools[tool].run(ctx, args(roundId)),
      (err) => err instanceof ToolError && /^No such round/.test(err.message), tool);
    const perRound = TOOLS.filter((t) => t !== 'list_rounds');

    assert.deepEqual(await tools.list_rounds.run(stranger, {}), { rounds: [] });
    for (const tool of perRound) await refused(stranger, tool, shared.id);

    await repo.createGrant({ roundId: shared.id, ownerTenantId: owner, userId: stranger.userId, role: 'editor' });
    assert.deepEqual((await tools.list_rounds.run(stranger, {})).rounds.map((r) => [r.id, r.role]), [[shared.id, 'editor']]);
    assert.equal((await tools.get_game.run(stranger, args(shared.id))).title, 'Azul');
    assert.equal((await tools.list_games.run(stranger, { roundId: shared.id })).total, 1);
    for (const tool of perRound) await refused(stranger, tool, secret.id);
    await repo.deleteGrant(shared.id, stranger.userId);
    for (const tool of perRound) await refused(stranger, tool, shared.id);
  });
};
