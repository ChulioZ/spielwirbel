'use strict';

/* Per-tap saving from the lobby (#1891): each rating tap writes the voter's
 * column so far, and a voter who left half-way carries on at the first card
 * they have not rated. The server tells them WHICH cards (ids only), never the
 * values, so the resumed run is the remainder of the draw.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, flush } = require('./support/dom');
const { setMotion, beat } = require('./support/vote-card');

const ME = 'user-me';
const round = {
  id: 'r1',
  name: 'Freitagsrunde',
  background: null,
  members: [{ id: 'm1', name: 'Anna', userId: ME }, { id: 'm2', name: 'Ben' }],
  games: [
    { id: 'g1', title: 'Catan', minPlayers: 1, maxPlayers: 8 },
    { id: 'g2', title: 'Azul', minPlayers: 1, maxPlayers: 8 },
    { id: 'g3', title: 'Cascadia', minPlayers: 1, maxPlayers: 8 },
  ],
  sessions: [],
};
const session = (over = {}) => ({
  id: 's1',
  createdAt: '2026-09-22T18:00:00.000Z',
  gameIds: ['g1', 'g2', 'g3'],
  memberIds: ['m1', 'm2'],
  guests: [],
  votes: {},
  votedIds: [],
  done: false,
  cancelled: false,
  finished: false,
  winnerIds: [],
  chosenGameId: null,
  ...over,
});

async function lobby(t, s, ratedIds) {
  const dom = loadApp({ locale: 'de' });
  t.after(() => dom.close());
  setMotion(dom, true);
  const calls = [];
  dom.set('api', async (method, url, body) => {
    calls.push({ method, url, body: body && JSON.parse(JSON.stringify(body)) });
    if (method === 'GET' && url.endsWith('/votes/m1')) return { ratedIds };
    return round;
  });
  dom.set('isLoggedIn', () => true);
  dom.set('currentUserId', () => ME);
  await dom.call('showSessionLobby', round, s, false);
  return { dom, calls };
}
const title = (dom) => dom.app.querySelector('.vote__title').textContent.trim();
const posts = (calls) => calls.filter((c) => c.method === 'POST');

test('a half-rated voter resumes at the first card they have not rated', async (t) => {
  const { dom, calls } = await lobby(t, session({ voteProgress: { m1: 1 } }), ['g1']);
  dom.app.querySelector('.live-vote__mine').click();
  await flush();
  assert.ok(calls.some((c) => c.method === 'GET' && c.url === '/api/rounds/r1/sessions/s1/votes/m1'),
    'the resume read was never made');
  assert.equal(title(dom), 'Azul', 'the run did not skip the card already rated');
});

test('a fresh voter asks nothing and starts at the first card', async (t) => {
  const { dom, calls } = await lobby(t, session(), []);
  dom.app.querySelector('.live-vote__mine').click();
  await flush();
  assert.equal(calls.filter((c) => c.method === 'GET' && c.url.includes('/votes/')).length, 0);
  assert.equal(title(dom), 'Catan');
});

test('every rating tap saves the column so far, before „Absenden"', async (t) => {
  const { dom, calls } = await lobby(t, session(), []);
  dom.app.querySelector('.live-vote__mine').click();
  await flush();
  dom.app.querySelectorAll('.rating .mood')[3].click();
  await flush();
  assert.deepEqual(posts(calls).map((c) => [c.url, c.body]), [
    ['/api/rounds/r1/sessions/s1/votes/m1', { votes: { g1: { rating: 4 } } }],
  ]);
  await beat(dom);
  dom.app.querySelectorAll('.rating .mood')[1].click();
  await flush();
  assert.deepEqual(posts(calls).at(-1).body, { votes: { g1: { rating: 4 }, g2: { rating: 2 } } },
    'the second tap must carry the whole column so far');
});
