'use strict';

/*
 * Playing time per seat count (#1877). With „Spieldauer aus euren Sessions"
 * (#1876) on, a reader that knows tonight's table asks `roundPlaytimeIndex`
 * for its seat count and each game resolves to its median at EXACTLY that
 * count, else its overall median, else override/BGG (gamePlaytime).
 *
 * The silent failures this pins:
 *  - the bucket must be the stored session's SEATS (sessionSeatCount): a
 *    shared-seat team is one seat, an own-seat team its people, and a split
 *    evening's tables count at their own size — a headcount would file
 *    every team evening under the wrong table size;
 *  - no guessing between counts: a 3-seat table with data at 2 and 4 reads the
 *    overall median, and so does a count with one timed session;
 *  - the draw and the ballot must ask at the session's count, the multi-table
 *    draw at none, and a server reader that forgot the seat-count function
 *    THROWS rather than quietly reading the overall median.
 * The page half (setup preview parity, vote card, Spielepass) is
 * test/playtime-per-seat-view.test.js.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, createRound } = require('./helpers');
const repo = require('../lib/repo');
const { drawPool } = require('../lib/draw');
const { gamePlaytime } = require('../public/js/draw-pool');
const { roundDurations, roundSeatDurations, roundPlaytimeIndex } = require('../public/js/session-duration');
const { sessionSeatCount } = require('../public/js/session-people');

const T = repo.forTenant('default');
const deps = { seatCount: sessionSeatCount };

const MEMBERS = ['m1', 'm2', 'm3', 'm4'].map((id, i) => ({ id, name: `P${i}` }));
let n = 0;
const evening = (gid, durationMinutes, memberIds, extra = {}) => ({
  id: `s${++n}`, gameIds: [gid], votes: {}, finished: true, chosenGameId: gid, durationMinutes, memberIds, ...extra,
});
const TWO = ['m1', 'm2'];
const FOUR = ['m1', 'm2', 'm3', 'm4'];

// Brass: 2× ~45 at two seats, 2× ~90 at four; overall median of all four is 67.5 -> 70.
function roundFixture(extra = {}) {
  return {
    id: 'r1', measuredPlaytime: true, members: MEMBERS,
    games: [{ id: 'brass', title: 'Brass', minPlayers: 2, maxPlayers: 4, minPlaytime: 60, maxPlaytime: 120 }],
    sessions: [
      evening('brass', 40, TWO), evening('brass', 50, TWO),
      evening('brass', 85, FOUR), evening('brass', 95, FOUR),
    ],
    ...extra,
  };
}

/* ------------------------------ The index -------------------------------- */

test('roundDurations keeps the overall median and adds a per-seat one only with seatsOf', () => {
  const r = roundFixture();
  const plain = roundDurations(r.sessions).get('brass');
  assert.deepEqual(plain, { minutes: 70, count: 4 }, 'no seatsOf, no bySeats — #1874\'s shape exactly');
  const d = roundSeatDurations(r, deps).get('brass');
  assert.equal(d.minutes, 70);
  assert.deepEqual([...d.bySeats], [[2, { minutes: 45, count: 2 }], [4, { minutes: 90, count: 2 }]]);
});

test('a seat count with a single timed session gets no median of its own', () => {
  const r = roundFixture();
  r.sessions.push(evening('brass', 200, ['m1', 'm2', 'm3']));
  const d = roundSeatDurations(r, deps).get('brass');
  assert.deepEqual([...d.bySeats.keys()], [2, 4]);
  assert.equal(roundPlaytimeIndex(r, { seats: 3, ...deps }).get('brass').minutes, d.minutes, 'three seats -> overall');
});

test('the fallback chain: exact seats, else overall, else override, else BGG', () => {
  const r = roundFixture();
  const game = r.games[0];
  const at = (seats) => gamePlaytime(game, roundPlaytimeIndex(r, { seats, ...deps })).maxPlaytime;
  assert.equal(at(2), 45);
  assert.equal(at(4), 90);
  assert.equal(at(3), 70, 'no data at three: overall, never a value between 45 and 90');
  assert.equal(at(undefined), 70, 'no table: overall');
  // Fewer than two timed sessions overall: the override, else BGG — at every count.
  const once = { ...r, sessions: [evening('brass', 40, TWO)] };
  assert.equal(gamePlaytime(game, roundPlaytimeIndex(once, { seats: 2, ...deps })).maxPlaytime, 120);
  assert.equal(gamePlaytime({ ...game, playtimeOverride: { min: 30, max: 30 } },
    roundPlaytimeIndex(once, { seats: 2, ...deps })).maxPlaytime, 30);
});

test('setting off: no median at any seat count', () => {
  const r = roundFixture({ measuredPlaytime: undefined });
  assert.equal(roundPlaytimeIndex(r, { seats: 2, ...deps }), null);
  assert.equal(gamePlaytime(r.games[0], roundPlaytimeIndex(r, { seats: 2, ...deps })).maxPlaytime, 120);
});

test('a server reader that asks for seats without the seat-count function THROWS', () => {
  assert.throws(() => roundPlaytimeIndex(roundFixture(), { seats: 2 }), /seatCount/);
  // Without seats nothing needs it, so the #1876 readers are untouched.
  assert.doesNotThrow(() => roundPlaytimeIndex(roundFixture()));
});

/* ------------------------- What a SEAT is, per session -------------------- */

test('a shared-seat team counts one seat when bucketing; an own-seat team counts its people', () => {
  const shared = { teams: [{ id: 't', personIds: ['m1', 'm2'], sharedSeat: true }] };
  const own = { teams: [{ id: 't', personIds: ['m1', 'm2'], sharedSeat: false }] };
  const r = roundFixture({
    sessions: [
      evening('brass', 30, ['m1', 'm2', 'm3'], shared), evening('brass', 40, ['m1', 'm2', 'm3'], shared), // 2 seats
      evening('brass', 100, ['m1', 'm2', 'm3'], own), evening('brass', 110, ['m1', 'm2', 'm3'], own),     // 3 seats
    ],
  });
  const d = roundSeatDurations(r, deps).get('brass');
  assert.deepEqual([...d.bySeats.keys()], [2, 3], 'a headcount would have filed all four at three');
  assert.equal(d.bySeats.get(2).minutes, 35);
  assert.equal(d.bySeats.get(3).minutes, 105);
});

test('a split evening counts per table, at each table\'s own size', () => {
  const r = roundFixture({
    sessions: [
      // The parent was never finished as one table, so it counts nowhere.
      { id: 'p', gameIds: ['brass'], votes: {}, finished: false, durationMinutes: 300, memberIds: FOUR, childSessionIds: ['c1', 'c2'] },
      evening('brass', 40, ['m1', 'm2'], { parentSessionId: 'p' }),
      evening('brass', 50, ['m3', 'm4'], { parentSessionId: 'p' }),
    ],
  });
  const d = roundSeatDurations(r, deps).get('brass');
  assert.deepEqual([...d.bySeats], [[2, { minutes: 45, count: 2 }]]);
});

/* ---------------------- The server readers, end to end -------------------- */

test('the draw filters at its table size: 2 seats in, 4 out, 3 on the overall median', () => {
  const r = roundFixture();
  const pool = (playerCount, maxPlaytime, extra = {}) =>
    drawPool(r, { metadata: { maxPlaytime }, playerCount, ...extra }).map((g) => g.id);
  assert.deepEqual(pool(2, 60), ['brass'], '45 at two');
  assert.deepEqual(pool(4, 60), [], '90 at four');
  assert.deepEqual(pool(3, 60), [], 'overall 70 at three');
  assert.deepEqual(pool(3, 90), ['brass']);
  // Multi-table: the tables do not exist yet, so the overall median applies.
  assert.deepEqual(pool(2, 60, { multiTable: true, minTableSeats: 2 }), [], 'not the 2-seat median');
});

async function seedRound() {
  const round = await createRound(request, { members: ['Anna', 'Ben', 'Cleo', 'Dana'] });
  const g = (await request(app).post(`/api/rounds/${round.id}/games`).field('title', 'Brass')
    .field('minPlayers', '2').field('maxPlayers', '4')).body;
  await request(app).post(`/api/rounds/${round.id}/games`).field('title', 'Azul').field('minPlayers', '2').field('maxPlayers', '4');
  await T.setGameProviderInfo(round.id, g.id, { minPlaytime: 60, maxPlaytime: 120 });
  const ids = (await T.getRound(round.id)).members.map((m) => m.id);
  for (const [mins, seats] of [[40, 2], [50, 2], [85, 4], [95, 4]]) {
    await T.createSession(round.id, {
      gameIds: [g.id], votes: {}, finished: true, chosenGameId: g.id, durationMinutes: mins,
      memberIds: ids.slice(0, seats), createdAt: new Date(Date.UTC(2026, 9, ++n % 28 + 1, 19)).toISOString(),
    });
  }
  await request(app).patch(`/api/rounds/${round.id}/measured-playtime`).send({ on: true });
  return { round, gid: g.id, ids };
}

test('the draw route counts the session\'s seats: a two-person draw gets the two-seat median', async () => {
  const { round, gid, ids } = await seedRound();
  const draw = (memberIds) => request(app).post(`/api/rounds/${round.id}/sessions`)
    .send({ count: 5, memberIds, metadata: { maxPlaytime: 60 } });
  const two = await draw(ids.slice(0, 2));
  assert.equal(two.status, 201, JSON.stringify(two.body));
  assert.ok(two.body.session.gameIds.includes(gid), '45 at two fits under 60');
  const four = await draw(ids);
  assert.equal(four.status, 201, JSON.stringify(four.body));
  assert.ok(!four.body.session.gameIds.includes(gid), '90 at four does not');
});

test('the shared ballot of a four-seat session carries the four-seat median', async () => {
  const { round, gid, ids } = await seedRound();
  const session = (await request(app).post(`/api/rounds/${round.id}/sessions`).send({ count: 5, memberIds: ids })).body.session;
  const { token } = (await request(app).post(`/api/rounds/${round.id}/sessions/${session.id}/vote-link`).send({})).body;
  const g = (await request(app).get(`/api/vote/${token}`)).body.games.find((x) => x.id === gid);
  assert.equal(g.maxPlaytime, 90);
  assert.equal(g.minPlaytime, 90);
});
