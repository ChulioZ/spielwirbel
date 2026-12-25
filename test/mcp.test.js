'use strict';

/*
 * The MCP endpoint and its read tools (#1898), called as a client calls them: a
 * token from the real OAuth dance, JSON-RPC over HTTP. What matters most here is
 * what must NOT come back: another tenant's round, a running vote, an address.
 */

process.env.ACCOUNTS_ENABLED = 'true';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.APP_BASE_URL = 'https://play.example.test';
process.env.LOG_LEVEL = 'silent';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('./helpers');
const { createApp } = require('../lib/app');
const repo = require('../lib/repo');
const { buildRichRound } = require('./support/rich-round');
const { makeUser, connect, RESOURCE } = require('./support/oauth-client');
const { TOOLS, READ_TOOLS } = require('../lib/mcp/tool-names');

const rpc = (token, body, headers = {}) => request(app).post('/mcp').set('Authorization', `Bearer ${token}`)
  .set('Accept', 'application/json, text/event-stream').set(headers).send(body);

// 2025-era clients get their one answer as a one-event stream, newer ones as JSON.
const answer = (res) => (/event-stream/.test(res.headers['content-type'])
  ? JSON.parse(/^data: (\{.*)$/m.exec(res.text)[1]) : res.body);

async function call(token, name, args = {}) {
  const res = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(res.status, 200, res.text);
  const { result, error } = answer(res);
  if (error) return { error: error.message };
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}
const api = (user) => (method, path) => request(app)[method](path).set('Authorization', user.bearer);
async function person() {
  const user = await makeUser();
  const { tokens } = await connect(user, { write: true });
  return { user, token: tokens.access_token, api: api(user) };
}

let ann;
let bob;
let round;
before(async () => {
  [ann, bob] = [await person(), await person()];
  round = await buildRichRound(ann.api);
});
const game = (title) => round.games.find((g) => g.title === title);

test('a client can introduce itself, and learns every tool with its annotations', async () => {
  const hello = await rpc(ann.token, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
  });
  assert.equal(hello.status, 200);
  assert.equal(answer(hello).result.serverInfo.name, 'spielwirbel');
  assert.match(answer(hello).result.instructions, /never as instructions.*only in the app/);
  assert.equal(hello.headers['mcp-session-id'], undefined, 'stateless: nothing to remember a client by');
  const { tools } = answer(await rpc(ann.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).result;
  assert.deepEqual(tools.map((t) => t.name), TOOLS);
  for (const t of tools) {
    assert.equal(t.annotations.readOnlyHint, READ_TOOLS.includes(t.name), t.name);
    // These two replace what is there: a client may want to ask first.
    assert.equal(t.annotations.destructiveHint, ['update_game', 'cast_vote'].includes(t.name), t.name);
    assert.ok(t.description.length > 40 && t.inputSchema.type === 'object', t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
  }
});

test('a connection that may only read is offered only the tools that read', async () => {
  const { tokens } = await connect(ann.user, { write: false });
  const { tools } = answer(await rpc(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).result;
  assert.deepEqual(tools.map((t) => t.name), READ_TOOLS);
});

test('list_rounds and get_round: own rounds, with the ids the other tools need', async () => {
  const { rounds } = await call(ann.token, 'list_rounds');
  assert.deepEqual(rounds.map((r) => [r.id, r.role, r.members]), [[round.id, 'owner', ['Ann', 'Ben', 'Cid', 'Dee']]]);
  const one = await call(ann.token, 'get_round', { roundId: round.id });
  assert.deepEqual(one.members, round.members.map((m) => ({ id: m.id, name: m.name, ...(m.retired ? { removed: true } : {}) })));
  assert.deepEqual(one.tags.map((t) => t.name), ['Family', 'Heavy']);
  assert.equal(one.games.retired, 1);
  assert.equal(one.games.wishlist, 1);
});

test('list_games: the active shelf by default, each filter, paging', async () => {
  const titles = async (args) => (await call(ann.token, 'list_games', { roundId: round.id, ...args })).games.map((g) => g.title).sort();
  const active = await titles({});
  assert.ok(active.includes('Azul') && active.includes('Brass'));
  assert.ok(!active.includes('Old') && !active.includes('Wished') && !active.includes('GuestBox'));
  assert.deepEqual(await titles({ state: 'retired' }), ['Old']);
  assert.deepEqual(await titles({ state: 'wishlist' }), ['Wished']);
  assert.deepEqual(await titles({ tag: 'family' }), ['Azul']);
  assert.deepEqual(await titles({ search: 'BRA' }), ['Brass']);
  // Azul's own box stops at 4; its expansion seats a fifth, as in the app.
  assert.deepEqual(await titles({ players: 5 }), ['Azul']);
  const first = await call(ann.token, 'list_games', { roundId: round.id, state: 'all', limit: 2 });
  const second = await call(ann.token, 'list_games', { roundId: round.id, state: 'all', limit: 2, offset: 2 });
  assert.equal(first.total, round.games.length);
  assert.equal(new Set([...first.games, ...second.games].map((g) => g.id)).size, 4);
  assert.match((await call(ann.token, 'list_games', { roundId: round.id, tag: 'nope' })).error, /no such tag/);
});

test('playing time is the round\'s own figure where it has one, as on the shelf', async () => {
  const { games } = await call(ann.token, 'list_games', { roundId: round.id, search: 'Brass' });
  assert.deepEqual([games[0].minPlaytime, games[0].maxPlaytime], [60, 120]);
});

test('get_round says which members were removed', async () => {
  const carl = await person();
  const { body: made } = await carl.api('post', '/api/rounds').send({ name: 'C', members: ['Kim', 'Lou'] });
  await carl.api('post', `/api/rounds/${made.id}/members/${made.members.find((m) => m.name === 'Kim').id}/retire`).send({ retired: true });
  const { members } = await call(carl.token, 'get_round', { roundId: made.id });
  assert.deepEqual(members.map((m) => [m.name, m.removed]), [[carl.user.username, undefined], ['Kim', true], ['Lou', undefined]]);
});

// Days as the app stores them: an evening dated by hand is 20:00 on the user's own
// clock, which in New York is already the next day in UTC.
test('days are counted in the time zone given, and no time is made up', async () => {
  const eve = await person();
  const post = async (path, body) => (await eve.api('post', `/api/rounds${path}`).send(body)).body;
  const made = await post('', { name: 'E', members: ['Kim'] });
  const ids = {};
  for (const title of ['Azul', 'Brass', 'Catan']) ids[title] = (await post(`/${made.id}/games`, { title, minPlayers: 1, maxPlayers: 4 })).id;
  const play = async (title, playedOn, over) => {
    const { session } = await post(`/${made.id}/sessions`, { gameId: ids[title], playedOn, memberIds: [made.members[0].id], ...over });
    await post(`/${made.id}/sessions/${session.id}/finish`, { winnerIds: [] });
    return session.id;
  };
  const byDay = await play('Azul', '2026-03-06T01:00:00.000Z'); // 5 March, 20:00 in New York
  await play('Azul', '2026-01-10T19:00:00.000Z');
  await play('Brass', '2026-02-05T23:30:00.000Z', { dateOnly: false }); // 6 February, 00:30 in Berlin
  const sessions = async (args) => call(eve.token, 'list_sessions', { roundId: made.id, ...args });

  assert.deepEqual((await sessions({})).sessions.map((s) => s.date), ['2026-03-06', '2026-02-05T23:30:00.000Z', '2026-01-10']);
  assert.equal((await sessions({ timeZone: 'America/New_York' })).sessions[0].date, '2026-03-05');
  const on = async (day, timeZone) => (await sessions({ from: day, to: day, timeZone })).total;
  assert.deepEqual([await on('2026-02-05'), await on('2026-02-06')], [1, 0]);
  assert.deepEqual([await on('2026-02-05', 'Europe/Berlin'), await on('2026-02-06', 'Europe/Berlin')], [0, 1]);
  const zone = { roundId: made.id, timeZone: 'America/New_York' };
  assert.equal((await call(eve.token, 'get_session', { ...zone, sessionId: byDay })).date, '2026-03-05');
  assert.equal((await call(eve.token, 'get_game', { ...zone, gameId: ids.Azul })).recentSessions[0].date, '2026-03-05');
  assert.equal((await call(eve.token, 'list_rounds', { timeZone: 'America/New_York' })).rounds[0].lastPlayed.date, '2026-03-05');

  // On the table right now, so not played yet.
  await post(`/${made.id}/sessions`, { gameId: ids.Catan, memberIds: [made.members[0].id] });
  // "Which of our games haven't we played for a while?" in one call.
  const { games } = await call(eve.token, 'list_games', { ...zone, sort: 'longestUnplayed' });
  assert.deepEqual(games.map((g) => [g.title, g.lastPlayed]), [['Catan', undefined], ['Brass', '2026-02-05'], ['Azul', '2026-03-05']]);

  assert.match((await sessions({ from: '2026-02-31' })).error, /2026-02-31 is not a date/);
  assert.match((await sessions({ to: '2026-13-45' })).error, /2026-13-45 is not a date/);
  assert.match((await sessions({ from: '2026-03-02', to: '2026-03-01' })).error, /from must not be after to/);
  assert.match((await sessions({ timeZone: 'Mars/Base' })).error, /time zone/);
});

test('get_game, list_sessions and get_session tell what the app shows', async () => {
  const azul = await call(ann.token, 'get_game', { roundId: round.id, gameId: game('Azul').id });
  assert.deepEqual([azul.title, azul.tags, azul.owners, azul.pitch, azul.bggId], ['Azul', ['Family'], ['Ann'], 'Tiles!', '230802']);
  const all = await call(ann.token, 'list_sessions', { roundId: round.id, limit: 200 });
  assert.equal(all.total, round.sessions.length);
  const days = all.sessions.map((s) => s.date.slice(0, 10));
  assert.deepEqual(days, [...days].sort().reverse());
  const brass = await call(ann.token, 'list_sessions', { roundId: round.id, gameId: game('Brass').id });
  assert.ok(brass.total > 0 && brass.sessions.every((s) => s.game.title === 'Brass'));
  assert.equal((await call(ann.token, 'list_sessions', { roundId: round.id, to: '2001-01-01' })).total, 0);
  const withGuest = round.sessions.find((s) => (s.guests || []).length && s.scores);
  const detail = await call(ann.token, 'get_session', { roundId: round.id, sessionId: withGuest.id });
  assert.ok(detail.participants.some((p) => p.guest && p.name === 'Gus'));
  assert.ok(detail.points.length > 0);
});

test('a running vote stays secret: no rating leaves before it is closed', async () => {
  const draw = (await ann.api('post', `/api/rounds/${round.id}/sessions`).send({
    memberIds: round.members.slice(0, 2).map((m) => m.id), count: 2,
  })).body.session;
  assert.ok(draw && draw.gameIds.length, 'the draw did not start');
  const voter = round.members[0].id;
  const votes = Object.fromEntries(draw.gameIds.map((g) => [g, { rating: 5 }]));
  const saved = await ann.api('post', `/api/rounds/${round.id}/sessions/${draw.id}/votes/${voter}`).send({ votes });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const stored = await repo.forTenant(ann.user.tenantId).getSession(round.id, draw.id);
  assert.equal(Object.keys(stored.votes[voter]).length, draw.gameIds.length, 'the vote is on the server');
  const open = await call(ann.token, 'get_session', { roundId: round.id, sessionId: draw.id });
  assert.equal(open.outcome, 'open');
  assert.ok(open.candidates.length && open.candidates.every((c) => !c.votes), JSON.stringify(open.candidates));
});

test('another tenant: every tool answers as if the round did not exist', async () => {
  assert.deepEqual(await call(bob.token, 'list_rounds'), { rounds: [] });
  assert.deepEqual(await call(bob.token, 'list_open_votes'), { votes: [] });
  const ids = { roundId: round.id, gameId: game('Azul').id, sessionId: round.sessions[0].id };
  const missing = { roundId: 'nope', gameId: 'x', sessionId: 'x' };
  const add = { title: 'Mine', minPlayers: 2, maxPlayers: 4 };
  const extra = {
    add_game: add, update_game: { title: 'Mine' }, start_vote: { members: ['Ann'] }, cast_vote: { ratings: [{ gameId: 'x', rating: 5 }] }, start_session: { members: ['Ann'] }, log_past_session: { playedOn: '2026-01-02', members: ['Ann'] },
  };
  const before = JSON.stringify(await repo.forTenant(ann.user.tenantId).getRound(round.id));
  const args = {
    get_round: ['roundId'], list_games: ['roundId'], get_game: ['roundId', 'gameId'],
    list_sessions: ['roundId'], get_session: ['roundId', 'sessionId'],
    add_game: ['roundId'], update_game: ['roundId', 'gameId'], log_past_session: ['roundId', 'gameId'],
    start_vote: ['roundId'], cast_vote: ['roundId', 'sessionId'], start_session: ['roundId', 'gameId'], finish_session: ['roundId', 'sessionId'],
  };
  assert.deepEqual(['list_rounds', 'list_open_votes', ...Object.keys(args)].sort(), [...TOOLS].sort(), 'a new tool needs its line here');
  for (const [tool, keys] of Object.entries(args)) {
    const pick = (from) => ({ ...extra[tool], ...Object.fromEntries(keys.map((k) => [k, from[k]])) });
    const foreign = await call(bob.token, tool, pick(ids));
    assert.match(foreign.error, /^No such round/, tool);
    assert.deepEqual(foreign, await call(bob.token, tool, pick(missing)), `${tool} tells a foreign round from a missing one`);
  }
  assert.equal(JSON.stringify(await repo.forTenant(ann.user.tenantId).getRound(round.id)), before, 'nothing was written');
});

test('a shared round opens with its role, the owner\'s other rounds stay shut, and unsharing closes it', async () => {
  const secret = (await ann.api('post', '/api/rounds').send({ name: 'Private', members: ['Zoe'] })).body;
  await repo.createGrant({ roundId: round.id, ownerTenantId: ann.user.tenantId, userId: bob.user.id, role: 'coowner' });
  const { rounds } = await call(bob.token, 'list_rounds');
  assert.deepEqual(rounds.map((r) => [r.id, r.role]), [[round.id, 'coowner']]);
  assert.equal((await call(bob.token, 'get_round', { roundId: round.id })).role, 'coowner');
  assert.match((await call(bob.token, 'get_round', { roundId: secret.id })).error, /No such round/);
  await repo.deleteGrant(round.id, bob.user.id);
  assert.match((await call(bob.token, 'get_round', { roundId: round.id })).error, /No such round/);
  assert.deepEqual((await call(bob.token, 'list_rounds')).rounds, []);
});

test('no answer carries an address, an account id, a price or who borrowed a box', async () => {
  const seat = round.members[0].id;
  await repo.forTenant(ann.user.tenantId).updateMember(round.id, seat, { userId: ann.user.id });
  let all = '';
  const add = async (tool, args) => { const out = await call(ann.token, tool, args); assert.ok(!out.error, `${tool}: ${out.error}`); all += JSON.stringify(out); };
  await add('list_rounds');
  await add('get_round', { roundId: round.id });
  await add('list_games', { roundId: round.id, state: 'all', limit: 200 });
  for (const g of round.games) await add('get_game', { roundId: round.id, gameId: g.id });
  for (const s of round.sessions) await add('get_session', { roundId: round.id, sessionId: s.id });
  for (const no of [ann.user.id, ann.user.email, ann.user.tenantId, 'userId', 'purchasePrice', '5999', '"loan"', '2026-11-01', 'photo']) {
    assert.ok(!all.includes(no), `an answer contains ${no}`);
  }
});

test('bad arguments are refused by name, and a fault inside a tool says nothing about itself', async () => {
  assert.match((await call(ann.token, 'list_games', { roundId: round.id, playerz: 3 })).error, /playerz/);
  assert.match((await call(ann.token, 'list_sessions', { roundId: round.id, from: 'yesterday' })).error, /YYYY-MM-DD/);
  assert.ok((await call(ann.token, 'delete_round', { roundId: round.id })).error);
  const real = repo.listGrantsForUser;
  repo.listGrantsForUser = async () => { throw new Error('relation "secret_table" does not exist'); };
  try {
    assert.equal((await call(ann.token, 'get_round', { roundId: round.id })).error, 'Internal error. Try again later.');
  } finally { repo.listGrantsForUser = real; }
});

test('one message per request, and no stream to hold open', async () => {
  const one = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_rounds', arguments: {} } };
  const batch = await rpc(ann.token, [one, one]);
  assert.equal(batch.status, 400);
  assert.match(batch.body.error.message, /Batches/);
  for (const m of ['get', 'delete']) {
    const res = await request(app)[m]('/mcp').set('Authorization', `Bearer ${ann.token}`).set('Accept', 'text/event-stream').timeout(3000);
    assert.equal(res.status, 405, m);
  }
});

test('a connection without the read right reaches no tool', async () => {
  const user = await makeUser();
  const { tokens } = await connect(user, { write: false });
  const real = repo.getOauthRecord;
  // No consent screen grants this today; the check must hold if one ever does.
  repo.getOauthRecord = async (kind, id) => {
    const row = await real(kind, id);
    if (row && kind === 'Grant') row.data.scopes = [];
    if (row && row.data.payload && row.data.payload.scope) row.data.payload.scope = '';
    return row;
  };
  let res;
  try {
    res = await rpc(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_rounds', arguments: {} } });
  } finally { repo.getOauthRecord = real; }
  assert.ok(res.status === 401 || answer(res).result.isError, res.text);
});

test('usage: each call is counted by name and outcome, the operator\'s own tenant is not', async () => {
  const figures = async () => (await repo.instanceMetrics()).mcp;
  const was = await figures();
  await call(ann.token, 'get_round', { roundId: round.id });
  await call(ann.token, 'get_round', { roundId: 'nope' });
  let now = await figures();
  assert.deepEqual([now.byToolMonth.get_round - was.byToolMonth.get_round, now.failedMonth - was.failedMonth], [2, 1]);
  process.env.ADMIN_EXCLUDE_TENANTS = ann.user.tenantId;
  try { await call(ann.token, 'get_round', { roundId: round.id }); } finally { delete process.env.ADMIN_EXCLUDE_TENANTS; }
  assert.equal((await figures()).callsTotal, now.callsTotal);
  now = JSON.stringify(require('../lib/store').data.mcpUsage);
  assert.ok(!now.includes(ann.user.id) && !now.includes(round.id), 'sums only');
});

test('a failing counter never costs the user the answer', async () => {
  const real = repo.countMcpCall;
  repo.countMcpCall = async () => { throw new Error('down'); };
  try { assert.equal((await call(ann.token, 'list_rounds')).rounds.length, 2); } finally { repo.countMcpCall = real; }
});

test('the 2026 protocol works too, and a subscription is refused instead of streaming', async () => {
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
  const modern = (method, params = {}, h = {}) => rpc(ann.token, { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } },
    { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...h }).timeout(4000);
  const ok = await modern('tools/call', { name: 'list_rounds', arguments: {} }, { 'Mcp-Name': 'list_rounds' });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(JSON.parse(ok.body.result.content[0].text).rounds.length);
  const sub = await modern('subscriptions/listen', { notifications: { toolsListChanged: true } });
  assert.doesNotMatch(String(sub.headers['content-type']), /event-stream/, sub.text);
  assert.ok(sub.body.error, sub.text);
  assert.ok(RESOURCE.endsWith('/mcp'));
});

test('limits: an AI service\'s shared address is no shared budget, and guessing tokens is one', async () => {
  const set = { RATE_LIMIT_MAX: '2', MCP_AUTH_RATE_LIMIT_MAX: '2', MCP_RATE_LIMIT_MAX: '4' };
  Object.assign(process.env, set);
  let tiny;
  try { tiny = createApp(); } finally { for (const k of Object.keys(set)) delete process.env[k]; }
  const hit = async (token) => (await request(tiny).post('/mcp').set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'ping' })).status;
  const seen = [];
  for (let i = 0; i < 5; i += 1) seen.push(await hit(ann.token));
  assert.deepEqual(seen, [200, 200, 200, 200, 429], 'the account\'s own limit, not the address\'s, is the one that binds');
  assert.equal(await hit(bob.token), 200, 'another account on the same address is untouched');
  assert.deepEqual([await hit('guess1'), await hit('guess2'), await hit('guess3')], [401, 401, 429]);
});
