'use strict';

/*
 * The MCP tools (#1898). Each is a schema, a description written for a model, and
 * a `run(ctx, args)` that answers a plain object. lib/mcp/index.js registers them
 * and does what is the same for all: the error shape, the scope check, the count.
 *
 * `ctx` is { userId, repo }, the account the token stands for and its own
 * tenant's repo. A round is reached ONLY through `openRound`, which resolves a
 * shared round the way /api does (lib/tenant.js) and hides the votes of a session
 * still collecting them, so no tool can forget either.
 */

const { z } = require('zod');
const repo = require('../repo');
const { roundGrantOf, reachableRounds } = require('../tenant');
const { redactRoundVotes } = require('../session-votes');
const { normalizeRole } = require('../../public/js/round-roles');
const { newestSessionsFirst } = require('../../public/js/session-order');
const { fitsPlayerCount } = require('../../public/js/draw-pool');
const { sessionOutcome } = require('../../public/js/session-outcome');
const { gameScores } = require('./scores');
const shape = require('./shape');

// A refusal the model should read. Everything else thrown is our fault and
// reaches the client as "internal error" (lib/mcp/index.js).
class ToolError extends Error {}

const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const id = (what) => z.string().min(1).max(100).describe(what);
const roundId = id('Round id, from list_rounds');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const paging = {
  limit: z.number().int().min(1).max(PAGE_MAX).optional().describe(`How many to return, default ${PAGE_DEFAULT}`),
  offset: z.number().int().min(0).max(100000).optional().describe('How many to skip, for the next page'),
};

const page = (all, { limit = PAGE_DEFAULT, offset = 0 }) => ({ total: all.length, offset, items: all.slice(offset, offset + limit) });

async function openRound(ctx, rid) {
  const grant = await roundGrantOf(ctx.userId, rid);
  const scoped = grant ? repo.forTenant(grant.ownerTenantId) : ctx.repo;
  const round = await scoped.getRound(rid);
  if (!round) throw new ToolError('No such round. Call list_rounds for the ids this account can use.');
  return { round: redactRoundVotes(round), role: grant ? normalizeRole(grant.role) : 'owner', repo: scoped };
}

const fold = (s) => String(s || '').toLowerCase();

const TOOLS = {
  list_rounds: {
    title: 'List rounds',
    description: 'All rounds (gaming groups) this account can use, with members, counts and the last game played. Start here: every other tool needs a round id from it.',
    input: {},
    async run(ctx) {
      const { own, shared } = await reachableRounds(ctx.repo, ctx.userId);
      return { rounds: [...own, ...shared].map(shape.roundLine) };
    },
  },

  get_round: {
    title: 'Show a round',
    description: 'One round: its members and tags with their ids, and how many games it has in each state. Use it to find member or tag ids.',
    input: { roundId },
    async run(ctx, args) {
      const { round, role } = await openRound(ctx, args.roundId);
      return shape.roundDetail(round, role);
    },
  },

  list_games: {
    title: 'List games',
    description: 'The games of a round with score, plays and player range, best score first. "score" is the group\'s own rating, 5 is best; it is missing when nobody has rated or played the game. By default only the active shelf, not retired, completed or wished-for games.',
    input: {
      roundId,
      state: z.enum(['active', 'retired', 'completed', 'wishlist', 'all']).optional().describe('Default active'),
      search: z.string().max(100).optional().describe('Part of the title, any case'),
      tag: z.string().max(100).optional().describe('Tag name or tag id'),
      players: z.number().int().min(1).max(100).optional().describe('Only games that fit this many players'),
      ...paging,
    },
    async run(ctx, args) {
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
      const rank = (g) => scores.get(g.id).score ?? -Infinity;
      games.sort((a, b) => rank(b) - rank(a) || (a.title < b.title ? -1 : 1));
      const { items, ...rest } = page(games, args);
      return { ...rest, games: items.map((g) => shape.gameLine(round, g, scores.get(g.id))) };
    },
  },

  get_game: {
    title: 'Show a game',
    description: 'One game of a round in detail: score, plays, complexity, categories, owners, and its most recent sessions.',
    input: { roundId, gameId: id('Game id, from list_games') },
    async run(ctx, args) {
      const { round } = await openRound(ctx, args.roundId);
      const game = round.games.find((g) => g.id === args.gameId);
      if (!game) throw new ToolError('No such game in this round. Call list_games for the ids.');
      const played = newestSessionsFirst(round.sessions.filter((s) => s.chosenGameId === game.id && sessionOutcome(s) === 'played'));
      return {
        ...shape.gameDetail(round, game, gameScores(round).get(game.id)),
        recentSessions: played.slice(0, 5).map((s) => shape.sessionLine(round, s)),
      };
    },
  },

  list_sessions: {
    title: 'List sessions',
    description: 'The sessions (game nights) of a round, newest first: date, what was played, who won. outcome is played, open, cancelled or split.',
    input: {
      roundId,
      from: day.optional().describe('First day, YYYY-MM-DD'),
      to: day.optional().describe('Last day, YYYY-MM-DD'),
      gameId: id('Only sessions where this game was played').optional(),
      ...paging,
    },
    async run(ctx, args) {
      const { round } = await openRound(ctx, args.roundId);
      const on = (s) => String(s.createdAt).slice(0, 10);
      const all = newestSessionsFirst(round.sessions.filter((s) => (!args.from || on(s) >= args.from)
        && (!args.to || on(s) <= args.to) && (!args.gameId || s.chosenGameId === args.gameId)));
      const { items, ...rest } = page(all, args);
      return { ...rest, sessions: items.map((s) => shape.sessionLine(round, s)) };
    },
  },

  get_session: {
    title: 'Show a session',
    description: 'One session in detail: participants, the games that were up for the vote with everyone\'s votes (1 to 5), winners, points. While a vote is still running, the votes are hidden.',
    input: { roundId, sessionId: id('Session id, from list_sessions') },
    async run(ctx, args) {
      const { round } = await openRound(ctx, args.roundId);
      const session = round.sessions.find((s) => s.id === args.sessionId);
      if (!session) throw new ToolError('No such session in this round. Call list_sessions for the ids.');
      return shape.sessionDetail(round, session);
    },
  },
};

module.exports = { TOOLS, ToolError };
