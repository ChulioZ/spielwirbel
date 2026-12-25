'use strict';

/*
 * Data-access layer — JSON file backend (issue #127).
 *
 * The default backend (used unless DATABASE_URL is set — see ./index.js): the
 * in-memory tree from lib/store.js persisted to data/data.json. Keeps local dev
 * zero-dependency. The PostgreSQL backend (./postgres.js) implements this same
 * async contract, so routes never change when the backend does.
 *
 * The API is async (returns Promises) even though this backend is synchronous, so
 * the two backends are interchangeable; Express 5 forwards any rejection to the
 * central error handler (see lib/app.js).
 *
 * Reads (getRound/listRounds) return deep-cloned SNAPSHOTS: callers must persist
 * changes through the write methods below, not by mutating a returned object.
 * This mirrors a real database (a fetched row is a copy) and keeps this backend
 * honest about the same contract, so both backends behave alike.
 *
 * Not-found is signalled by a `null` return (never a throw), matching how the
 * routes branch to a 404 today.
 *
 * Tenancy (issue #136): every round-scoped method takes the caller's tenant id
 * first and only ever sees that tenant's rounds — a wrong-tenant lookup is
 * indistinguishable from not-found. Rounds store it as `tenantId`; rows written
 * before tenancy have no key and count as tenant 'default' (the single
 * pre-tenancy group). The field is internal: snapshots strip it, so the API
 * payloads don't change shape.
 */

const crypto = require('crypto');
const fs = require('fs');
const { data, saveData, id, DATA_FILE } = require('../store');
const { ERASURE_ACTIONS } = require('../erasure-actions');
const { markerIndexFromId } = require('../../public/js/round-marker');
const { twinRow, sortTwins } = require('./game-twins');
// The BGG corpus lives in its OWN file under DATA_DIR, never in data.json — see
// that module's header for why folding 5000 rows into saveData()'s whole-file
// rewrite is a hard no (issue #681).
const { corpus, saveCorpus } = require('./corpus-file');
// The BGG link table (#1638) — its own file for the corpus's reason.
const { links: bggLinks, saveLinks: saveBggLinks } = require('./bgg-links-file');
const { normalizeLinkRows, normalizeLinkQuery, emptyLinkAnswer } = require('./bgg-links-rows');
const { compareTileHistograms } = require('./tile-histograms');
const { liftPlayValue, PICK_VALUE } = require('./lift-play-value');
const { setVerdict, dropVerdicts } = require('./verdicts');
// One shared cutoff for the #779 cover backfill, so the two backends cannot
// disagree about which rows are still owed a re-ask.
const { COVER_BACKFILL_BEFORE } = require('./corpus-backfill');
// The demo classifier lives in its own dependency-free leaf module: lib/demo.js
// requires the repo, so requiring it back from here would be a cycle.
const { isDemoTenant } = require('../demo-tenant');
const { bggIdOf: scoringBggIdOf } = require('../game-scoring');

// Calendar week/month/year boundaries for publicGameAggregates (#964).
const { periodBoundaries, weekKey } = require('../calendar-periods');
// The session activity log (#209): appended inside withSession, so the entry
// is written by the same read-modify-write that persists what it records.
const { pushSessionEvents } = require('../session-events');
const { mergePersonColumn } = require('../session-votes');
// Reads hand back a round's sessions by date (#1616).
const { sortSessionsByDate, newestSessionsFirst } = require('../../public/js/session-order');
// The finish transition's timer stamp (#1770), shared with the other backend.
const { settlePlayDuration } = require('../../public/js/session-duration');
// The removal rules both backends apply (#1538).
const { removePersonFromSession, restorePersonToSession } = require('../session-remove-person');
// The provider-sourced field shape, shared with the games route and the lazy
// backfill so no copy can decide on its own whether an empty answer erases a
// stored value (.claude/rules/provider-info-is-a-field-set.md).
const { assignProviderInfo } = require('../../public/js/provider-info-fields');
// The title fold a file import dedupes by (#1758), the same one the client
// previews with — a second fold here could disagree about what is a duplicate.
const { foldTitle } = require('../../public/js/lookup-score');
const { scoreCategoryList, activeScoreCategories } = require('../../public/js/point-records');
const { importGame, copyGame, importTags, mergeTagsInto } = require('./import-copy');
// #1783: direct messages, a global store of their own (see that file's header).
const directMessages = require('./direct-messages-json');
// #1785: web push subscriptions and mutes, the same kind of global store.
const pushStore = require('./push-subscriptions-json');
// #1898: the MCP server's OAuth records, the same kind of global store.
const oauthStore = require('./oauth-json');
const mcpUsage = require('./mcp-usage-json');
const { cardPatch } = require('./card-patch');
// The saved-filter list operations (#1328), shared with the Postgres backend so
// the name/cap/permutation rules run beside each backend's own lock.
const {
  insertSavedFilter, renameSavedFilter, removeSavedFilter, permuteSavedFilters,
} = require('./saved-filters');

// The 1–5 tile a vote lands on. The public aggregate reports a HISTOGRAM rather
// than a rating sum so the SCORE CURVE stays in vote-score.js (#914) — see
// `scoreTally` there for why the sum could not stay.
const { TILE_VALUE, tileValue } = require('../../public/js/vote-score');
// The avatar palette, shared verbatim with the frontend (#420). Needed here so
// `deleteMember` can FREEZE the colours a removed row would otherwise shift —
// see its comment.
const { MEMBER_COLORS } = require('../../public/js/member-colors');
// The split-parent predicate the resume zone excludes on (#842). Shared with
// the frontend; the Postgres backend restates it in SQL and cannot require it.
const { sessionChildIds, sessionEnding } = require('../../public/js/session-outcome');
// Whether an open session's stamp has a real time (#1629): the summary carries
// `dateOnly: true` so the resume zone does not print the 20:00 stand-in.
const { isDateOnlySession } = require('../../public/js/played-on');
// Which tenants the Funktionsnutzung card leaves out (#1174). Read per call —
// see the module header for why it must not be cached.
const { excludedTenants } = require('../admin-exclusions');
const { lastWeekWindow } = require('../last-week');
// Which design an account wears (#1201) — the same
// resolver /me uses, so the operator's tile and the account agree.
const { tallyDesignAdoption } = require('../account-design');
// „Einfacher Modus" (#1646): the per-feature figures, reduced by the shared tally.
const { tallySimpleMode } = require('../../public/js/simple-mode');
// Which of an import batch's new seats and games its surviving sessions name (#1665).
const { importReferenced } = require('../session-import');


const clone = (v) => (v == null ? v : structuredClone(v));

// One newest-first page of an append-ordered global log (moderationLog, feedback
// — #288). Reversing before slicing is what keeps this in lockstep with the
// Postgres backend's `orderBy('seq','desc').offset().limit()`: slicing the
// oldest-first array first would page from the wrong end.
const page = (rows, limit, offset) => rows.slice().reverse().slice(offset, offset + limit);

// The legacy single-group tenant every pre-tenancy row belongs to; legacy
// (accounts-off) mode runs entirely as this tenant.
const DEFAULT_TENANT = 'default';
// The tenant a stored round belongs to (pre-tenancy rows have no tenantId).
const tenantOf = (round) => round.tenantId || DEFAULT_TENANT;

// Assembled-round snapshot WITHOUT the activity feed (issue #197): the feed is
// the only unbounded collection and only the Chronik view reads it, so it is
// served by listActivities() instead of riding along on every round fetch.
// tenantId is scoping metadata, not payload — stripped like the feed.
const snapshot = (round) => {
  if (!round) return null;
  const copy = clone(round);
  delete copy.activities;
  delete copy.tenantId;
  // The retired per-round lookup-provider setting (#744). The stored key is
  // deliberately left alone — CLAUDE.md keeps no permanent migration code — so
  // rounds configured under #294 still carry one, and this snapshot is a copy of
  // the whole stored object rather than a shaped one. Deleting it HERE is what
  // makes "the column is simply no longer read" true on this backend; Postgres
  // gets it for free, because its reads name their columns.
  delete copy.providers;
  // The import provenance (#1756) — the operator's figure reads it, no screen does.
  delete copy.importedFrom;
  // Always present, may be null (#1187) — the same key contract `background`
  // has. A round created before markers existed simply has no stored index, and
  // the CLIENT resolves one from its retired design; emitting the key as `null`
  // rather than omitting it is what keeps this backend byte-comparable with
  // Postgres, whose reads name their columns and cannot omit it.
  copy.marker = round.marker ?? null;
  // Chronological, not insertion order (#1616) — public/js/session-order.js. Sorted
  // on the COPY, so the live array keeps its insertion order (Postgres' `seq`).
  if (Array.isArray(copy.sessions)) copy.sessions = sortSessionsByDate(copy.sessions);
  return copy;
};

// Live (mutable) round lookup — internal to the write methods only, and the
// single place the tenant filter is applied. Callers get snapshots; only the
// write path here touches the persisted tree.
const live = (tenant, rid) => data.rounds.find((r) => r.id === rid && tenantOf(r) === tenant);

// Append an activity entry to a live round (the feed). Same shape as
// store.pushActivity, kept here so activity creation is part of the data layer.
function addActivity(round, type, payload, actorMemberId) {
  if (!Array.isArray(round.activities)) round.activities = [];
  const entry = { id: id(), type, at: new Date().toISOString(), ...payload };
  // Who did it (#207) — the acting account's member seat, when one is known.
  // Absent otherwise (owner not linked to a seat, or legacy mode), so a
  // single-actor round's feed is byte-for-byte unchanged.
  if (actorMemberId) entry.actorMemberId = actorMemberId;
  round.activities.push(entry);
}

/* ---------------------------------- Rounds --------------------------------- */

async function listRounds(tenant) {
  return data.rounds.filter((r) => tenantOf(r) === tenant).map(snapshot);
}

// The home-screen summary: identity, live counts, the design and a "last
// played" highlight per round — WITHOUT the games/sessions/activities payload.
// This shape used to be computed in lib/routes/rounds.js from full listRounds()
// data; it moved into the data layer so the Postgres backend can answer it in
// one small statement instead of assembling the tenant's whole dataset. Both
// backends must produce the identical shape (contract-tested):
//   { id, name, members: [{ id, name, color? }], memberCount, gameCount,
//     sessionCount, playedCount, background, marker, lastPlayed:
//     { gameTitle, winnerNames, at } | null,
//     openSessions: [{ id, stage, at, dateOnly?, gameTitle, image }] }
// gameCount counts ACTIVE games only (both archives and the Wunschliste
// excluded, #250/#560) — it also drives the import dropdown's "n games", and
// createRound's import skips all three, so counting any of them would promise
// more games than the copy delivers. `color` stays absent until a member ever had one written
// (absent-key parity, mirrored by the Postgres `data ? 'color'` check).
/* How many open sessions one round contributes to the home resume zone (#842).
   The summary read answers a sub-kilobyte screen and must stay proportional to
   it — `.claude/rules/railway-db-same-region.md` is explicit that a summary must
   not regrow into a full-dataset read. Restated as a bare LIMIT in the Postgres
   SUMMARY_OBJ, which cannot require this. */
const OPEN_SESSIONS_CAP = 3;

// One round's home summary — counts + the "last played" highlight. Factored out
// so listRoundSummaries and the single-round getRoundSummary (#207 home-merge)
// build the exact same shape.
function roundSummary(r) {
  // Newest finished session whose chosen game still exists (same rule as the
  // round screen's "Zuletzt gespielt" line). Ordered by createdAt — when the
  // session was played — like the Chronik; re-finishing an older session
  // must not jump it to the top.
  const lastPlayed = newestSessionsFirst(r.sessions
    .filter((s) => s.finished && s.chosenGameId && r.games.some((g) => g.id === s.chosenGameId)))[0];
  const lastGame = lastPlayed && r.games.find((g) => g.id === lastPlayed.chosenGameId);
  return {
    id: r.id,
    name: r.name,
    members: r.members.map((m) => {
      const out = { id: m.id, name: m.name };
      if ('color' in m) out.color = m.color;
      // #841: which account a seat belongs to, so the home screen's member chips
      // can resolve the same profile pictures the round screen does. An opaque
      // id, a few bytes per member — the summary stays proportional to the
      // response it answers (.claude/rules/railway-db-same-region.md), and it
      // carries no part of the users table, only the link that is already in the
      // full round read.
      if ('userId' in m) out.userId = m.userId;
      return out;
    }),
    memberCount: r.members.length,
    gameCount: r.games.filter((g) => !g.retired && !g.completed && !g.wish && !g.guestGame).length,
    sessionCount: r.sessions.length,
    playedCount: r.sessions.filter((s) => s.finished).length,
    background: r.background ? structuredClone(r.background) : null,
    marker: r.marker ?? null,
    lastPlayed: lastPlayed
      ? {
          gameTitle: lastGame.title,
          winnerNames: (lastPlayed.winnerIds || [])
            .map((wid) => (r.members.find((m) => m.id === wid) || {}).name)
            .filter(Boolean),
          at: lastPlayed.createdAt,
        }
      : null,
    /* The sessions this round still has running, newest first (#842) — what the
       home screen offers to resume. Two stages, because they resume into
       different screens: 'voting' is still collecting votes (the lobby),
       'results' closed its vote but never recorded an outcome.

       A SPLIT PARENT is excluded at both stages. It is resolved — the sessions
       still open are its children, which appear here in their own right — and
       every site that reads `cancelled` directly instead of the derived outcome
       fails silently on one (`public/js/session-outcome.js`). `finished` and
       `cancelled` are excluded as the two settled outcomes.

       The Postgres backend restates all of this in SQL and cannot require it;
       both are pinned against one fixture in test/support/repo-contract.js. */
    openSessions: newestSessionsFirst(r.sessions
      .filter((s) => !s.finished && !s.cancelled && !sessionChildIds(s).length))
      .slice(0, OPEN_SESSIONS_CAP)
      .map((s) => {
        // Null by construction while the vote runs: the draw stays secret until
        // everyone has rated, which is why the round hub's own ticket shows
        // neither cover nor title either (views-round.js).
        const chosen = s.done && s.chosenGameId
          ? r.games.find((g) => g.id === s.chosenGameId)
          : null;
        return {
          id: s.id,
          stage: s.done ? 'results' : 'voting',
          at: s.createdAt,
          // Only ever `true`, and absent otherwise (#1629). A hand-dated session
          // is born finished, but „Doch nicht gespielt" un-finishes it back into
          // this list — where its stand-in time must not be printed.
          ...(isDateOnlySession(s) ? { dateOnly: true } : {}),
          gameTitle: chosen ? chosen.title : null,
          image: chosen && chosen.image ? chosen.image : null,
        };
      }),
  };
}

async function listRoundSummaries(tenant) {
  return data.rounds.filter((r) => tenantOf(r) === tenant).map(roundSummary);
}

// One round's summary, or null if it is missing / another tenant's.
async function getRoundSummary(tenant, rid) {
  const r = live(tenant, rid);
  return r ? roundSummary(r) : null;
}

async function getRound(tenant, rid) {
  return snapshot(live(tenant, rid));
}

// The light validation read: everything getRound carries except the
// games/sessions collections. Mutation routes fetch the round only to 404 and
// to validate against tags/members — the full snapshot (every game plus every
// session's vote map) made each write as expensive as the biggest read on the
// Postgres backend, so the routes ask for this instead. Key semantics match
// getRound: background and marker always present, tags/lastSessionFilters only
// when they have ever been written.
async function getRoundMeta(tenant, rid) {
  const r = live(tenant, rid);
  if (!r) return null;
  const out = {
    id: r.id,
    name: r.name,
    members: clone(r.members),
    background: clone(r.background) ?? null,
    marker: r.marker ?? null,
  };
  if (r.tags != null) out.tags = clone(r.tags);
  if (r.lastSessionFilters != null) out.lastSessionFilters = clone(r.lastSessionFilters);
  // Saved filters (#1328), same only-when-ever-written discipline.
  if (r.savedFilters != null) out.savedFilters = clone(r.savedFilters);
  // The draw boost (#1777): present only while on, as on getRound.
  if (r.drawBoost === true) out.drawBoost = true;
  // Measured playing time (#1876): present only while on, like the boost.
  if (r.measuredPlaytime === true) out.measuredPlaytime = true;
  return out;
}

// One session / one game by id, without assembling the whole round — the
// write routes validate against a single entity. Wrong round or tenant reads
// as not-found, like everywhere else.
async function getSession(tenant, rid, sid) {
  const r = live(tenant, rid);
  const s = r && r.sessions.find((x) => x.id === sid);
  return s ? clone(s) : null;
}

async function getGame(tenant, rid, gid) {
  const r = live(tenant, rid);
  const g = r && r.games.find((x) => x.id === gid);
  return g ? clone(g) : null;
}

// Every game in this tenant's rounds linked to one BGG game (#1843), as the
// small twin rows lib/repo/game-twins.js builds. `onlyRoundId` narrows it to one
// round — what a GRANTED round is read with, so a grantee's read under the
// owner's tenant never reaches the owner's other rounds
// (.claude/rules/round-grant-resolver.md). Retired, completed and wish games are
// included: each is still that round's own copy of the game.
async function findGamesByBggId(tenant, bggId, onlyRoundId) {
  const want = String(bggId);
  const out = [];
  for (const r of data.rounds) {
    if (tenantOf(r) !== tenant) continue;
    if (onlyRoundId != null && r.id !== onlyRoundId) continue;
    for (const g of r.games || []) if (scoringBggIdOf(g) === want) out.push(twinRow(r.id, r.name, g));
  }
  return sortTwins(out);
}

// Create a round from already-validated input: `members` is a list of names,
// `importFromRoundId` optionally copies the active games from an existing round
// — of the same tenant only — with the full field set (#921), and the tags they
// carry. `owner` ({ name, userId }, #421) is the creator's own seat: PREPENDED
// ahead of the typed names, and the only member carrying a `userId`. When
// absent, a member's shape is byte-identical to before — { id, name }, no
// `userId` key (absent-key parity with Postgres).
//
// `limits` ({ maxTags }) is passed only when quotas are enforced, and only the
// tag copy can reach it: the games come from one round, so they are already
// bounded by that round's own games cap. See importGame below for why a tag over
// the cap is dropped silently rather than refusing the round.
async function createRound(tenant, { name, members, owner, importFromRoundId, limits }) {
  const rid = id();
  const round = {
    id: rid,
    tenantId: tenant,
    name,
    members: [
      ...(owner ? [{ id: id(), name: owner.name, userId: owner.userId }] : []),
      ...members.map((nm) => ({ id: id(), name: nm })),
    ],
    games: [],
    sessions: [],
    activities: [],
    background: null,
    // Assigned once, from the id, and STORED (#1187) — never recomputed on read.
    // That is what lets markerIndexFromId change later (a better hash, a
    // different marker count) without re-colouring every existing round, which a
    // derive-on-read default could not promise.
    marker: markerIndexFromId(rid),
  };

  const src = importFromRoundId ? live(tenant, importFromRoundId) : null;
  if (src) {
    const importing = src.games.filter((g) => !g.retired && !g.completed && !g.wish && !g.guestGame);
    const { tags, remap } = importTags(src.tags, importing, limits, id);
    if (tags.length) round.tags = tags;
    for (const g of importing) {
      const ng = importGame(g, id(), remap, id);
      round.games.push(ng);
      addActivity(round, 'game_added', { gameId: ng.id, title: ng.title });
    }
  }

  data.rounds.push(round);
  saveData();
  return snapshot(round);
}

// Write a round translated from an export (#1756, lib/round-import.js) as ONE
// mutation: the round, its members, games and sessions, all with fresh ids. The
// translator has already re-minted and remapped everything; this only stores it.
// `importedFrom` is the provenance the operator's adoption figure counts — kept
// on the stored round and stripped from every snapshot, since Postgres keeps it
// in a column no read names.
async function importRound(tenant, built) {
  const { round: r, members, games, sessions, report } = built;
  const round = {
    id: r.id,
    tenantId: tenant,
    name: r.name,
    members: clone(members),
    games: clone(games),
    sessions: clone(sessions),
    activities: [],
    background: null,
    marker: r.marker,
    importedFrom: r.importedFrom,
  };
  // The round-level keys the translator carried (its ROUND_FIELDS) — read off
  // the built object rather than required, so this backend does not pull the
  // provider registry in through lib/round-import.js.
  const own = new Set(['id', 'name', 'marker', 'importedFrom']);
  for (const [k, v] of Object.entries(r)) if (!own.has(k) && v !== undefined) round[k] = clone(v);
  addActivity(round, 'round_imported', { games: games.length, sessions: report.sessions });
  data.rounds.push(round);
  saveData();
  return snapshot(round);
}

// Rename a round (#562). Returns the updated round snapshot (the same shape
// getRound answers with), or null if the round is missing or belongs to another
// tenant — indistinguishable, like every other round-scoped method.
//
// An unchanged name writes NO activity: the entry exists so an owner can see who
// renamed their shared round, and "renamed it to what it was already called" is
// noise in exactly the feed that has to stay readable. The frontend already
// declines to send one; this makes it true for a hand-rolled request too.
//
// The entry carries only the NEW name, matching `game_added`'s single-field
// shape. Storing the previous name as well would read nicely in the Chronik, but
// it would put a second copy of user-authored text somewhere `redactText` does
// not reach — an operator who redacts a round's name would leave the old one
// visible in the feed.
async function renameRound(tenant, rid, name, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  if (round.name === name) return snapshot(round);
  round.name = name;
  addActivity(round, 'round_renamed', { name }, actorMemberId);
  saveData();
  return snapshot(round);
}

// Delete a round and report the cover paths it freed, so the ROUTE can delete
// the stored objects — the same shape eraseAccount uses, and for the same
// reason: once the row is gone the key is unrecoverable, so the images have to
// be collected BEFORE the delete or the objects are orphaned forever (#280).
// Returns null when the round is unknown, else { images } (deduped — an
// imported round shares a cover path rather than the file, so the route still
// checks isImageReferenced before removing each one).
async function deleteRound(tenant, rid) {
  const idx = data.rounds.findIndex((r) => r.id === rid && tenantOf(r) === tenant);
  if (idx === -1) return null;
  const round = data.rounds[idx];

  const images = new Set();
  for (const game of round.games) if (game.image) images.add(game.image);
  for (const s of round.sessions) if (s.photo) images.add(s.photo); // #1774
  // Legacy collage backgrounds are hosted uploads too (see lib/routes/marker.js).
  if (round.background && round.background.type === 'collage' && round.background.image) {
    images.add(round.background.image);
  }

  data.rounds.splice(idx, 1);
  // The round's vote links (#652) go with it. Not an access control — the public
  // route re-reads the session and 404s either way once the round is gone — but
  // the rows would otherwise outlive every round they name, forever.
  for (let i = data.sessionVoteLinks.length - 1; i >= 0; i -= 1) {
    if (data.sessionVoteLinks[i].roundId === rid) data.sessionVoteLinks.splice(i, 1);
  }
  // Its invite links too (#1515) — the join gate 404s on a missing round anyway,
  // so this is the same retention hygiene as the vote links above.
  for (let i = data.roundInviteLinks.length - 1; i >= 0; i -= 1) {
    if (data.roundInviteLinks[i].roundId === rid) data.roundInviteLinks.splice(i, 1);
  }
  // Its chat thread and every account's read marker on it (#1781) — the
  // Postgres FKs cascade both.
  dropChatRows((m) => m.roundId === rid);
  dropReadRows((r) => r.roundId === rid);
  saveData();
  return { images: [...images] };
}

/* ---------------------------------- Users ----------------------------------- */
/*
 * Accounts (issue #135) live OUTSIDE rounds — top-level data.users, global (not
 * tenant-scoped): users are the identity layer tenants hang off, looked up by
 * email at login before any tenant is known. Each user carries the `tenantId`
 * it acts as (#136; minted at registration). Every key is always present (null
 * when unset) so both backends round-trip identically (see
 * .claude/rules/postgres-backend.md on absent-key parity). updateUser replaces
 * whole top-level keys (arrays/objects included), matching jsonb `||` semantics.
 */

// The app-wide public handle (#320) is matched case-insensitively — `Anna` and
// `anna` are the same account — while the casing the user typed is preserved for
// display. Guarded on `u.username` so a row predating the field can't collide
// with the literal string "undefined".
const sameUsername = (u, name) =>
  !!u.username && String(u.username).toLowerCase() === name.toLowerCase();

// Insert a user from route-built fields (email pre-normalized, hashes computed).
// Mints the id. Returns the user, or 'username_taken'/'email_taken'.
async function createUser(fields) {
  // The username is checked FIRST, deliberately: a submission colliding on both
  // must answer 'username_taken' whether or not the e-mail exists. Answering
  // 'email_taken' here would turn the OPEN username error into a probe for the
  // deliberately HIDDEN e-mail one — see lib/routes/account.js.
  if (fields.username && data.users.some((u) => sameUsername(u, fields.username))) return 'username_taken';
  if (data.users.some((u) => u.email === fields.email)) return 'email_taken';
  const user = { id: id(), ...fields };
  data.users.push(user);
  saveData();
  return clone(user);
}

async function getUserById(uid) {
  return clone(data.users.find((u) => u.id === uid) || null);
}

// The account a tenant belongs to — a round's OWNER, for the chat inbox fan-out
// (#1784). Registration mints one tenant per account, so this is at most one row
// (eraseAccount refuses a shared tenant); null for a tenant with no account
// (legacy 'default' before a claim, or one whose account was erased).
async function getUserByTenant(tenant) {
  return clone(data.users.find((u) => (u.tenantId || null) === tenant) || null);
}

async function getUserByEmail(email) {
  return clone(data.users.find((u) => u.email === email) || null);
}

// Resolve the public handle (#320) — how an abuse report names an account, and
// how invitations (#207) will find one. Global like every other user method.
async function getUserByUsername(username) {
  const name = String(username || '').trim();
  if (!name) return null;
  return clone(data.users.find((u) => sameUsername(u, name)) || null);
}

// Resolve the account holding a passkey (#418). Global like every other user
// method: usernameless login has no session and no tenant yet — resolving the
// credential is precisely what PRODUCES the identity, so there is nothing to
// scope the lookup by.
//
// A blank id must answer null rather than scanning: `undefined === undefined`
// would match the first identity that happens to lack a credentialId, which is
// every password identity (the `null === null` trap in
// .claude/rules/per-ip-live-caps.md §2, one field over).
async function getUserByCredentialId(credentialId) {
  const cid = String(credentialId || '');
  if (!cid) return null;
  const user = data.users.find((u) =>
    (u.identities || []).some((i) => i.type === 'passkey' && i.credentialId === cid));
  return clone(user || null);
}

// Replace whole top-level keys with the patch's values. Returns user or null.
async function updateUser(uid, patch) {
  const user = data.users.find((u) => u.id === uid);
  if (!user) return null;
  Object.assign(user, patch);
  saveData();
  return clone(user);
}

// Resolve a batch of account ids to their profile-picture paths (#841), for the
// round screens that hold member.userId but must not have the users table
// joined into the round read. Ids the caller named that do not exist are simply
// absent from the result — an id is opaque, so "no such account" and "no
// picture" are the same non-answer to the client either way.
async function getUserAvatars(ids) {
  const want = new Set(ids || []);
  const out = {};
  if (!want.size) return out;
  for (const u of data.users) {
    if (want.has(u.id)) out[u.id] = u.avatar || null;
  }
  return out;
}

async function deleteUser(uid) {
  const idx = data.users.findIndex((u) => u.id === uid);
  if (idx === -1) return false;
  data.users.splice(idx, 1);
  saveData();
  return true;
}

// Every user, for the operator's account list (issue #268). Global like the
// other user methods. The ROUTE is responsible for stripping secrets before
// this reaches a response — the repo returns the stored shape, as it does
// everywhere else.
async function listUsers() {
  return data.users.map((u) => clone(u));
}

// The pending e-mail change sweep (#1076; legal audit 2026-10-04). The privacy
// policy keeps the NEW address "längstens 24 Stunden", but an expired record
// was only ever IGNORED — by meProjection and by confirm-email — and stayed on
// the row until a cancel, a new request, a confirmation or erasure. The address
// may well be a typo, i.e. somebody else's. This nulls every expired record and
// answers how many it cleared, for the scheduler's log line.
//
// `expiresAt` compared as TEXT against an ISO `nowIso`, the demo predicates'
// idiom. `<=`, because the confirm route accepts a record only while
// expiresAt > now. A record without an expiry is malformed and counts as
// expired (the vote-link sweep's fail-closed reading). Only an OBJECT record is
// touched: an account predating #1076 has no key and must keep having none
// (absent-key parity, .claude/rules/postgres-backend.md).
async function clearExpiredPendingEmails(nowIso) {
  let cleared = 0;
  for (const u of data.users) {
    const p = u.pendingEmail;
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    if (p.expiresAt == null || String(p.expiresAt) <= nowIso) {
      u.pendingEmail = null;
      cleared += 1;
    }
  }
  if (cleared) saveData();
  return cleared;
}

/*
 * Demo accounts (#427). Global like every other user method — a demo account is
 * an identity, and the purge job that reads these holds no tenant.
 *
 * Both compare `demoExpiresAt` as TEXT: ISO-8601 sorts lexicographically, so a
 * string compare is a correct time compare and one malformed historical value
 * can't error the whole sweep (the same reasoning listModeration applies to its
 * `at` field). Pass `now` as an ISO string.
 *
 * A demo row with NO expiry counts as EXPIRED, never as live — it is malformed,
 * and for a disposable account the safe direction to fail in is "clean it up".
 * The two predicates are exact complements so a row can never be both, which is
 * what keeps the cap honest: anything the count does not see, the purge will.
 */
const liveDemo = (u, now) => u.demo === true && String(u.demoExpiresAt || '') > now;

async function countLiveDemoUsers(now) {
  return data.users.filter((u) => liveDemo(u, now)).length;
}

/*
 * The per-IP live-demo cap (#502). Same liveness predicate as the count above —
 * so erasing or purging a demo frees the IP's slot too, and the cap can never
 * count a row the purge has already claimed.
 *
 * `ipHash` must be a non-empty string: an empty one is answered 0 rather than
 * matched, because a row whose mint could not be attributed stores `null` and
 * every such row would otherwise collapse into one shared bucket. The caller
 * skips the check entirely in that case; this is the second half of the same
 * fence.
 */
async function countLiveDemoUsersByIp(now, ipHash) {
  if (!ipHash) return 0;
  return data.users.filter((u) => liveDemo(u, now) && u.demoIpHash === ipHash).length;
}

async function listExpiredDemoUsers(now) {
  return data.users
    .filter((u) => u.demo === true && String(u.demoExpiresAt || '') <= now)
    .map((u) => u.id);
}

// Never-verified accounts created at or before `cutoffIso` (#1544), for the
// 7-day erasure in lib/unverified-accounts.js. Every arm is deliberately
// conservative, because the caller ERASES what this returns:
//  - `emailVerified === false` exactly, never "not true" — a row whose flag is
//    absent or malformed is not one this sweep can vouch for;
//  - a non-empty `createdAt`, compared as ISO text (the demo predicates' idiom);
//    a row without one is kept rather than read as infinitely old;
//  - never a demo account, whose own TTL sweep owns it.
async function listStaleUnverifiedUsers(cutoffIso) {
  return data.users
    .filter((u) => u.emailVerified === false
      && u.demo !== true
      && typeof u.createdAt === 'string' && u.createdAt !== ''
      && u.createdAt <= cutoffIso)
    .map((u) => u.id);
}

/* -------------------------------- Moderation -------------------------------- */
/*
 * Operator tooling (issue #268) — deliberately GLOBAL (cross-tenant), because an
 * abuse notice names an image, not a tenant. These are the only repo methods that
 * intentionally see past the tenant boundary, so they are NOT in TENANT_METHODS
 * and a route reaches them via the module-level repo, never req.repo.
 */

// Resolve a stored '/uploads/<key>' cover path to its owning game/round/tenant.
// Returns null when no game references it (an orphaned object, or already taken
// down). Matches the exact stored string, the same comparison isImageReferenced
// uses — a key is only ever stored in that one canonical form.
// Resolve a '/uploads/<key>' path to whatever references it. `kind` says which
// of the two it was, because since #841 an object can be an account's profile
// picture rather than a game cover — and an operator holding a notice about a
// picture must be told which one they are about to take down.
//
// The blank guard is not defensive noise: `u.avatar === image` with both sides
// undefined would match the first account that has NO picture, i.e. answer the
// operator with an innocent stranger. Same shape as getUserByCredentialId's.
async function findImageOwner(image) {
  if (!image) return null;
  for (const round of data.rounds) {
    const game = round.games.find((g) => g.image === image);
    if (game) {
      return {
        kind: 'game',
        image,
        tenantId: tenantOf(round),
        roundId: round.id,
        roundName: round.name,
        gameId: game.id,
        gameTitle: game.title,
      };
    }
  }
  // #1774: a session's photo — round data like a cover, so the same tenant +
  // round answer, with the session in place of the game.
  for (const round of data.rounds) {
    const session = round.sessions.find((s) => s.photo === image);
    if (session) {
      return {
        kind: 'session',
        image,
        tenantId: tenantOf(round),
        roundId: round.id,
        roundName: round.name,
        sessionId: session.id,
      };
    }
  }
  const user = data.users.find((u) => u.avatar === image);
  if (user) {
    return {
      kind: 'account',
      image,
      tenantId: user.tenantId || null,
      userId: user.id,
      username: user.username || null,
    };
  }
  return null;
}

// Clear the cover from every game referencing this path, across all tenants.
// Returns the number of games changed (0 when nothing referenced it), so the
// caller can report an already-clean object honestly instead of claiming a
// takedown that did nothing. The stored object itself is removed by the route
// via lib/storage, mirroring how deleteGame hands the path back for cleanup.
async function takedownImage(image) {
  if (!image) return 0;
  let cleared = 0;
  for (const round of data.rounds) {
    for (const game of round.games) {
      if (game.image === image) {
        game.image = null;
        cleared += 1;
      }
    }
  }
  // #841: the same path may instead be an account's profile picture. Counted
  // into the same total — it is "references cleared", not "games changed", and
  // an operator reading `cleared: 0` needs it to mean nothing pointed here.
  for (const user of data.users) {
    if (user.avatar === image) {
      user.avatar = null;
      cleared += 1;
    }
  }
  // #1774: or a session's photo. The key is deleted rather than nulled — the
  // absent-key shape setSessionPhoto uses.
  for (const round of data.rounds) {
    for (const s of round.sessions) {
      if (s.photo === image) {
        delete s.photo;
        cleared += 1;
      }
    }
  }
  if (cleared) saveData();
  return cleared;
}

/* ------------------- Cover re-encode backfill (#867) ----------------------- */
/*
 * Global (cross-tenant) like the takedown pair above, and absent from
 * TENANT_METHODS for the same reason: the operator acts on the whole instance,
 * not from inside one tenant.
 *
 * GAME COVERS ONLY, deliberately, where takedownImage also reaches account
 * avatars: an avatar has been a 256px webp since #841, so it is never a
 * candidate for re-encoding, and widening these two would only put the erasure
 * path's objects inside the blast radius of a backfill that has no reason to
 * touch them.
 */

// Every distinct cover path the instance references, across all tenants. Raw
// and deduped (an imported round shares a cover PATH, not the file), and NOT
// filtered to the ones we host: the route decides which are ours, exactly as it
// does for tenantSummary's `images` — the repo has no business knowing that a
// hotlinked provider URL isn't in our bucket.
async function listGameImages() {
  const images = new Set();
  for (const round of data.rounds) {
    for (const game of round.games) if (game.image) images.add(game.image);
  }
  return [...images];
}

/* Every stored path the app still references (#941): game covers, session photos (#1774) and account
   profile pictures. ONE method returning the union rather than two the caller
   has to remember to combine — an orphan report built from half the references
   would name live objects as deletable, which is the one way this feature could
   do harm.

   Includes hotlinked provider URLs, exactly as listGameImages does: the caller
   filters to `/uploads/` paths, and a union that quietly dropped them would be a
   second place that has to know the difference. */
async function referencedImages() {
  const out = new Set(await listGameImages());
  for (const u of data.users) if (u.avatar) out.add(u.avatar);
  // Session photos (#1774). Without them every photo would be reported as an
  // orphan the operator may delete — the one harmful direction for this method.
  for (const r of data.rounds) for (const s of r.sessions) if (s.photo) out.add(s.photo);
  return [...out];
}

/* How much room the store takes (#941). The JSON backend answers honestly with
   its own file's size — it has no database — so the panel can show a figure for
   a self-hosted instance too rather than a permanent dash. */
async function databaseSize() {
  const stat = await fs.promises.stat(DATA_FILE).catch(() => null);
  return stat ? stat.size : null;
}

/* --------------------- Broader lookup & redaction (#275) -------------------- */
/*
 * #268 could only answer "who owns this image?". An abuse notice or support mail
 * usually names a ROUND LINK or an e-mail address instead, and the offending
 * content is just as often a title or a name as a picture — so these add the two
 * missing halves: resolve a round to its tenant, summarise what a tenant holds,
 * list a round's user-authored text, and redact one field of it.
 *
 * Global (cross-tenant) like the rest of this section, and absent from
 * TENANT_METHODS for the same reason.
 */

// Resolve a round id to its tenant, so a reported round link becomes actionable.
// The round NAME is returned too: it is itself user-authored text, and a notice
// about a round is usually a notice about what it is called.
async function findRoundOwner(roundId) {
  const round = data.rounds.find((r) => r.id === roundId);
  if (!round) return null;
  return { roundId: round.id, roundName: round.name, tenantId: tenantOf(round) };
}

// What one tenant holds: per-round counts plus totals, and every cover path it
// references. COUNTS only — the round/game/member/tag text lives behind
// roundContent() so a summary of a tenant at the games quota (1000/round) stays
// small enough to render.
//
// `images` is returned raw and deduped (an imported round shares a cover path
// rather than the file). The ROUTE decides which of them are ours to size — the
// repo has no business knowing that a hotlinked provider URL isn't in our
// bucket. Same division of labour as eraseAccount.
async function tenantSummary(tenantId) {
  if (!tenantId) return null;
  const images = new Set();
  const rounds = data.rounds
    .filter((r) => tenantOf(r) === tenantId)
    .map((r) => {
      for (const g of r.games) if (g.image) images.add(g.image);
      for (const s of r.sessions) if (s.photo) images.add(s.photo); // sized too (#1774)
      return {
        id: r.id,
        name: r.name,
        members: r.members.length,
        games: r.games.length,
        // Both archives and the Wunschliste excluded, matching what "the active
        // collection" means everywhere else
        // (.claude/rules/active-games-filter-sites.md).
        activeGames: r.games.filter((g) => !g.retired && !g.completed && !g.wish && !g.guestGame).length,
        sessions: r.sessions.length,
        tags: (r.tags || []).length,
      };
    });

  const sum = (key) => rounds.reduce((n, r) => n + r[key], 0);
  return {
    tenantId,
    rounds,
    totals: {
      rounds: rounds.length,
      members: sum('members'),
      games: sum('games'),
      activeGames: sum('activeGames'),
      sessions: sum('sessions'),
      tags: sum('tags'),
    },
    images: [...images],
  };
}

// Every user-authored string in one round, so the operator can see the reported
// text and act on it. Deliberately NOT part of tenantSummary: this is the
// drill-down, and it is unbounded in a way the summary must not be.
async function roundContent(roundId) {
  const round = data.rounds.find((r) => r.id === roundId);
  if (!round) return null;
  return {
    roundId: round.id,
    roundName: round.name,
    tenantId: tenantOf(round),
    members: round.members.map((m) => ({ id: m.id, name: m.name })),
    games: round.games.map((g) => ({ id: g.id, title: g.title })),
    tags: (round.tags || []).map((tg) => ({ id: tg.id, name: tg.name })),
    // Flattened across the shelf (#653): an expansion title is user-authored
    // free text, so it needs a takedown path like every other one — and the
    // redact API is keyed { kind, roundId, id }, with no room for the owning
    // game. Ids are minted per expansion and never copied, so one id resolves
    // to one expansion.
    expansions: round.games.flatMap((g) =>
      (g.expansions || []).map((e) => ({ id: e.id, title: e.title }))),
    // A saved filter's name (#1328) is user-authored text too, so it needs the
    // same takedown path — the sixth such field.
    filters: (round.savedFilters || []).map((f) => ({ id: f.id, name: f.name })),
    // A lent box's borrower (#1775, #1822) — free text about a third party, who
    // may not be a user at all. Keyed by GAME id (a game holds at most one loan)
    // and gathered from the Chronik too: every `game_lent`/`game_returned` entry
    // carries its own copy of the name and outlives the loan, so a takedown that
    // blanked only `game.loan` would leave the name on screen. One row per box,
    // every name it was ever lent to.
    loans: loanRows(round),
    // A game's scoring categories (#1780), tombstones included — a removed
    // category's name is still stored, and still shown on old sessions.
    scoreCategories: round.games.flatMap((g) =>
      scoreCategoryList(g).map((c) => ({ id: c.id, name: c.name }))),
  };
}

const LOAN_ACTIVITIES = new Set(['game_lent', 'game_returned']);

// Every place one box's borrower name is stored: its current loan plus each
// lend/return line in the Chronik — also for a game since deleted, whose lines
// stay in the feed.
function loanHolders(round, gid) {
  // Chronik first, so the joined names read in the order the box travelled.
  const holders = (round.activities || []).filter((a) => LOAN_ACTIVITIES.has(a.type) && a.gameId === gid);
  const game = round.games.find((g) => g.id === gid);
  if (game && game.loan) holders.push(game.loan);
  return holders;
}

const joinNames = (holders) => [...new Set(holders.map((h) => String(h.to || '')).filter(Boolean))].join(', ');

function loanRows(round) {
  const ids = [];
  for (const g of round.games) if (g.loan) ids.push(g.id);
  for (const a of round.activities || []) {
    if (LOAN_ACTIVITIES.has(a.type) && a.gameId && !ids.includes(a.gameId)) ids.push(a.gameId);
  }
  return ids.map((gid) => ({ id: gid, to: joinNames(loanHolders(round, gid)) }));
}

// The copies of a game title / member name outside its own row (#1825): the
// Chronik lines that quote it and the friend-feed rows that announce it. A
// takedown that leaves those on screen took nothing down. See
// redactCopyRules (lib/redact-copies.js) for how a copy is recognised — shared
// with the Postgres backend so the two cannot match differently.
function redactCopies(round, kind, targetId, previous, replacement) {
  for (const a of round.activities || []) {
    const f = activityCopyField(kind, a, targetId, previous);
    if (f) a[f] = replacement;
  }
  if (kind !== 'game' || !previous) return;
  const uids = roundAccountIds(tenantOf(round), round.id);
  for (const e of data.feedEvents) {
    if (uids.has(e.uid) && isFeedTitleCopy(e, previous)) e.title = replacement;
  }
}

// Every account that can act on this round, so could have emitted a feed row
// about it: the owning tenant's accounts plus the round's grantees.
function roundAccountIds(tenant, rid) {
  const ids = new Set(data.users.filter((u) => tenant && (u.tenantId || null) === tenant).map((u) => u.id));
  for (const g of data.roundGrants) if (g.roundId === rid) ids.add(g.userId);
  return ids;
}

// Overwrite one user-authored text field with `replacement`, returning what was
// there (for the log entry) or null when the target does not exist.
//
// A tag is redacted by NAME only — its id survives, so `game.tagIds` keeps
// pointing at it and no game silently loses a tag as a side effect of a
// moderation action. Same reasoning for every other kind: this blanks text, it
// never deletes a row (deletion is erasure, #273, and must stay a separate act).
async function redactText({ kind, roundId, id: targetId }, replacement) {
  if (kind === 'feedback') {
    const entry = data.feedback.find((f) => f.id === targetId);
    if (!entry) return null;
    const previous = entry.message;
    entry.message = replacement;
    saveData();
    return {
      kind, tenantId: (entry.context || {}).tenantId || null, roundId: null, id: targetId, previous,
    };
  }

  const round = data.rounds.find((r) => r.id === roundId);
  if (!round) return null;

  let holder = null;
  let field = null;
  if (kind === 'round') { holder = round; field = 'name'; }
  else if (kind === 'game') { holder = round.games.find((g) => g.id === targetId); field = 'title'; }
  else if (kind === 'member') { holder = round.members.find((m) => m.id === targetId); field = 'name'; }
  else if (kind === 'tag') { holder = (round.tags || []).find((tg) => tg.id === targetId); field = 'name'; }
  // Like a tag: the filter survives with its seats and tags, only its name is blanked.
  else if (kind === 'filter') { holder = (round.savedFilters || []).find((f) => f.id === targetId); field = 'name'; }
  else if (kind === 'expansion') {
    // Scanned across the shelf rather than looked up under a game id, because
    // the caller names only { roundId, id } — see roundContent. Like a tag, the
    // row survives and only its text is blanked, so the game keeps the
    // expansion (and therefore its widened player range).
    for (const g of round.games) {
      const hit = (g.expansions || []).find((e) => e.id === targetId);
      if (hit) { holder = hit; field = 'title'; break; }
    }
  }
  else if (kind === 'scoreCategory') {
    // Across the shelf like an expansion. The category keeps its id, so a
    // session's stored scoreParts still resolve to it; only the name goes.
    for (const g of round.games) {
      const hit = scoreCategoryList(g).find((c) => c.id === targetId);
      if (hit) { holder = hit; field = 'name'; break; }
    }
  } else if (kind === 'loan') {
    // Every copy at once — see loanHolders. The loan itself stays, so a lent
    // box is still out of the draw.
    const holders = loanHolders(round, targetId);
    if (!holders.length) return null;
    const previous = joinNames(holders);
    for (const h of holders) h.to = replacement;
    saveData();
    return { kind, tenantId: tenantOf(round), roundId: round.id, id: targetId, previous };
  }
  if (!holder) return null;

  const previous = holder[field];
  holder[field] = replacement;
  if (kind === 'game' || kind === 'member') redactCopies(round, kind, targetId, previous, replacement);
  saveData();
  return {
    kind, tenantId: tenantOf(round), roundId: round.id, id: kind === 'round' ? round.id : targetId, previous,
  };
}

/* --------------------------- Erasure & export (#273) ------------------------ */
/*
 * Art. 17 (erasure) and Art. 15/20 (access/portability), operator-side. Global
 * like the rest of this section: the operator names an ACCOUNT, and the account
 * is what carries the tenant id — so these take a uid/tenant rather than riding
 * on req.repo.
 */

// Everything held for one tenant, for an access request. Unlike a snapshot this
// DOES include the activity feed: "everything you hold about me" has to mean
// everything, and the feed is held data (snapshots strip it only because it is
// unbounded and no view needs it — issue #197). tenantId is still stripped: it
// is our scoping metadata, not the subject's data.
async function exportTenant(tenant) {
  if (!tenant) return { tenantId: null, rounds: [] };
  const rounds = data.rounds
    .filter((r) => tenantOf(r) === tenant)
    .map((r) => {
      const copy = clone(r);
      delete copy.tenantId;
      return copy;
    });
  return { tenantId: tenant, rounds };
}

// The account's rows in the five GLOBAL stores (grants, invitations, inbox,
// friendships, feed events), for the same Art. 15/20 export. This is the READ
// mirror of eraseAccount's global-store cleanup below: what erasure deletes as the
// account's personal data, export must hand back. The two enumerations MUST stay
// identical — the contract suite pins the symmetry, so the next store added to one
// fails loudly if it's missed in the other. `tenant` is the account's tenant, used
// only for the owner-side rows (grants/invitations that sit on the account's own
// rounds), exactly as erasure uses it.
async function exportAccountData(uid, tenant = null) {
  const t = tenant || null;
  return {
    grants: data.roundGrants
      .filter((g) => g.userId === uid || (t && g.ownerTenantId === t))
      .map((g) => clone(g)),
    invitations: data.invitations
      .filter((v) => v.inviteeUserId === uid || v.inviterUserId === uid || (t && v.ownerTenantId === t))
      .map((v) => clone(v)),
    inbox: data.inbox
      .filter((it) => it.userId === uid)
      .map((it) => clone(it)),
    friendships: data.friendships
      .filter((f) => f.requesterUserId === uid || f.addresseeUserId === uid)
      .map((f) => clone(f)),
    feedEvents: data.feedEvents
      .filter((e) => e.uid === uid)
      .map((e) => clone(e)),
    // #680: what the account watches and at what price — its own data.
    priceWatches: data.priceWatches
      .filter((w) => w.userId === uid)
      .map((w) => clone(w)),
    // #743: the account's quiz answers and scores — its own data.
    quizSubmissions: data.quizSubmissions
      .filter((q) => q.userId === uid)
      .map((q) => clone(q)),
    // #1781: every chat message the account wrote, in any round (the same set
    // erasure deletes), and its read markers.
    roundMessages: (data.roundMessages || [])
      .filter((m) => m.authorUserId === uid)
      .map((m) => ({ ...messageOut(m), roundId: m.roundId })),
    roundMessageReads: (data.roundMessageReads || [])
      .filter((r) => r.userId === uid)
      .map((r) => ({ roundId: r.roundId, lastSeq: r.lastSeq }))
      .sort((a, b) => (a.roundId < b.roundId ? -1 : a.roundId > b.roundId ? 1 : 0)),
    // #1783: the direct messages the account wrote, and its read markers.
    ...directMessages.exportDirectMessagesOf(uid),
    // #1785: the account's push devices (service origin only) and its mutes.
    ...pushStore.exportPushOf(uid),
    // #1898: the AI apps the account has connected.
    ...oauthStore.exportOauthOf(uid),
  };
}

// Erase an account AND its tenant's round data, returning the freed
// '/uploads/<key>' paths so the ROUTE can delete the stored objects — the same
// clear-the-reference-then-delete-the-bytes ordering takedownImage uses, so a
// failure to delete bytes can never leave a row pointing at a missing object.
//
// Returns null when the account is unknown, the marker 'tenant_shared' when
// another account still lives on the same tenant (see below), else
// { tenantId, rounds, images }.
async function eraseAccount(uid) {
  // Held as an INDEX, not just the object: the removal below must never be
  // splice(findIndex(...), 1) — a -1 there silently deletes the LAST user
  // instead, i.e. erases the wrong person. Unreachable given the guard, but not
  // a shape to leave lying around in erasure code.
  const idx = data.users.findIndex((u) => u.id === uid);
  if (idx === -1) return null;
  const user = data.users[idx];
  const tenant = user.tenantId || null;

  // Erasure cascades the whole TENANT, so it must not run while a second
  // account still lives there — that round data is partly theirs, and erasing
  // it would be an unrequested deletion of a third party's data. Unreachable
  // today (registration mints a personal tenant per user, and round sharing
  // shipped in #207 as per-round grants, not shared tenants), but this is the
  // failure mode you cannot undo afterwards.
  if (tenant && data.users.some((u) => u.id !== uid && (u.tenantId || null) === tenant)) {
    return 'tenant_shared';
  }

  // A cover path can be referenced by several games at once: createRound's
  // importFromRoundId copies the path rather than the file. Deduped so the route
  // deletes each object once. Import is same-tenant only, so no path collected
  // here can still be referenced by a surviving tenant.
  const images = new Set();
  // Collected HERE, while the row is still in hand — after the splice below the
  // path is unreachable and the object would be billable forever
  // (.claude/rules/deletion-paths-must-free-cover-objects.md, #841).
  if (user.avatar) images.add(user.avatar);
  let rounds = 0;
  const goneRoundIds = new Set();
  if (tenant) {
    for (let i = data.rounds.length - 1; i >= 0; i -= 1) {
      const round = data.rounds[i];
      if (tenantOf(round) !== tenant) continue;
      for (const game of round.games) if (game.image) images.add(game.image);
      for (const s of round.sessions) if (s.photo) images.add(s.photo); // #1774
      goneRoundIds.add(round.id);
      data.rounds.splice(i, 1);
      rounds += 1;
    }
  }
  // #1781: the threads of the erased rounds, every message the account wrote in
  // ANYONE's round (operator decision: deleted, not anonymised), and every read
  // marker that is the account's or sits on an erased round.
  dropChatRows((m) => goneRoundIds.has(m.roundId) || m.authorUserId === uid);
  dropReadRows((r) => goneRoundIds.has(r.roundId) || r.userId === uid);

  // #207: erase the account's sharing rows too (global stores) — the grants it
  // held (as grantee) or that sat on its now-deleted rounds (as owner), the
  // invitations it sent or received, and its inbox items. Otherwise these outlive
  // the erasure carrying the account id + usernames/round names (Art. 17).
  for (let i = data.roundGrants.length - 1; i >= 0; i -= 1) {
    const g = data.roundGrants[i];
    if (g.userId === uid || (tenant && g.ownerTenantId === tenant)) data.roundGrants.splice(i, 1);
  }
  for (let i = data.invitations.length - 1; i >= 0; i -= 1) {
    const v = data.invitations[i];
    if (v.inviteeUserId === uid || v.inviterUserId === uid || (tenant && v.ownerTenantId === tenant)) {
      data.invitations.splice(i, 1);
    }
  }
  // #680: the account's price watches — personal data, gone with the account,
  // before the inbox: the daily job writes inbox items for them.
  for (let i = data.priceWatches.length - 1; i >= 0; i -= 1) {
    if (data.priceWatches[i].userId === uid) data.priceWatches.splice(i, 1);
  }
  // #743: the account's quiz answers, before the inbox: the round job writes a
  // quiz item to everyone who has played, so the account leaves that list first.
  for (let i = data.quizSubmissions.length - 1; i >= 0; i -= 1) {
    if (data.quizSubmissions[i].userId === uid) data.quizSubmissions.splice(i, 1);
  }
  for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
    if (data.inbox[i].userId === uid) data.inbox.splice(i, 1);
  }
  // #325: the account's friendships (as requester or addressee) and its feed
  // events — global stores that would otherwise outlive the erasure carrying the
  // account id and usernames/game titles.
  for (let i = data.friendships.length - 1; i >= 0; i -= 1) {
    const f = data.friendships[i];
    if (f.requesterUserId === uid || f.addresseeUserId === uid) data.friendships.splice(i, 1);
  }
  for (let i = data.feedEvents.length - 1; i >= 0; i -= 1) {
    if (data.feedEvents[i].uid === uid) data.feedEvents.splice(i, 1);
  }
  // #1783: every direct conversation the account is part of, both sides'
  // messages (operator decision), and every read marker touching it.
  directMessages.eraseDirectMessagesOf(uid);
  // #1785: every push device and mute of the account.
  pushStore.erasePushOf(uid);
  // #1898: every connected app, with its codes and tokens.
  oauthStore.eraseOauthOf(uid);
  // #652: the tenant's vote links. Deliberately absent from exportAccountData
  // above, unlike every store in this block — a link row holds no personal data
  // (a random token plus the account's own three ids, which the round export
  // already returns), and it is a LIVE capability: writing one into a data export
  // the account downloads and may forward would hand the reader a working ballot.
  if (tenant) {
    for (let i = data.sessionVoteLinks.length - 1; i >= 0; i -= 1) {
      if (data.sessionVoteLinks[i].tenantId === tenant) data.sessionVoteLinks.splice(i, 1);
    }
    // #1515: the tenant's round invite links — a live capability as well, so
    // likewise absent from exportAccountData.
    for (let i = data.roundInviteLinks.length - 1; i >= 0; i -= 1) {
      if (data.roundInviteLinks[i].ownerTenantId === tenant) data.roundInviteLinks.splice(i, 1);
    }
  }

  data.users.splice(idx, 1);
  saveData();
  return { tenantId: tenant, rounds, images: [...images] };
}

/* ------------------------------ Admin passkeys ------------------------------ */
/*
 * The operator panel's passkey second factor (#1670). Global and un-scoped like
 * `moderationLog`: the operator is not an account and has no tenant, so these
 * are absent from TENANT_METHODS and only lib/routes/admin/ reaches them.
 * Keyed by the credential id, which WebAuthn makes globally unique.
 */
async function listAdminPasskeys() {
  return data.adminPasskeys.map(clone);
}

// null when the credential id is already enrolled — the route maps it to a 409.
async function addAdminPasskey(entry) {
  if (data.adminPasskeys.some((p) => p.credentialId === entry.credentialId)) return null;
  const row = clone(entry);
  data.adminPasskeys.push(row);
  saveData();
  return clone(row);
}

// Only the two fields a successful login advances; anything else in `patch` is
// ignored, so a caller cannot rewrite a stored public key through it.
async function updateAdminPasskey(credentialId, { counter, lastUsedAt }) {
  const row = data.adminPasskeys.find((p) => p.credentialId === credentialId);
  if (!row) return null;
  row.counter = counter;
  row.lastUsedAt = lastUsedAt;
  saveData();
  return clone(row);
}

async function removeAdminPasskey(credentialId) {
  const idx = data.adminPasskeys.findIndex((p) => p.credentialId === credentialId);
  if (idx === -1) return false;
  data.adminPasskeys.splice(idx, 1);
  saveData();
  return true;
}

/* ------------------------------ Admin sessions ------------------------------ */
/*
 * The operator's `aid` sessions (lib/admin.js), global like the passkeys.
 * Keyed by the SHA-256 of the cookie value — the value itself is never stored.
 * `credentialId` is the passkey that opened the session, so removing that key
 * can end it. Expired rows are swept on every create: there is one operator, so
 * the table holds a handful of rows and needs no scheduler job.
 */
async function createAdminSession(entry) {
  const now = new Date().toISOString();
  for (let i = data.adminSessions.length - 1; i >= 0; i -= 1) {
    if (data.adminSessions[i].expiresAt <= now) data.adminSessions.splice(i, 1);
  }
  const row = clone(entry);
  data.adminSessions.push(row);
  saveData();
  return clone(row);
}

async function getAdminSession(idHash) {
  const row = data.adminSessions.find((s) => s.idHash === idHash);
  return row ? clone(row) : null;
}

async function deleteAdminSession(idHash) {
  const idx = data.adminSessions.findIndex((s) => s.idHash === idHash);
  if (idx === -1) return false;
  data.adminSessions.splice(idx, 1);
  saveData();
  return true;
}

// Returns how many were ended.
async function deleteAdminSessionsForPasskey(credentialId) {
  const before = data.adminSessions.length;
  for (let i = before - 1; i >= 0; i -= 1) {
    if (data.adminSessions[i].credentialId === credentialId) data.adminSessions.splice(i, 1);
  }
  const removed = before - data.adminSessions.length;
  if (removed) saveData();
  return removed;
}

// Append one operator action to the audit record. `entry` is route-built
// ({ action, target, reason, at, ... }); the id is minted here.
async function logModeration(entry) {
  const row = { id: id(), ...entry };
  data.moderationLog.push(row);
  saveData();
  return clone(row);
}

/* The 3-year retention purge (#311). Deletes moderation-log entries whose action
   date lies before `beforeIso`, EXCEPT the ERASURE_ACTIONS records: those are
   the Art. 17(3)(b)/(e) Löschnachweise, are e-mail-free by design, and are kept
   permanently. Returns how many were deleted.

   Mutates `data.moderationLog` in place, never reassigns it
   (.claude/rules/data-access-layer.md).

   An entry with NO `at` is kept, not deleted — the opposite of the vote-link
   sweep's fail-closed reading, and deliberately so: there the field authorizes a
   write, so a malformed row must lose its power; here it is a retention record,
   and deleting something because its date is unreadable destroys evidence the
   operator may owe an authority. A malformed row is a thing to notice, not to
   silently drop. */
async function purgeModerationLog(beforeIso) {
  let removed = 0;
  for (let i = data.moderationLog.length - 1; i >= 0; i -= 1) {
    const e = data.moderationLog[i];
    if (ERASURE_ACTIONS.includes(e.action)) continue;
    if (!e.at) continue;
    if (e.at < beforeIso) { data.moderationLog.splice(i, 1); removed += 1; }
  }
  if (removed) saveData();
  return removed;
}

// Narrow the action record to what a question is actually about (#275): one
// tenant, one kind of action, a date range. `from`/`to` compare against the
// entry's ISO-8601 `at`, which sorts lexicographically in that format — the
// ROUTE widens a bare date to a full-day bound, so both backends see exact
// instants and can't disagree about what "until the 20th" includes.
//
// An absent/empty filter key means "don't filter on it", so listModeration(l, o)
// with no third argument stays exactly the pre-#275 call.
const matchesLog = (e, f) => (
  (!f.tenantId || (e.tenantId || null) === f.tenantId)
  && (!f.action || e.action === f.action)
  && (!f.from || String(e.at || '') >= f.from)
  && (!f.to || String(e.at || '') <= f.to)
);

const filteredLog = (filters) => {
  const f = filters || {};
  const any = f.tenantId || f.action || f.from || f.to;
  return any ? data.moderationLog.filter((e) => matchesLog(e, f)) : data.moderationLog;
};

// Most recent actions first. `offset` skips that many of the newest entries, so
// (limit, offset) walks backwards through history a page at a time (#288).
async function listModeration(limit = 100, offset = 0, filters) {
  return page(filteredLog(filters), limit, offset).map((e) => clone(e));
}

// Counts the SAME filtered set the list returns — the panel renders these as
// "20 von 20", so a total that ignored the filter would claim entries the
// "Mehr laden" button can never reach.
async function countModeration(filters) {
  return filteredLog(filters).length;
}

// The distinct action names present, so the panel's filter offers exactly the
// values that can match instead of a hardcoded list that drifts as actions are
// added (a redact_* kind was added by this very issue).
async function moderationActions() {
  return [...new Set(data.moderationLog.map((e) => e.action))].sort();
}

// One log entry by id (#272) — the Art. 17 statement of reasons is generated
// from the entry, so the route needs to load exactly one.
async function getModeration(eid) {
  const entry = data.moderationLog.find((e) => e.id === eid);
  return entry ? clone(entry) : null;
}

// Record on the entry that its Art. 17 statement of reasons was delivered
// (#272). Only the timestamp — the recipient address already lives on the
// entry's `email` where relevant, and the log must stay purgeable (#311).
async function markModerationStatement(eid, at) {
  const entry = data.moderationLog.find((e) => e.id === eid);
  if (!entry) return null;
  entry.statementSentAt = at;
  saveData();
  return clone(entry);
}

/* --------------------------------- Feedback --------------------------------- */
/*
 * In-app user feedback (issue #260). GLOBAL and un-scoped, exactly like `users`
 * and `moderationLog`: feedback is addressed TO the operator, who by definition
 * needs to read it across every tenant, so scoping it to one would defeat its
 * purpose. Not in TENANT_METHODS — reachable only on the module-level repo.
 */

// Append one submission. `entry` is route-built ({ message, context, createdAt });
// the id is minted here, mirroring logModeration.
async function createFeedback(entry) {
  const row = { id: id(), ...entry };
  data.feedback.push(row);
  saveData();
  return clone(row);
}

// Most recent submissions first, paged like listModeration.
async function listFeedback(limit = 100, offset = 0) {
  return page(data.feedback, limit, offset).map((f) => clone(f));
}

async function countFeedback() {
  return data.feedback.length;
}

// Delete one submission by id (issue #389). Global/un-scoped like the reads;
// the retention decision (a decided report is kept) lives in the route, not
// here — feedback carries no such duty, so this just removes the row. Returns
// the deleted row, or null when the id is unknown (mirrors the admin methods).
async function deleteFeedback(fid) {
  const i = data.feedback.findIndex((f) => f.id === fid);
  if (i === -1) return null;
  const [row] = data.feedback.splice(i, 1);
  saveData();
  return clone(row);
}

/* ------------------------------ Contact notices ----------------------------- */
/*
 * Stored contact-form submissions / DSA abuse notices (issue #272). GLOBAL and
 * un-scoped like `users`, `moderationLog` and `feedback`: a notice is addressed
 * TO the operator and usually comes from someone who is not a user at all. The
 * write is reached from lib/routes/contact.js; the read/decide side only from the
 * admin-gated lib/routes/admin/notices.js. Not in TENANT_METHODS.
 */

// Append one submission. `entry` is route-built; the id is minted here,
// mirroring createFeedback.
async function createContactNotice(entry) {
  const row = { id: id(), ...entry };
  data.contactNotices.push(row);
  saveData();
  return clone(row);
}

// Most recent submissions first, paged like listFeedback.
async function listContactNotices(limit = 100, offset = 0) {
  return page(data.contactNotices, limit, offset).map((n) => clone(n));
}

async function countContactNotices() {
  return data.contactNotices.length;
}

// Apply the route-built decision fields (status/decidedAt/decisionNote/
// decisionSentAt) to one notice. Returns the notice, or null when it is gone.
async function setContactNoticeStatus(nid, fields) {
  const notice = data.contactNotices.find((n) => n.id === nid);
  if (!notice) return null;
  Object.assign(notice, fields);
  saveData();
  return clone(notice);
}

async function getContactNotice(nid) {
  const notice = data.contactNotices.find((n) => n.id === nid);
  return notice ? clone(notice) : null;
}

// Delete one notice by id (issue #389). Whether a DECIDED notice may be deleted
// (it is 3-year Art. 17 retention evidence) is enforced by the route, which
// reads the notice's decidedAt first — this method just removes the row and
// reports found (the deleted row) vs. not-found (null).
async function deleteContactNotice(nid) {
  const i = data.contactNotices.findIndex((n) => n.id === nid);
  if (i === -1) return null;
  const [row] = data.contactNotices.splice(i, 1);
  saveData();
  return clone(row);
}

/* ---------------------------------- Inbox ---------------------------------- */
/*
 * Per-user in-app inbox (issue #207). The generic notification surface that
 * account-scoped features deliver actionable items through — round invitations
 * (#207) and friend requests (#325) are the first consumers, added in later
 * slices; this foundation ships the store with no producer yet. GLOBAL and
 * un-scoped like `users`: an item is keyed by the RECIPIENT's account id, not a
 * tenant, so it is absent from TENANT_METHODS. Unlike the operator stores
 * (feedback/moderation) it IS reached from user-facing routes (lib/routes/account.js),
 * so every method scopes to the caller's own userId — a user may only ever read,
 * mark or dismiss their OWN items; another user's id is treated as not-found.
 */

// Keep at most this many items per user; the oldest are pruned on write so a
// misbehaving producer can't grow one user's inbox without bound. Read per call
// from env (like lib/quota.js) so it is tunable without a redeploy.
const inboxCap = () => Number(process.env.MAX_INBOX_ITEMS) || 100;

// Append one item for `userId`. `item` is { type, payload }; id/read/createdAt
// are minted here. Returns the stored item (a clone).
async function addInboxItem(userId, item) {
  const row = {
    id: id(),
    userId,
    type: item.type,
    payload: item.payload || {},
    read: false,
    createdAt: new Date().toISOString(),
  };
  data.inbox.push(row);
  // Prune this user's oldest items beyond the cap (insertion order == age).
  const mine = data.inbox.filter((it) => it.userId === userId);
  const over = mine.length - inboxCap();
  for (let i = 0; i < over; i++) {
    const idx = data.inbox.indexOf(mine[i]);
    if (idx !== -1) data.inbox.splice(idx, 1);
  }
  saveData();
  return clone(row);
}

// The caller's items, newest first.
async function listInbox(userId) {
  return data.inbox.filter((it) => it.userId === userId).reverse().map((it) => clone(it));
}

// Mark one of the caller's items read. Returns the item, or null when it is
// missing or belongs to someone else (indistinguishable on purpose).
async function markInboxRead(userId, itemId) {
  const item = data.inbox.find((it) => it.id === itemId && it.userId === userId);
  if (!item) return null;
  item.read = true;
  saveData();
  return clone(item);
}

// Remove one of the caller's items. Returns the removed item, or null.
async function dismissInboxItem(userId, itemId) {
  const idx = data.inbox.findIndex((it) => it.id === itemId && it.userId === userId);
  if (idx === -1) return null;
  const [removed] = data.inbox.splice(idx, 1);
  saveData();
  return clone(removed);
}

/* ------------------------- Chat inbox items (#1784) ------------------------- */
/*
 * ONE item per (account, thread), carrying the thread key + a count and never a
 * message's text. `put` with `create` replaces the thread's item with a fresh,
 * unread one at the top of the inbox (a post); without it, it only rewrites an
 * item that is already there, in place (a read or a delete lowered the count —
 * which must not resurrect an item the user dismissed). Returns the item, or
 * null when nothing was written (no item and !create, or no such account).
 */
const CHAT_UNREAD = 'chat_unread';
const isChatItem = (it, userId, thread) => it.userId === userId && it.type === CHAT_UNREAD
  && it.payload && it.payload.thread === thread;

async function putChatInboxItem(userId, thread, payload, { create = true } = {}) {
  if (!data.users.some((u) => u.id === userId)) return null;
  const idx = data.inbox.findIndex((it) => isChatItem(it, userId, thread));
  if (!create) {
    if (idx === -1) return null;
    data.inbox[idx].payload = { ...payload, thread };
    saveData();
    return clone(data.inbox[idx]);
  }
  for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
    if (isChatItem(data.inbox[i], userId, thread)) data.inbox.splice(i, 1);
  }
  const item = { id: id(), userId, type: CHAT_UNREAD, payload: { ...payload, thread }, read: false, createdAt: new Date().toISOString() };
  data.inbox.push(item);
  const mine = data.inbox.filter((it) => it.userId === userId);
  for (let i = 0; i < mine.length - inboxCap(); i++) {
    const at = data.inbox.indexOf(mine[i]);
    if (at !== -1) data.inbox.splice(at, 1);
  }
  saveData();
  return clone(item);
}

// Drop the thread's item; returns whether there was one.
async function removeChatInboxItem(userId, thread) {
  let removed = false;
  for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
    if (isChatItem(data.inbox[i], userId, thread)) { data.inbox.splice(i, 1); removed = true; }
  }
  if (removed) saveData();
  return removed;
}

/* ---------------------------- Price watches (#680) --------------------------- */
/*
 * An account's watched games: "tell me when this BGG game costs at most X".
 * Global and keyed by ACCOUNT, like the inbox — a watch belongs to the person
 * and to a BGG id, never to a round, a wish or a tenant (decided on #680), so it
 * outlives every wish it was set from and is gone only when its owner removes it
 * or the account is erased. One per (account, BGG id).
 *
 * The daily job (lib/price-watches.js) reads due rows across all accounts,
 * CLAIMS each with a compare-and-set on `lastAttemptAt` — two processes overlap
 * on every deploy, and only the claimer may notify — and records the result plus
 * any inbox item in ONE write (`recordPriceWatchCheck`).
 */
const PRICE_DROP = 'price_drop';

async function listPriceWatches(userId) {
  return data.priceWatches.filter((w) => w.userId === userId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(clone);
}

async function getPriceWatch(userId, watchId) {
  const w = data.priceWatches.find((x) => x.id === watchId && x.userId === userId);
  return w ? clone(w) : null;
}

// 'exists' when the account already watches this BGG id — the route turns that
// into an update rather than a second row.
async function createPriceWatch(userId, fields) {
  if (data.priceWatches.some((w) => w.userId === userId && w.externalId === fields.externalId)) return 'exists';
  const row = {
    id: id(), userId, ...fields,
    armed: true, lastPrice: null, lastNotifiedPrice: null, lastNotifiedAt: null,
    lastCheckedAt: null, lastAttemptAt: null, createdAt: new Date().toISOString(),
  };
  data.priceWatches.push(row);
  saveData();
  return clone(row);
}

async function updatePriceWatch(userId, watchId, patch) {
  const w = data.priceWatches.find((x) => x.id === watchId && x.userId === userId);
  if (!w) return null;
  Object.assign(w, patch);
  saveData();
  return clone(w);
}

async function deletePriceWatch(userId, watchId) {
  const idx = data.priceWatches.findIndex((x) => x.id === watchId && x.userId === userId);
  if (idx === -1) return null;
  const [removed] = data.priceWatches.splice(idx, 1);
  // Its price message goes with it (see the Postgres twin for why).
  for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
    const it = data.inbox[i];
    if (it.userId === userId && it.type === PRICE_DROP && it.payload && it.payload.watchId === watchId) data.inbox.splice(i, 1);
  }
  saveData();
  return clone(removed);
}

// Rows the job may check now: last checked before `checkedBefore` (or never),
// and not attempted since `attemptBefore` — so a failed day retries after a
// pause rather than on every 15-minute tick.
async function listDuePriceWatches(checkedBefore, attemptBefore, limit) {
  return data.priceWatches
    .filter((w) => (!w.lastCheckedAt || w.lastCheckedAt < checkedBefore)
      && (!w.lastAttemptAt || w.lastAttemptAt < attemptBefore))
    .slice(0, limit).map(clone);
}

// Compare-and-set on lastAttemptAt: true only for the one caller that saw the
// row as it was. Trivially atomic here (one process, synchronous body); the
// Postgres twin is the one that carries the deploy-overlap guarantee.
async function claimPriceWatch(watchId, seenAttemptAt, nowIso) {
  const w = data.priceWatches.find((x) => x.id === watchId);
  if (!w || (w.lastAttemptAt || null) !== (seenAttemptAt || null)) return false;
  w.lastAttemptAt = nowIso;
  saveData();
  return true;
}

// The job's result for one watch, and — when it notifies — its inbox item, in
// one write. A watch keeps ONE price item at a time — the previous one for the
// same watch is replaced, and ending the watch removes it — so price items
// number at most the account's live watches (MAX_PRICE_WATCHES_PER_USER, 50 by
// default, against the inbox's MAX_INBOX_ITEMS of 100). Keep the first below
// the second: the inbox prunes its oldest items of ANY type.
async function recordPriceWatchCheck(watchId, patch, inboxPayload, expectThreshold) {
  const w = data.priceWatches.find((x) => x.id === watchId);
  if (!w) return null;
  // The job decided against the threshold it listed; an edit since then wins.
  if (expectThreshold != null && w.thresholdCents !== expectThreshold) return null;
  Object.assign(w, patch);
  if (inboxPayload) {
    for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
      const it = data.inbox[i];
      if (it.userId === w.userId && it.type === PRICE_DROP && it.payload && it.payload.watchId === w.id) data.inbox.splice(i, 1);
    }
    data.inbox.push({ id: id(), userId: w.userId, type: PRICE_DROP, payload: inboxPayload, read: false, createdAt: new Date().toISOString() });
    const mine = data.inbox.filter((it) => it.userId === w.userId);
    for (let i = 0; i < mine.length - inboxCap(); i++) {
      const idx = data.inbox.indexOf(mine[i]);
      if (idx !== -1) data.inbox.splice(idx, 1);
    }
  }
  saveData();
  return clone(w);
}

/*
 * The weekly quiz (#743). Global: a ROUND is one week's questions, built from
 * public BGG facts (lib/quiz-generate.js) and keyed by its ISO week; a
 * SUBMISSION is one account's answers to one round, keyed by (week, account).
 *
 * Answers arrive ONE AT A TIME and each is final the moment it is recorded —
 * the route reveals right/wrong in its reply, so an answer that could still
 * change would be an answer key. `recordQuizAnswer` therefore refuses a second
 * answer to the same question ('answered') inside the same write that records
 * the first.
 */
const QUIZ_ROUND = 'quiz_round';

async function getQuizRound(week) {
  const r = data.quizRounds.find((x) => x.week === week);
  return r ? clone(r) : null;
}

// Newest first — the generator's cooldown reads the last few rounds' games.
async function listQuizRounds(limit) {
  return data.quizRounds.slice().sort((a, b) => (a.week < b.week ? 1 : -1)).slice(0, limit).map(clone);
}

// 'exists' when the week already has its round: the caller re-reads it, so two
// processes generating the same week end up serving one round.
async function createQuizRound(round) {
  if (data.quizRounds.some((x) => x.week === round.week)) return 'exists';
  const row = { ...round, announcedAt: null };
  data.quizRounds.push(row);
  saveData();
  return clone(row);
}

// Compare-and-set on announcedAt: true for exactly one caller per round, which
// is the one that writes the inbox items.
async function claimQuizAnnouncement(week, nowIso) {
  const r = data.quizRounds.find((x) => x.week === week);
  if (!r || r.announcedAt) return false;
  r.announcedAt = nowIso;
  saveData();
  return true;
}

async function getQuizSubmission(userId, week) {
  const s = data.quizSubmissions.find((x) => x.userId === userId && x.week === week);
  return s ? clone(s) : null;
}

async function listQuizSubmissions(week, userIds) {
  const wanted = new Set(userIds);
  return data.quizSubmissions.filter((x) => x.week === week && wanted.has(x.userId)).map(clone);
}

async function recordQuizAnswer(userId, week, index, total, answer) {
  let s = data.quizSubmissions.find((x) => x.userId === userId && x.week === week);
  if (s && s.answers[index]) return 'answered';
  const now = new Date().toISOString();
  if (!s) {
    s = { id: id(), userId, week, answers: Array(total).fill(null), score: 0, createdAt: now };
    data.quizSubmissions.push(s);
  }
  s.answers[index] = { choice: answer.choice, correct: !!answer.correct, at: now };
  s.score = s.answers.filter((a) => a && a.correct).length;
  s.updatedAt = now;
  saveData();
  return clone(s);
}

// Every account that played a round BEFORE `week` — the audience of a new
// round's inbox item. Bounded by the retention purge, which drops old rounds.
async function listQuizPlayers(beforeWeek) {
  return [...new Set(data.quizSubmissions.filter((x) => x.week < beforeWeek).map((x) => x.userId))];
}

// A new round's inbox item, REPLACING the account's previous one: at most one
// quiz item per account, so a player who skips weeks does not collect a stack.
// Null for an account that no longer exists — the fan-out reads its list once,
// and an account erased since must not get a row nothing would clean up.
async function putQuizRoundItem(userId, payload) {
  if (!data.users.some((u) => u.id === userId)) return null;
  for (let i = data.inbox.length - 1; i >= 0; i -= 1) {
    const it = data.inbox[i];
    if (it.userId === userId && it.type === QUIZ_ROUND) data.inbox.splice(i, 1);
  }
  const item = { id: id(), userId, type: QUIZ_ROUND, payload, read: false, createdAt: new Date().toISOString() };
  data.inbox.push(item);
  const mine = data.inbox.filter((it) => it.userId === userId);
  for (let i = 0; i < mine.length - inboxCap(); i++) {
    const idx = data.inbox.indexOf(mine[i]);
    if (idx !== -1) data.inbox.splice(idx, 1);
  }
  saveData();
  return clone(item);
}

// One week's answers, WITHOUT who gave them — all the public statistics need,
// so the account ids never leave the repo for that read.
async function listQuizWeekAnswers(week) {
  return data.quizSubmissions.filter((x) => x.week === week).map((x) => clone(x.answers));
}

// A closed week's anonymous totals, stored on the round so they outlive the
// answers they were counted from (the archive keeps rounds a year, answers
// eight weeks). Written once: a round that already has its totals keeps them.
async function setQuizRoundStats(week, stats) {
  const r = data.quizRounds.find((x) => x.week === week);
  if (!r || r.stats) return false;
  r.stats = stats;
  saveData();
  return true;
}

// The retention sweep, two horizons: ROUNDS (public facts plus anonymous
// totals) before `roundsBefore`, SUBMISSIONS (personal data) before
// `submissionsBefore`. Week keys are zero-padded (`2026-W05`), so they compare
// as strings.
async function purgeQuizBefore({ roundsBefore, submissionsBefore }) {
  const rounds = data.quizRounds.length;
  const submissions = data.quizSubmissions.length;
  for (let i = data.quizRounds.length - 1; i >= 0; i -= 1) if (data.quizRounds[i].week < roundsBefore) data.quizRounds.splice(i, 1);
  for (let i = data.quizSubmissions.length - 1; i >= 0; i -= 1) if (data.quizSubmissions[i].week < submissionsBefore) data.quizSubmissions.splice(i, 1);
  const removed = { rounds: rounds - data.quizRounds.length, submissions: submissions - data.quizSubmissions.length };
  if (removed.rounds || removed.submissions) saveData();
  return removed;
}

/* Joining a round as a grantee (#1604): the ONE write behind accepting an
 * invitation (#207) and joining through an invite link (#1515). Everything a
 * join changes happens here or not at all — the claim (the invitation leaves
 * `pending`, or a single-seat link is consumed), the seat (an unclaimed one
 * taken over, or a fresh one created under the member quota), and the grant.
 * Done as separate writes, a failure or a concurrent request between them left
 * a consumed invitation without a seat, or a grant pointing at a seat that was
 * deleted or claimed in between.
 *
 * Returns { memberId, grant } — or a marker the route maps to its own answer:
 *   'round_gone' · 'claim_lost' (the invitation is no longer pending / the link
 *   is gone) · 'already_member' · 'seat_unavailable' · 'quota_members'.
 * `memberLimit` is the member quota for a FRESH seat (null = not enforced);
 * counted inside the same critical section as the insert.
 */
async function joinRound(tenant, rid, { userId, memberId = null, memberName, role = 'editor', claim = null, memberLimit = null }) {
  const round = live(tenant, rid);
  if (!round) return 'round_gone';
  // Every check before any write: this body is synchronous, so checks and
  // writes cannot interleave with another request.
  let invitation = null;
  let linkIdx = -1;
  if (claim && claim.invitation) {
    invitation = data.invitations.find((i) => i.id === claim.invitation);
    if (!invitation || invitation.status !== 'pending') return 'claim_lost';
  }
  if (claim && claim.link) {
    linkIdx = data.roundInviteLinks.findIndex((l) => l.id === claim.link);
    if (linkIdx === -1) return 'claim_lost';
    // A fresh-seat link is reusable: checked, never consumed.
    if (claim.consume === false) linkIdx = -1;
  }
  if (round.members.some((m) => m.userId === userId) || data.roundGrants.some((g) => sameGrant(g, rid, userId))) {
    return 'already_member';
  }
  let seat = null;
  if (memberId) {
    seat = round.members.find((m) => m.id === memberId);
    if (!seat || seat.userId || seat.retired) return 'seat_unavailable';
  } else if (memberLimit != null && round.members.length >= memberLimit) {
    return 'quota_members';
  }

  if (invitation) Object.assign(invitation, { status: 'accepted', resolvedAt: new Date().toISOString() });
  if (linkIdx !== -1) data.roundInviteLinks.splice(linkIdx, 1);
  if (seat) {
    seat.userId = userId;
  } else {
    seat = { id: id(), name: memberName, userId };
    round.members.push(seat);
    // No actor, as for every join: see createMember.
    addActivity(round, 'member_added', { name: seat.name });
  }
  const grant = { id: id(), roundId: rid, ownerTenantId: tenant, userId, memberId: seat.id, role, createdAt: new Date().toISOString() };
  data.roundGrants.push(grant);
  saveData();
  return { memberId: seat.id, grant: clone(grant) };
}

/* ------------------------------- Round grants ------------------------------ */
/*
 * Per-round access grants (issue #207) — the data model for round sharing. A
 * grant records that account `userId` may act on round `roundId`, which is owned
 * by tenant `ownerTenantId`, holding the member seat `memberId`, with `role`.
 *
 * GLOBAL and un-scoped, like `users` and unlike everything round-scoped: a grant
 * is inherently CROSS-tenant (it points a grantee at a round in someone else's
 * tenant), so it cannot live under the tenant facade — it is absent from
 * TENANT_METHODS. The resolver that turns a grant into access (a later slice of
 * #207) reads `listGrantsForUser`; this slice ships only the store, so nothing
 * creates a grant yet (invitation accept, #207, will).
 *
 * Uniqueness: one grant per (roundId, userId). A duplicate is reported as the
 * marker 'grant_exists' rather than a second row.
 */

// The user↔round pair a grant is keyed on (mirrors the Postgres unique index).
const sameGrant = (g, roundId, userId) => g.roundId === roundId && g.userId === userId;

async function createGrant({ roundId, ownerTenantId, userId, memberId = null, role = 'editor' }) {
  if (data.roundGrants.some((g) => sameGrant(g, roundId, userId))) return 'grant_exists';
  const grant = { id: id(), roundId, ownerTenantId, userId, memberId, role, createdAt: new Date().toISOString() };
  data.roundGrants.push(grant);
  saveData();
  return clone(grant);
}

// Every grant a user holds — the resolver's read. Insertion order (stable).
async function listGrantsForUser(userId) {
  return data.roundGrants.filter((g) => g.userId === userId).map((g) => clone(g));
}

// Every grant on a round — for "who has access" and revocation on delete.
async function listGrantsForRound(roundId) {
  return data.roundGrants.filter((g) => g.roundId === roundId).map((g) => clone(g));
}

// Change a grant's role (#137). Returns the updated grant, or null if there was
// none. The role VALUE is validated at the route against the shared ladder
// (public/js/round-roles.js) — the store takes whatever it is handed, exactly
// like every other field here.
async function updateGrantRole(roundId, userId, role) {
  const grant = data.roundGrants.find((g) => sameGrant(g, roundId, userId));
  if (!grant) return null;
  grant.role = role;
  saveData();
  return clone(grant);
}

// Revoke one grant. Returns the removed grant, or null if there was none.
async function deleteGrant(roundId, userId) {
  const idx = data.roundGrants.findIndex((g) => sameGrant(g, roundId, userId));
  if (idx === -1) return null;
  const [removed] = data.roundGrants.splice(idx, 1);
  saveData();
  return clone(removed);
}

/* ---------------------------- Session vote links --------------------------- */
/*
 * Vote links (issue #652) — the capability behind the public /vote/:token screen.
 *
 * One row per shared per-device session. The token IS the primary key: it is the
 * only thing its holder has, and resolving it is what produces the tenant, the
 * round and the session to act on.
 *
 * GLOBAL and un-scoped like `round_grants`, for a sharper version of the same
 * reason: the caller is not authenticated at all, so there is no tenant to scope
 * the lookup BY — a tenant-scoped find could never be reached. Absent from
 * TENANT_METHODS, so an ordinary request handler holding only `req.repo` cannot
 * reach it.
 *
 * At most one live link per session: minting twice returns the row that already
 * exists, so a second tap on „Link teilen" hands out the same URL instead of
 * silently invalidating the one already sitting in the group chat.
 *
 * Note what this row deliberately does NOT decide: whether the link still works.
 * That is answered by reading the session it points at (open, per-device, not
 * cancelled), which is the one authoritative gate — see lib/routes/vote-link.js.
 * Deleting rows here is retention hygiene, not access control.
 */

// 192 bits, base64url so it survives a path segment untouched. Minted here
// rather than in the route: a token that is short or predictable is the whole
// vulnerability, so it must not be a per-caller decision.
const voteToken = () => crypto.randomBytes(24).toString('base64url');

async function createSessionVoteLink({ tenantId, roundId, sessionId }) {
  const existing = data.sessionVoteLinks.find((l) => l.roundId === roundId && l.sessionId === sessionId);
  if (existing) return clone(existing);
  const link = { id: voteToken(), tenantId, roundId, sessionId, createdAt: new Date().toISOString() };
  data.sessionVoteLinks.push(link);
  saveData();
  return clone(link);
}

// Resolve a token. The ONLY read, and it is by primary key — there is deliberately
// no "list the links of a round", because nothing needs one and a listing is how a
// capability leaks into a screen that shows more than its holder should see.
async function findSessionVoteLink(token) {
  const link = data.sessionVoteLinks.find((l) => l.id === token);
  return link ? clone(link) : null;
}

// The TTL sweep (#652): drop every link minted before `beforeIso`. Returns how
// many went, so the scheduler can log a count rather than a silence.
//
// Needed because the five event-driven deletions all key off something HAPPENING
// — a session abandoned without ever being closed reaches none of them, and its
// link would otherwise stay valid forever. See lib/vote-link.js.
async function deleteExpiredSessionVoteLinks(beforeIso) {
  let removed = 0;
  for (let i = data.sessionVoteLinks.length - 1; i >= 0; i -= 1) {
    const link = data.sessionVoteLinks[i];
    // A row with no createdAt is malformed and counts as expired, matching the
    // gate's own fail-closed reading in isVoteLinkExpired().
    if (!link.createdAt || link.createdAt < beforeIso) {
      data.sessionVoteLinks.splice(i, 1);
      removed += 1;
    }
  }
  if (removed) saveData();
  return removed;
}

// Drop one session's link. Returns the removed row, or null if there was none.
async function deleteSessionVoteLink(roundId, sessionId) {
  const idx = data.sessionVoteLinks.findIndex((l) => l.roundId === roundId && l.sessionId === sessionId);
  if (idx === -1) return null;
  const [removed] = data.sessionVoteLinks.splice(idx, 1);
  saveData();
  return clone(removed);
}

/* ------------------------ Round invite links (#1515) ------------------------ */
/*
 * The capability behind /join/<token>: a logged-in account that opens it may
 * join the round as an editor. Global like the vote links and the grants they
 * produce (a link points a stranger at another tenant's round), and resolved by
 * token only. The join route re-reads the round and the seat on every request,
 * so a stale row is inert — deleting rows here is hygiene, not access control
 * (.claude/rules/capability-links-gate-on-the-target.md).
 *
 * One link per SLOT: the round's fresh-seat link (`memberId: null`) and one per
 * unclaimed seat. Minting for a slot that already has one REPLACES it — the
 * owner's "new link" is also how a leaked one is retired.
 */
async function createRoundInviteLink({ roundId, ownerTenantId, memberId = null }) {
  const slot = memberId || null;
  for (let i = data.roundInviteLinks.length - 1; i >= 0; i -= 1) {
    const l = data.roundInviteLinks[i];
    if (l.roundId === roundId && (l.memberId || null) === slot) data.roundInviteLinks.splice(i, 1);
  }
  const link = { id: voteToken(), roundId, ownerTenantId, memberId: slot, createdAt: new Date().toISOString() };
  data.roundInviteLinks.push(link);
  saveData();
  return clone(link);
}

async function findRoundInviteLink(token) {
  const link = data.roundInviteLinks.find((l) => l.id === token);
  return link ? clone(link) : null;
}

// The owner's list. Unlike the vote links this listing exists on purpose: the
// owner must be able to copy a link again and revoke it, and only the owner can
// reach it (lib/routes/invite-links.js).
async function listRoundInviteLinks(roundId) {
  return data.roundInviteLinks.filter((l) => l.roundId === roundId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(clone);
}

// Revoke, or consume a single-seat link. Returns the removed row, or null if it
// was already gone — the join route claims a seat link with this FIRST, so two
// people racing for one seat cannot both get it.
async function deleteRoundInviteLink(token) {
  const idx = data.roundInviteLinks.findIndex((l) => l.id === token);
  if (idx === -1) return null;
  const [removed] = data.roundInviteLinks.splice(idx, 1);
  saveData();
  return clone(removed);
}

// The TTL sweep (lib/invite-link.js). A row without createdAt counts as expired,
// matching the gate's fail-closed reading.
async function deleteExpiredRoundInviteLinks(beforeIso) {
  let removed = 0;
  for (let i = data.roundInviteLinks.length - 1; i >= 0; i -= 1) {
    const link = data.roundInviteLinks[i];
    if (!link.createdAt || link.createdAt < beforeIso) {
      data.roundInviteLinks.splice(i, 1);
      removed += 1;
    }
  }
  if (removed) saveData();
  return removed;
}

/* --------------------------- The BGG game corpus ---------------------------- */
/*
 * The licensed BoardGameGeek corpus (issue #681) — the candidate pool a
 * recommender scores against. GLOBAL and un-scoped, absent from TENANT_METHODS,
 * for the reason `last_prices` below is: a game's rank and complexity are public
 * facts about a published product, identical for every tenant.
 *
 * It lives in its OWN FILE (lib/repo/corpus-file.js), never in data.json — see
 * that module for why that is a hard constraint rather than tidiness.
 *
 * The stored entry is the ranks-CSV columns plus two enrichment fields:
 *   { externalId, name, year, rank, rating, bayesRating, usersRated,
 *     enrichedAt, info }
 * `enrichedAt` and `info` are ALWAYS PRESENT and null until the enrichment job
 * has asked BGG about the row — absent-key parity with the Postgres backend,
 * where they are a column and a jsonb key (.claude/rules/postgres-backend.md).
 */

// Order for the enrichment queue: never-enriched rows first (an empty string
// sorts before any ISO instant), then oldest-enriched, then by rank. The
// Postgres backend spells the identical order as `enriched_at ASC NULLS FIRST,
// rank ASC` — change one and change the other, or the two backends hand the job
// a different queue and only one of them can be the tested one.
function byEnrichmentPriority(a, b) {
  const ea = a.enrichedAt || '';
  const eb = b.enrichedAt || '';
  if (ea !== eb) return ea < eb ? -1 : 1;
  return a.rank - b.rank;
}

// Replace the corpus wholesale with a freshly uploaded dump, CARRYING OVER the
// enrichment of every id that survives.
//
// That carry-over is the whole reason this is not a delete-then-insert. The
// operator re-uploads roughly monthly and the ranks barely move, so ~95 % of the
// rows are the same games; dropping their attributes would make every upload
// re-fetch the entire corpus from BGG — hours of requests, and a corpus that is
// briefly useless to the features reading it, in exchange for nothing. A row's
// rank and rating still come from the new dump, since those are what changed.
async function replaceCorpus(entries, meta) {
  const previous = new Map(corpus.entries.map((e) => [e.externalId, e]));
  corpus.entries = (entries || []).map((e) => {
    const old = previous.get(e.externalId);
    return {
      externalId: e.externalId,
      name: e.name,
      year: e.year ?? null,
      rank: e.rank,
      rating: e.rating ?? null,
      bayesRating: e.bayesRating ?? null,
      usersRated: e.usersRated ?? null,
      enrichedAt: old ? old.enrichedAt : null,
      info: old ? clone(old.info) : null,
    };
  });
  corpus.meta = { dumpDate: meta.dumpDate ?? null, uploadedAt: meta.uploadedAt ?? null };
  saveCorpus();
  return { rows: corpus.entries.length };
}

/* -------------------- Operator scoring settings (#1786) -------------------- */
// The operator's confirmed scoring direction per BGG game: global, keyed by the
// BGG id, carrying no round, tenant or person (lib/game-scoring.js). Rounds see
// a confirmation through the facade's read overlay, never through a write here.

async function listGameScoringSettings() {
  return data.gameScoringSettings.map(clone);
}

async function getGameScoringSetting(bggId) {
  const s = data.gameScoringSettings.find((x) => x.bggId === String(bggId));
  return s ? clone(s) : null;
}

// Replace the row wholesale (an upsert). `fields` is the route's whole row, so
// a confirm after a dismissal does not keep `dismissedAtRounds`.
async function putGameScoringSetting(bggId, fields) {
  const row = { ...clone(fields), bggId: String(bggId) };
  const i = data.gameScoringSettings.findIndex((x) => x.bggId === row.bggId);
  if (i === -1) data.gameScoringSettings.push(row);
  else data.gameScoringSettings[i] = row;
  saveData();
  return clone(row);
}

async function deleteGameScoringSetting(bggId) {
  const i = data.gameScoringSettings.findIndex((x) => x.bggId === String(bggId));
  if (i === -1) return false;
  data.gameScoringSettings.splice(i, 1);
  saveData();
  return true;
}

// One row per (BGG id, round) where the round has at least one finished,
// uncancelled session with points for a game carrying that id — the queue the
// operator decides from. `low` is the round's OWN stored switch, read off the
// live tree, so a confirmation's overlay never feeds back into its own evidence.
// Demo tenants are excluded. Folded by lib/game-scoring.js foldScoringRounds.
async function gameScoringRounds() {
  const out = [];
  for (const r of data.rounds) {
    if (isDemoTenant(tenantOf(r))) continue;
    const games = new Map((r.games || []).map((g) => [g.id, g]));
    const byId = new Map();
    for (const s of r.sessions || []) {
      if (s.finished !== true || s.cancelled === true || !s.chosenGameId) continue;
      if (!s.scores || typeof s.scores !== 'object' || !Object.keys(s.scores).length) continue;
      const g = games.get(s.chosenGameId);
      const bggId = scoringBggIdOf(g);
      if (!bggId) continue;
      const e = byId.get(bggId) || { bggId, low: false, titles: new Set() };
      if (g.lowScoreWins === true) e.low = true;
      if (g.title) e.titles.add(g.title);
      byId.set(bggId, e);
    }
    for (const e of byId.values()) out.push({ bggId: e.bggId, low: e.low, titles: [...e.titles].sort() });
  }
  return out;
}

/* ---------------------- Spielwirbel-Rekorde (#1788) ----------------------- */
// Two global stores carrying no tenant or account id (lib/game-records.js): the
// record per BGG id, rewritten whole by the scheduler's recompute, and the
// review rows keyed by a round-local score key.

// Every non-demo round's scored, finished sessions on BGG-linked games, with
// the members and games they need — the recompute's whole input. The games
// are the STORED rows (no read overlay), so a confirmed direction never feeds
// back into the majority it is compared with.
async function gameRecordSources() {
  const out = [];
  for (const r of data.rounds) {
    if (isDemoTenant(tenantOf(r))) continue;
    const games = new Map((r.games || []).map((g) => [g.id, g]));
    const sessions = (r.sessions || []).filter((s) => s.finished === true && s.cancelled !== true && s.chosenGameId
      && s.scores && typeof s.scores === 'object' && Object.keys(s.scores).length
      && scoringBggIdOf(games.get(s.chosenGameId)));
    if (!sessions.length) continue;
    const used = new Set(sessions.map((s) => s.chosenGameId));
    out.push({
      id: r.id,
      members: (r.members || []).map((m) => ({ id: m.id, name: m.name })),
      games: [...used].map((gid) => clone(games.get(gid))),
      sessions: sessions.map(clone),
    });
  }
  return out;
}

async function listGameRecords() {
  return data.gameRecords.map(clone);
}

async function replaceGameRecords(rows) {
  // In place, like every other write here: `data`'s arrays are shared state.
  data.gameRecords.splice(0, data.gameRecords.length, ...(rows || []).map((r) => ({ ...clone(r), bggId: String(r.bggId) })));
  saveData();
  return data.gameRecords.length;
}

async function listScoreReviews() {
  return data.scoreReviews.map(clone);
}

const reviewDecided = (r) => !!r && (r.state === 'valid' || r.state === 'excluded');

// Upsert one review. `onlyUndecided` (the recompute) leaves a decided row
// alone, so an operator decision made while a recompute ran is never undone.
async function putScoreReview(key, fields, { onlyUndecided = false } = {}) {
  const row = { ...clone(fields), key: String(key) };
  const i = data.scoreReviews.findIndex((x) => x.key === row.key);
  if (i !== -1 && onlyUndecided && reviewDecided(data.scoreReviews[i])) return null;
  if (i === -1) data.scoreReviews.push(row);
  else data.scoreReviews[i] = row;
  saveData();
  return clone(row);
}

async function deleteScoreReviews(keys, { onlyUndecided = false } = {}) {
  const drop = new Set((keys || []).map(String));
  const before = data.scoreReviews.length;
  const keep = data.scoreReviews.filter((r) => !drop.has(r.key) || (onlyUndecided && reviewDecided(r)));
  data.scoreReviews.splice(0, data.scoreReviews.length, ...keep);
  const n = before - data.scoreReviews.length;
  if (n) saveData();
  return n;
}

/* ------------------ Operator scoring categories (#1787) ------------------ */
// The sibling of the direction settings above: the operator's confirmed base
// category set per BGG game, global and carrying no round, tenant or person.
// Rounds see it through the facade's read overlay (lib/game-categories.js).

async function listGameCategorySettings() {
  return data.gameCategorySettings.map(clone);
}

async function getGameCategorySetting(bggId) {
  const s = data.gameCategorySettings.find((x) => x.bggId === String(bggId));
  return s ? clone(s) : null;
}

// Wholesale replace, like putGameScoringSetting.
async function putGameCategorySetting(bggId, fields) {
  const row = { ...clone(fields), bggId: String(bggId) };
  const i = data.gameCategorySettings.findIndex((x) => x.bggId === row.bggId);
  if (i === -1) data.gameCategorySettings.push(row);
  else data.gameCategorySettings[i] = row;
  saveData();
  return clone(row);
}

async function deleteGameCategorySetting(bggId) {
  const i = data.gameCategorySettings.findIndex((x) => x.bggId === String(bggId));
  if (i === -1) return false;
  data.gameCategorySettings.splice(i, 1);
  saveData();
  return true;
}

// One row per (round, BGG id) where the round's games with that id carry at
// least one ACTIVE scoring category: `{ bggId, sets: [[name, …]], titles }`,
// read off the live tree (never the overlay, so a confirmation is not its own
// evidence). No round id leaves this function. Demo tenants are excluded; no
// session is needed — a set counts from the round that defines it (#1787).
async function gameCategoryRounds() {
  const out = [];
  for (const r of data.rounds) {
    if (isDemoTenant(tenantOf(r))) continue;
    const byId = new Map();
    for (const g of r.games || []) {
      const bggId = scoringBggIdOf(g);
      const names = activeScoreCategories(g).map((c) => c.name);
      if (!bggId || !names.length) continue;
      const e = byId.get(bggId) || { bggId, sets: [], titles: new Set() };
      e.sets.push(names);
      if (g.title) e.titles.add(g.title);
      byId.set(bggId, e);
    }
    for (const e of byId.values()) out.push({ bggId: e.bggId, sets: e.sets, titles: [...e.titles].sort() });
  }
  return out;
}

// What the admin card renders. `enriched` is a used/limit numerator, never a
// bare ceiling: an operator number that is bounded ships as used/limit, so the
// panel shows headroom rather than a figure nobody can judge.
async function corpusStats() {
  return {
    rows: corpus.entries.length,
    enriched: corpus.entries.filter((e) => e.enrichedAt).length,
    dumpDate: corpus.meta.dumpDate ?? null,
    uploadedAt: corpus.meta.uploadedAt ?? null,
  };
}

// The whole corpus, best-ranked first — the candidate pool a recommender scores
// (issue #682). Unbounded on purpose: the ceiling is BGG_CORPUS_SIZE, applied at
// ingest, so the store never holds more than the operator asked for and a
// `limit` here would silently answer a different question than "what is in the
// corpus". Callers cache it (lib/corpus-cache.js) rather than re-reading it per
// request.
async function listCorpusEntries() {
  return corpus.entries.slice().sort((a, b) => a.rank - b.rank).map(clone);
}

// The corpus rows for a set of BGG ids (#829), for the provider-info backfill —
// which asks "does the corpus already know this game?" before spending an
// upstream request on it. Only ids the corpus holds come back, so the caller
// learns coverage from the result's length rather than from a null per miss.
//
// Keyed by externalId rather than by rank, unlike every other read here: this is
// the one caller that arrives holding ids. Un-scoped like its siblings — a BGG
// game's weight is a public fact about a published product, identical for every
// tenant (lib/repo/index.js).
async function getCorpusEntries(externalIds) {
  const want = new Set((externalIds || []).map((x) => String(x)));
  if (!want.size) return [];
  return corpus.entries.filter((e) => want.has(e.externalId)).map(clone);
}

// A row enriched BEFORE covers were parsed (#779) — see lib/repo/corpus-backfill.js
// for why the window exists and why it is bounded rather than open-ended.
//
// Two conditions, and each prevents a different forever-loop:
//
//   - The KEY'S ABSENCE, never a null value. `pickImage()` answers null for a
//     game BGG has no thumbnail for, and that is a SETTLED answer; an
//     `info.imageUrl == null` test would put every thumbnail-less game back at
//     the head of the queue on every tick — the #736 asked-vs-answered failure
//     updateCorpusEntries already carries a comment about.
//   - Enriched BEFORE the cutoff, so the row retires after one re-ask even when
//     BGG answers nothing for it (that path stamps `enrichedAt` and leaves
//     `info` untouched, so the key can never arrive).
//
// A row with no usable `info` at all is out on the `!!e.info` arm: BGG has said
// nothing about it ever, and there is no placeholder to fix.
//
// The Postgres backend spells the identical predicate in jsonb — change one and
// change the other.
const needsCoverBackfill = (e) => !!e.enrichedAt
  && e.enrichedAt < COVER_BACKFILL_BEFORE
  && !!e.info
  && !Object.prototype.hasOwnProperty.call(e.info, 'imageUrl');

// The enrichment queue: rows never asked about, plus rows whose attributes have
// aged past `staleBefore`, plus rows predating a newly-parsed attribute.
// Bounded by `limit` because the caller spends one upstream request per 20.
async function listCorpusPending(limit, staleBefore) {
  return corpus.entries
    .filter((e) => !e.enrichedAt || e.enrichedAt < staleBefore || needsCoverBackfill(e))
    .sort(byEnrichmentPriority)
    .slice(0, Math.max(0, limit))
    .map(clone);
}

// Stamp what the job learned. `enrichedAt` is written for every id the job ASKED
// about, including those BGG answered nothing for — a row that stays unstamped
// comes back at the head of the queue on the next tick, forever, blocking every
// row behind it (the #736 asked-vs-answered lesson).
//
// An id that is no longer in the corpus — a dump uploaded mid-run dropped it —
// is skipped rather than re-created, which is what makes a re-run idempotent.
async function updateCorpusEntries(updates) {
  let updated = 0;
  for (const u of updates || []) {
    const entry = corpus.entries.find((e) => e.externalId === u.externalId);
    if (!entry) continue;
    entry.enrichedAt = u.enrichedAt;
    entry.info = u.info === undefined ? entry.info : clone(u.info);
    updated += 1;
  }
  if (updated) saveCorpus();
  return { updated };
}

/* ----------------------------- The BGG link table ---------------------------- */
/*
 * BGG's numeric ids for categories, mechanics and designers (#1638), keyed
 * `(type, bggId)` with the name — what turns a name on the game detail screen,
 * the Steckbrief or Entdecken into a link to its BGG page. GLOBAL and un-scoped
 * like the corpus: public BGG metadata, identical for every tenant. Stored entry:
 *   { type: 'category'|'mechanic'|'designer', bggId: <int>, name: <string> }
 * Both `(type, bggId)` and `(type, name)` are unique, like the Postgres keys.
 */

// Write what a parse learned. An existing `(type, bggId)` takes the new name (BGG
// can rename an entry); a DIFFERENT id that still holds that name is dropped
// first, so the name stays unique — the stale row would otherwise answer the
// lookup with an id BGG no longer uses for that name.
async function upsertBggLinks(rows) {
  const list = normalizeLinkRows(rows);
  if (!list.length) return { upserted: 0 };
  let changed = false;
  for (const r of list) {
    const before = bggLinks.entries.length;
    bggLinks.entries = bggLinks.entries.filter((e) => !(e.type === r.type && e.name === r.name && e.bggId !== r.bggId));
    if (bggLinks.entries.length !== before) changed = true;
    const hit = bggLinks.entries.find((e) => e.type === r.type && e.bggId === r.bggId);
    if (!hit) {
      bggLinks.entries.push({ type: r.type, bggId: r.bggId, name: r.name });
      changed = true;
    } else if (hit.name !== r.name) {
      hit.name = r.name;
      changed = true;
    }
  }
  if (changed) saveBggLinks();
  return { upserted: list.length };
}

// Resolve names to ids: `{ category: [names], … }` -> `{ category: { name: id }, … }`.
// Every type is present in the answer; a name the table does not hold is
// simply absent, which is what renders as plain text.
async function getBggLinks(query) {
  const want = normalizeLinkQuery(query);
  const out = emptyLinkAnswer();
  const asked = new Map(Object.entries(want).map(([type, names]) => [type, new Set(names)]));
  for (const e of bggLinks.entries) {
    const names = asked.get(e.type);
    if (names && names.has(e.name)) out[e.type][e.name] = e.bggId;
  }
  return out;
}

/* ----------------------------- Last known prices ---------------------------- */
/*
 * The fallback under the in-memory price cache (issue #688): the last price each
 * source answered, so a wish still shows one — labelled with its age — while the
 * upstream is out or after a deploy has wiped the process cache.
 *
 * GLOBAL and un-scoped, and absent from TENANT_METHODS. A price is a public fact
 * about a game keyed by the provider's own id, not something about a round or a
 * member: two tenants wishing for the same game ask one question with one
 * answer. It holds no personal data at all (`vvt.md` row 21).
 *
 * `key` is the price source's own cache key verbatim, so the fallback cannot
 * answer a question the live lookup would have answered differently — see the
 * migration for why a (source, externalId, destination, currency) tuple is not
 * enough.
 */

// Upsert. `price` is the payload the route would have served; `fetchedAt` is
// promoted out of it so the sweep can compare one field rather than reach into
// the payload.
async function putLastPrice(key, price) {
  const row = { key, fetchedAt: price.fetchedAt, price: clone(price) };
  const idx = data.lastPrices.findIndex((p) => p.key === key);
  if (idx === -1) data.lastPrices.push(row); else data.lastPrices[idx] = row;
  saveData();
  return clone(row);
}

// By primary key only. There is deliberately no listing: nothing needs one, and
// the caller always knows the exact lookup it just failed to make.
async function getLastPrice(key) {
  const row = data.lastPrices.find((p) => p.key === key);
  return row ? clone(row) : null;
}

// The age sweep. A row older than the display ceiling can never be shown again,
// so it is dead by definition — see lib/prices/index.js. Returns how many went,
// so the scheduler logs a count rather than a silence.
async function deleteExpiredLastPrices(beforeIso) {
  let removed = 0;
  for (let i = data.lastPrices.length - 1; i >= 0; i -= 1) {
    // A row with no fetchedAt cannot have its age judged, so it counts as
    // expired — the same fail-closed reading the fallback itself applies.
    if (!data.lastPrices[i].fetchedAt || data.lastPrices[i].fetchedAt < beforeIso) {
      data.lastPrices.splice(i, 1);
      removed += 1;
    }
  }
  if (removed) saveData();
  return removed;
}

/* ------------------------------- Invitations ------------------------------- */
/*
 * Round-sharing invitations (issue #207). GLOBAL and un-scoped like `round_grants`
 * (an invitation crosses tenants — the inviter owns the round, the invitee is a
 * stranger to that tenant), absent from TENANT_METHODS. An invitation records the
 * inviter's decision, INCLUDING whether the invitee takes over a specific
 * user-less member seat (`memberId`) or gets a fresh one (`memberId: null`) — the
 * invitee never chooses. Accepting creates the round_grant (and the member);
 * declining just resolves it. Delivery is the inbox (#207 slice 1).
 */

async function createInvitation({ roundId, ownerTenantId, inviterUserId, inviteeUserId, memberId = null, role = 'editor' }) {
  const inv = {
    id: id(),
    roundId,
    ownerTenantId,
    inviterUserId,
    inviteeUserId,
    memberId,
    // #137: the role the grant gets on accept. Fixed at send time like the seat,
    // for the same reason — the invitee never chooses what they may do.
    role,
    status: 'pending',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  };
  data.invitations.push(inv);
  saveData();
  return clone(inv);
}

async function getInvitation(invId) {
  const inv = data.invitations.find((i) => i.id === invId);
  return inv ? clone(inv) : null;
}

// Every invitation on a round — the send route reads it to reject a duplicate
// PENDING invite and to drop invites whose seat/round changed.
async function listInvitationsForRound(roundId) {
  return data.invitations.filter((i) => i.roundId === roundId).map((i) => clone(i));
}

// Resolve a pending invitation to 'accepted'/'declined'. Returns the updated
// invitation, or null when it is missing or already resolved (so accept/decline
// can't fire twice).
async function resolveInvitation(invId, status) {
  const inv = data.invitations.find((i) => i.id === invId);
  if (!inv || inv.status !== 'pending') return null;
  inv.status = status;
  inv.resolvedAt = new Date().toISOString();
  saveData();
  return clone(inv);
}

/* ------------------------------ Friendships -------------------------------- */
/*
 * Friendships (issue #325). GLOBAL and un-scoped like `users`/`inbox`: a
 * friendship is keyed by two ACCOUNT ids, not a tenant, so it is absent from
 * TENANT_METHODS and reached from the account routes, which scope every query to
 * the authenticated caller. One row per unordered pair; `status` is
 * `pending`/`accepted`; declining, cancelling and unfriending all just delete the
 * row. A friendship shares NO round data — only Freundeskreis feed events (below)
 * flow between friends.
 */

// The two accounts a friendship joins, order-independent (mirrors the Postgres
// canonical (user_lo, user_hi) pair index).
const samePair = (f, a, b) =>
  (f.requesterUserId === a && f.addresseeUserId === b)
  || (f.requesterUserId === b && f.addresseeUserId === a);

// Send a friend request. One row per unordered pair: an existing accepted row is
// reported 'already_friends', an existing pending one 'request_pending' (in either
// direction) — the route maps both to a 409. Returns the created friendship
// otherwise. Self-requests are rejected by the route.
async function createFriendRequest({ requesterUserId, addresseeUserId }) {
  const existing = data.friendships.find((f) => samePair(f, requesterUserId, addresseeUserId));
  if (existing) return existing.status === 'accepted' ? 'already_friends' : 'request_pending';
  const row = {
    id: id(),
    requesterUserId,
    addresseeUserId,
    status: 'pending',
    createdAt: new Date().toISOString(),
    acceptedAt: null,
  };
  data.friendships.push(row);
  saveData();
  return clone(row);
}

// Every friendship the user is a party to (any status), newest first — the route
// splits it into accepted friends, incoming and outgoing pending requests, and
// derives the caps from it.
async function listFriendships(userId) {
  return data.friendships
    .filter((f) => f.requesterUserId === userId || f.addresseeUserId === userId)
    .reverse()
    .map((f) => clone(f));
}

// The ADDRESSEE accepts a pending request by id. Only a pending row addressed to
// `addresseeUserId` flips to accepted (so a stale/second accept, or the requester
// trying to accept their own request, matches nothing → null).
async function acceptFriendRequest(fid, addresseeUserId) {
  const f = data.friendships.find(
    (x) => x.id === fid && x.status === 'pending' && x.addresseeUserId === addresseeUserId);
  if (!f) return null;
  f.status = 'accepted';
  f.acceptedAt = new Date().toISOString();
  saveData();
  return clone(f);
}

// Remove a friendship by id, only if the caller is a party to it — the single
// primitive behind decline (an incoming pending row), cancel (an outgoing pending
// row) and unfriend (an accepted row). Returns the removed row, or null.
async function deleteFriendshipById(fid, userId) {
  const idx = data.friendships.findIndex(
    (f) => f.id === fid && (f.requesterUserId === userId || f.addresseeUserId === userId));
  if (idx === -1) return null;
  const [removed] = data.friendships.splice(idx, 1);
  saveData();
  return clone(removed);
}

/* --------------------------- Freundeskreis feed ---------------------------- */
/*
 * User-attributed activity a friend may read (issue #325). GLOBAL and un-scoped,
 * keyed by the acting account id. The payload is a fixed ALLOWLIST — type, title,
 * optional coverUrl and the timestamp — enforced here by CONSTRUCTING the row
 * from exactly those fields and dropping everything else, the same discipline
 * trackEvent uses (lib/observability.js): a member name, score, vote or round name
 * passed by a call site can never reach a friend's feed. Retention is an AGE
 * limit since #1357 (lib/feed-events.js): expired rows are pruned on write and by
 * the scheduler's purgeExpiredFeedEvents sweep, with MAX_FEED_EVENTS kept only as
 * a high safety ceiling per account.
 */

// One set and one retention rule for both backends.
const { FEED_EVENT_TYPES, badgeFeedFields, feedEventCutoff, feedEventCeiling } = require('../feed-events');
const { activityCopyField, isFeedTitleCopy } = require('../redact-copies');

// Append one feed event for `uid`. Silently drops (returns null) an unknown type
// or a missing uid — a bad call site must not create an untyped event stream, and
// like trackEvent this is best-effort at the call site.
async function addFeedEvent(uid, event) {
  if (!uid || !event || !FEED_EVENT_TYPES.has(event.type)) return null;
  // An Abzeichen (#1389) carries its catalogue key + tier and no cover; an
  // invalid one is dropped like an unknown type (lib/feed-events.js).
  const badge = event.type === 'badge_earned' ? badgeFeedFields(event) : null;
  if (event.type === 'badge_earned' && !badge) return null;
  const row = {
    id: id(),
    uid,
    type: event.type,
    title: badge ? badge.title : String(event.title || ''),
    coverUrl: badge ? null : event.coverUrl || null,
    at: new Date().toISOString(),
  };
  if (badge) row.tier = badge.tier;
  // The first field ever added to this allowlist (#1079; `tier` above is the second, #1389), and only for the type
  // that means anything by it. ABSENT rather than 0 for the other two: the row
  // is one JSON blob on both backends, so an always-present key would be a shape
  // difference between types and between rows written before and after the
  // change. Typed here, not trusted from the caller — a count is not personal
  // data, which is why the widening was acceptable at all, but "not personal
  // data" is a property of an integer and not of whatever arrives.
  if (event.type === 'games_imported' && Number.isInteger(event.count) && event.count >= 0) {
    row.count = event.count;
  }
  data.feedEvents.push(row);
  // Prune this user's expired events, then anything beyond the safety ceiling
  // (insertion order == age). In place: data.feedEvents is never reassigned.
  const cutoff = feedEventCutoff();
  for (let i = data.feedEvents.length - 1; i >= 0; i -= 1) {
    const e = data.feedEvents[i];
    if (e.uid === uid && e.at && e.at < cutoff) data.feedEvents.splice(i, 1);
  }
  const mine = data.feedEvents.filter((e) => e.uid === uid);
  const over = mine.length - feedEventCeiling();
  for (let i = 0; i < over; i++) {
    const at = data.feedEvents.indexOf(mine[i]);
    if (at !== -1) data.feedEvents.splice(at, 1);
  }
  saveData();
  return clone(row);
}

// The retention sweep (#1357): delete every feed event dated before `beforeIso`,
// across all accounts, returning how many went. Idempotent, like the other
// scheduler sweeps. A row with no `at` is kept — it cannot be dated, and every
// row this backend writes carries one.
async function purgeExpiredFeedEvents(beforeIso) {
  let removed = 0;
  for (let i = data.feedEvents.length - 1; i >= 0; i -= 1) {
    const e = data.feedEvents[i];
    if (e.at && e.at < beforeIso) { data.feedEvents.splice(i, 1); removed += 1; }
  }
  if (removed) saveData();
  return removed;
}

// Newest-first feed events for a set of account ids (the caller's friends). An
// empty id list returns nothing. The ROUTE applies the per-friend "since accepted"
// cutoff and enriches with usernames — this stays a plain read.
//
// `before` (#1357) is the paging cursor: a { id, at } naming the last row the
// previous page CONSUMED, and the read returns only rows strictly older than it
// in store order (array position here, `seq` on Postgres). If that row has gone
// since — aged out, or its author erased — its timestamp stands in: rows dated
// before it. That can skip a sibling written in the same millisecond, and never
// repeats one.
async function listFeedEvents(uids, limit = 100, before = null) {
  const set = new Set(uids || []);
  if (!set.size) return [];
  let rows = data.feedEvents;
  if (before) {
    const i = rows.findIndex((e) => e.id === before.id);
    rows = i !== -1 ? rows.slice(0, i) : rows.filter((e) => e.at && e.at < before.at);
  }
  return rows
    .filter((e) => set.has(e.uid))
    .reverse()
    .slice(0, limit)
    .map((e) => clone(e));
}

/* --------------------------------- Members --------------------------------- */

// Add a member to an existing round (issue #207). Until now members could only
// be created by createRound — lib/routes/members.js states outright that adding one
// afterwards was out of scope. Round sharing needs it: accepting an invitation
// either takes over an existing seat (updateMember) or creates a fresh one here,
// named after the invitee's username, optionally linked to their account. `fields`
// is { name, color?, userId? }; absent optional keys stay absent (parity with the
// members createRound writes). Returns the created member, or null if the round is
// missing (or belongs to another tenant). Since #563 it also backs the add-member
// route, so it has two callers with different actors — see the activity note below.
//
// Appends, never prepends: the owner seat is index 0 by construction (#421) and
// memberColor() derives an unset avatar colour from the seat's POSITION, so
// inserting at the front would silently recolour every existing member.
async function createMember(tenant, rid, fields, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const member = { id: id(), name: fields.name };
  if (fields.color !== undefined) member.color = fields.color;
  if (fields.userId !== undefined) member.userId = fields.userId;
  round.members.push(member);
  // A new person in the round is real history, unlike the name/colour tweaks
  // lib/routes/members.js deliberately leaves unlogged (#563). Logged here rather
  // than in the route so BOTH paths get it: a typed-in seat and an accepted
  // invitation (#207) are the same event from the round's point of view. The
  // invitation path passes no actor — attributing "Charlie joined" to Charlie's
  // own brand-new seat would read as self-reported — so that entry simply carries
  // no `· von`, exactly like a single-actor round's feed.
  addActivity(round, 'member_added', { name: member.name }, actorMemberId);
  saveData();
  return clone(member);
}

// Apply a validated { name?, color?, userId? } patch (userId: the optional link
// to an account, #135 — null unlinks). Returns the member, or null if the round
// or member is missing.
// Claim a seat only if still free or already this account's (#1604) — see the
// Postgres twin. Synchronous here, so the check and the write cannot interleave.
async function claimMemberSeat(tenant, rid, mid, userId) {
  const round = live(tenant, rid);
  const member = round && round.members.find((m) => m.id === mid);
  if (!member) return null;
  if (member.userId && member.userId !== userId) return 'seat_taken';
  member.userId = userId;
  saveData();
  return clone(member);
}

async function updateMember(tenant, rid, mid, patch) {
  const round = live(tenant, rid);
  if (!round) return null;
  const member = round.members.find((m) => m.id === mid);
  if (!member) return null;
  if (patch.name !== undefined) member.name = patch.name;
  if (patch.color !== undefined) member.color = patch.color;
  if (patch.userId !== undefined) member.userId = patch.userId;
  // The owner selection this seat last used when adding a game (#971). An EMPTY
  // array is a real value here — "I took myself off the list" has to be
  // remembered too — so the guard is `!== undefined`, never truthiness.
  if (patch.ownerPreset !== undefined) member.ownerPreset = patch.ownerPreset;
  saveData();
  return clone(member);
}

/* Retire a member (#1006) — the same shape games have had since #250, and for
   the same reason: a member id is a key in `votes`, in `winnerIds` and in team
   lists, so removing the row would either orphan that history or rewrite it.
   Retiring touches NOTHING but the two flags, which is what makes every past
   session's participant list and every game's Spielwirbel-Score byte-identical
   afterwards.

   `sessionPeople()` keeps resolving a retired member on purpose — see the rule
   in the issue and the frontend helper `activeMembers()`, which is what the
   person-facing surfaces filter through instead. */
async function retireMember(tenant, rid, mid, retired, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const member = round.members.find((m) => m.id === mid);
  if (!member) return null;
  member.retired = retired;
  member.retiredAt = retired ? new Date().toISOString() : null;
  addActivity(round, retired ? 'member_retired' : 'member_restored', { name: member.name }, actorMemberId);
  saveData();
  return clone(member);
}

/* Hard-delete a member (#1006). Only ever called for a seat with no history at
   all — the route is what establishes that — because this really does remove the
   row.

   THE COLOUR FREEZE IS THE NON-OBVIOUS HALF. A member's avatar colour is derived
   from their POSITION in `round.members` when they have not picked one
   (`memberHex`, core.js), and the palette repeats every 8. So splicing a row out
   silently re-colours every member after it, on every screen including the
   historical ones. Writing each of their current colours down first makes the
   delete invisible to everyone but the person deleted. */
async function deleteMember(tenant, rid, mid, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return false;
  const i = round.members.findIndex((m) => m.id === mid);
  if (i < 0) return false;
  round.members.forEach((m, idx) => {
    if (idx > i && !MEMBER_COLORS.includes(m.color)) m.color = MEMBER_COLORS[idx % MEMBER_COLORS.length];
  });
  const [gone] = round.members.splice(i, 1);
  addActivity(round, 'member_deleted', { name: gone.name }, actorMemberId);
  saveData();
  return true;
}

/* ---------------------------------- Games ---------------------------------- */

// Create a game from resolved fields (title/min-max players/image, optional
// source). Mints the id, sets the state defaults and logs the game_added
// activity. Returns the game, or null if the round is gone.
//
// `fields.wish` creates it straight onto the Wunschliste (#560) — a game the
// group wants but does not own. That case writes NO activity: acquiring the
// game is the event, not wanting it, so the Chronik entry is written later by
// wishGame(..., false). See .claude/rules/active-games-filter-sites.md.
async function createGame(tenant, rid, fields, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const wish = fields.wish === true;
  const game = {
    id: id(),
    title: fields.title,
    minPlayers: fields.minPlayers,
    maxPlayers: fields.maxPlayers,
    image: fields.image,
    retired: false,
    retiredAt: null,
    completed: false,
    completedAt: null,
    wish,
    wishAt: wish ? new Date().toISOString() : null,
  };
  // A GUEST GAME (#1681): a box a session guest brought. The key is present
  // only on such a row — absent everywhere else, so an ordinary game is
  // byte-identical to what it always was — and, like a wish, its creation is
  // silent: the round has acquired nothing.
  const guestGame = fields.guestGame === true && !wish;
  if (guestGame) game.guestGame = true;
  if (fields.source) game.source = fields.source;
  if (Array.isArray(fields.tagIds) && fields.tagIds.length) game.tagIds = fields.tagIds;
  // Which MEMBERS of this round own the box (#971). Absent when nobody has been
  // recorded, so an unmarked shelf's rows stay byte-identical and `ownedByParty`
  // reads them as always drawable. Validated against `round.members` by the
  // route; a wish never carries it, since the round does not own the game yet.
  if (Array.isArray(fields.ownerIds) && fields.ownerIds.length) game.ownerIds = fields.ownerIds;
  // A wished EXPANSION carries the base games it belongs to (#664/#703),
  // resolved by the provider rather than sent by the client — possibly [].
  // The key stays ABSENT on an ordinary game, exactly like createGames below
  // (.claude/rules/postgres-backend.md).
  if (Array.isArray(fields.expansionOf)) game.expansionOf = fields.expansionOf;
  // The edition the cover was picked from (#742) — absent unless a provider cover
  // was actually chosen, so a free-text or uploaded-cover game keeps the key off.
  if (fields.edition) game.edition = fields.edition;
  // The round's pitch line (#1837) — absent unless one was typed.
  if (fields.pitch) game.pitch = fields.pitch;
  // Provider-sourced info (#717, #724), resolved by the route from the provider
  // — never client-supplied. Every key stays absent when unresolved, so a
  // free-text game's row is byte-identical to what it always was.
  assignProviderInfo(game, fields);
  if (fields.providerInfoAt) game.providerInfoAt = fields.providerInfoAt;
  round.games.push(game);
  if (!wish && !guestGame) addActivity(round, 'game_added', { gameId: game.id, title: game.title }, actorMemberId);
  saveData();
  return clone(game);
}

// True when the round already holds a game linked to this provider record — the
// idempotence rule for the BGG collection import (#481). Shared by both backends
// via their own copy of the same two-field comparison, so re-running an import
// against an unchanged collection adds nothing.
function sameSource(game, source) {
  const s = game.source;
  return !!s && !!source && s.provider === source.provider && s.externalId === source.externalId;
}

// The title half of a FILE import's dedupe (#1758): a row with no provider link
// carries the folded title the route computed (`titleKey`), and is already
// here when any game of the round — in any state, linked or not — folds to
// the same title. Linked rows never carry the key, so BGG's several games
// under one name („Scout") are still told apart by id. In the repo, not the
// route, for createGames' reason: atomic with the insert.
function sameTitleKey(games, fields) {
  return !!fields.titleKey && games.some((g) => foldTitle(g.title) === fields.titleKey);
}

// Create MANY games in one go (#481, the BGG collection import). Not a loop over
// createGame, and that is the whole point of it existing:
//
//   - one `games_imported` activity carrying a COUNT, instead of N Chronik rows
//     burying every other event on the round (a shelf import is routinely 100+);
//   - the games-per-round quota checked ONCE against the resulting total and the
//     import refused WHOLE, so a capped round is never left half-imported;
//   - the already-present check runs here rather than in the route, so it is
//     atomic with the insert — two concurrent imports of the same collection
//     cannot both find a game missing and both create it.
//
// `wish` (#560) imports the whole batch onto the Wunschliste instead of the
// shelf — one flag for the import rather than per game, because an import is
// one BGG status (own=1 or wishlist=1) and a mixed batch has no meaning. Like
// createGame's wish case it writes NO activity: wanting games is not an event.
//
// Returns null (no such round), 'quota_games', or { created, skipped }.
async function createGames(tenant, rid, games, actorMemberId, limits, wish = false) {
  const round = live(tenant, rid);
  if (!round) return null;
  const wishAt = wish ? new Date().toISOString() : null;

  const fresh = [];
  let skipped = 0;
  for (const fields of games) {
    // Compared against the shelf AS IT GROWS, so a candidate list that itself
    // repeats an id cannot slip two copies of one game past the check.
    if (round.games.some((g) => sameSource(g, fields.source))
        || fresh.some((g) => sameSource(g, fields.source))
        || sameTitleKey(round.games, fields) || sameTitleKey(fresh, fields)) {
      skipped += 1;
      continue;
    }
    fresh.push({
      id: id(),
      title: fields.title,
      minPlayers: fields.minPlayers,
      maxPlayers: fields.maxPlayers,
      image: fields.image,
      retired: false,
      retiredAt: null,
      completed: false,
      completedAt: null,
      wish,
      wishAt,
      ...(fields.source ? { source: fields.source } : {}),
      // Who owns the box (#971) — the whole batch shares one selection, so the
      // key is absent on an import nobody assigned owners to. Never on a wish:
      // the round does not own the game yet.
      ...(Array.isArray(fields.ownerIds) && fields.ownerIds.length ? { ownerIds: fields.ownerIds } : {}),
      // A wished EXPANSION carries the base games it belongs to (#664), resolved
      // by the provider rather than sent by the client. The key stays ABSENT on
      // an ordinary game so the two backends agree on a fresh row's shape
      // (.claude/rules/postgres-backend.md).
      ...(Array.isArray(fields.expansionOf) ? { expansionOf: fields.expansionOf } : {}),
      // The edition its cover was picked from on the import screen (#742).
      // Absent on every row whose cover the user did not choose.
      ...(fields.edition ? { edition: fields.edition } : {}),
      // A file import's own playing time for an unlinked game (#1758) — the
      // round's override (#1627), so it is absent unless the file had one.
      ...(fields.playtimeOverride ? { playtimeOverride: fields.playtimeOverride } : {}),
      // Owned expansions arriving with their game (#1758), minted like the
      // expansions editor mints them. Absent on every other import.
      ...(Array.isArray(fields.expansions) && fields.expansions.length
        ? { expansions: fields.expansions.map((e) => ({ ...e, id: id(), addedAt: new Date().toISOString() })) }
        : {}),
    });
  }

  // Counts every game the round holds (active + archived), like the per-add cap
  // in lib/routes/games.js — and BEFORE any write, so a refusal changes nothing.
  if (limits && round.games.length + fresh.length > limits.maxGames) return 'quota_games';

  // Nothing new: no activity either. An import that added nothing is not an
  // event, and writing one would put a "0 games imported" row in the Chronik
  // every time someone re-ran it to check.
  if (fresh.length) {
    round.games.push(...fresh);
    if (!wish) addActivity(round, 'games_imported', { count: fresh.length }, actorMemberId);
    saveData();
  }
  return { created: fresh.map(clone), skipped };
}

// Persist provider-sourced info onto a game and stamp the attempt (#717, #724).
// See assignProviderInfo for why values only accrete. `providerInfoAt` is
// stamped on every call; it is what keeps a game the provider knows nothing
// about from being re-fetched on every view (lib/provider-info.js). Idempotent,
// so overlapping deploys may both run it.
async function setGameProviderInfo(tenant, rid, gid, info) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  assignProviderInfo(game, info);
  game.providerInfoAt = new Date().toISOString();
  saveData();
  return clone(game);
}

// The same write for MANY games in ONE persist (#829). The corpus-first fill can
// cover a whole shelf at once, and the single-game method above calls saveData()
// — which serializes and rewrites the ENTIRE data.json — so a 300-game shelf
// would rewrite the whole file 300 times in a burst.
//
// One `providerInfoAt` for the batch, deliberately: it is one attempt, at one
// moment, and per-game timestamps would only differ by the loop's own duration.
//
// A game id the round does not hold is skipped, never created — the same rule
// updateCorpusEntries follows for an id that left the corpus.
async function setGameProviderInfoMany(tenant, rid, updates) {
  const round = live(tenant, rid);
  if (!round) return null;
  const at = new Date().toISOString();
  let updated = 0;
  for (const u of updates || []) {
    const game = round.games.find((g) => g.id === u.gameId);
    if (!game) continue;
    assignProviderInfo(game, u.info);
    game.providerInfoAt = at;
    updated += 1;
  }
  // Only when something changed: an all-miss batch must not rewrite the file.
  if (updated) saveData();
  return { updated };
}

// Fill a cover and a player range onto games that still lack them (the play
// import's follow-up, lib/provider-cards.js). One persist for the batch, like
// setGameProviderInfoMany; a missing game is skipped, an unknown round is null.
// The fill-not-overwrite decision is cardPatch's, shared with Postgres.
async function fillGameCards(tenant, rid, cards) {
  const round = live(tenant, rid);
  if (!round) return null;
  let updated = 0;
  for (const c of cards || []) {
    const game = round.games.find((g) => g.id === c.gameId);
    if (!game) continue;
    const patch = cardPatch(game, c);
    if (!Object.keys(patch).length) continue;
    Object.assign(game, patch);
    updated += 1;
  }
  if (updated) saveData();
  return { updated };
}

// Apply a patch of already-resolved fields to a game (the route computes which
// keys change, including image handling). Returns the game, or null if missing.
// The generic field writer. One shape exception, and it is deliberate: an EMPTY
// `ownerIds` is stored as ABSENCE rather than as `[]`, so a game whose owners
// were cleared is byte-identical to one nobody ever marked — which is what
// createGame, moveGames, copyGames, the round import and setGameOwners (#972)
// all produce. Without it there are two stored shapes for one user action, and
// the one you get depends on which screen the user happened to reach it from.
//
// Mirrored in the Postgres backend, where it needs different code rather than a
// different literal; `test/support/repo-contract.js` is the guard against the
// two drifting, as it is for `sameSource` and `mergeExpansions`.
async function updateGame(tenant, rid, gid, patch) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  Object.assign(game, patch);
  if (Array.isArray(patch.ownerIds) && !patch.ownerIds.length) delete game.ownerIds;
  // A cleared playing-time override (#1627) is absence too, never a stored null.
  if (patch.playtimeOverride === null) delete game.playtimeOverride;
  // „Niedrigere Punktzahl gewinnt" off (#1630) is absence too, never `false`.
  if (patch.lowScoreWins === false) delete game.lowScoreWins;
  // A cleared purchase price (#1773) is absence too, never a stored null.
  if (patch.purchasePrice === null) delete game.purchasePrice;
  // A cleared pitch line (#1837) is absence too, never a stored null.
  if (patch.pitch === null) delete game.pitch;
  // No scoring categories left (#1780) is absence too, never a stored [].
  if (Array.isArray(patch.scoreCategories) && !patch.scoreCategories.length) delete game.scoreCategories;
  saveData();
  return clone(game);
}

/* --------------------------- Expansions (#653) ------------------------------ */

// Expansions live on the game row rather than as an entity of their own — they
// are never voted on, drawn, rated or tagged, so they add no shelf filter site,
// no quota entity and no RLS surface. The helpers below are mirrored in the
// Postgres backend (like `sameSource`); the shared contract suite is what keeps
// the two honest.

// The deep copy onto fresh ids lives in ./import-copy.js since #921 — its only
// caller was createRound's import, and it belongs beside the rest of what a
// copied game carries.

// Reconcile a replacement list against what the game already holds.
//
// The client sends back the `id` of every expansion it is keeping, so an entry
// whose id is already on this game keeps that id AND its original `addedAt`;
// everything else is new and gets both minted here. Minting server-side is what
// stops a caller dictating an id — and re-using the stored `addedAt` is what
// stops "we still own this one" from looking like it was added today every time
// the list is saved.
function mergeExpansions(existing, incoming) {
  const known = new Map((existing || []).map((e) => [e.id, e]));
  const now = new Date().toISOString();
  let added = 0;
  const merged = incoming.map((e) => {
    const prev = known.get(e.id);
    if (prev) return { ...e, id: prev.id, addedAt: prev.addedAt || now };
    added += 1;
    return { ...e, id: id(), addedAt: now };
  });
  return { merged, added };
}

// Replace a game's whole expansion list (the tick-list UI is inherently "here
// is the set we own", so there is no per-entry add/remove). Returns the game,
// or null when the round or the game is missing.
//
// ONE activity per save carrying a COUNT, never one row per expansion: ticking
// ten boxes at once would otherwise bury every other event on the round — the
// same reasoning `games_imported` was created for. A save that adds nothing
// (a removal, or a re-save of the same set) writes no activity at all.
async function setGameExpansions(tenant, rid, gid, expansions, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  const { merged, added } = mergeExpansions(game.expansions, expansions);
  game.expansions = merged;
  if (added) {
    addActivity(round, 'game_expansion_added', { gameId: game.id, title: game.title, count: added }, actorMemberId);
  }
  saveData();
  return clone(game);
}

// A game is Active, Retired, Completed, a Wish or a Guest game — never two at
// once (#250/#560/#1681). The mutators below therefore clear the OTHER states
// when they set theirs, so the exclusivity holds in the data layer rather than
// only in the UI. The guest state is left only through releaseGuestGame, so the
// three setters merely drop its key.
async function retireGame(tenant, rid, gid, retired, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  game.retired = retired;
  game.retiredAt = retired ? new Date().toISOString() : null;
  if (retired) {
    game.completed = false;
    game.completedAt = null;
    game.wish = false;
    game.wishAt = null;
    delete game.guestGame;
  }
  addActivity(round, retired ? 'game_retired' : 'game_restored', { gameId: game.id, title: game.title }, actorMemberId);
  saveData();
  return clone(game);
}

// "Durchgespielt": the group finished the game's content, as opposed to
// retiring it because they want rid of it. Same shape as retireGame.
async function completeGame(tenant, rid, gid, completed, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  game.completed = completed;
  game.completedAt = completed ? new Date().toISOString() : null;
  if (completed) {
    game.retired = false;
    game.retiredAt = null;
    game.wish = false;
    game.wishAt = null;
    delete game.guestGame;
  }
  addActivity(round, completed ? 'game_completed' : 'game_uncompleted', { gameId: game.id, title: game.title }, actorMemberId);
  saveData();
  return clone(game);
}

// The Wunschliste (#560): a game the group wants but does not own yet. Same
// shape as the two above with ONE deliberate asymmetry — only the ACQUISITION
// is an event. Clearing the flag ("Ins Regal") writes the ordinary `game_added`
// activity, so a game arriving on the shelf from the wish list is
// indistinguishable from one added directly; setting it writes nothing, because
// wanting a game is not something the Chronik reports.
async function wishGame(tenant, rid, gid, wish, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  game.wish = wish;
  game.wishAt = wish ? new Date().toISOString() : null;
  if (wish) {
    game.retired = false;
    game.retiredAt = null;
    game.completed = false;
    game.completedAt = null;
    delete game.guestGame;
  } else {
    addActivity(round, 'game_added', { gameId: game.id, title: game.title }, actorMemberId);
  }
  saveData();
  return clone(game);
}

/* Lend a box out, or take it back (#1775). `loan` is `{ to, memberId?, since }`
   already validated by the route, or null for „Zurück".

   The stored shape is ABSENCE when the box is home — `delete`, never `null` —
   so a returned game is byte-identical to one never lent (absent-key parity
   with Postgres). Only a game the round OWNS can be lent: a wish is not in the
   cupboard and a guest game is the guest's, so both answer 'not_owned'; taking
   back a box that is not out answers 'not_lent'. Both are checked HERE, inside
   the write, for the reason updateTag's marker is (.claude/rules/data-access-layer.md).

   The Chronik line: `game_lent` when the box leaves or changes hands (re-dating
   the same loan is a correction, not an event), `game_returned` when it comes
   back. Both carry the borrower — the name as stored, plus the seat when one
   was picked — so the line still reads right after the loan is gone. */
async function setGameLoan(tenant, rid, gid, loan, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  if (game.wish || game.guestGame) return 'not_owned';
  const before = game.loan || null;
  if (loan) {
    const next = { to: loan.to, since: loan.since, ...(loan.memberId ? { memberId: loan.memberId } : {}) };
    game.loan = next;
    if (!before || before.to !== next.to || before.memberId !== next.memberId) {
      addActivity(round, 'game_lent', {
        gameId: game.id, title: game.title, to: next.to, ...(next.memberId ? { memberId: next.memberId } : {}),
      }, actorMemberId);
    }
  } else {
    if (!before) return 'not_lent';
    delete game.loan;
    addActivity(round, 'game_returned', {
      gameId: game.id, title: game.title, to: before.to, ...(before.memberId ? { memberId: before.memberId } : {}),
    }, actorMemberId);
  }
  saveData();
  return clone(game);
}

// Take a GUEST GAME (#1681) out of its state: `to` 'shelf' puts it in the Regal
// — an ACQUISITION, so it writes the ordinary `game_added` exactly like a wish
// reaching the shelf — and 'wish' puts it on the Wunschliste, silently. Returns
// null (game missing), 'not_guest_game' (refused: only a guest game can be
// released, so a repeated call announces nothing twice), or the game.
async function releaseGuestGame(tenant, rid, gid, to, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const game = round.games.find((g) => g.id === gid);
  if (!game) return null;
  if (!game.guestGame) return 'not_guest_game';
  delete game.guestGame;
  if (to === 'wish') {
    game.wish = true;
    game.wishAt = new Date().toISOString();
  } else {
    addActivity(round, 'game_added', { gameId: game.id, title: game.title }, actorMemberId);
  }
  saveData();
  return clone(game);
}

// Permanently delete a game that is NOT in the active collection — retired,
// completed, a wish or a guest game — and scrub it from sessions + the feed. Returns null
// (game missing), 'not_archived' (refused), or { image } — the deleted game's
// cover path (may be null) so the caller can clean up the file.
async function deleteGame(tenant, rid, gid, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const idx = round.games.findIndex((g) => g.id === gid);
  if (idx === -1) return null;
  const game = round.games[idx];
  if (!game.retired && !game.completed && !game.wish && !game.guestGame) return 'not_archived';

  round.games.splice(idx, 1);
  const photos = scrubGame(round, game.id);
  // A wish's removal is silent (#863) — the round never owned the game, so
  // taking it off the list is not something the Chronik reports. Every other
  // wish transition is already quiet; only the ACQUISITION is an event.
  // A guest game is the same case: it was never the round's either (#1681).
  if (!game.wish && !game.guestGame) addActivity(round, 'game_deleted', { title: game.title }, actorMemberId);

  saveData();
  return { image: game.image, photos };
}

// Retire several games at once (#832) — the bulk counterpart of retireGame, for
// tidying a shelf that was filled in one action by the BGG import (#481).
//
// Every id must name a game of THIS round; a stale client is refused whole
// rather than silently retiring the subset it got right, the same
// 'unknown_game' contract moveGames uses. A game that is ALREADY off the shelf
// is skipped rather than refused: it is not an error to ask for a state a game
// is in, and the returned count says what actually changed.
//
// ONE count-bearing Chronik entry, not N rows — the reasoning `games_imported`
// and `games_moved_out` were created for, and it matters more here than for
// either: an undo of a 200-game import would otherwise bury every other event
// the round has ever had.
async function retireGames(tenant, rid, gameIds, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const want = new Set(gameIds);
  const picked = round.games.filter((g) => want.has(g.id));
  if (picked.length !== want.size) return 'unknown_game';

  const now = new Date().toISOString();
  let retired = 0;
  for (const game of picked) {
    if (game.retired) continue;
    game.retired = true;
    game.retiredAt = now;
    // The three states stay mutually exclusive here exactly as retireGame keeps
    // them (#250/#560) — a bulk path that skipped this could leave a game both
    // wished-for and retired.
    game.completed = false;
    game.completedAt = null;
    game.wish = false;
    game.wishAt = null;
    delete game.guestGame;
    retired += 1;
  }
  if (retired) addActivity(round, 'games_retired', { count: retired }, actorMemberId);
  saveData();
  return { retired };
}

// Set who owns several games at once (#972). Returns null (round missing),
// 'unknown_game', or { updated } — the number of games actually stamped.
//
// The set REPLACES what each game held, so an empty list is the clear. On a
// clear the key is REMOVED rather than stored as `[]`: that is the shape
// createGame, move, copy, the round import and the single `updateGame` all leave
// behind, so a cleared game is indistinguishable from one nobody ever marked.
//
// A WISH in the selection is SKIPPED — not stamped, not counted — because a wish
// is nobody's box yet (#971). Deliberately NOT the 400 the single PATCH gives:
// that one answers a detail page that shows no owner row at all, so a request
// carrying owners for a wish is a broken client. A bulk selection is a filtered
// sweep over a shelf, and refusing it whole because one wish slipped in would
// break the action exactly where it is most useful.
//
// No activity is written — see the route for the four bulk decisions.
async function setGameOwners(tenant, rid, gameIds, ownerIds) {
  const round = live(tenant, rid);
  if (!round) return null;
  const want = new Set(gameIds);
  const picked = round.games.filter((g) => want.has(g.id));
  if (picked.length !== want.size) return 'unknown_game';

  let updated = 0;
  for (const game of picked) {
    // A guest game (#1681) is skipped the same way: nobody here owns it.
    if (game.wish || game.guestGame) continue;
    if (ownerIds.length) game.ownerIds = [...ownerIds];
    else delete game.ownerIds;
    updated += 1;
  }
  saveData();
  return { updated };
}


// Add and/or remove tags across several games at once (#1000). Returns null
// (round missing), 'unknown_game', or { updated } — the number of games whose
// assignment actually MOVED.
//
// ADD AND REMOVE, never REPLACE, and that is the one semantic decision in this
// feature. Its sibling `setGameOwners` replaces, because a game has one owner
// set and there is a single right value to write. A 50-game selection carries
// 50 different tag sets, so replacing would silently strip every tag those games
// already had — the destructive answer, on the action whose whole purpose is
// organising a freshly imported shelf. Untouched tags stay untouched.
//
// `remove` wins over `add` for a value in both, which the tri-state chip cannot
// produce (one chip, one state) and a hand-rolled body can. Same precedence as
// the metadata exclude filters, and stated rather than left to statement order.
//
// A WISH is NOT skipped, unlike setGameOwners: a wish can carry tags today (the
// single PATCH takes `tagIds` for one) and organising the wish list is exactly
// the job this action exists for. Owners are different because a wish is nobody
// box yet.
//
// `updated` counts games that CHANGED, not games touched — so adding a tag the
// selection already carries reports 0 rather than 50, and the toast says
// something true.
//
// No activity: the single path (PATCH …/games/:gid with `tagIds`) writes none
// either, so a counted row here would announce in the Chronik something the
// per-game editor stays silent about (.claude/rules/bulk-paths-restate-the-single-path.md).
function applyTagDelta(game, add, remove) {
  const before = game.tagIds || [];
  const next = [...new Set([...before.filter((x) => !remove.includes(x)), ...add])]
    .filter((x) => !remove.includes(x));
  if (next.length === before.length && next.every((x) => before.includes(x))) return false;
  if (next.length) game.tagIds = next;
  else delete game.tagIds;
  return true;
}

async function setGameTags(tenant, rid, gameIds, { add = [], remove = [] } = {}) {
  const round = live(tenant, rid);
  if (!round) return null;
  const want = new Set(gameIds);
  const picked = round.games.filter((g) => want.has(g.id));
  if (picked.length !== want.size) return 'unknown_game';

  let updated = 0;
  for (const game of picked) if (applyTagDelta(game, add, remove)) updated += 1;
  if (updated) saveData();
  return { updated };
}

// Permanently delete several games at once (#832) and scrub them from sessions
// + the feed. Returns null (round missing), 'unknown_game', or
// { deleted, images } — every deleted game's cover path, so the route can free
// the objects (.claude/rules/deletion-paths-must-free-cover-objects.md).
//
// UNLIKE deleteGame this does NOT refuse an active game. That is the feature,
// not an oversight: the single-game guard exists so a stray DELETE cannot erase
// a game still on the shelf, and forcing the two-step in bulk would make undoing
// a 200-game import 400 interactions instead of one. The bulk path is reached
// only from a selection the user confirmed by count and consequence, and it
// costs `game.delete` (co-owner) exactly as the single one does.
async function deleteGames(tenant, rid, gameIds, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const want = new Set(gameIds);
  const doomed = round.games.filter((g) => want.has(g.id));
  if (doomed.length !== want.size) return 'unknown_game';
  if (!doomed.length) return { deleted: 0, images: [] };

  const ids = new Set(doomed.map((g) => g.id));
  round.games = round.games.filter((g) => !ids.has(g.id));
  const photos = scrubGames(round, ids);
  // Only the games the round OWNED are reported (#863); the returned `deleted`
  // below still counts every removed row, which is what the caller's toast says.
  const reported = doomed.filter((g) => !g.wish && !g.guestGame).length;
  if (reported) addActivity(round, 'games_deleted', { count: reported }, actorMemberId);

  saveData();
  // Session photos the scrub freed (#1774) ride in the same list: the route frees
  // each after an isImageReferenced check, which a photo always passes (no game
  // references one).
  return { deleted: doomed.length, images: [...doomed.map((g) => g.image).filter(Boolean), ...photos] };
}

// Remove every trace of removed games' ids from the round's sessions and its
// activity feed. Shared by deleteGame, deleteGames and acquireWishExpansion —
// all take rows out of `games`, and a session or a Chronik row still naming one
// is a dangling reference either way.
//
// It takes a SET rather than one id because the bulk delete (#832) would
// otherwise re-walk every session once per deleted game — O(games x sessions)
// for a 200-game import undo. One pass answers for the whole selection, and the
// single-game path below is that same pass over a one-element set, so the two
// cannot drift.
//
// Returns the session PHOTO paths it freed (#1774), for the caller to hand back
// to its route: a session left with no games is deleted, and one whose chosen
// game went loses its result — the photo of that evening with it, like its
// points. Either way the reference is gone after this call, so it has to be
// collected here (.claude/rules/deletion-paths-must-free-cover-objects.md).
function scrubGames(round, gids) {
  const photos = [];
  round.sessions = round.sessions.filter((s) => {
    s.gameIds = s.gameIds.filter((x) => !gids.has(x));
    if (s.gameIds.length === 0) { // session held only deleted games
      if (s.photo) photos.push(s.photo);
      return false;
    }
    for (const mid in s.votes || {}) {
      for (const gid of gids) delete s.votes[mid][gid];
    }
    dropVerdicts(s, gids);
    if (gids.has(s.chosenGameId)) {
      s.chosenGameId = null;
      s.chosenAt = null;
      s.finished = false;
      s.finishedAt = null;
      s.winnerIds = [];
      delete s.scores; // scored in that game (#1630)
      delete s.scoreParts; // and their per-category breakdown (#1780)
      delete s.automa; // and so was the automa's (#1672)
      if (s.photo) photos.push(s.photo); // and its photo (#1774)
      delete s.photo;
    }
    return true;
  });
  dropOrphanSessionMessages(round);
  if (Array.isArray(round.activities)) round.activities = round.activities.filter((a) => !gids.has(a.gameId));
  return photos;
}

function scrubGame(round, gid) {
  return scrubGames(round, new Set([gid]));
}

// Build the `expansions` entry a wished expansion becomes when it is acquired
// (#664). The SAME shape PUT …/games/:gid/expansions stores — title, provider
// link and optionally two numbers — so an expansion that arrived through the
// wish list is indistinguishable from one ticked on the detail page. The wish
// row's cover is deliberately dropped: an expansion has no image anywhere in the
// app (.claude/rules/expansions-widen-by-union.md).
function expansionEntryOf(game, mintId) {
  return {
    id: mintId(),
    title: game.title,
    source: game.source || null,
    minPlayers: game.minPlayers,
    maxPlayers: game.maxPlayers,
    addedAt: new Date().toISOString(),
  };
}

// True when the game already owns this expansion, by provider link. A wish row
// with no source can never match, so it is appended rather than silently
// swallowed.
function ownsExpansion(base, game) {
  const src = game.source;
  if (!src || !src.externalId) return false;
  return (base.expansions || []).some((e) => e.source
    && e.source.provider === src.provider
    && e.source.externalId === src.externalId);
}

// "Ins Regal" for a wished EXPANSION (#664): write it onto its base game's
// `expansions` and delete the wish row, in ONE step.
//
// The two halves are not independently meaningful — a wish row that survives a
// successful append is a duplicate of something the game now owns, and a lost
// append leaves the group having acquired nothing — so both backends do this
// atomically rather than letting the client sequence two calls.
//
// Returns null (round or game missing), 'not_wish' (not a wished expansion),
// 'unknown_base' (no such other game in this round), 'quota_expansions', or
// { game, image }: the updated BASE game, plus the deleted row's cover path so
// the route can free the object
// (.claude/rules/deletion-paths-must-free-cover-objects.md).
async function acquireWishExpansion(tenant, rid, gid, baseGameId, limits, actorMemberId) {
  const round = live(tenant, rid);
  if (!round) return null;
  const idx = round.games.findIndex((g) => g.id === gid);
  if (idx === -1) return null;
  const game = round.games[idx];
  // `expansionOf` is what makes a row an expansion — resolved server-side (the
  // wishlist import, or a hand-added BGG wish since #703) and
  // possibly EMPTY when BGG reported no inbound link. Requiring it is what stops
  // a hand-rolled request from folding an ordinary wished game into another
  // game's expansion list, where it would stop being votable with no way back.
  if (game.wish !== true || !Array.isArray(game.expansionOf)) return 'not_wish';
  const base = round.games.find((g) => g.id === baseGameId && g.id !== gid);
  if (!base) return 'unknown_base';

  const already = ownsExpansion(base, game);
  // Refused WHOLE rather than dropping the entry and deleting the row anyway:
  // the wish is the only record that the group wanted this, so a refusal has to
  // leave it standing.
  if (!already && limits && (base.expansions || []).length + 1 > limits.maxExpansions) {
    return 'quota_expansions';
  }

  if (!already) base.expansions = [...(base.expansions || []), expansionEntryOf(game, id)];
  round.games.splice(idx, 1);
  const photos = scrubGame(round, game.id);
  // The acquisition IS the event, exactly as it is for a wished game reaching
  // the shelf — and it is the same activity a tick on the detail page writes.
  addActivity(round, 'game_expansion_added', { gameId: base.id, title: base.title, count: 1 }, actorMemberId);

  saveData();
  return { game: clone(base), image: game.image, photos };
}

// Move EVERY game (active + archived) of one round into another round of the
// same tenant, merging the rounds' tags by name (#253).
//
// Returns null when either round is missing, 'same_round' when they are the
// same, one of 'quota_games'/'quota_tags' when `limits` is given and the move
// would push the target past a cap, else { movedGames, mergedTags, createdTags }.
//
// `limits` ({ maxGames, maxTags }) is passed only when quotas are enforced. The
// check lives HERE rather than in the route because the number of tags the move
// would create is only known after building the remap — computing it in the
// route would mean duplicating this whole function's tag reconciliation. It is
// evaluated before any write, so a refusal changes nothing.
async function moveGames(tenant, rid, targetRid, limits, gameIds) {
  // Checked before the lookups so the answer doesn't depend on whether the id
  // exists — the Postgres backend has to do it in that order too (it decides
  // before querying), and the contract suite compares the two.
  if (rid === targetRid) return 'same_round';
  const src = live(tenant, rid);
  const target = live(tenant, targetRid);
  if (!src || !target) return null;

  // A null/undefined `gameIds` moves the whole shelf (#253's behaviour); a
  // subset (#402) must name games this round actually holds — a stale client
  // is refused rather than silently moving fewer games than it asked for. The
  // order comes from the SHELF, never from the request, so moved games keep
  // their relative order in the target either way (and Postgres, which reads
  // ordered by `seq`, can reach the same answer).
  let moving = src.games;
  if (gameIds) {
    const want = new Set(gameIds);
    moving = src.games.filter((g) => want.has(g.id));
    if (moving.length !== want.size) return 'unknown_game';
  }
  // Read-only until the quota gate below: `tags` must stay ABSENT on a round
  // that has none (absent-key parity with the Postgres NULL column), so the
  // array is only written back when tags are actually created.
  const targetTags = target.tags || [];

  // Find-or-create the equivalent tag in the target, same trimmed,
  // case-insensitive dedupe rule addTag uses (#238). Shared with copyGames and
  // with the Postgres backend (lib/repo/import-copy.js).
  const { remap, created, mergedTags } = mergeTagsInto(src.tags, moving, targetTags, id);

  if (limits) {
    if (target.games.length + moving.length > limits.maxGames) return 'quota_games';
    if (targetTags.length + created.length > limits.maxTags) return 'quota_tags';
  }

  const movedGames = moving.length;
  if (created.length) target.tags = [...targetTags, ...created];

  // A true reparent: each game keeps its id, cover path and source link, only
  // its tag ids are rewritten to the target round's equivalents. Appended in
  // order, so the moved games land at the end of the target's shelf.
  const movedIds = new Set();
  for (const game of moving) {
    movedIds.add(game.id);
    if (Array.isArray(game.tagIds)) {
      game.tagIds = game.tagIds.map((x) => remap.get(x)).filter(Boolean);
    }
    // Owners name members of the SOURCE round (#971), and the target has
    // different ones — so they are dropped rather than remapped, unlike tags
    // (which merge by name). Keeping them would silently filter the target's
    // draws on ids nobody there can match, i.e. hide the moved games from every
    // session while looking correct on the shelf.
    delete game.ownerIds;
    // A loan names a seat of the SOURCE round and the source round's lending
    // (#1775) — the target round did not lend anybody anything, so it is dropped
    // for the owners' reason. Copy and import drop it by allowlist
    // (COPIED_FIELDS in import-copy.js).
    delete game.loan;
    target.games.push(game);
  }
  src.games = src.games.filter((g) => !movedIds.has(g.id));

  // A session belongs to one round and cannot keep referencing a game that now
  // lives elsewhere — scrub exactly as deleteGame does, including dropping a
  // session left with no games at all. (When the whole shelf moves, that is in
  // practice every session of the source round; a subset move leaves the
  // sessions that still hold a kept game.) The target's own sessions are
  // untouched: a freshly moved game has no history there.
  const photos = []; // session photos this frees (#1774), as scrubGames collects them
  src.sessions = src.sessions.filter((s) => {
    s.gameIds = s.gameIds.filter((x) => !movedIds.has(x));
    if (s.gameIds.length === 0) {
      if (s.photo) photos.push(s.photo);
      return false;
    }
    for (const mid in s.votes || {}) {
      for (const gid of movedIds) delete s.votes[mid][gid];
    }
    dropVerdicts(s, movedIds);
    if (movedIds.has(s.chosenGameId)) {
      s.chosenGameId = null;
      s.chosenAt = null;
      s.finished = false;
      s.finishedAt = null;
      s.winnerIds = [];
      delete s.scores; // scored in that game (#1630)
      delete s.scoreParts; // and their per-category breakdown (#1780)
      delete s.automa; // and so was the automa's (#1672)
      if (s.photo) photos.push(s.photo); // and its photo (#1774)
      delete s.photo;
    }
    return true;
  });
  // A session left with no games went, and its comments with it (#1782).
  dropOrphanSessionMessages(src);

  // ONE bulk entry per round, not one per game: merging a full shelf would
  // otherwise flood both Chroniks. Each names the round on the other side.
  // Skipped entirely for an empty source round — "0 games moved" is pure noise.
  if (movedGames) {
    addActivity(src, 'games_moved_out', { count: movedGames, roundId: target.id, roundName: target.name });
    addActivity(target, 'games_moved_in', { count: movedGames, roundId: src.id, roundName: src.name });
  }

  saveData();
  return { movedGames, mergedTags, createdTags: created.length, photos };
}

// Copy games of one round onto ANOTHER EXISTING round's shelf (#916), merging the
// two rounds' tags by name exactly as moveGames does.
//
// Returns null when either round is missing, 'same_round' when they are the same,
// 'unknown_game' for an id the source round does not hold, one of
// 'quota_games'/'quota_tags' when `limits` is given and the copy would push the
// target past a cap, else { copiedGames, mergedTags, createdTags }.
//
// The three differences from moveGames are the whole feature, and each is load-
// bearing: every copied game is a FRESH row (new id, new expansion ids), the
// SOURCE round is not touched at all — no shelf filter, no session scrub, no vote
// deletion — and the copy carries no history, because ratings and votes are
// round-scoped and a copy is a different game.
//
// The cover PATH is shared rather than duplicated, exactly as createRound's
// import shares it: files are never rewritten, and one path referenced by several
// games is the shape isImageReferenced already answers for
// (.claude/rules/deletion-paths-must-free-cover-objects.md).
async function copyGames(tenant, rid, targetRid, limits, gameIds) {
  // Same order as moveGames: decided before the lookups, so the answer does not
  // depend on whether the id exists and Postgres can reach it identically.
  if (rid === targetRid) return 'same_round';
  const src = live(tenant, rid);
  const target = live(tenant, targetRid);
  if (!src || !target) return null;

  // The order comes from the SHELF, never from the request — same reason
  // moveGames documents, so both backends append the copies in one order.
  let copying = src.games;
  if (gameIds) {
    const want = new Set(gameIds);
    copying = src.games.filter((g) => want.has(g.id));
    if (copying.length !== want.size) return 'unknown_game';
  }
  const targetTags = target.tags || [];

  const { remap, created, mergedTags } = mergeTagsInto(src.tags, copying, targetTags, id);

  // Before any write, so a refusal changes nothing — and `tags` stays ABSENT on a
  // refused target that had none (absent-key parity with the Postgres NULL).
  if (limits) {
    if (target.games.length + copying.length > limits.maxGames) return 'quota_games';
    if (targetTags.length + created.length > limits.maxTags) return 'quota_tags';
  }

  const copiedGames = copying.length;
  if (created.length) target.tags = [...targetTags, ...created];

  for (const game of copying) target.games.push(copyGame(game, id(), remap, id));

  // ONE bulk entry per round, like the move's. The source's entry says a copy
  // left, never that games were lost — nothing left the shelf, which is also why
  // period-recap.js counts games_copied_in as growth and games_copied_out as
  // nothing at all.
  if (copiedGames) {
    addActivity(src, 'games_copied_out', { count: copiedGames, roundId: target.id, roundName: target.name });
    addActivity(target, 'games_copied_in', { count: copiedGames, roundId: src.id, roundName: src.name });
  }

  saveData();
  return { copiedGames, mergedTags, createdTags: created.length };
}

// Whether any game in any of the tenant's rounds still references this cover
// image path — the SSRF-safe "is the file still used?" check before unlinking
// it. Tenant-scoped: image files never cross tenants (imports copy paths only
// within a tenant), and the Postgres backend couldn't see past RLS anyway.
async function isImageReferenced(tenant, image) {
  return data.rounds.some((r) => tenantOf(r) === tenant && r.games.some((g) => g.image === image));
}

/* --------------------------------- Sessions -------------------------------- */

// Persist a fully-built session object (the route owns the draw / direct-pick
// logic). Mints the id here. Returns the stored session, or null if round gone.
// `filters` ({ tagIds, excludeTagIds, count }) is the draw-flow's remembered
// session-start preset (#252), stored on the round as part of the same
// mutation. Direct-pick sessions pass nothing, so they never overwrite it.
async function createSession(tenant, rid, session, filters) {
  const round = live(tenant, rid);
  if (!round) return null;
  const full = { id: id(), ...session };
  round.sessions.push(full);
  if (filters) round.lastSessionFilters = filters;
  saveData();
  return clone(full);
}

// Write one batch of an imported play history (#1665) — the new members, the
// new games and the finished sessions built by lib/session-import.js — as ONE
// mutation, so an over-quota or failed batch leaves the round untouched rather
// than holding members with no sessions.
//
// The duplicate check lives here, not in the route, for the reason createGames
// gives: it is atomic with the insert, so two imports of one export racing each
// other cannot both find a play missing. A session whose `importRef` (source +
// source id) the round already holds, or that repeats one earlier in the same
// batch, is skipped and counted.
//
// Activities: one `member_added` per new seat (a new person in the round is real
// history), one `games_imported` for the games put ON the shelf; a retired game
// writes none, and the sessions none — each already IS a Chronik entry.
//
// Only the new seats and games a surviving session names are written, and the
// quota is measured against those — after the duplicate check, so a re-run is
// never refused for entities it would not create.
//
// Returns null (no such round), 'quota_members' / 'quota_games', or
// { sessions, skipped, members, games }.
function importRefKey(ref) {
  return ref ? `${ref.source}\u0000${ref.id}` : null;
}

async function importSessions(tenant, rid, batch, actorMemberId, limits) {
  const round = live(tenant, rid);
  if (!round) return null;
  const seen = new Set(round.sessions.map((s) => importRefKey(s.importRef)).filter(Boolean));
  const fresh = [];
  let skipped = 0;
  for (const session of batch.sessions) {
    const key = importRefKey(session.importRef);
    if (seen.has(key)) { skipped += 1; continue; }
    seen.add(key);
    fresh.push({ id: id(), ...session });
  }
  // Only the seats and games a session that WILL be written refers to — so a
  // re-run of an import writes no orphan, and is never refused by a quota for
  // entities it would not create.
  const { members, games } = importReferenced(batch, fresh);
  if (!fresh.length) return { sessions: [], skipped, members: [], games: [] };
  if (limits && round.members.length + members.length > limits.maxMembers) return 'quota_members';
  if (limits && round.games.length + games.length > limits.maxGames) return 'quota_games';
  for (const m of members) {
    round.members.push({ id: m.id, name: m.name });
    addActivity(round, 'member_added', { name: m.name }, actorMemberId);
  }
  round.games.push(...games.map((g) => ({ ...g })));
  const shelved = games.filter((g) => !g.retired).length;
  if (shelved) addActivity(round, 'games_imported', { count: shelved }, actorMemberId);
  round.sessions.push(...fresh);
  saveData();
  return { sessions: fresh.map(clone), skipped, members: members.map(clone), games: games.map(clone) };
}

// Small internal helper: run `mutate(session)` on a live session and persist.
async function withSession(tenant, rid, sid, mutate, events) {
  const round = live(tenant, rid);
  if (!round) return null;
  const session = round.sessions.find((s) => s.id === sid);
  if (!session) return null;
  mutate(session);
  // The activity log (#209) is written HERE, inside the one read-modify-write
  // that persists the change it records — never as a second call afterwards,
  // which could fail on its own and leave a session whose state moved with no
  // entry saying so. See lib/session-events.js.
  // `events` may be a function, for a mutator whose entry depends on what the
  // mutation found (saveSessionPersonVotes, #1891).
  const entries = typeof events === 'function' ? events() : events;
  if (entries) pushSessionEvents(session, entries);
  saveData();
  return clone(session);
}

async function saveSessionResults(tenant, rid, sid, votes, events) {
  return withSession(tenant, rid, sid, (s) => {
    // MERGED, not replaced (#655). This route is legacy — only a client still
    // holding the pre-#655 bundle calls it — and that client believes it holds
    // every vote, which since #655 it does not: someone may have voted from the
    // lobby or through a shared link while it ran. Replacing would erase them.
    // Merging cannot: the caller's own columns win for the people it collected,
    // and everyone else's survive.
    const prev = s.votes && typeof s.votes === 'object' ? s.votes : {};
    s.votes = { ...prev, ...votes };
    s.done = true;
  }, events);
}

// Write ONE person's column of a per-device session (#209), leaving everyone
// else's alone — the read-modify-write that `saveSessionResults` does for the
// whole map at once. `byGame` is already sanitized by the route, and since #1891
// it is MERGED into the stored column (one tap at a time, possibly from a
// resumed run that carries only the cards still unrated).
//
// Two people submitting at the same moment is the normal case here, not an edge
// one, so this must never be "read the map, merge client-side, write it back":
// it goes through withSession, which is a single atomic read-modify-write per
// row (the Postgres twin takes FOR UPDATE), so the later writer sees the earlier
// one's column.
async function saveSessionPersonVotes(tenant, rid, sid, personId, byGame, events) {
  // The `voted` entry is written only by the write that COMPLETES the column
  // (#1891): a column now arrives one tap at a time, and logging every tap
  // would fill the session log with "Anna hat abgestimmt" five times over.
  // Decided inside the atomic read-modify-write, so two racing taps cannot
  // both see "not complete before" and both log.
  let completed = false;
  return withSession(tenant, rid, sid, (s) => {
    completed = mergePersonColumn(s, personId, byGame);
  }, () => (completed ? events : null));
}

// Close a per-device session's voting (#209) without touching the votes it has
// collected. Deliberately NOT saveSessionResults(): that one REPLACES the whole
// map, which is right for the hot-seat wizard (it holds every vote) and would
// wipe every remote voter's column here.
async function closeSessionVoting(tenant, rid, sid, events) {
  return withSession(tenant, rid, sid, (s) => {
    s.done = true;
  }, events);
}

// Choosing a game is the moment it starts being played (#1770), so a running
// session's timer starts here too — and is dropped with the choice. Only while
// the session is unfinished: a played session's figure belongs to the play.
async function setSessionChoice(tenant, rid, sid, gameId, events) {
  return withSession(tenant, rid, sid, (s) => {
    const now = new Date().toISOString();
    s.chosenGameId = gameId;
    s.chosenAt = gameId ? now : null;
    if (!s.finished) {
      if (gameId) s.startedPlayingAt = now;
      else delete s.startedPlayingAt;
    }
  }, events);
}

// Set/clear the played state. `winnerIds` is already filtered to real members.
// `at` (#1616) is the finish stamp the route decided on; absent means now. A
// session whose date was set by hand passes its own day, so a winner tapped in
// a week later does not move the evening's end to today.
// `redate` (#1725) dates a live session by its finish: on the TRANSITION to
// finished, createdAt and chosenAt move to the finish stamp too — the same
// three stamps setSessionDate moves. Checked against the stored state under the
// session lock, because every winner-chip tap re-POSTs a finished session and
// must not drag its date forward again; an un-finish and re-finish is a real
// new finish and does move it.
async function finishSession(tenant, rid, sid, { finished, winnerIds, ending, at, redate }, events) {
  return withSession(tenant, rid, sid, (s) => {
    if (!finished) {
      s.finished = false;
      s.finishedAt = null;
      s.winnerIds = [];
      delete s.ending;
    } else {
      const stamp = at || new Date().toISOString();
      // The timer's reading (#1770), on the transition only — before `finished`
      // flips, which is what the shared rule checks. Always against the real
      // clock, never `stamp`: a hand-dated session's stamp is its own day.
      settlePlayDuration(s, new Date().toISOString());
      if (redate && !s.finished) {
        s.createdAt = stamp;
        if (s.chosenGameId) s.chosenAt = stamp;
      }
      s.winnerIds = winnerIds;
      s.finished = true;
      s.finishedAt = stamp;
      // Absent means "nothing chosen" (#1038), the same convention `guests`,
      // `teams` and `childSessionIds` use — so a session without an ending keeps
      // its blob byte-identical to one written before the feature existed.
      // DELETED rather than set to null on every other path, because this route
      // is re-POSTed by every winner-chip tap and must be able to clear one.
      if (ending) s.ending = ending;
      else delete s.ending;
    }
  }, events);
}

// Move a finished session to another day (#1616). The three stamps move
// together — createdAt dates it everywhere (Chronik, recaps, badges), chosenAt
// and finishedAt would otherwise contradict it on the record and in the BG
// Stats export. `at` is already normalised by the route (played-on.js). The
// activity log keeps its REAL timestamps: it records when things were done in
// the app, which is exactly what a re-dated session's log has to keep saying.
// `dateOnly` (#1629) says whether `at` is the 20:00 stand-in for a day with no
// time entered. Written only when it is a boolean, so a caller that does not
// know leaves the marker as it was.
async function setSessionDate(tenant, rid, sid, at, events, dateOnly) {
  return withSession(tenant, rid, sid, (s) => {
    s.createdAt = at;
    if (s.chosenGameId) s.chosenAt = at;
    if (s.finished) s.finishedAt = at;
    if (typeof dateOnly === 'boolean') s.dateOnly = dateOnly;
  }, events);
}

// Record, replace or clear a finished session's per-player points (#1630).
// `scores` is already validated by the route ({ seatId: int }); an empty object
// clears the key — absent means "no points", never a stored {} (absent-key
// parity with the other backend). Un-finishing and re-dating leave it alone:
// the points are about the play, not about the finish state or the day.
//
// Re-checked under the session lock: the route validated a snapshot, and a
// concurrent removal of the played game un-finishes the session — points
// landing after that would ride along to whatever game is played next. Then
// nothing is written and nothing is logged.
//
// `automa` (#1672), validated by the route: undefined leaves the stored one
// alone, null deletes the key, an object replaces it.
async function setSessionScores(tenant, rid, sid, scores, events, automa, parts) {
  return withSession(tenant, rid, sid, (s) => {
    if (!s.finished || !s.chosenGameId) return;
    if (scores && Object.keys(scores).length) s.scores = scores;
    else delete s.scores;
    // Per-category points (#1780), validated by the route against `scores`:
    // undefined leaves them alone, an empty map (or no totals) is absence.
    if (parts !== undefined) {
      if (parts && s.scores && Object.keys(parts).length) s.scoreParts = parts;
      else delete s.scoreParts;
    }
    if (automa) s.automa = automa;
    else if (automa === null) delete s.automa;
    if (events) pushSessionEvents(s, events);
  });
}

// Record, replace or clear a played session's minutes (#1770). `minutes` is
// validated by the route (session-duration.js); null deletes the key, so an
// untimed session stays byte-identical to one written before the feature.
// Re-checked under the lock for the reason setSessionScores gives. No log entry:
// a corrected duration moves nothing anyone reads off the log.
async function setSessionDuration(tenant, rid, sid, minutes) {
  return withSession(tenant, rid, sid, (s) => {
    if (!s.finished || !s.chosenGameId) return;
    if (minutes == null) delete s.durationMinutes;
    else s.durationMinutes = minutes;
  });
}

// Set, replace or clear one person's „Wie war's?" verdict (#1838). The route
// validates who and which game; this re-checks under the lock that the session
// is still a played one, for the reason setSessionScores gives. No log entry:
// a verdict is not an event anyone reads off the session log.
async function setSessionVerdict(tenant, rid, sid, personId, gameId, rating) {
  return withSession(tenant, rid, sid, (s) => {
    if (s.cancelled || !s.finished || s.chosenGameId !== gameId) return;
    setVerdict(s, personId, gameId, rating);
  });
}

async function cancelSession(tenant, rid, sid, cancelled, events) {
  return withSession(tenant, rid, sid, (s) => {
    if (cancelled) {
      s.cancelled = true;
      s.cancelledAt = new Date().toISOString();
    } else {
      s.cancelled = false;
      s.cancelledAt = null;
    }
  }, events);
}

// Remove one game from a session: drop it from the list + everyone's votes, and
// reset the choice/result if it was the chosen game.
// Take one person out of a session (#1538). The rules live in
// lib/session-remove-person.js, shared with the Postgres twin; `roundMemberIds` only
// matters for a legacy session without `memberIds`.
async function removeSessionPerson(tenant, rid, sid, personId, roundMemberIds, events) {
  return withSession(tenant, rid, sid, (s) => {
    removePersonFromSession(s, personId, roundMemberIds);
  }, events);
}

// Put a removed person back (#1655) — the inverse of the above, rules in the
// same file and shared with the Postgres twin.
async function restoreSessionPerson(tenant, rid, sid, personId, events) {
  return withSession(tenant, rid, sid, (s) => {
    restorePersonToSession(s, personId);
  }, events);
}

async function removeSessionGame(tenant, rid, sid, gid, events) {
  return withSession(tenant, rid, sid, (s) => {
    s.gameIds = s.gameIds.filter((x) => x !== gid);
    Object.keys(s.votes || {}).forEach((mid) => {
      if (s.votes[mid]) delete s.votes[mid][gid];
    });
    dropVerdicts(s, [gid]);
    if (s.chosenGameId === gid) {
      s.chosenGameId = null;
      s.chosenAt = null;
      s.finished = false;
      s.finishedAt = null;
      s.winnerIds = [];
      // The points were scored in that game (#1630), so they go with its result.
      delete s.scores;
      delete s.scoreParts;
      delete s.automa;
    }
  }, events);
}

// Persist the multi-table proposals, FIRST WRITER WINS (#796).
//
// The builder computes them lazily on first open, so two people opening it at
// the same moment is the expected case rather than an edge one. Never
// overwriting is what makes the recommendation stable: the whole design rests on
// the group seeing one answer that does not move under them, and a last-writer
// -wins update would let a later request replace what someone is already looking
// at. Returns whatever is stored afterwards, so the loser of the race renders the
// winner's proposals rather than its own.
async function setSessionTableProposals(tenant, rid, sid, proposals) {
  return withSession(tenant, rid, sid, (s) => {
    if (!Array.isArray(s.tableProposals)) s.tableProposals = proposals;
  });
}

// Link a split parent to the children it spawned (#796), first writer wins for
// the same reason — a second tap on „Tische bestätigen" must not double the
// evening. `claimed` tells the caller whether ITS children are the ones now
// recorded; when it is false the caller cleans up the sessions it just created.
// The log entry is pushed INSIDE the closure rather than through withSession's
// `events` argument, because it must only be written by the writer that actually
// claimed: an unconditional append would give a double tap two „Aufgeteilt" lines
// for one split.
async function splitSession(tenant, rid, sid, childIds, events) {
  let claimed = false;
  const session = await withSession(tenant, rid, sid, (s) => {
    if (Array.isArray(s.childSessionIds) && s.childSessionIds.length) return;
    s.childSessionIds = childIds;
    claimed = true;
    if (events) pushSessionEvents(s, events);
  });
  return session ? { session, claimed } : null;
}

// Returns null when the round or session is unknown, else { images } — the
// session's photo path (#1774), collected before the splice because the row is
// the only place the key exists (.claude/rules/deletion-paths-must-free-cover-objects.md).
async function deleteSession(tenant, rid, sid) {
  const round = live(tenant, rid);
  if (!round) return null;
  const idx = round.sessions.findIndex((s) => s.id === sid);
  if (idx === -1) return null;
  const { photo } = round.sessions[idx];
  round.sessions.splice(idx, 1);
  dropOrphanSessionMessages(round); // its comments (#1782)
  saveData();
  return { images: photo ? [photo] : [] };
}

// Set (a path) or clear (null) a session's photo (#1774). Returns null when the
// session is unknown, 'not_played' when setting one on a session that is not
// finished, else { session, previous } — the replaced path, for the route to free.
// Clearing is allowed in any state: a photo that outlived its result (see
// scrubGames) must stay removable.
async function setSessionPhoto(tenant, rid, sid, photo) {
  const round = live(tenant, rid);
  if (!round) return null;
  const session = round.sessions.find((s) => s.id === sid);
  if (!session) return null;
  if (photo && session.finished !== true) return 'not_played';
  const previous = session.photo || null;
  // ABSENT when cleared, never null — the shape every optional session key has
  // (#532/#575), so the JSON check and Postgres's `data->>'photo' IS NOT NULL` agree.
  if (photo) session.photo = photo;
  else delete session.photo;
  saveData();
  return { session: clone(session), previous };
}

// How many session photos this tenant's rounds hold, for the per-tenant cap.
async function countSessionPhotos(tenant) {
  let n = 0;
  for (const r of data.rounds) {
    if (tenantOf(r) !== tenant) continue;
    for (const s of r.sessions) if (s.photo) n += 1;
  }
  return n;
}

/* -------------------------------- Activities ------------------------------- */

// The round's activity feed (newest last, as stored). Returns null when the
// round is missing — the feed is no longer part of getRound's snapshot.
async function listActivities(tenant, rid) {
  const round = live(tenant, rid);
  if (!round) return null;
  return clone(round.activities || []);
}

async function deleteActivity(tenant, rid, aid) {
  const round = live(tenant, rid);
  if (!round) return false;
  if (!Array.isArray(round.activities)) round.activities = [];
  const idx = round.activities.findIndex((a) => a.id === aid);
  if (idx === -1) return false;
  round.activities.splice(idx, 1);
  saveData();
  return true;
}

/* -------------------------------- Background -------------------------------- */

// Set the round's retired per-round design. Returns { previous } (the prior
// background), or null if the round is gone. No route writes it since the flip
// (#1202) retired round designs; it stays in the repo contract because a stored
// `background` is still READ — a round that never picked a marker resolves to
// the marker its old design maps to (public/js/round-marker.js) — and the specs
// seed such legacy rounds through it.
async function setBackground(tenant, rid, bg) {
  const round = live(tenant, rid);
  if (!round) return null;
  const previous = clone(round.background);
  round.background = bg;
  saveData();
  return { previous };
}

// Set the round's colour marker (#1187): a design-neutral index 0-7, validated
// by the route. Returns the marker actually stored, or null if the round is gone
// or belongs to another tenant — indistinguishable, like every round-scoped
// method here. No activity entry: a marker is a label on the round, not
// something a co-owner needs an audit trail for, and the feed stays readable.
async function setMarker(tenant, rid, index) {
  const round = live(tenant, rid);
  if (!round) return null;
  round.marker = index;
  saveData();
  return { marker: index };
}

// Switch the round's draw boost on or off (#1777, „Wer zu kurz kommt, ist
// dran"). Returns { drawBoost }, or null if the round is gone or belongs to
// another tenant. OFF deletes the key rather than storing `false`: absent IS
// off, so a round that never touched the setting and one that switched it back
// read alike — and alike to Postgres, whose assemble() emits the key only when
// the column is TRUE. No activity entry, like the marker.
async function setDrawBoost(tenant, rid, on) {
  const round = live(tenant, rid);
  if (!round) return null;
  if (on) round.drawBoost = true;
  else delete round.drawBoost;
  saveData();
  return { drawBoost: on };
}

// Switch the round's „Spieldauer aus euren Sessions" on or off (#1876). Same
// shape as setDrawBoost: { measuredPlaytime }, or null for a missing or foreign
// round; OFF deletes the key, so absent IS off on both backends.
async function setMeasuredPlaytime(tenant, rid, on) {
  const round = live(tenant, rid);
  if (!round) return null;
  if (on) round.measuredPlaytime = true;
  else delete round.measuredPlaytime;
  saveData();
  return { measuredPlaytime: on };
}

// Store the round's group challenge and its history (#1779). Only the GOAL is
// stored — progress is derived (public/js/challenges.js). A null challenge and
// an empty history delete their keys, so a round that never had one and a
// round whose challenges were all archived read alike, and alike to Postgres.
// Returns { challenge, challengeHistory }, or null if the round is gone or
// belongs to another tenant.
async function setChallenge(tenant, rid, { challenge, history }) {
  const round = live(tenant, rid);
  if (!round) return null;
  if (challenge) round.challenge = clone(challenge);
  else delete round.challenge;
  if (history && history.length) round.challengeHistory = clone(history);
  else delete round.challengeHistory;
  saveData();
  return { challenge: clone(round.challenge) ?? null, challengeHistory: clone(round.challengeHistory) || [] };
}

/* ----------------------------------- Tags ----------------------------------- */

// Create a round-level tag (#238). A name matching an existing tag (the caller
// trims; compared case-insensitively) reuses that tag instead of duplicating
// it. Returns the (existing or new) tag, or null if the round is gone. The
// `tags` key stays absent until the first tag is created (absent-key parity
// with the Postgres backend's NULL column).
async function addTag(tenant, rid, name, icon) {
  const round = live(tenant, rid);
  if (!round) return null;
  if (!Array.isArray(round.tags)) round.tags = [];
  const existing = round.tags.find((tg) => tg.name.toLowerCase() === name.toLowerCase());
  // A duplicate name reuses the existing tag and deliberately does NOT adopt
  // the passed icon: creating a tag must never silently restyle one the round
  // already has (#255).
  if (existing) return clone(existing);
  const tag = { id: id(), name };
  // `icon` stays absent when unset — absent-key parity with the Postgres
  // backend (.claude/rules/postgres-backend.md).
  if (icon) tag.icon = icon;
  round.tags.push(tag);
  saveData();
  return clone(tag);
}

// Patch a tag's name and/or icon (#255 icon, #1004 rename). A key the patch
// omits is left alone; `icon: null` clears it back to the ABSENT key rather than
// an empty string. Returns the updated tag, `'name_taken'` when the new name
// collides with another tag of this round, or null when the round or the tag is
// gone.
//
// THE DEDUPE LIVES HERE, not in the route, and that is the whole shape of this
// method. `addTag` dedupes by name (trimmed, case-insensitive) and returns the
// existing tag, so two tags of one round can never share a name — except through
// a rename. Checking in the route puts the read and the write on either side of
// the Postgres backend's FOR UPDATE, so two concurrent renames both pass and
// produce a state `addTag` cannot: two tags, one name, different games,
// indistinguishable in every chip row.
//
// The tag's OWN entry is excluded from the check, which is what makes a pure
// case fix („kenner" -> „Kenner") reachable at all.
//
// Renaming touches nothing but the tag row: assignments are stored as `tagIds`
// on each game and remembered draw presets store `tagIds`/`excludeTagIds`, never
// names — which is precisely why this is cheaper than the delete-and-recreate it
// replaces (`deleteTag` unassigns the tag from every game that had it).
function applyTagPatch(tags, tagId, patch) {
  const tag = (tags || []).find((tg) => tg.id === tagId);
  if (!tag) return null;
  const p = patch || {};
  if (p.name !== undefined) {
    const name = String(p.name).trim();
    const clash = (tags || []).some(
      (tg) => tg.id !== tagId && tg.name.toLowerCase() === name.toLowerCase());
    if (clash) return 'name_taken';
    tag.name = name;
  }
  if (p.icon !== undefined) {
    if (p.icon) tag.icon = p.icon;
    else delete tag.icon;
  }
  return tag;
}

// Put a round's tags in a hand-chosen order (#1159). Takes the FULL list of tag
// ids and requires it to be an exact permutation of the round's current ids;
// anything else returns 'tags_changed' and writes nothing.
//
// That strictness is the whole point, and it is the same race `applyTagPatch`
// guards for renames: a client holding a stale list would otherwise resurrect a
// tag another tab deleted, or silently drop one just created, because this
// mutator writes the array WHOLE rather than moving one entry. Rejecting sends
// the client back to the server, which is the only list that can be right.
//
// Nothing else moves: assignments live as `tagIds` on each game and as
// `tagIds`/`excludeTagIds` in remembered draw presets, always ids and never
// indices, so the order is free to change under them.
function permuteTags(tags, tagIds) {
  const ids = Array.isArray(tagIds) ? tagIds.map(String) : [];
  if (ids.length !== tags.length) return 'tags_changed';
  const byId = new Map(tags.map((tg) => [tg.id, tg]));
  const next = [];
  for (const tagId of ids) {
    const tag = byId.get(tagId);
    // A REPEATED id lands here too: the first occurrence consumed the entry, so
    // the second reads as unknown. Without that, [a, a, b] against [a, b, c]
    // passes a length check and quietly clones one tag over another.
    if (!tag) return 'tags_changed';
    byId.delete(tagId);
    next.push(tag);
  }
  return next;
}

async function reorderTags(tenant, rid, tagIds) {
  const round = live(tenant, rid);
  if (!round) return null;
  const next = permuteTags(round.tags || [], tagIds);
  if (next === 'tags_changed') return next;
  round.tags = next;
  saveData();
  return clone(next);
}

async function updateTag(tenant, rid, tagId, patch) {
  const round = live(tenant, rid);
  if (!round) return null;
  const tag = applyTagPatch(round.tags, tagId, patch);
  if (!tag || tag === 'name_taken') return tag;
  saveData();
  return clone(tag);
}

/*
 * Recommendations the round has said "no thanks" to (#782).
 *
 * A dismissal is an ID ON A LIST, never a game row: inventing a `games` entry
 * for a title the round has never owned would make it count in gameCount /
 * activeGames, show up in the Regal's archive views, the Chronik and the public
 * stats, offer "Wieder aufnehmen" one tap from claiming ownership of somebody
 * else's game, and eat the per-round game quota with non-games.
 *
 * The stored `title` is what lets the "Ignorierte" list render without a corpus
 * lookup — a dismissed row may later fall out of the corpus entirely, and the
 * reader still has to be able to find and undo it.
 *
 * Idempotent by id: the card can be double-tapped, and an undo can race a
 * re-dismiss. A repeat keeps the ORIGINAL entry rather than restamping it, so
 * `at` stays the moment the round actually decided.
 */
async function dismissRecommendation(tenant, rid, { externalId, title }, limit = Infinity) {
  const round = live(tenant, rid);
  if (!round) return null;
  // Read WITHOUT creating the key: this mutator has two exits that write nothing
  // (an already-dismissed id, and the quota refusal), and seeding an empty array
  // on the live tree would be persisted by the next unrelated saveData() — so a
  // round that only ever hit the ceiling would carry `dismissedRecommendations:
  // []` where Postgres leaves the column NULL and emits no key at all. The list
  // is created only on the path that actually appends to it.
  const list = Array.isArray(round.dismissedRecommendations) ? round.dismissedRecommendations : [];
  const id = String(externalId);
  const existing = list.find((d) => d.externalId === id);
  if (existing) return clone(existing);
  // The cap is checked HERE rather than in the route, so the count and the
  // append are one critical section — the read-then-write shape the tag route
  // uses can be raced past its own ceiling. 'quota' is the same string-sentinel
  // shape moveGamesTo already returns for an in-transaction refusal.
  if (list.length >= limit) return 'quota';
  const entry = { externalId: id, title: String(title || ''), at: new Date().toISOString() };
  round.dismissedRecommendations = [...list, entry];
  saveData();
  return clone(entry);
}

// Restore one dismissed title. Returns whether it was there — a missing round
// reads like a missing entry, as everywhere else in this backend.
async function undismissRecommendation(tenant, rid, externalId) {
  const round = live(tenant, rid);
  if (!round) return false;
  const list = round.dismissedRecommendations;
  if (!Array.isArray(list)) return false;
  const idx = list.findIndex((d) => d.externalId === String(externalId));
  if (idx === -1) return false;
  list.splice(idx, 1);
  saveData();
  return true;
}

// Delete a round tag and silently unassign it from every game that had it.
// Returns true/false (found) — a missing round reads like a missing tag.
async function deleteTag(tenant, rid, tagId) {
  const round = live(tenant, rid);
  if (!round) return false;
  const idx = (round.tags || []).findIndex((tg) => tg.id === tagId);
  if (idx === -1) return false;
  round.tags.splice(idx, 1);
  round.games.forEach((g) => {
    if (Array.isArray(g.tagIds)) g.tagIds = g.tagIds.filter((x) => x !== tagId);
  });
  saveData();
  return true;
}

/* ------------------------------ Saved filters ------------------------------ */
/*
 * A round's named session filters (#1328). Stored as an ARRAY on the round,
 * beside `lastSessionFilters`, and absent until the first one is saved
 * (absent-key parity with the Postgres backend's NULL column). Deleting the
 * last one leaves `[]`, as deleting the last tag does.
 *
 * The rules — unique name, the per-round cap, the exact permutation — live in
 * ./saved-filters.js and run INSIDE each mutator, never in the route: the
 * Postgres backend holds the list under FOR UPDATE, and a check outside it
 * could be raced past (the `updateTag` reasoning,
 * .claude/rules/data-access-layer.md).
 *
 * Each returns the touched entry (or the list), a string sentinel for a
 * refusal — 'name_taken', 'quota', 'filters_changed' — or null when the round
 * (or the filter) is gone.
 */
async function createSavedFilter(tenant, rid, filter, limit = Infinity) {
  const round = live(tenant, rid);
  if (!round) return null;
  const out = insertSavedFilter(round.savedFilters, filter, limit, id);
  if (typeof out === 'string') return out;
  round.savedFilters = out.list;
  saveData();
  return clone(out.entry);
}

// Only the name is patchable: what a filter HOLDS is replaced by saving a new
// one, which is how the setup screen expresses it.
async function updateSavedFilter(tenant, rid, fid, patch) {
  const round = live(tenant, rid);
  if (!round) return null;
  const out = renameSavedFilter(round.savedFilters, fid, (patch || {}).name);
  if (!out || typeof out === 'string') return out;
  round.savedFilters = out.list;
  saveData();
  return clone(out.entry);
}

async function reorderSavedFilters(tenant, rid, ids) {
  const round = live(tenant, rid);
  if (!round) return null;
  const out = permuteSavedFilters(round.savedFilters, ids);
  if (typeof out === 'string') return out;
  round.savedFilters = out.list;
  saveData();
  return clone(out.list);
}

// true/false (found) — a missing round reads like a missing filter, as
// deleteTag does.
async function deleteSavedFilter(tenant, rid, fid) {
  const round = live(tenant, rid);
  if (!round) return false;
  const out = removeSavedFilter(round.savedFilters, fid);
  if (!out) return false;
  round.savedFilters = out.list;
  saveData();
  return true;
}

/* ---------------------------- Instance metrics ------------------------------ */
/*
 * Aggregate usage numbers for the operator's Kennzahlen card (#404): how many
 * real accounts exist, how much they have built, and how close anyone is to a
 * quota ceiling. GLOBAL (cross-tenant) like every other operator method, so it
 * stays out of TENANT_METHODS and only the admin-gated route can reach it.
 *
 * Counts and maxima only — never a name, an address or an id. The card is
 * password-gated, not secret-cleared, and the same "a screenshot of it must be
 * harmless" rule lib/status.js states applies to what this returns.
 *
 * DEMO TENANTS ARE EXCLUDED FROM EVERYTHING (#427): a tourist who clicks "try
 * it" would otherwise inflate exactly the numbers that answer "is anyone
 * actually using this", the same reasoning trackEvent applies to its events.
 * lib/status.js adds the demo block back separately, from the live-demo count
 * the MAX_LIVE_DEMOS cap itself enforces.
 *
 * `now` is an argument rather than a Date.now() call so the two date windows are
 * deterministic for a test — the same reason the demo counts take one.
 */
/* An adoption predicate, in one place: "this row uses the feature at all".
   Array.isArray first because half the fields it is asked about are ABSENT on a
   row that never used the feature (`guests`, `teams`, `expansions`, `tags`) —
   `.length` on undefined throws, and a truthiness test would count `{}`. */
const nonEmpty = (v) => Array.isArray(v) && v.length > 0;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/* NO `now` PARAMETER since #1124. Every time-dependent figure is gone — the two
   weekly series and the 30-day session window — so the method answers the same
   thing whenever it is called, and a date argument would be a parameter nothing
   reads. `publicGameAggregates` below still takes one; that is a different
   method with real calendar periods. */
/* How many PEOPLE rated something in this session (#1174).
 *
 * `votes[personId][gameId] = { rating }`, so a person key alone is not a vote:
 * the session's start writes one entry per joining seat and a seat that never
 * answered keeps an empty object. The funnel's „bewertet" stage asks for TWO,
 * because one is the host trying the flow out alone — which is precisely the
 * case the card exists to tell apart from a real evening.
 *
 * Not in public/js/session-outcome.js beside its `sessionHasVotes` sibling: no
 * screen asks this, and the Postgres backend restates it in SQL either way, so
 * putting it there would add a shared-scope global nothing on the frontend uses.
 */
function sessionRaterCount(session) {
  const votes = session && session.votes;
  if (!votes || typeof votes !== 'object') return 0;
  return Object.values(votes).filter(
    (byGame) => byGame && typeof byGame === 'object' && Object.keys(byGame).length > 0,
  ).length;
}

/* Did this session record HOW it ended — winners, or one of the three endings
 * (#1038)? Via the shared `sessionEnding`, never a bare `winnerIds.length`:
 * that is the exact site public/js/session-outcome.js's header says fails
 * silently, and it also gets the guards for free (a cancelled or split session
 * carrying stale winners is not a recorded result, and an `ending` value the
 * allowlist does not know reads as unrecorded rather than as a result).
 */
function sessionHasResult(session) {
  const ending = sessionEnding(session);
  return ending !== null && ending !== 'unrecorded';
}

/* „Letzte sieben Tage" — what happened in the last 7 × 24 h, over the rows the
   card already counts (demo and ADMIN_EXCLUDE_TENANTS filtered by the caller).
   The window comes from lib/last-week.js, shared with Postgres.

   Stamps are compared as ISO TEXT, never parsed — the Postgres side must not
   cast (one malformed value would 500 the panel, admin-kennzahlen-card.md), so
   this side does not either, and both read `since <= stamp <= until`.

   An IMPORTED session counts only as an import, dated by its `imported` event:
   its createdAt/finishedAt are the PLAY date, so a year of history imported
   today would otherwise read as nothing, and last week's plays imported today
   as sessions started here. Split parents stay out, as in the funnel. */
function lastWeekOf(users, rounds, grants, friendships, messages, directMessageCount) {
  const { since, until } = lastWeekWindow();
  const inWindow = (v) => typeof v === 'string' && v >= since && v <= until;
  const out = {
    registrations: users.filter((u) => inWindow(u.createdAt)).length,
    /* ACTIVE, not logged in: a refresh token is minted on a login AND on every
       rotation an open app performs, and nothing tells the two apart — so this
       counts accounts that used the app in the window. A logout or a deletion
       removes the token and the account with it. */
    activeAccounts: users.filter((u) => Array.isArray(u.refreshTokens)
      && u.refreshTokens.some((t) => t && inWindow(t.createdAt))).length,
    sessionsStarted: 0, sessionsPlayed: 0, sessionsCancelled: 0, sessionsImported: 0,
    roundsShared: 0,
    friendships: friendships.filter((f) => f.status === 'accepted' && inWindow(f.acceptedAt)).length,
    // Chat messages written in the window (#1823), round-level and session
    // comments together — counted by the caller, which already walks them.
    messages,
    // Direct messages written in the window (#1783), counted by the caller.
    directMessages: directMessageCount,
  };
  for (const r of rounds) {
    for (const s of r.sessions) {
      if (isObject(s.importRef)) {
        if (Array.isArray(s.events) && s.events.some((e) => e && e.type === 'imported' && inWindow(e.at))) {
          out.sessionsImported += 1;
        }
        continue;
      }
      if (sessionChildIds(s).length) continue;
      if (inWindow(s.createdAt)) out.sessionsStarted += 1;
      if (s.finished === true && inWindow(s.finishedAt)) out.sessionsPlayed += 1;
      if (s.cancelled === true && inWindow(s.cancelledAt)) out.sessionsCancelled += 1;
    }
  }
  // A round counts in the week it was FIRST shared — a second invitee later
  // does not make it newly shared again.
  const firstGrant = new Map();
  for (const g of grants) {
    if (typeof g.createdAt !== 'string') continue;
    const prev = firstGrant.get(g.roundId);
    if (prev === undefined || g.createdAt < prev) firstGrant.set(g.roundId, g.createdAt);
  }
  out.roundsShared = [...firstGrant.values()].filter(inWindow).length;
  return out;
}

async function instanceMetrics() {
  const users = data.users.filter((u) => !isDemoTenant(u.tenantId));
  const demoUserIds = new Set(data.users.filter((u) => isDemoTenant(u.tenantId)).map((u) => u.id));
  const rounds = data.rounds.filter((r) => !isDemoTenant(tenantOf(r)));

  /* #1174: the Funktionsnutzung card may leave the operator's own tenants out,
     so that its shares describe other people's usage. The exclusion reaches
     EVERYTHING that card renders — `adoption`, `designAdoption` and `social`, each
     with the matching denominator in `adoption` — and nothing else. A card
     whose numerator was filtered while its denominator was not would report
     shares over 100 %, which is worse than either choice; `content`, `rounds`,
     `accounts` and `peaks` therefore keep counting every real tenant, and
     lib/public-stats.js reads exactly those. */
  const excluded = new Set(excludedTenants());
  const counts = (tenantId) => !excluded.has(String(tenantId || ''));
  // The accounts the „Funktionsnutzung" Konten card is measured over — its
  // total included since #1480; `accounts.*` below stays on `users`.
  const adoptionUsers = users.filter((u) => counts(u.tenantId));
  // Tenants that hold at least one round, for „Konten ohne Runde" below. Built
  // from the same `rounds` list every other figure walks, so a round the demo
  // filter dropped cannot make an account look settled.
  const tenantsWithRound = new Set(rounds.map((r) => tenantOf(r)));

  // One pass: the totals and the per-round/per-tenant maxima come from the same
  // walk, so they cannot disagree about which rounds were counted.
  const roundsPerTenant = new Map();
  let games = 0;
  let activeGames = 0;
  let members = 0;
  let sessions = 0;
  let sessionsFinished = 0;
  let maxGamesPerRound = 0;
  let maxTagsPerRound = 0;
  let maxRoundsPerTenant = 0;
  // Rounds USING each shelf state, not games in it: "do groups reach for the
  // archive and the wishlist at all" is a different question from "how many
  // rows are archived", and the games total beside it already answers the
  // second one.
  let roundsWithRetired = 0;
  let roundsWithCompleted = 0;
  let roundsWithWish = 0;
  let roundsWithGuestGame = 0;
  /* The adoption figures (#1124): how many of the things that exist actually use
     a feature. All counted in THIS walk rather than in passes of their own, so
     they cannot disagree with the denominators beside them about which rounds
     were counted. */
  // #1823: chat (counted from data.roundMessages below), the group challenge
  // (#1779) — ever used, i.e. one running OR one finished into the history —
  // with the running one as its share, and the draw boost (#1777).
  let roundsWithChallenge = 0;
  let roundsWithActiveChallenge = 0;
  let roundsWithDrawBoost = 0;
  let roundsWithMeasuredPlaytime = 0;
  // Rounds read back in from a data export (#1756), by the stored provenance.
  let roundsImported = 0;
  let gamesWithPurchasePrice = 0;
  let gamesLent = 0;
  let gamesWithScoreCategories = 0;
  let gamesWithPlaytimeOverride = 0;
  let sessionsWithVerdicts = 0;
  let sessionsWithPoints = 0;
  let sessionsWithAutoma = 0;
  let sessionsImportedBgStats = 0;
  let sessionsImportedBgg = 0;
  let sessionsImportedMyludo = 0;
  /* The adoption DENOMINATORS (#1174). Separate accumulators rather than a
     reuse of `games`/`sessions`/`rounds.length` above, because those count
     every real tenant while these count only the ones the card describes —
     identical whenever ADMIN_EXCLUDE_TENANTS is unset, which is the default and
     what CI runs. */
  let adoptionRounds = 0;
  let adoptionGames = 0;
  let adoptionSessions = 0;
  /* The session funnel (#1174). Every stage is an INDEPENDENT share of
     `started`, never a step whose predecessor it implies: a direct-pick session
     is created `done: true` with a game already chosen and `votes: {}`, so it
     is closed and chosen while never having been rated. Reading the lines as a
     monotonically shrinking pipeline is therefore wrong, and the card labels
     them accordingly.

     SPLIT PARENTS ARE NOT COUNTED AT ALL — their tables are. A parent that was
     split across three tables holds a real vote, was never played and is not an
     abandoned evening either (public/js/session-outcome.js); counting it would
     book a loss against „gespielt" for a round that played three games. Its
     children are ordinary sessions and are counted like any other. */
  const funnel = {
    started: 0, rated: 0, chosen: 0, played: 0, result: 0, cancelled: 0,
    // „mit Foto" (#1774), a share of `played` rather than of `started`: only a
    // played session can carry one, so the predicate is both flags.
    photo: 0,
  };
  // Rounds by how many sessions they finished: none / exactly one / two or more.
  // THE THREE BANDS SUM TO `adoptionRounds`, which is what makes it a composite
  // tile rather than three unrelated shares — „zwei oder mehr" is the one figure
  // that says whether the app became a habit anywhere.
  const roundsByFinished = { none: 0, one: 0, many: 0 };
  for (const r of rounds) {
    const tenant = tenantOf(r);
    const owned = (roundsPerTenant.get(tenant) || 0) + 1;
    roundsPerTenant.set(tenant, owned);
    // Tracked as we go rather than Math.max(...map.values()) afterwards: a
    // spread is capped by the engine's argument limit, and tenant count is the
    // one number here that grows without a quota bounding it.
    maxRoundsPerTenant = Math.max(maxRoundsPerTenant, owned);
    // Does this round appear on the Funktionsnutzung card at all (#1174)? Every
    // adoption numerator AND the denominator beside it hang off this one flag,
    // so the two cannot be filtered differently.
    const counted = counts(tenant);
    if (counted) adoptionRounds += 1;
    games += r.games.length;
    // The ACTIVE shelf, i.e. what the Regal shows: the quota and the `games`
    // total above deliberately count every row (an archived game still holds one
    // — .claude/rules/per-tenant-quotas.md), but "how many games do these groups
    // have out" is a different question and the one the public counter answers
    // (#564). Same three-state predicate as everywhere else
    // (.claude/rules/active-games-filter-sites.md).
    activeGames += r.games.filter((g) => !g.retired && !g.completed && !g.wish && !g.guestGame).length;
    if (counted) {
      adoptionGames += r.games.length;
      if (r.games.some((g) => g.retired)) roundsWithRetired += 1;
      if (r.games.some((g) => g.completed)) roundsWithCompleted += 1;
      if (r.games.some((g) => g.wish)) roundsWithWish += 1;
      // A guest game (#1681) — a visitor's box, not a state of the round's
      // OWN collection.
      if (r.games.some((g) => g.guestGame === true)) roundsWithGuestGame += 1;
      // `challenge` / `challengeHistory` / `drawBoost` are ABSENT when unset
      // (setChallenge / setDrawBoost delete the key), never null or [].
      if (isObject(r.challenge) || nonEmpty(r.challengeHistory)) roundsWithChallenge += 1;
      if (isObject(r.challenge)) roundsWithActiveChallenge += 1;
      if (r.drawBoost === true) roundsWithDrawBoost += 1;
      // „Spieldauer aus euren Sessions" (#1876), absent when off.
      if (r.measuredPlaytime === true) roundsWithMeasuredPlaytime += 1;
      if (r.importedFrom === 'export') roundsImported += 1;
      for (const g of r.games) {
        /* #1803. Each of the three keys is ABSENT when cleared, never null
           (updateGame / setGameLoan delete it), so presence is the predicate.
           `scoreCategories` (#1780) is the round's own scoring categories —
           NOT `categories`, which holds BoardGameGeek's and would give a
           plausible, wrong number. */
        if (g.purchasePrice) gamesWithPurchasePrice += 1;
        if (g.loan) gamesLent += 1;
        if (nonEmpty(g.scoreCategories)) gamesWithScoreCategories += 1;
        if (g.playtimeOverride) gamesWithPlaytimeOverride += 1;
      }
    }
    // Seats, not accounts: a member is a name in a round, and most of them never
    // hold an account at all — which is the point of the app. The same person in
    // two rounds counts twice; there is no identity to deduplicate them by.
    members += r.members.length;
    maxGamesPerRound = Math.max(maxGamesPerRound, r.games.length);
    maxTagsPerRound = Math.max(maxTagsPerRound, (r.tags || []).length);
    let finishedHere = 0;
    for (const s of r.sessions) {
      sessions += 1;
      if (s.finished === true) sessionsFinished += 1;
      if (!counted) continue;
      adoptionSessions += 1;
      if (s.finished === true) finishedHere += 1;
      // „Wie war's?" (#1838): `verdicts` is ABSENT when nobody gave one, and
      // setVerdict prunes an emptied map, so present-and-non-empty is the test.
      if (isObject(s.verdicts) && Object.keys(s.verdicts).length) sessionsWithVerdicts += 1;
      // Points (#1630) and the automa (#1672) are absent keys too. The automa
      // may be stored without anyone's points, so the two are independent.
      if (isObject(s.scores) && Object.keys(s.scores).length) sessionsWithPoints += 1;
      if (isObject(s.automa)) sessionsWithAutoma += 1;
      // An imported play (#1665), by source; `importRef` is absent otherwise.
      const importSource = s.importRef && s.importRef.source;
      if (importSource === 'bgstats') sessionsImportedBgStats += 1;
      if (importSource === 'bgg') sessionsImportedBgg += 1;
      if (importSource === 'myludo') sessionsImportedMyludo += 1;
      if (sessionChildIds(s).length) continue; // a split parent: its tables count, it does not
      funnel.started += 1;
      if (sessionRaterCount(s) >= 2) funnel.rated += 1;
      if (s.chosenGameId) funnel.chosen += 1;
      if (s.finished === true) funnel.played += 1;
      if (s.finished === true && s.photo) funnel.photo += 1;
      if (sessionHasResult(s)) funnel.result += 1;
      if (s.cancelled === true) funnel.cancelled += 1;
    }
    if (counted) {
      if (finishedHere === 0) roundsByFinished.none += 1;
      else if (finishedHere === 1) roundsByFinished.one += 1;
      else roundsByFinished.many += 1;
    }
  }

  // Distinct rounds, not grants: a round shared with three people is one shared
  // round. Demo accounts cannot invite (demo.refuseDemoAccount), so the owner
  // filter is belt-and-braces — but it is the same filter as everywhere else.
  const sharedRounds = new Set(
    data.roundGrants
      .filter((g) => !isDemoTenant(g.ownerTenantId) && counts(g.ownerTenantId))
      .map((g) => g.roundId),
  );
  /* Chat (#1781) and session comments (#1782). A message carries its tenant on
     the row, so the demo filter and the exclusion read it directly — the same
     two the card's denominators took. Distinct ROUNDS with a round-level
     message, distinct SESSIONS with a comment: a busy thread is one round. */
  const chatRounds = new Set();
  const commentedSessions = new Set();
  let messagesLastWeek = 0;
  {
    const { since, until } = lastWeekWindow();
    for (const m of data.roundMessages || []) {
      if (isDemoTenant(m.tenantId) || !counts(m.tenantId)) continue;
      if (m.sessionId) commentedSessions.add(`${m.roundId}\u0000${m.sessionId}`);
      else chatRounds.add(m.roundId);
      // Stamps compared as TEXT, like every other line in the window.
      if (typeof m.createdAt === 'string' && m.createdAt >= since && m.createdAt <= until) messagesLastWeek += 1;
    }
  }
  /* Rounds that hold an invite link NOW (#1515). The table is global and
     carries the OWNER's tenant in the row. Rows are deleted on expiry (7 days),
     on a seat link's claim and on revoke, so "ever made a link" is not
     answerable from them — the card says „gültig". */
  const inviteLinkRounds = new Set(data.roundInviteLinks
    .filter((l) => !isDemoTenant(l.ownerTenantId) && counts(l.ownerTenantId))
    .map((l) => l.roundId));
  // Price watches (#680) are keyed by ACCOUNT, so they are filtered through the
  // card's own accounts — demo and exclusion in one.
  const adoptionUserIds = new Set(adoptionUsers.map((u) => u.id));
  const priceWatchers = new Set(data.priceWatches
    .filter((w) => adoptionUserIds.has(w.userId)).map((w) => w.userId));
  // Push subscriptions (#1785) are keyed by account too — the same filter.
  const pushSubscribers = new Set(pushStore.pushSubscriptionRows()
    .filter((s) => adoptionUserIds.has(s.userId)).map((s) => s.userId));

  // Accounts belonging to an excluded tenant, for the friendship filter below —
  // a friendship row carries two ACCOUNT ids and no tenant, exactly like the
  // demo exclusion beside it.
  const excludedUserIds = new Set(
    data.users.filter((u) => !counts(u.tenantId)).map((u) => u.id),
  );
  // #1783: direct messages carry two ACCOUNT ids and no tenant, so they take
  // the friendship filter: neither side a demo, neither side excluded.
  const dmCounts = (id) => !demoUserIds.has(id) && !excludedUserIds.has(id);
  const dmRows = directMessages.directMessageRows().filter((m) => dmCounts(m.userLo) && dmCounts(m.userHi));
  const dmPairs = new Set(dmRows.map((m) => `${m.userLo}|${m.userHi}`));
  const dmWindow = lastWeekWindow();
  const directMessagesLastWeek = dmRows.filter((m) => typeof m.createdAt === 'string'
    && m.createdAt >= dmWindow.since && m.createdAt <= dmWindow.until).length;

  return {
    accounts: {
      total: users.length,
      verified: users.filter((u) => u.emailVerified === true).length,
      disabled: users.filter((u) => u.disabled === true).length,
      /* How many have uploaded a Konto-Bild (#841). `u.avatar` is falsy for
         null, undefined AND '' — the Postgres side must use
         `coalesce(data->>'avatar', '') <> ''` to agree, because
         `is not null` would count a cleared-to-empty-string row that this does
         not (#941; the takedown path writes `avatar: null`). */
      withAvatar: users.filter((u) => !!u.avatar).length,
    },
    rounds: {
      total: rounds.length,
    },
    /* `activeGames`, `members` and `sessionsFinished` no longer appear on the
       operator card — #1124 dropped their tiles as inventory the operator cannot
       act on — but they are NOT dead: lib/public-stats.js's COUNTERS read
       exactly these three for the public landing counters (#564). Deleting them
       blanks that block silently, because an absent field simply fails its
       threshold. `games` and `sessions` stay as the adoption denominators. */
    content: {
      games, activeGames, members, sessions, sessionsFinished,
    },
    // AI apps connected and MCP calls made (#1898).
    mcp: mcpUsage.mcpFigures(adoptionUserIds),
    adoption: {
      roundsWithRetired, roundsWithCompleted, roundsWithWish, roundsWithGuestGame,
      roundsWithChat: chatRounds.size,
      roundsWithChallenge, roundsWithActiveChallenge, roundsWithDrawBoost, roundsWithMeasuredPlaytime, roundsImported,
      roundsWithInviteLink: inviteLinkRounds.size,
      gamesWithPurchasePrice, gamesLent, gamesWithScoreCategories, gamesWithPlaytimeOverride,
      sessionsWithComment: commentedSessions.size,
      sessionsWithVerdicts,
      sessionsWithPoints, sessionsWithAutoma,
      sessionsImported: sessionsImportedBgStats + sessionsImportedBgg + sessionsImportedMyludo,
      sessionsImportedBgStats, sessionsImportedBgg, sessionsImportedMyludo,
      accountsWithPasskey: adoptionUsers.filter((u) => Array.isArray(u.identities)
        && u.identities.some((i) => i && i.type === 'passkey')).length,
      accountsWithPriceWatch: priceWatchers.size,
      accountsWithPush: pushSubscribers.size,
      /* The card's own DENOMINATORS (#1174). Every share on „Funktionsnutzung"
         divides by one of these four rather than by `accounts.total`,
         `rounds.total` or `content.*`, which are instance-wide and would make a
         share exceed 100 % the moment a tenant is excluded. With
         ADMIN_EXCLUDE_TENANTS unset — the default, and what CI runs — each one
         equals its instance-wide twin. */
      accountsTotal: adoptionUsers.length,
      roundsTotal: adoptionRounds,
      gamesTotal: adoptionGames,
      sessionsTotal: adoptionSessions,
      /* bestätigt as an adoption-scoped twin (#1480), so the card's „Konten"
         total and its first line describe the same population as every share
         below them. `accounts.verified` stays instance-wide. */
      accountsVerified: adoptionUsers.filter((u) => u.emailVerified === true).length,
      /* Registered and never started anything (#1174) — the first stage of the
         funnel, one level up. Measured by TENANT, which is the only link that
         exists: an account creates rounds under its own tenant (#136). Where a
         tenant is shared (#138's invites), an invited account reads as settled
         because its tenant holds a round — the card's note says so rather than
         pretending to a per-account answer the data cannot give. */
      accountsWithoutRound: adoptionUsers.filter(
        (u) => !tenantsWithRound.has(u.tenantId || DEFAULT_TENANT),
      ).length,
      // The BG Stats hand-off (#485), which is OFF by default — so this is a
      // real opt-in count rather than an artefact of the registration default.
      accountsWithBgStats: adoptionUsers.filter((u) => u.bgStats === true).length,
      // „Einfacher Modus" (#1646): komplett, any feature hidden, and the
      // effective hide per feature — the reduction both backends share.
      ...(() => {
        const sm = tallySimpleMode(adoptionUsers.map((u) => u.simpleMode));
        return { accountsSimpleModeAll: sm.all, accountsSimpleModeAny: sm.any, accountsSimpleModeHidden: sm.hidden };
      })(),
      // The weekly quiz (#743): accounts that answered at least one question of
      // THIS week's round (the week key the quiz itself stores rounds under).
      accountsPlayedQuiz: (() => {
        const week = weekKey();
        const played = new Set(data.quizSubmissions.filter((q) => q.week === week).map((q) => q.userId));
        return adoptionUsers.filter((u) => played.has(u.id)).length;
      })(),
      funnel,
      roundsByFinished,
      lastWeek: lastWeekOf(adoptionUsers, rounds.filter((r) => counts(tenantOf(r))),
        data.roundGrants.filter((g) => !isDemoTenant(g.ownerTenantId) && counts(g.ownerTenantId)),
        data.friendships.filter((f) => !demoUserIds.has(f.requesterUserId)
          && !demoUserIds.has(f.addresseeUserId)
          && !excludedUserIds.has(f.requesterUserId)
          && !excludedUserIds.has(f.addresseeUserId)), messagesLastWeek, directMessagesLastWeek),
    },
    /* Which design accounts wear (#1201) — the per-user successor of #941's
       per-round histogram. One group per account; lib/account-design.js does
       the resolving and the counting for both backends. */
    designAdoption: tallyDesignAdoption(adoptionUsers.map((u) => ({
      design: u.design,
      answered: Boolean(u.designChooserSeen),
      n: 1,
    }))),
    social: {
      sharedRounds: sharedRounds.size,
      invitationsOpen: data.invitations
        .filter((i) => i.status === 'pending'
          && !isDemoTenant(i.ownerTenantId) && counts(i.ownerTenantId)).length,
      // Accepted only — a pending request is not a friendship. Filtered by
      // account rather than tenant: a friendship row carries neither.
      friendships: data.friendships.filter((f) => f.status === 'accepted'
        && !demoUserIds.has(f.requesterUserId) && !demoUserIds.has(f.addresseeUserId)
        && !excludedUserIds.has(f.requesterUserId)
        && !excludedUserIds.has(f.addresseeUserId)).length,
      // #1783: accepted friendships whose pair has exchanged at least one
      // direct message — the parentless card's first share.
      friendshipsWithMessages: data.friendships.filter((f) => f.status === 'accepted'
        && dmCounts(f.requesterUserId) && dmCounts(f.addresseeUserId)
        && dmPairs.has(f.requesterUserId <= f.addresseeUserId
          ? `${f.requesterUserId}|${f.addresseeUserId}` : `${f.addresseeUserId}|${f.requesterUserId}`)).length,
    },
    // The highest value anyone currently holds against each quota ceiling, so
    // the card can show how close the instance is to refusing someone. Keyed
    // exactly like lib/quota.js's ceilings so the panel can zip the two.
    peaks: {
      roundsPerTenant: maxRoundsPerTenant,
      gamesPerRound: maxGamesPerRound,
      tagsPerRound: maxTagsPerRound,
      // #1781: the fullest tenant's chat, demo tenants excluded like every peak.
      messagesPerTenant: (() => {
        const per = new Map();
        for (const m of data.roundMessages || []) {
          if (!isDemoTenant(m.tenantId)) per.set(m.tenantId, (per.get(m.tenantId) || 0) + 1);
        }
        let max = 0;
        for (const n of per.values()) max = Math.max(max, n);
        return max;
      })(),
      // #1774: the tenant holding the most session photos, against
      // MAX_PHOTOS_PER_TENANT. Demo tenants excluded like every peak.
      photosPerTenant: (() => {
        const per = new Map();
        for (const r of data.rounds) {
          const tid = tenantOf(r);
          if (isDemoTenant(tid)) continue;
          const n = r.sessions.filter((x) => x.photo).length;
          if (n) per.set(tid, (per.get(tid) || 0) + n);
        }
        let max = 0;
        for (const n of per.values()) max = Math.max(max, n);
        return max;
      })(),
    },
  };
}

/* ------------------------- Public game aggregates --------------------------- */
/*
 * Per-provider-game totals behind the public statistics block (#564): how many
 * distinct tenants own a game, how often it was played in the current calendar
 * week/month/year, and the rating mass it has collected. GLOBAL (cross-tenant),
 * so it stays out of TENANT_METHODS — but unlike every other global method it is reached
 * from a PUBLIC route, so it must return only aggregates and nothing that could
 * identify a tenant, a round or a person.
 *
 * IT RETURNS RAW, UNRESOLVED ROWS keyed by the provider link, never a title:
 * `game.title` is free text a user typed, and no user-authored byte may reach
 * the public landing page. lib/public-stats.js resolves the display name from
 * the provider afterwards, which is what makes abuse structurally impossible
 * rather than a moderation duty.
 *
 * Grouping is on `(provider, externalId)` because that pair IS the identity
 * today: since #744 BoardGameGeek is the only provider, and a BGG thing id is
 * stable per game (its editions are a sub-resource of the same item, so neither
 * #519 nor #518 moves it). Games linked to the four retired storefronts keep
 * their rows and are grouped here like any other, but no module can resolve
 * their titles any more, so lib/public-stats.js drops them — as it does anything
 * whose provider has left the registry.
 *
 * Demo tenants are excluded from everything, for the reason instanceMetrics
 * excludes them (#427): a tourist must not shape the public numbers.
 *
 * `now` is an argument rather than a Date.now() call so the three play periods
 * are deterministic for a test.
 */
// The provider link a game is grouped by, or null when it has none (a hand-typed
// game). The map key is the JSON of the pair rather than a joined string, so no
// separator can collide with a provider id or an external id containing it.
function sourceKeyOf(game) {
  const source = game && game.source;
  const provider = source && source.provider ? String(source.provider) : '';
  const externalId = source && source.externalId ? String(source.externalId) : '';
  if (!provider || !externalId) return null;
  return { id: JSON.stringify([provider, externalId]), provider, externalId };
}

async function publicGameAggregates(now = new Date().toISOString()) {
  // CALENDAR periods on the Europe/Berlin clock, not rolling day counts (#964):
  // the cards are labelled „diese Woche / diesen Monat / dieses Jahr", and a
  // window of the last 7/30/365 days describes a different period on every date
  // that is not a Monday / the 1st / January 1st. Derived in lib/calendar-periods.js
  // rather than here because the Postgres backend needs the identical boundary
  // and test/support/repo-contract.js compares the two.
  const period = periodBoundaries(now);
  // ISO-8601 compared as TEXT, the idiom instanceMetrics and the demo predicates
  // already use: it sorts lexicographically, so a string compare is a correct
  // time compare, and a session carrying no date simply never lands in a window.
  //
  // `all` is an ALL-TIME count and its cutoff is the empty string, which every
  // string sorts at or above — so it needs no branch of its own here and stays
  // provably the same walk as the three real windows. The Postgres side spells
  // it `count(*)`, which is the same set for the same reason: `playedAt` is
  // coalesced to '' there, so the filter admits every row. It feeds the
  // all-time „Dauerbrenner" card (#1035). It fed the Spielwirbel-Score's play
  // lift too until #1329, which gave the lift its own count (`plays.lift`,
  // below) because the Regal also counts plays that were never finished.
  const windows = { week: period.week, month: period.month, year: period.year, all: '' };

  const rows = new Map();
  const rowFor = (key) => {
    let row = rows.get(key.id);
    if (!row) {
      row = {
        provider: key.provider,
        externalId: key.externalId,
        // TWO owner counts, because the card DISPLAYS one and is GATED on the
        // other (#564). `shelves` is what "in N Regalen" means literally — a
        // round has one Regal, and a family running three rounds really does
        // have the game on three shelves. `owners` is distinct ACCOUNTS, which
        // is what the threshold uses, so those three rounds cannot put a game
        // on the podium by themselves. Same count-plus-spread shape as the play
        // metrics below.
        shelves: new Set(),
        owners: new Set(),
        // `lastAt` is the newest `createdAt` among the plays a window counted
        // (#1648) — null until one is — and orders a tie on the Discover play
        // cards: equal counts, the game that reached the number first.
        plays: {
          week: { count: 0, tenants: new Set(), lastAt: null },
          month: { count: 0, tenants: new Set(), lastAt: null },
          year: { count: 0, tenants: new Set(), lastAt: null },
          all: { count: 0, tenants: new Set(), lastAt: null },
          lift: { count: 0, tenants: new Set(), adj: 0 },
        },
        // `evenings` (#1721): one histogram per session that rated the game, so
        // the shelf score can count EVENINGS the way the Regal does. Still pure
        // scale — lib/public-stats.js applies the curve to each in JS.
        ratings: { tiles: TILE_VALUE.map(() => 0), count: 0, tenants: new Set(), evenings: [] },
      };
      rows.set(key.id, row);
    }
    return row;
  };

  for (const round of data.rounds) {
    const tenant = tenantOf(round);
    if (isDemoTenant(tenant)) continue;

    // Game id -> provider key, so the session walks below can attribute a play
    // or a rating without re-scanning the shelf per session.
    const linked = new Map();
    for (const g of round.games) {
      const key = sourceKeyOf(g);
      if (!key) continue;
      linked.set(g.id, key);
      // A WISH is a game the round does not own (.claude/rules/active-games-filter-sites.md),
      // so it must not count toward "most owned". Retired and completed games do
      // count: they are still on the shelf, just not in the active list.
      // A guest game (#1681) is a visitor's box, not the round's either.
      if (g.wish !== true && g.guestGame !== true) {
        const row = rowFor(key);
        row.owners.add(tenant);
        row.shelves.add(round.id);
      }
    }
    if (!linked.size) continue;

    for (const s of round.sessions) {
      // A PLAY is a finished session and the game it settled on, dated by
      // `createdAt` — when the evening WAS, which is what every other surface
      // shows (#1059). Deliberately NOT `finishedAt`: finishSession rewrites
      // that on every winner-chip tap, so a correction weeks later would drag
      // the play into the current week and month while the Chronik entry stays
      // put. No fallback either — every creation path writes `createdAt`, and
      // the empty string keeps a stamp-less row out of the calendar windows
      // while still counting in `all`.
      /* The LIFT count (#1329) is a different set: the Regal's `playCounts`
         (public/js/vote-score.js) — every NON-CANCELLED session with a
         `chosenGameId`, finished or not — so the Discover score's play lift is
         the shelf's by construction. The period counts above stay
         finished-only; they are "most played" tiles, not a score.

         A split evening is not counted twice: its parent never carries a
         `chosenGameId` (lib/routes/sessions.js refuses both `/choice` and
         `/split` once the other has happened), so only the child tables count,
         once each — exactly as `playCounts` reads them. */
      if (!s.cancelled && s.chosenGameId) {
        const key = linked.get(s.chosenGameId);
        if (key) {
          const row = rowFor(key);
          row.plays.lift.count += 1;
          row.plays.lift.tenants.add(tenant);
          // Spelled count x PICK_VALUE + sum(value - PICK_VALUE), the Postgres
          // form, so the two backends add the same terms.
          row.plays.lift.adj += liftPlayValue(round, s) - PICK_VALUE;
        }
      }
      if (s.finished === true && s.chosenGameId) {
        const key = linked.get(s.chosenGameId);
        if (key) {
          const playedAt = String(s.createdAt || '');
          const row = rowFor(key);
          for (const [name, cutoff] of Object.entries(windows)) {
            if (playedAt >= cutoff) {
              const w = row.plays[name];
              w.count += 1;
              w.tenants.add(tenant);
              if (w.lastAt === null || playedAt > w.lastAt) w.lastAt = playedAt;
            }
          }
        }
      }
      // This session's histogram per game, appended to the row's `evenings`
      // once the session's votes have all been read.
      //
      // Votes AND „Wie war's?" verdicts (#1838) — both rate the game, so both
      // land in the histogram and `count`; only a vote joins the session's
      // EVENING histogram, since a verdict reaches the score through the lift
      // above. The Postgres side tags the two the same way (`person.kind`).
      const tonight = new Map();
      const blobs = [['vote', s.votes], ['verdict', s.verdicts]];
      for (const [kind, blob] of blobs) for (const perPerson of Object.values(blob && typeof blob === 'object' ? blob : {})) {
        for (const [gameId, vote] of Object.entries(perPerson || {})) {
          // Only a vote landing on an actual TILE is counted, so the histogram,
          // `count` and `tenants` are all over one set and `count` can never
          // disagree with the buckets it totals. The Postgres side spells the
          // same admission test in SQL, over the same 1–5 tiles — keep the two
          // together. A fractional rating is not a tile the vote card can
          // produce, and it is skipped here for the same reason `scoreRatings`
          // skips it rather than interpolating a step function.
          const rating = vote && typeof vote === 'object' ? vote.rating : null;
          if (tileValue(rating) === null) continue;
          const key = linked.get(gameId);
          if (!key) continue;
          const row = rowFor(key);
          row.ratings.tiles[rating] += 1;
          row.ratings.count += 1;
          row.ratings.tenants.add(tenant);
          if (kind !== 'vote') continue;
          let hist = tonight.get(row);
          if (!hist) { hist = TILE_VALUE.map(() => 0); tonight.set(row, hist); }
          hist[rating] += 1;
        }
      }
      tonight.forEach((hist, row) => row.ratings.evenings.push(hist));
    }
  }

  return [...rows.values()].map((row) => ({
    provider: row.provider,
    externalId: row.externalId,
    shelves: row.shelves.size,
    owners: row.owners.size,
    plays: {
      ...Object.fromEntries(['week', 'month', 'year', 'all'].map((w) => [w, {
        count: row.plays[w].count, tenants: row.plays[w].tenants.size, lastAt: row.plays[w].lastAt,
      }])),
      lift: {
        count: row.plays.lift.count,
        tenants: row.plays.lift.tenants.size,
        sum: row.plays.lift.count * PICK_VALUE + row.plays.lift.adj,
      },
    },
    ratings: {
      tiles: row.ratings.tiles.slice(),
      count: row.ratings.count,
      tenants: row.ratings.tenants.size,
      evenings: row.ratings.evenings.map((h) => h.slice()).sort(compareTileHistograms),
    },
  }));
}

/*
 * Every FINISHED, provider-linked play dated before `before`, one row each —
 * the raw material of the Discover past-winners lists (#1732). Same play
 * definition as publicGameAggregates' period counts (finished, dated by
 * `createdAt`, demo tenants out), so a past week's winner is decided by the
 * rule that decided its card while the week was running.
 *
 * ONE ROW PER PLAY rather than a per-period aggregate, deliberately: the week
 * and month a play belongs to are Europe/Berlin calendar facts, and deriving
 * them in SQL would put a second implementation of that calendar beside
 * lib/calendar-periods.js — the one thing .claude/rules/server-computed-calendar-periods.md
 * §2 says not to do. lib/public-stats-more.js buckets the rows in JS instead.
 *
 * The tenant id is returned for the distinct-tenant floors and never leaves
 * the server; a play with no `createdAt` cannot be placed in any period and is
 * skipped.
 */
async function publicPlayHistory(before) {
  const out = [];
  for (const round of data.rounds) {
    const tenant = tenantOf(round);
    if (isDemoTenant(tenant)) continue;
    const linked = new Map();
    for (const g of round.games) {
      const key = sourceKeyOf(g);
      if (key) linked.set(g.id, key);
    }
    if (!linked.size) continue;
    for (const s of round.sessions) {
      if (s.finished !== true || !s.chosenGameId) continue;
      const key = linked.get(s.chosenGameId);
      const playedAt = String(s.createdAt || '');
      if (!key || !playedAt || !(playedAt < before)) continue;
      out.push({ provider: key.provider, externalId: key.externalId, tenant, playedAt });
    }
  }
  return out;
}

/* ------------------------------- Round chat --------------------------------- */
/*
 * One message thread per round (#1781). Messages are ROUND DATA, so the
 * tenant-first methods filter by the owning round's tenant exactly like every
 * other round child; they live in a top-level `data.roundMessages` array rather
 * than on the round object so the round snapshot (`getRound`) never carries the
 * thread — it is paged on its own. `data.roundMessageReads` is the per-account
 * read marker, global like the Postgres table it mirrors.
 *
 * `seq` is a monotonic counter persisted in `data.roundMessageSeq`, NOT derived
 * from the array: deleting the newest message would otherwise hand its seq to
 * the next one, and a reader whose marker already sat at that value would see a
 * fresh message as read.
 */

const ensureChatStores = () => {
  if (!Array.isArray(data.roundMessages)) data.roundMessages = [];
  if (!Array.isArray(data.roundMessageReads)) data.roundMessageReads = [];
  if (typeof data.roundMessageSeq !== 'number') data.roundMessageSeq = 0;
};

// The stored row minus its scoping metadata — the shape both backends return.
const messageOut = (m) => {
  const out = { id: m.id, seq: m.seq, authorUserId: m.authorUserId, text: m.text, createdAt: m.createdAt };
  if (m.editedAt) out.editedAt = m.editedAt;
  // #1782: a comment on one session. Absent on a round-level message, never
  // null, matching the Postgres column read back through messageRow.
  if (m.sessionId) out.sessionId = m.sessionId;
  return out;
};

const ownedRound = (tenant, rid) => data.rounds.find((r) => r.id === rid && tenantOf(r) === tenant);

// A page of the thread, oldest first. `before` (a seq) pages backwards from the
// newest; `hasMore` says whether older messages remain. null = no such round —
// or, with `sessionId` (#1782), no such session in it. Without `sessionId` the
// page is the WHOLE round's conversation, session comments included: the Chat
// tab shows them too, which is what keeps its one read marker honest.
async function listRoundMessages(tenant, rid, { before = null, limit = 50, sessionId = null } = {}) {
  ensureChatStores();
  const round = ownedRound(tenant, rid);
  if (!round) return null;
  if (sessionId != null && !round.sessions.some((x) => x.id === sessionId)) return null;
  const thread = data.roundMessages.filter((m) => m.roundId === rid
    && (sessionId == null || m.sessionId === sessionId)
    && (before == null || m.seq < before));
  const page = thread.slice(-limit);
  return { messages: page.map(messageOut), hasMore: thread.length > page.length };
}

async function createRoundMessage(tenant, rid, { authorUserId, text, at, sessionId = null }) {
  ensureChatStores();
  const round = ownedRound(tenant, rid);
  if (!round) return null;
  if (sessionId != null && !round.sessions.some((x) => x.id === sessionId)) return null;
  data.roundMessageSeq += 1;
  const row = { id: id(), tenantId: tenant, roundId: rid, authorUserId, text, createdAt: at, seq: data.roundMessageSeq };
  if (sessionId != null) row.sessionId = sessionId;
  data.roundMessages.push(row);
  saveData();
  return messageOut(row);
}

const findMessage = (tenant, rid, mid) =>
  data.roundMessages.find((m) => m.id === mid && m.roundId === rid && m.tenantId === tenant);

async function getRoundMessage(tenant, rid, mid) {
  ensureChatStores();
  const m = findMessage(tenant, rid, mid);
  return m ? messageOut(m) : null;
}

async function updateRoundMessage(tenant, rid, mid, { text, editedAt }) {
  ensureChatStores();
  const m = findMessage(tenant, rid, mid);
  if (!m) return null;
  m.text = text;
  m.editedAt = editedAt;
  saveData();
  return messageOut(m);
}

async function deleteRoundMessage(tenant, rid, mid) {
  ensureChatStores();
  const idx = data.roundMessages.findIndex((m) => m.id === mid && m.roundId === rid && m.tenantId === tenant);
  if (idx === -1) return null;
  const [removed] = data.roundMessages.splice(idx, 1);
  saveData();
  return messageOut(removed);
}

// The tenant's stored messages, for the per-tenant cap (lib/quota.js) — or one
// author's share of them when `authorUserId` is given.
async function countRoundMessages(tenant, authorUserId = null) {
  ensureChatStores();
  return data.roundMessages.filter((m) => m.tenantId === tenant
    && (authorUserId == null || m.authorUserId === authorUserId)).length;
}

// Every message one author wrote in ONE round; returns how many went.
async function deleteRoundMessagesByAuthor(tenant, rid, authorUserId) {
  ensureChatStores();
  const before = data.roundMessages.length;
  dropChatRows((m) => m.tenantId === tenant && m.roundId === rid && m.authorUserId === authorUserId);
  const removed = before - data.roundMessages.length;
  if (removed) saveData();
  return removed;
}

// The newest seq per round among messages someone ELSE wrote — what the unread
// dot compares against the caller's marker. Own messages never make a thread
// unread. Rounds with no such message are absent from the answer.
async function roundMessageHeads(tenant, roundIds, exceptUserId) {
  ensureChatStores();
  const want = new Set(roundIds);
  const heads = {};
  for (const m of data.roundMessages) {
    if (m.tenantId !== tenant || !want.has(m.roundId) || m.authorUserId === exceptUserId) continue;
    if (!(m.roundId in heads) || m.seq > heads[m.roundId]) heads[m.roundId] = m.seq;
  }
  return heads;
}

// Global, keyed by account: the caller has already been authorised for `rid`
// by the route. Only ever moves FORWARD, so a stale tab cannot un-read a thread.
async function markRoundMessagesRead(userId, rid, seq) {
  ensureChatStores();
  const row = data.roundMessageReads.find((r) => r.userId === userId && r.roundId === rid);
  if (row) {
    if (seq <= row.lastSeq) return row.lastSeq;
    row.lastSeq = seq;
  } else {
    data.roundMessageReads.push({ userId, roundId: rid, lastSeq: seq });
  }
  saveData();
  return seq;
}

async function getRoundMessageReads(userId) {
  ensureChatStores();
  const out = {};
  for (const r of data.roundMessageReads) if (r.userId === userId) out[r.roundId] = r.lastSeq;
  return out;
}

// How many messages in ONE round someone other than `userId` wrote after
// `afterSeq` — the count the chat inbox item states (#1784). Same filter as
// roundMessageHeads, so the item and the unread dot cannot disagree on what is
// unread. 0 for a round outside the tenant.
async function countUnreadRoundMessages(tenant, rid, userId, afterSeq) {
  ensureChatStores();
  return data.roundMessages.filter((m) => m.tenantId === tenant && m.roundId === rid
    && m.authorUserId !== userId && m.seq > afterSeq).length;
}

// How many comments each session of a round carries (#1782) — the Chronik
// row's badge. Sessions without any are absent from the answer.
async function countSessionMessages(tenant, rid) {
  ensureChatStores();
  const out = {};
  for (const m of data.roundMessages) {
    if (m.tenantId !== tenant || m.roundId !== rid || !m.sessionId) continue;
    out[m.sessionId] = (out[m.sessionId] || 0) + 1;
  }
  return out;
}

// The oldest message someone other than `userId` wrote after `afterSeq` that is
// NOT a comment on `sessionId` — or null. A session's own view may mark the
// round's one marker read only up to just below this (#1782): everything at or
// under the marker must have been SHOWN somewhere, and the session view shows
// only its own thread. Same author filter as countUnreadRoundMessages.
async function firstUnreadOutsideSession(tenant, rid, userId, afterSeq, sessionId) {
  ensureChatStores();
  let first = null;
  for (const m of data.roundMessages) {
    if (m.tenantId !== tenant || m.roundId !== rid || m.authorUserId === userId) continue;
    if (m.seq <= afterSeq || m.sessionId === sessionId) continue;
    if (first == null || m.seq < first) first = m.seq;
  }
  return first;
}

// Comments whose session is gone from the round (#1782). The Postgres FK
// cascades; here every path that drops a session row calls this afterwards.
const dropOrphanSessionMessages = (round) => {
  if (!Array.isArray(data.roundMessages)) return;
  const live = new Set(round.sessions.map((x) => x.id));
  dropChatRows((m) => m.roundId === round.id && m.sessionId && !live.has(m.sessionId));
};

// Operator lookup of one message by id, across every tenant (a notice names a
// message, not a tenant). Read-only; the removal below is a separate call.
async function findRoundMessage(mid) {
  ensureChatStores();
  const m = data.roundMessages.find((x) => x.id === mid);
  if (!m) return null;
  const round = data.rounds.find((r) => r.id === m.roundId);
  return { ...messageOut(m), tenantId: m.tenantId, roundId: m.roundId, roundName: round ? round.name : null };
}

async function removeRoundMessage(mid) {
  const found = await findRoundMessage(mid);
  if (!found) return null;
  await deleteRoundMessage(found.tenantId, found.roundId, mid);
  return found;
}

// Drop every chat row of the rounds `keep` rejects — deleteRound and erasure.
const dropChatRows = (gone) => {
  ensureChatStores();
  for (let i = data.roundMessages.length - 1; i >= 0; i -= 1) {
    if (gone(data.roundMessages[i])) data.roundMessages.splice(i, 1);
  }
};
const dropReadRows = (gone) => {
  ensureChatStores();
  for (let i = data.roundMessageReads.length - 1; i >= 0; i -= 1) {
    if (gone(data.roundMessageReads[i])) data.roundMessageReads.splice(i, 1);
  }
};

// No-ops: the JSON backend needs no async setup or teardown (match postgres.js).
async function init() {}
async function end() {}

// Readiness probe for /readyz (#462): resolves when the backend can serve, and
// REJECTS when it cannot — the rejection is the signal, so never catch in here.
// A GLOBAL method (no tenant argument), so it must stay out of TENANT_METHODS.
//
// Trivially ok on this backend: the whole dataset is the in-memory `data`
// object, loaded once at require time, so if this module is callable at all the
// store is there. Asserting on `data` keeps it a real check rather than a bare
// `return true` that would stay green if loading ever became lazy and failed.
async function ping() {
  if (!data || typeof data !== 'object') throw new Error('store not loaded');
  return true;
}

module.exports = {
  // Direct messages (#1783) — global, keyed by an account pair.
  ...directMessages.api,
  // Web push (#1785) — global, keyed by account.
  ...pushStore.api,
  // OAuth for the MCP server (#1898) — global, keyed by account.
  ...oauthStore.api,
  ...mcpUsage.api,
  init,
  end,
  instanceMetrics,
  publicGameAggregates,
  publicPlayHistory,
  ping,
  listRounds,
  listRoundSummaries,
  getRoundSummary,
  getRoundMeta,
  getSession,
  getGame,
  findGamesByBggId,
  getRound,
  createRound,
  importRound,
  renameRound,
  deleteRound,
  createUser,
  getUserById,
  getUserByTenant,
  getUserByEmail,
  getUserByUsername,
  getUserByCredentialId,
  getUserAvatars,
  updateUser,
  deleteUser,
  listUsers,
  clearExpiredPendingEmails,
  countLiveDemoUsers,
  countLiveDemoUsersByIp,
  listExpiredDemoUsers,
  listStaleUnverifiedUsers,
  findImageOwner,
  listGameImages,
  referencedImages,
  databaseSize,
  findRoundOwner,
  tenantSummary,
  roundContent,
  redactText,
  takedownImage,
  exportTenant,
  exportAccountData,
  eraseAccount,
  logModeration,
  listAdminPasskeys,
  addAdminPasskey,
  updateAdminPasskey,
  removeAdminPasskey,
  createAdminSession,
  getAdminSession,
  deleteAdminSession,
  deleteAdminSessionsForPasskey,
  purgeModerationLog,
  listModeration,
  countModeration,
  moderationActions,
  getModeration,
  markModerationStatement,
  createFeedback,
  listFeedback,
  countFeedback,
  deleteFeedback,
  createContactNotice,
  listContactNotices,
  countContactNotices,
  setContactNoticeStatus,
  getContactNotice,
  deleteContactNotice,
  addInboxItem,
  listInbox,
  markInboxRead,
  dismissInboxItem,
  createGrant,
  listGrantsForUser,
  listGrantsForRound,
  updateGrantRole,
  deleteGrant,
  createSessionVoteLink,
  findSessionVoteLink,
  deleteSessionVoteLink,
  deleteExpiredSessionVoteLinks,
  joinRound,
  claimMemberSeat,
  listPriceWatches,
  getPriceWatch,
  createPriceWatch,
  updatePriceWatch,
  deletePriceWatch,
  listDuePriceWatches,
  claimPriceWatch,
  recordPriceWatchCheck,
  getQuizRound,
  listQuizRounds,
  createQuizRound,
  claimQuizAnnouncement,
  getQuizSubmission,
  listQuizSubmissions,
  recordQuizAnswer,
  listQuizPlayers,
  putQuizRoundItem,
  putChatInboxItem,
  removeChatInboxItem,
  purgeQuizBefore,
  listQuizWeekAnswers,
  setQuizRoundStats,
  createRoundInviteLink,
  findRoundInviteLink,
  listRoundInviteLinks,
  deleteRoundInviteLink,
  deleteExpiredRoundInviteLinks,
  replaceCorpus,
  corpusStats,
  listGameScoringSettings,
  getGameScoringSetting,
  putGameScoringSetting,
  deleteGameScoringSetting,
  gameScoringRounds,
  gameRecordSources,
  listGameRecords,
  replaceGameRecords,
  listScoreReviews,
  putScoreReview,
  deleteScoreReviews,
  listGameCategorySettings,
  getGameCategorySetting,
  putGameCategorySetting,
  deleteGameCategorySetting,
  gameCategoryRounds,
  getCorpusEntries,
  listCorpusEntries,
  listCorpusPending,
  updateCorpusEntries,
  upsertBggLinks,
  getBggLinks,
  putLastPrice,
  getLastPrice,
  deleteExpiredLastPrices,
  createInvitation,
  getInvitation,
  listInvitationsForRound,
  resolveInvitation,
  createFriendRequest,
  listFriendships,
  acceptFriendRequest,
  deleteFriendshipById,
  addFeedEvent,
  listFeedEvents,
  purgeExpiredFeedEvents,
  createMember,
  updateMember,
  retireMember,
  deleteMember,
  createGame,
  createGames,
  updateGame,
  setGameProviderInfo,
  setGameProviderInfoMany,
  fillGameCards,
  setGameExpansions,
  retireGame,
  setGameLoan,
  completeGame,
  wishGame,
  releaseGuestGame,
  acquireWishExpansion,
  deleteGame,
  retireGames,
  setGameOwners,
  setGameTags,
  deleteGames,
  moveGames,
  copyGames,
  isImageReferenced,
  createSession,
  importSessions,
  saveSessionResults,
  saveSessionPersonVotes,
  closeSessionVoting,
  setSessionChoice,
  finishSession,
  setSessionDate,
  setSessionScores,
  setSessionDuration,
  setSessionVerdict,
  cancelSession,
  removeSessionGame,
  removeSessionPerson,
  restoreSessionPerson,
  setSessionTableProposals,
  splitSession,
  deleteSession,
  setSessionPhoto,
  countSessionPhotos,
  listActivities,
  deleteActivity,
  setBackground,
  setMarker,
  setDrawBoost,
  setMeasuredPlaytime,
  setChallenge,
  addTag,
  dismissRecommendation,
  undismissRecommendation,
  updateTag,
  reorderTags,
  createSavedFilter,
  updateSavedFilter,
  reorderSavedFilters,
  deleteSavedFilter,
  deleteTag,
  // Round chat (#1781).
  listRoundMessages,
  createRoundMessage,
  getRoundMessage,
  updateRoundMessage,
  deleteRoundMessage,
  countRoundMessages,
  deleteRoundMessagesByAuthor,
  roundMessageHeads,
  markRoundMessagesRead,
  getRoundMessageReads,
  countUnreadRoundMessages,
  countSessionMessages,
  firstUnreadOutsideSession,
  findRoundMessage,
  removeRoundMessage,
};
