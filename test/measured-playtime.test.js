'use strict';

/*
 * „Spieldauer aus euren Sessions" (#1876, replacing #1874's per-game flag): a
 * ROUND setting. With it on, every game the round has timed at least twice
 * takes its measured median (roundDurations, session-duration.js) as its
 * playing time — ahead of BGG's figure and of a hand-set override — read
 * through `gamePlaytime` (draw-pool.js) by every surface and by the draw, and
 * recomputed on every read.
 *
 * The silent failures this pins:
 *  - a reader that forgot the index would quietly show BGG's figure in a round
 *    that chose its own, so `gamePlaytime` THROWS for ANY game when the index
 *    is omitted (`null` is the explicit "setting off / no round"), and the three
 *    server readers (draw, draw options, ballot) are each driven here;
 *  - the index is built from the ROUND (`roundPlaytimeIndex`), so a round with
 *    the setting off gets no median anywhere, however many timed sessions;
 *  - a game with fewer than two timed sessions keeps override, else BGG.
 * The repo half (absent-key parity, export/import, the admin figure) is in
 * test/support/repo-contract.js; the page half in measured-playtime-view.test.js.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, createRound } = require('./helpers');
const repo = require('../lib/repo');
const { drawPool } = require('../lib/draw');
const { resolveDrawFilters } = require('../lib/draw-filters');
const { buildRoundImport } = require('../lib/round-import');
const { gamePlaytime, fitsMetadataFilters, metadataFilterOptions } = require('../public/js/draw-pool');
const { roundDurations, roundGameDuration, roundPlaytimeIndex } = require('../public/js/session-duration');

const T = repo.forTenant('default');

async function addGame(rid, title) {
  const req = request(app).post(`/api/rounds/${rid}/games`);
  for (const [k, v] of Object.entries({ title, minPlayers: '1', maxPlayers: '8' })) req.field(k, String(v));
  return (await req).body;
}
const setting = (rid, body) => request(app).patch(`/api/rounds/${rid}/measured-playtime`).send(body);
const patchGame = (rid, gid, body) => request(app).patch(`/api/rounds/${rid}/games/${gid}`).send(body);
const roundOf = async (rid) => (await request(app).get(`/api/rounds/${rid}`)).body;
// One played, timed evening of `gid`.
const played = (rid, gid, durationMinutes, day = 1) => T.createSession(rid, {
  gameIds: [gid], votes: {}, finished: true, chosenGameId: gid, durationMinutes,
  createdAt: new Date(Date.UTC(2026, 9, day, 19)).toISOString(),
});

/* ------------------------------ The index -------------------------------- */

test('roundDurations answers exactly what roundGameDuration answers, per game', () => {
  const s = (chosenGameId, durationMinutes, extra = {}) => ({ finished: true, chosenGameId, durationMinutes, ...extra });
  const sessions = [
    s('a', 100), s('a', 120), s('a', 200),          // median 120
    s('b', 60), s('b', 71),                         // 65.5 -> 65
    s('c', 90),                                     // one evening: no median
    s('d', 50), s('d', 50, { cancelled: true }),    // a cancelled one does not count
    s('e', 40), s('e', 45, { finished: false }),    // nor an unfinished one
  ];
  const index = roundDurations(sessions);
  for (const gid of ['a', 'b', 'c', 'd', 'e']) {
    assert.deepEqual(index.get(gid) || null, roundGameDuration(sessions, gid), gid);
  }
  assert.deepEqual([...index.keys()].sort(), ['a', 'b']);
  assert.equal(roundDurations(undefined).size, 0);
});

test('roundPlaytimeIndex is null unless the ROUND has the setting on', () => {
  const sessions = [{ finished: true, chosenGameId: 'a', durationMinutes: 100 }, { finished: true, chosenGameId: 'a', durationMinutes: 120 }];
  assert.equal(roundPlaytimeIndex({ sessions }), null, 'absent is off, however many timed sessions');
  assert.equal(roundPlaytimeIndex({ sessions, measuredPlaytime: false }), null);
  assert.equal(roundPlaytimeIndex(null), null);
  const on = roundPlaytimeIndex({ sessions, measuredPlaytime: true });
  assert.deepEqual(on.get('a'), { minutes: 110, count: 2 });
});

/* ----------------------------- The resolver ------------------------------ */

const MEDIAN = new Map([['g', { minutes: 150, count: 3 }]]);
const BGG = { id: 'g', minPlaytime: 60, maxPlaytime: 90 };

test('with the setting on, the median is both bounds — over BGG AND over a hand-set override', () => {
  assert.deepEqual(gamePlaytime(BGG, MEDIAN),
    { minPlaytime: 150, maxPlaytime: 150, overridden: false, fromSessions: true });
  assert.deepEqual(gamePlaytime({ ...BGG, playtimeOverride: { min: 20, max: 30 } }, MEDIAN),
    { minPlaytime: 150, maxPlaytime: 150, overridden: false, fromSessions: true });
});

test('with the setting on but no median, override then BGG apply exactly as with it off', () => {
  assert.deepEqual(gamePlaytime({ ...BGG, id: 'x' }, MEDIAN), { minPlaytime: 60, maxPlaytime: 90, overridden: false });
  assert.deepEqual(gamePlaytime({ ...BGG, id: 'x', playtimeOverride: { min: 20, max: 30 } }, MEDIAN),
    { minPlaytime: 20, maxPlaytime: 30, overridden: true });
});

test('with the setting off (`null`), no median reaches any figure', () => {
  assert.deepEqual(gamePlaytime(BGG, null), { minPlaytime: 60, maxPlaytime: 90, overridden: false });
  assert.deepEqual(gamePlaytime({ ...BGG, playtimeOverride: { min: 20, max: 30 } }, null),
    { minPlaytime: 20, maxPlaytime: 30, overridden: true });
  // A stale #1874 flag left in stored data is inert.
  assert.deepEqual(gamePlaytime({ ...BGG, playtimeFromSessions: true }, null), { minPlaytime: 60, maxPlaytime: 90, overridden: false });
});

test('a reader that forgets the index THROWS for every game, not only measured ones', () => {
  assert.throws(() => gamePlaytime({ minPlaytime: 60 }), /roundPlaytimeIndex/);
  assert.throws(() => fitsMetadataFilters(BGG, { maxPlaytime: 120 }), /roundPlaytimeIndex/);
  assert.throws(() => metadataFilterOptions([BGG]), /roundPlaytimeIndex/);
});

test('the filter and its options read the median, so a long-running game leaves a short budget', () => {
  assert.equal(fitsMetadataFilters(BGG, { maxPlaytime: 120 }, MEDIAN), false);
  assert.equal(fitsMetadataFilters(BGG, { maxPlaytime: 120 }, null), true, 'off: BGG\'s 90 fits');
  assert.equal(fitsMetadataFilters(BGG, { maxPlaytime: 180 }, MEDIAN), true);
  assert.equal(fitsMetadataFilters(BGG, { minPlaytime: 120 }, MEDIAN), true);
  // A hand-typed game with no BGG time still offers the controls once measured.
  const opts = metadataFilterOptions([{ id: 't' }], new Map([['t', { minutes: 40, count: 2 }]]));
  assert.equal(opts.playtimeMax, true);
  assert.equal(opts.playtimeMin, true);
  assert.equal(metadataFilterOptions([{ id: 't' }], null).playtimeMax, false);
});

/* ------------------------------- The routes ------------------------------ */

test('PATCH …/measured-playtime turns the setting on and off, as absence', async () => {
  const round = await createRound(request);
  let res = await setting(round.id, { on: true });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { measuredPlaytime: true });
  assert.equal((await roundOf(round.id)).measuredPlaytime, true);
  res = await setting(round.id, { on: false });
  assert.deepEqual(res.body, { measuredPlaytime: false });
  assert.equal('measuredPlaytime' in (await roundOf(round.id)), false);
});

test('PATCH …/measured-playtime refuses anything but a boolean, and 404s a missing round', async () => {
  const round = await createRound(request);
  for (const bad of [{}, { on: 'yes' }, { on: 1 }, { on: null }]) {
    assert.equal((await setting(round.id, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal('measuredPlaytime' in (await roundOf(round.id)), false);
  assert.equal((await setting('nope', { on: true })).status, 404);
});

test('a game PATCH no longer stores #1874\'s per-game flag', async () => {
  const round = await createRound(request);
  const game = await addGame(round.id, 'Brass');
  assert.equal((await patchGame(round.id, game.id, { playtimeFromSessions: true })).status, 200);
  const g = (await roundOf(round.id)).games.find((x) => x.id === game.id);
  assert.equal('playtimeFromSessions' in g, false);
});

/* ---------------------- The server readers, end to end -------------------- */

test('the draw and its filter options use the median only with the setting on — and a new evening moves it', async () => {
  const round = await createRound(request);
  const game = await addGame(round.id, 'Spirit Island');
  await T.setGameProviderInfo(round.id, game.id, { minPlaytime: 90, maxPlaytime: 120 });
  await played(round.id, game.id, 170, 1);
  await played(round.id, game.id, 190, 2);

  let r = await T.getRound(round.id);
  assert.equal(drawPool(r, { metadata: { maxPlaytime: 120 }, playerCount: 3 }).length, 1, 'off: BGG\'s 120 fits');

  await setting(round.id, { on: true });
  r = await T.getRound(round.id);
  const resolved = resolveDrawFilters({ metadata: { maxPlaytime: 120 } }, r, r.games);
  assert.equal(resolved.metadata.maxPlaytime, 120, 'the control survives normalization on the median');
  assert.equal(drawPool(r, { metadata: { maxPlaytime: 120 }, playerCount: 3 }).length, 0, 'median 180 > 120');
  assert.equal(drawPool(r, { metadata: { maxPlaytime: 180 }, playerCount: 3 }).length, 1);

  // Three short evenings bring the median down to 100 — recomputed, never stored.
  await played(round.id, game.id, 100, 3);
  await played(round.id, game.id, 90, 4);
  await played(round.id, game.id, 95, 5);
  r = await T.getRound(round.id);
  assert.equal(drawPool(r, { metadata: { maxPlaytime: 120 }, playerCount: 3 }).length, 1);
});

test('a filtered draw over a measured round does not 500 — the route hands the draw the round', async () => {
  const round = await createRound(request);
  const game = await addGame(round.id, 'Ark Nova');
  await addGame(round.id, 'Azul');
  await T.setGameProviderInfo(round.id, game.id, { minPlaytime: 90, maxPlaytime: 150 });
  await played(round.id, game.id, 100, 1);
  await played(round.id, game.id, 110, 2);
  await setting(round.id, { on: true });
  const res = await request(app).post(`/api/rounds/${round.id}/sessions`)
    .send({ count: 5, metadata: { maxPlaytime: 120 } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.ok(res.body.session.gameIds.includes(game.id), 'median 105 fits under 120, BGG\'s 150 would not');
});

test('the shared-vote ballot carries the median with the setting on, BGG\'s figure with it off', async () => {
  const round = await createRound(request);
  const game = await addGame(round.id, 'Terraforming Mars');
  await addGame(round.id, 'Azul');
  await T.setGameProviderInfo(round.id, game.id, { minPlaytime: 120, maxPlaytime: 120 });
  await played(round.id, game.id, 160, 1);
  await played(round.id, game.id, 180, 2);

  const session = (await request(app).post(`/api/rounds/${round.id}/sessions`).send({ count: 5 })).body.session;
  const { token } = (await request(app).post(`/api/rounds/${round.id}/sessions/${session.id}/vote-link`).send({})).body;
  const ballot = async () => (await request(app).get(`/api/vote/${token}`)).body.games.find((x) => x.id === game.id);
  assert.equal((await ballot()).maxPlaytime, 120);
  await setting(round.id, { on: true });
  const g = await ballot();
  assert.equal(g.minPlaytime, 170);
  assert.equal(g.maxPlaytime, 170);
  assert.equal('measuredPlaytime' in g, false, 'the voter sees a number, not where it came from');
});

test('a round import keeps the setting only as `true`, and drops #1874\'s per-game flag', () => {
  const mint = (() => { let i = 0; return () => `id${++i}`; })();
  const file = (extra) => ({
    id: 'src', name: 'R', members: [], sessions: [], tags: [],
    games: [{ id: 'g1', title: 'Azul', playtimeFromSessions: true }], ...extra,
  });
  const on = buildRoundImport(file({ measuredPlaytime: true }), mint);
  assert.equal(on.round.measuredPlaytime, true);
  assert.equal('playtimeFromSessions' in on.games[0], false);
  assert.equal('measuredPlaytime' in buildRoundImport(file({ measuredPlaytime: false }), mint).round, false);
  assert.equal('measuredPlaytime' in buildRoundImport(file({ measuredPlaytime: 'yes' }), mint).round, false);
});
