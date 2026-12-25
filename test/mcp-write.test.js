'use strict';

/*
 * The MCP tools that write (#1898). The claim under test is "the same as in the
 * app": one evening, one game and one correction are made twice, once through the
 * route the UI calls and once through the tool, and the stored rows are compared.
 * The rest is what a tool must refuse, and that a refusal leaves nothing behind.
 */

process.env.ACCOUNTS_ENABLED = 'true';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.APP_BASE_URL = 'https://play.example.test';
process.env.LOG_LEVEL = 'silent';
process.env.BGG_API_TOKEN = 'test-token';
process.env.MAX_ROUNDS_PER_TENANT = '100';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('./helpers');
const repo = require('../lib/repo');
const store = require('../lib/store');
const { makeUser, connect } = require('./support/oauth-client');
const { WRITE_TOOLS } = require('../lib/mcp/tool-names');
const { playedAt } = require('../lib/mcp/write-tools');

async function call(token, name, args = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(res.status, 200, res.text);
  const { result, error } = JSON.parse(/^data: (\{.*)$/m.exec(res.text)[1]);
  if (error) return { error: error.message };
  return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
}
async function person(write = true) {
  const user = await makeUser();
  const { tokens } = await connect(user, { write });
  const api = async (method, path, body) => {
    const res = await request(app)[method](`/api${path}`).set('Authorization', user.bearer).send(body);
    assert.ok(res.status < 400, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  return { user, token: tokens.access_token, api };
}

const realFetch = global.fetch;
let bggDown = false;
const thing = (id) => (id === '404' ? '<items></items>' : `<items><item type="boardgame" id="${id}">
  <thumbnail>https://cf.geekdo-images.com/${id}.jpg</thumbnail><name type="primary" value="Game ${id}"/>
  <minplayers value="2"/><maxplayers value="5"/><minplaytime value="30"/><maxplaytime value="60"/><minage value="10"/>
  <link type="boardgamecategory" id="1" value="City"/><statistics><ratings><average value="7"/><averageweight value="2.5"/></ratings></statistics>
</item></items>`);

let ann;
let reader;
let rid;
let seat;
let games;
let tag;
before(async () => {
  global.fetch = async (url) => {
    if (bggDown) throw new Error('down');
    return new Response(thing(new URL(url).searchParams.get('id')), { status: 200 });
  };
  [ann, reader] = [await person(), await person(false)];
});
after(() => { global.fetch = realFetch; });

beforeEach(async () => {
  bggDown = false;
  const round = await ann.api('post', '/rounds', { name: 'Group', members: ['Ben', 'Sam', 'Sam'], ownerSeat: true });
  rid = round.id;
  seat = Object.fromEntries(round.members.map((m, i) => [m.name + (m.name === 'Sam' ? i : ''), m.id]));
  tag = await ann.api('post', `/rounds/${rid}/tags`, { name: 'Family' });
  games = {};
  for (const title of ['Azul', 'Brass']) games[title] = (await ann.api('post', `/rounds/${rid}/games`, { title, minPlayers: 2, maxPlayers: 4 })).id;
});
const stored = () => store.data.rounds.find((r) => r.id === rid);
const last = (rows) => rows[rows.length - 1];
const snapshot = () => JSON.stringify([stored(), store.data.feedEvents]);

// Everything but the ids minted and the clock read by the two separate requests.
function normal(value) {
  const ids = new Map();
  return JSON.parse(JSON.stringify(value)
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (at) => (Math.abs(Date.now() - Date.parse(at)) < 60000 ? 'NOW' : at))
    .replace(/"([0-9a-f]{12,}|[0-9a-f-]{36})"/g, (m, one) => {
      if (Object.values(seat).includes(one) || Object.values(games).includes(one) || one === tag.id) return m;
      if (!ids.has(one)) ids.set(one, `"#${ids.size}"`);
      return ids.get(one);
    }));
}
const feedOf = (user) => (store.data.feedEvents || []).filter((e) => e.uid === user.id);

/* ------------------------------ the same as in the app ------------------------------ */

test('log_past_session stores exactly what logging it in the app stores', async () => {
  const day = '2026-03-14';
  const made = await ann.api('post', `/rounds/${rid}/sessions`, {
    gameId: games.Azul, playedOn: playedAt(day), memberIds: [seat.Ben, seat.Sam2], guests: ['Gus'], durationMinutes: 75,
  });
  await ann.api('post', `/rounds/${rid}/sessions/${made.session.id}/finish`, { winnerIds: [made.guests[0].id, seat.Ben] });
  const viaApp = last(stored().sessions);
  const activitiesBefore = stored().activities.length;
  const feedBefore = feedOf(ann.user).length;

  const out = await call(ann.token, 'log_past_session', {
    roundId: rid, gameId: games.Azul, playedOn: day, members: ['ben', seat.Sam2], guests: ['Gus'], winners: ['gus', 'Ben'], durationMinutes: 75,
  });
  assert.equal(out.error, undefined);
  const viaTool = last(stored().sessions);
  assert.notEqual(viaTool.id, viaApp.id);
  assert.deepEqual(normal(viaTool), normal(viaApp));
  assert.equal(feedOf(ann.user).length, feedBefore, 'a logged evening is no news in the feed, as in the app');
  assert.equal(stored().activities.length, activitiesBefore, 'and no line of its own in the Chronik log');
  assert.deepEqual([out.date.slice(0, 10), out.outcome, out.ending, [...out.winners].sort(), out.durationMinutes],
    [day, 'played', 'won', ['Ben', 'Gus'], 75]);
});

test('log_past_session: an ending instead of winners, or neither', async () => {
  const log = (over) => call(ann.token, 'log_past_session', { roundId: rid, gameId: games.Azul, playedOn: '2026-03-14', members: ['Ben'], ...over });
  assert.equal((await log({ ending: 'lost' })).ending, 'lost');
  assert.equal(last(stored().sessions).ending, 'lost');
  assert.equal((await log({})).ending, 'unrecorded');
});

test('add_game stores exactly what the add-game dialog stores, playing time and feed line included', async () => {
  const before = feedOf(ann.user).length;
  await ann.api('post', `/rounds/${rid}/games`, {
    title: 'Game 11', minPlayers: 2, maxPlayers: 5, tagIds: [tag.id], ownerIds: [seat[ann.user.username]],
    sourceProvider: 'bgg', sourceExternalId: '11', sourceUrl: 'https://boardgamegeek.com/boardgame/11', imageUrl: 'https://cf.geekdo-images.com/11.jpg',
  });
  const viaApp = last(stored().games);
  await ann.api('patch', `/rounds/${rid}/games/${viaApp.id}`, { playtimeOverride: { min: 40, max: 50 } });
  const out = await call(ann.token, 'add_game', { roundId: rid, bggId: '12', tags: ['family'], minPlaytime: 40, maxPlaytime: 50 });
  assert.equal(out.error, undefined);
  const viaTool = last(stored().games);
  const as11 = (g) => JSON.parse(JSON.stringify(g).replaceAll('Game 12', 'Game 11').replaceAll('/12', '/11').replace('"externalId":"12"', '"externalId":"11"'));
  assert.deepEqual(normal(as11(viaTool)), normal(viaApp));
  assert.equal(feedOf(ann.user).length - before, 2, 'both were announced to friends');
  assert.deepEqual([out.title, out.minPlayers, out.maxPlayers, out.minPlaytime, out.maxPlaytime, out.complexity, out.bggId, out.tags],
    ['Game 12', 2, 5, 40, 50, 2.5, '12', ['Family']]);
});

test('add_game keeps the person\'s own default owners', async () => {
  const mine = stored().members.find((m) => m.userId === ann.user.id);
  mine.ownerPreset = [seat.Ben];
  const out = await call(ann.token, 'add_game', { roundId: rid, title: 'Catan', minPlayers: 3, maxPlayers: 4 });
  assert.deepEqual(out.owners, ['Ben']);
  assert.deepEqual(stored().members.find((m) => m.userId === ann.user.id).ownerPreset, [seat.Ben]);
});

test('update_game changes what it was given and nothing else', async () => {
  const before = structuredClone(stored().games.find((g) => g.id === games.Azul));
  const out = await call(ann.token, 'update_game', { roundId: rid, gameId: games.Azul, maxPlayers: 6, tags: ['Family'], minPlaytime: 45, maxPlaytime: 45 });
  assert.deepEqual([out.maxPlayers, out.tags, out.minPlaytime, out.maxPlaytime], [6, ['Family'], 45, 45]);
  assert.deepEqual(stored().games.find((g) => g.id === games.Azul),
    { ...before, maxPlayers: 6, tagIds: [tag.id], playtimeOverride: { min: 45, max: 45 } });
  assert.equal((await call(ann.token, 'update_game', { roundId: rid, gameId: games.Azul, tags: [] })).tags, undefined);
});

test('update_game links to BoardGameGeek without touching an uploaded photo or an existing link', async () => {
  const row = (title) => stored().games.find((g) => g.id === games[title]);
  row('Azul').image = '/uploads/ours.jpg';
  await call(ann.token, 'update_game', { roundId: rid, gameId: games.Azul, bggId: '21' });
  assert.deepEqual([row('Azul').image, row('Azul').source.externalId, row('Azul').weight, row('Azul').title], ['/uploads/ours.jpg', '21', 2.5, 'Azul']);
  await call(ann.token, 'update_game', { roundId: rid, gameId: games.Brass, bggId: '22' });
  assert.equal(row('Brass').image, 'https://cf.geekdo-images.com/22.jpg');
  assert.match((await call(ann.token, 'update_game', { roundId: rid, gameId: games.Brass, bggId: '23' })).error, /linked to BoardGameGeek id 22/);
  assert.equal(row('Brass').source.externalId, '22');
});

/* --------------------------------- what is refused ---------------------------------- */

test('a refusal names the way out and leaves nothing behind', async () => {
  await ann.api('post', `/rounds/${rid}/games`, { title: 'Wished', minPlayers: 1, maxPlayers: 4, wish: true });
  const wished = last(stored().games).id;
  const evening = { roundId: rid, gameId: games.Azul, playedOn: '2026-03-14', members: ['Ben'] };
  const add = { roundId: rid, title: 'Catan', minPlayers: 3, maxPlayers: 4 };
  const fix = { roundId: rid, gameId: games.Azul };
  const tomorrow = new Date(Date.now() + 40 * 3600e3).toISOString().slice(0, 10);
  const cases = [
    ['log_past_session', { ...evening, members: ['Sam'] }, new RegExp(`More than one member.*${seat.Sam2}.*${seat.Sam3}`)],
    ['log_past_session', { ...evening, members: ['Zoe'] }, /No member "Zoe".*Ben.*guests/],
    ['log_past_session', { ...evening, members: [] }, /members/],
    ['log_past_session', { ...evening, winners: [seat.Sam2] }, /No player of this session/],
    ['log_past_session', { ...evening, winners: ['Ben'], ending: 'lost' }, /not both/],
    ['log_past_session', { ...evening, guests: ['ben'] }, /is a member/],
    ['log_past_session', { ...evening, guests: ['Gus', 'gus'] }, /Two guests/],
    ['log_past_session', { ...evening, playedOn: tomorrow }, /future/],
    ['log_past_session', { ...evening, playedOn: '2026-02-30' }, /not a date/],
    ['log_past_session', { ...evening, playedOn: '1999-01-01' }, /Invalid playedOn/],
    ['log_past_session', { ...evening, gameId: wished }, /wishlist/],
    ['log_past_session', { ...evening, gameId: 'nope' }, /No such game/],
    ['log_past_session', { ...evening, durationMinutes: 0 }, /durationMinutes/],
    ['add_game', { ...add, title: ' azul ' }, new RegExp(`already has "Azul" \\(${games.Azul}, active\\)`)],
    ['add_game', { ...add, title: 'Wished' }, /wishlist/],
    ['add_game', { roundId: rid, title: 'Catan' }, /Still needed: minPlayers, maxPlayers/],
    ['add_game', { ...add, tags: ['Party'] }, /No tag "Party".*Family/],
    ['add_game', { ...add, maxPlayers: 2 }, /maxPlayers/],
    ['add_game', { ...add, minPlaytime: 30 }, /together/],
    ['add_game', { ...add, minPlaytime: 30, maxPlaytime: 20 }, /below/],
    ['add_game', { ...add, bggId: '404' }, /no game with this id/],
    ['add_game', { ...add, bggId: '../x' }, /number/],
    ['update_game', fix, /Nothing to change/],
    ['update_game', { ...fix, minPlayers: 9 }, /maxPlayers/],
    ['update_game', { ...fix, retired: true }, /retired/],
    ['update_game', { ...fix, gameId: 'nope', title: 'x' }, /No such game/],
  ];
  const was = snapshot();
  for (const [tool, args, expected] of cases) {
    assert.match((await call(ann.token, tool, args)).error || 'NO ERROR', expected, `${tool} ${JSON.stringify(args)}`);
    assert.equal(snapshot(), was, `${tool} ${JSON.stringify(args)} changed something`);
  }
  bggDown = true;
  assert.match((await call(ann.token, 'add_game', { ...add, bggId: '31' })).error, /cannot be reached/);
  assert.equal(snapshot(), was);
});

test('a connection that may only read cannot use any write tool', async () => {
  const round = await reader.api('post', '/rounds', { name: 'R', members: ['Kim'] });
  const game = await reader.api('post', `/rounds/${round.id}/games`, { title: 'Azul', minPlayers: 2, maxPlayers: 4 });
  const args = {
    add_game: { roundId: round.id, title: 'Catan', minPlayers: 3, maxPlayers: 4 },
    update_game: { roundId: round.id, gameId: game.id, title: 'Changed' },
    log_past_session: { roundId: round.id, gameId: game.id, playedOn: '2026-03-14', members: ['Kim'] },
  };
  assert.deepEqual(Object.keys(args), WRITE_TOOLS, 'a new write tool needs its line here');
  const row = () => JSON.stringify(store.data.rounds.find((r) => r.id === round.id));
  const was = row();
  for (const tool of WRITE_TOOLS) assert.match((await call(reader.token, tool, args[tool])).error, /may only read/, tool);
  assert.equal(row(), was);
});

test('the round\'s size limit is the app\'s', async () => {
  process.env.MAX_GAMES_PER_ROUND = '2';
  let out;
  try { out = await call(ann.token, 'add_game', { roundId: rid, title: 'Catan', minPlayers: 3, maxPlayers: 4 }); } finally { delete process.env.MAX_GAMES_PER_ROUND; }
  assert.match(out.error, /round is full/);
  assert.equal(stored().games.length, 2);
});

test('a shared round: the guest writes under their own name, and the role table still decides', async () => {
  const bob = await person();
  await repo.createGrant({ roundId: rid, ownerTenantId: ann.user.tenantId, userId: bob.user.id, role: 'editor' });
  assert.equal((await call(bob.token, 'add_game', { roundId: rid, title: 'Catan', minPlayers: 3, maxPlayers: 4 })).title, 'Catan');
  assert.equal(last(stored().games).title, 'Catan', 'in the owner\'s round');
  assert.equal(last(feedOf(bob.user)).title, 'Catan', 'announced as Bob\'s doing');
  // No role is too low for these three today; the check must hold for the day one is.
  const access = require('../lib/round-access').COMPILED.find((r) => r.method === 'POST' && r.path === '/games');
  const real = access.capability;
  access.capability = 'round.delete';
  try {
    assert.match((await call(bob.token, 'add_game', { roundId: rid, title: 'Risk', minPlayers: 2, maxPlayers: 6 })).error, /role/);
  } finally { access.capability = real; }
  assert.equal(last(stored().games).title, 'Catan');
});

/* ---------------------------------- a write cut short -------------------------------- */

test('when only the second half fails, the answer says what exists and not to repeat it', async () => {
  const real = repo.forTenant;
  const broken = (method) => { repo.forTenant = (t) => ({ ...real(t), [method]: async () => { throw new Error('disk "secret" full'); } }); };
  try {
    broken('finishSession');
    const log = await call(ann.token, 'log_past_session', { roundId: rid, gameId: games.Azul, playedOn: '2026-03-14', members: ['Ben'], winners: ['Ben'] });
    assert.match(log.error, new RegExp(`was logged \\(${last(stored().sessions).id}\\).*Do not repeat`));
    broken('updateGame');
    const add = await call(ann.token, 'add_game', { roundId: rid, title: 'Catan', minPlayers: 3, maxPlayers: 4, minPlaytime: 60, maxPlaytime: 60 });
    assert.match(add.error, new RegExp(`was added \\(${last(stored().games).id}\\).*Do not repeat`));
    broken('createGame');
    const none = await call(ann.token, 'add_game', { roundId: rid, title: 'Risk', minPlayers: 2, maxPlayers: 6 });
    assert.equal(none.error, 'Internal error. Try again later.');
  } finally { repo.forTenant = real; }
});

test('an id cannot steer the internal call to another route', async () => {
  const { callApi } = require('../lib/mcp/api');
  const ctx = { userId: ann.user.id, tenantId: ann.user.tenantId, repo: repo.forTenant(ann.user.tenantId) };
  const was = snapshot();
  const res = await callApi(ctx, 'PATCH', [rid, 'games', `x/../${games.Azul}`], { title: 'Hijacked' });
  assert.deepEqual([res.status, res.body.error], [404, 'Game not found']);
  await assert.rejects(callApi(ctx, 'POST', [`${rid}/games/${games.Azul}/retire?x=`], {}), /no such internal route/);
  await assert.rejects(callApi(ctx, 'DELETE', [rid], {}), /no such internal route/);
  assert.equal(snapshot(), was);
});

test('playedAt: the day given is the day stored from Hawaii to New Zealand, and today is now', () => {
  for (const day of ['2026-01-15', '2026-07-15']) {
    for (const timeZone of ['Pacific/Honolulu', 'Europe/Berlin', 'Pacific/Auckland']) {
      assert.equal(new Date(playedAt(day)).toLocaleDateString('en-CA', { timeZone }), day, `${day} ${timeZone}`);
    }
  }
  // 00:30 on the 25th in Berlin is still the 24th in UTC.
  const now = Date.parse('2026-12-24T23:30:00Z');
  assert.equal(playedAt('2026-12-25', now), '2026-12-24T23:30:00.000Z');
  assert.throws(() => playedAt('2026-12-26', now), /future/);
});
