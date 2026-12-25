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
    playedAgain: true, // the app has just logged this very evening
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

test('start_session and finish_session store exactly what playing it in the app stores', async () => {
  const made = await ann.api('post', `/rounds/${rid}/sessions`, { gameId: games.Azul, memberIds: [seat.Ben, seat.Sam2], guests: ['Gus'] });
  const appStarted = structuredClone(last(stored().sessions));
  const quiet = feedOf(ann.user).length;
  await ann.api('post', `/rounds/${rid}/sessions/${made.session.id}/finish`, { winnerIds: [made.guests[0].id, seat.Ben] });
  const viaApp = structuredClone(last(stored().sessions));
  const announced = feedOf(ann.user).length - quiet;

  const out = await call(ann.token, 'start_session', { roundId: rid, gameId: games.Azul, members: ['ben', seat.Sam2], guests: ['Gus'] });
  assert.equal(out.error, undefined);
  assert.deepEqual([out.outcome, out.game.title, out.participants.map((p) => p.name).sort()], ['open', 'Azul', ['Ben', 'Gus', 'Sam']]);
  assert.deepEqual(normal(last(stored().sessions)), normal(appStarted));
  assert.ok(last(stored().sessions).startedPlayingAt, 'the clock runs');

  const before = feedOf(ann.user).length;
  const done = await call(ann.token, 'finish_session', { roundId: rid, sessionId: out.id, winners: ['gus', 'Ben'] });
  assert.deepEqual([done.id, done.outcome, done.ending, [...done.winners].sort()], [out.id, 'played', 'won', ['Ben', 'Gus']]);
  assert.deepEqual(normal(last(stored().sessions)), normal(viaApp));
  assert.equal(feedOf(ann.user).length - before, announced);
  assert.equal(announced, 1, 'played tonight is news for friends, once');
});

// The order of a draw is random, so both draw the whole pool and are compared sorted.
const drawn = () => { const s = structuredClone(last(stored().sessions)); s.gameIds.sort(); return s; };
async function shelf() {
  const make = async (title, over = {}) => { games[title] = (await ann.api('post', `/rounds/${rid}/games`, { title, minPlayers: 2, maxPlayers: 6 })).id; Object.assign(stored().games.find((g) => g.id === games[title]), over); };
  await make('Quick', { minPlaytime: 20, maxPlaytime: 30, weight: 1.5, minAge: 6, tagIds: [tag.id], categories: ['Animals'], mechanics: ['Hand Management'] });
  await make('Long', { minPlaytime: 150, maxPlaytime: 180, weight: 4, minAge: 14, categories: ['Economic'], mechanics: ['Auction'] });
}

test('start_vote stores exactly what the setup screen stores, filters and remembered preset included', async () => {
  await shelf();
  await ann.api('post', `/rounds/${rid}/sessions`, {
    memberIds: [seat.Ben, seat.Sam2], guests: ['Gus'], count: 9, tagIds: [], excludeTagIds: [tag.id],
    metadata: { minPlaytime: 60, weightMin: 2, categories: ['Economic'], excludeMechanics: ['Hand Management'] },
  });
  const [viaApp, preset] = [drawn(), structuredClone(stored().lastSessionFilters)];
  assert.ok(viaApp.gameIds.includes(games.Long) && !viaApp.gameIds.includes(games.Quick));
  stored().sessions.pop();
  stored().lastSessionFilters = null;
  const out = await call(ann.token, 'start_vote', {
    roundId: rid, members: ['ben', seat.Sam2], guests: ['Gus'], count: 9,
    filters: { excludeTags: ['family'], minPlaytime: 60, minComplexity: 2, categories: ['economic'], excludeMechanics: ['hand management'] },
  });
  assert.equal(out.error, undefined);
  assert.deepEqual(normal(drawn()), normal(viaApp));
  assert.deepEqual(stored().lastSessionFilters, preset);
  assert.equal(out.filtersNotApplied, undefined);
  assert.equal(out.voteAt, `https://play.example.test/round/${rid}/session/${out.id}`);
  assert.deepEqual([out.outcome, out.candidates.map((c) => c.id).sort()], ['open', viaApp.gameIds]);
});

test('start_vote: every filter reaches the draw', async () => {
  await shelf();
  // Azul and Brass carry no data, which passes every data filter in the app too.
  const plain = ['Azul', 'Brass'];
  const cases = [
    [{}, [...plain, 'Quick', 'Long']], [{ tags: ['Family'] }, ['Quick']], [{ excludeTags: ['Family'] }, [...plain, 'Long']],
    [{ maxPlaytime: 30 }, [...plain, 'Quick']], [{ minPlaytime: 60 }, [...plain, 'Long']],
    [{ maxComplexity: 2 }, [...plain, 'Quick']], [{ minComplexity: 3 }, [...plain, 'Long']], [{ youngestAge: 8 }, [...plain, 'Quick']],
    [{ excludeCategories: ['Animals'] }, [...plain, 'Long']], [{ excludeMechanics: ['Auction'] }, [...plain, 'Quick']],
  ];
  for (const [filters, want] of cases) {
    const out = await call(ann.token, 'start_vote', { roundId: rid, members: ['Ben', seat.Sam2], count: 20, filters });
    assert.deepEqual((out.candidates || [out.error]).map((c) => c.title).sort(), [...want].sort(), JSON.stringify(filters));
    assert.equal(out.filtersNotApplied, undefined);
    stored().sessions.pop();
  }
  const other = (await ann.api('post', `/rounds/${rid}/tags`, { name: 'Trip' })).id;
  stored().games.find((g) => g.id === games.Long).tagIds = [other];
  const both = (tagMode) => call(ann.token, 'start_vote', { roundId: rid, members: ['Ben'], guests: ['Gus'], filters: { tags: ['Family', 'Trip'], ...(tagMode ? { tagMode } : {}) } });
  assert.match((await both()).error, /No game on the shelf fits.*nothing was started/);
  assert.equal((await both('any')).candidates.length, 2);
  stored().sessions.pop();
  stored().games.find((g) => g.id === games.Quick).loan = { to: 'Zoe', since: '2026-01-01' };
  const lent = (includeLent) => call(ann.token, 'start_vote', { roundId: rid, members: ['Ben', seat.Sam2], filters: { tags: ['Family'], includeLent } });
  assert.match((await lent(false)).error, /No game on the shelf fits/);
  assert.equal((await lent(true)).candidates[0].title, 'Quick');
});

test('start_vote says when a filter could not be applied, and draws three by default', async () => {
  for (const title of ['C', 'D']) await ann.api('post', `/rounds/${rid}/games`, { title, minPlayers: 1, maxPlayers: 9 });
  const out = await call(ann.token, 'start_vote', { roundId: rid, members: ['Ben', seat.Sam2], filters: { maxPlaytime: 60, onlyRecommended: true } });
  assert.equal(out.candidates.length, 3);
  assert.deepEqual(out.filtersNotApplied, ['maxPlaytime', 'onlyRecommended']);
});

test('start_vote: a repeated call does not draw again, and no rating leaks out of the running vote', async () => {
  const start = (members) => call(ann.token, 'start_vote', { roundId: rid, members });
  const first = await start(['Ben', seat.Sam2]);
  assert.match((await start(['Ben', seat.Sam3])).error, new RegExp(`already in a vote.*${first.id}`));
  assert.equal((await start([seat.Sam3, ann.user.username])).outcome, 'open', 'another table votes at the same time');
  await ann.api('post', `/rounds/${rid}/sessions/${first.id}/votes/${seat.Ben}`, { votes: { [first.candidates[0].id]: { rating: 1 } } });
  assert.ok((await call(ann.token, 'get_session', { roundId: rid, sessionId: first.id })).candidates.every((c) => !c.votes));
  stored().sessions.find((s) => s.id === first.id).createdAt = new Date(Date.now() - 13 * 3600e3).toISOString();
  assert.equal((await start(['Ben', seat.Sam2])).outcome, 'open', 'one forgotten yesterday is not in the way');
});

test('cast_vote stores exactly what rating in the app stores, for the account\'s own seat', async () => {
  const me = seat[ann.user.username];
  const begin = async () => (await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [me, seat.Ben], count: 2 })).session;
  const viaApp = await begin();
  await ann.api('post', `/rounds/${rid}/sessions/${viaApp.id}/votes/${me}`, { votes: { [games.Azul]: { rating: 2 }, [games.Brass]: { rating: 5 } } });
  const viaTool = await begin();
  await ann.api('post', `/rounds/${rid}/sessions/${viaTool.id}/votes/${seat.Ben}`, { votes: { [games.Azul]: { rating: 1 }, [games.Brass]: { rating: 1 } } });
  const row = (sid) => { const s = structuredClone(stored().sessions.find((x) => x.id === sid)); s.gameIds.sort(); return s; };
  const vote = (ratings) => call(ann.token, 'cast_vote', { roundId: rid, sessionId: viaTool.id, ratings });

  const listed = async () => (await call(ann.token, 'list_open_votes')).votes.find((v) => v.sessionId === viaTool.id);
  let open = await listed();
  assert.deepEqual([open.roundId, open.you, open.voteAt], [rid, ann.user.username, `https://play.example.test/round/${rid}/session/${viaTool.id}`]);
  assert.deepEqual(Object.fromEntries(open.people.map((p) => [p.name, p.finished])), { [ann.user.username]: false, Ben: true });

  const half = await vote([{ gameId: games.Azul, rating: 4 }]);
  assert.deepEqual([half.saved, half.stillToRate], [1, [{ id: games.Brass, title: 'Brass' }]]);
  open = await listed();
  assert.deepEqual(Object.fromEntries(open.games.map((g) => [g.title, g.ratedByYou])), { Azul: true, Brass: false });
  assert.deepEqual((await vote([{ gameId: games.Azul, rating: 2 }, { gameId: games.Brass, rating: 5 }])).stillToRate, []);
  const [a, b] = [row(viaApp.id), row(viaTool.id)];
  assert.deepEqual(b.votes[me], a.votes[me]);
  assert.deepEqual(b.votes[seat.Ben], { [games.Azul]: { rating: 1 }, [games.Brass]: { rating: 1 } }, 'nobody else\'s column moved');
  assert.deepEqual(normal(b.events.filter((e) => e.personId === me)), normal(a.events.filter((e) => e.personId === me)));
  assert.doesNotMatch(JSON.stringify([half, open, await listed()]), /rating"/, 'no value of anyone is in an answer');

  await ann.api('post', `/rounds/${rid}/sessions/${viaTool.id}/close`, {});
  assert.match((await vote([{ gameId: games.Azul, rating: 5 }])).error, /no open vote/);
  assert.equal(row(viaTool.id).votes[me][games.Azul].rating, 2);
  assert.equal(await listed(), undefined);
});

test('open votes and cast_vote in a shared round use the guest\'s own seat, or none', async () => {
  const bob = await person();
  await repo.createGrant({ roundId: rid, ownerTenantId: ann.user.tenantId, userId: bob.user.id, role: 'editor' });
  const { session } = await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [seat[ann.user.username], seat.Ben], count: 2 });
  const mine = async () => (await call(bob.token, 'list_open_votes')).votes.map((v) => [v.sessionId, v.you]);
  const vote = () => call(bob.token, 'cast_vote', { roundId: rid, sessionId: session.id, ratings: [{ gameId: games.Azul, rating: 5 }] });
  assert.deepEqual(await mine(), [[session.id, 'not taking part']]);
  assert.match((await vote()).error, /not linked to a member/);
  stored().members.find((m) => m.id === seat.Sam2).userId = bob.user.id;
  assert.match((await vote()).error, /is not taking part/);
  assert.deepEqual(stored().sessions.at(-1).votes, {});
  delete stored().members.find((m) => m.id === seat.Sam2).userId;
  stored().members.find((m) => m.id === seat.Ben).userId = bob.user.id;
  assert.deepEqual(await mine(), [[session.id, 'Ben']]);
  assert.equal((await vote()).ratedFor, 'Ben');
  assert.deepEqual(Object.keys(stored().sessions.at(-1).votes), [seat.Ben]);
  const stranger = await person();
  assert.deepEqual((await call(stranger.token, 'list_open_votes')).votes, []);
});

test('finish_session: an ending, nothing at all, and the game chosen after a vote', async () => {
  const start = () => call(ann.token, 'start_session', { roundId: rid, gameId: games.Azul, members: ['Ben'] });
  const finish = async (over) => call(ann.token, 'finish_session', { roundId: rid, sessionId: (await start()).id, ...over });
  assert.equal((await finish({ ending: 'lost' })).ending, 'lost');
  assert.equal((await finish({})).ending, 'unrecorded');
  const { session } = await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [seat.Ben, seat.Sam2], count: 2 });
  await ann.api('post', `/rounds/${rid}/sessions/${session.id}/choice`, { gameId: games.Brass });
  const end = () => call(ann.token, 'finish_session', { roundId: rid, sessionId: session.id, winners: ['Ben'] });
  assert.match((await end()).error, /still being voted on/, 'a chosen game does not end an open vote');
  await ann.api('post', `/rounds/${rid}/sessions/${session.id}/close`, {});
  await ann.api('post', `/rounds/${rid}/sessions/${session.id}/choice`, { gameId: games.Brass });
  assert.deepEqual((await end()).winners, ['Ben']);
});

test('start_session: a repeated call does not start it twice, another table may', async () => {
  const start = (over) => call(ann.token, 'start_session', { roundId: rid, gameId: games.Azul, members: ['Ben'], ...over });
  const first = await start();
  assert.match((await start()).error, new RegExp(`already running.*${first.id}.*finish_session`));
  assert.match((await start({ members: ['Ben', seat.Sam2] })).error, /already running/);
  assert.equal((await start({ members: [seat.Sam2] })).outcome, 'open');
  assert.equal((await start({ gameId: games.Brass })).outcome, 'open');
  await call(ann.token, 'finish_session', { roundId: rid, sessionId: first.id });
  assert.equal((await start()).outcome, 'open', 'a second game of it later that evening');
  assert.equal(stored().sessions.length, 4);
});

test('log_past_session: an ending instead of winners, or neither', async () => {
  const log = (over) => call(ann.token, 'log_past_session', { roundId: rid, gameId: games.Azul, playedOn: '2026-03-14', members: ['Ben'], ...over });
  const lost = await log({ ending: 'lost' });
  assert.deepEqual([lost.ending, lost.date], ['lost', '2026-03-14']);
  assert.equal(last(stored().sessions).ending, 'lost');
  assert.equal((await log({ playedOn: '2026-03-15' })).ending, 'unrecorded');
});

test('log_past_session: a repeated call does not count the evening twice', async () => {
  const evening = { roundId: rid, gameId: games.Azul, playedOn: '2026-03-14', members: ['Ben', seat.Sam2], guests: ['Gus'], winners: ['Ben'] };
  const log = (over) => call(ann.token, 'log_past_session', { ...evening, ...over });
  const first = await log({});
  assert.match((await log({ guests: ['gus'], winners: ['gus'] })).error, new RegExp(`already recorded.*${first.id}.*playedAgain`));
  assert.equal(stored().sessions.length, 1);
  for (const over of [{ playedAgain: true }, { guests: [], winners: [] }, { members: ['Ben'] }, { gameId: games.Brass }, { playedOn: '2026-03-13' }]) {
    assert.equal((await log(over)).outcome, 'played', JSON.stringify(over));
  }
  // The same for an evening that is still running: it wants its result, not a second row.
  const today = new Date().toISOString().slice(0, 10);
  const running = await call(ann.token, 'start_session', { roundId: rid, gameId: games.Azul, members: ['Ben'] });
  assert.match((await log({ playedOn: today, members: ['Ben'], guests: [] })).error, new RegExp(`still running.*${running.id}.*finish_session`));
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
  const now = { roundId: rid, gameId: games.Azul, members: ['Ben'] };
  const { session: played } = await ann.api('post', `/rounds/${rid}/sessions`, { gameId: games.Azul, playedOn: playedAt('2026-03-01'), memberIds: [seat.Ben] });
  const { session: running } = await ann.api('post', `/rounds/${rid}/sessions`, { gameId: games.Brass, memberIds: [seat.Ben, seat.Sam2] });
  const { session: off } = await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [seat.Ben, seat.Sam3], count: 2 });
  await ann.api('post', `/rounds/${rid}/sessions/${off.id}/cancel`, {});
  const { session: vote } = await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [seat.Ben, seat.Sam2], count: 2 });
  const { session: mineOpen } = await ann.api('post', `/rounds/${rid}/sessions`, { memberIds: [seat[ann.user.username], seat.Ben], count: 2 });
  stored().members.push({ id: 'left-seat', name: 'Lea', retired: true });
  const end = { roundId: rid, sessionId: running.id };
  const pick = { roundId: rid, members: [seat.Sam3] };
  const cases = [
    ['cast_vote', { roundId: rid, sessionId: played.id, ratings: [{ gameId: games.Azul, rating: 5 }] }, /no open vote/],
    ['cast_vote', { roundId: rid, sessionId: mineOpen.id, ratings: [{ gameId: wished, rating: 5 }] }, /was not drawn/],
    ['cast_vote', { roundId: rid, sessionId: mineOpen.id, ratings: [{ gameId: games.Azul, rating: 6 }] }, /rating/],
    ['cast_vote', { roundId: rid, sessionId: mineOpen.id, ratings: [] }, /ratings/],
    ['cast_vote', { roundId: rid, sessionId: mineOpen.id, ratings: [{ gameId: games.Azul, rating: 5 }, { gameId: games.Azul, rating: 1 }] }, /rated twice/],
    ['cast_vote', { roundId: rid, sessionId: mineOpen.id, personId: seat.Ben, ratings: [{ gameId: games.Azul, rating: 5 }] }, /personId/],
    ['start_vote', { ...pick, members: ['Zoe'] }, /No member "Zoe".*guests/],
    ['start_vote', { ...pick, members: ['Lea'] }, /Lea was removed/],
    ['start_vote', { ...pick, members: ['Ben'] }, /already in a vote/],
    ['start_vote', { ...pick, count: 0 }, /count/],
    ['start_vote', { ...pick, filters: { tags: ['Party'] } }, /No tag "Party".*Family/],
    ['start_vote', { ...pick, filters: { tags: ['Family'], excludeTags: ['Family'] } }, /both asked for and excluded/],
    ['start_vote', { ...pick, filters: { categories: ['Animals'] } }, /No category on this shelf "Animals"/],
    ['start_vote', { ...pick, filters: { maxPlaytime: 50 } }, /filters/],
    ['start_vote', { ...pick, filters: { minPlaytime: 90, maxPlaytime: 60 } }, /must not be below/],
    ['start_vote', { ...pick, filters: { colour: 'red' } }, /colour/],
    ['start_vote', pick, /No game on the shelf fits/],
    ['start_session', { ...now, members: ['Sam'] }, /More than one member/],
    ['start_session', { ...now, members: ['Zoe'] }, /No member "Zoe".*guests/],
    ['start_session', { ...now, members: ['Lea'] }, /Lea was removed from the round/],
    ['start_session', { ...now, members: undefined }, /members/],
    ['start_session', { ...now, guests: ['ben'] }, /is a member/],
    ['start_session', { ...now, gameId: wished }, /wishlist/],
    ['start_session', { ...now, gameId: 'nope' }, /No such game/],
    ['start_session', { ...now, playedOn: '2026-03-14' }, /playedOn/],
    ['finish_session', { ...end, sessionId: 'nope' }, /No such session/],
    ['finish_session', { ...end, winners: [seat.Sam3] }, /No player of this session/],
    ['finish_session', { ...end, winners: ['Ben'], ending: 'lost' }, /not both/],
    ['finish_session', { ...end, sessionId: played.id, winners: ['Ben'] }, /already has its result/],
    ['finish_session', { ...end, sessionId: off.id }, /was cancelled/],
    ['finish_session', { ...end, sessionId: vote.id }, /still being voted on/],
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
  const { session: running } = await reader.api('post', `/rounds/${round.id}/sessions`, { gameId: game.id, memberIds: [round.members[0].id] });
  const args = {
    add_game: { roundId: round.id, title: 'Catan', minPlayers: 3, maxPlayers: 4 },
    update_game: { roundId: round.id, gameId: game.id, title: 'Changed' },
    start_vote: { roundId: round.id, members: ['Kim'], guests: ['Gus'] },
    cast_vote: { roundId: round.id, sessionId: running.id, ratings: [{ gameId: game.id, rating: 5 }] },
    start_session: { roundId: round.id, gameId: game.id, members: ['Kim'] },
    finish_session: { roundId: round.id, sessionId: running.id, winners: ['Kim'] },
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
