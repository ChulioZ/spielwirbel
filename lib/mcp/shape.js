'use strict';

/*
 * What an AI app gets to see (#1898): every answer is BUILT here field by field,
 * never a stored object passed on. So a field added to a round, a member or a
 * game tomorrow stays private until somebody writes it down here.
 *
 * Deliberately left out: which account sits behind a seat, e-mail addresses,
 * chat and comments, photos, purchase prices, and who borrowed a box.
 */

const { appBaseUrl } = require('../canonical');
const { sessionPeople } = require('../../public/js/session-people');
const { sessionRatings } = require('../../public/js/session-ratings');
const { gamePlaytime } = require('../../public/js/draw-pool');
const { roundPlaytimeIndex } = require('../../public/js/session-duration');
const { sessionOutcome, sessionEnding } = require('../../public/js/session-outcome');
const { dayIn, sessionDate } = require('./days');

// Absent beats null: a model reads fewer tokens, and "not recorded" is one shape.
const compact = (o) => Object.fromEntries(
  Object.entries(o).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)),
);

function gameState(g) {
  if (g.wish) return 'wishlist';
  if (g.guestGame) return 'guest';
  if (g.retired) return 'retired';
  if (g.completed) return 'completed';
  return 'active';
}

const roundLine = (r, dayOf) => compact({
  id: r.id,
  name: r.name,
  members: r.members.map((m) => m.name),
  activeGames: r.gameCount,
  sessions: r.sessionCount,
  played: r.playedCount,
  lastPlayed: r.lastPlayed ? { game: r.lastPlayed.gameTitle, date: dayOf(r.lastPlayed.at), winners: r.lastPlayed.winnerNames } : null,
  role: r.role || 'owner',
});

function roundDetail(round, role, userId) {
  const own = ownSeat(round, userId);
  const states = {};
  for (const g of round.games) states[gameState(g)] = (states[gameState(g)] || 0) + 1;
  return compact({
    id: round.id,
    name: round.name,
    role,
    members: round.members.map((m) => compact({ id: m.id, name: m.name, you: m === own || null, removed: m.retired || null })),
    tags: (round.tags || []).map((t) => ({ id: t.id, name: t.name })),
    games: states,
    sessions: round.sessions.length,
    played: round.sessions.filter((s) => sessionOutcome(s) === 'played').length,
  });
}

// `playtimes`: a list builds the index once and passes it, since each build walks
// every session.
function gameLine(round, g, stats, playtimes = roundPlaytimeIndex(round)) {
  // The playing time the app shows: the round's own figure before BGG's.
  const { minPlaytime, maxPlaytime } = gamePlaytime(g, playtimes);
  const tags = new Map((round.tags || []).map((t) => [t.id, t.name]));
  return compact({
    id: g.id,
    title: g.title,
    state: gameState(g),
    minPlayers: g.minPlayers,
    maxPlayers: g.maxPlayers,
    minPlaytime,
    maxPlaytime,
    tags: (g.tagIds || []).map((id) => tags.get(id)).filter(Boolean),
    score: stats.score,
    plays: stats.plays,
    ratings: stats.ratings,
  });
}

function gameDetail(round, g, stats) {
  const names = new Map(round.members.map((m) => [m.id, m.name]));
  return compact({
    ...gameLine(round, g, stats),
    complexity: g.weight,
    minAge: g.minAge,
    categories: g.categories,
    mechanics: g.mechanics,
    designers: g.designers,
    owners: (g.ownerIds || []).map((id) => names.get(id)).filter(Boolean),
    pitch: g.pitch,
    bggId: g.source && g.source.provider === 'bgg' ? String(g.source.externalId) : null,
  });
}

const sessionLink = (rid, sid) => `${appBaseUrl()}/round/${encodeURIComponent(rid)}/session/${encodeURIComponent(sid)}`;

// The member this account is in the round, if it is linked to one.
const ownSeat = (round, userId) => round.members.find((m) => m.userId && m.userId === userId && !m.retired) || null;

// `dayOf` (days.js) counts days in the caller's time zone.
function sessionLine(round, s, dayOf = dayIn()) {
  const titles = new Map(round.games.map((g) => [g.id, g.title]));
  const people = new Map(sessionPeople(round, s).map((p) => [p.id, p.name]));
  return compact({
    id: s.id,
    date: sessionDate(s, dayOf),
    outcome: sessionOutcome(s),
    ending: sessionEnding(s),
    game: s.chosenGameId ? compact({ id: s.chosenGameId, title: titles.get(s.chosenGameId) }) : null,
    winners: (s.winnerIds || []).map((id) => people.get(id)).filter(Boolean),
    durationMinutes: s.durationMinutes,
  });
}

// `s` comes out of a round that went through redactRoundVotes, so a vote still
// running carries no ratings here either, exactly like in the app.
function sessionDetail(round, s, dayOf) {
  const titles = new Map(round.games.map((g) => [g.id, g.title]));
  const people = sessionPeople(round, s);
  const given = sessionRatings(s, people);
  const by = (gid, kind) => given.filter((r) => r.kind === kind && r.gameId === gid)
    .map((r) => ({ person: r.person.name, rating: r.rating }));
  const scores = s.scores || {};
  return compact({
    ...sessionLine(round, s, dayOf),
    participants: people.map((p) => compact({ id: p.id, name: p.name, guest: p.guest || null })),
    candidates: (s.gameIds || []).map((gid) => compact({ id: gid, title: titles.get(gid), votes: by(gid, 'vote') })),
    ratingsAfterPlaying: s.chosenGameId ? by(s.chosenGameId, 'verdict') : null,
    points: people.filter((p) => Number.isFinite(scores[p.id])).map((p) => ({ person: p.name, points: scores[p.id] })),
  });
}

module.exports = { gameState, roundLine, roundDetail, gameLine, gameDetail, sessionLine, sessionDetail, sessionLink, ownSeat };
