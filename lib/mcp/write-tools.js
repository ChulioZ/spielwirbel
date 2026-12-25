'use strict';

/*
 * The MCP tools that change something (#1898): add a game, correct one, start a
 * session (a drawn vote or one chosen game), finish it, log an evening that already
 * happened. Nothing here deletes, retires, shares or rates for
 * anyone but the account holder.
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
const {
  PLAYTIME_OVERRIDE_MAX, PLAYTIME_CHOICES, AGE_CHOICES, WEIGHT_CHOICES, isActiveGame, metadataFilterOptions,
} = require('../../public/js/draw-pool');
const { DURATION_MIN, DURATION_MAX } = require('../../public/js/session-duration');
const { MAX_SESSION_GUESTS, GUEST_NAME_MAX, sessionPeople } = require('../../public/js/session-people');
const { ENDINGS, sessionOutcome } = require('../../public/js/session-outcome');
const { isVotingOpen } = require('../session-votes');
const { callApi } = require('./api');
const { ToolError, openRound, findSession, id, roundId, fold } = require('./open-round');
const { gameScores } = require('./scores');
const shape = require('./shape');
const { isRealDay } = require('./days');

/* ---------------------------------- the route's answer ------------------------------ */

const REFUSALS = {
  not_owner: 'This account\'s role in the round does not allow that.',
  'No matching games in this round': 'No game on the shelf fits these players and filters, so nothing was started. Loosen a filter and try again.',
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

const list = (rows, name) => rows.map((r) => (name(r) === r.id ? r.id : `${name(r)} (${r.id})`)).join(', ');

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
  if (!isRealDay(day)) throw new ToolError(`${day} is not a date.`);
  if (day > new Date(now + 14 * HOUR).toISOString().slice(0, 10)) throw new ToolError(`${day} is in the future. Only evenings that already happened can be logged.`);
  return new Date(Math.min(Date.parse(`${day}T10:00:00.000Z`), now)).toISOString();
}

// Who sat at the table: members by name or id, everyone else as a guest name.
function partyOf(round, { members, guests = [] }) {
  const seated = resolveAll(members, round.members, {
    name: (m) => m.name, what: 'member', hint: 'Anyone else belongs in guests.',
  });
  guests.forEach((g, i) => {
    const member = round.members.find((m) => fold(m.name) === fold(g));
    if (member) throw new ToolError(`"${g}" is a member (${member.id}): list them in members. If this is someone else, give the guest a name that tells them apart.`);
    if (guests.findIndex((x) => fold(x) === fold(g)) !== i) throw new ToolError(`Two guests are called "${g}". Give them names that tell them apart.`);
  });
  return { seated, guests };
}

const winnersAmong = (people, { winners = [], ending }) => {
  if (ending && winners.length) throw new ToolError('Give winners or ending, not both.');
  return resolveAll(winners, people, { name: (p) => p.name, what: 'player of this session' });
};

const showSession = async (ctx, rid, sid) => {
  const { round } = await openRound(ctx, rid);
  return shape.sessionDetail(round, round.sessions.find((s) => s.id === sid));
};

const party = {
  members: z.array(z.string().min(1).max(100)).min(1).max(100).describe('Members at the table, by name or id, from get_round'),
  guests: z.array(z.string().trim().min(1).max(GUEST_NAME_MAX)).max(MAX_SESSION_GUESTS).optional().describe('Names of players who are not members of the round'),
};
const result = {
  winners: z.array(z.string().min(1).max(100)).max(100).optional().describe('Who won, by name or id, out of the people in this session'),
  ending: z.enum(ENDINGS).optional().describe('Instead of winners. lost: the group lost together; noWinner: nobody won; ongoing: to be continued'),
};

// The same game, day and people: most likely a call repeated after a timeout, and it
// would count twice in every statistic.
function sameEvening(round, { gameId, playedOn, seated, guests }) {
  const key = (ids, names) => JSON.stringify([ids.sort(), names.map(fold).sort()]);
  const wanted = key(seated.map((m) => m.id), guests);
  return round.sessions.find((s) => {
    if (s.chosenGameId !== gameId || s.cancelled || String(s.createdAt).slice(0, 10) !== playedOn.slice(0, 10)) return false;
    const people = sessionPeople(round, s);
    return key(people.filter((p) => !p.guest).map((p) => p.id), people.filter((p) => p.guest).map((p) => p.name)) === wanted;
  });
}

const log_past_session = {
  title: 'Log a past session',
  description: 'Record a game the group has already played: the day, who was there, and who won or how it ended. It counts at once in the group\'s statistics. Not for a session started with start_session: that one takes finish_session. Refused when the same people already have this game on that day. Ask the user if you are unsure who took part or who won.',
  input: {
    roundId,
    gameId: id('Game id, from list_games'),
    playedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').describe('The day it was played, YYYY-MM-DD'),
    ...party,
    ...result,
    durationMinutes: z.number().int().min(DURATION_MIN).max(DURATION_MAX).optional(),
    playedAgain: z.boolean().optional().describe('true only if the user says the same people played it more than once that day'),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const game = findGame(round, args.gameId);
    const { seated, guests } = partyOf(round, args);
    // Guest ids do not exist before the route has minted them, so a winner is
    // resolved against stand-ins and translated afterwards.
    const people = [...seated.map((m) => ({ id: m.id, name: m.name })), ...guests.map((name, i) => ({ id: `guest ${i + 1}`, name, guest: i }))];
    const winners = winnersAmong(people, args);
    const playedOn = playedAt(args.playedOn);
    const twin = !args.playedAgain && sameEvening(round, { gameId: game.id, playedOn, seated, guests });
    if (twin && !twin.finished) throw new ToolError(`"${game.title}" is still running with these people (${twin.id}). Record its result with finish_session.`);
    if (twin) throw new ToolError(`This is already recorded: "${game.title}" with the same people on that day (${twin.id}). If they played it more than once, send playedAgain: true.`);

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
    return showSession(ctx, args.roundId, made.session.id);
  },
};

// A game is on the table: chosen, no vote still open, not finished, cancelled or split.
const isRunning = (s) => !!s.chosenGameId && s.done && sessionOutcome(s) === 'open';

// Those who sit down now. A removed member cannot, though a past evening may name them.
function partyNow(round, args) {
  const { seated, guests } = partyOf(round, args);
  const left = seated.find((m) => m.retired);
  if (left) throw new ToolError(`${left.name} was removed from the round. Someone has to bring them back in the app first.`);
  return { seated, body: { memberIds: seated.map((m) => m.id), guests } };
}

// A model repeating a call that timed out does not see what the app would show:
// the same people already at it. Forgotten ones from another day do not count.
const TWIN_MS = 12 * 3600e3;
const twinOf = (round, seated, same) => round.sessions.find((s) => same(s) && Date.now() - Date.parse(s.createdAt) < TWIN_MS
  && sessionPeople(round, s).some((p) => seated.some((m) => m.id === p.id)));

const step = (choices, what) => z.union(choices.map((n) => z.literal(n))).optional().describe(`${what}. One of ${choices.join(', ')}`);
const names = (what) => z.array(z.string().min(1).max(100)).max(50).optional().describe(what);
const drawFilters = z.strictObject({
  tags: names('Only games with these tags of the round, by name or id'),
  tagMode: z.enum(['all', 'any']).optional().describe('Whether a game needs all of the tags (default) or any one'),
  excludeTags: names('No games with any of these tags'),
  minPlaytime: step(PLAYTIME_CHOICES, 'Takes at least this many minutes'),
  maxPlaytime: step(PLAYTIME_CHOICES, 'Done within this many minutes'),
  minComplexity: step(WEIGHT_CHOICES, 'BoardGameGeek complexity from here, 1 light to 5 heavy'),
  maxComplexity: step(WEIGHT_CHOICES, 'BoardGameGeek complexity up to here'),
  youngestAge: step(AGE_CHOICES, 'Age of the youngest player'),
  categories: names('Only these BoardGameGeek categories, in English, e.g. Animals'),
  excludeCategories: names('None of these categories'),
  mechanics: names('Only these BoardGameGeek mechanics, in English, e.g. Hand Management'),
  excludeMechanics: names('None of these mechanics'),
  onlyRecommended: z.boolean().optional().describe('Only games BoardGameGeek players recommend at this number of players'),
  includeLent: z.boolean().optional().describe('Also draw games that are lent out right now'),
});

// This tool's names, and what the app's draw calls the same thing.
const METADATA = {
  minPlaytime: 'minPlaytime', maxPlaytime: 'maxPlaytime', minComplexity: 'weightMin', maxComplexity: 'weightMax',
  youngestAge: 'youngestAge', categories: 'categories', excludeCategories: 'excludeCategories',
  mechanics: 'mechanics', excludeMechanics: 'excludeMechanics', onlyRecommended: 'onlyRecommended',
};

function drawBody(round, f) {
  for (const [lo, hi] of [['minPlaytime', 'maxPlaytime'], ['minComplexity', 'maxComplexity']]) {
    if (f[lo] > f[hi]) throw new ToolError(`${hi} must not be below ${lo}.`);
  }
  const onShelf = metadataFilterOptions(round.games.filter(isActiveGame), null);
  const picks = (key, kind, what) => resolveAll(f[key] || [], onShelf[kind].map((name) => ({ id: name, name })), { name: (v) => v.name, what }).map((v) => v.id);
  const lists = {
    categories: picks('categories', 'categories', 'category on this shelf'),
    excludeCategories: picks('excludeCategories', 'categories', 'category on this shelf'),
    mechanics: picks('mechanics', 'mechanics', 'mechanic on this shelf'),
    excludeMechanics: picks('excludeMechanics', 'mechanics', 'mechanic on this shelf'),
  };
  const [tagIds, excludeTagIds] = [tagIdsOf(round, f.tags || []), tagIdsOf(round, f.excludeTags || [])];
  for (const [yes, no] of [[tagIds, excludeTagIds], [lists.categories, lists.excludeCategories], [lists.mechanics, lists.excludeMechanics]]) {
    if (yes.some((x) => no.includes(x))) throw new ToolError('The same tag, category or mechanic is both asked for and excluded.');
  }
  const given = { ...f, ...lists };
  const metadata = Object.fromEntries(Object.entries(METADATA)
    .map(([mine, theirs]) => [theirs, given[mine]])
    .filter(([, v]) => v !== undefined && v !== false && !(Array.isArray(v) && !v.length)));
  return { tagIds, excludeTagIds, tagMode: f.tagMode || 'all', metadata, includeLent: f.includeLent === true };
}

const start_vote = {
  title: 'Start a vote',
  description: 'Start a session with a vote: draw random games that fit the players and the filters, for everyone to rate. The answer names the drawn games (fewer than count if fewer fit) and the link where members vote. Everyone rates for themselves, this user in the app or through cast_vote; closing the vote and choosing the game happen in the app. Ask the user who is playing if you are unsure. Splitting into teams or several tables is only possible in the app.',
  input: {
    roundId,
    ...party,
    count: z.number().int().min(1).max(20).optional().describe('How many games to draw, 3 if not given'),
    filters: drawFilters.optional().describe('Only what the user asked for; leave it out to draw from everything that fits the players'),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const { seated, body } = partyNow(round, args);
    const draw = drawBody(round, args.filters || {});
    const twin = twinOf(round, seated, isVotingOpen);
    if (twin) throw new ToolError(`Some of these people are already in a vote, started ${twin.createdAt} (${twin.id}): ${shape.sessionLink(args.roundId, twin.id)}. Continue that one, or have the user discard it in the app.`);
    const made = await write(ctx, 'POST', [args.roundId, 'sessions'], { ...body, ...draw, count: args.count || 3 });
    const now = (await openRound(ctx, args.roundId)).round;
    // The draw drops a filter no game on the shelf has data for. The setup screen
    // does not offer such a filter; here nobody would notice.
    const used = (now.lastSessionFilters || {}).metadata || {};
    const unused = Object.keys(METADATA).filter((k) => {
      const [asked, got] = [draw.metadata[METADATA[k]], used[METADATA[k]]];
      return asked !== undefined && JSON.stringify(asked) !== JSON.stringify(got);
    });
    return {
      ...shape.sessionDetail(now, now.sessions.find((s) => s.id === made.session.id)),
      voteAt: shape.sessionLink(args.roundId, made.session.id),
      ...(unused.length ? { filtersNotApplied: unused, note: 'No game on the shelf has the data for these filters. Tell the user.' } : {}),
    };
  },
};

const cast_vote = {
  title: 'Rate the drawn games',
  replaces: true,
  description: 'Give this user\'s own ratings in a vote that is still open. Rate a game only with what the user has just told you about it: never guess, never derive a rating from past sessions or scores, and ask about the games they left out. It is always their own seat; others rate for themselves. Rating a game again replaces the earlier rating. Scale: 1 not at all (weighs heavily against the game), 2 not really, 3 could do, 4 gladly, 5 absolutely.',
  input: {
    roundId,
    sessionId: id('Session id, from list_open_votes'),
    ratings: z.array(z.strictObject({
      gameId: id('Id of one of the drawn games'),
      rating: z.number().int().min(1).max(5),
    })).min(1).max(100),
  },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const session = findSession(round, args.sessionId);
    if (!isVotingOpen(session)) throw new ToolError('This session has no open vote. Call list_open_votes for the ones that are.');
    // The app's route takes any person's column (one phone can go round the
    // table). An AI app speaks for its account holder only, so the seat is never
    // an argument.
    const seat = shape.ownSeat(round, ctx.userId);
    if (!seat) throw new ToolError('This account is not linked to a member of the round, so it has no vote here. The user can link their member in the app.');
    if (!sessionPeople(round, session).some((p) => p.id === seat.id)) throw new ToolError(`${seat.name}, this user's member, is not taking part in this session.`);
    const column = {};
    for (const { gameId, rating } of args.ratings) {
      if (!session.gameIds.includes(gameId)) throw new ToolError(`"${gameId}" was not drawn in this vote. Call list_open_votes for the games.`);
      if (column[gameId]) throw new ToolError(`"${gameId}" is rated twice. Give one rating per game.`);
      column[gameId] = { rating };
    }
    const path = [args.roundId, 'sessions', session.id, 'votes', seat.id];
    await write(ctx, 'POST', path, { votes: column });
    const { ratedIds } = await finishUp('The ratings were saved, but what is left to rate could not be read.', () => write(ctx, 'GET', path));
    const left = session.gameIds.filter((gid) => !ratedIds.includes(gid));
    return {
      saved: args.ratings.length,
      ratedFor: seat.name,
      stillToRate: left.map((gid) => ({ id: gid, title: (round.games.find((g) => g.id === gid) || {}).title })),
      voteAt: shape.sessionLink(args.roundId, session.id),
    };
  },
};

const start_session = {
  title: 'Start playing a game',
  description: 'Start a session of one game the group is about to play now, without a vote; the clock starts at once. If they still have to decide what to play, use start_vote. Record the result with finish_session when they are done. For a game that is already over use log_past_session. Ask the user if you are unsure who is playing.',
  input: { roundId, gameId: id('Game id, from list_games'), ...party },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const game = findGame(round, args.gameId);
    const { seated, body } = partyNow(round, args);
    const twin = twinOf(round, seated, (s) => isRunning(s) && s.chosenGameId === game.id);
    if (twin) throw new ToolError(`"${game.title}" is already running with some of these people since ${twin.createdAt} (${twin.id}). Record its result with finish_session, or have the user delete it in the app if it was started by mistake.`);
    const made = await write(ctx, 'POST', [args.roundId, 'sessions'], { ...body, gameId: game.id });
    return showSession(ctx, args.roundId, made.session.id);
  },
};

const finish_session = {
  title: 'Record a result',
  description: 'End a running session whose game is already chosen, and record who won or how it ended. It counts from now on in the group\'s statistics. It cannot change a result that is already recorded, and it cannot close a vote. Ask the user who won if you are unsure.',
  input: { roundId, sessionId: id('Session id, from start_session, start_vote or list_sessions'), ...result },
  async run(ctx, args) {
    const { round } = await openRound(ctx, args.roundId);
    const session = findSession(round, args.sessionId);
    if (session.finished) throw new ToolError('This session already has its result. It can be corrected in the app.');
    if (!isRunning(session)) throw new ToolError('No game is being played in this session: it is still being voted on, was cancelled or was split. Continue in the app.');
    const winners = winnersAmong(sessionPeople(round, session), args);
    await write(ctx, 'POST', [args.roundId, 'sessions', session.id, 'finish'], {
      winnerIds: winners.map((w) => w.id),
      ...(args.ending ? { ending: args.ending } : {}),
    });
    return showSession(ctx, args.roundId, session.id);
  },
};

module.exports = { add_game, update_game, start_vote, cast_vote, start_session, finish_session, log_past_session, playedAt };
