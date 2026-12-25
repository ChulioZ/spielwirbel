'use strict';

/*
 * The MCP tools that change something (#1898): add a game, correct one, log an
 * evening that already happened. Nothing here deletes, retires, shares or votes.
 *
 * Each one works out what the model meant (names to ids, a day to an instant),
 * refuses anything ambiguous by naming the candidates, and then calls the app's
 * own route (api.js). It answers with what a fresh read shows, not with what it
 * believes it wrote.
 */

const { z } = require('zod');
const { getProvider } = require('../providers');
const { cached } = require('../provider-cache');
const storage = require('../storage');
const { logger } = require('../observability');
const { ownerPresetFor } = require('../../public/js/owner-picker');
const { PLAYTIME_OVERRIDE_MAX } = require('../../public/js/draw-pool');
const { DURATION_MIN, DURATION_MAX } = require('../../public/js/session-duration');
const { MAX_SESSION_GUESTS, GUEST_NAME_MAX } = require('../../public/js/session-people');
const { ENDINGS } = require('../../public/js/session-outcome');
const { callApi } = require('./api');
const { ToolError, openRound, id, roundId, fold } = require('./open-round');
const { gameScores } = require('./scores');
const shape = require('./shape');

/* ---------------------------------- the route's answer ------------------------------ */

const REFUSALS = {
  not_owner: 'This account\'s role in the round does not allow that.',
  quota_games: 'This round is full: it holds as many games as a round may have.',
};

async function write(ctx, method, segments, body) {
  const res = await callApi(ctx, method, segments, body);
  if (res.status < 400) return res.body;
  const code = String((res.body && res.body.error) || '');
  if (res.status >= 500 || !code) throw new Error('mcp: the route failed');
  throw new ToolError(REFUSALS[code] || `Spielwirbel refused this: ${code}`);
}

// The second half of a tool that needs two writes. The first one is in the round
// by now, so "try again" would create it twice: say what exists instead.
async function finishUp(done, step) {
  try {
    return await step();
  } catch (err) {
    if (!(err instanceof ToolError)) logger.error({ event: 'mcp_second_write_failed', name: err && err.name });
    throw new ToolError(`${done} Do not repeat the call; complete it in the app.`);
  }
}

/* --------------------------------- names a model gives ------------------------------ */

const list = (rows, name) => rows.map((r) => `${name(r)} (${r.id})`).join(', ');

// One entry of `rows` per wanted name or id. An unknown or ambiguous one is a
// refusal that lists the choices: picking for the model could credit the wrong person.
function resolveAll(wanted, rows, { name, what, hint }) {
  const out = wanted.map((w) => {
    const byId = rows.find((r) => r.id === w);
    if (byId) return byId;
    const hits = rows.filter((r) => fold(name(r)) === fold(w));
    if (hits.length === 1) return hits[0];
    if (hits.length) throw new ToolError(`More than one ${what} is called "${w}". Use the id: ${list(hits, name)}.`);
    throw new ToolError(`No ${what} "${w}". ${rows.length ? `There are: ${list(rows, name)}.` : 'There are none.'}${hint ? ` ${hint}` : ''}`);
  });
  return [...new Set(out)];
}

const tagIdsOf = (round, tags) => resolveAll(tags, round.tags || [], {
  name: (t) => t.name, what: 'tag', hint: 'New tags are created in the app.',
}).map((t) => t.id);

const findGame = (round, gid) => {
  const game = round.games.find((g) => g.id === gid);
  if (!game) throw new ToolError('No such game in this round. Call list_games for the ids.');
  return game;
};

/* --------------------------------------- games -------------------------------------- */

const players = z.number().int().min(1).max(999);
const minutes = z.number().int().min(1).max(PLAYTIME_OVERRIDE_MAX);
const gameFields = {
  title: z.string().trim().min(1).max(200).optional(),
  minPlayers: players.optional(),
  maxPlayers: players.optional(),
  minPlaytime: minutes.optional().describe('Playing time in minutes; give both ends, the same number twice if it is one figure'),
  maxPlaytime: minutes.optional(),
  bggId: z.string().regex(/^[1-9]\d{0,8}$/, 'must be the number from the game\'s BoardGameGeek address').optional()
    .describe('BoardGameGeek id, the number in boardgamegeek.com/boardgame/13/catan'),
};

function playtimeFrom({ minPlaytime, maxPlaytime }) {
  if (minPlaytime === undefined && maxPlaytime === undefined) return null;
  if (minPlaytime === undefined || maxPlaytime === undefined) throw new ToolError('Give minPlaytime and maxPlaytime together.');
  if (maxPlaytime < minPlaytime) throw new ToolError('maxPlaytime must not be below minPlaytime.');
  return { min: minPlaytime, max: maxPlaytime };
}

// The same lookup, under the same cache key, as the add-game dialog's.
async function bggGame(bggId) {
  const bgg = getProvider('bgg');
  let found;
  try {
    found = await cached(`bgg:game:${bgg.resolveLocale()}:${bggId}`, () => bgg.detail(bggId));
  } catch (err) {
    logger.warn({ event: 'lookup_provider_failed', provider: 'bgg', op: 'detail', message: err.message });
    throw new ToolError('BoardGameGeek cannot be reached right now. Try again later, or leave out bggId.');
  }
  if (!found || !found.title) throw new ToolError('BoardGameGeek has no game with this id. Check it, or leave out bggId.');
  return found;
}

const sourceFields = (found, bggId) => ({ sourceProvider: 'bgg', sourceExternalId: bggId, sourceUrl: found.url || undefined });
const bggIdOf = (g) => (g.source && g.source.provider === 'bgg' ? String(g.source.externalId) : null);

async function showGame(ctx, rid, gid) {
  const { round } = await openRound(ctx, rid);
  return shape.gameDetail(round, findGame(round, gid), gameScores(round).get(gid));
}

const add_game = {
  title: 'Add a game',
  description: 'Put a game on a round\'s shelf: a game the group owns. With bggId, title, player range and cover come from BoardGameGeek unless given; without it, title, minPlayers and maxPlayers are required. Refused when the round already has the game. Only add what the user asked for.',
  input: {
    roundId,
    ...gameFields,
    tags: z.array(z.string().min(1).max(100)).max(50).optional().describe('Names or ids of the round\'s existing tags'),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const tagIds = tagIdsOf(round, args.tags || []);
    const playtime = playtimeFrom(args);
    const found = args.bggId ? await bggGame(args.bggId) : null;
    const pick = (key) => args[key] ?? (found && found[key]) ?? undefined;
    const [title, minPlayers, maxPlayers] = ['title', 'minPlayers', 'maxPlayers'].map(pick);
    const missing = Object.entries({ title, minPlayers, maxPlayers }).filter(([, v]) => v === undefined).map(([k]) => k);
    if (missing.length) throw new ToolError(`Still needed: ${missing.join(', ')}.`);
    // The app shows the shelf while you add; a model repeating a timed-out call does not see it.
    const twin = round.games.find((g) => fold(g.title) === fold(title) || (args.bggId && bggIdOf(g) === args.bggId));
    if (twin) throw new ToolError(`The round already has "${twin.title}" (${twin.id}, ${shape.gameState(twin)}). Use update_game to change it.`);
    const game = await write(ctx, 'POST', [args.roundId, 'games'], {
      title,
      minPlayers,
      maxPlayers,
      tagIds,
      // What the add-game dialog starts from. The route remembers the owners it is
      // sent, so sending none would wipe the person's own default.
      ownerIds: ownerPresetFor(round, ctx.userId),
      ...(found ? { ...sourceFields(found, args.bggId), imageUrl: found.imageUrl || undefined } : {}),
    });
    if (playtime) {
      await finishUp(`"${title}" was added (${game.id}), but not its playing time.`,
        () => write(ctx, 'PATCH', [args.roundId, 'games', game.id], { playtimeOverride: playtime }));
    }
    return showGame(ctx, args.roundId, game.id);
  },
};

const update_game = {
  title: 'Correct a game',
  replaces: true,
  description: 'Change a game\'s title, player range, playing time, tags or BoardGameGeek link. Only the fields you give change, and each replaces what was there: tags is the complete new list. Read the game with get_game first.',
  input: {
    roundId,
    gameId: id('Game id, from list_games'),
    ...gameFields,
    tags: z.array(z.string().min(1).max(100)).max(50).optional().describe('ALL tags the game should have, as names or ids of the round\'s tags; [] removes them'),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const game = findGame(round, args.gameId);
    const playtime = playtimeFrom(args);
    const body = {};
    for (const key of ['title', 'minPlayers', 'maxPlayers']) if (args[key] !== undefined) body[key] = args[key];
    if (args.tags) body.tagIds = tagIdsOf(round, args.tags);
    if (playtime) body.playtimeOverride = playtime;
    const linked = bggIdOf(game);
    if (args.bggId && linked && linked !== args.bggId) {
      throw new ToolError(`This game is linked to BoardGameGeek id ${linked}. Remove that link in the app first.`);
    }
    if (args.bggId && !linked) {
      const found = await bggGame(args.bggId);
      Object.assign(body, sourceFields(found, args.bggId), { applyWeight: true });
      // A photo the group uploaded would be deleted by a new cover; keep it.
      if (found.imageUrl && !storage.isHostedImage(game.image)) body.imageUrl = found.imageUrl;
    }
    if (!Object.keys(body).length && !args.bggId) throw new ToolError('Nothing to change: give at least one field.');
    if (Object.keys(body).length) await write(ctx, 'PATCH', [args.roundId, 'games', game.id], body);
    return showGame(ctx, args.roundId, game.id);
  },
};

/* -------------------------------------- sessions ------------------------------------ */

const HOUR = 60 * 60 * 1000;

// A bare day becomes an instant that is that same day from Hawaii to New Zealand
// (the app takes 20:00 where the user sits, which the server cannot know). Today
// counts as now. A day no place on earth has reached yet is a mistake.
function playedAt(day, now = Date.now()) {
  const at = Date.parse(`${day}T10:00:00.000Z`);
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== day) throw new ToolError(`${day} is not a date.`);
  if (day > new Date(now + 14 * HOUR).toISOString().slice(0, 10)) throw new ToolError(`${day} is in the future. Only evenings that already happened can be logged.`);
  return new Date(Math.min(at, now)).toISOString();
}

const log_past_session = {
  title: 'Log a past session',
  description: 'Record a game the group has already played: the day, who was there, and who won or how it ended. It counts at once in the group\'s statistics. Every call records another session, so check list_sessions before repeating one. Ask the user if you are unsure who took part or who won.',
  input: {
    roundId,
    gameId: id('Game id, from list_games'),
    playedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').describe('The day it was played, YYYY-MM-DD'),
    members: z.array(z.string().min(1).max(100)).min(1).max(100).describe('Members who played, by name or id, from get_round'),
    guests: z.array(z.string().trim().min(1).max(GUEST_NAME_MAX)).max(MAX_SESSION_GUESTS).optional().describe('Names of players who are not members of the round'),
    winners: z.array(z.string().min(1).max(100)).max(100).optional().describe('Who won, by name or id, out of the members and guests given'),
    ending: z.enum(ENDINGS).optional().describe('Instead of winners. lost: the group lost together; noWinner: nobody won; ongoing: to be continued'),
    durationMinutes: z.number().int().min(DURATION_MIN).max(DURATION_MAX).optional(),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const game = findGame(round, args.gameId);
    if (args.ending && args.winners && args.winners.length) throw new ToolError('Give winners or ending, not both.');
    const seated = resolveAll(args.members, round.members, {
      name: (m) => m.name, what: 'member', hint: 'Anyone else belongs in guests.',
    });
    const guests = args.guests || [];
    guests.forEach((g, i) => {
      const member = round.members.find((m) => fold(m.name) === fold(g));
      if (member) throw new ToolError(`"${g}" is a member (${member.id}): list them in members. If this is someone else, give the guest a name that tells them apart.`);
      if (guests.findIndex((x) => fold(x) === fold(g)) !== i) throw new ToolError(`Two guests are called "${g}". Give them names that tell them apart.`);
    });
    // Guest ids do not exist before the route has minted them, so a winner is
    // resolved against stand-ins and translated afterwards.
    const people = [...seated.map((m) => ({ id: m.id, name: m.name })), ...guests.map((name, i) => ({ id: `guest ${i + 1}`, name, guest: i }))];
    const winners = resolveAll(args.winners || [], people, { name: (p) => p.name, what: 'player of this session' });
    const playedOn = playedAt(args.playedOn);

    const made = await write(ctx, 'POST', [args.roundId, 'sessions'], {
      gameId: game.id,
      playedOn,
      memberIds: seated.map((m) => m.id),
      guests,
      ...(args.durationMinutes ? { durationMinutes: args.durationMinutes } : {}),
    });
    if (winners.length || args.ending) {
      await finishUp(`The session was logged (${made.session.id}), but not who won or how it ended.`,
        () => write(ctx, 'POST', [args.roundId, 'sessions', made.session.id, 'finish'], {
          winnerIds: winners.map((w) => (w.guest === undefined ? w.id : made.guests[w.guest].id)),
          ...(args.ending ? { ending: args.ending } : {}),
        }));
    }
    const after = (await openRound(ctx, args.roundId)).round;
    return shape.sessionDetail(after, after.sessions.find((s) => s.id === made.session.id));
  },
};

module.exports = { add_game, update_game, log_past_session, playedAt };
