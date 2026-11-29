'use strict';

/* Playing time per seat count (#1877) on screen, through the jsdom harness
 * (.claude/rules/testing-views-under-jsdom.md).
 *
 * What only a rendered page can show: the setup screen's pot narrows on the
 * median at the seats currently around the ring — and offers exactly what the
 * server draw would at that count (the client/server agreement the issue asks
 * for); the vote card of a running session prints that session's seat median;
 * and the Spielepass lists the per-seat medians once two counts have one.
 * The index, the fallback chain and the server readers are
 * test/playtime-per-seat.test.js.
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { drawPool } = require('../lib/draw');
const { loadApp } = require('./support/dom');

const MEMBERS = ['m1', 'm2', 'm3', 'm4'].map((id, i) => ({ id, name: ['Anna', 'Ben', 'Cleo', 'Dana'][i] }));
let n = 0;
const evening = (gid, durationMinutes, memberIds) => ({
  id: `s${++n}`, gameIds: [gid], votes: {}, finished: true, chosenGameId: gid, durationMinutes, memberIds,
  createdAt: `2026-10-${String(n).padStart(2, '0')}T19:00:00.000Z`,
});
const TWO = ['m1', 'm2'];
const FOUR = ['m1', 'm2', 'm3', 'm4'];

function roundFixture(extra = {}) {
  return {
    id: 'r1', name: 'Freitagsrunde', background: null, tags: [], providers: [], members: MEMBERS,
    measuredPlaytime: true,
    // A filter of „höchstens 60 Min." carried over from the last session (#252).
    lastSessionFilters: { metadata: { maxPlaytime: 60 } },
    games: [
      // 2× ~45 at two seats, 2× ~90 at four: overall 70.
      { id: 'brass', title: 'Brass', minPlayers: 2, maxPlayers: 4, minPlaytime: 60, maxPlaytime: 120, image: null, tagIds: [] },
      // The control: BGG's 30–45 fits at every count.
      { id: 'azul', title: 'Azul', minPlayers: 2, maxPlayers: 4, minPlaytime: 30, maxPlaytime: 45, image: null, tagIds: [] },
    ],
    sessions: [evening('brass', 40, TWO), evening('brass', 50, TWO), evening('brass', 85, FOUR), evening('brass', 95, FOUR)],
    ...extra,
  };
}

const dom = loadApp({ locale: 'de' });
after(() => dom.close());
dom.set('isLoggedIn', () => false);
dom.set('toast', () => {});

const previewed = () => [...dom.app.querySelectorAll('.pool-tile__name')].map((el) => el.textContent).sort();
const drawable = (round, playerCount) =>
  drawPool(round, { metadata: { maxPlaytime: 60 }, playerCount }).map((g) => g.title).sort();
const seats = () => [...dom.app.querySelectorAll('.nr-seat[aria-pressed]')];

test('the setup pot narrows on the median at the seats around the ring — and agrees with the draw', async () => {
  const round = roundFixture();
  await dom.call('showStartSession', round);
  assert.equal(seats().length, 4, 'fixture sanity: one seat per member');
  assert.deepEqual(previewed(), drawable(round, 4));
  assert.deepEqual(previewed(), ['Azul'], 'four seats: 90 min > 60');

  seats()[0].click();
  assert.deepEqual(previewed(), drawable(round, 3));
  assert.deepEqual(previewed(), ['Azul'], 'three seats: no median there, the overall 70 > 60');

  seats()[1].click();
  assert.deepEqual(previewed(), drawable(round, 2));
  assert.deepEqual(previewed(), ['Azul', 'Brass'], 'two seats: 45 min fits — the set moved');
});

test('the vote card prints the session\'s own seat median, a table-less line the overall one', () => {
  dom.set('__round', roundFixture());
  dom.set('__s2', { id: 'x2', memberIds: TWO, gameIds: ['brass'], votes: {} });
  dom.set('__s4', { id: 'x4', memberIds: FOUR, gameIds: ['brass'], votes: {} });
  const line = (s) => dom.run(`voteMetaLine(__round.games[0], __round, ${s})`);
  assert.match(line('__s2'), /45 Min\./);
  assert.match(line('__s4'), /90 Min\./);
  assert.match(line('undefined'), /70 Min\./);
});

const pill = () => [...dom.app.querySelectorAll('.gd-facts .fact')]
  .find((p) => (p.querySelector('.fact__label') || {}).textContent === 'Spieldauer');

function bootDetail(round) {
  // Every fixture here is round 'r1', so the SWR cache would paint the previous
  // test's round first.
  dom.run('swrStore.clear()');
  dom.set('api', async (method, url) => {
    if (/\/activities$/.test(url)) return [];
    if (/^\/api\/rounds\/[^/]+$/.test(url) && method === 'GET') return round;
    return {};
  });
  dom.run('window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });');
}

test('the Spielepass lists the per-seat medians once two counts have one — setting on or off', async () => {
  for (const measuredPlaytime of [true, undefined]) {
    bootDetail(roundFixture({ measuredPlaytime }));
    await dom.call('showGameDetail', 'r1', 'brass');
    const text = pill().querySelector('.fact__note--own').textContent;
    assert.equal(text.replace(/\u00a0/g, ' '),
      'Bei euch: 2 P.: ~45 Min. · 4 P.: ~90 Min.', `setting ${measuredPlaytime ? 'on' : 'off'}`);
    // A wrapped list may break only at the separators (#1877, measured at 375px).
    assert.ok(text.includes('2\u00a0P.:\u00a0~45\u00a0Min.'), 'each seat fragment is non-breaking');
  }
});

test('with one seat count measured, the Spielepass keeps the single „Bei euch"', async () => {
  const round = roundFixture({ measuredPlaytime: undefined });
  round.sessions = round.sessions.slice(0, 3); // 2× at two, 1× at four
  bootDetail(round);
  await dom.call('showGameDetail', 'r1', 'brass');
  assert.equal(pill().querySelector('.fact__note--own').textContent, 'Bei euch: ~50 Min.');
});
