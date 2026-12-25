'use strict';

/* The MCP tools' shelf figures against the app's own (#1898): lib/mcp/scores.js
   walks the sessions itself, because game-stats.js cannot be required, so this
   holds it to `roundScoreIndex` over one round that uses every feature that
   moves a score. */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('./helpers');
const { buildRichRound } = require('./support/rich-round');
const { loadApp } = require('./support/dom');
const { SCORE_MIN } = require('../public/js/vote-score');
const { gameScores } = require('../lib/mcp/scores');

test('score, plays and ratings equal what the shelf shows, for every game', async (t) => {
  const built = await buildRichRound((m, p) => request(app)[m](p));
  // Two evenings with votes on top, one of them voted and played, one with a
  // vote on a game that was never on the ballot.
  const [a, b] = built.members.map((m) => m.id);
  const [g1, g2, g3] = built.games.map((g) => g.id);
  const round = structuredClone(built);
  round.sessions.push(
    { id: 'x1', createdAt: '2026-10-01T20:00:00.000Z', finished: true, done: true, chosenGameId: g1, gameIds: [g1, g2], memberIds: [a, b],
      votes: { [a]: { [g1]: { rating: 5 }, [g2]: { rating: 2 } }, [b]: { [g1]: { rating: 4 }, [g3]: { rating: 5 } } }, verdicts: { [a]: { [g1]: { rating: 3 } } } },
    { id: 'x2', createdAt: '2026-10-02T20:00:00.000Z', done: true, gameIds: [g2], memberIds: [a, b], votes: { [a]: { [g2]: { rating: 1 } }, [b]: {} } },
  );
  const dom = loadApp();
  t.after(() => dom.close());
  const mine = gameScores(round);
  const { byGame } = dom.call('roundScoreIndex', round, round.games);
  let scored = 0;
  for (const g of round.games) {
    const theirs = dom.call('gameStats', round, g.id);
    const shown = theirs.score == null ? null : Math.round(Math.max(SCORE_MIN, theirs.score) * 10) / 10;
    assert.deepEqual(mine.get(g.id), { score: shown, plays: theirs.plays, ratings: theirs.count }, g.title);
    if (shown != null) scored += 1;
  }
  assert.ok(byGame && scored >= 2, 'the fixture scored nothing, so the comparison proved nothing');
});
