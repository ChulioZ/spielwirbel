'use strict';

/*
 * Per-tap vote saving (#1891). Each rating tap writes the voter's column so far,
 * so a column can sit PARTIAL on the server. Three properties fail silently:
 *
 *  - a partial column must not count as "voted" (it would hand the phone on and
 *    let the lobby close a vote that is half cast),
 *  - no response may carry another person's VALUES while one is partial — only
 *    counts and, to the voter themselves, which cards are done,
 *  - two writes landing out of order must merge, never drop a rating.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, createRound } = require('./helpers');

async function addGame(rid, title) {
  const req = request(app).post(`/api/rounds/${rid}/games`);
  for (const [k, v] of Object.entries({ title, minPlayers: '1', maxPlayers: '8' })) {
    req.field(k, String(v));
  }
  return (await req).body;
}

async function setup() {
  const round = await createRound(request);
  const a = await addGame(round.id, 'A');
  const b = await addGame(round.id, 'B');
  const c = await addGame(round.id, 'C');
  const res = await request(app).post(`/api/rounds/${round.id}/sessions`).send({ count: 5 });
  const session = res.body.session;
  const mint = await request(app)
    .post(`/api/rounds/${round.id}/sessions/${session.id}/vote-link`)
    .send({});
  return { round, a, b, c, session, token: mint.body.token };
}

const getRound = (rid) => request(app).get(`/api/rounds/${rid}`).then((r) => r.body);
const sessionOf = (round, sid) => round.sessions.find((s) => s.id === sid);
const votePath = (rid, sid, pid) => `/api/rounds/${rid}/sessions/${sid}/votes/${pid}`;

test('a partial column is progress, not a vote — and closing still counts it', async () => {
  const { round, a, b, session } = await setup();
  const [alice] = round.members;
  assert.equal(session.gameIds.length, 3, 'the fixture draws all three games');

  await request(app).post(votePath(round.id, session.id, alice.id))
    .send({ votes: { [a.id]: { rating: 5 }, [b.id]: { rating: 2 } } });

  const open = sessionOf(await getRound(round.id), session.id);
  assert.deepEqual(open.votedIds, []);
  assert.deepEqual(open.voteProgress, { [alice.id]: 2 });
  assert.equal(open.events.filter((e) => e.type === 'voted').length, 0);

  // Closing with a half-cast column keeps every rating already given.
  await request(app).post(`/api/rounds/${round.id}/sessions/${session.id}/close`).send({});
  const closed = sessionOf(await getRound(round.id), session.id);
  assert.deepEqual(closed.votes[alice.id], { [a.id]: { rating: 5 }, [b.id]: { rating: 2 } });
});

test('no response carries another person\'s ratings while a column is partial', async () => {
  const { round, a, b, session, token } = await setup();
  const [alice, bob] = round.members;
  const SECRET = 4;
  await request(app).post(votePath(round.id, session.id, alice.id))
    .send({ votes: { [a.id]: { rating: SECRET }, [b.id]: { rating: SECRET } } });

  const roundBody = await getRound(round.id);
  const ballot = (await request(app).get(`/api/vote/${token}`)).body;
  const bobResume = (await request(app).get(votePath(round.id, session.id, bob.id))).body;
  const bobLink = (await request(app).get(`/api/vote/${token}/votes/${bob.id}`)).body;

  for (const [name, body] of Object.entries({ roundBody, ballot, bobResume, bobLink })) {
    assert.doesNotMatch(JSON.stringify(body), /"rating"/, `${name} carries a rating`);
  }
  assert.deepEqual(bobResume, { ratedIds: [] });
  assert.deepEqual(bobLink, { ratedIds: [] });
  assert.deepEqual(ballot.people.map((p) => p.ratedCount), [2, 0]);
});

test('the resume read names the voter\'s own rated cards — ids only, in draw order', async () => {
  const { round, a, c, session, token } = await setup();
  const [alice] = round.members;
  await request(app).post(votePath(round.id, session.id, alice.id))
    .send({ votes: { [c.id]: { rating: 3 }, [a.id]: { rating: 1 } } });

  const expected = session.gameIds.filter((g) => g === a.id || g === c.id);
  const inApp = await request(app).get(votePath(round.id, session.id, alice.id));
  assert.equal(inApp.status, 200);
  assert.deepEqual(inApp.body, { ratedIds: expected });
  const viaLink = await request(app).get(`/api/vote/${token}/votes/${alice.id}`);
  assert.deepEqual(viaLink.body, { ratedIds: expected });
});

test('the resume read refuses a non-participant and a closed vote', async () => {
  const { round, session, token } = await setup();
  const [alice] = round.members;
  const stranger = await request(app).get(votePath(round.id, session.id, 'nobody'));
  assert.equal(stranger.status, 404);
  const strangerLink = await request(app).get(`/api/vote/${token}/votes/nobody`);
  assert.equal(strangerLink.status, 404);
  assert.equal(strangerLink.body.error, 'invalid_link');

  await request(app).post(`/api/rounds/${round.id}/sessions/${session.id}/close`).send({});
  const closed = await request(app).get(votePath(round.id, session.id, alice.id));
  assert.equal(closed.status, 400);
  assert.equal(closed.body.error, 'voting_closed');
  const closedLink = await request(app).get(`/api/vote/${token}/votes/${alice.id}`);
  assert.equal(closedLink.status, 404);
});

test('two writes landing out of order merge — no rating is dropped, voted logs once', async () => {
  const { round, a, b, c, session } = await setup();
  const [alice] = round.members;
  const full = { [a.id]: { rating: 5 }, [b.id]: { rating: 3 }, [c.id]: { rating: 1 } };

  // The complete column lands first, then an earlier one-card write arrives late.
  await request(app).post(votePath(round.id, session.id, alice.id)).send({ votes: full });
  await request(app).post(votePath(round.id, session.id, alice.id))
    .send({ votes: { [a.id]: { rating: 5 } } });

  await request(app).post(`/api/rounds/${round.id}/sessions/${session.id}/close`).send({});
  const closed = sessionOf(await getRound(round.id), session.id);
  assert.deepEqual(closed.votes[alice.id], full);
  assert.equal(closed.events.filter((e) => e.type === 'voted').length, 1);
});

test('per-tap writes log voted only on the tap that completes the column', async () => {
  const { round, a, b, c, session } = await setup();
  const [alice] = round.members;
  for (const [gid, rating] of [[a.id, 4], [b.id, 4], [c.id, 4]]) {
    const before = sessionOf(await getRound(round.id), session.id);
    assert.deepEqual(before.votedIds, [], 'not voted before the last card');
    await request(app).post(votePath(round.id, session.id, alice.id))
      .send({ votes: { [gid]: { rating } } });
  }
  const open = sessionOf(await getRound(round.id), session.id);
  assert.deepEqual(open.votedIds, [alice.id]);
  assert.equal(open.events.filter((e) => e.type === 'voted').length, 1);
});
