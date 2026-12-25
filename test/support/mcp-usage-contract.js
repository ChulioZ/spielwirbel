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
    await call(dayAgo(1), 'log_past_session');
    await call(dayAgo(0), 'drop_everything');
    const now = await figures();
    const d = (k) => now[k] - before[k];
    assert.deepEqual(
      { week: d('callsWeek'), month: d('callsMonth'), total: d('callsTotal'), failed: d('failedMonth'), reads: d('readsMonth'), writes: d('writesMonth') },
      { week: 5, month: 7, total: 8, failed: 1, reads: 6, writes: 1 },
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
    const own = `t-${uniq()}`;
    const stranger = { userId: `u-${uniq()}`, tenantId: own, repo: repo.forTenant(own) };
    const args = (roundId) => ({
      roundId, gameId: game.id, sessionId: 'x', ratings: [{ gameId: game.id, rating: 5 }], title: 'Mine', minPlayers: 2, maxPlayers: 4, playedOn: '2026-01-02', members: ['Bo'],
    });
    const refused = async (ctx, tool, roundId) => assert.rejects(tools[tool].run(ctx, args(roundId)),
      (err) => err instanceof ToolError && /^No such round/.test(err.message), tool);
    const perRound = TOOLS.filter((t) => t !== 'list_rounds' && t !== 'list_open_votes');

    assert.deepEqual(await tools.list_rounds.run(stranger, {}), { rounds: [] });
    for (const tool of perRound) await refused(stranger, tool, shared.id);

    await repo.createGrant({ roundId: shared.id, ownerTenantId: owner, userId: stranger.userId, role: 'editor' });
    assert.deepEqual((await tools.list_rounds.run(stranger, {})).rounds.map((r) => [r.id, r.role]), [[shared.id, 'editor']]);
    assert.equal((await tools.get_game.run(stranger, args(shared.id))).title, 'Azul');
    assert.equal((await tools.list_games.run(stranger, { roundId: shared.id })).total, 1);
    // The writes land in the owner's round, through the app's own routes.
    assert.equal((await tools.add_game.run(stranger, args(shared.id))).title, 'Mine');
    assert.equal((await tools.update_game.run(stranger, { ...args(shared.id), title: 'Azul 2' })).title, 'Azul 2');
    const logged = await tools.log_past_session.run(stranger, { ...args(shared.id), guests: ['Gus'], winners: ['Gus'] });
    assert.deepEqual([logged.date.slice(0, 10), logged.winners], ['2026-01-02', ['Gus']]);
    const vote = await tools.start_vote.run(stranger, { ...args(shared.id), guests: ['Gus'], filters: { maxPlaytime: 60 } });
    assert.deepEqual([vote.outcome, vote.candidates.length, vote.filtersNotApplied], ['open', 2, ['maxPlaytime']]);
    const open = await tools.list_open_votes.run(stranger, {});
    assert.deepEqual(open.votes.map((v) => [v.roundId, v.sessionId, v.you]), [[shared.id, vote.id, 'not taking part']]);
    const live = await tools.start_session.run(stranger, { ...args(shared.id), guests: ['Gus'] });
    const ended = await tools.finish_session.run(stranger, { ...args(shared.id), sessionId: live.id, winners: ['Bo'] });
    assert.deepEqual([live.outcome, ended.id, ended.outcome, ended.winners], ['open', live.id, 'played', ['Bo']]);
    const inRound = await repo.forTenant(owner).getRound(shared.id);
    assert.deepEqual([inRound.games.map((g) => g.title).sort(), inRound.sessions.length], [['Azul 2', 'Mine'], 3]);
    for (const tool of perRound) await refused(stranger, tool, secret.id);
    const untouched = await repo.forTenant(owner).getRound(secret.id);
    assert.deepEqual([untouched.games, untouched.sessions], [[], []]);
    await repo.deleteGrant(shared.id, stranger.userId);
    for (const tool of perRound) await refused(stranger, tool, shared.id);
  });
};
