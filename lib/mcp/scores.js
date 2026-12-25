'use strict';

/*
 * A game's shelf figures for the MCP tools (#1898): the Spielwirbel-Score, plays
 * and rating count the Regal shows, computed from the sessions on every call and
 * never stored.
 *
 * The arithmetic is public/js/vote-score.js's; only the walk over the sessions is
 * restated, because game-stats.js lives in the shared browser scope and cannot be
 * required. test/mcp-scores.test.js holds the two to one answer over one round.
 */

const { SCORE_MIN, scoreRatings, eveningEvidence, shelfScore, playCounts, playEvidence } = require('../../public/js/vote-score');
const { sessionRatings } = require('../../public/js/session-ratings');
const { sessionPeople, sessionRaters } = require('../../public/js/session-people');
const { sessionOutcome } = require('../../public/js/session-outcome');

// Map gameId -> { score, plays, ratings }, in ONE walk of the sessions: asking
// per game would be quadratic (game-stats.js roundScoreIndex says how badly).
function gameScores(round) {
  const byGame = new Map(round.games.map((g) => [g.id, { count: 0, evenings: [] }]));
  for (const s of round.sessions) {
    const votes = new Map();
    for (const r of sessionRatings(s, sessionRaters(round, s))) {
      const entry = byGame.get(r.gameId);
      if (!entry || !s.gameIds.includes(r.gameId)) continue;
      entry.count += 1;
      if (r.kind === 'vote') votes.set(r.gameId, [...(votes.get(r.gameId) || []), r.rating]);
    }
    for (const [gid, ratings] of votes) byGame.get(gid).evenings.push(scoreRatings(ratings));
  }
  const plays = playCounts(round);
  const evidence = playEvidence(round, sessionPeople);
  const out = new Map();
  for (const [gid, { count, evenings }] of byGame) {
    const { sum, evenings: rated } = eveningEvidence(evenings);
    const play = evidence.get(gid);
    const score = shelfScore(sum, rated, play ? play.count : 0, play ? play.sum : undefined);
    out.set(gid, {
      // Never below what the app itself displays.
      score: score == null ? null : Math.round(Math.max(SCORE_MIN, score) * 10) / 10,
      plays: plays.get(gid) || 0,
      ratings: count,
    });
  }
  return out;
}

// Map gameId -> the instant it was last played to the end; a game missing here never was.
// The repo hands out a round's sessions oldest first, so the last one to write wins.
function lastPlays(round) {
  const out = new Map();
  for (const s of round.sessions) {
    if (s.chosenGameId && sessionOutcome(s) === 'played') out.set(s.chosenGameId, s.createdAt);
  }
  return out;
}

module.exports = { gameScores, lastPlays };
