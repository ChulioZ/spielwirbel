'use strict';

/*
 * The MCP tools that read (#1898), and the full table with the ones that write
 * (write-tools.js). Each is a schema, a description written for a model, and
 * a `run(ctx, args)` that answers a plain object. lib/mcp/index.js registers them
 * and does what is the same for all: the error shape, the scope check, the count.
 *
 * `ctx` is { userId, tenantId, repo }, the account the token stands for and its
 * own tenant's repo. A round is reached ONLY through `openRound` (open-round.js).
 */

const { z } = require('zod');
const { reachableRounds } = require('../tenant');
const { newestSessionsFirst } = require('../../public/js/session-order');
const { fitsPlayerCount } = require('../../public/js/draw-pool');
const { roundPlaytimeIndex } = require('../../public/js/session-duration');
const { sessionOutcome } = require('../../public/js/session-outcome');
const { ToolError, openRound, findSession, id, roundId, fold } = require('./open-round');
const { callApi } = require('./api');
const { isVotingOpen } = require('../session-votes');
const { sessionPeople } = require('../../public/js/session-people');
const { gameScores, lastPlays } = require('./scores');
const { timeZone, checkDay, dayIn } = require('./days');
const shape = require('./shape');
const { add_game, update_game, start_vote, cast_vote, start_session, finish_session, log_past_session } = require('./write-tools');

const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const paging = {
  limit: z.number().int().min(1).max(PAGE_MAX).optional().describe(`How many to return, default ${PAGE_DEFAULT}`),
  offset: z.number().int().min(0).max(100000).optional().describe('How many to skip, for the next page'),
};

const page = (all, { limit = PAGE_DEFAULT, offset = 0 }) => ({ total: all.length, offset, items: all.slice(offset, offset + limit) });

// Which games someone rated comes from the app's own route, which never says how.
async function openVote(ctx, round, s, seat) {
  const people = sessionPeople(round, s);
  const mine = seat && people.some((p) => p.id === seat.id);
  const rated = mine ? (await callApi(ctx, 'GET', [round.id, 'sessions', s.id, 'votes', seat.id])).body.ratedIds || [] : [];
  const titles = new Map(round.games.map((g) => [g.id, g.title]));
  return {
    roundId: round.id,
    round: round.name,
    sessionId: s.id,
    startedAt: s.createdAt,
    you: mine ? seat.name : 'not taking part',
    people: people.map((p) => ({ name: p.name, finished: s.votedIds.includes(p.id) })),
    games: s.gameIds.map((gid) => ({ id: gid, title: titles.get(gid), ...(mine ? { ratedByYou: rated.includes(gid) } : {}) })),
    voteAt: shape.sessionLink(round.id, s.id),
  };
}

const TOOLS = {
  list_rounds: {
    title: 'List rounds',
    description: 'All rounds (gaming groups) this account can use, with members, counts and the last game played. Start here: the other tools take a round id from it.',
    input: { timeZone },
    async run(ctx, args) {
      const dayOf = dayIn(args.timeZone);
      const { own, shared } = await reachableRounds(ctx.repo, ctx.userId);
      return { rounds: [...own, ...shared].map((r) => shape.roundLine(r, dayOf)) };
    },
  },

  get_round: {
    title: 'Show a round',
    description: 'One round: its members and tags with their ids, and how many games it has in each state. Use it to find member or tag ids. A member marked removed is no longer in the group and cannot join a new session.',
    input: { roundId },
    async run(ctx, args) {
      const { round, role } = await openRound(ctx, args.roundId);
      return shape.roundDetail(round, role, ctx.userId);
    },
  },

  list_games: {
    title: 'List games',
    description: 'The games of a round with score, plays, player range and the day each was last played (missing if it never was), best score first unless sorted otherwise. "score" is the group\'s own rating, 5 is best; it is missing when nobody has rated or played the game. By default only the active shelf, not retired, completed or wished-for games.',
    input: {
      roundId,
      state: z.enum(['active', 'retired', 'completed', 'wishlist', 'all']).optional().describe('Default active'),
      search: z.string().max(100).optional().describe('Part of the title, any case'),
      tag: z.string().max(100).optional().describe('Tag name or tag id'),
      players: z.number().int().min(1).max(100).optional().describe('Only games that fit this many players'),
      sort: z.enum(['score', 'longestUnplayed']).optional().describe('Default score. longestUnplayed: never played first, then the longest ago'),
      timeZone,
      ...paging,
    },
    async run(ctx, args) {
      const dayOf = dayIn(args.timeZone);
      const { round } = await openRound(ctx, args.roundId);
      const state = args.state || 'active';
      let games = round.games.filter((g) => state === 'all' || shape.gameState(g) === state);
      if (args.search) games = games.filter((g) => fold(g.title).includes(fold(args.search)));
      if (args.tag) {
        const tag = (round.tags || []).find((t) => t.id === args.tag || fold(t.name) === fold(args.tag));
        if (!tag) throw new ToolError('This round has no such tag. Call get_round for its tags.');
        games = games.filter((g) => (g.tagIds || []).includes(tag.id));
      }
      if (args.players) games = games.filter((g) => fitsPlayerCount(g, args.players));
      const scores = gameScores(round);
      const last = lastPlays(round);
      const rank = args.sort === 'longestUnplayed'
        ? (g) => -(Date.parse(last.get(g.id)) || 0)
        : (g) => scores.get(g.id).score ?? -1;
      games.sort((a, b) => rank(b) - rank(a) || (a.title < b.title ? -1 : 1));
      const { items, ...rest } = page(games, args);
      const playtimes = roundPlaytimeIndex(round);
      return { ...rest, games: items.map((g) => ({
        ...shape.gameLine(round, g, scores.get(g.id), playtimes),
        ...(last.has(g.id) ? { lastPlayed: dayOf(last.get(g.id)) } : {}),
      })) };
    },
  },

  get_game: {
    title: 'Show a game',
    description: 'One game of a round in detail: score, plays, complexity, categories, owners, and its most recent sessions.',
    input: { roundId, gameId: id('Game id, from list_games'), timeZone },
    async run(ctx, args) {
      const dayOf = dayIn(args.timeZone);
      const { round } = await openRound(ctx, args.roundId);
      const game = round.games.find((g) => g.id === args.gameId);
      if (!game) throw new ToolError('No such game in this round. Call list_games for the ids.');
      const played = newestSessionsFirst(round.sessions.filter((s) => s.chosenGameId === game.id && sessionOutcome(s) === 'played'));
      return {
        ...shape.gameDetail(round, game, gameScores(round).get(game.id)),
        recentSessions: played.slice(0, 5).map((s) => shape.sessionLine(round, s, dayOf)),
      };
    },
  },

  list_sessions: {
    title: 'List sessions',
    description: 'The sessions (game nights) of a round, newest first: date (with a time only where one was recorded), what was played, who won. outcome is played, open, cancelled or split.',
    input: {
      roundId,
      from: day.optional().describe('First day, YYYY-MM-DD'),
      to: day.optional().describe('Last day, YYYY-MM-DD'),
      gameId: id('Only sessions where this game was played').optional(),
      timeZone,
      ...paging,
    },
    async run(ctx, args) {
      checkDay(args.from);
      checkDay(args.to);
      if (args.from > args.to) throw new ToolError('from must not be after to.');
      const dayOf = dayIn(args.timeZone);
      const { round } = await openRound(ctx, args.roundId);
      const on = (s) => dayOf(s.createdAt) || '';
      const all = newestSessionsFirst(round.sessions.filter((s) => (!args.from || on(s) >= args.from)
        && (!args.to || on(s) <= args.to) && (!args.gameId || s.chosenGameId === args.gameId)));
      const { items, ...rest } = page(all, args);
      return { ...rest, sessions: items.map((s) => shape.sessionLine(round, s, dayOf)) };
    },
  },

  get_session: {
    title: 'Show a session',
    description: 'One session in detail: participants, the games that were up for the vote with everyone\'s votes (1 to 5), winners, points. While a vote is still running, the votes are hidden.',
    input: { roundId, sessionId: id('Session id, from list_sessions'), timeZone },
    async run(ctx, args) {
      const dayOf = dayIn(args.timeZone);
      const { round } = await openRound(ctx, args.roundId);
      return shape.sessionDetail(round, findSession(round, args.sessionId), dayOf);
    },
  },

  list_open_votes: {
    title: 'List open votes',
    description: 'Every vote still open in the rounds this account can use: the drawn games, who has finished rating, and which games this user has not rated yet. Nobody\'s ratings are shown before a vote is closed. Pass the user\'s own ratings to cast_vote.',
    input: {},
    async run(ctx) {
      const { own, shared } = await reachableRounds(ctx.repo, ctx.userId);
      const votes = [];
      for (const { id: rid } of [...own, ...shared].filter((r) => (r.openSessions || []).length)) {
        const { round } = await openRound(ctx, rid);
        const seat = shape.ownSeat(round, ctx.userId);
        for (const s of round.sessions.filter(isVotingOpen)) votes.push(await openVote(ctx, round, s, seat));
      }
      return { votes: votes.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)) };
    },
  },

  add_game,
  update_game,
  start_vote,
  cast_vote,
  start_session,
  finish_session,
  log_past_session,
};

module.exports = { TOOLS, ToolError };
