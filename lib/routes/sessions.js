'use strict';

/* Routes for game sessions: start (random pick), save results, choose game,
   finish/winners, cancel, delete.
   Mounted under /api/rounds/:rid/sessions (mergeParams for rid). */

const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const { validateBody } = require('../validate');
const { trackEvent } = require('../observability');
// The vote-link store is GLOBAL (un-scoped, absent from TENANT_METHODS), so it is
// reached on the module-level repo rather than through req.repo — see #652.
const repo = require('../repo');
const storage = require('../storage');
const { emitFeedEvent } = require('../feed');
const { affectedAccounts, badgeSnapshot, announceBadgeCrossings } = require('../badge-feed');
// The capability ladder both sides share (#137). DELETE /:sid narrows on the
// session's state below, and reads the same table the gate does rather than
// testing req.grant for truthiness (.claude/rules/round-roles-are-a-chokepoint.md).
const { can } = require('../../public/js/round-roles');
// The draw's pool filter and shuffle (#486). Both of this route's "is this game
// active" guards go through `isActiveGame`, so a new archive state closes them
// together (.claude/rules/active-games-filter-sites.md).
const { drawPool, isActiveGame } = require('../draw');
// Which games of the pool enter the vote — the plain shuffle, or the opt-in
// rating-based boost (#1830) when the round has it on and someone seated is boosted.
const { drawGames } = require('../draw-boost');
// The cap lives with the frontend helper that also enforces it on the setup
// screen — one source of truth across the boundary (#458, see
// .claude/rules/shared-constants-across-the-stack.md).
const { MAX_SESSION_GUESTS, GUEST_NAME_MAX, MAX_GUEST_GAMES, MIN_TEAM_SIZE, sessionSeatCount, sessionPartyGroups, sessionPeople } = require('../../public/js/session-people');
const { tileValue } = require('../../public/js/vote-score');
// The bounds a player's points may take (#1630) — what the sheet offers, so the
// two cannot drift (.claude/rules/shared-constants-across-the-stack.md).
const { isValidPoints, parseAutoma, parseScoreParts, consistentScoreParts } = require('../../public/js/point-records');
const { mapScoreParts, toStoredParts, freshCategoryView: categoryView } = require('../game-categories');
// A played session's minutes (#1770) — the bounds the result's field offers.
const { isValidDuration } = require('../../public/js/session-duration');
// The metadata filters (#725) are validated against exactly the ladders and the
// per-shelf option lists the setup screen offers — same file, same reason as the
// guest caps above. The normalization itself lives in lib/draw-filters.js
// (#1328); this route only needs the count, to decide on the blocking backfill.
const { countMetadataFilters, shelfParty } = require('../../public/js/draw-pool');
// The session activity log (#209). Every mutator below takes its entries as a
// trailing argument and appends them inside its own read-modify-write, so the
// log cannot drift from the state it describes.
const { sessionEvent } = require('../session-events');
// The QR encoder for the shared vote link (#1170). Server-side on purpose: it
// keeps an encoder out of the shared frontend scope, and the token never has to
// reach the client to become a picture.
const QRCode = require('qrcode');
// One home for the vote link's path shape, shared with the client that builds
// the same URL to hand around (.claude/rules/shared-constants-across-the-stack.md).
const { votePath } = require('../../public/js/vote-path');
const { appBaseUrl } = require('../canonical');
// The three endings a played session can record when nobody won (#1038). The
// results screen OFFERS them and this route validates by membership, so the two
// sides cannot disagree about what the set is
// (.claude/rules/shared-constants-across-the-stack.md).
const { ENDINGS } = require('../../public/js/session-outcome');
// Multi-table sessions (#796). The decisions that need only a round and a stored
// session live in lib/session-split.js; the scoring itself is shared with the
// builder screen (public/js/table-split.js).
const {
  computeTableProposals,
  validateSplitTables,
  buildChildSessions,
} = require('../session-split');
const { DEFAULT_MIN_TABLE_SEATS } = require('../../public/js/table-split');
const { sessionChildIds } = require('../../public/js/session-outcome');
const { actorSeat } = require('../actor-seat');
// The day a session was played when it is not today (#1616): the client turns
// a picked day into an instant, this route accepts only what the same file
// calls valid (.claude/rules/shared-constants-across-the-stack.md).
// Since #1629 the same file says whether a time came with it (`dateOnly`).
const { normalizePlayedOn, requestedDateOnly } = require('../../public/js/played-on');

// Was this session's date set by hand — logged after the fact, or re-dated
// (#1616)? Read off the activity log. The log is capped at its NEWEST 200
// entries, so a session winner-tapped 200 times would lose its opening `logged`
// line; a logged session has no voting phase, so that is not a state anyone
// reaches. Deliberately NOT the stored `dateOnly` marker (#1629): that says
// whether a TIME was entered, and a hand-dated session with a time is still
// hand-dated — its finish stamp must hold still either way. The same events are
// also the date-only fallback for a session logged before the marker existed
// (`isDateOnlySession`, played-on.js).
function isHandDated(session) {
  // An imported play (#1665) is hand-dated too: its day came from the source.
  return (session.events || []).some((e) => e && ['logged', 'redated', 'imported'].includes(e.type));
}
// The per-person write's sanitizer and participant set, shared with the public
// vote-link route (#652) so a link voter's column obeys exactly the same rules as
// an in-app one — see lib/session-votes.js.
const { sanitizePersonVotes, sessionParticipantIds, normalizeLegacyVotes, ratedGameIds } = require('../session-votes');
// Lazy provider-metadata backfill (#717). Session start fires TWO of its five
// triggers: the fire-and-forget one after the draw (so both voting surfaces read
// stored values) and — when the request carries metadata filters — the one
// BLOCKING trigger, before the draw (#736). See lib/provider-info.js's header.
const { backfillProviderInfo } = require('../provider-info');
// The filter half of a draw, shared with the saved-filter route (#1328).
const { DRAW_FILTER_FIELDS, resolveDrawFilters, filterPreset } = require('../draw-filters');

const router = express.Router({ mergeParams: true });

// Fill missing provider info for the games this session will show, without the
// start request ever blocking on or failing with the provider — fire-and-forget
// with every failure swallowed. The columns land in the store, so the voting
// screens (which re-read the round / the ballot) pick them up; the session
// creation response itself may predate them, which is the accepted trade.
const backfillSessionGames = (repo, rid, games) =>
  backfillProviderInfo(repo, rid, games).catch(() => {});

// How long a FILTERED draw will wait for the provider before drawing on what is
// stored (#736). The provider's own per-request budget is 8 s (fetchXml), so a
// ceiling below it is what makes this a bound rather than a restatement: one
// slow /thing call must not hold the one request the user is actually waiting
// on. Exceeding it costs accuracy, never the draw.
//
// Read per call from env, like the rate-limit ceilings in lib/app.js — which is
// what lets a spec drive the timeout path in milliseconds instead of parking the
// suite for four seconds (.claude/rules/security-middleware.md).
const drawBackfillTimeoutMs = () => Number(process.env.DRAW_BACKFILL_TIMEOUT_MS) || 4000;

// The blocking half of the backfill, for a draw that carries metadata filters.
// Unlike `backfillSessionGames` above — which fires after the draw and so can
// only ever help the NEXT one — this runs before the pool is built, which is the
// whole point: the filters are applied to values that must already be there.
//
// Bounded twice over, because this one is on the critical path: one upstream
// request (like the shelf-wide trigger), and a timeout above it. Every failure
// mode — upstream error, throttling, a hanging socket — resolves to "draw with
// what is stored", i.e. exactly the behaviour before this existed.
function backfillForFilteredDraw(repo, rid, games) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, drawBackfillTimeoutMs());
    // Never hold the process open on this timer — an un-unref'd one keeps
    // `node --test` alive after the last assertion (.claude/rules/guest-demo-accounts.md).
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([
    backfillProviderInfo(repo, rid, games, { maxBatches: 1 }).catch(() => {}),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

// Drop a session's vote link, best-effort (#652).
//
// Swallowing the failure is the point, not laziness. Each call runs AFTER the
// close / cancel / delete has already been persisted, and the link's validity
// does not depend on this row existing: lib/routes/vote-link.js re-reads the
// session on every request and refuses a closed one regardless. So letting this
// reject would turn a successful, already-committed action into a 500 for the
// user in exchange for nothing — the ballot is shut either way, and the cost of
// the failure is one stale row that can never open anything.
const dropVoteLink = (rid, sid) => repo.deleteSessionVoteLink(rid, sid).catch(() => {});

// Resolve the client's guest NAMES into stored `{ id, name }` records (#458).
// A too-long name is truncated rather than rejected, matching the lenient style
// of the start-session schema (and the setup screen's own input maxlength, which
// reads the same constant).
// The ids are minted here on purpose: a guest id becomes a key in the vote map
// and in `winnerIds`, so letting a client dictate one would let it collide with
// a member id or with another session's guest. Names are trimmed, blanks
// dropped, and the list capped — lenient throughout, like its schema siblings.
//
// Since #1681 a guest may arrive as `{ name, gameIds }` — the guest games they
// brought. Every id is checked against THIS round's guest games and dropped
// leniently when it names anything else (a shelf game, another round's row, a
// typo), each game is brought by at most one guest, and each guest's list is
// capped at MAX_GUEST_GAMES. A guest who brought nothing carries NO `gameIds`
// key — absent, never [] (.claude/rules/session-guests-are-not-members.md §5).
function resolveGuests(entries, round) {
  const guestGameIds = new Set((round.games || []).filter((g) => g.guestGame === true).map((g) => g.id));
  const taken = new Set();
  return entries
    .map((e) => ({ name: e.name.trim().slice(0, GUEST_NAME_MAX), gameIds: e.gameIds }))
    .filter((e) => e.name)
    .slice(0, MAX_SESSION_GUESTS)
    .map((e) => {
      const gameIds = [];
      for (const gid of e.gameIds) {
        if (gameIds.length >= MAX_GUEST_GAMES) break;
        if (!guestGameIds.has(gid) || taken.has(gid)) continue;
        taken.add(gid);
        gameIds.push(gid);
      }
      return { id: crypto.randomBytes(8).toString('hex'), name: e.name, ...(gameIds.length ? { gameIds } : {}) };
    });
}

// Resolve the client's team declarations into stored `{ id, personIds }` records
// (#575).
//
// The wire format names a member by id but a guest by POSITION in the same
// request's `guests` array, and it has to: guest ids are minted here, moments
// ago, so the client cannot possibly know one. Positions are resolved against
// the already-minted `guests`, which is why this runs after resolveGuests().
//
// Lenient like every sibling — this never 400s. In order: drop people who did
// not join this session, drop a person an earlier team already claimed (nobody
// plays in two parties), then drop any team left below MIN_TEAM_SIZE, a group of
// one being a solo player rather than a team. No separate cap is needed: every
// team must hold two distinct joined people, and the participants are already
// bounded by MAX_SESSION_GUESTS and the per-round members quota.
function resolveTeams(raw, memberIds, guests) {
  const joined = new Set(memberIds);
  const guestById = guests.map((g) => g.id);
  const claimed = new Set();
  const teams = [];
  raw.forEach((team) => {
    const personIds = [];
    const take = (pid) => {
      if (!pid || claimed.has(pid) || personIds.includes(pid)) return;
      personIds.push(pid);
    };
    team.memberIds.forEach((mid) => { if (joined.has(mid)) take(mid); });
    team.guestIndices.forEach((i) => { take(Number.isInteger(i) ? guestById[i] : undefined); });
    // Claim only once the team survives, or a team dropped for being too small
    // would take its people out of a later, valid one.
    if (personIds.length < MIN_TEAM_SIZE) return;
    personIds.forEach((pid) => claimed.add(pid));
    // Whether the team shares one seat (#1610). Stored only when the client
    // said so: an absent key is inferred from the team's shape on every read
    // (`teamSharesSeat`), which is what a request from a pre-#1610 bundle gets.
    teams.push({
      id: crypto.randomBytes(8).toString('hex'),
      personIds,
      ...(typeof team.sharedSeat === 'boolean' ? { sharedSeat: team.sharedSeat } : {}),
    });
  });
  return teams;
}

// One declared team on the wire. Both lists are coerced the same lenient way as
// their siblings above; `resolveTeams` does the real filtering, which needs the
// round and the minted guests.
const teamSchema = z.object({
  memberIds: z.preprocess((v) => (Array.isArray(v) ? v.map(String) : []), z.array(z.string())),
  guestIndices: z.preprocess(
    (v) => (Array.isArray(v) ? v.map((x) => parseInt(x, 10)).filter(Number.isInteger) : []),
    z.array(z.number())
  ),
  // Shares one seat (#1610). Anything but a boolean reads as "not said", which
  // `resolveTeams` stores as an absent key — the legacy shape, inferred on read.
  sharedSeat: z.preprocess((v) => (typeof v === 'boolean' ? v : undefined), z.boolean().optional()),
});

// Start-session body. Every field is lenient (unknown -> default), exactly like
// the old hand-rolled normalization: memberIds are coerced to a string array
// (round-membership filtering still happens in the handler, which needs the
// round), count to NaN (the handler floors it to 1). `gameId` (direct-pick) is
// passed through untouched. So this schema never 400s, bar one field — an
// out-of-range `minTableSeats` (#1730, see lib/draw-filters.js) — and the real
// 400s (no members, no matching games) are round-dependent and stay in the
// handler.
const startSessionSchema = z.object({
  memberIds: z.preprocess((v) => (Array.isArray(v) ? v.map(String) : []), z.array(z.string())),
  // Seats that are at the table WITHOUT their shelf (#1002). Same lenient
  // coercion as `memberIds`, and it needs no filtering against the round at all:
  // `shelfParty` subtracts this list from the seats, so an id that is not a seat
  // simply subtracts nothing. Absent -> [] -> the seats are passed through
  // unchanged, which is every draw before this and the great majority after it.
  withoutShelfIds: z.preprocess((v) => (Array.isArray(v) ? v.map(String) : []), z.array(z.string())),
  // count, tagIds, excludeTagIds, tagMode, metadata, multiTable, minTableSeats —
  // shared with the saved-filter route (#1328), which accepts exactly the same
  // controls. `minTableSeats` is the one field there that can 400 (#1730).
  ...DRAW_FILTER_FIELDS,
  // Guests (#458) arrive as NAMES; resolveGuests() mints their ids below.
  // Since #1681 an entry may instead be `{ name, gameIds }` — the guest games
  // that guest brought. Both forms normalise to one shape here; anything else
  // becomes a blank name, which resolveGuests() drops.
  guests: z.preprocess(
    (v) => (Array.isArray(v) ? v.map((e) => (e && typeof e === 'object' && !Array.isArray(e)
      ? { name: String(e.name == null ? '' : e.name), gameIds: Array.isArray(e.gameIds) ? e.gameIds.map(String) : [] }
      : { name: String(e), gameIds: [] })) : []),
    z.array(z.object({ name: z.string(), gameIds: z.array(z.string()) }))
  ),
  // Teams (#575). Non-object entries are dropped here so the schema itself can
  // never reject the request; resolveTeams() applies the real rules.
  teams: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []),
    z.array(teamSchema)
  ),
  gameId: z.unknown().optional(),
  // The day it was played, for a session logged after the fact (#1616). An ISO
  // instant the client computed (played-on.js); validated in the handler,
  // which owns the 400s, rather than here — this schema never 400s.
  playedOn: z.unknown().optional(),
  // Whether that instant is the 20:00 stand-in (no time entered) — #1629. Only
  // an explicit `false` means a time was given (requestedDateOnly).
  dateOnly: z.unknown().optional(),
  // How long a LOGGED evening took (#1770) — „Session nachtragen" has no timer,
  // so the minutes are typed. Validated in the handler, beside playedOn.
  durationMinutes: z.unknown().optional(),
});

// Move a finished session to another day (#1616), and since #1629 to another
// time of day: `dateOnly: false` says `playedOn` carries a time that was
// entered. Absent reads as date-only, which is all a pre-#1629 client sends.
const sessionDateSchema = z.object({ playedOn: z.string(), dateOnly: z.boolean().optional() });

// A played session's minutes (#1770): an int in the shared bounds, or null to
// clear. Checked in the handler against session-duration.js.
const sessionDurationSchema = z.object({ durationMinutes: z.unknown() });

// One „Wie war's?" verdict (#1838): the played game and a tile, or null to
// clear. The tile is checked in the handler against vote-score.js's scale.
const sessionVerdictSchema = z.object({ gameId: z.string().min(1).max(64), rating: z.unknown() });

// A finished session's points (#1630): { seatId: int }. The SHAPE of each entry
// is checked in the handler, against this session's own seats.
const sessionScoresSchema = z.object({
  scores: z.record(z.string(), z.unknown()),
  // #1672: undefined keeps the stored automa, null clears it, anything else is
  // checked by parseAutoma (the shared file) in the handler.
  automa: z.unknown().optional(),
  // #1780: the per-category breakdown, { seatId: { categoryId: int } }, checked
  // by parseScoreParts (the shared file) against the totals and the game's
  // categories. Undefined keeps whatever stored parts still add up.
  parts: z.unknown().optional(),
});

// Save-results body: votes must be a map object (votes[memberId][gameId] = …);
// anything else (missing, array, primitive) falls back to {} like the old
// `typeof === 'object'` guard. The nested shape isn't validated here — the data
// layer is lenient about it.
const saveResultsSchema = z.object({
  votes: z.record(z.string(), z.unknown()).catch({}),
});

// Finish body: winnerIds coerced to a string array (filtered in the handler
// against the round's members plus this session's guests). `finished` is a
// tri-state default (true unless explicitly false), read from req.body where
// that reads clearest.
// `cancel` takes one optional boolean like the games router's shelf flips;
// `split` takes the table list, whose SHAPE zod checks and whose meaning
// (drawn games, seated people, table count) validateSplitTables still owns.
const cancelSchema = z.object({ cancelled: z.boolean().optional() });
const splitSchema = z.object({ tables: z.array(z.unknown()).optional() });

const finishSchema = z.object({
  // Optional, default "finish": `{ finished: false }` un-finishes. It was read
  // straight off req.body until the 2026-09-06 audit BECAUSE the schema did not
  // name it — zod strips unknown keys, so reading it from the validated body
  // silently turned every un-finish into a finish (test/friends.test.js caught
  // it). A field a handler reads belongs in the schema, never beside it.
  finished: z.boolean().optional(),
  winnerIds: z.preprocess((v) => (Array.isArray(v) ? v.map(String) : []), z.array(z.string())),
  // How the evening ended when nobody won (#1038). Absent means "nothing
  // chosen"; the handler below refuses it alongside a non-empty winner list,
  // which is the invariant that keeps the pair from ever disagreeing.
  ending: z.enum(ENDINGS).optional(),
});

// Start a new session. Two modes:
//  - random draw (default): pick games by tag/player-count filters;
//  - direct pick (`gameId` given): play one chosen game, skipping the vote.
router.post('/', async (req, res) => {
  const round = await req.repo.getRound(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });

  const body = validateBody(startSessionSchema, req, res);
  if (!body) return;

  // A session logged after the fact (#1616) is a direct pick by definition —
  // there is no draw to run for an evening that already happened.
  let playedOn = null;
  if (body.playedOn != null) {
    if (body.gameId == null) return res.status(400).json({ error: 'playedOn requires gameId' });
    playedOn = normalizePlayedOn(body.playedOn);
    if (!playedOn) return res.status(400).json({ error: 'Invalid playedOn' });
  }
  // Typed minutes belong to an evening that already happened; a session played
  // now is timed instead, from the stamp below.
  let durationMinutes = null;
  if (body.durationMinutes != null) {
    if (!playedOn) return res.status(400).json({ error: 'durationMinutes requires playedOn' });
    if (!isValidDuration(body.durationMinutes)) return res.status(400).json({ error: 'Invalid durationMinutes' });
    durationMinutes = body.durationMinutes;
  }

  // Members joining this session. Missing/empty means everyone (back-compat).
  // The joining count filters games by their player range below.
  const memberById = new Set(round.members.map((m) => m.id));
  let memberIds = body.memberIds.filter((mid) => memberById.has(mid));
  if (memberIds.length === 0) memberIds = round.members.map((m) => m.id);
  if (memberIds.length === 0)
    return res.status(400).json({ error: 'At least one member must join' });
  const members = round.members.filter((m) => memberIds.includes(m.id));

  // Guests (#458) arrive as names and are minted here for BOTH modes (#532).
  const guests = resolveGuests(body.guests, round);
  // Teams (#575), likewise for both modes: the draw filters its pool by the
  // number of parties, and direct-pick needs them so the results screen's winner
  // picker can record "Anna & Dana won" in one tap.
  const teams = resolveTeams(body.teams, memberIds, guests);

  // Direct-pick mode: the user explicitly chose one game, so there is no draw
  // and no voting. Ignore count and the player-range pool — but not guests: they
  // sat at the table and the results screen's winner picker draws its chips from
  // members ∪ guests, so without them a guest who won cannot be recorded (#532).
  if (body.gameId != null) {
    const game = round.games.find((g) => g.id === String(body.gameId));
    if (!game) return res.status(400).json({ error: 'Game does not belong to this round' });
    // Same predicate as the draw pool below (#486) — a game outside the active
    // collection must not stay playable by id just because the UI no longer
    // offers it. The message still names which state it is in, which is why the
    // branch survives. A wish (#560) is the sharpest case: the group does not
    // own the game at all, so playing it is not merely hidden but impossible.
    //
    // A guest game (#1681) is the one off-shelf state admitted here (#1682):
    // „Jetzt spielen" on the Start tab records „Dana brought Azul and we played
    // it", which is exactly a guest game played by choice. The draw still admits
    // one only through the guest who brought it (resolveGuests above).
    if (!isActiveGame(game) && game.guestGame !== true) {
      let why = 'Game is completed';
      if (game.retired) why = 'Game is retired';
      else if (game.wish) why = 'Game is on the wishlist';
      return res.status(400).json({ error: why });
    }
    const now = playedOn || new Date().toISOString();
    // A logged evening (#1616) is born FINISHED on its own day: there is no
    // running session dated in the past, and the winners or ending go through
    // /finish exactly as for any finished session. Its seats gain a session,
    // so the account-tier marks are measured around the insert like a finish.
    const badgesBefore = playedOn && req.userId
      ? await badgeSnapshot(affectedAccounts(round.members, { finished: false, memberIds }, []))
      : null;
    const session = await req.repo.createSession(req.params.rid, {
      // Who drew it (#209) — or who logged it (#1616). Written straight into
      // the blob rather than through the mutator's events argument: this
      // session does not exist yet, so there is nothing to append to.
      events: [sessionEvent(playedOn ? 'logged' : 'started', actorSeat(round, req.userId))],
      createdAt: now,
      // Written on EVERY logged session, as a boolean either way (#1629): the
      // absent key is what marks a session logged before the marker existed,
      // which reads as date-only off its `logged` entry instead.
      ...(playedOn ? { dateOnly: requestedDateOnly(body.dateOnly) } : {}),
      // The game starts now (#1770): its timer runs from here, so a reload or a
      // second device shows the same elapsed time. A logged evening is born
      // finished, so it has no timer — only the minutes someone typed, if any.
      ...(playedOn ? (durationMinutes ? { durationMinutes } : {}) : { startedPlayingAt: now }),
      tagIds: null, // no tag filter in direct-pick mode (#238)
      excludeTagIds: null, // nor an exclude filter (#241)
      requestedCount: 1,
      memberIds,
      // Same absent-key discipline as the draw path below: a guestless session
      // grows no `guests` key (.claude/rules/postgres-backend.md), and a
      // teamless one no `teams` key (#575).
      ...(guests.length ? { guests } : {}),
      ...(teams.length ? { teams } : {}),
      gameIds: [game.id],
      votes: {}, // no voting phase in direct-pick mode
      chosenGameId: game.id, // the game is chosen up front
      chosenAt: now,
      finished: !!playedOn,
      finishedAt: playedOn,
      winnerIds: [],
      cancelled: false,
      cancelledAt: null,
      done: true,
    });
    trackEvent('session_created', { tenantId: req.tenantId });
    // No `session_played` feed event for a logged evening, deliberately: it is
    // bookkeeping, not news — announcing three weeks of back-catalogue would
    // read to every friend as three weeks of play happening today. The badge
    // crossings are real, though, so those are announced.
    if (playedOn) {
      trackEvent('session_finished', { tenantId: req.tenantId });
      await announceBadgeCrossings(badgesBefore);
    }
    backfillSessionGames(req.repo, req.params.rid, [game]);
    // Same convenience shape as the draw path below — the minted guest and team
    // ids only exist server-side until this response, so both modes report them.
    return res.status(201).json({ session, games: [game], members, guests, teams });
  }

  // A draw the caller WANTS filtered waits for the metadata (#736) — otherwise
  // "max. Komplexität 1" happily draws Agricola, because an absent weight passes
  // every filter by design (.claude/rules/provider-metadata-is-a-filter-not-a-tag.md §2).
  //
  // The test is on the RAW body and it has to be, because normalization below is
  // itself blind on an unfilled shelf: `metadataFilterOptions` reports a field
  // unavailable when no game carries it, so a weight filter over a shelf with no
  // stored weights would be dropped to "unfiltered" BEFORE anything noticed it
  // was asked for. Fill first, then normalize against what the shelf now offers.
  // `countMetadataFilters` reads a raw blob fine — a garbage value costs one
  // bounded, timed-out backfill and is then dropped by normalization anyway.
  let shelf = round;
  if (countMetadataFilters(body.metadata) > 0) {
    await backfillForFilteredDraw(req.repo, req.params.rid, round.games.filter(isActiveGame));
    shelf = (await req.repo.getRound(req.params.rid)) || round;
  }

  // The filter half — tags, tag mode, metadata, multi-table, count — resolved
  // by the one function the saved-filter route shares (#1328). The metadata is
  // normalized against the (possibly just backfilled) shelf's ACTIVE games,
  // because those are the only ones a draw can pick and the setup screen
  // derives its controls from the same set.
  const resolved = resolveDrawFilters(body, round, shelf.games.filter(isActiveGame));
  const { tagIds, excludeTagIds, tagMode, metadata, multiTable, minTableSeats, count, includeLent } = resolved;

  // Guests sit at the table too, so they count toward the player range the pool
  // is filtered by — the client-side preview in showStartSession() applies the
  // identical arithmetic and the two must agree
  // (.claude/rules/active-games-filter-sites.md). Direct-pick consults no player
  // range, which is why only this mode uses the count.
  //
  // The count is SEATS (#1610): a team sharing one hand counts as one player
  // (#575 — six people in three pairs want a three-player game), a team whose
  // people each have their own seat counts its headcount (four people
  // cooperating are a four-player table). Counted by the same resolver every
  // read of the stored session uses, over the blob about to be stored, so the
  // draw and the recommender's table sizes cannot disagree about one evening.
  const playerCount = sessionSeatCount(round, { memberIds, guests, teams });

  // Multi-table mode (#796) relaxes ONLY the range clause: it asks whether the box
  // can seat some table this group could form. `showStartSession()` applies the
  // identical predicate to the identical count for its preview
  // (.claude/rules/active-games-filter-sites.md).
  // The owner clause (#971) keys off the SEATS that joined, not `playerCount` —
  // guests own nothing (.claude/rules/session-guests-are-not-members.md), so a
  // game whose owners are all away cannot be put on this table. `memberIds` is
  // already resolved against the round above, and it is never empty here (the
  // guard further up falls back to the whole round), so the clause is always
  // applied rather than being conditional on the body having sent seats.
  //
  // Since #1002 a seat can be present without its shelf, so what the clause
  // actually wants is the seats MINUS those people. The subtraction goes through
  // the shared `shelfParty` because the setup screen's live preview does the
  // same one — see its comment for why an all-away party legitimately reduces to
  // `[]`. It changes nothing else the seat means: `memberIds` below is still the
  // full seat list, so the marked member votes, plays, joins a team and wins
  // trophies exactly as before.
  //
  // Resolved against the seats before it is stored, the same drop-unknown-ids
  // rule every other list on this body gets: the blob must not carry an id that
  // names nobody at this table, because the results screen reads it back.
  const withoutShelfIds = memberIds.filter((mid) => body.withoutShelfIds.includes(mid));
  const shelfIds = shelfParty(memberIds, withoutShelfIds);
  // The guest games tonight's guests brought (#1681) — already resolved against
  // this round's guest games above, so the pool can trust the set.
  const broughtIds = new Set(guests.flatMap((g) => g.gameIds || []));
  const pool = drawPool(shelf, { tagIds, excludeTagIds, tagMode, metadata, playerCount, multiTable, minTableSeats, memberIds: shelfIds, broughtIds, includeLent });
  if (pool.length === 0)
    return res.status(400).json({ error: 'No matching games in this round' });

  // With the round's boost off (the default) this is the plain shuffle it
  // always was, byte for byte (test/draw-boost.test.js). On (#1830), it is
  // weighted towards the favourites of every seated member who recently played
  // games they did not enjoy — over the SEATS, guests aside, and over `shelf`,
  // the round with every session.
  const voteBoost = shelf.drawBoost === true;
  const { picked } = drawGames(shelf, pool, count, {
    boost: voteBoost,
    seatedIds: memberIds,
  });

  // Remember what this draw was started with (#252), so the next "New session"
  // sheet for this round opens preset with it. Stored resolved (unknown tag ids
  // are already dropped above) and normalized to arrays, so the client presets
  // without having to re-derive null-vs-empty.
  // Stored resolved and in the absent-key shape `filterPreset` documents.
  const filters = filterPreset(resolved);

  const session = await req.repo.createSession(req.params.rid, {
    events: [sessionEvent('started', actorSeat(round, req.userId))], // #209
    createdAt: new Date().toISOString(),
    tagIds, // null = no tag filter (#238)
    excludeTagIds, // null = no exclude filter (#241)
    // Same absent-key discipline as `guests`/`teams` below: an AND draw — every
    // draw before #726 and the great majority after it — grows no `tagMode` key,
    // so its blob stays byte-identical across both backends.
    ...(tagMode === 'any' ? { tagMode } : {}),
    requestedCount: count,
    memberIds, // members who joined this session
    // Who among them came WITHOUT their shelf (#1002). Stored — unlike the
    // draw's other inputs, which the pool alone consumes — because the results
    // screen needs it: `boxBringers` must not tell the table to get the box
    // from somebody who said they did not bring it. Same absent-key discipline
    // as `guests`/`teams`, so an ordinary evening's blob is byte-identical to a
    // pre-#1002 one in both backends.
    ...(withoutShelfIds.length ? { withoutShelfIds } : {}),
    // Guests (#458) only when there are some: a guestless session must grow no
    // `guests` key, so the JSON and Postgres blobs stay byte-identical
    // (.claude/rules/postgres-backend.md). Absent and [] mean the same on read.
    ...(guests.length ? { guests } : {}),
    // Teams (#575) follow the same rule: absent means none.
    ...(teams.length ? { teams } : {}),
    // Multi-table (#796), same rule again: an ordinary session grows no key, so
    // its blob stays byte-identical across both backends.
    ...(multiTable ? { multiTable } : {}),
    // Its minimum table size (#1730), only when it differs from the default —
    // the builder and the split validation read it through `minTableSeatsOf`,
    // where an absent key IS the default, so a session drawn at 3 stays
    // byte-identical to one drawn before the choice existed. Only ever with
    // `multiTable`: `resolveDrawFilters` resolves it to the default otherwise.
    ...(minTableSeats !== DEFAULT_MIN_TABLE_SEATS ? { minTableSeats } : {}),
    // That this session started with the boost on (#1830): the ONE thing the
    // result screen needs to weight its ballots, so switching the setting later
    // neither re-ranks this result nor gives an older session weights it never
    // had. The weights themselves are never stored — they are derived from the
    // session history, the single source of truth. Same absent-key rule: a
    // session drawn with the setting off grows no key.
    ...(voteBoost ? { voteBoost: true } : {}),
    gameIds: picked.map((g) => g.id),
    votes: {}, // votes[personId][gameId] = { rating: 1..5 }
    chosenGameId: null, // which game ends up being played
    chosenAt: null, // when a game was chosen
    finished: false, // whether the game was played/finished
    finishedAt: null, // when it was finished
    winnerIds: [], // winners (member or guest ids, multiple allowed)
    cancelled: false, // final state: no game appealed, nothing was played
    cancelledAt: null, // when it was cancelled
    done: false,
  }, filters);

  // Both start modes (direct-pick above, draw here) are one created session.
  trackEvent('session_created', { tenantId: req.tenantId });
  backfillSessionGames(req.repo, req.params.rid, picked);

  // Convenience for the frontend: send the picked games right away, plus the
  // resolved guests and teams (whose ids only exist server-side until now).
  res.status(201).json({ session, games: picked, members, guests, teams });
});

// One person's votes, written on its own while the session is still running
// (#209). This is the per-device counterpart of `/results`: same data, one
// column at a time, so people can vote from wherever they are. Since #1891 the
// client calls it on every rating tap, and the column is MERGED (the repo), so a
// half-finished vote is kept and counts at the close.
//
// Authority is deliberately the SAME as `/results` — anyone who can reach the
// round may write any joined person's column. That is not an oversight: it is
// exactly what this route's sibling has always allowed, so nothing here widens
// what a caller can do, and it is what lets the starting device hot-seat the
// people sitting next to it. Which column belongs to whom is a question the
// CLIENT answers from `member.userId` (attribution, not access — see
// .claude/rules/member-seat-self-claim.md). Per-action permissions inside a round
// are lib/round-access.js's job (#137), not this route's — voting costs
// 'round.write', the floor every grantee clears.
router.post('/:sid/votes/:pid', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (session.cancelled) return res.status(400).json({ error: 'Session is cancelled' });
  // Once voting is closed the ratings are published: the results screen, the
  // Pokale and every game's average already read them. A late write would move
  // numbers people have seen, with nothing on screen to explain it.
  if (session.done) return res.status(400).json({ error: 'voting_closed' });

  if (!sessionParticipantIds(session).has(req.params.pid))
    return res.status(404).json({ error: 'Person did not join this session' });

  const body = validateBody(saveResultsSchema, req, res);
  if (!body) return;
  const updated = await req.repo.saveSessionPersonVotes(
    req.params.rid,
    req.params.sid,
    req.params.pid,
    sanitizePersonVotes(body.votes, session),
    // The entry that makes a hybrid session legible: whose column this was, and
    // which account submitted it. Equal ids render as "Anna voted", different
    // ones as "Anna voted for Ben" (public/js/session-log.js).
    sessionEvent('voted', actorSeat(round, req.userId), { personId: req.params.pid })
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // Never echo the session back: it carries every other person's votes, and this
  // is the one route a mid-session voter's device calls. Answering with the blob
  // would hand back exactly what redactRoundVotes() strips from the round read.
  res.json({ ok: true });
});

// Which of ONE person's cards already carry a rating (#1891), so a voter who
// left halfway resumes at the first unrated card instead of starting over.
//
// Game IDS only, never values: the in-app seat is attribution, not access
// (.claude/rules/member-seat-self-claim.md), so anyone with round access can ask
// this about anyone — and an open session's values are exactly what
// redactRoundVotes() keeps off the wire. Which games someone has rated is no
// more than the progress count the round read already carries, per card.
router.get('/:sid/votes/:pid', async (req, res) => {
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (session.cancelled) return res.status(400).json({ error: 'Session is cancelled' });
  if (session.done) return res.status(400).json({ error: 'voting_closed' });
  if (!sessionParticipantIds(session).has(req.params.pid))
    return res.status(404).json({ error: 'Person did not join this session' });
  const column = (session.votes || {})[req.params.pid];
  res.json({ ratedIds: ratedGameIds(session, column) });
});

// Close a per-device session's voting (#209) and reveal what was collected.
// Available at any time, on purpose: someone who never shows up must not be able
// to hold the evening hostage, and anyone with round access can close it, so a
// flat battery on the starting device does not strand the session either.
router.post('/:sid/close', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (session.cancelled) return res.status(400).json({ error: 'Session is cancelled' });
  // Idempotent: two people tapping "close" at the same moment is the expected
  // case, not an error — and the second tap must not read as a failure.
  if (session.done) return res.json(session);

  const updated = await req.repo.closeSessionVoting(
    req.params.rid,
    req.params.sid,
    sessionEvent('voting_closed', actorSeat(round, req.userId))
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // The vote link is spent (#652): nothing more will be collected, so the row is
  // garbage from here on. Deliberately AFTER the close, and deliberately not the
  // thing that makes the link stop working — the public route re-reads the session
  // and refuses a closed one on its own, so a failure here costs a stale row, not
  // an open ballot. That split is what keeps this from being a cascade whose every
  // missed call site is a hole.
  await dropVoteLink(req.params.rid, req.params.sid);
  res.json(updated);
});

// Mint (or re-hand-out) this session's public vote link (#652).
//
// The link lets people WITHOUT an account vote from their own device: the holder
// opens /vote/:token, claims their name from the participant list and submits one
// column. Real groups largely will not register every player, so the account
// requirement was the thing keeping per-device voting (#209/#612) out of reach for
// most evenings.
//
// Gated exactly like the per-person write above — same session states, same
// authority (anyone who can reach the round). That is deliberate: this route hands
// out a capability to write a column, so it must not be reachable in any state
// where writing a column directly is refused. It is NOT owner-only for the same
// reason the sessions router has no owner guard at all — there is no host, and the
// starting device holds no special standing (.claude/rules/per-device-session-voting.md §3).
//
// Idempotent by construction (the repo returns the existing row), so a second tap
// on „Link teilen" hands out the URL already in the group chat rather than
// silently invalidating it and stranding everyone who had opened it.
//
// Both handlers below mint through `mintVoteLink` rather than repeating the
// guard, so the QR picture (#1170) cannot be reachable in any state where the
// link itself is refused. It answers the request itself on a refusal and returns
// null; a caller that reads null must simply return.
async function mintVoteLink(req, res) {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) { res.status(404).json({ error: 'Round not found' }); return null; }
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) { res.status(404).json({ error: 'Session not found' }); return null; }

  if (session.cancelled) { res.status(400).json({ error: 'Session is cancelled' }); return null; }
  if (session.done) { res.status(400).json({ error: 'voting_closed' }); return null; }

  // The GLOBAL repo, not req.repo: a vote link is un-scoped by nature (the public
  // route has no tenant until the token resolves), so it is absent from
  // TENANT_METHODS. `req.tenantId` is the round's OWNER tenant — resolveRoundGrant
  // has already re-scoped it when the caller reached this round through a grant —
  // so a grantee's link points at the owner's tenant, which is where the session is.
  const link = await repo.createSessionVoteLink({
    tenantId: req.tenantId,
    roundId: req.params.rid,
    sessionId: req.params.sid,
  });
  return link.id;
}

router.post('/:sid/vote-link', async (req, res) => {
  const token = await mintVoteLink(req, res);
  if (!token) return;
  // The token only — never a full URL. The server does not reliably know the
  // origin the group is actually using (custom domains, the *.up.railway.app
  // host), and the client does: it is the page the sharer is looking at.
  res.status(201).json({ token });
});

// The same link as a picture to hold up at the table (#1170).
//
// A POST although it only reads to the caller's eye: it mints, exactly like the
// route above, and this router already spells a minting read that way
// (`/:sid/tables`). Idempotent for the same reason — the repo hands back the row
// that exists — so the code drawn here is always the link currently in force,
// and re-minting cannot leave a stale picture behind.
//
// The origin comes from THIS request rather than from APP_BASE_URL: the app
// fetches same-origin, so the Host header is by construction the page the sharer
// is looking at — the very thing the note above says the client knows and the
// server does not. That holds only because the client never names it; don't
// accept an origin from the body, which would make this a QR encoder for
// arbitrary content.
//
// The path shape is required out of public/js/vote-path.js so the picture and
// the shared link cannot drift apart.
router.post('/:sid/vote-link/qr', async (req, res) => {
  const token = await mintVoteLink(req, res);
  if (!token) return;
  const origin = req.get('host') ? `${req.protocol}://${req.get('host')}` : appBaseUrl();
  // Level M is the QR standard's own default: it survives a fingerprint or a
  // thumb over a corner without inflating the module count on a phone screen.
  const svg = await QRCode.toString(origin + votePath(token), {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
  });
  // It draws a live capability. Nothing between here and the table may keep it.
  res.set('Cache-Control', 'no-store');
  res.json({ svg });
});

// LEGACY (#655): the whole-map write the hot-seat wizard used to do at the end.
//
// Nothing in the current client calls this — every vote now goes through
// `/votes/:pid` as it is given. It stays because the service worker serves the
// app shell cache-first, so a browser still holding the previous bundle runs the
// old wizard and POSTs here; removing the route would strand that client with no
// way to save an evening it has already collected. Delete it a release or two on,
// once no stale bundle can plausibly still be in use.
router.post('/:sid/results', async (req, res) => {
  // Light probe: this route only needs "does the round exist" — not every game
  // and vote map of the round.
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const stored = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!stored) return res.status(404).json({ error: 'Session not found' });

  const body = validateBody(saveResultsSchema, req, res);
  if (!body) return;
  // A bundle old enough to still use this route may also be old enough to offer
  // a retirement control, so the one shape #909 removed can still arrive here.
  const votes = normalizeLegacyVotes(body.votes);
  // One entry per person who actually rated (#209). The hot-seat wizard submits
  // everyone at once from the one device it ran on, so every entry shares the
  // same actor — which is exactly what the log should say about such a session.
  // Empty columns are skipped: the wizard seeds a key per participant, so
  // logging by key would credit a vote to someone who never gave one.
  const actor = actorSeat(round, req.userId);
  const voteEvents = Object.keys(votes)
    .filter((pid) => votes[pid] && Object.keys(votes[pid]).length > 0)
    .map((pid) => sessionEvent('voted', actor, { personId: pid }));
  const session = await req.repo.saveSessionResults(req.params.rid, req.params.sid, votes, voteEvents);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json(session);
});

/* The multi-table builder's proposals (#796) — computed lazily on first open and
   PERSISTED, so the recommendation never moves under the group.

   Why the server and not the client: the search uses randomised restarts, and
   several people are looking at their own devices (#209, #652) while the app
   shell is served cache-first, so during a rollout some of them would be running
   an older algorithm than the others. Two people would see different splits at
   the same moment, and a reload would produce a third. The votes are frozen once
   the session is done, so there is no legitimate reason for the answer to move at
   all.

   A POST rather than a GET because it writes. The write is first-writer-wins in
   the repo, and the search is seeded from the session id — so two simultaneous
   first opens compute byte-identical proposals and the loser of the race has
   produced the same answer anyway.

   Gated exactly like the other reads of a closed session: anyone who can reach
   the round. There is no host in this router (.claude/rules/per-device-session-voting.md
   section 3), and the builder is what the whole group is standing around. */
router.post('/:sid/tables', async (req, res) => {
  const round = await req.repo.getRound(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = (round.sessions || []).find((s) => s.id === req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (!session.multiTable) return res.status(400).json({ error: 'not_multi_table' });
  if (session.cancelled) return res.status(400).json({ error: 'Session is cancelled' });
  // Before the vote closes there is nothing to split on: the columns are still
  // arriving, and a proposal built from half of them would be persisted forever.
  if (!session.done) return res.status(400).json({ error: 'voting_open' });

  if (Array.isArray(session.tableProposals)) return res.json({ proposals: session.tableProposals });

  const updated = await req.repo.setSessionTableProposals(
    req.params.rid,
    req.params.sid,
    computeTableProposals(round, session)
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json({ proposals: updated.tableProposals || [] });
});

/* Confirm a split: one child session per table (#796).

   A child is an ordinary direct-pick session (#532) — which consults NO player
   range, so `validateSplitTables` has to check the ranges itself; nothing
   downstream would catch an over-full table.

   The children are created first and the parent claims them afterwards, because
   there is no id to link before they exist. The claim is first-writer-wins, so a
   double tap cannot double the evening — and the writer that loses deletes the
   sessions it just made rather than leaving them orphaned. */
router.post('/:sid/split', async (req, res) => {
  const round = await req.repo.getRound(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = (round.sessions || []).find((s) => s.id === req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (!session.multiTable) return res.status(400).json({ error: 'not_multi_table' });
  if (session.cancelled) return res.status(400).json({ error: 'Session is cancelled' });
  if (!session.done) return res.status(400).json({ error: 'voting_open' });
  if (session.chosenGameId || session.finished)
    return res.status(400).json({ error: 'A game is already chosen for this session' });
  if (sessionChildIds(session).length)
    return res.status(400).json({ error: 'already_split' });

  const body = validateBody(splitSchema, req, res);
  if (!body) return;
  const tables = body.tables || null;
  const bad = validateSplitTables(round, session, tables);
  if (bad) return res.status(400).json({ error: bad });

  const actor = actorSeat(round, req.userId);
  const started = sessionEvent('started', actor);
  const children = [];
  for (const blob of buildChildSessions(round, session, tables, started)) {
    // Sequential on purpose: `createSession` is one transaction per row in the
    // Postgres backend, and firing them concurrently on one pooled connection is
    // the shape .claude/rules/postgres-backend.md warns about.
    const child = await req.repo.createSession(req.params.rid, blob);
    if (!child) return res.status(404).json({ error: 'Round not found' });
    children.push(child);
    trackEvent('session_created', { tenantId: req.tenantId });
  }

  const claim = await req.repo.splitSession(
    req.params.rid,
    req.params.sid,
    children.map((c) => c.id),
    sessionEvent('split', actor, { count: children.length })
  );
  if (!claim || !claim.claimed) {
    // Somebody else confirmed the same split while this request was creating its
    // children. Theirs are the ones recorded, so ours are strays — clean them up
    // rather than leaving parentless tables on the hub.
    for (const child of children) await req.repo.deleteSession(req.params.rid, child.id);
    if (!claim) return res.status(404).json({ error: 'Session not found' });
    return res.status(409).json({ error: 'already_split' });
  }
  res.status(201).json({ session: claim.session, children });
});

// Remember the session's chosen game (or clear it with null).
router.post('/:sid/choice', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (session.cancelled)
    return res.status(400).json({ error: 'Session is cancelled' });
  // The parent of a split was never played at one table (#796) — choosing a game
  // for it would put it back in the played counts its children already fill.
  if (sessionChildIds(session).length)
    return res.status(400).json({ error: 'already_split' });
  const gameId = req.body.gameId === null ? null : String(req.body.gameId || '');
  if (gameId !== null && !session.gameIds.includes(gameId))
    return res.status(400).json({ error: 'Game does not belong to this session' });

  const updated = await req.repo.setSessionChoice(
    req.params.rid,
    req.params.sid,
    gameId,
    gameId
      ? sessionEvent('game_chosen', actorSeat(round, req.userId), { gameId })
      : sessionEvent('game_unchosen', actorSeat(round, req.userId))
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json(updated);
});

// Mark the game as played/finished and record winners (finished:false resets it).
router.post('/:sid/finish', async (req, res) => {
  // Meta carries the members; the session read below supplies its guests, and
  // together they are the whole winner allowlist.
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const body = validateBody(finishSchema, req, res);
  if (!body) return;
  const finished = body.finished !== false; // default: true
  let winnerIds = [];
  let ending;
  if (finished) {
    if (session.cancelled)
      return res.status(400).json({ error: 'Session is cancelled' });
    // A guest can genuinely win the game, so the allowlist is the round's
    // members ∪ THIS session's guests (#458) — never another session's, which is
    // why it is rebuilt per request from the stored blob rather than cached.
    const allowed = new Set(round.members.map((m) => m.id));
    (session.guests || []).forEach((g) => allowed.add(g.id));
    winnerIds = body.winnerIds.filter((wid) => allowed.has(wid));
    // A session has winners, or an ending, or neither — never both (#1038).
    // Checked against the RAW list rather than the filtered one: a client that
    // sends both must be told so, not silently rescued by an id that happened
    // to fail the allowlist.
    if (body.ending && body.winnerIds.length)
      return res.status(400).json({ error: 'Ending and winners are mutually exclusive' });
    // Undefined when the body carried none — and the backends DELETE the key on
    // that, which is what lets the winner chips replace a stored ending with no
    // extra field: the results screen has no save button, so every chip tap
    // re-POSTs the whole result. No `!winnerIds.length` guard here on purpose:
    // the 400 above already makes the two mutually exclusive, and a second
    // belt-and-braces clause would be a branch no test can reach.
    ending = body.ending;
  }
  // The account-tier Abzeichen (#1389): measure the accounts this request can
  // move BEFORE the mutation, so the diff after it names the tiers it crossed.
  // Accounts mode only (req.userId, as emitFeedEvent), and empty — no read at
  // all — when no seat at the table is linked to an account.
  const badgesBefore = finished && req.userId
    ? await badgeSnapshot(affectedAccounts(round.members, session, winnerIds))
    : null;
  // A hand-dated session (#1616) keeps its own day as its finish stamp, so a
  // winner tapped in later — or an un-finish and re-finish — never drags the
  // evening's end to today. Everything else is stamped now — and since #1725
  // DATED now as well: a group that votes days ahead files the play under the
  // day it was played. `redate` acts on the transition only (the backends check
  // it under the lock), so a winner corrected next week leaves the date alone.
  // For a hand-dated session the move would be a no-op anyway (`at` IS its
  // createdAt), so no test can see `!handDated` here; it stays as the readable
  // statement of the rule rather than leaning on that coincidence.
  const handDated = isHandDated(session);
  const updated = await req.repo.finishSession(
    req.params.rid,
    req.params.sid,
    { finished, winnerIds, ending, at: handDated ? session.createdAt : undefined, redate: !handDated },
    sessionEvent(finished ? 'finished' : 'unfinished', actorSeat(round, req.userId))
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // This route also UN-finishes (finished:false) — only the real finish counts.
  if (finished) {
    // `!session.finished` only spares a winner tap the reads; the minimum taken
    // in dateSplitParent is what keeps the parent from moving again.
    if (!session.finished && !handDated && session.parentSessionId) await dateSplitParent(req, session.parentSessionId);
    trackEvent('session_finished', { tenantId: req.tenantId });
    // Before session_played, on purpose: the feed reads newest first, so the
    // play sits above its mark, and an un-finish + re-finish of the same evening
    // leaves the two session_played rows ADJACENT for the read-side collapse
    // (the mark is announced once — lib/badge-feed.js — so it is not repeated
    // between them).
    await announceBadgeCrossings(badgesBefore);
    // Freundeskreis feed (#325): "‹user› hat ‹Spiel› gespielt". The played game is
    // the session's chosen one; carry its title + cover snapshot only (never
    // members, winners or scores — those are the round's own data). Best-effort.
    //
    // On the TRANSITION only (#856). The results screen has no save button — every
    // winner-chip tap re-POSTs this route with `finished: true`, so an emit per
    // request announced one evening as three plays. `session` is the pre-mutation
    // read above, so an un-finish followed by a re-finish is still a real second
    // play and correctly emits again.
    // Never for a hand-dated session (#1616): its play happened on another
    // day, so announcing it now is the back-catalogue problem the logging
    // path above refuses for the same reason.
    if (!session.finished && session.chosenGameId && !handDated) {
      const game = await req.repo.getGame(req.params.rid, session.chosenGameId);
      if (game) await emitFeedEvent(req.userId, { type: 'session_played', title: game.title, coverUrl: game.image });
    }
  }
  res.json(updated);
});

// A split parent never finishes itself, yet it is the card the Chronik draws
// for the evening — so since #1725 it follows its tables: dated by the EARLIEST
// finished one. Taken as a minimum rather than "the table finishing now", so
// two tables finishing at once agree on the result whichever write lands last.
// No event: the parent's log records what was done to it, and nobody re-dated
// it. A parent that is gone (or has no finished table) is left alone.
async function dateSplitParent(req, parentId) {
  const parent = await req.repo.getSession(req.params.rid, parentId);
  if (!parent) return;
  const tables = await Promise.all(sessionChildIds(parent).map((id) => req.repo.getSession(req.params.rid, id)));
  const stamps = tables.filter((c) => c && c.finished && c.createdAt).map((c) => c.createdAt).sort();
  if (stamps.length && stamps[0] !== parent.createdAt) await req.repo.setSessionDate(req.params.rid, parentId, stamps[0]);
}

// Move a finished session to another day (#1616): the evening logged a day
// late, or a date entered wrong. Finished sessions only — a date only means
// something once a game was played, and a running session's date is now.
// Costs what finishing costs (lib/round-access.js), so no new role.
router.patch('/:sid/date', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const body = validateBody(sessionDateSchema, req, res);
  if (!body) return;
  if (!session.finished) return res.status(400).json({ error: 'Session is not finished' });
  const at = normalizePlayedOn(body.playedOn);
  if (!at) return res.status(400).json({ error: 'Invalid playedOn' });
  // No feed event and no badge announcement: a date moves no total, and the
  // play was already announced (or deliberately not) when it was recorded.
  const updated = await req.repo.setSessionDate(
    req.params.rid,
    req.params.sid,
    at,
    sessionEvent('redated', actorSeat(round, req.userId)),
    requestedDateOnly(body.dateOnly)
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json(updated);
});

// Record, replace or clear a finished session's points (#1630). A route of its
// own rather than a field on /finish: the results screen re-POSTs /finish on
// every winner tap (it has no save button), so points riding along would be
// rewritten — or wiped — by each tap. Points never decide the winner either way.
//
// The seats are the session's PARTIES (sessionPartyGroups): one per team, one
// per un-teamed person. So in a team session a teamed person's own id is a 400 —
// their team scores — while someone playing alone beside the teams scores as
// themselves. An empty object clears the points. Costs what finishing costs.
//
// `automa` (#1672) is the bot opponent of a solo/co-op play — NOT a seat, so it
// is a field beside the map rather than a key in it. Absent keeps it (a client
// that predates it re-saving points must not wipe it), null clears it, and an
// empty points map with no `automa` clears it along with the points.
router.put('/:sid/scores', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const body = validateBody(sessionScoresSchema, req, res);
  if (!body) return;
  if (!session.finished || !session.chosenGameId)
    return res.status(400).json({ error: 'Session is not finished' });
  const seats = new Set(sessionPartyGroups(round, session).map((p) => p.id));
  const scores = {};
  for (const [seat, value] of Object.entries(body.scores)) {
    if (!seats.has(seat)) return res.status(400).json({ error: 'Unknown seat' });
    if (!isValidPoints(value)) return res.status(400).json({ error: 'Invalid points' });
    scores[seat] = value;
  }
  let automa;
  if (body.automa === null) automa = null;
  else if (body.automa !== undefined) {
    automa = parseAutoma(body.automa);
    if (!automa) return res.status(400).json({ error: 'Invalid automa' });
  } else if (!Object.keys(scores).length) automa = null;
  // Per-category points (#1780) ride beside the totals and must add up to them.
  // A body without `parts` — a client predating categories — keeps only the
  // stored parts its new totals still match, so a corrected total never leaves
  // a breakdown behind that contradicts it.
  //
  // A confirmed base set (#1787) means the sheet shows global ids for the base
  // categories while the session stores round-local ones. The view is built
  // FRESH from the stored game and the stored setting (not the cached overlay),
  // so what is validated and stored here is exact on every process. A client
  // that still holds the pre-confirmation sheet sends local ids; mapping the
  // body through the view first accepts both.
  let parts;
  let categoryMap = null;
  if (body.parts === undefined) parts = consistentScoreParts(session.scoreParts, scores);
  else {
    const view = await categoryView(req.repo, repo.getGameCategorySetting, req.params.rid, session.chosenGameId);
    categoryMap = view && view.scoreCategoryMap;
    parts = parseScoreParts(mapScoreParts(body.parts, categoryMap), scores, view);
    if (!parts) return res.status(400).json({ error: 'Invalid points breakdown' });
    parts = toStoredParts(parts, categoryMap);
  }
  // No feed event and no badge: points move no total any announcement reads.
  const updated = await req.repo.setSessionScores(
    req.params.rid,
    req.params.sid,
    scores,
    sessionEvent('scored', actorSeat(round, req.userId)),
    automa,
    parts
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // Answer in the sheet's ids, as a round read would (#1787).
  if (categoryMap && updated.scoreParts) updated.scoreParts = mapScoreParts(updated.scoreParts, categoryMap);
  res.json(updated);
});

// Record, replace or clear a played session's minutes (#1770). Its own route for
// the reason /scores has one: /finish is re-POSTed by every winner tap, and the
// minutes riding along would be rewritten each time. Finished sessions with a
// game only. Costs what finishing costs. No feed event and no badge.
router.put('/:sid/duration', async (req, res) => {
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const body = validateBody(sessionDurationSchema, req, res);
  if (!body) return;
  if (!session.finished || !session.chosenGameId)
    return res.status(400).json({ error: 'Session is not finished' });
  const minutes = body.durationMinutes;
  if (minutes !== null && !isValidDuration(minutes))
    return res.status(400).json({ error: 'Invalid durationMinutes' });
  const updated = await req.repo.setSessionDuration(req.params.rid, req.params.sid, minutes);
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json(updated);
});

// „Wie war's?" (#1838): one person's verdict on the game a finished session
// PLAYED, on the vote's five faces — set, replaced or cleared, with no time
// limit (operator decision). Only someone who sat at that table may give it:
// the session's own people, so a split evening's child table admits its own
// seats only, and a removed person is out. Authority is the vote route's
// (anyone with round access may write any seated person's verdict, which is
// what lets a shared device go seat by seat); which verdict belongs to whom is
// the client's attribution question, as for votes.
router.put('/:sid/verdicts/:pid', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const body = validateBody(sessionVerdictSchema, req, res);
  if (!body) return;
  if (session.cancelled || !session.finished || !session.chosenGameId)
    return res.status(400).json({ error: 'Session is not played' });
  if (body.gameId !== session.chosenGameId)
    return res.status(400).json({ error: 'Game was not played in this session' });
  if (!sessionPeople(round, session).some((p) => p.id === req.params.pid))
    return res.status(404).json({ error: 'Person did not sit at this table' });
  const rating = body.rating;
  if (rating !== null && tileValue(rating) === null)
    return res.status(400).json({ error: 'Invalid rating' });
  const updated = await req.repo.setSessionVerdict(
    req.params.rid, req.params.sid, req.params.pid, body.gameId, rating
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // Who has answered, never what: the band must not anchor the next player.
  res.json({ answered: Object.keys(updated.verdicts || {}) });
});

// Cancel the session: no game appealed, nothing gets played (cancelled:false
// undoes it). A final state, mutually exclusive with choosing/finishing a game.
router.post('/:sid/cancel', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const body = validateBody(cancelSchema, req, res);
  if (!body) return;
  const cancelled = body.cancelled !== false; // default: true
  if (cancelled && (session.chosenGameId || session.finished))
    return res.status(400).json({ error: 'A game is already chosen for this session' });
  // A split parent is already resolved (#796), and its children are real
  // sessions people are sitting down to. Letting it be cancelled would produce
  // the one blob `sessionOutcome` cannot describe honestly: an evening marked
  // „Abgebrochen" listing the three tables it spawned.
  if (cancelled && sessionChildIds(session).length)
    return res.status(400).json({ error: 'already_split' });

  const updated = await req.repo.cancelSession(
    req.params.rid,
    req.params.sid,
    cancelled,
    sessionEvent(cancelled ? 'cancelled' : 'uncancelled', actorSeat(round, req.userId))
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  // Same hygiene as /close (#652) — but only in the cancelling direction. This
  // route also UN-cancels, and re-minting a link there is the sharer's call: the
  // old token is already out in a chat, so silently reviving it would resurrect a
  // capability people believed they had cancelled.
  if (cancelled) await dropVoteLink(req.params.rid, req.params.sid);
  res.json(updated);
});

// Remove a single game from a session: drop it from the game list and delete
// every member's vote for it. If it was the chosen/played game, that choice
// (and any recorded result) is reset too.
router.delete('/:sid/games/:gid', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (!session.gameIds.includes(req.params.gid))
    return res.status(404).json({ error: 'Game does not belong to this session' });

  const updated = await req.repo.removeSessionGame(
    req.params.rid,
    req.params.sid,
    req.params.gid,
    sessionEvent('game_removed', actorSeat(round, req.userId), { gameId: req.params.gid })
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json(updated);
});

// Take one person out of a session (#1538): someone ticked by mistake, or who
// left before the game. Open to anyone with round access, exactly like the vote,
// close and remove-game routes beside it — there is no host role in a session
// (.claude/rules/per-device-session-voting.md §3), and the role gate in
// lib/round-access.js already charges 'round.write' for this path.
//
// The removed person stops having taken part at all (people, tally, teams,
// winners, stats, badges); only their ratings survive, for the shelf — see
// lib/session-remove-person.js. Allowed in every state, a cancelled session
// included: there is nothing about cancelling that makes the attendance list
// more correct, so refusing it would only strand a mistaken tick.
//
// No badge announcement, unlike /finish: a removal can only LOWER someone's
// totals, so it can never cross a tier upward.
router.delete('/:sid/people/:pid', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  // The same participant set the vote routes admit, plus the legacy
  // "everyone in the round" reading of an absent `memberIds`.
  const roundMemberIds = round.members.map((m) => m.id);
  const people = Array.isArray(session.memberIds)
    ? sessionParticipantIds(session)
    : new Set([...roundMemberIds, ...(session.guests || []).map((g) => g.id)]);
  if (!people.has(req.params.pid))
    return res.status(404).json({ error: 'Person did not join this session' });
  // A split parent's people are already seated at its child tables (#796); each
  // child is an ordinary session and takes removals on its own.
  if (sessionChildIds(session).length)
    return res.status(400).json({ error: 'already_split' });
  if (people.size <= 1) return res.status(400).json({ error: 'last_person' });

  const updated = await req.repo.removeSessionPerson(
    req.params.rid,
    req.params.sid,
    req.params.pid,
    roundMemberIds,
    sessionEvent('person_removed', actorSeat(round, req.userId), { personId: req.params.pid })
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json(updated);
});

// Put a removed person back (#1655) — a mis-tap on „Entfernen", or someone who
// came back after all. Same access and same states as the removal above; the
// rules are lib/session-remove-person.js's. The person returns as an ordinary
// participant, so their kept ratings count for this session again, while the
// winners, teams and points removal discarded are left for the group to re-set.
//
// Unlike removal this CAN raise someone's totals — one more session joined —
// so a restore into a finished session diffs the badges like /finish does.
// Only the restored seat can move, and announceBadgeCrossings is a diff, so
// nothing is announced unless a tier was really crossed.
router.post('/:sid/people/:pid/restore', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const pid = req.params.pid;
  const entry = (session.removedPeople || []).find((r) => r.id === pid);
  // A removed member deleted from the round since has no seat to return to —
  // and sessionPeople() would not resolve them, so they could never show.
  if (!entry || (!entry.guest && !round.members.some((m) => m.id === pid)))
    return res.status(404).json({ error: 'Person was not removed from this session' });
  if (sessionChildIds(session).length)
    return res.status(400).json({ error: 'already_split' });

  const badgesBefore = session.finished && req.userId
    ? await badgeSnapshot(affectedAccounts(round.members, { finished: false, memberIds: [pid] }, []))
    : null;
  const updated = await req.repo.restoreSessionPerson(
    req.params.rid,
    req.params.sid,
    pid,
    sessionEvent('person_restored', actorSeat(round, req.userId), { personId: pid })
  );
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  await announceBadgeCrossings(badgesBefore);
  res.json(updated);
});

router.delete('/:sid', async (req, res) => {
  const round = await req.repo.getRoundMeta(req.params.rid);
  if (!round) return res.status(404).json({ error: 'Round not found' });
  // The role gate (lib/round-access.js) admits any grantee here, because the same
  // path carries two different acts and only the session tells them apart (#857).
  // Discarding a vote that is STILL RUNNING destroys nothing the group made — no
  // result, no winners, no Chronik entry — so it is part of running the evening.
  // Anything else is real shared history and stays co-owner-only, refused with the
  // same code the gate uses so the client's error handling is unchanged.
  //
  // `!done` alone is NOT the boundary, though the Start ticket's own filter makes
  // it look like it: cancelSession never touches `done`, so a vote cancelled
  // before a game was chosen stays `done: false` while being a resolved evening
  // the Chronik draws as „Abgebrochen". The predicate is therefore both flags,
  // exactly the pair the live-vote ticket renders. Deliberately narrower than
  // sessionOutcome() === 'open', which also covers `done && !finished` — the
  // in-progress results screen, whose own discard is co-owner-only.
  const session = await req.repo.getSession(req.params.rid, req.params.sid);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const stillVoting = !session.done && !session.cancelled;
  if (!stillVoting && !can(req.roundRole, 'session.delete')) {
    return res.status(403).json({ error: 'not_owner' });
  }
  const deleted = await req.repo.deleteSession(req.params.rid, req.params.sid);
  if (!deleted) return res.status(404).json({ error: 'Session not found' });
  // Its photo (#1774): the row was the only place the key lived.
  for (const image of deleted.images) await storage.remove(image);
  // #652: the session is gone, so its link can never resolve to anything again.
  await dropVoteLink(req.params.rid, req.params.sid);
  res.json({ ok: true });
});

module.exports = router;
