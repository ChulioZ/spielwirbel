'use strict';

/*
 * Data-access layer — PostgreSQL backend (issue #127; Knex since #211).
 *
 * Selected by ./index.js when DATABASE_URL is set. Implements the exact same
 * async contract as ./json.js (the documented shape lives there), so routes are
 * unchanged whichever backend runs. This is the stateless-app-tier persistence
 * the production roadmap needs (docs/production-readiness.md §3).
 *
 * Query building + schema migrations go through **Knex** (issue #211): the
 * fluent builder replaces the hand-written parameterized SQL (and its JSONB
 * footguns), and versioned migration files under ./migrations replace the old
 * inline `CREATE TABLE IF NOT EXISTS` template re-run on every boot. The knex
 * instance is built from the shared ../../knexfile.js (same config the CLI uses).
 *
 * Storage shape — a table per top-level entity, one row each, with the "messy"
 * nested bits kept as JSONB (votes maps, gameIds/winnerIds arrays, activity
 * payloads, the design) exactly as the roadmap sanctions ("JSONB where that's
 * genuinely simpler, need not fully normalize on day one"):
 *   rounds(id, tenant_id, name, background jsonb, marker smallint, tags jsonb,
 *          dismissed_recommendations jsonb, saved_filters jsonb, draw_boost boolean, measured_playtime boolean,
 *          challenge jsonb, challenge_history jsonb, imported_from text)
 *   members / games / sessions / activities (id, round_id -> rounds ON DELETE
 *   CASCADE, tenant_id, data jsonb)  — `data` holds every field except
 *   id/round_id.
 * `seq bigserial` preserves insertion order (arrays in the JSON model are
 * ordered).
 *
 * Tenancy (issue #136) — two independent layers, so a slip in one can't leak:
 *  1. App layer: every round-scoped method takes the tenant first and every
 *     statement filters/writes `tenant_id` explicitly (children carry it
 *     denormalized so a guessed round_id+child_id can't cross tenants).
 *  2. Row-Level Security: the round tables ENABLE + FORCE row level security
 *     with policies comparing tenant_id to the per-transaction setting
 *     `app.tenant_id`. Every tenant-scoped statement runs inside a transaction
 *     that sets it (tx/qt below). FORCE means even the table owner (the role
 *     Railway/CI connect as) is subject; `current_setting(..., true)` yields
 *     NULL when unset, so a query outside tx/qt sees NO rows — fail-closed,
 *     never fail-open.
 * The users table is NOT tenant-scoped: users are the identity layer (looked up
 * by email at login, before any tenant is known) and carry their tenantId in
 * `data` instead.
 *
 * Conventions:
 *  - Reads assemble plain objects fresh from the rows (like a DB snapshot), so a
 *    caller mutating a returned object never touches the store — same contract as
 *    the JSON backend.
 *  - Every value written to a JSONB column is passed through `J` (JSON.stringify),
 *    NOT as a raw JS value. Knex/pg serialize a plain object to JSON fine but turn
 *    a JS ARRAY into a Postgres array literal — corrupting `tags` (an array) and
 *    any array payload. Stringifying uniformly sidesteps the footgun; pg casts
 *    the text to jsonb on assignment.
 *  - JSONB reads come back already parsed (pg's jsonb parser -> JS objects).
 *  - Not-found -> `null`; never throws for it. SQL/connection errors do reject
 *    and reach the central error handler (Express 5 forwards them).
 */

const crypto = require('crypto');
const knex = require('knex')(require('../../knexfile'));
const { ERASURE_ACTIONS } = require('../erasure-actions');
const { markerIndexFromId } = require('../../public/js/round-marker');
// The demo classifier lives in its own dependency-free leaf module: lib/demo.js
// requires the repo, so requiring it back from here would be a cycle.
const { DEMO_TENANT_PREFIX } = require('../demo-tenant');
// Which tenants the Funktionsnutzung card leaves out (#1174). Read per call —
// see the module header for why it must not be cached.
const { excludedTenants } = require('../admin-exclusions');
const { lastWeekWindow } = require('../last-week');
// The design tile's tally (#1201), shared with the JSON backend — one fold, so
// the two cannot resolve a stored design differently.
const { tallyDesignAdoption } = require('../account-design');

// Calendar week/month/year boundaries for publicGameAggregates (#964) — the
// same derivation the JSON backend uses, so the two cannot disagree.
const { periodBoundaries, weekKey } = require('../calendar-periods');
// The session activity log (#209): appended inside withSession, so the entry
// is written by the same read-modify-write that persists what it records.
const { pushSessionEvents } = require('../session-events');
const { mergePersonColumn } = require('../session-votes');
// Reads hand back a round's sessions by date (#1616).
const { sortSessionsByDate } = require('../../public/js/session-order');
// The finish transition's timer stamp (#1770), shared with the other backend.
const { settlePlayDuration } = require('../../public/js/session-duration');
// The removal rules both backends apply (#1538).
const { removePersonFromSession, restorePersonToSession } = require('../session-remove-person');
// The provider-sourced field shape, shared with the JSON backend, the games
// route and the lazy backfill so no copy can decide on its own whether an empty
// answer erases a stored value (.claude/rules/provider-info-is-a-field-set.md).
const { assignProviderInfo } = require('../../public/js/provider-info-fields');
// The title fold a file import dedupes by (#1758), the same one the client
// previews with — a second fold here could disagree about what is a duplicate.
const { foldTitle } = require('../../public/js/lookup-score');
const { scoreCategoryList, activeScoreCategories } = require('../../public/js/point-records');
const { importGame, copyGame, importTags, mergeTagsInto } = require('./import-copy');
const { cardPatch } = require('./card-patch');
const { twinRow, sortTwins } = require('./game-twins');
// The saved-filter list operations (#1328) — the same functions the JSON backend
// runs, here inside the FOR UPDATE that holds the list.
const {
  insertSavedFilter, renameSavedFilter, removeSavedFilter, permuteSavedFilters,
} = require('./saved-filters');
// See the JSON backend's deleteMember: the palette is needed to freeze the
// colours a removed row would otherwise shift.
const { MEMBER_COLORS } = require('../../public/js/member-colors');
// One shared cutoff for the #779 cover backfill, so the two backends cannot
// disagree about which rows are still owed a re-ask.
const { COVER_BACKFILL_BEFORE } = require('./corpus-backfill');
const { normalizeLinkRows, normalizeLinkQuery, emptyLinkAnswer } = require('./bgg-links-rows');
const { compareTileHistograms } = require('./tile-histograms');
const { liftPlayValue, PICK_VALUE } = require('./lift-play-value');
const { setVerdict, dropVerdicts } = require('./verdicts');
// „Einfacher Modus" (#1646): the per-feature figures, reduced by the shared tally.
const { tallySimpleMode } = require('../../public/js/simple-mode');
// Which of an import batch's new seats and games its surviving sessions name (#1665).
const { importReferenced } = require('../session-import');


const newId = () => crypto.randomBytes(8).toString('hex');
const J = (v) => JSON.stringify(v);

// Run fn inside a transaction (Knex BEGIN/COMMIT, ROLLBACK on throw). When
// `tenant` is non-null, the transaction sets the RLS scope `app.tenant_id` with
// set_config(..., true): it dies with the transaction, so no tenant ever leaks
// to the next pooled checkout. `fn` receives the Knex transaction object (used
// as a query builder). An early `return` with no writes commits an empty tx.
function tx(tenant, fn) {
  return knex.transaction(async (trx) => {
    if (tenant != null) {
      await trx.raw("SELECT set_config('app.tenant_id', ?, true)", [String(tenant)]);
    }
    return fn(trx);
  });
}

// One tenant-scoped statement in its own little transaction (the RLS setting
// only exists inside one — see tx). `fn(trx)` returns the builder to await.
// Each call costs BEGIN/SET/<stmt>/COMMIT = 4 round trips on its own pooled
// connection — acceptable on the write paths that use it, but exactly the
// amplification that made the hot reads slow against a hosted Postgres (#203);
// reads go through the single-round-trip READ_SQL statements below instead.
const qt = (tenant, fn) => tx(tenant, fn);

// A jsonb `data || <patch>` merge fragment — replaces whole top-level keys, the
// same semantics as the JSON backend's Object.assign. `knex.raw` keeps `?::jsonb`
// as a literal cast around the positional binding.
const mergeData = (patch) => knex.raw('data || ?::jsonb', [J(patch)]);
// #1783: direct messages, a global store of their own (see that file's header).
const directMessages = require('./direct-messages-postgres')({ knex, newId, J, mergeData });
// #1785: web push subscriptions and mutes, the same kind of global store.
const pushStore = require('./push-subscriptions-postgres')({ knex, newId, J });
// #1898: the MCP server's OAuth records, the same kind of global store.
const oauthStore = require('./oauth-postgres')({ knex, J });
const mcpUsage = require('./mcp-usage-postgres')({ knex });
// The same merge, dropping the guest-game key first (#1681) — the JSON backend's
// `delete game.guestGame`, a no-op on a row that never carried one. Used by every
// setter that takes a game into another state, so the states stay exclusive.
const mergeOutOfGuest = (patch) => knex.raw("(data - 'guestGame') || ?::jsonb", [J(patch)]);

// Serialize concurrent boots (rolling deploys, parallel test processes) with a
// transaction-scoped advisory lock, then run pending migrations. Knex's own
// migration lock guards RUNNING migrations but NOT the first CREATE of its
// bookkeeping tables (knex_migrations / _lock) on an empty catalog — the same
// pg_class race the raw backend hit with CREATE TABLE IF NOT EXISTS (a known
// Postgres gap). Proven: without this lock, two simultaneous first-boots crash
// with a duplicate knex_migrations table; with it, they serialize cleanly. The
// lock-holding transaction stays open while migrate.latest() runs on OTHER
// pooled connections, so a second booter blocks on the advisory lock until the
// first has finished migrating. The xact variant self-releases at COMMIT.
const INIT_LOCK_KEY = 727135;

async function init() {
  await knex.transaction(async (trx) => {
    await trx.raw('SELECT pg_advisory_xact_lock(?)', [INIT_LOCK_KEY]);
    await knex.migrate.latest();
  });
}

async function end() {
  await knex.destroy();
}

// Readiness probe for /readyz (#462): resolves when the database answers, and
// REJECTS when it does not — the rejection is the signal, so never catch in
// here. A GLOBAL method (no tenant argument), so it must stay out of
// TENANT_METHODS; `select 1` touches no round table, so it needs no tx()/RLS
// tenant setting and is unaffected by the policies.
//
// Deliberately the cheapest statement that still proves a live connection: it
// makes the pool hand out a checkout and round-trips to the server, which is
// exactly the failure this endpoint exists to surface. The caching that keeps a
// 1/min monitor from driving load lives in the handler, not here.
async function ping() {
  await knex.raw('select 1');
  return true;
}

// Re-attach the id column and merge the JSONB `data` back into one flat object,
// reproducing the JSON model's entity shape ({ id, ...fields }).
const withId = (row) => ({ id: row.id, ...row.data });

// Row count of an un-scoped global table (moderation_log, feedback — #288).
// Postgres count() is a bigint, which pg hands back as a STRING to avoid losing
// precision past 2^53 — returning it raw would make the JSON backend (a real
// number) and this one disagree, which the contract suite compares strictly.
const count = async (table) => Number((await knex(table).count('* as n').first()).n);

// Assemble the nested round object from its row + child rows, in the same key
// order the JSON backend builds. The activity feed is NOT part of it (issue
// #197 — it is unbounded and only Chronik reads it, via listActivities()).
// background and marker are always present (may be null); tags,
// lastSessionFilters and dismissedRecommendations only when they have ever been
// written (matches the
// JSON model, where those keys are absent until addTag / the first draw-flow
// session / the first dismissed recommendation). tenant_id is scoping
// metadata, never payload.
function assemble(round, children) {
  const out = {
    id: round.id,
    name: round.name,
    members: children.members.map(withId),
    games: children.games.map(withId),
    // Chronological, not insertion order (#1616): a session logged after the
    // fact is inserted last. The rows arrive ORDER BY seq, and the stable sort
    // keeps that as the tiebreak — the JSON backend's snapshot does the same.
    sessions: sortSessionsByDate(children.sessions.map(withId)),
    background: round.background ?? null,
    marker: round.marker ?? null,
  };
  if (round.tags != null) out.tags = round.tags;
  if (round.lastSessionFilters != null) out.lastSessionFilters = round.lastSessionFilters;
  if (round.dismissedRecommendations != null) out.dismissedRecommendations = round.dismissedRecommendations;
  if (round.savedFilters != null) out.savedFilters = round.savedFilters;
  // The draw boost (#1777): present only while ON, as in the JSON backend —
  // a NULL (never set) and a FALSE (switched off) column both read as absent.
  if (round.drawBoost === true) out.drawBoost = true;
  // Measured playing time (#1876): the same TRUE-only read.
  if (round.measuredPlaytime === true) out.measuredPlaytime = true;
  // The group challenge (#1779): present only while set, as in the JSON backend.
  if (round.challenge != null) out.challenge = round.challenge;
  if (round.challengeHistory != null && round.challengeHistory.length) out.challengeHistory = round.challengeHistory;
  return out;
}

/*
 * Single-round-trip read statements (issue #203). The hot reads (home screen,
 * round navigation, Chronik) used to issue one qt() PER TABLE — each a full
 * transaction: BEGIN + set_config + SELECT + COMMIT = 4 round trips on its own
 * pooled connection. Measured against a latency-injected Postgres, that put
 * ~9 round trips of wall time under GET /api/rounds and ~4.4 under
 * GET /api/rounds/:rid — the ~1s hosted round loads #203 was filed for.
 *
 * These statements collapse each read to ONE round trip on ONE connection:
 *
 *  - The materialized CTE `_t` calls set_config('app.tenant_id', ?, true),
 *    establishing the RLS tenant scope *inside the statement's own implicit
 *    transaction*; being transaction-local it dies at statement end, so nothing
 *    ever leaks to the next pooled checkout (same guarantee tx() gives).
 *  - Every subquery correlates on `_t.v` — set_config's RETURN VALUE (the
 *    tenant id). That is a real dataflow dependency, not an ordering hope: the
 *    executor must produce the `_t` row (running set_config) before it can
 *    evaluate any target-list subquery, so the RLS policies' current_setting()
 *    always sees the tenant during the scans. MATERIALIZED (plus set_config
 *    being volatile) keeps the CTE a separate, evaluate-first node.
 *  - The explicit `tenant_id = _t.v` predicates stay the app-layer half of the
 *    double enforcement (.claude/rules/tenancy-rls.md); RLS remains the
 *    backstop. If the evaluation-order guarantee ever broke, RLS would return
 *    ZERO rows (fail-closed, loud) — never cross-tenant data. The plain-role
 *    probe in test/repo.postgres.test.js runs these texts under FORCE RLS as a
 *    non-superuser to prove the ordering holds for real.
 *
 * Exported for exactly that test; don't rewrite these reads back onto qt() —
 * that reintroduces the round-trip amplification this fixed.
 */
// jsonb_agg of {id[, round_id], data} entity rows, insertion-ordered, [] when none.
const AGG = "coalesce(jsonb_agg(jsonb_build_object('id', id, 'data', data) ORDER BY seq), '[]'::jsonb)";
const AGG_RID = "coalesce(jsonb_agg(jsonb_build_object('id', id, 'round_id', round_id, 'data', data) ORDER BY seq), '[]'::jsonb)";
const ROUND_OBJ = "jsonb_build_object('id', id, 'name', name, 'background', background, 'marker', marker, 'tags', tags, 'lastSessionFilters', last_session_filters, 'dismissedRecommendations', dismissed_recommendations, 'savedFilters', saved_filters, 'drawBoost', draw_boost, 'measuredPlaytime', measured_playtime, 'challenge', challenge, 'challengeHistory', challenge_history)";
// The same round row for the LIGHT validation read, minus dismissed_recommendations
// (#782): every mutation route pays for `meta`, and none of them can act on
// that list — shipping it here would put a per-round array on the write path to
// be discarded by getRoundMeta's shaped output.
const ROUND_META_OBJ = "jsonb_build_object('id', id, 'name', name, 'background', background, 'marker', marker, 'tags', tags, 'lastSessionFilters', last_session_filters, 'savedFilters', saved_filters, 'drawBoost', draw_boost, 'measuredPlaytime', measured_playtime)";
// The per-round home summary object (counts + the "last played" highlight),
// shared by the whole-tenant `summaries` read and the single-round `summary`
// read (#207 home-merge, so a granted round can appear on the grantee's home).
// References the round alias `r` and the tenant CTE `_t`; both readers provide them.
/* played-on.js's isDateOnlySession, restated for the summary read (#1629): a
   stored boolean `dateOnly` wins, and with none a session whose log holds a
   `logged` or `redated` entry is date-only. Each jsonb_typeof guard is the
   exact equivalent of the JS fallback — a missing or non-array `events` reads
   as no entries, a non-boolean `dateOnly` as no marker. Only ever adds
   `dateOnly: true`, so the key stays absent otherwise, as in the JSON backend. */
const SESSION_DATE_ONLY_SQL = `(CASE
  WHEN jsonb_typeof(s.data->'dateOnly') = 'boolean' THEN (s.data->>'dateOnly')::boolean
  ELSE EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(s.data->'events') = 'array' THEN s.data->'events' ELSE '[]'::jsonb END) ev
    WHERE jsonb_typeof(ev) = 'object' AND ev->>'type' IN ('logged', 'redated'))
END)`;

const SUMMARY_OBJ = `jsonb_build_object(
    'id', r.id,
    'name', r.name,
    'members', (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object('id', m.id, 'name', m.data->'name')
          || (CASE WHEN jsonb_exists(m.data, 'color')
                THEN jsonb_build_object('color', m.data->'color') ELSE '{}'::jsonb END)
          || (CASE WHEN jsonb_exists(m.data, 'userId')
                THEN jsonb_build_object('userId', m.data->'userId') ELSE '{}'::jsonb END)
        ORDER BY m.seq), '[]'::jsonb)
      FROM members m WHERE m.round_id = r.id AND m.tenant_id = _t.v),
    'memberCount', (SELECT count(*) FROM members m WHERE m.round_id = r.id AND m.tenant_id = _t.v),
    'gameCount', (SELECT count(*) FROM games g WHERE g.round_id = r.id AND g.tenant_id = _t.v
      AND (g.data->>'retired')::boolean IS NOT TRUE
      AND (g.data->>'completed')::boolean IS NOT TRUE
      AND (g.data->>'wish')::boolean IS NOT TRUE
      AND (g.data->>'guestGame')::boolean IS NOT TRUE),
    'sessionCount', (SELECT count(*) FROM sessions s WHERE s.round_id = r.id AND s.tenant_id = _t.v),
    'playedCount', (SELECT count(*) FROM sessions s WHERE s.round_id = r.id AND s.tenant_id = _t.v
      AND (s.data->>'finished')::boolean IS TRUE),
    'background', r.background,
    'marker', r.marker,
    'lastPlayed', (
      SELECT jsonb_build_object(
        'gameTitle', g.data->'title',
        'winnerNames', (
          SELECT coalesce(jsonb_agg(mw.data->>'name' ORDER BY w.ord), '[]'::jsonb)
          FROM jsonb_array_elements_text(coalesce(s.data->'winnerIds', '[]'::jsonb))
            WITH ORDINALITY AS w(wid, ord)
          JOIN members mw ON mw.id = w.wid AND mw.round_id = r.id AND mw.tenant_id = _t.v),
        'at', s.data->'createdAt')
      FROM sessions s
      JOIN games g ON g.id = s.data->>'chosenGameId' AND g.round_id = r.id AND g.tenant_id = _t.v
      WHERE s.round_id = r.id AND s.tenant_id = _t.v
        AND (s.data->>'finished')::boolean IS TRUE
      ORDER BY s.data->>'createdAt' DESC NULLS LAST, s.seq DESC
      LIMIT 1),
    /* The open sessions the home resume zone offers (#842), newest first and
       capped at the JSON backend's OPEN_SESSIONS_CAP — restated as a bare
       LIMIT because SQL cannot require that constant.

       This is the shape .claude/rules/shared-constants-across-the-stack.md
       calls out for the vote-score corpus aggregate: the predicate lives in
       public/js/session-outcome.js, the JSON backend requires it, and this side
       has to say the same thing by hand. Two clauses are load-bearing:

       (No backticks in here: this comment is inside a template literal.)

       - the split-parent exclusion tests jsonb_typeof(...) = 'array', which is
         the exact equivalent of the JS Array.isArray — a plain
         coalesce(..., '[]') would ERROR on a non-array value rather than
         reading it as "no children", and a legacy session carries no key at all;
       - the game join is gated on done, so a 'voting' ticket carries a null
         title and cover BY CONSTRUCTION, exactly as the JSON backend's
         s.done && s.chosenGameId guard does. The draw stays secret until
         everyone has rated. */
    'openSessions', (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'stage', CASE WHEN (s.data->>'done')::boolean IS TRUE
            THEN 'results' ELSE 'voting' END,
          'at', s.data->'createdAt',
          'gameTitle', g.data->'title',
          'image', g.data->'image')
        || CASE WHEN ${SESSION_DATE_ONLY_SQL} THEN '{"dateOnly": true}'::jsonb ELSE '{}'::jsonb END
        ORDER BY s.data->>'createdAt' DESC NULLS LAST, s.seq DESC), '[]'::jsonb)
      FROM sessions s
      LEFT JOIN games g
        ON (s.data->>'done')::boolean IS TRUE
        AND g.id = s.data->>'chosenGameId'
        AND g.round_id = r.id AND g.tenant_id = _t.v
      WHERE s.round_id = r.id AND s.tenant_id = _t.v
        AND s.id IN (
          SELECT s2.id FROM sessions s2
          WHERE s2.round_id = r.id AND s2.tenant_id = _t.v
            AND (s2.data->>'finished')::boolean IS NOT TRUE
            AND (s2.data->>'cancelled')::boolean IS NOT TRUE
            AND jsonb_array_length(CASE
                  WHEN jsonb_typeof(s2.data->'childSessionIds') = 'array'
                    THEN s2.data->'childSessionIds' ELSE '[]'::jsonb END) = 0
          ORDER BY s2.data->>'createdAt' DESC NULLS LAST, s2.seq DESC
          LIMIT 3))
  )`;
const READ_SQL = {
  // bindings: [tenant]
  list: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT
  (SELECT coalesce(jsonb_agg(${ROUND_OBJ} ORDER BY seq), '[]'::jsonb)
     FROM rounds WHERE tenant_id = _t.v) AS rounds,
  (SELECT ${AGG_RID} FROM members  WHERE tenant_id = _t.v) AS members,
  (SELECT ${AGG_RID} FROM games    WHERE tenant_id = _t.v) AS games,
  (SELECT ${AGG_RID} FROM sessions WHERE tenant_id = _t.v) AS sessions
FROM _t`,
  // bindings: [tenant]. The home-screen summary, computed entirely in the
  // database: counts + the "last played" highlight per round, WITHOUT shipping
  // every game/session row to the app. listRounds moves the tenant's whole
  // dataset (~80 KB for one real group today, megabytes at quota scale) to
  // answer with under a kilobyte — over a non-local DB link the transfer alone
  // dominated the request (the #294-era ~600 ms home loads). This statement
  // keeps the one-round-trip property AND makes the bytes proportional to the
  // response. lastPlayed mirrors lib/routes/rounds.js's old JS exactly: newest
  // finished session (by createdAt, then seq DESC so a tie goes to the later
  // insert — public/js/session-order.js's newestSessionsFirst, #1622) whose chosen
  // game still exists; winnerNames keep winnerIds order and drop unknown ids.
  // jsonb_exists(), never the jsonb `?` operator: `?` is the positional
  // binding character for knex (and pg's $-rewriting test probe), so the
  // operator form cannot appear in any SQL text the repo executes.
  summaries: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT coalesce(jsonb_agg(x.s ORDER BY x.seq), '[]'::jsonb) AS summaries
FROM _t, LATERAL (
  SELECT r.seq, ${SUMMARY_OBJ} AS s
  FROM rounds r WHERE r.tenant_id = _t.v
) x`,
  // bindings: [tenant, rid]. One round's home summary (#207 home-merge): same
  // shape and same set_config-before-scan ordering as `summaries`, filtered to a
  // single round so a grantee's home load fetches ONLY the granted round, never
  // the owner's other rounds. Zero rows (wrong id/tenant) → the method returns null.
  summary: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT ${SUMMARY_OBJ} AS s
FROM _t, rounds r WHERE r.tenant_id = _t.v AND r.id = ?`,
  // bindings: [tenant, rid, rid, rid, rid]
  round: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT
  (SELECT ${ROUND_OBJ} FROM rounds WHERE id = ? AND tenant_id = _t.v) AS round,
  (SELECT ${AGG} FROM members  WHERE round_id = ? AND tenant_id = _t.v) AS members,
  (SELECT ${AGG} FROM games    WHERE round_id = ? AND tenant_id = _t.v) AS games,
  (SELECT ${AGG} FROM sessions WHERE round_id = ? AND tenant_id = _t.v) AS sessions
FROM _t`,
  // bindings: [tenant, rid, rid]
  activities: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT
  (SELECT jsonb_build_object('id', id) FROM rounds WHERE id = ? AND tenant_id = _t.v) AS round,
  (SELECT ${AGG} FROM activities WHERE round_id = ? AND tenant_id = _t.v) AS acts
FROM _t`,
  // bindings: [tenant, rid, rid]. The light validation read: the round row +
  // its members (a handful of tiny rows), WITHOUT the games/sessions payload.
  // Mutation routes fetch the round only to 404 and to validate against
  // tags/members — pulling every game and vote map out of the
  // database for that made each WRITE as expensive as the biggest read.
  meta: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT
  (SELECT ${ROUND_META_OBJ} FROM rounds WHERE id = ? AND tenant_id = _t.v) AS round,
  (SELECT ${AGG} FROM members WHERE round_id = ? AND tenant_id = _t.v) AS members
FROM _t`,
  // bindings: [tenant, sid, rid] / [tenant, gid, rid] — one child entity row.
  session: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT (SELECT jsonb_build_object('id', id, 'data', data) FROM sessions
  WHERE id = ? AND round_id = ? AND tenant_id = _t.v) AS entity
FROM _t`,
  game: `
WITH _t AS MATERIALIZED (SELECT set_config('app.tenant_id', ?, true) AS v)
SELECT (SELECT jsonb_build_object('id', id, 'data', data) FROM games
  WHERE id = ? AND round_id = ? AND tenant_id = _t.v) AS entity
FROM _t`,
};

// Fetch a round's assembled child collections (ordered) on the given tx client.
// Awaited one at a time on purpose: a single transaction runs on ONE connection,
// which cannot run concurrent queries. The transaction already carries the RLS
// tenant; the explicit tenant_id predicate is the app-layer half of the double
// enforcement. (Write flows only — the hot reads use READ_SQL above.)
async function childrenOf(trx, tenant, rid) {
  const members = await trx('members').where({ round_id: rid, tenant_id: tenant }).orderBy('seq').select('id', 'data');
  const games = await trx('games').where({ round_id: rid, tenant_id: tenant }).orderBy('seq').select('id', 'data');
  const sessions = await trx('sessions').where({ round_id: rid, tenant_id: tenant }).orderBy('seq').select('id', 'data');
  return { members, games, sessions };
}

// Append an activity row (feed) on a tx client. Same {type, at, ...payload}
// shape as the JSON backend, minus the id (that's the row's own column).
async function addActivity(trx, tenant, rid, type, payload, actorMemberId) {
  const data = { type, at: new Date().toISOString(), ...payload };
  // Who did it (#207) — the acting account's member seat, when known. Absent
  // otherwise, matching the JSON backend (absent-key parity).
  if (actorMemberId) data.actorMemberId = actorMemberId;
  await trx('activities').insert({ id: newId(), round_id: rid, tenant_id: tenant, data: J(data) });
}

/* ---------------------------------- Rounds --------------------------------- */

async function listRounds(tenant) {
  // One round trip for the whole tenant (READ_SQL rationale above): rounds plus
  // ALL child rows, grouped per round in JS. The global ORDER BY seq preserves
  // each round's insertion order through the stable grouping.
  const { rows } = await knex.raw(READ_SQL.list, [tenant]);
  const { rounds, members, games, sessions } = rows[0];
  const group = (entityRows) => {
    const m = new Map();
    for (const row of entityRows) {
      if (!m.has(row.round_id)) m.set(row.round_id, []);
      m.get(row.round_id).push(row);
    }
    return m;
  };
  const mm = group(members), mg = group(games), ms = group(sessions);
  return rounds.map((r) =>
    assemble(r, {
      members: mm.get(r.id) || [],
      games: mg.get(r.id) || [],
      sessions: ms.get(r.id) || [],
    })
  );
}

// The home-screen summary rows (see READ_SQL.summaries for why this exists and
// what it computes). One round trip, bytes proportional to the response.
async function listRoundSummaries(tenant) {
  const { rows } = await knex.raw(READ_SQL.summaries, [tenant]);
  return rows[0].summaries;
}

// One round's home summary (#207 home-merge) — the same shape as an entry of
// listRoundSummaries. Fetches only this round (never the tenant's others), so it
// is what the home read uses per granted round. Null when the round is missing or
// another tenant's.
async function getRoundSummary(tenant, rid) {
  const { rows } = await knex.raw(READ_SQL.summary, [tenant, rid]);
  return rows[0] ? rows[0].s : null;
}

async function getRound(tenant, rid) {
  // One round trip for the round + its three child collections (READ_SQL above).
  const { rows } = await knex.raw(READ_SQL.round, [tenant, rid, rid, rid, rid]);
  const { round, members, games, sessions } = rows[0];
  if (!round) return null;
  return assemble(round, { members, games, sessions });
}

// The light validation read (READ_SQL.meta): everything getRound carries except
// the games/sessions collections — and `dismissedRecommendations` (#782), which
// only the recommendations screen reads and which no validation ever needs, so
// it stays off this hot path in BOTH backends. Same key semantics as assemble
// otherwise — background and marker always present, tags/lastSessionFilters
// only when ever written.
async function getRoundMeta(tenant, rid) {
  const { rows } = await knex.raw(READ_SQL.meta, [tenant, rid, rid]);
  const { round, members } = rows[0];
  if (!round) return null;
  const out = {
    id: round.id,
    name: round.name,
    members: members.map(withId),
    background: round.background ?? null,
    marker: round.marker ?? null,
  };
  if (round.tags != null) out.tags = round.tags;
  if (round.lastSessionFilters != null) out.lastSessionFilters = round.lastSessionFilters;
  if (round.savedFilters != null) out.savedFilters = round.savedFilters;
  // The draw boost (#1777): present only while ON, as in the JSON backend —
  // a NULL (never set) and a FALSE (switched off) column both read as absent.
  if (round.drawBoost === true) out.drawBoost = true;
  // Measured playing time (#1876): the same TRUE-only read.
  if (round.measuredPlaytime === true) out.measuredPlaytime = true;
  return out;
}

// One session / one game by id, without assembling the whole round (the write
// routes validate against a single entity). Wrong round or tenant reads as
// not-found, like everywhere else.
async function getSession(tenant, rid, sid) {
  const { rows } = await knex.raw(READ_SQL.session, [tenant, sid, rid]);
  return rows[0].entity ? withId(rows[0].entity) : null;
}

async function getGame(tenant, rid, gid) {
  const { rows } = await knex.raw(READ_SQL.game, [tenant, gid, rid]);
  return rows[0].entity ? withId(rows[0].entity) : null;
}

// See the JSON backend (#1843). One small tenant-scoped statement, joined to
// the round for its name: the prompt needs four fields per twin, never the
// round's whole dataset (.claude/rules/railway-db-same-region.md). The match is
// bggIdOf's — provider 'bgg' and the externalId as text — and the row shape and
// the order come from lib/repo/game-twins.js, so the two backends cannot drift.
async function findGamesByBggId(tenant, bggId, onlyRoundId) {
  const rows = await qt(tenant, (trx) => {
    const q = trx('games as g')
      .join('rounds as r', 'r.id', 'g.round_id')
      .where('g.tenant_id', tenant)
      .where('r.tenant_id', tenant)
      .whereRaw("g.data->'source'->>'provider' = 'bgg'")
      .whereRaw("g.data->'source'->>'externalId' = ?", [String(bggId)])
      .select('g.id', 'g.round_id', 'g.data', 'r.name as round_name');
    if (onlyRoundId != null) q.where('g.round_id', onlyRoundId);
    return q;
  });
  return sortTwins(rows.map((row) => twinRow(row.round_id, row.round_name, withId(row))));
}

// See the JSON backend for the contract. The owner seat is inserted FIRST so it
// takes the lowest `seq` and reads back at index 0, matching the JSON backend's
// prepend; the typed members carry no `userId` key at all (absent-key parity).
async function createRound(tenant, { name, members, owner, importFromRoundId, limits }) {
  return tx(tenant, async (trx) => {
    const rid = newId();
    await trx('rounds').insert({
      // Stamped at creation from the id and stored, never derived on read —
      // see createRound in the JSON backend for why (#1187).
      id: rid, tenant_id: tenant, name, background: null, marker: markerIndexFromId(rid),
    });
    if (owner) {
      await trx('members').insert({
        id: newId(), round_id: rid, tenant_id: tenant, data: J({ name: owner.name, userId: owner.userId }),
      });
    }
    for (const nm of members) {
      await trx('members').insert({ id: newId(), round_id: rid, tenant_id: tenant, data: J({ name: nm }) });
    }
    if (importFromRoundId) {
      // Active games only, with the full copy field set (#921) — and only from a
      // round of the same tenant. The source round's own tag list is read the
      // same way, so a tenant-crossing id yields no row and copies nothing.
      const srcRound = await trx('rounds')
        .where({ id: importFromRoundId, tenant_id: tenant })
        .first('tags');
      const src = await trx('games')
        .where({ round_id: importFromRoundId, tenant_id: tenant })
        .whereRaw("(data->>'retired')::boolean IS NOT TRUE")
        .whereRaw("(data->>'completed')::boolean IS NOT TRUE")
        .whereRaw("(data->>'wish')::boolean IS NOT TRUE")
        .whereRaw("(data->>'guestGame')::boolean IS NOT TRUE")
        .orderBy('seq')
        .select('data');
      const importing = src.map((row) => row.data);
      const { tags, remap } = importTags(srcRound && srcRound.tags, importing, limits, newId);
      // `tags` is an ARRAY — J() it (see the header note on the JSONB footgun).
      // Only written when tags were created, so a round whose imported games
      // carry none keeps the column NULL (absent-key parity).
      if (tags.length) {
        await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ tags: J(tags) });
      }
      for (const game of importing) {
        const data = importGame(game, newId(), remap, newId);
        const { id: gid, ...rest } = data;
        await trx('games').insert({ id: gid, round_id: rid, tenant_id: tenant, data: J(rest) });
        await addActivity(trx, tenant, rid, 'game_added', { gameId: gid, title: rest.title });
      }
    }
    // Aliased so assemble() sees the same camelCase key ROUND_OBJ builds.
    const round = await trx('rounds')
      .where({ id: rid })
      .select('id', 'name', 'background', 'marker', 'tags', 'last_session_filters as lastSessionFilters',
        'dismissed_recommendations as dismissedRecommendations', 'saved_filters as savedFilters', 'draw_boost as drawBoost', 'measured_playtime as measuredPlaytime',
        'challenge', 'challenge_history as challengeHistory');
    return assemble(round[0], await childrenOf(trx, tenant, rid));
  });
}

// See the JSON backend for the contract (#1756). One transaction, one INSERT
// per table in the translator's order, so `seq` follows the file. Every
// object-valued column is J()'d (the JSONB footgun in the header note).
async function importRound(tenant, built) {
  const { round: r, members, games, sessions, report } = built;
  return tx(tenant, async (trx) => {
    const rid = r.id;
    const jsonOrNull = (v) => (v === undefined || v === null ? null : J(v));
    await trx('rounds').insert({
      id: rid, tenant_id: tenant, name: r.name, background: null, marker: r.marker,
      tags: jsonOrNull(r.tags),
      last_session_filters: jsonOrNull(r.lastSessionFilters),
      dismissed_recommendations: jsonOrNull(r.dismissedRecommendations),
      saved_filters: jsonOrNull(r.savedFilters),
      draw_boost: r.drawBoost === true ? true : null,
      measured_playtime: r.measuredPlaytime === true ? true : null,
      challenge: jsonOrNull(r.challenge),
      challenge_history: jsonOrNull(r.challengeHistory),
      imported_from: r.importedFrom,
    });
    const rows = (list) => list.map(({ id: eid, ...data }) => ({ id: eid, round_id: rid, tenant_id: tenant, data: J(data) }));
    // Chunked: a round can carry thousands of sessions, and one INSERT's bind
    // parameters are capped at 65535.
    const insert = async (table, list) => {
      for (let i = 0; i < list.length; i += 500) await trx(table).insert(rows(list.slice(i, i + 500)));
    };
    await insert('members', members);
    await insert('games', games);
    await insert('sessions', sessions);
    await addActivity(trx, tenant, rid, 'round_imported', { games: games.length, sessions: report.sessions });
    const round = await trx('rounds')
      .where({ id: rid })
      .select('id', 'name', 'background', 'marker', 'tags', 'last_session_filters as lastSessionFilters',
        'dismissed_recommendations as dismissedRecommendations', 'saved_filters as savedFilters', 'draw_boost as drawBoost', 'measured_playtime as measuredPlaytime',
        'challenge', 'challenge_history as challengeHistory');
    return assemble(round[0], await childrenOf(trx, tenant, rid));
  });
}

// See the JSON backend for the contract (#562) — including why an unchanged name
// writes no activity and why the entry carries only the new name. The whole
// round is assembled on the way out so the response matches getRound exactly;
// a rename is rare, and createRound already pays the same cost.
//
// Inside tx(), never a bare knex update: rounds are RLS-scoped, so an unscoped
// write matches zero rows under a non-superuser role and reports success
// (.claude/rules/tenancy-rls.md).
async function renameRound(tenant, rid, name, actorMemberId) {
  return tx(tenant, async (trx) => {
    const current = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id', 'name');
    if (!current) return null;
    if (current.name !== name) {
      await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ name });
      await addActivity(trx, tenant, rid, 'round_renamed', { name }, actorMemberId);
    }
    // Aliased so assemble() sees the same camelCase key ROUND_OBJ builds.
    const round = await trx('rounds')
      .where({ id: rid })
      .select('id', 'name', 'background', 'marker', 'tags', 'last_session_filters as lastSessionFilters',
        'dismissed_recommendations as dismissedRecommendations', 'saved_filters as savedFilters', 'draw_boost as drawBoost', 'measured_playtime as measuredPlaytime',
        'challenge', 'challenge_history as challengeHistory');
    return assemble(round[0], await childrenOf(trx, tenant, rid));
  });
}

// See the JSON backend for the contract and why the images must be collected
// before the delete (#280). Children go with the round via ON DELETE CASCADE,
// which is exactly why their cover paths are unrecoverable afterwards.
// Sequential awaits: one transaction runs on one connection (see
// .claude/rules/postgres-backend.md).
async function deleteRound(tenant, rid) {
  const result = await tx(tenant, async (trx) => {
    const round = await trx('rounds')
      .where({ id: rid, tenant_id: tenant })
      .first('id', 'background');
    if (!round) return null;

    const games = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereRaw("data->>'image' IS NOT NULL")
      .select('data');

    const images = new Set();
    for (const g of games) images.add(g.data.image);
    // Session photos (#1774) cascade away with the round, so they are collected
    // here too, before the delete.
    const photoRows = await trx('sessions')
      .where({ round_id: rid, tenant_id: tenant })
      .whereRaw("data->>'photo' IS NOT NULL")
      .select(knex.raw("data->>'photo' as photo"));
    for (const r of photoRows) if (r.photo) images.add(r.photo);
    if (round.background && round.background.type === 'collage' && round.background.image) {
      images.add(round.background.image);
    }

    await trx('rounds').where({ id: rid, tenant_id: tenant }).del();
    return { images: [...images] };
  });
  // The round's vote links (#652) go with it, matching the JSON backend — a
  // separate statement AFTER the tenant transaction because `session_vote_links`
  // is a global, un-scoped table with no RLS and no tenant_id column to scope by,
  // the same reason eraseAccount cleans the other global stores outside its tx.
  // Guarded on a real delete so a wrong-tenant call cannot drop another tenant's
  // links: `rid` alone is not tenant-scoped, and the tx above is the only thing
  // that proved this caller owns the round.
  if (result) await knex('session_vote_links').where({ round_id: rid }).del();
  // Its invite links (#1515), for the same reason and under the same guard.
  if (result) await knex('round_invite_links').where({ round_id: rid }).del();
  return result;
}

/* ---------------------------------- Users ----------------------------------- */
/*
 * Accounts (issue #135): users(id, data jsonb) with a unique index on the email
 * inside `data`. Deliberately global — no tenant scoping, no RLS (see the header)
 * — each user's `tenantId` lives in `data` (#136). Every key in the user object
 * is always present (null when unset), so jsonb round-trips match the JSON
 * backend exactly (absent-key parity, .claude/rules/postgres-backend.md). These
 * methods use the base knex instance (no tenant transaction) since users aren't
 * RLS-scoped.
 */

async function createUser(fields) {
  // The username (#320) is checked BEFORE the insert rather than left to the
  // unique index alone: which of two violated indexes Postgres reports first is
  // not a contract, and a row colliding on both must answer 'username_taken'
  // deterministically — otherwise the OPEN username error becomes a probe for
  // the deliberately HIDDEN e-mail one (see lib/routes/account.js and the JSON
  // backend, which orders its checks the same way). The index below stays the
  // race backstop for two simultaneous registrations.
  if (fields.username && (await getUserByUsername(fields.username))) return 'username_taken';
  const uid = newId();
  try {
    await knex('users').insert({ id: uid, data: J(fields) });
  } catch (e) {
    if (e.code !== '23505') throw e; // not a unique_violation
    // The constraint name says which handle was taken — but ONLY ever one name,
    // even when both indexes are violated, and it is not the one we check first.
    // Measured against Postgres 16 and 18: an insert colliding on the username alone
    // reports `users_username_idx`, but one colliding on BOTH reports
    // `users_email_idx`. Trusting the name there would answer email_taken for a
    // taken username — reintroducing, in the race window this branch exists for,
    // exactly the leak the pre-check above closes. So re-read the username
    // instead of guessing; this runs only on the error path.
    if (e.constraint === 'users_username_idx') return 'username_taken';
    return fields.username && (await getUserByUsername(fields.username)) ? 'username_taken' : 'email_taken';
  }
  return { id: uid, ...fields };
}

async function getUserById(uid) {
  const rows = await knex('users').where({ id: uid }).select('id', 'data');
  return rows[0] ? withId(rows[0]) : null;
}

// See the JSON backend (#1784). Unindexed on purpose: `users` is a global table
// of one row per account, and this runs once per chat post, not per read.
async function getUserByTenant(tenant) {
  const rows = await knex('users').whereRaw("data->>'tenantId' = ?", [tenant])
    .orderBy('id').limit(1).select('id', 'data');
  return rows[0] ? withId(rows[0]) : null;
}

async function getUserByEmail(email) {
  const rows = await knex('users').whereRaw("data->>'email' = ?", [email]).select('id', 'data');
  return rows[0] ? withId(rows[0]) : null;
}

// Resolve the public handle (#320), case-insensitively — the expression matches
// the users_username_idx index, so this is an index scan, not a table scan.
async function getUserByUsername(username) {
  const name = String(username || '').trim();
  if (!name) return null;
  const rows = await knex('users')
    .whereRaw("lower(data->>'username') = lower(?)", [name])
    .select('id', 'data');
  return rows[0] ? withId(rows[0]) : null;
}

// Resolve the account holding a passkey (#418) — see the JSON backend for why
// this is global rather than tenant-scoped, and why a blank id short-circuits.
//
// jsonb containment on the identities ARRAY: `@>` asks "does this array hold an
// element with at least these fields", which matches the passkey entry while
// ignoring its publicKey/counter/name. Bound through J() — a raw array or object
// binding into jsonb throws 22P02 (.claude/rules/postgres-backend.md). The
// users_identities_idx GIN index (jsonb_path_ops) serves exactly this operator.
async function getUserByCredentialId(credentialId) {
  const cid = String(credentialId || '');
  if (!cid) return null;
  const rows = await knex('users')
    .whereRaw("data->'identities' @> ?::jsonb", [J([{ type: 'passkey', credentialId: cid }])])
    .select('id', 'data');
  return rows[0] ? withId(rows[0]) : null;
}

// jsonb || replaces whole top-level keys — same semantics as the JSON backend's
// Object.assign, so token lists/identities are always passed complete.
async function updateUser(uid, patch) {
  const rows = await knex('users').where({ id: uid }).update({ data: mergeData(patch) }).returning(['id', 'data']);
  return rows[0] ? withId(rows[0]) : null;
}

// Batch id -> profile-picture path (#841). See the JSON backend for why an
// unknown id is simply absent rather than an error.
async function getUserAvatars(ids) {
  const want = [...new Set(ids || [])];
  if (!want.length) return {};
  const rows = await knex('users').whereIn('id', want).select('id', 'data');
  const out = {};
  for (const r of rows) out[r.id] = r.data.avatar || null;
  return out;
}

async function deleteUser(uid) {
  const n = await knex('users').where({ id: uid }).del();
  return n > 0;
}

// Every user, for the operator's account list (#268). The ROUTE strips secrets
// before responding — the repo returns the stored shape, as it does everywhere.
async function listUsers() {
  const rows = await knex('users').orderBy('seq', 'asc').select('id', 'data');
  return rows.map(withId);
}

// The pending e-mail change sweep (#1076; legal audit 2026-10-04) — see the
// JSON backend for why it exists. Plain knex, no tx(): `users` is global and
// carries no row-level security (absent from RLS_TABLES in the initial schema,
// and no later migration enables it), so this UPDATE sees every row — the
// FORCE-RLS zero-row trap of .claude/rules/rls-blocks-data-migrations.md does
// not apply. `update()` resolves to the affected-row count, a real number.
//
// Three arms, each matching the JSON backend:
//  - `jsonb_typeof = 'object'` touches only a real record, so a pre-#1076 row
//    with NO key keeps none (absent-key parity) and an already-null one is not
//    rewritten on every tick;
//  - `<= ?` as text, the demo predicates' ISO idiom;
//  - the IS NULL arm is not belt-and-braces: `NULL <= ?` is NULL, so a record
//    missing its expiry would survive every sweep here while the JSON backend
//    clears it (the vote-link sweep's three-valued-logic trap).
async function clearExpiredPendingEmails(nowIso) {
  const n = await knex('users')
    .whereRaw("jsonb_typeof(data->'pendingEmail') = 'object'")
    .where((q) => q
      .whereRaw("data->'pendingEmail'->>'expiresAt' <= ?", [nowIso])
      .orWhereRaw("data->'pendingEmail'->>'expiresAt' IS NULL"))
    .update({ data: mergeData({ pendingEmail: null }) });
  return Number(n);
}

/*
 * Demo accounts (#427) — global, mirroring the JSON backend exactly; see the
 * comment there for why `demoExpiresAt` is compared as text and why a missing
 * expiry reads as expired.
 *
 * `data->>'demo' = 'true'` deliberately avoids `::boolean`: the cast throws on
 * any value that isn't boolean-shaped, which would turn one malformed row into a
 * failure of the whole purge sweep. A plain text compare just doesn't match it.
 *
 * The count goes through Number() for the reason every count here does — pg
 * hands back a bigint as a STRING, so returning it raw would have this backend
 * answer '3' where the JSON one answers 3 (.claude/rules/postgres-backend.md).
 */
async function countLiveDemoUsers(now) {
  const row = await knex('users')
    .whereRaw("data->>'demo' = 'true'")
    .whereRaw("data->>'demoExpiresAt' > ?", [now])
    .count('* as n')
    .first();
  return Number(row.n);
}

/*
 * The per-IP live-demo cap (#502) — same contract as the JSON backend.
 *
 * The empty-hash guard is deliberately kept here even though SQL would answer 0
 * anyway: `data->>'demoIpHash' = NULL` is NULL, never true, so a null binding
 * matches nothing. The JSON backend's `===` does the OPPOSITE — it matches every
 * row that stored null — so the two backends disagree by default on exactly the
 * input that decides whether unattributable mints share one bucket. Stating the
 * guard in both is what makes the contract hold by construction rather than by
 * each backend's accidental semantics.
 *
 * Note the consequence for the contract suite: its empty-hash assertion goes red
 * against the JSON backend when the guard is removed and stays green here, so a
 * green Postgres run is not evidence this line is doing anything. Don't delete it
 * on that basis.
 */
async function countLiveDemoUsersByIp(now, ipHash) {
  if (!ipHash) return 0;
  const row = await knex('users')
    .whereRaw("data->>'demo' = 'true'")
    .whereRaw("data->>'demoExpiresAt' > ?", [now])
    .whereRaw("data->>'demoIpHash' = ?", [ipHash])
    .count('* as n')
    .first();
  return Number(row.n);
}

async function listExpiredDemoUsers(now) {
  const rows = await knex('users')
    .whereRaw("data->>'demo' = 'true'")
    .whereRaw("coalesce(data->>'demoExpiresAt', '') <= ?", [now])
    .orderBy('seq', 'asc')
    .select('id');
  return rows.map((r) => r.id);
}

// The JSON backend's predicate, arm for arm — see the comment there. Text
// compares, never `::boolean`, for the reason the demo predicates give: a cast
// throws on one malformed row and would fail the whole sweep. `NULL <= ?` is
// NULL, so a row with no `createdAt` is kept here exactly as it is there.
async function listStaleUnverifiedUsers(cutoffIso) {
  const rows = await knex('users')
    .whereRaw("data->>'emailVerified' = 'false'")
    .whereRaw("coalesce(data->>'demo', '') <> 'true'")
    .whereRaw("data->>'createdAt' <> ''")
    .whereRaw("data->>'createdAt' <= ?", [cutoffIso])
    .orderBy('seq', 'asc')
    .select('id');
  return rows.map((r) => r.id);
}

/* -------------------------------- Moderation -------------------------------- */
/*
 * Operator tooling (#268) — the only GLOBAL (cross-tenant) round-data access in
 * this backend, because an abuse notice names an image, not a tenant. Not in
 * TENANT_METHODS; routes reach these on the module-level repo, never req.repo.
 *
 * `atx` is the read-only admin escape: a transaction that sets `app.admin='on'`,
 * which a separate FOR SELECT RLS policy admits (migration
 * 20260720140000_moderation.js). So a lookup can see across tenants while a
 * WRITE still cannot — the tenant policy is untouched and is the only one
 * consulted for INSERT/UPDATE/DELETE. That split is deliberate and structural:
 * `OR`-ing the flag into the existing FOR ALL policy's USING clause would have
 * opened cross-tenant DELETE, which has no WITH CHECK to hold it back. The
 * setting is transaction-local (set_config(..., true)), so it dies at COMMIT and
 * never reaches the next pooled checkout, exactly like app.tenant_id.
 *
 * Consequently takedownImage does NOT write under the escape: it resolves the
 * owning tenant with a read, then performs the update through the ordinary
 * tenant-scoped tx(tenant, ...) path.
 */
function atx(fn) {
  return knex.transaction(async (trx) => {
    await trx.raw("SELECT set_config('app.admin', 'on', true)", []);
    return fn(trx);
  });
}

// See the JSON backend for the contract, `kind`, and why the blank guard is
// load-bearing rather than defensive noise.
async function findImageOwner(image) {
  if (!image) return null;
  const rows = await atx((trx) =>
    trx('games')
      .join('rounds', 'rounds.id', 'games.round_id')
      .whereRaw("games.data->>'image' = ?", [image])
      .select(
        'games.id as gameId',
        'games.tenant_id as tenantId',
        'games.data as gameData',
        'rounds.id as roundId',
        'rounds.name as roundName',
      )
      .first());
  if (!rows) {
    // #1774: a session's photo. Under atx() like the games read above —
    // `sessions` is RLS-scoped, and outside the escape this would answer
    // "nobody" for every photo, i.e. a 404 for the round that owns it.
    const ph = await atx((trx) =>
      trx('sessions')
        .join('rounds', 'rounds.id', 'sessions.round_id')
        .whereRaw("sessions.data->>'photo' = ?", [image])
        .select(
          'sessions.id as sessionId',
          'sessions.tenant_id as tenantId',
          'rounds.id as roundId',
          'rounds.name as roundName',
        )
        .first());
    if (ph) {
      return {
        kind: 'session',
        image,
        tenantId: ph.tenantId,
        roundId: ph.roundId,
        roundName: ph.roundName,
        sessionId: ph.sessionId,
      };
    }
    // #841: not a cover — it may be an account's profile picture. `users` is
    // global and un-scoped (no RLS), so this needs neither atx() nor a tenant
    // transaction; the base instance is the whole story.
    const u = await knex('users').whereRaw("data->>'avatar' = ?", [image]).select('id', 'data').first();
    if (!u) return null;
    return {
      kind: 'account',
      image,
      tenantId: u.data.tenantId || null,
      userId: u.id,
      username: u.data.username || null,
    };
  }
  return {
    kind: 'game',
    image,
    tenantId: rows.tenantId,
    roundId: rows.roundId,
    roundName: rows.roundName,
    gameId: rows.gameId,
    gameTitle: rows.gameData.title,
  };
}

// Clear the cover from every game referencing this path, across all tenants.
// Returns the count of games changed. The per-tenant loop is what keeps the
// write inside normal tenant isolation (see the atx note above): the escape
// finds the rows, the tenant-scoped transaction changes them.
async function takedownImage(image) {
  if (!image) return 0;
  const targets = await atx((trx) =>
    trx('games').whereRaw("data->>'image' = ?", [image]).select('id', 'tenant_id'));
  let cleared = 0;
  for (const t of targets) {
    const rows = await qt(t.tenant_id, (trx) =>
      trx('games')
        .where({ id: t.id, tenant_id: t.tenant_id })
        .update({ data: mergeData({ image: null }) })
        .returning('id'));
    if (rows[0]) cleared += 1;
  }
  // #841: the same path may instead be an account's profile picture. NOTE the
  // missing tenant transaction is deliberate and not an oversight next to the
  // per-tenant loop above: `users` is global with no RLS policy at all, so
  // there is no tenant to set and qt() would have nothing to scope. Counted
  // into the same total — "references cleared", not "games changed".
  const avatars = await knex('users')
    .whereRaw("data->>'avatar' = ?", [image])
    .update({ data: mergeData({ avatar: null }) })
    .returning('id');
  cleared += avatars.length;
  // #1774: or a session's photo — the same split as the games loop above: the
  // escape finds the rows, a tenant-scoped transaction changes them. The key is
  // REMOVED (`data - 'photo'`), the absent-key shape setSessionPhoto writes.
  const photoRows = await atx((trx) =>
    trx('sessions').whereRaw("data->>'photo' = ?", [image]).select('id', 'tenant_id'));
  for (const t of photoRows) {
    const rows = await qt(t.tenant_id, (trx) =>
      trx('sessions')
        .where({ id: t.id, tenant_id: t.tenant_id })
        .update({ data: knex.raw("data - 'photo'") })
        .returning('id'));
    if (rows[0]) cleared += 1;
  }
  return cleared;
}

/* ------------------- Cover re-encode backfill (#867) ----------------------- */
/*
 * See the JSON backend for the contract and for why this pair is GAME COVERS
 * ONLY where takedownImage also reaches avatars.
 *
 * The read/write split is takedownImage's, for takedownImage's reason: the
 * admin policy is FOR SELECT, so the cross-tenant READ runs under atx(), and
 * the WRITE goes through the ordinary tenant-scoped qt() path. A rewrite
 * attempted under the escape would match zero rows and report a success that
 * changed nothing.
 */

async function listGameImages() {
  const rows = await atx((trx) =>
    trx('games').whereRaw("data->>'image' is not null").distinct(knex.raw("data->>'image' as image")));
  return rows.map((r) => r.image).filter(Boolean);
}

/* Every stored path the app still references (#941) — game covers, session photos (#1774) and account
   profile pictures, as one union. See the JSON backend for why it is one method
   and not two.

   The games half runs under atx() (it is cross-tenant by nature, like
   listGameImages); `users` is un-scoped, so a plain read is correct there. */
async function referencedImages() {
  const out = new Set(await listGameImages());
  const rows = await knex('users')
    .whereRaw("coalesce(data->>'avatar', '') <> ''")
    .select(knex.raw("data->>'avatar' as avatar"));
  for (const r of rows) if (r.avatar) out.add(r.avatar);
  // Session photos (#1774), under atx() — see the JSON backend for why a union
  // missing them would be harmful rather than merely incomplete.
  const photos = await atx((trx) =>
    trx('sessions').whereRaw("data->>'photo' IS NOT NULL").select(knex.raw("data->>'photo' as photo")));
  for (const r of photos) if (r.photo) out.add(r.photo);
  return [...out];
}

// How much room the database takes (#941). Global, absent from TENANT_METHODS
// like every operator-only method — and worth having: the Railway volume was
// still at the 0.5 GB trial ceiling as of the 2026-08-04 settings review.
async function databaseSize() {
  const row = await knex.raw('select pg_database_size(current_database())::bigint as n');
  const n = row && row.rows && row.rows[0] ? Number(row.rows[0].n) : NaN;
  return Number.isFinite(n) ? n : null;
}

/* --------------------- Broader lookup & redaction (#275) -------------------- */
/*
 * Resolve a round link to its tenant, summarise what a tenant holds, list a
 * round's user-authored text, and redact one field of it. See the JSON backend
 * for the contract; the split below is what this backend adds:
 *
 *   READS  run under atx()   — cross-tenant by nature (a notice names a round or
 *                              an e-mail, not a tenant), and the admin policy is
 *                              FOR SELECT, so this is exactly what it admits.
 *   WRITES run under tx(tenant, …) — NEVER atx(). The admin policy contributes
 *                              nothing to UPDATE, so a redaction attempted under
 *                              the escape would match zero rows and report a
 *                              success that changed nothing. Same shape as
 *                              takedownImage: the escape finds the row, the
 *                              tenant-scoped transaction changes it.
 */

async function findRoundOwner(roundId) {
  const row = await atx((trx) => trx('rounds').where({ id: roundId }).first('id', 'name', 'tenant_id'));
  if (!row) return null;
  return { roundId: row.id, roundName: row.name, tenantId: row.tenant_id };
}

async function tenantSummary(tenantId) {
  if (!tenantId) return null;
  return atx(async (trx) => {
    // Awaited one at a time: a single transaction runs on ONE connection and
    // cannot serve concurrent queries (see the tx note above).
    const rounds = await trx('rounds')
      .where({ tenant_id: tenantId }).orderBy('seq').select('id', 'name', 'tags');
    if (!rounds.length) {
      return {
        tenantId,
        rounds: [],
        totals: {
          rounds: 0, members: 0, games: 0, activeGames: 0, sessions: 0, tags: 0,
        },
        images: [],
      };
    }

    // ::int on every count: Postgres count() is a bigint, which pg hands back as
    // a STRING — returned raw it would make this backend disagree with the JSON
    // one's real numbers, and the totals below would concatenate instead of add.
    const byRound = async (table, extra) => {
      const rows = await trx(table)
        .where({ tenant_id: tenantId })
        .groupBy('round_id')
        .select('round_id')
        .select(trx.raw('count(*)::int as n'))
        .modify((qb) => { if (extra) qb.select(trx.raw(extra)); });
      return new Map(rows.map((r) => [r.round_id, r]));
    };

    const members = await byRound('members');
    const games = await byRound(
      'games',
      "count(*) FILTER (WHERE (data->>'retired')::boolean IS NOT TRUE"
      + " AND (data->>'completed')::boolean IS NOT TRUE"
      + " AND (data->>'wish')::boolean IS NOT TRUE"
      + " AND (data->>'guestGame')::boolean IS NOT TRUE)::int as active",
    );
    const sessions = await byRound('sessions');

    const imageRows = await trx('games')
      .where({ tenant_id: tenantId })
      .whereRaw("data->>'image' IS NOT NULL")
      .select(trx.raw("data->>'image' as image"));
    // Session photos (#1774), sized with the covers.
    const photoRows = await trx('sessions')
      .where({ tenant_id: tenantId })
      .whereRaw("data->>'photo' IS NOT NULL")
      .select(trx.raw("data->>'photo' as image"));
    imageRows.push(...photoRows);

    const list = rounds.map((r) => ({
      id: r.id,
      name: r.name,
      members: (members.get(r.id) || {}).n || 0,
      games: (games.get(r.id) || {}).n || 0,
      activeGames: (games.get(r.id) || {}).active || 0,
      sessions: (sessions.get(r.id) || {}).n || 0,
      tags: (r.tags || []).length,
    }));
    const sum = (key) => list.reduce((n, r) => n + r[key], 0);

    return {
      tenantId,
      rounds: list,
      totals: {
        rounds: list.length,
        members: sum('members'),
        games: sum('games'),
        activeGames: sum('activeGames'),
        sessions: sum('sessions'),
        tags: sum('tags'),
      },
      images: [...new Set(imageRows.map((g) => g.image))],
    };
  });
}

async function roundContent(roundId) {
  return atx(async (trx) => {
    const round = await trx('rounds').where({ id: roundId })
      .first('id', 'name', 'tenant_id', 'tags', 'saved_filters as savedFilters');
    if (!round) return null;
    const members = await trx('members').where({ round_id: roundId }).orderBy('seq').select('id', 'data');
    const games = await trx('games').where({ round_id: roundId }).orderBy('seq').select('id', 'data');
    const loanActs = await loanActivities(trx, roundId);
    const loanIds = [...new Set([
      ...games.filter((g) => g.data.loan).map((g) => g.id),
      ...loanActs.map((a) => a.data.gameId).filter(Boolean),
    ])];
    return {
      roundId: round.id,
      roundName: round.name,
      tenantId: round.tenant_id,
      members: members.map((m) => ({ id: m.id, name: m.data.name })),
      games: games.map((g) => ({ id: g.id, title: g.data.title })),
      tags: (round.tags || []).map((tg) => ({ id: tg.id, name: tg.name })),
      // See the JSON backend: flattened across the shelf because the redact API
      // carries no owning game id (#653).
      expansions: games.flatMap((g) =>
        (g.data.expansions || []).map((e) => ({ id: e.id, title: e.title }))),
      // See the JSON backend (#1328).
      filters: (round.savedFilters || []).map((f) => ({ id: f.id, name: f.name })),
      // See the JSON backend (#1822): one row per box, its current loan plus
      // every lend/return line in the Chronik.
      loans: loanIds.map((gid) => ({ id: gid, to: joinLoanNames(loanHolders(games, loanActs, gid)) })),
      scoreCategories: games.flatMap((g) =>
        scoreCategoryList(g.data).map((c) => ({ id: c.id, name: c.name }))),
    };
  });
}

// The Chronik lines that carry a borrower's name (#1775), in insertion order
// (`seq`, not `at`, which can tie) — the JSON array's order.
function loanActivities(trx, roundId, gid) {
  const q = trx('activities').where({ round_id: roundId })
    .whereRaw("data->>'type' in ('game_lent', 'game_returned')");
  if (gid) q.whereRaw("data->>'gameId' = ?", [gid]);
  return q.orderBy('seq').select('id', 'data');
}

// Every stored copy of one box's borrower name, as { to } objects in display
// order — see the JSON backend's loanHolders.
function loanHolders(games, acts, gid) {
  const game = games.find((g) => g.id === gid);
  return [
    ...acts.filter((a) => a.data.gameId === gid).map((a) => a.data),
    ...(game && game.data.loan ? [game.data.loan] : []),
  ];
}

const joinLoanNames = (holders) => [...new Set(holders.map((h) => String(h.to || '')).filter(Boolean))].join(', ');

// The copies of a game title / member name outside its own row (#1825) — see
// the JSON backend's redactCopies and lib/redact-copies.js, which decides what
// counts as a copy for both. Runs inside the caller's tenant transaction: the
// activities write is RLS-scoped and would match zero rows under atx().
// feed_events, users and round_grants carry no RLS, so the same trx reads and
// writes them too, and the whole takedown commits or fails as one.
async function redactCopies(trx, tenant, roundId, kind, targetId, previous, replacement) {
  const acts = await trx('activities').where({ round_id: roundId, tenant_id: tenant }).select('id', 'data');
  const byField = new Map();
  for (const a of acts) {
    const f = activityCopyField(kind, a.data, targetId, previous);
    if (f) byField.set(f, [...(byField.get(f) || []), a.id]);
  }
  for (const [f, ids] of byField) {
    await trx('activities').where({ round_id: roundId, tenant_id: tenant }).whereIn('id', ids)
      .update({ data: mergeData({ [f]: replacement }) });
  }
  if (kind !== 'game' || !previous) return;
  const owners = await trx('users').whereRaw("data->>'tenantId' = ?", [tenant]).pluck('id');
  const grantees = await trx('round_grants').where({ round_id: roundId }).pluck('user_id');
  const uids = [...new Set([...owners, ...grantees])];
  if (!uids.length) return;
  await trx('feed_events').whereIn('uid', uids)
    .whereRaw("data->>'type' = ANY(?)", [[...FEED_TITLE_TYPES]])
    .whereRaw("data->>'title' = ?", [previous])
    .update({ data: mergeData({ title: replacement }) });
}

async function redactText({ kind, roundId, id: targetId }, replacement) {
  // Feedback is a global, un-scoped table with no RLS (like moderation_log), so
  // it needs neither escape nor tenant transaction.
  if (kind === 'feedback') {
    const row = await knex('feedback').where({ id: targetId }).first('id', 'data');
    if (!row) return null;
    await knex('feedback').where({ id: targetId }).update({ data: mergeData({ message: replacement }) });
    return {
      kind,
      tenantId: (row.data.context || {}).tenantId || null,
      roundId: null,
      id: targetId,
      previous: row.data.message,
    };
  }

  // Only the tenant RESOLUTION is cross-tenant; everything below runs scoped.
  const owner = await atx((trx) => trx('rounds').where({ id: roundId }).first('id', 'tenant_id'));
  if (!owner) return null;
  const tenant = owner.tenant_id;
  const done = (id_, previous) => ({
    kind, tenantId: tenant, roundId, id: id_, previous,
  });

  return tx(tenant, async (trx) => {
    if (kind === 'round') {
      const row = await trx('rounds').where({ id: roundId, tenant_id: tenant }).first('name');
      if (!row) return null;
      await trx('rounds').where({ id: roundId, tenant_id: tenant }).update({ name: replacement });
      return done(roundId, row.name);
    }

    if (kind === 'tag') {
      // Read-modify-write the whole array: `tags` is one jsonb value, not rows.
      // J() is not optional here — a raw JS array binding into jsonb is turned
      // into a Postgres array literal and throws 22P02.
      const row = await trx('rounds').where({ id: roundId, tenant_id: tenant }).first('tags');
      const tags = (row && row.tags) || [];
      const tag = tags.find((tg) => tg.id === targetId);
      if (!tag) return null;
      const previous = tag.name;
      await trx('rounds').where({ id: roundId, tenant_id: tenant })
        .update({ tags: J(tags.map((tg) => (tg.id === targetId ? { ...tg, name: replacement } : tg))) });
      return done(targetId, previous);
    }

    if (kind === 'filter') {
      // A saved filter's name (#1328): the same read-modify-write as a tag —
      // `saved_filters` is one jsonb array, so J() it.
      const row = await trx('rounds').where({ id: roundId, tenant_id: tenant })
        .first('saved_filters as savedFilters');
      const list = (row && row.savedFilters) || [];
      const hit = list.find((f) => f.id === targetId);
      if (!hit) return null;
      await trx('rounds').where({ id: roundId, tenant_id: tenant })
        .update({ saved_filters: J(list.map((f) => (f.id === targetId ? { ...f, name: replacement } : f))) });
      return done(targetId, hit.name);
    }

    if (kind === 'expansion') {
      // Read-modify-write the game's whole `expansions` array, the same shape
      // the `tag` branch above uses and for the same reason: it is one jsonb
      // value, not rows. Located by scanning the shelf, because the caller
      // names only { roundId, id } — see roundContent.
      const rows = await trx('games').where({ round_id: roundId, tenant_id: tenant }).select('id', 'data');
      const owner = rows.find((r) => (r.data.expansions || []).some((e) => e.id === targetId));
      if (!owner) return null;
      const list = owner.data.expansions;
      const previous = list.find((e) => e.id === targetId).title;
      await trx('games').where({ id: owner.id, round_id: roundId, tenant_id: tenant }).update({
        data: mergeData({
          expansions: list.map((e) => (e.id === targetId ? { ...e, title: replacement } : e)),
        }),
      });
      return done(targetId, previous);
    }

    if (kind === 'scoreCategory') {
      // Across the shelf like an expansion; the id survives so a session's
      // stored scoreParts still resolve. Tombstones included.
      const rows = await trx('games').where({ round_id: roundId, tenant_id: tenant }).select('id', 'data');
      const owner = rows.find((r) => scoreCategoryList(r.data).some((c) => c.id === targetId));
      if (!owner) return null;
      const list = owner.data.scoreCategories;
      const previous = list.find((c) => c && c.id === targetId).name;
      await trx('games').where({ id: owner.id, round_id: roundId, tenant_id: tenant }).update({
        data: mergeData({
          scoreCategories: list.map((c) => (c && c.id === targetId ? { ...c, name: replacement } : c)),
        }),
      });
      return done(targetId, previous);
    }

    if (kind === 'loan') {
      // Every copy of the name at once (#1822): the game's current loan and
      // each lend/return line in the Chronik, which outlive the loan. The loan
      // itself stays, so the box is still out of the draw.
      const games = await trx('games').where({ id: targetId, round_id: roundId, tenant_id: tenant }).select('id', 'data');
      const acts = await loanActivities(trx, roundId, targetId);
      const holders = loanHolders(games, acts, targetId);
      if (!holders.length) return null;
      if (games[0] && games[0].data.loan) {
        await trx('games').where({ id: targetId, round_id: roundId, tenant_id: tenant })
          .update({ data: mergeData({ loan: { ...games[0].data.loan, to: replacement } }) });
      }
      if (acts.length) {
        await trx('activities').where({ round_id: roundId, tenant_id: tenant })
          .whereIn('id', acts.map((a) => a.id))
          .update({ data: mergeData({ to: replacement }) });
      }
      return done(targetId, joinLoanNames(holders));
    }

    // Explicit rather than `kind === 'game' ? 'games' : 'members'`: that shape
    // makes MEMBERS the fallback for anything unrecognised, so an unknown kind
    // would go looking in — and possibly redact — a member row, while the JSON
    // backend returns null for it. Unreachable through the route (z.enum), but
    // the two backends owe the contract identical behaviour.
    const target = { game: ['games', 'title'], member: ['members', 'name'] }[kind];
    if (!target) return null;
    const [table, field] = target;

    // The same where-clause on the read and the write. They must not drift: a
    // write scoped more loosely than the read it was authorised by is how a
    // later copy-paste of this line escapes its round.
    const where = { id: targetId, round_id: roundId, tenant_id: tenant };
    const row = await trx(table).where(where).first('data');
    if (!row) return null;
    await trx(table).where(where).update({ data: mergeData({ [field]: replacement }) });
    await redactCopies(trx, tenant, roundId, kind, targetId, row.data[field], replacement);
    return done(targetId, row.data[field]);
  });
}

/* ---------------------------- Instance metrics ------------------------------ */
/*
 * Aggregate usage numbers for the operator's Kennzahlen card (#404). See the
 * JSON backend for the contract (counts + quota peaks, demo tenants excluded
 * from everything; no `now`, since #1124 left it with no date window at all).
 * What this backend adds:
 *
 *  - THE ROUND TABLES MUST BE READ UNDER atx(). rounds/games/sessions are
 *    RLS-scoped, and a plain query outside a transaction that sets a scope sees
 *    ZERO rows under a non-superuser role — no error, just a healthy-looking
 *    zero on the card while production is full of data. Reads are exactly what
 *    the additive FOR SELECT admin escape exists for. test/repo.postgres.test.js
 *    pins it through a plain role, because this file's own connection in CI is a
 *    superuser and bypasses RLS entirely.
 *  - `::int` ON EVERY count(). pg hands a bigint back as a STRING, so a raw
 *    count would make this backend answer '3' where the JSON one answers 3, and
 *    any sum of them would concatenate.
 *  - users / round_grants / invitations / friendships are un-scoped, no-RLS
 *    tables (like moderation_log), so they take plain knex with no transaction.
 *
 * The demo exclusion is a LIKE prefix match built from DEMO_TENANT_PREFIX. That
 * is safe only because the prefix contains no LIKE metacharacter — a prefix
 * gaining a `%` or `_` would need an ESCAPE clause here.
 */
async function instanceMetrics() {
  const demoLike = `${DEMO_TENANT_PREFIX}%`;

  /* #1174 — the tenants the Funktionsnutzung card leaves out, and the predicate
     every adoption figure carries. See lib/repo/json.js's instanceMetrics for
     WHY the exclusion reaches `adoption`, `designAdoption` and `social` but never
     `content`, `rounds`, `accounts` or `peaks`; this comment covers only what is
     Postgres-specific.

     ONE JSON STRING BINDING, and the obvious alternative is SILENTLY WRONG.
     Knex does not expand an array binding for a raw `?` — it hands the array to
     node-pg, which serializes it as a Postgres array LITERAL, so the comparison
     is against one string rather than against a list. Measured on PG 18:

       select 'x' not in (?)                                     -- ['x'] -> TRUE
       select 'x' <> ALL(?)                                      -- ['x'] -> false
       select 'x' not in (select jsonb_array_elements_text(?))    -- '["x"]' -> false

     The first form keeps the row it was written to exclude, with no error — so
     the card would quietly report the operator's own tenants after all, and only
     on the one instance that set the variable. `<> ALL(?)` is correct too; the
     jsonb form is used because it reads identically in a WHERE and inside a
     FILTER, which is where most of these sit.

     An EMPTY list makes the subquery empty, so the predicate is TRUE for
     everybody — deliberately the same SQL the excluding path runs, so CI
     exercises the real expression rather than a `true` shortcut it would never
     take in anger. */
  const EXCL_LIST = excludedTenants();
  const EXCL = JSON.stringify(EXCL_LIST);
  // The same list as a Set, for the one figure reduced in JS rather than in SQL
  // (the per-tenant round counts, which are already fetched row-per-tenant).
  const exclSet = new Set(EXCL_LIST);
  const inExcl = (col) => `${col} in (select jsonb_array_elements_text(?::jsonb))`;
  const kept = (col) => `${col} not in (select jsonb_array_elements_text(?::jsonb))`;
  const keptTenant = kept('tenant_id');
  const keptUser = kept("coalesce(data->>'tenantId', '')");

  /* The funnel's predicates, restated from the JS the JSON backend requires
     (public/js/session-outcome.js + its two local helpers). Each one mirrors a
     single line there; the repo contract test compares the two backends' output
     for the same seeded data, which is what keeps them honest.

     `jsonb_typeof` before `jsonb_array_length` everywhere, for the reason the
     ownerIds filter below carries: the key is ABSENT on an ordinary session, and
     a legacy row holding a non-array would ERROR the whole query rather than
     being skipped. */
  const arr = (key) => `case when jsonb_typeof(data->'${key}') = 'array'
    then data->'${key}' else '[]'::jsonb end`;
  // A split parent is not counted at all — its tables are (sessionChildIds).
  const NOT_SPLIT = `jsonb_array_length(${arr('childSessionIds')}) = 0`;
  // Two PEOPLE with at least one rating. A person key alone is a seat that was
  // asked and never answered, which is why the empty object is excluded.
  const RATERS = `(select count(*) from jsonb_each(
    case when jsonb_typeof(data->'votes') = 'object' then data->'votes' else '{}'::jsonb end
  ) as v(person, games) where jsonb_typeof(v.games) = 'object' and v.games <> '{}'::jsonb)`;
  /* sessionEnding(): only a PLAYED session (not split, not cancelled, finished)
     can have recorded how it ended, and the endings are an ALLOWLIST — an
     unknown value reads as unrecorded, exactly as the shared module does. */
  const HAS_RESULT = `coalesce(data->>'cancelled', '') <> 'true'
    AND data->>'finished' = 'true'
    AND (jsonb_array_length(${arr('winnerIds')}) > 0
         OR data->>'ending' IN ('lost', 'noWinner', 'ongoing'))`;

  /* „Letzte sieben Tage" — lib/repo/json.js's lastWeekOf says WHAT and why.
     Postgres-specific: every stamp is compared as TEXT under COLLATE "C",
     never cast to timestamptz — a cast throws for the whole query on one
     malformed value (.claude/rules/admin-kennzahlen-card.md), and "C" makes the
     comparison bytewise like the JSON side's string `>=`; a locale collation
     may weigh the ISO punctuation differently. Both bounds take the window
     from the one JS derivation, never from now() in SQL. */
  const { since, until } = lastWeekWindow();
  const RECENT = (expr) => `(${expr}) COLLATE "C" BETWEEN ?::text AND ?::text`;
  const WIN = [since, until];
  /* NULL-SAFE on purpose: `importRef` is ABSENT on every ordinary session, so
     jsonb_typeof gives NULL, and `NOT (NULL = 'object')` is NULL — which FILTER
     drops, zeroing every non-import line. Measured in CI before this coalesce. */
  const IMPORTED = "coalesce(jsonb_typeof(data->'importRef'), '') = 'object'";

  // A legacy row could carry no tenantId at all; coalesce keeps it counted as a
  // real account, matching the JSON backend, where `undefined` is not demo.
  const accounts = await knex('users')
    .whereRaw("coalesce(data->>'tenantId', '') not like ?", [demoLike])
    .select(
      knex.raw('count(*)::int as total'),
      knex.raw("count(*) FILTER (WHERE data->>'emailVerified' = 'true')::int as verified"),
      knex.raw("count(*) FILTER (WHERE data->>'disabled' = 'true')::int as disabled"),
      /* `coalesce(…, '') <> ''`, never `is not null`: the takedown path clears
         an avatar to JSON null, and the JSON backend's `!!u.avatar` is falsy for
         null, undefined AND the empty string. `is not null` would count a
         cleared-to-'' row that the other backend does not, and the two would
         report different numbers from the same data (#941). */
      knex.raw("count(*) FILTER (WHERE coalesce(data->>'avatar', '') <> '')::int as with_avatar"),
      /* Containment, not a scan of the array: `identities` holds one entry per
         credential and `@>` asks "is there an element with this type", which is
         the JSON backend's `.some(i => i.type === 'passkey')` exactly. A NULL
         `identities` yields NULL rather than false, which FILTER drops — the
         same direction the JSON side's Array.isArray guard fails in. */
      knex.raw(`count(*) FILTER (
        WHERE data->'identities' @> '[{"type":"passkey"}]'::jsonb
          AND ${keptUser})::int as with_passkey`, [EXCL]),
      /* The adoption block's own account figures (#1174): its denominator and
         the BG Stats opt-in — which is OFF at registration, so this counts
         real choices. */
      knex.raw(`count(*) FILTER (WHERE ${keptUser})::int as adoption_total`, [EXCL]),
      knex.raw(`count(*) FILTER (
        WHERE data->>'bgStats' = 'true'
          AND ${keptUser})::int as with_bgstats`, [EXCL]),
      /* bestätigt as an adoption-scoped twin (#1480): the same predicate as
         `verified` above, so with ADMIN_EXCLUDE_TENANTS unset the two agree. */
      knex.raw(`count(*) FILTER (
        WHERE data->>'emailVerified' = 'true'
          AND ${keptUser})::int as adoption_verified`, [EXCL]),
      knex.raw(`count(*) FILTER (
        WHERE ${RECENT("data->>'createdAt'")}
          AND ${keptUser})::int as recent_registrations`, [...WIN, EXCL]),
      // A refresh token issued in the window — login or rotation (json.js says
      // why the two cannot be told apart). The typeof guards keep a malformed
      // list or entry from erroring the whole query.
      knex.raw(`count(*) FILTER (
        WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(${arr('refreshTokens')}) AS t(tok)
          WHERE jsonb_typeof(t.tok) = 'object' AND ${RECENT("t.tok->>'createdAt'")})
          AND ${keptUser})::int as recent_active`, [...WIN, EXCL]),
    )
    .first();

  const keptOwner = kept("coalesce(data->>'ownerTenantId', '')");

  const shared = await knex('round_grants')
    .whereRaw("coalesce(data->>'ownerTenantId', '') not like ?", [demoLike])
    .whereRaw(keptOwner, [EXCL])
    .countDistinct('round_id as n')
    .first();

  // Rounds by their FIRST grant, like the JSON side: a later second invitee
  // does not make a round newly shared again. min() skips a NULL stamp.
  const sharedRecent = await knex
    .from(knex('round_grants')
      .whereRaw("coalesce(data->>'ownerTenantId', '') not like ?", [demoLike])
      .whereRaw(keptOwner, [EXCL])
      .groupBy('round_id')
      .select(knex.raw(`min((data->>'createdAt') COLLATE "C") as first`))
      .as('g'))
    .whereRaw(RECENT('first'), WIN)
    .count('* as n')
    .first();

  const invitations = await knex('invitations')
    .whereRaw("data->>'status' = 'pending'")
    .whereRaw("coalesce(data->>'ownerTenantId', '') not like ?", [demoLike])
    .whereRaw(keptOwner, [EXCL])
    .count('* as n')
    .first();

  // A friendship row carries two ACCOUNT ids and no tenant, so the demo filter
  // has to go through users — the JSON backend does the same with a Set of demo
  // account ids.
  const friendships = await knex('friendships')
    .whereRaw("data->>'status' = 'accepted'")
    .whereNotExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id in (friendships.user_lo, friendships.user_hi)')
      .whereRaw("users.data->>'tenantId' like ?", [demoLike]))
    // …and the same for an EXCLUDED tenant's accounts, through the same join —
    // the JSON backend builds a Set of their ids for exactly this reason.
    .whereNotExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id in (friendships.user_lo, friendships.user_hi)')
      .whereRaw(inExcl("coalesce(users.data->>'tenantId', '')"), [EXCL]))
    .select(
      knex.raw('count(*)::int as n'),
      knex.raw(`count(*) FILTER (WHERE ${RECENT("data->>'acceptedAt'")})::int as recent`, WIN),
      // #1783: the pairs that have exchanged a direct message. Both tables keep
      // the pair in the same canonical (lo, hi) order, so equality joins them.
      knex.raw(`count(*) FILTER (WHERE EXISTS (SELECT 1 FROM direct_messages dm
        WHERE dm.user_lo = friendships.user_lo AND dm.user_hi = friendships.user_hi))::int as with_dm`),
    )
    .first();

  // #1783: direct messages written in the window — the friendships filter,
  // since a message also carries two account ids and no tenant.
  const directRecent = await knex('direct_messages')
    .whereNotExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id in (direct_messages.user_lo, direct_messages.user_hi)')
      .whereRaw("users.data->>'tenantId' like ?", [demoLike]))
    .whereNotExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id in (direct_messages.user_lo, direct_messages.user_hi)')
      .whereRaw(inExcl("coalesce(users.data->>'tenantId', '')"), [EXCL]))
    .select(knex.raw(`count(*) FILTER (WHERE ${RECENT("data->>'createdAt'")})::int as recent`, WIN))
    .first();

  // The weekly quiz (#743): accounts with a submission for THIS week's round.
  // A submission carries an account id and no tenant, so the demo and exclusion
  // filters go through users — the friendships shape above. Plain knex: the
  // table is global, with no RLS.
  const quizPlayers = await knex('quiz_submissions')
    .where({ week: weekKey() })
    .whereExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id = quiz_submissions.user_id')
      .whereRaw("coalesce(users.data->>'tenantId', '') not like ?", [demoLike])
      .whereRaw(kept("coalesce(users.data->>'tenantId', '')"), [EXCL]))
    .count('* as n')
    .first();

  /* Rounds holding an invite link (#1515). PLAIN knex, NOT atx(): the table
     is global and not under RLS (lib/repo/migrations/20261008120000_round_invite_links.js
     — the token is what produces the tenant), so it keeps the OWNER's tenant in
     `data`, which is what the demo filter and the exclusion read. */
  const inviteLinks = await knex('round_invite_links')
    .whereRaw("coalesce(data->>'ownerTenantId', '') not like ?", [demoLike])
    .whereRaw(keptOwner, [EXCL])
    .select(knex.raw('count(distinct round_id)::int as n'))
    .first();

  /* Accounts with a price watch (#680). Global, no RLS
     (20261009120000_price_watches.js), keyed by account — so filtered through
     users, the quiz shape above. */
  const priceWatchers = await knex('price_watches')
    .whereExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id = price_watches.user_id')
      .whereRaw("coalesce(users.data->>'tenantId', '') not like ?", [demoLike])
      .whereRaw(kept("coalesce(users.data->>'tenantId', '')"), [EXCL]))
    .select(knex.raw('count(distinct user_id)::int as n'))
    .first();

  /* Accounts with a push subscription (#1785). Global, no RLS
     (20261126120000_push_subscriptions.js), keyed by account — the price
     watch shape above. */
  const pushSubscribers = await knex('push_subscriptions')
    .whereExists((qb) => qb
      .select(knex.raw('1'))
      .from('users')
      .whereRaw('users.id = push_subscriptions.user_id')
      .whereRaw("coalesce(users.data->>'tenantId', '') not like ?", [demoLike])
      .whereRaw(kept("coalesce(users.data->>'tenantId', '')"), [EXCL]))
    .select(knex.raw('count(distinct user_id)::int as n'))
    .first();

  /* Which design accounts wear (#1201). PLAIN knex: `users` carries no RLS
     (lib/repo/migrations/20260719000000_initial_schema.js lists the five RLS
     tables, and no later migration adds it), exactly like the account figures
     above.

     Grouped by the RAW stored pair and folded in JS rather than resolved in
     SQL, because the resolution is the registry's `enabled` gate against
     NODE_ENV — lib/account-design.js, the function /me answers with. Restating
     that in SQL would be a second copy of the gate, i.e. a card that could
     report an account on a design its owner is not shown. The raw keys never
     leave this function: tallyDesignAdoption keys its output by offered id only.

     `answered` is whether the chooser was ever answered (#1202): the fold needs
     it to resolve the flip's lazy default, under which an account that never
     answered wears the face whatever it stores. `->>` reads a JSON null as SQL
     NULL, so coalescing to '' and testing for non-empty is the other backend's
     `Boolean(u.designChooserSeen)` exactly. */
  const designRows = await knex('users')
    .whereRaw("coalesce(data->>'tenantId', '') not like ?", [demoLike])
    .whereRaw(keptUser, [EXCL])
    .select(
      knex.raw("data->>'design' as design"),
      knex.raw("coalesce(data->>'designChooserSeen', '') <> '' as answered"),
      knex.raw('count(*)::int as n'),
    )
    .groupByRaw("data->>'design', coalesce(data->>'designChooserSeen', '') <> ''");

  /* „Einfacher Modus" (#1646): only accounts that stored a non-default value
     are fetched — `all` set or a non-empty `except` — so the read is bounded by
     uptake rather than by the account count, and the reduction is the SAME
     function the JSON backend runs (restating "effective hide" in SQL would be
     a second copy of the formula). `users` carries no RLS, so no escape. */
  const simpleRows = await knex('users')
    .whereRaw("coalesce(data->>'tenantId', '') not like ?", [demoLike])
    .whereRaw(keptUser, [EXCL])
    /* A CASE, not `typeof = 'array' AND length > 0`: SQL does not promise to
       evaluate AND left to right, so a stored non-array `except` could reach
       jsonb_array_length and error the whole panel. A malformed value reads as
       empty here and as nothing to tally in the JS reduction, alike. */
    .whereRaw(`jsonb_typeof(data->'simpleMode') = 'object' AND (
      data->'simpleMode'->>'all' = 'true'
      OR CASE WHEN jsonb_typeof(data->'simpleMode'->'except') = 'array'
        THEN jsonb_array_length(data->'simpleMode'->'except') > 0 ELSE false END)`)
    .select(knex.raw("data->'simpleMode' as sm"));
  const simple = tallySimpleMode(simpleRows.map((r) => r.sm));

  const rounds = await atx(async (trx) => {
    // Awaited one at a time: a single transaction runs on ONE connection and
    // cannot serve concurrent queries.
    const perTenant = await trx('rounds')
      .whereRaw('tenant_id not like ?', [demoLike])
      .groupBy('tenant_id')
      // The tenant rides along so the ADOPTION round total is reduced out of
      // this same read rather than fetched again — one scan, so the card's
      // denominator cannot disagree with the peak beside it about which rounds
      // were counted.
      .select('tenant_id', trx.raw('count(*)::int as n'));

    // `n` counts every row (the quota does too); `active` is the Regal's own
    // three-state predicate, which is what the public counter publishes (#564).
    const games = await trx('games')
      .whereRaw('tenant_id not like ?', [demoLike])
      .select(
        trx.raw('count(*)::int as n'),
        trx.raw(`count(*) FILTER (
          WHERE (data->>'retired')::boolean IS NOT TRUE
            AND (data->>'completed')::boolean IS NOT TRUE
            AND (data->>'wish')::boolean IS NOT TRUE
            AND (data->>'guestGame')::boolean IS NOT TRUE)::int as active`),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant})::int as adoption_n`, [EXCL]),
        /* #1803. purchasePrice, loan and playtimeOverride are ABSENT when
           cleared (updateGame / setGameLoan drop the key), never null, so key
           existence is the whole predicate — jsonb_exists(), never the jsonb
           `?` operator, which Knex would read as a binding. scoreCategories
           (#1780) is the round's own list, NOT `categories` (BoardGameGeek's),
           and `arr` guards jsonb_array_length as everywhere else here. */
        trx.raw(`count(*) FILTER (WHERE jsonb_exists(data, 'purchasePrice')
            AND ${keptTenant})::int as with_price`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE jsonb_exists(data, 'loan')
            AND ${keptTenant})::int as lent`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE jsonb_array_length(${arr('scoreCategories')}) > 0
            AND ${keptTenant})::int as with_score_categories`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE jsonb_exists(data, 'playtimeOverride')
            AND ${keptTenant})::int as with_playtime_override`, [EXCL]),
      )
      .first();

    // Seats, not accounts — see the JSON backend for why they are not deduped.
    const members = await trx('members')
      .whereRaw('tenant_id not like ?', [demoLike])
      .select(trx.raw('count(*)::int as n'))
      .first();

    // The fullest shelf, as a top-1 grouped read rather than a max-over-subquery:
    // same answer, and it reuses the games_round_idx scan.
    const fullestRound = await trx('games')
      .whereRaw('tenant_id not like ?', [demoLike])
      .groupBy('round_id')
      .select(trx.raw('count(*)::int as n'))
      .orderBy('n', 'desc')
      .limit(1)
      .first();

    // `tags` stays NULL until a round defines its first tag (absent-key parity),
    // so it needs the coalesce before jsonb_array_length; the outer one covers
    // "no rounds at all", where max() is NULL.
    const tags = await trx('rounds')
      .whereRaw('tenant_id not like ?', [demoLike])
      .select(
        trx.raw("coalesce(max(jsonb_array_length(coalesce(tags, '[]'::jsonb))), 0)::int as n"),
        /* #1823, same scan. The group challenge (#1779) counts as used when one
           is running OR one finished into the history; setChallenge stores an
           empty history as NULL, and the CASE keeps a stored non-array from
           reaching jsonb_array_length (SQL does not promise AND's order). The
           draw boost (#1777) is NULL until first switched on and `false`
           after being switched off, so IS TRUE is the whole predicate. */
        trx.raw(`count(*) FILTER (
          WHERE (jsonb_typeof(challenge) = 'object'
            OR CASE WHEN jsonb_typeof(challenge_history) = 'array'
              THEN jsonb_array_length(challenge_history) > 0 ELSE false END)
            AND ${keptTenant})::int as with_challenge`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE jsonb_typeof(challenge) = 'object'
            AND ${keptTenant})::int as active_challenge`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE draw_boost IS TRUE AND ${keptTenant})::int as draw_boost`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE measured_playtime IS TRUE AND ${keptTenant})::int as measured_playtime`, [EXCL]),
        // Rounds read back in from a data export (#1756) — NULL for every other.
        trx.raw(`count(*) FILTER (
          WHERE imported_from = 'export' AND ${keptTenant})::int as imported`, [EXCL]),
      )
      .first();

    const sessions = await trx('sessions')
      .whereRaw('tenant_id not like ?', [demoLike])
      .select(
        trx.raw('count(*)::int as total'),
        trx.raw("count(*) FILTER (WHERE data->>'finished' = 'true')::int as finished"),
        // „Wie war's?" (#1838): `verdicts` is an ABSENT key until someone gives
        // one, and setVerdict prunes an emptied map, so an object is non-empty
        // in practice — the `<> '{}'` matches the JSON walk regardless.
        trx.raw(`count(*) FILTER (
          WHERE jsonb_typeof(data->'verdicts') = 'object' AND data->'verdicts' <> '{}'::jsonb
            AND ${keptTenant})::int as with_verdicts`, [EXCL]),
        // Points (#1630) and the automa (#1672): absent keys, and independent —
        // an automa may be stored with nobody's points. The typeof guard keeps
        // a missing key (NULL) and a non-object out, as the JSON walk does.
        trx.raw(`count(*) FILTER (
          WHERE jsonb_typeof(data->'scores') = 'object' AND data->'scores' <> '{}'::jsonb
            AND ${keptTenant})::int as with_points`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE jsonb_typeof(data->'automa') = 'object'
            AND ${keptTenant})::int as with_automa`, [EXCL]),
        // An imported play (#1665), by its source. `importRef` is ABSENT on
        // every other session; `->>` on a missing key is NULL and so matches
        // neither source — the same answer the JSON backend's walk gives.
        trx.raw(`count(*) FILTER (
          WHERE data->'importRef'->>'source' = 'bgstats'
            AND ${keptTenant})::int as imported_bgstats`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE data->'importRef'->>'source' = 'bgg'
            AND ${keptTenant})::int as imported_bgg`, [EXCL]),
        trx.raw(`count(*) FILTER (
          WHERE data->'importRef'->>'source' = 'myludo'
            AND ${keptTenant})::int as imported_myludo`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant})::int as adoption_total`, [EXCL]),
        /* The funnel (#1174). INDEPENDENT shares of `started`, not a
           shrinking pipeline: a direct-pick session is born chosen with no
           votes at all, so „bewertet" is not a predecessor of „Spiel gewählt".
           Every line restates one branch of the JSON backend's walk; the repo
           contract compares the two. */
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT})::int as f_started`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT} AND ${RATERS} >= 2)::int as f_rated`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT}
          AND coalesce(data->>'chosenGameId', '') <> '')::int as f_chosen`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT} AND data->>'finished' = 'true')::int as f_played`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT} AND ${HAS_RESULT})::int as f_result`, [EXCL]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT} AND data->>'cancelled' = 'true')::int as f_cancelled`, [EXCL]),
        // „mit Foto" (#1774): a share of the PLAYED line, so both predicates.
        trx.raw(`count(*) FILTER (WHERE ${keptTenant}
          AND ${NOT_SPLIT} AND data->>'finished' = 'true'
          AND data->>'photo' IS NOT NULL)::int as f_photo`, [EXCL]),
        // „Letzte sieben Tage": imports apart, dated by their `imported` event.
        trx.raw(`count(*) FILTER (WHERE ${keptTenant} AND NOT ${IMPORTED}
          AND ${NOT_SPLIT} AND ${RECENT("data->>'createdAt'")})::int as w_started`, [EXCL, ...WIN]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant} AND NOT ${IMPORTED}
          AND ${NOT_SPLIT} AND data->>'finished' = 'true'
          AND ${RECENT("data->>'finishedAt'")})::int as w_played`, [EXCL, ...WIN]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant} AND NOT ${IMPORTED}
          AND ${NOT_SPLIT} AND data->>'cancelled' = 'true'
          AND ${RECENT("data->>'cancelledAt'")})::int as w_cancelled`, [EXCL, ...WIN]),
        trx.raw(`count(*) FILTER (WHERE ${keptTenant} AND ${IMPORTED}
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(${arr('events')}) AS e(ev)
            WHERE jsonb_typeof(e.ev) = 'object' AND e.ev->>'type' = 'imported'
              AND ${RECENT("e.ev->>'at'")}))::int as w_imported`, [EXCL, ...WIN]),
      )
      .first();

    /* Rounds by how many sessions they FINISHED. Grouped per round and then
       banded, because the question is about rounds rather than sessions.

       Only `one` and `many` come from here: a round that never held a session
       has no row in this group-by at all, and one whose sessions all went
       unfinished lands in neither band — both are „keine", which is therefore
       derived by subtraction from the adoption round total. Counting `none`
       here instead would silently drop the first kind, which is precisely the
       round the tile exists to count. */
    const finishedBands = await trx
      .select(
        trx.raw('count(*) FILTER (WHERE n = 1)::int as one'),
        trx.raw('count(*) FILTER (WHERE n >= 2)::int as many'),
      )
      .from(trx('sessions')
        .whereRaw('tenant_id not like ?', [demoLike])
        .whereRaw(keptTenant, [EXCL])
        .groupBy('round_id')
        .select(trx.raw("count(*) FILTER (WHERE data->>'finished' = 'true')::int as n"))
        .as('per_round'))
      .first();

    /* Accounts that never started anything (#1174). Inside atx() because it
       reads `rounds`, which is RLS-scoped — a plain query would match zero rows
       and report that EVERY account is roundless, with no error and a perfectly
       plausible-looking number (.claude/rules/admin-kennzahlen-card.md). `users`
       carries no RLS, so joining it in here costs nothing.

       The tenant fallback mirrors the JSON backend's `tenantOf`: a legacy row
       with no tenantId belongs to 'default', and nullif catches the empty
       string that coalesce alone would keep. */
    const roundless = await trx('users')
      .whereRaw("coalesce(data->>'tenantId', '') not like ?", [demoLike])
      .whereRaw(keptUser, [EXCL])
      .whereNotExists((qb) => qb
        .select(trx.raw('1'))
        .from('rounds')
        .whereRaw("rounds.tenant_id = coalesce(nullif(users.data->>'tenantId', ''), 'default')"))
      .select(trx.raw('count(*)::int as n'))
      .first();

    /* Chat (#1781) and session comments (#1782). Under atx(): round_messages is
       RLS-scoped with an admin-read policy (20261112120000_round_messages.js),
       so outside the escape a plain role reads 0 — a plausible "nobody chats".
       `session_id` is NULL on a round-level message (20261113120000). The
       window compares the stamp as TEXT, like every other weekly line. */
    const chat = await trx('round_messages')
      .whereRaw('tenant_id not like ?', [demoLike])
      .whereRaw(keptTenant, [EXCL])
      .select(
        trx.raw('count(distinct round_id) FILTER (WHERE session_id IS NULL)::int as rounds'),
        trx.raw('count(distinct session_id)::int as sessions'),
        trx.raw(`count(*) FILTER (WHERE ${RECENT("data->>'createdAt'")})::int as recent`, WIN),
      )
      .first();

    // Rounds USING each shelf state — "do groups reach for the archive and the
    // wishlist at all", which the games totals above do not answer.
    const shelfUse = await trx('games')
      .whereRaw('tenant_id not like ?', [demoLike])
      .select(
        trx.raw(`count(distinct round_id) FILTER (
          WHERE data->>'retired' = 'true' AND ${keptTenant})::int as retired`, [EXCL]),
        trx.raw(`count(distinct round_id) FILTER (
          WHERE data->>'completed' = 'true' AND ${keptTenant})::int as completed`, [EXCL]),
        trx.raw(`count(distinct round_id) FILTER (
          WHERE data->>'wish' = 'true' AND ${keptTenant})::int as wish`, [EXCL]),
        // Rounds a guest brought a game to (#1681) — a visitor's box.
        trx.raw(`count(distinct round_id) FILTER (
          WHERE data->>'guestGame' = 'true' AND ${keptTenant})::int as guest`, [EXCL]),
      )
      .first();

    return {
      // Reduced here, never Math.max(...arr): a spread is capped by the engine's
      // argument limit, and tenant count is the one number here that grows with
      // no quota bounding it.
      roundCounts: perTenant.reduce(
        (acc, r) => ({
          total: acc.total + r.n,
          max: Math.max(acc.max, r.n),
          adoption: acc.adoption + (exclSet.has(r.tenant_id) ? 0 : r.n),
        }),
        { total: 0, max: 0, adoption: 0 },
      ),
      games: games.n,
      adoptionGames: games.adoption_n,
      finishedBands,
      roundless: roundless.n,
      activeGames: games.active,
      gamesWithPurchasePrice: games.with_price,
      gamesLent: games.lent,
      gamesWithScoreCategories: games.with_score_categories,
      gamesWithPlaytimeOverride: games.with_playtime_override,
      members: members.n,
      maxGamesPerRound: fullestRound ? fullestRound.n : 0,
      maxTagsPerRound: tags.n,
      roundsWithChallenge: tags.with_challenge,
      roundsWithActiveChallenge: tags.active_challenge,
      roundsWithDrawBoost: tags.draw_boost,
      roundsWithMeasuredPlaytime: tags.measured_playtime,
      roundsImported: tags.imported,
      chat,
      sessions,
      shelfUse,
    };
  });

  return {
    accounts: {
      total: accounts.total,
      verified: accounts.verified,
      disabled: accounts.disabled,
      withAvatar: accounts.with_avatar,
    },
    rounds: {
      total: rounds.roundCounts.total,
    },
    /* `activeGames`, `members` and `sessionsFinished` are no longer on the
       operator card (#1124) but are NOT dead — lib/public-stats.js reads exactly
       these three for the public landing counters (#564), where an absent field
       fails its threshold and blanks the block with no error. */
    content: {
      games: rounds.games,
      activeGames: rounds.activeGames,
      members: rounds.members,
      sessions: rounds.sessions.total,
      sessionsFinished: rounds.sessions.finished,
    },
    // AI apps connected and MCP calls made (#1898).
    mcp: await mcpUsage.mcpFigures((qb) => qb
      .whereRaw("coalesce(users.data->>'tenantId', '') not like ?", [demoLike])
      .whereRaw(kept("coalesce(users.data->>'tenantId', '')"), [EXCL])),
    adoption: {
      roundsWithRetired: rounds.shelfUse.retired,
      roundsWithCompleted: rounds.shelfUse.completed,
      roundsWithWish: rounds.shelfUse.wish,
      roundsWithGuestGame: rounds.shelfUse.guest,
      roundsWithChat: rounds.chat.rounds,
      roundsWithChallenge: rounds.roundsWithChallenge,
      roundsWithActiveChallenge: rounds.roundsWithActiveChallenge,
      roundsWithDrawBoost: rounds.roundsWithDrawBoost,
      roundsWithMeasuredPlaytime: rounds.roundsWithMeasuredPlaytime,
      roundsImported: rounds.roundsImported,
      roundsWithInviteLink: inviteLinks.n,
      gamesWithPurchasePrice: rounds.gamesWithPurchasePrice,
      gamesLent: rounds.gamesLent,
      gamesWithScoreCategories: rounds.gamesWithScoreCategories,
      gamesWithPlaytimeOverride: rounds.gamesWithPlaytimeOverride,
      sessionsWithComment: rounds.chat.sessions,
      sessionsWithVerdicts: rounds.sessions.with_verdicts,
      sessionsWithPoints: rounds.sessions.with_points,
      sessionsWithAutoma: rounds.sessions.with_automa,
      sessionsImported: rounds.sessions.imported_bgstats + rounds.sessions.imported_bgg
        + rounds.sessions.imported_myludo,
      sessionsImportedBgStats: rounds.sessions.imported_bgstats,
      sessionsImportedBgg: rounds.sessions.imported_bgg,
      sessionsImportedMyludo: rounds.sessions.imported_myludo,
      accountsWithPasskey: accounts.with_passkey,
      accountsWithPriceWatch: priceWatchers.n,
      accountsWithPush: pushSubscribers.n,
      // The card's own denominators and the account figures — see the
      // JSON backend for what each one means and why it is not `accounts.total`.
      accountsTotal: accounts.adoption_total,
      roundsTotal: rounds.roundCounts.adoption,
      gamesTotal: rounds.adoptionGames,
      sessionsTotal: rounds.sessions.adoption_total,
      accountsVerified: accounts.adoption_verified,
      accountsWithoutRound: rounds.roundless,
      accountsWithBgStats: accounts.with_bgstats,
      accountsSimpleModeAll: simple.all,
      accountsSimpleModeAny: simple.any,
      accountsSimpleModeHidden: simple.hidden,
      accountsPlayedQuiz: Number(quizPlayers.n),
      funnel: {
        started: rounds.sessions.f_started,
        rated: rounds.sessions.f_rated,
        chosen: rounds.sessions.f_chosen,
        played: rounds.sessions.f_played,
        result: rounds.sessions.f_result,
        cancelled: rounds.sessions.f_cancelled,
        photo: rounds.sessions.f_photo,
      },
      roundsByFinished: {
        // Derived, not counted — see the finishedBands query for why `none`
        // cannot come out of the group-by.
        none: rounds.roundCounts.adoption
          - rounds.finishedBands.one - rounds.finishedBands.many,
        one: rounds.finishedBands.one,
        many: rounds.finishedBands.many,
      },
      lastWeek: {
        registrations: accounts.recent_registrations,
        activeAccounts: accounts.recent_active,
        sessionsStarted: rounds.sessions.w_started,
        sessionsPlayed: rounds.sessions.w_played,
        sessionsCancelled: rounds.sessions.w_cancelled,
        sessionsImported: rounds.sessions.w_imported,
        roundsShared: Number(sharedRecent.n),
        friendships: friendships.recent,
        messages: rounds.chat.recent,
        directMessages: directRecent.recent,
      },
    },
    designAdoption: tallyDesignAdoption(designRows),
    social: {
      sharedRounds: Number(shared.n),
      invitationsOpen: Number(invitations.n),
      friendships: Number(friendships.n),
      friendshipsWithMessages: Number(friendships.with_dm),
    },
    peaks: {
      roundsPerTenant: rounds.roundCounts.max,
      gamesPerRound: rounds.maxGamesPerRound,
      tagsPerRound: rounds.maxTagsPerRound,
      // #1781: the fullest tenant's chat, against MAX_MESSAGES_PER_TENANT.
      // Under atx(): round_messages is RLS-scoped, and outside the escape a
      // plain role reads 0 — a plausible "nobody chats" (admin-kennzahlen-card.md).
      messagesPerTenant: Number((await atx((trx) => trx
        .from(trx('round_messages').whereRaw('tenant_id not like ?', [demoLike])
          .groupBy('tenant_id').select(trx.raw('count(*) as n')).as('t'))
        .max('n as m').first())).m || 0),
      // #1774: the tenant with the most session photos, against
      // MAX_PHOTOS_PER_TENANT — under atx() for the same reason as the line above.
      photosPerTenant: Number((await atx((trx) => trx
        .from(trx('sessions').whereRaw('tenant_id not like ?', [demoLike]).whereRaw("data->>'photo' IS NOT NULL")
          .groupBy('tenant_id').select(trx.raw('count(*) as n')).as('t'))
        .max('n as m').first())).m || 0),
    },
  };
}

/* ------------------------- Public game aggregates --------------------------- */
/*
 * The JSON backend's publicGameAggregates, in SQL. Read json.js's header for
 * WHAT this returns and why it returns raw provider keys rather than titles —
 * this comment covers only what is Postgres-specific.
 *
 * ALL THREE READS RUN UNDER atx(). rounds/games/sessions are RLS-scoped, so a
 * plain query under a non-superuser role returns ZERO ROWS RATHER THAN AN ERROR
 * — the landing page would publish a healthy-looking "nothing yet" on production
 * while every superuser test stayed green (.claude/rules/admin-cross-tenant-escape.md §3,
 * the read form). The escape is FOR SELECT only, which is exactly what this
 * needs: it reads and writes nothing.
 *
 * The demo exclusion is a LIKE prefix match built from DEMO_TENANT_PREFIX, safe
 * only because the prefix contains no LIKE metacharacter — the same caveat
 * instanceMetrics carries.
 */
async function publicGameAggregates(now = new Date().toISOString()) {
  /* CALENDAR periods on the Europe/Berlin clock (#964), taken from the SHARED
     helper rather than from date_trunc('week' | 'month' | 'year', now AT TIME
     ZONE 'Europe/Berlin'). Postgres would do it natively and Monday-first, but
     then the two backends would hold two independent implementations of one
     boundary — and test/support/repo-contract.js asserts they agree to the hour
     across both DST transitions. One derivation, handed to both, cannot drift. */
  const period = periodBoundaries(now);
  const demoLike = `${DEMO_TENANT_PREFIX}%`;

  // The provider link, as the pair both grouped reads group by. Spelled once so
  // the owner read and the play read cannot key on different expressions.
  const PROVIDER = "data->'source'->>'provider'";
  const EXTERNAL = "data->'source'->>'externalId'";

  return atx(async (trx) => {
    // Awaited one at a time: a single transaction runs on ONE connection and
    // cannot serve concurrent queries.
    const owners = await trx('games')
      .whereRaw(`${EXTERNAL} is not null`)
      .whereRaw(`${PROVIDER} is not null`)
      // A wish is not owned; retired/completed games still are.
      .whereRaw("coalesce(data->>'wish', 'false') <> 'true'")
      // Nor is a guest game (#1681) — a visitor's box.
      .whereRaw("coalesce(data->>'guestGame', 'false') <> 'true'")
      .whereRaw('tenant_id not like ?', [demoLike])
      .groupByRaw(`${PROVIDER}, ${EXTERNAL}`)
      .select(
        trx.raw(`${PROVIDER} as provider`),
        trx.raw(`${EXTERNAL} as external_id`),
        // Displayed vs. gated — see the JSON backend for why these are two
        // numbers rather than one.
        trx.raw('count(distinct round_id)::int as shelves'),
        trx.raw('count(distinct tenant_id)::int as owners'),
      );

    // A play is a session joined to the game it settled on. The join is
    // on the games table's primary key, so `chosenGameId` resolves to exactly
    // one row or none.
    //
    // `g.round_id = s.round_id` is what keeps this equivalent to the JSON
    // backend, which can only ever look the id up in its own round's shelf. The
    // ids are minted globally unique, so for well-formed data the clause changes
    // nothing — but without it a malformed blob naming a game in a DIFFERENT
    // round would be counted there, and the two backends would answer
    // differently on exactly the input nobody has a fixture for.
    //
    // Dated by `createdAt`, matching the JSON backend and every other surface:
    // `finishedAt` is rewritten on every winner-chip re-POST, so bucketing on it
    // moved an old play into the current period (#1059).
    //
    // TWO SETS SHARE THIS READ (#1329). The period and all-time counts are
    // FINISHED plays — "most played" tiles, dated by `createdAt`. The `lift`
    // pair is the Regal's `playCounts` (public/js/vote-score.js): every
    // NON-CANCELLED session with a chosen game, finished or not, which is what
    // makes the Discover score's play lift the shelf's own. So the WHERE admits
    // the union and each count carries its own FILTER; a row can then carry
    // zero finished plays, which is exactly the JSON backend's shape.
    //
    // A split evening is not counted twice: its parent never carries a
    // `chosenGameId` (the routes refuse `/choice` on a split parent and `/split`
    // on a chosen one), so only the child tables count, once each.
    const playedAt = "coalesce(s.data->>'createdAt', '')";
    const finished = "s.data->>'finished' = 'true'";
    const liftable = "coalesce(s.data->>'cancelled', 'false') <> 'true'";
    const plays = await trx({ s: 'sessions' })
      .join({ g: 'games' }, 'g.id', trx.raw("s.data->>'chosenGameId'"))
      .whereRaw('g.round_id = s.round_id')
      .whereRaw(`(${finished} or ${liftable})`)
      .whereRaw(`g.data->'source'->>'externalId' is not null`)
      .whereRaw(`g.data->'source'->>'provider' is not null`)
      .whereRaw('s.tenant_id not like ?', [demoLike])
      .groupByRaw(`g.data->'source'->>'provider', g.data->'source'->>'externalId'`)
      .select(
        trx.raw(`g.data->'source'->>'provider' as provider`),
        trx.raw(`g.data->'source'->>'externalId' as external_id`),
        trx.raw(`count(*) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as plays_week`, [period.week]),
        trx.raw(`count(distinct s.tenant_id) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as tenants_week`, [period.week]),
        trx.raw(`count(*) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as plays_month`, [period.month]),
        trx.raw(`count(distinct s.tenant_id) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as tenants_month`, [period.month]),
        trx.raw(`count(*) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as plays_year`, [period.year]),
        trx.raw(`count(distinct s.tenant_id) FILTER (WHERE ${finished} and ${playedAt} >= ?)::int as tenants_year`, [period.year]),
        // ALL-TIME finished plays, for the „Dauerbrenner" card (#1035). No
        // `createdAt` cutoff — the JSON backend spells the empty cutoff because
        // it shares one loop over its window map; `playedAt >= ''` admits every
        // row, so the two forms are the same set.
        trx.raw(`count(*) FILTER (WHERE ${finished})::int as plays_all`),
        trx.raw(`count(distinct s.tenant_id) FILTER (WHERE ${finished})::int as tenants_all`),
        // The newest counted play per window (#1648), over the SAME rows each
        // count admits — it orders a tie on the play cards. `max` over an empty
        // FILTER is NULL, the JSON backend's "nothing counted yet".
        trx.raw(`max(${playedAt}) FILTER (WHERE ${finished} and ${playedAt} >= ?) as last_week`, [period.week]),
        trx.raw(`max(${playedAt}) FILTER (WHERE ${finished} and ${playedAt} >= ?) as last_month`, [period.month]),
        trx.raw(`max(${playedAt}) FILTER (WHERE ${finished} and ${playedAt} >= ?) as last_year`, [period.year]),
        trx.raw(`max(${playedAt}) FILTER (WHERE ${finished}) as last_all`),
        // The play LIFT (#1329): the Regal's definition, finished or not.
        trx.raw(`count(*) FILTER (WHERE ${liftable})::int as plays_lift`),
        trx.raw(`count(distinct s.tenant_id) FILTER (WHERE ${liftable})::int as tenants_lift`),
      );

    // Ratings live two levels deep in the votes blob ({personId: {gameId: {rating}}}),
    // so each level is unnested with jsonb_each. The jsonb_typeof guards are not
    // belt-and-braces: jsonb_each ERRORS on a non-object, so a single malformed
    // row would take the whole public payload down rather than being skipped.
    //
    // Both rating kinds (#1838, public/js/session-ratings.js) are unnested in
    // one lateral, tagged by `kind`: a „Wie war's?" verdict is a rating of the
    // game like a vote, so the histogram and `count` read both, while the
    // per-EVENING read below keeps `kind = 'vote'` — a verdict reaches the score
    // through the play lift instead, exactly as on the Regal.
    const blob = (key) => `case when jsonb_typeof(s.data->'${key}') = 'object' then s.data->'${key}' else '{}'::jsonb end`;
    const ratedVotes = () => trx({ s: 'sessions' })
      .crossJoin(trx.raw(
        `lateral (select 'vote' as kind, v.key as pid, v.value as pvotes from jsonb_each(${blob('votes')}) v
                  union all
                  select 'verdict', w.key, w.value from jsonb_each(${blob('verdicts')}) w) as person`,
      ))
      .crossJoin(trx.raw(
        `lateral jsonb_each(case when jsonb_typeof(person.pvotes) = 'object' then person.pvotes else '{}'::jsonb end) as vote(gid, val)`,
      ))
      .join({ g: 'games' }, 'g.id', trx.raw('vote.gid'))
      // Same round-scoping as the play read above, for the same parity reason.
      .whereRaw('g.round_id = s.round_id')
      /* The 1–5 TILE this vote landed on, or NULL when it is not a vote at all.
         This expression is the one place the vote SCALE has to be restated in
         SQL, because SQL cannot require public/js/vote-score.js
         (.claude/rules/shared-constants-across-the-stack.md); #914 collapsed a
         separate WHERE and CASE into it so the admission test and the tile are
         by construction the same decision, instead of two spellings of it.

         It carried a `retire`-wins arm between #797 and #909, while a
         retirement proposal was the zero of a 0–5 scale. #909 removed the
         option AND rewrote the stored votes
         (lib/repo/migrations/20260905120000_drop_retire_votes.js), so a vote is
         its rating and nothing else — which is why this reads `rating` alone
         rather than also ignoring a flag that no longer exists in the data.

         Nested CASEs, not an `AND`: Postgres may reorder the arms of a
         conjunction, so the `jsonb_typeof` check has to GUARD the cast rather
         than merely sit beside it. `in (1,2,3,4,5)` covers range and
         integrality at once — a stray 3.5 is not a tile the vote card can
         produce, and `tileValue` skips it on the JS side for the same reason,
         which is what keeps `count` equal to the buckets it totals. */
      .crossJoin(trx.raw(`lateral (select case
          when jsonb_typeof(vote.val->'rating') = 'number'
            then (case when (vote.val->>'rating')::float8 in (1,2,3,4,5)
                       then (vote.val->>'rating')::int end)
        end as tile) as t`))
      .whereRaw('t.tile is not null')
      .whereRaw(`g.data->'source'->>'externalId' is not null`)
      .whereRaw(`g.data->'source'->>'provider' is not null`)
      .whereRaw('s.tenant_id not like ?', [demoLike]);
    const ratings = await ratedVotes()
      .groupByRaw(`g.data->'source'->>'provider', g.data->'source'->>'externalId'`)
      .select(
        trx.raw(`g.data->'source'->>'provider' as provider`),
        trx.raw(`g.data->'source'->>'externalId' as external_id`),
        /* A per-tile HISTOGRAM, not a rating sum (#914). The sum was only ever
           useful for a raw mean, and the app ranks on the Spielwirbel-Score —
           whose curve lives in public/js/vote-score.js, which SQL cannot
           require(). Summing `TILE_VALUE` here would hand-restate six numbers
           that file documents as expected to be retuned, so a retune would move
           every screen except the public podium. A histogram carries no curve:
           lib/public-stats.js scores it through `scoreTally`, in JS, where the
           shared module is requirable
           (.claude/rules/shared-constants-across-the-stack.md). */
        // Indexed by rating, so `tile0` is a permanent zero — the same hole
        // vote-score.js's TILE_VALUE carries, kept for the same reason: every
        // consumer indexes the histogram by the rating itself.
        ...[0, 1, 2, 3, 4, 5].map((k) => trx.raw(`count(*) FILTER (WHERE t.tile = ?)::int as tile${k}`, [k])),
        trx.raw('count(*)::int as rating_count'),
        trx.raw('count(distinct s.tenant_id)::int as rating_tenants'),
      );

    /* The same votes per (game, SESSION), for the shelf score's evening unit
       (#1721): each rated evening is scored on its own, so the aggregate hands
       back one histogram per session — still pure scale, no curve. */
    const evenings = await ratedVotes()
      .whereRaw(`person.kind = 'vote'`)
      .groupByRaw(`g.data->'source'->>'provider', g.data->'source'->>'externalId', s.id`)
      .select(
        trx.raw(`g.data->'source'->>'provider' as provider`),
        trx.raw(`g.data->'source'->>'externalId' as external_id`),
        ...[0, 1, 2, 3, 4, 5].map((k) => trx.raw(`count(*) FILTER (WHERE t.tile = ?)::int as tile${k}`, [k])),
      );

    /* What the lift's plays are WORTH (#1838): a play is a pick unless the
       table said „Wie war's?", in which case each verdict replaces its seat's
       share. Who sat at the table is `sessionPeople`, which SQL cannot require,
       so only the (rare) plays carrying verdicts are read back with what
       sessionPeople needs — the session's people fields and the round's member
       ids — and valued in JS through the shared `playValue`. Every other play
       is PICK_VALUE, so the sum starts from count × PICK_VALUE below. */
    const verdictPlays = await trx({ s: 'sessions' })
      .join({ g: 'games' }, 'g.id', trx.raw("s.data->>'chosenGameId'"))
      .whereRaw('g.round_id = s.round_id')
      .whereRaw(liftable)
      .whereRaw(`jsonb_typeof(s.data->'verdicts') = 'object'`)
      .whereRaw(`g.data->'source'->>'externalId' is not null`)
      .whereRaw(`g.data->'source'->>'provider' is not null`)
      .whereRaw('s.tenant_id not like ?', [demoLike])
      .select(
        trx.raw(`g.data->'source'->>'provider' as provider`),
        trx.raw(`g.data->'source'->>'externalId' as external_id`),
        trx.raw(`s.data as session`),
        trx.raw(`(select coalesce(jsonb_agg(m.id order by m.seq), '[]'::jsonb) from members m where m.round_id = s.round_id) as member_ids`),
      );

    const rows = new Map();
    const rowFor = (provider, externalId) => {
      const key = JSON.stringify([provider, externalId]);
      let row = rows.get(key);
      if (!row) {
        row = {
          provider,
          externalId,
          shelves: 0,
          owners: 0,
          plays: {
            week: { count: 0, tenants: 0, lastAt: null },
            month: { count: 0, tenants: 0, lastAt: null },
            year: { count: 0, tenants: 0, lastAt: null },
            all: { count: 0, tenants: 0, lastAt: null },
            lift: { count: 0, tenants: 0, sum: 0 },
          },
          ratings: { tiles: [0, 0, 0, 0, 0, 0], count: 0, tenants: 0, evenings: [] },
        };
        rows.set(key, row);
      }
      return row;
    };

    for (const r of owners) {
      const row = rowFor(r.provider, r.external_id);
      row.shelves = r.shelves;
      row.owners = r.owners;
    }
    for (const r of plays) {
      const row = rowFor(r.provider, r.external_id);
      row.plays = {
        week: { count: r.plays_week, tenants: r.tenants_week, lastAt: r.last_week },
        month: { count: r.plays_month, tenants: r.tenants_month, lastAt: r.last_month },
        year: { count: r.plays_year, tenants: r.tenants_year, lastAt: r.last_year },
        all: { count: r.plays_all, tenants: r.tenants_all, lastAt: r.last_all },
        lift: { count: r.plays_lift, tenants: r.tenants_lift, sum: r.plays_lift * PICK_VALUE },
      };
    }
    for (const r of verdictPlays) {
      const row = rowFor(r.provider, r.external_id);
      row.plays.lift.sum += liftPlayValue({ members: r.member_ids.map((id) => ({ id })) }, r.session) - PICK_VALUE;
    }
    for (const r of ratings) {
      const row = rowFor(r.provider, r.external_id);
      row.ratings = {
        ...row.ratings,
        tiles: [r.tile0, r.tile1, r.tile2, r.tile3, r.tile4, r.tile5],
        count: r.rating_count,
        tenants: r.rating_tenants,
      };
    }
    for (const r of evenings) {
      rowFor(r.provider, r.external_id).ratings.evenings
        .push([r.tile0, r.tile1, r.tile2, r.tile3, r.tile4, r.tile5]);
    }
    // One canonical order in both backends, so the floating sum the score is
    // folded from is bit-identical whichever backend built it.
    for (const row of rows.values()) row.ratings.evenings.sort(compareTileHistograms);
    return [...rows.values()];
  });
}

/*
 * The JSON backend's publicPlayHistory, in SQL — read its header for why this
 * is one row per play rather than a per-period aggregate. Under atx() for the
 * reason publicGameAggregates is: a plain-role read of an RLS-scoped table
 * returns ZERO rows rather than an error, which would read as "no past winners
 * yet" on production. Same join, same round-scoping clause and the same
 * finished/createdAt definition as that method's period counts.
 */
async function publicPlayHistory(before) {
  const demoLike = `${DEMO_TENANT_PREFIX}%`;
  return atx(async (trx) => {
    const rows = await trx({ s: 'sessions' })
      .join({ g: 'games' }, 'g.id', trx.raw("s.data->>'chosenGameId'"))
      .whereRaw('g.round_id = s.round_id')
      .whereRaw("s.data->>'finished' = 'true'")
      .whereRaw(`g.data->'source'->>'externalId' is not null`)
      .whereRaw(`g.data->'source'->>'provider' is not null`)
      .whereRaw('s.tenant_id not like ?', [demoLike])
      .whereRaw("coalesce(s.data->>'createdAt', '') <> ''")
      .whereRaw("s.data->>'createdAt' < ?", [before])
      .select(
        trx.raw(`g.data->'source'->>'provider' as provider`),
        trx.raw(`g.data->'source'->>'externalId' as external_id`),
        trx.raw('s.tenant_id as tenant'),
        trx.raw(`s.data->>'createdAt' as played_at`),
      );
    return rows.map((r) => ({
      provider: r.provider, externalId: r.external_id, tenant: r.tenant, playedAt: r.played_at,
    }));
  });
}

/* --------------------------- Erasure & export (#273) ------------------------ */
/*
 * Art. 17 (erasure) and Art. 15/20 (access/portability), operator-side. Global
 * like the rest of this section — the operator names an ACCOUNT, and the account
 * carries the tenant id.
 *
 * Note both run through the ORDINARY tenant-scoped tx(tenant, ...) path, NOT the
 * atx admin escape: resolving the account already yields its tenant, so the work
 * is single-tenant and needs no cross-tenant widening at all. For the erasure
 * that is not merely tidier but required — the admin policy is FOR SELECT only,
 * so a DELETE under it matches zero rows by design (see the atx note above).
 */

// Everything held for one tenant, for an access request. Unlike getRound this
// DOES include the activity feed: "everything you hold about me" has to mean
// everything, and the feed is held data (assemble() omits it only because it is
// unbounded and no view needs it — #197).
async function exportTenant(tenant) {
  if (!tenant) return { tenantId: null, rounds: [] };
  return tx(tenant, async (trx) => {
    const rows = await trx('rounds')
      .where({ tenant_id: tenant })
      .orderBy('seq')
      .select('id', 'name', 'background', 'marker', 'tags', 'last_session_filters as lastSessionFilters',
        'dismissed_recommendations as dismissedRecommendations', 'saved_filters as savedFilters', 'draw_boost as drawBoost', 'measured_playtime as measuredPlaytime',
        'challenge', 'challenge_history as challengeHistory');
    const rounds = [];
    // Awaited one at a time: a single transaction runs on ONE connection and
    // cannot serve concurrent queries (see the tx note above).
    for (const row of rows) {
      const children = await childrenOf(trx, tenant, row.id);
      const acts = await trx('activities')
        .where({ round_id: row.id, tenant_id: tenant })
        .orderBy('seq')
        .select('id', 'data');
      rounds.push({ ...assemble(row, children), activities: acts.map(withId) });
    }
    return { tenantId: tenant, rounds };
  });
}

// The account's rows in the five GLOBAL stores, for the same Art. 15/20 export.
// The READ mirror of eraseAccount's global-store cleanup below (grants,
// invitations, inbox, friendships, feed events are all un-scoped, no RLS — plain
// knex reads). Keep the WHERE clauses identical to the deletes there: what erasure
// removes as the account's personal data, export must return, and the contract
// suite pins the symmetry. `tenant` scopes only the owner-side rows (grants/
// invitations on the account's own rounds), exactly as erasure uses it.
async function exportAccountData(uid, tenant = null) {
  const t = tenant || null;

  const grantQ = knex('round_grants').where({ user_id: uid });
  if (t) grantQ.orWhereRaw("data->>'ownerTenantId' = ?", [t]);
  const grantRows = await grantQ.orderBy('seq').select('id', 'round_id', 'user_id', 'data');

  const invQ = knex('invitations')
    .where({ invitee_user_id: uid })
    .orWhereRaw("data->>'inviterUserId' = ?", [uid]);
  if (t) invQ.orWhereRaw("data->>'ownerTenantId' = ?", [t]);
  const invRows = await invQ.orderBy('seq').select('id', 'round_id', 'invitee_user_id', 'data');

  const inboxRows = await knex('inbox').where({ user_id: uid })
    .orderBy('seq').select('id', 'user_id', 'data');

  const friendRows = await knex('friendships')
    .where({ user_lo: uid }).orWhere({ user_hi: uid })
    .orderBy('seq').select('id', 'data');

  const feedRows = await knex('feed_events').where({ uid })
    .orderBy('seq').select('id', 'uid', 'data');

  return {
    grants: grantRows.map(grantRow),
    invitations: invRows.map(invitationRow),
    inbox: inboxRows.map(inboxRow),
    friendships: friendRows.map(friendshipRow),
    feedEvents: feedRows.map(feedRow),
    // #680: what the account watches and at what price — its own data.
    priceWatches: (await knex('price_watches').where({ user_id: uid })
      .orderBy('seq').select('id', 'user_id', 'external_id', 'data')).map(priceWatchRow),
    // #743: the account's quiz answers and scores — its own data.
    quizSubmissions: (await knex('quiz_submissions').where({ user_id: uid })
      .orderBy('week').select(QS_COLS)).map(quizSubRow),
    // #1781: every message the account wrote, in any tenant's round — a READ
    // under the admin escape, mirroring the set eraseAccount deletes.
    roundMessages: (await atx((trx) => trx('round_messages').where({ author_user_id: uid })
      .orderBy('seq').select(...MSG_COLS, 'round_id')))
      .map((r) => ({ ...messageRow(r), roundId: r.round_id })),
    roundMessageReads: (await knex('round_message_reads').where({ user_id: uid })
      .orderBy('round_id').select('round_id', 'last_seq'))
      .map((r) => ({ roundId: r.round_id, lastSeq: Number(r.last_seq) })),
    // #1783: the direct messages the account wrote, and its read markers.
    ...(await directMessages.exportDirectMessagesOf(uid)),
    // #1785: the account's push devices (service origin only) and its mutes.
    ...(await pushStore.exportPushOf(uid)),
    // #1898: the AI apps the account has connected.
    ...(await oauthStore.exportOauthOf(uid)),
  };
}

// Erase an account AND its tenant's round data, returning the freed
// '/uploads/<key>' paths so the ROUTE can delete the stored objects — the same
// clear-the-reference-then-delete-the-bytes ordering takedownImage uses.
// Children (members/games/sessions/activities) go with the round via the
// schema's ON DELETE CASCADE.
//
// Returns null for an unknown account, 'tenant_shared' when another account
// still lives on the tenant, else { tenantId, rounds, images }.
async function eraseAccount(uid) {
  const user = await getUserById(uid);
  if (!user) return null;
  const tenant = user.tenantId || null;

  // See the JSON backend for why a shared tenant must refuse rather than cascade.
  if (tenant) {
    const other = await knex('users')
      .whereRaw("data->>'tenantId' = ?", [tenant])
      .andWhereNot({ id: uid })
      .first('id');
    if (other) return 'tenant_shared';
  }

  let rounds = 0;
  const images = new Set();
  // Collected from the row we already read, BEFORE the delete below — otherwise
  // the object is billable and unreachable forever (#841,
  // .claude/rules/deletion-paths-must-free-cover-objects.md).
  if (user.avatar) images.add(user.avatar);
  if (tenant) {
    await tx(tenant, async (trx) => {
      // Collected BEFORE the delete — the rows are gone afterwards. Deduped: an
      // imported round shares the cover path rather than the file.
      const games = await trx('games')
        .where({ tenant_id: tenant })
        .whereRaw("data->>'image' IS NOT NULL")
        .select('data');
      for (const g of games) images.add(g.data.image);
      const photoRows = await trx('sessions') // #1774
        .where({ tenant_id: tenant })
        .whereRaw("data->>'photo' IS NOT NULL")
        .select(knex.raw("data->>'photo' as photo"));
      for (const r of photoRows) if (r.photo) images.add(r.photo);
      rounds = await trx('rounds').where({ tenant_id: tenant }).del();
    });
  }

  // #207: erase the account's sharing rows too — global tables (no RLS), so plain
  // deletes outside the tenant tx: grants it held or that sat on its now-deleted
  // rounds, invitations it sent/received, and its inbox items. See the JSON backend.
  const grantCleanup = knex('round_grants').where({ user_id: uid });
  if (tenant) grantCleanup.orWhereRaw("data->>'ownerTenantId' = ?", [tenant]);
  await grantCleanup.del();
  const invCleanup = knex('invitations')
    .where({ invitee_user_id: uid })
    .orWhereRaw("data->>'inviterUserId' = ?", [uid]);
  if (tenant) invCleanup.orWhereRaw("data->>'ownerTenantId' = ?", [tenant]);
  await invCleanup.del();
  // #680: the account's price watches FIRST — the daily job writes inbox rows
  // for them, so deleting the inbox before the watches would leave a window in
  // which a check commits a fresh item that outlives the erasure.
  await knex('price_watches').where({ user_id: uid }).del();
  // #743: the quiz answers, before the inbox: the round job writes a quiz item
  // to every account that has played, so the account leaves that list first
  // (putQuizRoundItem also refuses an account that no longer exists).
  await knex('quiz_submissions').where({ user_id: uid }).del();
  await knex('inbox').where({ user_id: uid }).del();
  // #325: the account's friendships (either side of the pair) and its feed events.
  await knex('friendships').where({ user_lo: uid }).orWhere({ user_hi: uid }).del();
  await knex('feed_events').where({ uid }).del();
  // #1781: every chat message the account wrote in ANY tenant's round (the
  // erased tenant's own threads already went with its rounds via the FK). The
  // tenants are found under the read-only admin escape and each delete runs
  // under its own tenant — a DELETE inside atx() matches nothing
  // (.claude/rules/admin-cross-tenant-escape.md §2). Then the account's read
  // markers, a global table.
  const msgTenants = await atx((trx) =>
    trx('round_messages').where({ author_user_id: uid }).distinct('tenant_id'));
  for (const { tenant_id: t2 } of msgTenants) {
    await tx(t2, (trx) => trx('round_messages').where({ tenant_id: t2, author_user_id: uid }).del());
  }
  await knex('round_message_reads').where({ user_id: uid }).del();
  // #1783: every direct conversation the account is part of, both sides'
  // messages (operator decision), and every read marker touching it.
  await directMessages.eraseDirectMessagesOf(uid);
  // #1785: every push device and mute of the account.
  await pushStore.erasePushOf(uid);
  // #1898: every connected app, with its codes and tokens.
  await oauthStore.eraseOauthOf(uid);
  // #652: the tenant's vote links. Deliberately absent from exportAccountData,
  // unlike every store above — see the JSON backend for why a live capability
  // token must not be written into a data export.
  if (tenant) await knex('session_vote_links').whereRaw("data->>'tenantId' = ?", [tenant]).del();
  // #1515: the tenant's round invite links — also a live capability, also kept
  // out of the export.
  if (tenant) await knex('round_invite_links').whereRaw("data->>'ownerTenantId' = ?", [tenant]).del();

  await knex('users').where({ id: uid }).del();
  return { tenantId: tenant, rounds, images: [...images] };
}

// Global, un-scoped, no RLS — operator data ABOUT tenants (like `users`).
async function logModeration(entry) {
  const eid = newId();
  await knex('moderation_log').insert({ id: eid, data: J(entry) });
  return { id: eid, ...entry };
}

/* Admin passkeys (#1670) — see the JSON backend for the contract. Global,
   un-scoped and without RLS like moderation_log (migration
   20261018120000_admin_passkeys.js), so plain knex with no tenant transaction.
   `id` is the credential id; the primary key is what makes a duplicate
   enrollment a no-op rather than a second row. */
async function listAdminPasskeys() {
  const rows = await knex('admin_passkeys').orderBy('seq', 'asc').select('data');
  return rows.map((r) => r.data);
}

async function addAdminPasskey(entry) {
  const inserted = await knex('admin_passkeys')
    .insert({ id: entry.credentialId, data: J(entry) })
    .onConflict('id').ignore()
    .returning('id');
  return inserted.length ? { ...entry } : null;
}

async function updateAdminPasskey(credentialId, { counter, lastUsedAt }) {
  const rows = await knex('admin_passkeys')
    .where({ id: credentialId })
    .update({ data: knex.raw('data || ?::jsonb', [J({ counter, lastUsedAt })]) })
    .returning('data');
  return rows.length ? rows[0].data : null;
}

async function removeAdminPasskey(credentialId) {
  return (await knex('admin_passkeys').where({ id: credentialId }).del()) > 0;
}

/* Admin sessions — see the JSON backend for the contract. Global and without
   RLS like admin_passkeys (migration 20261022120000_admin_sessions.js). `id` is
   the session id's hash; `credential_id` and `expires_at` are promoted so the
   two bulk deletes need no jsonb operator. */
async function createAdminSession(entry) {
  await knex('admin_sessions').where('expires_at', '<=', new Date().toISOString()).del();
  await knex('admin_sessions').insert({
    id: entry.idHash,
    credential_id: entry.credentialId,
    expires_at: entry.expiresAt,
    data: J(entry),
  });
  return { ...entry };
}

async function getAdminSession(idHash) {
  const row = await knex('admin_sessions').where({ id: idHash }).first('data');
  return row ? row.data : null;
}

async function deleteAdminSession(idHash) {
  return (await knex('admin_sessions').where({ id: idHash }).del()) > 0;
}

async function deleteAdminSessionsForPasskey(credentialId) {
  return knex('admin_sessions').where({ credential_id: credentialId }).del();
}

/* The 3-year retention purge (#311). Same contract as the JSON backend's: drop
   entries dated before `beforeIso`, keep every ERASURE_ACTIONS record regardless
   of age, and keep an entry that carries no `at` at all.

   `at` is compared as TEXT for the same reason `logFilter` below does it — it is
   always written as an ISO-8601 UTC string, which sorts lexicographically, and a
   cast would turn one malformed historical value into an error that fails the
   WHOLE purge rather than one row that simply doesn't match.

   `whereNotNull` on a JSON path needs the `->>` form too: a missing key yields
   SQL NULL, and `data->>'at' < ?` is already NULL (not true) for such a row, so
   the null-safety is implicit — the explicit clause is here to say so rather
   than to change the result. The table is un-scoped and carries no RLS, so this
   needs none of the `atx()`/tenant plumbing the round data does
   (.claude/rules/admin-moderation-surface.md). */
async function purgeModerationLog(beforeIso) {
  return knex('moderation_log')
    .whereRaw("data->>'at' < ?", [beforeIso])
    .whereNotIn(knex.raw("coalesce(data->>'action', '')"), ERASURE_ACTIONS)
    .del();
}

// The #275 filters, applied identically to the list, the count and the CSV.
// `at` is compared as TEXT rather than cast to timestamptz: it is always written
// as an ISO-8601 UTC string, which sorts lexicographically in that format, and a
// cast would turn one malformed historical value into an error for the whole
// query instead of one row that simply doesn't match.
const logFilter = (qb, filters) => {
  const f = filters || {};
  if (f.tenantId) qb.whereRaw("data->>'tenantId' = ?", [f.tenantId]);
  if (f.action) qb.whereRaw("data->>'action' = ?", [f.action]);
  if (f.from) qb.whereRaw("data->>'at' >= ?", [f.from]);
  if (f.to) qb.whereRaw("data->>'at' <= ?", [f.to]);
};

// `offset` skips that many of the newest entries, so (limit, offset) walks
// backwards through history a page at a time (#288).
async function listModeration(limit = 100, offset = 0, filters) {
  const rows = await knex('moderation_log')
    .modify((qb) => logFilter(qb, filters))
    .orderBy('seq', 'desc').offset(offset).limit(limit)
    .select('id', 'data');
  return rows.map(withId);
}

// Counts the same filtered set the list returns. Number() for the bigint-as-
// string reason the `count` helper exists for — this one can't use it, since
// that helper takes a bare table name.
async function countModeration(filters) {
  const row = await knex('moderation_log')
    .modify((qb) => logFilter(qb, filters))
    .count('* as n').first();
  return Number(row.n);
}

// The distinct action names actually present, so the panel's filter offers only
// values that can match.
async function moderationActions() {
  const rows = await knex('moderation_log')
    .distinct(knex.raw("data->>'action' as action"))
    .orderBy('action');
  return rows.map((r) => r.action).filter(Boolean);
}

// One log entry by id (#272) — the Art. 17 statement of reasons is generated
// from the entry, so the route needs to load exactly one.
async function getModeration(eid) {
  const row = await knex('moderation_log').where({ id: eid }).first('id', 'data');
  return row ? withId(row) : null;
}

// Record on the entry that its Art. 17 statement of reasons was delivered
// (#272). Only the timestamp — the log must stay purgeable (#311).
async function markModerationStatement(eid, at) {
  const rows = await knex('moderation_log').where({ id: eid })
    .update({ data: mergeData({ statementSentAt: at }) })
    .returning(['id', 'data']);
  return rows[0] ? withId(rows[0]) : null;
}

/* --------------------------------- Feedback --------------------------------- */
/*
 * In-app user feedback (issue #260). Global and un-scoped, no RLS — the same
 * treatment as `users` and `moderation_log`, and for the same reason: it is data
 * addressed TO the operator, who must read it across every tenant. Absent from
 * TENANT_METHODS, so only the admin-gated routes can reach the read side.
 */

async function createFeedback(entry) {
  const fid = newId();
  await knex('feedback').insert({ id: fid, data: J(entry) });
  return { id: fid, ...entry };
}

async function listFeedback(limit = 100, offset = 0) {
  const rows = await knex('feedback')
    .orderBy('seq', 'desc').offset(offset).limit(limit)
    .select('id', 'data');
  return rows.map(withId);
}

async function countFeedback() {
  return count('feedback');
}

// Delete one submission by id (issue #389). Un-scoped, no RLS — a plain
// `del()`. Returns the deleted row (so the route can confirm) or null when the
// id is unknown; the retention decision lives in the route, not here.
async function deleteFeedback(fid) {
  const rows = await knex('feedback').where({ id: fid }).del().returning(['id', 'data']);
  return rows[0] ? withId(rows[0]) : null;
}

/* ------------------------------ Contact notices ----------------------------- */
/*
 * Stored contact-form submissions / DSA abuse notices (issue #272). Global and
 * un-scoped, no RLS — the same treatment as `users`, `moderation_log` and
 * `feedback`: a notice is addressed TO the operator and usually comes from
 * someone who is not a user at all. Absent from TENANT_METHODS; the write comes
 * from lib/routes/contact.js, the read/decide side only from
 * lib/routes/admin/notices.js.
 */

async function createContactNotice(entry) {
  const nid = newId();
  await knex('contact_notices').insert({ id: nid, data: J(entry) });
  return { id: nid, ...entry };
}

async function listContactNotices(limit = 100, offset = 0) {
  const rows = await knex('contact_notices')
    .orderBy('seq', 'desc').offset(offset).limit(limit)
    .select('id', 'data');
  return rows.map(withId);
}

async function countContactNotices() {
  return count('contact_notices');
}

// Apply the route-built decision fields (status/decidedAt/decisionNote/
// decisionSentAt) to one notice. Returns the notice, or null when it is gone.
async function setContactNoticeStatus(nid, fields) {
  const rows = await knex('contact_notices').where({ id: nid })
    .update({ data: mergeData(fields) })
    .returning(['id', 'data']);
  return rows[0] ? withId(rows[0]) : null;
}

async function getContactNotice(nid) {
  const row = await knex('contact_notices').where({ id: nid }).first('id', 'data');
  return row ? withId(row) : null;
}

// Delete one notice by id (issue #389). Un-scoped, no RLS. The route reads the
// notice first and blocks deleting a DECIDED one (Art. 17 retention) unless the
// operator overrides — this just removes the row and reports found vs. not-found.
async function deleteContactNotice(nid) {
  const rows = await knex('contact_notices').where({ id: nid }).del().returning(['id', 'data']);
  return rows[0] ? withId(rows[0]) : null;
}

/* ---------------------------------- Inbox ---------------------------------- */
/*
 * Per-user in-app inbox (issue #207). Global and un-scoped, no RLS — like `users`.
 * Keyed by the recipient's account id (`user_id` column); every method scopes to
 * the caller's own id, since these are reached from user-facing lib/routes/account.js.
 * See lib/repo/json.js for the documented contract; the store ships with no
 * producer yet (invitations #207 / friend requests #325 are later slices).
 */

// Keep at most this many items per user (see json.js). Read per call from env.
const inboxCap = () => Number(process.env.MAX_INBOX_ITEMS) || 100;
// user_id lives in its own column; the rest of the item is the data jsonb.
const inboxRow = (row) => ({ id: row.id, userId: row.user_id, ...row.data });

async function addInboxItem(userId, item) {
  const iid = newId();
  const data = {
    type: item.type,
    payload: item.payload || {},
    read: false,
    createdAt: new Date().toISOString(),
  };
  await knex('inbox').insert({ id: iid, user_id: userId, data: J(data) });
  // Prune this user's oldest items beyond the cap (seq order == age).
  await knex('inbox').where({ user_id: userId }).whereNotIn('id',
    knex('inbox').where({ user_id: userId }).orderBy('seq', 'desc').limit(inboxCap()).select('id')).del();
  return { id: iid, userId, ...data };
}

async function listInbox(userId) {
  const rows = await knex('inbox').where({ user_id: userId })
    .orderBy('seq', 'desc').select('id', 'user_id', 'data');
  return rows.map(inboxRow);
}

async function markInboxRead(userId, itemId) {
  const rows = await knex('inbox').where({ id: itemId, user_id: userId })
    .update({ data: mergeData({ read: true }) })
    .returning(['id', 'user_id', 'data']);
  return rows[0] ? inboxRow(rows[0]) : null;
}

async function dismissInboxItem(userId, itemId) {
  const rows = await knex('inbox').where({ id: itemId, user_id: userId })
    .del().returning(['id', 'user_id', 'data']);
  return rows[0] ? inboxRow(rows[0]) : null;
}

/* ---------------------------- Price watches (#680) --------------------------- */
// See the JSON backend for the model and the job's claim/record contract.
const PRICE_DROP = 'price_drop';
const priceWatchRow = (row) => ({ id: row.id, userId: row.user_id, externalId: row.external_id, ...row.data });
const PW_COLS = ['id', 'user_id', 'external_id', 'data'];

async function listPriceWatches(userId) {
  const rows = await knex('price_watches').where({ user_id: userId }).orderBy('seq').select(PW_COLS);
  return rows.map(priceWatchRow);
}

async function getPriceWatch(userId, watchId) {
  const row = await knex('price_watches').where({ id: watchId, user_id: userId }).first(PW_COLS);
  return row ? priceWatchRow(row) : null;
}

async function createPriceWatch(userId, fields) {
  const { externalId, ...rest } = fields;
  const wid = newId();
  const data = {
    ...rest, armed: true, lastPrice: null, lastNotifiedPrice: null, lastNotifiedAt: null,
    lastCheckedAt: null, lastAttemptAt: null, createdAt: new Date().toISOString(),
  };
  try {
    await knex('price_watches').insert({ id: wid, user_id: userId, external_id: externalId, data: J(data) });
  } catch (e) {
    // The one unique index is (user_id, external_id): a second watch for the game.
    if (e.code === '23505') return 'exists';
    throw e;
  }
  return { id: wid, userId, externalId, ...data };
}

async function updatePriceWatch(userId, watchId, patch) {
  const rows = await knex('price_watches').where({ id: watchId, user_id: userId })
    .update({ data: mergeData(patch) }).returning(PW_COLS);
  return rows[0] ? priceWatchRow(rows[0]) : null;
}

// Ending a watch also removes its price message: with it gone, the item can
// only mislead (its „Beenden" would point at nothing), and keeping it is what
// would let ended watches pile items into the inbox.
async function deletePriceWatch(userId, watchId) {
  return knex.transaction(async (trx) => {
    const rows = await trx('price_watches').where({ id: watchId, user_id: userId }).del().returning(PW_COLS);
    if (!rows[0]) return null;
    await trx('inbox').where({ user_id: userId }).whereRaw("data->>'type' = ?", [PRICE_DROP])
      .whereRaw("data->'payload'->>'watchId' = ?", [watchId]).del();
    return priceWatchRow(rows[0]);
  });
}

// The NULL arms for the reason the vote-link sweep has one: `x < ?` is NULL, not
// true, for a never-checked row, which would otherwise never be due.
async function listDuePriceWatches(checkedBefore, attemptBefore, limit) {
  const rows = await knex('price_watches')
    .where((q) => q.whereRaw("data->>'lastCheckedAt' IS NULL").orWhereRaw("data->>'lastCheckedAt' < ?", [checkedBefore]))
    .andWhere((q) => q.whereRaw("data->>'lastAttemptAt' IS NULL").orWhereRaw("data->>'lastAttemptAt' < ?", [attemptBefore]))
    .orderBy('seq').limit(limit).select(PW_COLS);
  return rows.map(priceWatchRow);
}

// The compare-and-set that makes the job safe across two overlapping processes:
// one UPDATE whose WHERE re-reads lastAttemptAt, so of two claimers exactly one
// matches the row. IS NOT DISTINCT FROM so a never-attempted (null) row compares.
async function claimPriceWatch(watchId, seenAttemptAt, nowIso) {
  const n = await knex('price_watches')
    .where({ id: watchId })
    .whereRaw("(data->>'lastAttemptAt') IS NOT DISTINCT FROM ?", [seenAttemptAt || null])
    .update({ data: mergeData({ lastAttemptAt: nowIso }) });
  return n === 1;
}

// One transaction: the watch's new state, and — when it notifies — the inbox
// item replacing this watch's previous one, plus the inbox cap's prune.
async function recordPriceWatchCheck(watchId, patch, inboxPayload, expectThreshold) {
  return knex.transaction(async (trx) => {
    const q = trx('price_watches').where({ id: watchId });
    // The job decided against the threshold it listed; an edit since then wins.
    if (expectThreshold != null) q.whereRaw("(data->>'thresholdCents')::bigint = ?", [expectThreshold]);
    const rows = await q.update({ data: trx.raw('data || ?::jsonb', [J(patch)]) }).returning(PW_COLS);
    if (!rows[0]) return null;
    const w = priceWatchRow(rows[0]);
    if (inboxPayload) {
      await trx('inbox').where({ user_id: w.userId })
        .whereRaw("data->>'type' = ?", [PRICE_DROP])
        .whereRaw("data->'payload'->>'watchId' = ?", [w.id]).del();
      const data = { type: PRICE_DROP, payload: inboxPayload, read: false, createdAt: new Date().toISOString() };
      await trx('inbox').insert({ id: newId(), user_id: w.userId, data: J(data) });
      await trx('inbox').where({ user_id: w.userId }).whereNotIn('id',
        trx('inbox').where({ user_id: w.userId }).orderBy('seq', 'desc').limit(inboxCap()).select('id')).del();
    }
    return w;
  });
}

/* ------------------------------ Weekly quiz (#743) ---------------------------- */
// See the JSON backend for the model. Plain knex: both tables are global, no RLS.
/* ------------------------- Chat inbox items (#1784) ------------------------- */
// See the JSON backend for the contract. FOR UPDATE on the account row (not FOR
// SHARE, as the quiz item takes) because two posts to one thread fan out to the
// same recipient concurrently: under READ COMMITTED both would delete nothing
// new and both insert, leaving two items for one thread. The row lock
// serialises them per recipient — and, like the quiz's, answers null once an
// erasure has deleted the row.
const CHAT_UNREAD = 'chat_unread';
const chatItemOf = (q, userId, thread) => q.where({ user_id: userId })
  .whereRaw("data->>'type' = ?", [CHAT_UNREAD])
  .whereRaw("data->'payload'->>'thread' = ?", [thread]);

async function putChatInboxItem(userId, thread, payload, { create = true } = {}) {
  return knex.transaction(async (trx) => {
    if (!(await trx('users').where({ id: userId }).forUpdate().first('id'))) return null;
    const body = { ...payload, thread };
    if (!create) {
      const rows = await chatItemOf(trx('inbox'), userId, thread)
        .update({ data: trx.raw("jsonb_set(data, '{payload}', ?::jsonb)", [J(body)]) })
        .returning(['id', 'user_id', 'data']);
      return rows[0] ? inboxRow(rows[0]) : null;
    }
    await chatItemOf(trx('inbox'), userId, thread).del();
    const iid = newId();
    const data = { type: CHAT_UNREAD, payload: body, read: false, createdAt: new Date().toISOString() };
    await trx('inbox').insert({ id: iid, user_id: userId, data: J(data) });
    await trx('inbox').where({ user_id: userId }).whereNotIn('id',
      trx('inbox').where({ user_id: userId }).orderBy('seq', 'desc').limit(inboxCap()).select('id')).del();
    return { id: iid, userId, ...data };
  });
}

async function removeChatInboxItem(userId, thread) {
  return (await chatItemOf(knex('inbox'), userId, thread).del()) > 0;
}

const QUIZ_ROUND = 'quiz_round';
const quizRoundRow = (row) => ({ week: row.week, ...row.data });
const quizSubRow = (row) => ({ id: row.id, week: row.week, userId: row.user_id, ...row.data });
const QS_COLS = ['id', 'week', 'user_id', 'data'];

async function getQuizRound(week) {
  const row = await knex('quiz_rounds').where({ week }).first('week', 'data');
  return row ? quizRoundRow(row) : null;
}

async function listQuizRounds(limit) {
  const rows = await knex('quiz_rounds').orderBy('week', 'desc').limit(limit).select('week', 'data');
  return rows.map(quizRoundRow);
}

async function createQuizRound(round) {
  const { week, ...rest } = round;
  const data = { ...rest, announcedAt: null };
  try {
    await knex('quiz_rounds').insert({ week, data: J(data) });
  } catch (e) {
    // The primary key: another process generated this week first.
    if (e.code === '23505') return 'exists';
    throw e;
  }
  return { week, ...data };
}

async function claimQuizAnnouncement(week, nowIso) {
  const n = await knex('quiz_rounds').where({ week })
    .whereRaw("data->>'announcedAt' IS NULL")
    .update({ data: mergeData({ announcedAt: nowIso }) });
  return n === 1;
}

async function getQuizSubmission(userId, week) {
  const row = await knex('quiz_submissions').where({ user_id: userId, week }).first(QS_COLS);
  return row ? quizSubRow(row) : null;
}

async function listQuizSubmissions(week, userIds) {
  if (!userIds.length) return [];
  const rows = await knex('quiz_submissions').where({ week }).whereIn('user_id', userIds).select(QS_COLS);
  return rows.map(quizSubRow);
}

// One transaction: create the account's submission if it has none (the unique
// index settles two first answers racing), lock it, refuse a question already
// answered, record. The lock is what keeps two answers to ONE question from
// both being accepted.
async function recordQuizAnswer(userId, week, index, total, answer) {
  return knex.transaction(async (trx) => {
    const now = new Date().toISOString();
    const fresh = { answers: Array(total).fill(null), score: 0, createdAt: now };
    await trx.raw(
      'INSERT INTO quiz_submissions (id, week, user_id, data) VALUES (?, ?, ?, ?::jsonb) ON CONFLICT (week, user_id) DO NOTHING',
      [newId(), week, userId, J(fresh)],
    );
    const row = await trx('quiz_submissions').where({ user_id: userId, week }).forUpdate().first(QS_COLS);
    const s = quizSubRow(row);
    if (s.answers[index]) return 'answered';
    const answers = s.answers.slice();
    answers[index] = { choice: answer.choice, correct: !!answer.correct, at: now };
    const patch = { answers, score: answers.filter((a) => a && a.correct).length, updatedAt: now };
    const rows = await trx('quiz_submissions').where({ id: s.id })
      .update({ data: trx.raw('data || ?::jsonb', [J(patch)]) }).returning(QS_COLS);
    return quizSubRow(rows[0]);
  });
}

async function listQuizPlayers(beforeWeek) {
  const rows = await knex('quiz_submissions').where('week', '<', beforeWeek).distinct('user_id');
  return rows.map((r) => r.user_id);
}

async function putQuizRoundItem(userId, payload) {
  return knex.transaction(async (trx) => {
    // See the JSON backend. FOR SHARE holds the account row until the item is
    // in; an erasure that already ran answers null here. (Erasure itself is not
    // one transaction, so an item written between ITS inbox and users deletes
    // can still outlive it — a content-free row, the residual window.)
    if (!(await trx('users').where({ id: userId }).forShare().first('id'))) return null;
    await trx('inbox').where({ user_id: userId }).whereRaw("data->>'type' = ?", [QUIZ_ROUND]).del();
    const iid = newId();
    const data = { type: QUIZ_ROUND, payload, read: false, createdAt: new Date().toISOString() };
    await trx('inbox').insert({ id: iid, user_id: userId, data: J(data) });
    await trx('inbox').where({ user_id: userId }).whereNotIn('id',
      trx('inbox').where({ user_id: userId }).orderBy('seq', 'desc').limit(inboxCap()).select('id')).del();
    return { id: iid, userId, ...data };
  });
}

async function listQuizWeekAnswers(week) {
  const rows = await knex('quiz_submissions').where({ week }).select('data');
  return rows.map((r) => r.data.answers);
}

async function setQuizRoundStats(week, stats) {
  const n = await knex('quiz_rounds').where({ week })
    .whereRaw("data->'stats' IS NULL")
    .update({ data: mergeData({ stats }) });
  return n === 1;
}

async function purgeQuizBefore({ roundsBefore, submissionsBefore }) {
  const submissions = await knex('quiz_submissions').where('week', '<', submissionsBefore).del();
  const rounds = await knex('quiz_rounds').where('week', '<', roundsBefore).del();
  return { rounds, submissions };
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
// A refusal thrown inside the transaction rolls back whatever the join had
// already written; joinRound turns it back into its marker.
class JoinRefused extends Error {
  constructor(code) { super(code); this.code = code; }
}

async function joinRound(tenant, rid, { userId, memberId = null, memberName, role = 'editor', claim = null, memberLimit = null }) {
  try {
    return await tx(tenant, async (trx) => {
      // The round row is the lock every join of this round queues on, which is
      // what makes the quota count and the "already holds a seat" check hold.
      // NO KEY UPDATE, not UPDATE: every child insert (activities, members)
      // takes KEY SHARE on its round, which UPDATE would block — retire/delete
      // lock a member row and then insert an activity, so a join waiting on that
      // member row while holding the round would deadlock with them.
      const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).forNoKeyUpdate().first('id');
      if (!round) throw new JoinRefused('round_gone');
      const at = new Date().toISOString();
      if (claim && claim.invitation) {
        const rows = await trx('invitations').where({ id: claim.invitation })
          .whereRaw("data->>'status' = 'pending'")
          .update({ data: trx.raw('data || ?::jsonb', [J({ status: 'accepted', resolvedAt: at })]) })
          .returning('id');
        if (!rows.length) throw new JoinRefused('claim_lost');
      }
      if (claim && claim.link) {
        // A seat link is consumed; a fresh-seat link (reusable) is only held —
        // KEY SHARE keeps a concurrent revoke or replace from deleting it before
        // this join commits, and a link already gone refuses the join.
        const n = claim.consume === false
          ? (await trx('round_invite_links').where({ id: claim.link }).forKeyShare().select('id')).length
          : await trx('round_invite_links').where({ id: claim.link }).del();
        if (!n) throw new JoinRefused('claim_lost');
      }
      // A seat OR a grant, checked before the quota — the order the JSON twin
      // checks in, so both answer the same marker for the same state (the 23505
      // below would only catch a grant AFTER a quota refusal had answered).
      const held = await trx('members').where({ round_id: rid, tenant_id: tenant })
        .whereRaw("data->>'userId' = ?", [userId]).first('id');
      const granted = await trx('round_grants').where({ round_id: rid, user_id: userId }).first('id');
      if (held || granted) throw new JoinRefused('already_member');
      let mid = memberId;
      if (memberId) {
        // Locked for this join's own check-then-write. An owner claiming the
        // same seat concurrently goes through claimMemberSeat, whose UPDATE is
        // itself conditional on the seat being free — so it fails after this
        // commits rather than overwriting the joiner.
        const row = await trx('members').where({ id: memberId, round_id: rid, tenant_id: tenant })
          .forUpdate().first('id', 'data');
        if (!row || row.data.userId || row.data.retired) throw new JoinRefused('seat_unavailable');
        await trx('members').where({ id: memberId, round_id: rid, tenant_id: tenant })
          .update({ data: trx.raw('data || ?::jsonb', [J({ userId })]) });
      } else {
        if (memberLimit != null) {
          const { n } = await trx('members').where({ round_id: rid, tenant_id: tenant }).count('* as n').first();
          if (Number(n) >= memberLimit) throw new JoinRefused('quota_members');
        }
        mid = newId();
        const data = { name: memberName, userId };
        await trx('members').insert({ id: mid, round_id: rid, tenant_id: tenant, data: J(data) });
        await addActivity(trx, tenant, rid, 'member_added', { name: data.name });
      }
      const gid = newId();
      const gdata = { ownerTenantId: tenant, memberId: mid, role, createdAt: at };
      // A 23505 here is (round_id, user_id): a grant created by a concurrent
      // join of the same account. It aborts the transaction; mapped below.
      await trx('round_grants').insert({ id: gid, round_id: rid, user_id: userId, data: J(gdata) });
      return { memberId: mid, grant: { id: gid, roundId: rid, userId, ...gdata } };
    });
  } catch (e) {
    if (e instanceof JoinRefused) return e.code;
    if (e.code === '23505') return 'already_member';
    throw e;
  }
}

/* ------------------------------- Round grants ------------------------------ */
/*
 * Per-round access grants (issue #207). Global and un-scoped, no RLS — like
 * `users`; a grant is inherently cross-tenant. See lib/repo/json.js for the
 * documented contract. The store ships with no producer yet (invitation accept
 * is a later slice of #207).
 */

// round_id and user_id are columns (the unique pair + hot reads); the rest of the
// grant lives in the data jsonb.
const grantRow = (row) => ({ id: row.id, roundId: row.round_id, userId: row.user_id, ...row.data });

async function createGrant({ roundId, ownerTenantId, userId, memberId = null, role = 'editor' }) {
  const gid = newId();
  const data = { ownerTenantId, memberId, role, createdAt: new Date().toISOString() };
  try {
    await knex('round_grants').insert({ id: gid, round_id: roundId, user_id: userId, data: J(data) });
  } catch (e) {
    // The one unique index on this table is (round_id, user_id), so a 23505 is
    // unambiguously a duplicate grant (unlike the two-index users case, #320).
    if (e.code === '23505') return 'grant_exists';
    throw e;
  }
  return { id: gid, roundId, userId, ...data };
}

async function listGrantsForUser(userId) {
  const rows = await knex('round_grants').where({ user_id: userId })
    .orderBy('seq').select('id', 'round_id', 'user_id', 'data');
  return rows.map(grantRow);
}

async function listGrantsForRound(roundId) {
  const rows = await knex('round_grants').where({ round_id: roundId })
    .orderBy('seq').select('id', 'round_id', 'user_id', 'data');
  return rows.map(grantRow);
}

// Change a grant's role (#137). `role` lives in the data jsonb, so this is the
// ordinary `data || patch` merge — it replaces that one top-level key and leaves
// ownerTenantId/memberId/createdAt alone. See lib/repo/json.js for the contract.
async function updateGrantRole(roundId, userId, role) {
  const rows = await knex('round_grants').where({ round_id: roundId, user_id: userId })
    .update({ data: mergeData({ role }) }).returning(['id', 'round_id', 'user_id', 'data']);
  return rows[0] ? grantRow(rows[0]) : null;
}

async function deleteGrant(roundId, userId) {
  const rows = await knex('round_grants').where({ round_id: roundId, user_id: userId })
    .del().returning(['id', 'round_id', 'user_id', 'data']);
  return rows[0] ? grantRow(rows[0]) : null;
}

/* ---------------------------- Session vote links --------------------------- */
/*
 * Vote links (issue #652). Global and un-scoped, no RLS — like `round_grants`,
 * and for a sharper version of the same reason: the caller is unauthenticated, so
 * resolving the token is what PRODUCES the tenant to scope the follow-up read by.
 * See lib/repo/json.js for the documented contract.
 */

// The token is the primary key; round_id and session_id are promoted for the
// mint's idempotency lookup and the two cascades. The rest lives in the jsonb.
const voteLinkRow = (row) => ({ id: row.id, roundId: row.round_id, sessionId: row.session_id, ...row.data });

async function createSessionVoteLink({ tenantId, roundId, sessionId }) {
  const existing = await knex('session_vote_links')
    .where({ round_id: roundId, session_id: sessionId })
    .first('id', 'round_id', 'session_id', 'data');
  if (existing) return voteLinkRow(existing);
  const token = crypto.randomBytes(24).toString('base64url');
  const data = { tenantId, createdAt: new Date().toISOString() };
  try {
    await knex('session_vote_links')
      .insert({ id: token, round_id: roundId, session_id: sessionId, data: J(data) });
  } catch (e) {
    // The one unique index here is (round_id, session_id), so a 23505 means two
    // mints raced. Re-read rather than reporting a marker the route would have to
    // translate: the loser of that race wants the winner's token, which is the
    // same answer the non-racing path gives.
    if (e.code !== '23505') throw e;
    const row = await knex('session_vote_links')
      .where({ round_id: roundId, session_id: sessionId })
      .first('id', 'round_id', 'session_id', 'data');
    return row ? voteLinkRow(row) : null;
  }
  return { id: token, roundId, sessionId, ...data };
}

async function findSessionVoteLink(token) {
  const row = await knex('session_vote_links')
    .where({ id: token })
    .first('id', 'round_id', 'session_id', 'data');
  return row ? voteLinkRow(row) : null;
}

// The TTL sweep (#652) — see the JSON backend for why it exists. `del()` returns
// the row count, which is the number the scheduler logs.
//
// The NULL arm is not belt-and-braces: `data->>'createdAt' < ?` answers NULL (not
// true) for a row missing the field, so SQL's three-valued logic would leave a
// malformed row behind forever while the JSON backend deletes it — the two
// backends disagreeing exactly where a row can never be reached again. Same shape
// as the `demoIpHash` null trap (.claude/rules/per-ip-live-caps.md §2).
async function deleteExpiredSessionVoteLinks(beforeIso) {
  return knex('session_vote_links')
    .whereRaw("data->>'createdAt' < ?", [beforeIso])
    .orWhereRaw("data->>'createdAt' IS NULL")
    .del();
}

async function deleteSessionVoteLink(roundId, sessionId) {
  const rows = await knex('session_vote_links')
    .where({ round_id: roundId, session_id: sessionId })
    .del().returning(['id', 'round_id', 'session_id', 'data']);
  return rows[0] ? voteLinkRow(rows[0]) : null;
}

/* ------------------------ Round invite links (#1515) ------------------------ */
// See the JSON backend for the model. `slot` is the promoted seat ('' = a fresh
// seat); everything else lives in the jsonb.
const inviteLinkRow = (row) => ({ id: row.id, roundId: row.round_id, ...row.data });

// One atomic upsert on (round_id, slot): a second mint for the same slot swaps
// the token in place, so two racing mints leave exactly one live link.
async function createRoundInviteLink({ roundId, ownerTenantId, memberId = null }) {
  const token = crypto.randomBytes(24).toString('base64url');
  const data = { ownerTenantId, memberId: memberId || null, createdAt: new Date().toISOString() };
  await knex.raw(
    `INSERT INTO round_invite_links (id, round_id, slot, data) VALUES (?, ?, ?, ?::jsonb)
     ON CONFLICT (round_id, slot) DO UPDATE SET id = EXCLUDED.id, data = EXCLUDED.data`,
    [token, roundId, memberId || '', J(data)]);
  return { id: token, roundId, ...data };
}

async function findRoundInviteLink(token) {
  const row = await knex('round_invite_links').where({ id: token }).first('id', 'round_id', 'data');
  return row ? inviteLinkRow(row) : null;
}

async function listRoundInviteLinks(roundId) {
  const rows = await knex('round_invite_links').where({ round_id: roundId })
    .orderByRaw("data->>'createdAt'").select('id', 'round_id', 'data');
  return rows.map(inviteLinkRow);
}

// DELETE … RETURNING is the atomic claim the join route relies on: of two
// concurrent consumers of one seat link, exactly one gets the row back.
async function deleteRoundInviteLink(token) {
  const rows = await knex('round_invite_links').where({ id: token })
    .del().returning(['id', 'round_id', 'data']);
  return rows[0] ? inviteLinkRow(rows[0]) : null;
}

// The NULL arm for the reason deleteExpiredSessionVoteLinks has one.
async function deleteExpiredRoundInviteLinks(beforeIso) {
  return knex('round_invite_links')
    .whereRaw("data->>'createdAt' < ?", [beforeIso])
    .orWhereRaw("data->>'createdAt' IS NULL")
    .del();
}

/* --------------------------- The BGG game corpus ---------------------------- */
/*
 * The licensed BoardGameGeek corpus (issue #681). Global, un-scoped, no RLS and
 * no tenant_id — see lib/repo/json.js for the documented contract and the
 * migration for why it is two tables.
 *
 * Plain `knex`, no `tx()`/`qt()` outside the replace below: the tables carry no
 * `tenant_id`, so there is no `app.tenant_id` for a statement here to set (the
 * `users`/`moderation_log`/`last_prices` treatment).
 */

// The single meta row. A fixed primary key rather than a "latest by timestamp"
// query: there is exactly one dump loaded at a time, so a second row could only
// ever mean the two disagree about what is in bgg_corpus.
const CORPUS_META_ID = 1;

// rank and enriched_at are columns; everything else rides in `data`. Assemble
// back into the one shape both backends answer with — `enrichedAt` and `info`
// always present, null until the job has asked (absent-key parity works the
// other way here: the JSON backend writes the keys, so this one must too).
const corpusRow = (r) => ({
  ...r.data,
  rank: r.rank,
  enrichedAt: r.enriched_at === undefined ? null : r.enriched_at,
});

async function replaceCorpus(entries, meta) {
  const list = entries || [];
  return tx(null, async (trx) => {
    // Carry the enrichment of surviving ids over the new dump — see the JSON
    // backend for why re-fetching 5000 rows every upload is not an option. Read
    // BEFORE the delete: after it there is nothing left to carry.
    const previous = new Map(
      (await trx('bgg_corpus').select('external_id', 'enriched_at', 'data'))
        .map((r) => [r.external_id, r]),
    );
    await trx('bgg_corpus').del();
    const rows = list.map((e) => {
      const old = previous.get(e.externalId);
      return {
        external_id: e.externalId,
        rank: e.rank,
        enriched_at: old ? old.enriched_at : null,
        data: J({
          externalId: e.externalId,
          name: e.name,
          year: e.year ?? null,
          rating: e.rating ?? null,
          bayesRating: e.bayesRating ?? null,
          usersRated: e.usersRated ?? null,
          info: old ? (old.data.info ?? null) : null,
        }),
      };
    });
    // Chunked: one INSERT carrying 5000 rows is a multi-megabyte statement, and
    // the whole replace is one transaction either way, so the atomicity the
    // upload needs is unaffected.
    for (let i = 0; i < rows.length; i += 500) {
      await trx('bgg_corpus').insert(rows.slice(i, i + 500));
    }
    await trx('bgg_corpus_meta')
      .insert({
        id: CORPUS_META_ID,
        data: J({ dumpDate: meta.dumpDate ?? null, uploadedAt: meta.uploadedAt ?? null }),
      })
      .onConflict('id')
      .merge(['data']);
    return { rows: rows.length };
  });
}

/* -------------------- Operator scoring settings (#1786) -------------------- */
// Global table, no RLS (migration 20261116120000_game_scoring_settings.js): plain
// knex, no tenant transaction. See the JSON backend for the contract.

const scoringRow = (row) => ({ ...row.data, bggId: row.bgg_id });

async function listGameScoringSettings() {
  const rows = await knex('game_scoring_settings').orderBy('bgg_id').select('bgg_id', 'data');
  return rows.map(scoringRow);
}

async function getGameScoringSetting(bggId) {
  const row = await knex('game_scoring_settings').where({ bgg_id: String(bggId) }).first('bgg_id', 'data');
  return row ? scoringRow(row) : null;
}

async function putGameScoringSetting(bggId, fields) {
  const rest = { ...(fields || {}) };
  delete rest.bggId; // the key is the column, never duplicated into data
  const id = String(bggId);
  await knex('game_scoring_settings')
    .insert({ bgg_id: id, data: J(rest) })
    .onConflict('bgg_id').merge({ data: J(rest) });
  return { ...rest, bggId: id };
}

async function deleteGameScoringSetting(bggId) {
  const n = await knex('game_scoring_settings').where({ bgg_id: String(bggId) }).del();
  return n > 0;
}

// See the JSON backend. Under atx(): games and sessions are RLS tables, and a
// plain-role read outside the admin escape returns ZERO rows with no error —
// which this queue would render as "no game has been scored anywhere"
// (.claude/rules/admin-cross-tenant-escape.md §3). Read-only, as atx() must be.
async function gameScoringRounds() {
  const demoLike = `${DEMO_TENANT_PREFIX}%`;
  const rows = await atx((trx) => trx({ s: 'sessions' })
    .join({ g: 'games' }, 'g.id', trx.raw("s.data->>'chosenGameId'"))
    .whereRaw('g.round_id = s.round_id')
    .whereRaw("s.data->>'finished' = 'true'")
    .whereRaw("coalesce(s.data->>'cancelled', 'false') <> 'true'")
    .whereRaw("jsonb_typeof(s.data->'scores') = 'object'")
    .whereRaw("s.data->'scores' <> '{}'::jsonb")
    .whereRaw("g.data->'source'->>'provider' = 'bgg'")
    .whereRaw("g.data->'source'->>'externalId' ~ '^[0-9]+$'")
    .whereRaw('s.tenant_id not like ?', [demoLike])
    .groupByRaw("g.data->'source'->>'externalId', g.round_id")
    .select(
      trx.raw("g.data->'source'->>'externalId' as bgg_id"),
      trx.raw("bool_or(g.data->>'lowScoreWins' = 'true') as low"),
      trx.raw("array_remove(array_agg(DISTINCT g.data->>'title'), NULL) as titles"),
    ));
  return rows.map((r) => ({ bggId: r.bgg_id, low: r.low === true, titles: (r.titles || []).slice().sort() }));
}

/* ---------------------- Spielwirbel-Rekorde (#1788) ----------------------- */
// See the JSON backend for the contract. The source read is cross-tenant by
// nature and runs under atx() — sessions, games and members are RLS tables, and
// outside the escape a plain role reads ZERO rows with no error, which would
// publish "no records anywhere" on production only
// (.claude/rules/admin-cross-tenant-escape.md §3). It reads and writes nothing
// else. The two record tables are global (no RLS): plain knex.

async function gameRecordSources() {
  const demoLike = `${DEMO_TENANT_PREFIX}%`;
  return atx(async (trx) => {
    // One at a time: a transaction is one connection.
    const sessions = await trx({ s: 'sessions' })
      .join({ g: 'games' }, 'g.id', trx.raw("s.data->>'chosenGameId'"))
      .whereRaw('g.round_id = s.round_id')
      .whereRaw("s.data->>'finished' = 'true'")
      .whereRaw("coalesce(s.data->>'cancelled', 'false') <> 'true'")
      .whereRaw("jsonb_typeof(s.data->'scores') = 'object'")
      .whereRaw("s.data->'scores' <> '{}'::jsonb")
      .whereRaw("g.data->'source'->>'provider' = 'bgg'")
      .whereRaw("g.data->'source'->>'externalId' ~ '^[0-9]+$'")
      .whereRaw('s.tenant_id not like ?', [demoLike])
      .orderBy('s.seq')
      .select('s.id', 's.round_id', 's.data');
    if (!sessions.length) return [];
    const roundIds = [...new Set(sessions.map((r) => r.round_id))];
    const gameIds = [...new Set(sessions.map((r) => r.data.chosenGameId))];
    const members = await trx('members').whereIn('round_id', roundIds).orderBy('seq').select('id', 'round_id', 'data');
    const games = await trx('games').whereIn('id', gameIds).orderBy('seq').select('id', 'round_id', 'data');
    const byRound = new Map(roundIds.map((id) => [id, { id, members: [], games: [], sessions: [] }]));
    members.forEach((m) => byRound.get(m.round_id).members.push({ id: m.id, name: m.data.name }));
    games.forEach((g) => { if (byRound.has(g.round_id)) byRound.get(g.round_id).games.push(withId(g)); });
    sessions.forEach((r) => byRound.get(r.round_id).sessions.push(withId(r)));
    return [...byRound.values()];
  });
}

async function listGameRecords() {
  const rows = await knex('game_records').orderBy('bgg_id').select('bgg_id', 'data');
  return rows.map(scoringRow);
}

async function replaceGameRecords(rows) {
  const list = rows || [];
  await knex.transaction(async (trx) => {
    await trx('game_records').del();
    for (const r of list) {
      const rest = { ...r };
      delete rest.bggId;
      await trx('game_records').insert({ bgg_id: String(r.bggId), data: J(rest) });
    }
  });
  return list.length;
}

const reviewRow = (row) => ({ ...row.data, key: row.score_key });

async function listScoreReviews() {
  const rows = await knex('score_reviews').orderBy('score_key').select('score_key', 'data');
  return rows.map(reviewRow);
}

// `onlyUndecided`: the conflict update is conditioned on the stored row still
// being undecided, so the check and the write are one statement — an operator
// decision committed in between cannot be overwritten.
async function putScoreReview(key, fields, { onlyUndecided = false } = {}) {
  const rest = { ...(fields || {}) };
  delete rest.key;
  const k = String(key);
  const q = knex('score_reviews').insert({ score_key: k, data: J(rest) }).onConflict('score_key').merge({ data: J(rest) });
  if (onlyUndecided) q.whereRaw("coalesce(score_reviews.data->>'state', '') not in ('valid', 'excluded')");
  const out = await q.returning('score_key');
  return out.length ? { ...rest, key: k } : null;
}

async function deleteScoreReviews(keys, { onlyUndecided = false } = {}) {
  const list = (keys || []).map(String);
  if (!list.length) return 0;
  const q = knex('score_reviews').whereIn('score_key', list);
  if (onlyUndecided) q.whereRaw("coalesce(data->>'state', '') not in ('valid', 'excluded')");
  return q.del();
}

/* ------------------ Operator scoring categories (#1787) ------------------ */
// Global table, no RLS (migration 20261116130000_game_category_settings.js).
// See the JSON backend for the contract.

async function listGameCategorySettings() {
  const rows = await knex('game_category_settings').orderBy('bgg_id').select('bgg_id', 'data');
  return rows.map(scoringRow);
}

async function getGameCategorySetting(bggId) {
  const row = await knex('game_category_settings').where({ bgg_id: String(bggId) }).first('bgg_id', 'data');
  return row ? scoringRow(row) : null;
}

async function putGameCategorySetting(bggId, fields) {
  const rest = { ...(fields || {}) };
  delete rest.bggId;
  const id = String(bggId);
  await knex('game_category_settings')
    .insert({ bgg_id: id, data: J(rest) })
    .onConflict('bgg_id').merge({ data: J(rest) });
  return { ...rest, bggId: id };
}

async function deleteGameCategorySetting(bggId) {
  const n = await knex('game_category_settings').where({ bgg_id: String(bggId) }).del();
  return n > 0;
}

// See the JSON backend. Under atx(), read-only: `games` is an RLS table, and a
// plain-role read here would return zero rows and an empty admin list. The
// round id is selected only to group by it and is dropped before returning.
async function gameCategoryRounds() {
  const demoLike = `${DEMO_TENANT_PREFIX}%`;
  const rows = await atx((trx) => trx({ g: 'games' })
    .whereRaw("g.data->'source'->>'provider' = 'bgg'")
    .whereRaw("g.data->'source'->>'externalId' ~ '^[0-9]+$'")
    .whereRaw("jsonb_typeof(g.data->'scoreCategories') = 'array'")
    .whereRaw('g.tenant_id not like ?', [demoLike])
    .orderBy(['g.round_id', 'g.seq']) // insertion order, as the JSON backend walks a round's games
    .select('g.round_id', trx.raw("g.data->'source'->>'externalId' as bgg_id"), 'g.data'));
  const byRound = new Map();
  for (const r of rows) {
    const names = activeScoreCategories(r.data).map((c) => c.name);
    if (!names.length) continue;
    const key = `${r.round_id}\u0000${r.bgg_id}`;
    const e = byRound.get(key) || { bggId: r.bgg_id, sets: [], titles: new Set() };
    e.sets.push(names);
    if (r.data.title) e.titles.add(r.data.title);
    byRound.set(key, e);
  }
  return [...byRound.values()].map((e) => ({ bggId: e.bggId, sets: e.sets, titles: [...e.titles].sort() }));
}

async function corpusStats() {
  // count(*) comes back as a STRING from pg (bigints do not fit a JS number), so
  // both counts go through Number() — the JSON backend answers real numbers and
  // the contract asserts the type (.claude/rules/postgres-backend.md).
  // count(<column>) counts NON-NULL values, which is exactly "how many rows have
  // been enriched" — no CASE expression needed, and one round trip for both.
  const totals = await knex('bgg_corpus')
    .count('* as rows')
    .count('enriched_at as enriched')
    .first();
  const meta = await knex('bgg_corpus_meta').where({ id: CORPUS_META_ID }).first('data');
  return {
    rows: Number(totals.rows),
    enriched: Number(totals.enriched),
    dumpDate: meta ? (meta.data.dumpDate ?? null) : null,
    uploadedAt: meta ? (meta.data.uploadedAt ?? null) : null,
  };
}

// The whole corpus, best-ranked first (#682) — see the JSON backend for why it
// takes no limit.
async function listCorpusEntries() {
  const rows = await knex('bgg_corpus')
    .orderBy('rank', 'asc')
    .select('external_id', 'rank', 'enriched_at', 'data');
  return rows.map(corpusRow);
}

// The corpus rows for a set of BGG ids (#829) — see the JSON backend for why
// this is the one corpus read keyed by externalId.
//
// Plain `knex`, no `tx()`/`qt()`: the table carries no `tenant_id`, so there is
// no `app.tenant_id` for a statement here to set (.claude/rules/tenancy-rls.md).
async function getCorpusEntries(externalIds) {
  const want = [...new Set((externalIds || []).map((x) => String(x)))];
  if (!want.length) return [];
  const rows = await knex('bgg_corpus')
    .whereIn('external_id', want)
    .select('external_id', 'rank', 'enriched_at', 'data');
  return rows.map(corpusRow);
}

async function listCorpusPending(limit, staleBefore) {
  const rows = await knex('bgg_corpus')
    .where((b) => b
      .whereNull('enriched_at')
      .orWhere('enriched_at', '<', staleBefore)
      // The cover backfill (#779) — the JSON backend's needsCoverBackfill, which
      // carries the reasoning for both of its conditions, and
      // lib/repo/corpus-backfill.js for the cutoff. Change one, change both.
      //
      // `\\?` is a LITERAL question mark to Knex, whose own `?`/`??` are value
      // and identifier bindings — unescaped, jsonb's key-exists operator is eaten
      // as a placeholder and the query throws at bind time with a count mismatch.
      //
      // `data->'info'` is SQL NULL when the key is absent (never-enriched rows,
      // already caught above) and `<> 'null'::jsonb` excludes a stored JSON null,
      // so only a row with real attributes and no imageUrl key matches.
      //
      // The outer parens are NOT decoration: Knex splices a raw fragment in
      // verbatim, so the ANDed terms would only group correctly by operator
      // precedence — and a future edit adding an OR inside would silently widen
      // the whole queue to every row.
      .orWhereRaw(
        "(enriched_at < ? and data->'info' is not null and data->'info' <> 'null'::jsonb and not (data->'info' \\? 'imageUrl'))",
        [COVER_BACKFILL_BEFORE],
      ))
    // The identical order the JSON backend spells as byEnrichmentPriority: never
    // asked first, then longest ago, then best-ranked. Change one, change both.
    .orderByRaw('enriched_at ASC NULLS FIRST, rank ASC')
    .limit(Math.max(0, limit))
    .select('external_id', 'rank', 'enriched_at', 'data');
  return rows.map(corpusRow);
}

async function updateCorpusEntries(updates) {
  const list = updates || [];
  if (!list.length) return { updated: 0 };
  return tx(null, async (trx) => {
    let updated = 0;
    for (const u of list) {
      // One statement at a time: a transaction runs on ONE connection, so these
      // cannot be fired concurrently (.claude/rules/postgres-backend.md). At 20
      // ids per batch that is fine.
      //
      // An id no longer in the corpus — a dump uploaded mid-run dropped it —
      // matches nothing and is skipped, never re-created.
      const patch = { enriched_at: u.enrichedAt };
      if (u.info !== undefined) patch.data = mergeData({ info: u.info });
      updated += await trx('bgg_corpus').where({ external_id: u.externalId }).update(patch);
    }
    return { updated };
  });
}

/* ----------------------------- The BGG link table ---------------------------- */
/*
 * BGG's ids for categories, mechanics and designers (#1638). Global, un-scoped,
 * no RLS and no tenant_id — see lib/repo/json.js for the documented contract and
 * the migration for the keys. Plain `knex` / `tx(null, …)` for the corpus's
 * reason: there is no `app.tenant_id` for a statement here to set.
 *
 * Both statements take the rows as ONE jsonb document unpacked by
 * jsonb_to_recordset, so a corpus batch of a few hundred links is two round
 * trips rather than one per link. `J()` it: a raw JS array binding would reach
 * pg as an array literal, not as jsonb (.claude/rules/postgres-backend.md).
 */
async function upsertBggLinks(rows) {
  const list = normalizeLinkRows(rows).map((r) => ({ type: r.type, bgg_id: r.bggId, name: r.name }));
  if (!list.length) return { upserted: 0 };
  const doc = J(list);
  return tx(null, async (trx) => {
    // A DIFFERENT id still holding one of these names goes first, so the name
    // index holds — BGG renamed or re-used it, and the stale row would answer the
    // lookup with an id that no longer names it. Sequential: one transaction is
    // one connection.
    await trx.raw(
      `DELETE FROM bgg_links l
         USING jsonb_to_recordset(?::jsonb) AS r(type text, bgg_id integer, name text)
        WHERE l.type = r.type AND l.name = r.name AND l.bgg_id <> r.bgg_id`,
      [doc],
    );
    // An existing (type, bgg_id) takes the new name: BGG can rename an entry.
    await trx.raw(
      `INSERT INTO bgg_links (type, bgg_id, name)
       SELECT type, bgg_id, name FROM jsonb_to_recordset(?::jsonb) AS r(type text, bgg_id integer, name text)
       ON CONFLICT (type, bgg_id) DO UPDATE SET name = EXCLUDED.name`,
      [doc],
    );
    return { upserted: list.length };
  });
}

async function getBggLinks(query) {
  const want = normalizeLinkQuery(query);
  const out = emptyLinkAnswer();
  const pairs = Object.entries(want).flatMap(([type, names]) => names.map((name) => ({ type, name })));
  if (!pairs.length) return out;
  const { rows } = await knex.raw(
    `SELECT l.type, l.bgg_id, l.name FROM bgg_links l
       JOIN jsonb_to_recordset(?::jsonb) AS r(type text, name text)
         ON l.type = r.type AND l.name = r.name`,
    [J(pairs)],
  );
  for (const r of rows) out[r.type][r.name] = Number(r.bgg_id);
  return out;
}

/* ----------------------------- Last known prices ---------------------------- */
/*
 * The fallback under the in-memory price cache (issue #688). Global, un-scoped,
 * no RLS and no tenant_id — see lib/repo/json.js for the documented contract and
 * the migration for why the key is the source's own cache key.
 *
 * Plain `knex`, no `tx()`/`qt()`: the table carries no `tenant_id`, so there is
 * no `app.tenant_id` for a statement here to set (the `users`/`moderation_log`
 * treatment — .claude/rules/tenancy-rls.md).
 */

async function putLastPrice(key, price) {
  const row = { key, fetchedAt: price.fetchedAt, price };
  await knex('last_prices')
    .insert({ key, data: J(row) })
    .onConflict('key')
    .merge(['data']);
  return row;
}

async function getLastPrice(key) {
  const row = await knex('last_prices').where({ key }).first('data');
  return row ? row.data : null;
}

// The age sweep. The NULL arm carries the same weight it does for vote links
// above: `data->>'fetchedAt' < ?` answers NULL rather than true for a row missing
// the field, so without it a malformed row would outlive every sweep here while
// the JSON backend deleted it.
async function deleteExpiredLastPrices(beforeIso) {
  return knex('last_prices')
    .whereRaw("data->>'fetchedAt' < ?", [beforeIso])
    .orWhereRaw("data->>'fetchedAt' IS NULL")
    .del();
}

/* ------------------------------- Invitations ------------------------------- */
/*
 * Round-sharing invitations (issue #207). Global and un-scoped like round_grants
 * (an invitation crosses tenants). See lib/repo/json.js for the documented
 * contract. round_id and invitee_user_id are columns; the rest is the data jsonb.
 */

const invitationRow = (row) => ({ id: row.id, roundId: row.round_id, inviteeUserId: row.invitee_user_id, ...row.data });

async function createInvitation({ roundId, ownerTenantId, inviterUserId, inviteeUserId, memberId = null, role = 'editor' }) {
  const iid = newId();
  // `role` (#137) is the role the grant gets on accept — see lib/repo/json.js.
  const data = { ownerTenantId, inviterUserId, memberId, role, status: 'pending', createdAt: new Date().toISOString(), resolvedAt: null };
  await knex('invitations').insert({ id: iid, round_id: roundId, invitee_user_id: inviteeUserId, data: J(data) });
  return { id: iid, roundId, inviteeUserId, ...data };
}

async function getInvitation(invId) {
  const row = await knex('invitations').where({ id: invId }).first('id', 'round_id', 'invitee_user_id', 'data');
  return row ? invitationRow(row) : null;
}

async function listInvitationsForRound(roundId) {
  const rows = await knex('invitations').where({ round_id: roundId })
    .orderBy('seq').select('id', 'round_id', 'invitee_user_id', 'data');
  return rows.map(invitationRow);
}

async function resolveInvitation(invId, status) {
  // Only a PENDING invitation resolves — the status guard is in the UPDATE itself,
  // so two concurrent accept/decline calls can't both win (the loser matches zero
  // rows → null), and no read-modify-write race exists.
  const rows = await knex('invitations')
    .where({ id: invId })
    .whereRaw("data->>'status' = 'pending'")
    .update({ data: mergeData({ status, resolvedAt: new Date().toISOString() }) })
    .returning(['id', 'round_id', 'invitee_user_id', 'data']);
  return rows[0] ? invitationRow(rows[0]) : null;
}

/* ------------------------------ Friendships -------------------------------- */
/*
 * Friendships (issue #325). Global and un-scoped, no RLS — like `users`; keyed by
 * two ACCOUNT ids. See lib/repo/json.js for the documented contract. The pair is
 * stored canonically ((user_lo, user_hi), lexicographic) so the unique index
 * enforces one row per unordered pair; the direction + status live in data jsonb.
 */

// Canonical (lo, hi) order for a pair, so the pair index is order-independent.
const pairKey = (a, b) => (a <= b ? [a, b] : [b, a]);
const friendshipRow = (row) => ({ id: row.id, ...row.data });

async function createFriendRequest({ requesterUserId, addresseeUserId }) {
  // Pre-check like createUser: report the specific marker BEFORE relying on the
  // unique index (which is only the race backstop for two simultaneous sends).
  const [lo, hi] = pairKey(requesterUserId, addresseeUserId);
  const existing = await knex('friendships').where({ user_lo: lo, user_hi: hi }).first('data');
  if (existing) return existing.data.status === 'accepted' ? 'already_friends' : 'request_pending';
  const fid = newId();
  const data = { requesterUserId, addresseeUserId, status: 'pending', createdAt: new Date().toISOString(), acceptedAt: null };
  try {
    await knex('friendships').insert({ id: fid, user_lo: lo, user_hi: hi, data: J(data) });
  } catch (e) {
    // The one unique index is (user_lo, user_hi), so a 23505 is unambiguously a
    // duplicate pair — re-read to answer already_friends vs request_pending.
    if (e.code !== '23505') throw e;
    const now = await knex('friendships').where({ user_lo: lo, user_hi: hi }).first('data');
    return now && now.data.status === 'accepted' ? 'already_friends' : 'request_pending';
  }
  return { id: fid, ...data };
}

async function listFriendships(userId) {
  const rows = await knex('friendships')
    .where({ user_lo: userId }).orWhere({ user_hi: userId })
    .orderBy('seq', 'desc').select('id', 'data');
  return rows.map(friendshipRow);
}

async function acceptFriendRequest(fid, addresseeUserId) {
  // The status + addressee guards live in the UPDATE, so a second accept, or the
  // requester accepting their own request, matches zero rows → null (no race).
  const rows = await knex('friendships')
    .where({ id: fid })
    .whereRaw("data->>'status' = 'pending'")
    .whereRaw("data->>'addresseeUserId' = ?", [addresseeUserId])
    .update({ data: mergeData({ status: 'accepted', acceptedAt: new Date().toISOString() }) })
    .returning(['id', 'data']);
  return rows[0] ? friendshipRow(rows[0]) : null;
}

async function deleteFriendshipById(fid, userId) {
  // Party guard in the DELETE: the caller must be requester or addressee, so a
  // stranger's id deletes nothing. Covers decline / cancel / unfriend alike.
  const rows = await knex('friendships')
    .where({ id: fid })
    .whereRaw("(data->>'requesterUserId' = ? OR data->>'addresseeUserId' = ?)", [userId, userId])
    .del().returning(['id', 'data']);
  return rows[0] ? friendshipRow(rows[0]) : null;
}

/* --------------------------- Freundeskreis feed ---------------------------- */
/*
 * User-attributed feed events (issue #325). Global and un-scoped, no RLS. See
 * lib/repo/json.js for the allowlist contract — the row is built from a fixed
 * field set here too, so a call site can't leak an extra field into a friend's feed.
 */

// One set and one retention rule for both backends (#1357: age, not count).
const { FEED_EVENT_TYPES, badgeFeedFields, feedEventCutoff, feedEventCeiling } = require('../feed-events');
const { activityCopyField, FEED_TITLE_TYPES } = require('../redact-copies');
const feedRow = (row) => ({ id: row.id, uid: row.uid, ...row.data });

async function addFeedEvent(uid, event) {
  if (!uid || !event || !FEED_EVENT_TYPES.has(event.type)) return null;
  // See lib/repo/json.js: an Abzeichen (#1389) is key + tier, or nothing.
  const badge = event.type === 'badge_earned' ? badgeFeedFields(event) : null;
  if (event.type === 'badge_earned' && !badge) return null;
  const eid = newId();
  const data = {
    type: event.type,
    title: badge ? badge.title : String(event.title || ''),
    coverUrl: badge ? null : event.coverUrl || null,
    at: new Date().toISOString(),
  };
  if (badge) data.tier = badge.tier;
  // See lib/repo/json.js for why this is the only widening, why it is typed here,
  // and why the key is ABSENT rather than 0 for the other two types.
  if (event.type === 'games_imported' && Number.isInteger(event.count) && event.count >= 0) {
    data.count = event.count;
  }
  await knex('feed_events').insert({ id: eid, uid, data: J(data) });
  // Prune this user's expired events (#1357) — `at` compared as TEXT, like the
  // moderation-log purge: always a UTC ISO string, and a cast would turn one bad
  // row into an error for the whole write. The uid index narrows it first.
  await knex('feed_events').where({ uid }).whereRaw("data->>'at' < ?", [feedEventCutoff()]).del();
  // Then anything beyond the safety ceiling (seq order == age).
  await knex('feed_events').where({ uid }).whereNotIn('id',
    knex('feed_events').where({ uid }).orderBy('seq', 'desc').limit(feedEventCeiling()).select('id')).del();
  return { id: eid, uid, ...data };
}

// See lib/repo/json.js for the `before` cursor's contract. Here "strictly older"
// is `seq` below the cursor row's; the NOT EXISTS arm is the gone-row fallback
// (rows dated before it), in the same statement so there is no read-then-query
// race with a concurrent prune.
async function listFeedEvents(uids, limit = 100, before = null) {
  if (!uids || !uids.length) return [];
  const q = knex('feed_events').whereIn('uid', uids);
  if (before) {
    const cursorRow = () => knex('feed_events').where({ id: before.id });
    q.where((w) => w
      .where('seq', '<', cursorRow().select('seq'))
      .orWhere((o) => o.whereNotExists(cursorRow().select(knex.raw('1')))
        .andWhereRaw("data->>'at' < ?", [before.at])));
  }
  const rows = await q.orderBy('seq', 'desc').limit(limit).select('id', 'uid', 'data');
  return rows.map(feedRow);
}

// The retention sweep (#1357) — see lib/repo/json.js. A full scan over the JSONB
// `at` once per scheduler tick, deliberately without a new indexed column: the
// table is bounded by the age limit and the per-account ceiling, and feed_events
// is global and un-scoped (no RLS), so this DELETE sees every row.
async function purgeExpiredFeedEvents(beforeIso) {
  return knex('feed_events').whereRaw("data->>'at' < ?", [beforeIso]).del();
}

/* --------------------------------- Members --------------------------------- */

// Add a member to an existing round (issue #207; also the add-member route since
// #563). See lib/repo/json.js for why this primitive exists, its contract, why it
// appends, and why the `member_added` activity is written here rather than in the
// route. `fields` is { name, color?, userId? } with absent optional keys staying
// absent (jsonb parity). Returns the created member, or null if the round is
// missing / another tenant's.
async function createMember(tenant, rid, fields, actorMemberId) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const mid = newId();
    const data = { name: fields.name };
    if (fields.color !== undefined) data.color = fields.color;
    if (fields.userId !== undefined) data.userId = fields.userId;
    await trx('members').insert({ id: mid, round_id: rid, tenant_id: tenant, data: J(data) });
    await addActivity(trx, tenant, rid, 'member_added', { name: data.name }, actorMemberId);
    return { id: mid, ...data };
  });
}

// Claim a seat for an account only if it is still free (or already theirs) —
// the condition is in the UPDATE itself, so it holds against a join committing
// in between (#1604). Returns the member, 'seat_taken', or null when missing.
async function claimMemberSeat(tenant, rid, mid, userId) {
  return tx(tenant, async (trx) => {
    const rows = await trx('members').where({ id: mid, round_id: rid, tenant_id: tenant })
      .where((q) => q.whereRaw("data->>'userId' IS NULL").orWhereRaw("data->>'userId' = ?", [userId]))
      .update({ data: trx.raw('data || ?::jsonb', [J({ userId })]) }).returning(['id', 'data']);
    if (rows[0]) return withId(rows[0]);
    const exists = await trx('members').where({ id: mid, round_id: rid, tenant_id: tenant }).first('id');
    return exists ? 'seat_taken' : null;
  });
}

async function updateMember(tenant, rid, mid, patch) {
  const rows = await qt(tenant, (trx) =>
    trx('members').where({ id: mid, round_id: rid, tenant_id: tenant }).update({ data: mergeData(patch) }).returning(['id', 'data']));
  return rows[0] ? withId(rows[0]) : null;
}

// Retire / restore a member (#1006). See the JSON backend for the contract and
// for why this touches nothing but the two flags.
async function retireMember(tenant, rid, mid, retired, actorMemberId) {
  return tx(tenant, async (trx) => {
    const patch = { retired, retiredAt: retired ? new Date().toISOString() : null };
    const rows = await trx('members').where({ id: mid, round_id: rid, tenant_id: tenant })
      .update({ data: mergeData(patch) }).returning(['id', 'data']);
    if (!rows[0]) return null;
    await addActivity(trx, tenant, rid, retired ? 'member_retired' : 'member_restored', {
      name: rows[0].data.name,
    }, actorMemberId);
    return withId(rows[0]);
  });
}

/* Hard-delete a member (#1006). See the JSON backend for the colour freeze,
   which is the non-obvious half: a member's avatar colour is derived from their
   POSITION in the round's member list when they have not picked one, so removing
   a row silently re-colours everyone after it.

   The ORDER here is the row order the read side returns, which is what the
   frontend indexes into — `listMembers`/`getRound` order by the same key, so the
   positions frozen below are the positions the app actually paints. */
async function deleteMember(tenant, rid, mid, actorMemberId) {
  return tx(tenant, async (trx) => {
    // ORDER BY seq, not by id: `seq` is insertion order and is what every read
    // path uses (getRound, listMembers), so it is the order the frontend indexes
    // into when it derives an unset avatar colour. Ordering by the random hex id
    // instead put the freeze loop on a different sequence than the one being
    // painted — caught by the Postgres CI job, where the seat being deleted
    // happened to sort last and nothing was frozen at all.
    const rows = await trx('members').where({ round_id: rid, tenant_id: tenant })
      .orderBy('seq').select('id', 'data');
    const i = rows.findIndex((r) => r.id === mid);
    if (i < 0) return false;
    for (let idx = i + 1; idx < rows.length; idx++) {
      if (MEMBER_COLORS.includes(rows[idx].data.color)) continue;
      await trx('members').where({ id: rows[idx].id, round_id: rid, tenant_id: tenant })
        .update({ data: mergeData({ color: MEMBER_COLORS[idx % MEMBER_COLORS.length] }) });
    }
    await trx('members').where({ id: mid, round_id: rid, tenant_id: tenant }).del();
    await addActivity(trx, tenant, rid, 'member_deleted', { name: rows[i].data.name }, actorMemberId);
    return true;
  });
}

/* ---------------------------------- Games ---------------------------------- */

// See the JSON backend for the contract, including why `fields.wish` (#560)
// writes no activity.
async function createGame(tenant, rid, fields, actorMemberId) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const gid = newId();
    const wish = fields.wish === true;
    const data = {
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
    // A guest game (#1681) — see the JSON backend: the key only when set, and
    // its creation is silent.
    const guestGame = fields.guestGame === true && !wish;
    if (guestGame) data.guestGame = true;
    if (fields.source) data.source = fields.source;
    if (Array.isArray(fields.tagIds) && fields.tagIds.length) data.tagIds = fields.tagIds;
    // Which MEMBERS own the box (#971) — see the JSON backend. Absent when none,
    // so an unmarked shelf's rows keep their shape (absent-key parity).
    if (Array.isArray(fields.ownerIds) && fields.ownerIds.length) data.ownerIds = fields.ownerIds;
    // A wished EXPANSION carries its base games (#664/#703) — possibly [], and
    // absent on an ordinary game, exactly like createGames below.
    if (Array.isArray(fields.expansionOf)) data.expansionOf = fields.expansionOf;
    // The edition the cover was picked from (#742) — absent unless a provider
    // cover was chosen, exactly like createGames below.
    if (fields.edition) data.edition = fields.edition;
    // The round's pitch line (#1837) — absent unless one was typed.
    if (fields.pitch) data.pitch = fields.pitch;
    // Provider-sourced info (#717, #724) — see the JSON backend; keys stay
    // absent when unresolved (absent-key parity).
    assignProviderInfo(data, fields);
    if (fields.providerInfoAt) data.providerInfoAt = fields.providerInfoAt;
    await trx('games').insert({ id: gid, round_id: rid, tenant_id: tenant, data: J(data) });
    if (!wish && !guestGame) {
      await addActivity(trx, tenant, rid, 'game_added', { gameId: gid, title: data.title }, actorMemberId);
    }
    return { id: gid, ...data };
  });
}

// Whether the round already holds a game linked to this provider record. Mirrors
// the JSON backend's helper of the same name — see it for why the import needs it.
function sameSource(game, source) {
  const s = game.source;
  return !!s && !!source && s.provider === source.provider && s.externalId === source.externalId;
}

// Mirrors the JSON backend's helper of the same name (#1758).
function sameTitleKey(games, fields) {
  return !!fields.titleKey && games.some((g) => foldTitle(g.title) === fields.titleKey);
}

// Create MANY games in one statement's worth of work (#481). See the JSON
// backend for the contract and the reasoning; the Postgres specifics:
//
//   - the whole thing runs in ONE tx, so the "already present" read and the
//     insert are atomic — the point of doing the dedupe here and not in the
//     route. The round row is locked FOR UPDATE so two concurrent imports of the
//     same collection serialize instead of both finding a game missing.
//   - the shelf is read ordered by `seq` and the inserts go in one batch, so the
//     imported games land at the end in candidate order, matching the JSON
//     backend's array push (the same ordering constraint moveGames documents).
async function createGames(tenant, rid, games, actorMemberId, limits, wish = false) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('id');
    if (!round) return null;
    const wishAt = wish ? new Date().toISOString() : null;
    const existing = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .orderBy('seq', 'asc')
      .select('id', 'data');
    const shelf = existing.map(withId);

    const fresh = [];
    let skipped = 0;
    for (const fields of games) {
      if (shelf.some((g) => sameSource(g, fields.source))
          || fresh.some((g) => sameSource(g, fields.source))
          || sameTitleKey(shelf, fields) || sameTitleKey(fresh, fields)) {
        skipped += 1;
        continue;
      }
      fresh.push({
        id: newId(),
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
        // Who owns the box (#971) — one selection for the whole batch. See the
        // JSON backend.
        ...(Array.isArray(fields.ownerIds) && fields.ownerIds.length ? { ownerIds: fields.ownerIds } : {}),
        // See the JSON backend: present only on a wished expansion (#664), so
        // absent-key parity holds for an ordinary imported game.
        ...(Array.isArray(fields.expansionOf) ? { expansionOf: fields.expansionOf } : {}),
        // The edition its cover was picked from on the import screen (#742).
        // Absent on every row whose cover the user did not choose.
        ...(fields.edition ? { edition: fields.edition } : {}),
        // See the JSON backend (#1758): a file import's playing time and the
        // owned expansions arriving with their game, each absent otherwise.
        ...(fields.playtimeOverride ? { playtimeOverride: fields.playtimeOverride } : {}),
        ...(Array.isArray(fields.expansions) && fields.expansions.length
          ? { expansions: fields.expansions.map((e) => ({ ...e, id: newId(), addedAt: new Date().toISOString() })) }
          : {}),
      });
    }

    if (limits && shelf.length + fresh.length > limits.maxGames) return 'quota_games';

    if (fresh.length) {
      // J() every jsonb value — a raw object would happen to work here, but the
      // uniform stringify is what keeps a value that turns out to be an array
      // from throwing 22P02 (see .claude/rules/postgres-backend.md).
      await trx('games').insert(fresh.map(({ id: gid, ...data }) => ({
        id: gid,
        round_id: rid,
        tenant_id: tenant,
        data: J(data),
      })));
      if (!wish) {
        await addActivity(trx, tenant, rid, 'games_imported', { count: fresh.length }, actorMemberId);
      }
    }
    return { created: fresh, skipped };
  });
}

// Mirrors the JSON backend's method of the same name — see it for why an EMPTY
// `ownerIds` is stored as absence rather than as `[]`.
//
// It needs different code here rather than a different literal: `mergeData` is
// `data || patch`, which can add or overwrite a key but never remove one, so the
// clear merges the patch first and then subtracts the key. Subtracting AFTER the
// merge is load-bearing — the patch may legitimately carry other fields in the
// same request (a title edit alongside the clear), and those must still land.
async function updateGame(tenant, rid, gid, patch) {
  // Keys whose clear is ABSENCE rather than a stored value: an emptied owner
  // list, a cleared playing-time override (#1627) and a switched-off
  // lowScoreWins (#1630).
  const drop = [];
  if (Array.isArray(patch.ownerIds) && !patch.ownerIds.length) drop.push('ownerIds');
  if (patch.playtimeOverride === null) drop.push('playtimeOverride');
  // „Niedrigere Punktzahl gewinnt" off (#1630) is absence, never `false`.
  if (patch.lowScoreWins === false) drop.push('lowScoreWins');
  // A cleared purchase price (#1773) is absence, never a stored null.
  if (patch.purchasePrice === null) drop.push('purchasePrice');
  // A cleared pitch line (#1837) is absence, never a stored null.
  if (patch.pitch === null) drop.push('pitch');
  // No scoring categories left (#1780) is absence, never a stored [].
  if (Array.isArray(patch.scoreCategories) && !patch.scoreCategories.length) drop.push('scoreCategories');
  const data = drop.length
    ? knex.raw(`(data || ?::jsonb)${drop.map(() => ' - ?::text').join('')}`, [J(patch), ...drop])
    : mergeData(patch);
  const rows = await qt(tenant, (trx) =>
    trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).update({ data }).returning(['id', 'data']));
  return rows[0] ? withId(rows[0]) : null;
}

// Mirrors the JSON backend's method of the same name (#717, #724) — see it for
// why values only accrete and the attempt is stamped unconditionally. mergeData
// J()s the patch, so the keys merge without touching the rest of the blob.
async function setGameProviderInfo(tenant, rid, gid, info) {
  const patch = assignProviderInfo({ providerInfoAt: new Date().toISOString() }, info);
  const rows = await qt(tenant, (trx) =>
    trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).update({ data: mergeData(patch) }).returning(['id', 'data']));
  return rows[0] ? withId(rows[0]) : null;
}

// Mirrors the JSON backend's method of the same name (#829) — see it for why the
// batch shares one `providerInfoAt` and why a missing id is skipped.
//
// ONE transaction rather than one per game: the win here is the round trips, not
// a file rewrite. The statements run sequentially inside it because a
// transaction holds ONE connection and cannot fire them concurrently
// (.claude/rules/postgres-backend.md) — the same shape updateCorpusEntries uses.
async function setGameProviderInfoMany(tenant, rid, updates) {
  const list = updates || [];
  const at = new Date().toISOString();
  return qt(tenant, async (trx) => {
    // The round is checked EXPLICITLY, unlike the single-game writer, which gets
    // "unknown round" for free from its own UPDATE returning no row. A batch
    // cannot: an update matching nothing is indistinguishable from a round that
    // is gone, so without this an unknown round would answer `{ updated: 0 }`
    // while the JSON backend answers null -- a divergence only the Postgres half
    // of the contract suite could ever see.
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    let updated = 0;
    for (const u of list) {
      const patch = assignProviderInfo({ providerInfoAt: at }, u.info);
      updated += await trx('games')
        .where({ id: u.gameId, round_id: rid, tenant_id: tenant })
        .update({ data: mergeData(patch) });
    }
    return { updated };
  });
}

// Mirrors the JSON backend's method of the same name. The rows are read FOR
// UPDATE inside the transaction, so a user's edit cannot land between the
// "still lacks a cover" check and the write that would overwrite it.
async function fillGameCards(tenant, rid, cards) {
  const list = (cards || []).filter((c) => c && c.gameId);
  return qt(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    if (!list.length) return { updated: 0 };
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', list.map((c) => c.gameId))
      .forUpdate().select('id', 'data');
    const byId = new Map(rows.map((r) => [r.id, r.data || {}]));
    let updated = 0;
    for (const c of list) {
      const game = byId.get(c.gameId);
      if (!game) continue;
      const patch = cardPatch(game, c);
      if (!Object.keys(patch).length) continue;
      await trx('games').where({ id: c.gameId, round_id: rid, tenant_id: tenant }).update({ data: mergeData(patch) });
      Object.assign(game, patch);
      updated += 1;
    }
    return { updated };
  });
}

/* --------------------------- Expansions (#653) ------------------------------ */

// Mirrors the JSON backend's helper of the same name — see it for the contract
// (preserved id + addedAt on a re-save). Kept as a deliberate second copy like
// `sameSource`, with the shared contract suite as the guard against drift. The
// deep COPY onto fresh ids is shared instead, in ./import-copy.js (#921).
function mergeExpansions(existing, incoming) {
  const known = new Map((existing || []).map((e) => [e.id, e]));
  const now = new Date().toISOString();
  let added = 0;
  const merged = incoming.map((e) => {
    const prev = known.get(e.id);
    if (prev) return { ...e, id: prev.id, addedAt: prev.addedAt || now };
    added += 1;
    return { ...e, id: newId(), addedAt: now };
  });
  return { merged, added };
}

// Mirrors the JSON backend's two helpers of the same name (#664) — see them for
// why an acquired wish keeps its title, link and numbers but drops its cover,
// and why a source-less row can never match as already owned.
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

function ownsExpansion(base, game) {
  const src = game.source;
  if (!src || !src.externalId) return false;
  return (base.expansions || []).some((e) => e.source
    && e.source.provider === src.provider
    && e.source.externalId === src.externalId);
}

// Replace a game's whole expansion list. See the JSON backend for the contract
// — in particular the ONE count-carrying activity per save.
//
// Read and write in one transaction: the merge needs the stored list, so a
// snapshot read outside it would let two concurrent saves each mint fresh ids
// for the same expansion. `mergeData` J()s the patch, which is what keeps the
// `expansions` ARRAY from being bound as a Postgres array literal (22P02) —
// see .claude/rules/postgres-backend.md.
async function setGameExpansions(tenant, rid, gid, expansions, actorMemberId) {
  return tx(tenant, async (trx) => {
    const where = { id: gid, round_id: rid, tenant_id: tenant };
    const row = await trx('games').where(where).forUpdate().first('id', 'data');
    if (!row) return null;
    const { merged, added } = mergeExpansions(row.data.expansions, expansions);
    const rows = await trx('games').where(where)
      .update({ data: mergeData({ expansions: merged }) }).returning(['id', 'data']);
    if (!rows[0]) return null;
    if (added) {
      await addActivity(trx, tenant, rid, 'game_expansion_added', {
        gameId: gid, title: row.data.title, count: added,
      }, actorMemberId);
    }
    return withId(rows[0]);
  });
}

// A game is Active, Retired, Completed or a Wish — never two at once
// (#250/#560), so setting one clears the other two. See the JSON backend for
// the contract.
async function retireGame(tenant, rid, gid, retired, actorMemberId) {
  return tx(tenant, async (trx) => {
    const patch = { retired, retiredAt: retired ? new Date().toISOString() : null };
    if (retired) Object.assign(patch, { completed: false, completedAt: null, wish: false, wishAt: null });
    const data = retired ? mergeOutOfGuest(patch) : mergeData(patch);
    const rows = await trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).update({ data }).returning(['id', 'data']);
    if (!rows[0]) return null;
    await addActivity(trx, tenant, rid, retired ? 'game_retired' : 'game_restored', {
      gameId: gid,
      title: rows[0].data.title,
    }, actorMemberId);
    return withId(rows[0]);
  });
}

async function completeGame(tenant, rid, gid, completed, actorMemberId) {
  return tx(tenant, async (trx) => {
    const patch = { completed, completedAt: completed ? new Date().toISOString() : null };
    if (completed) Object.assign(patch, { retired: false, retiredAt: null, wish: false, wishAt: null });
    const data = completed ? mergeOutOfGuest(patch) : mergeData(patch);
    const rows = await trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).update({ data }).returning(['id', 'data']);
    if (!rows[0]) return null;
    await addActivity(trx, tenant, rid, completed ? 'game_completed' : 'game_uncompleted', {
      gameId: gid,
      title: rows[0].data.title,
    }, actorMemberId);
    return withId(rows[0]);
  });
}

// The Wunschliste (#560). See the JSON backend for the one asymmetry with the
// two above: only clearing the flag ("Ins Regal") writes an activity.
async function wishGame(tenant, rid, gid, wish, actorMemberId) {
  return tx(tenant, async (trx) => {
    const patch = { wish, wishAt: wish ? new Date().toISOString() : null };
    if (wish) Object.assign(patch, { retired: false, retiredAt: null, completed: false, completedAt: null });
    const data = wish ? mergeOutOfGuest(patch) : mergeData(patch);
    const rows = await trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).update({ data }).returning(['id', 'data']);
    if (!rows[0]) return null;
    if (!wish) {
      await addActivity(trx, tenant, rid, 'game_added', {
        gameId: gid,
        title: rows[0].data.title,
      }, actorMemberId);
    }
    return withId(rows[0]);
  });
}

// Lend a box out, or take it back (#1775). See the JSON backend for the
// contract. The row is read FOR UPDATE so the 'not_lent' / changed-hands checks
// and the write sit in one critical section.
async function setGameLoan(tenant, rid, gid, loan, actorMemberId) {
  return tx(tenant, async (trx) => {
    const where = { id: gid, round_id: rid, tenant_id: tenant };
    const row = await trx('games').where(where).forUpdate().first('data');
    if (!row) return null;
    if (row.data.wish === true || row.data.guestGame === true) return 'not_owned';
    const before = row.data.loan || null;
    let data;
    let activity = null;
    if (loan) {
      const next = { to: loan.to, since: loan.since, ...(loan.memberId ? { memberId: loan.memberId } : {}) };
      data = mergeData({ loan: next });
      if (!before || before.to !== next.to || before.memberId !== next.memberId) activity = ['game_lent', next];
    } else {
      if (!before) return 'not_lent';
      // jsonb `-` removes the key: absent, never null, matching the JSON delete.
      data = knex.raw("data - 'loan'");
      activity = ['game_returned', before];
    }
    const rows = await trx('games').where(where).update({ data }).returning(['id', 'data']);
    if (activity) {
      const [type, l] = activity;
      await addActivity(trx, tenant, rid, type, {
        gameId: gid, title: rows[0].data.title, to: l.to, ...(l.memberId ? { memberId: l.memberId } : {}),
      }, actorMemberId);
    }
    return withId(rows[0]);
  });
}

// Take a guest game out of its state (#1681). See the JSON backend for the
// contract. The row is read FOR UPDATE so two concurrent releases serialize and
// the second finds no guest game — it is refused rather than announcing a second
// acquisition.
async function releaseGuestGame(tenant, rid, gid, to, actorMemberId) {
  return tx(tenant, async (trx) => {
    const where = { id: gid, round_id: rid, tenant_id: tenant };
    const row = await trx('games').where(where).forUpdate().first('data');
    if (!row) return null;
    if (row.data.guestGame !== true) return 'not_guest_game';
    const patch = to === 'wish' ? { wish: true, wishAt: new Date().toISOString() } : {};
    const rows = await trx('games').where(where).update({ data: mergeOutOfGuest(patch) }).returning(['id', 'data']);
    if (to !== 'wish') {
      await addActivity(trx, tenant, rid, 'game_added', { gameId: gid, title: rows[0].data.title }, actorMemberId);
    }
    return withId(rows[0]);
  });
}

async function deleteGame(tenant, rid, gid, actorMemberId) {
  return tx(tenant, async (trx) => {
    const g = await trx('games').where({ id: gid, round_id: rid, tenant_id: tenant }).first('data');
    if (!g) return null;
    const game = g.data;
    if (!game.retired && !game.completed && !game.wish && !game.guestGame) return 'not_archived';

    await trx('games').where({ id: gid, tenant_id: tenant }).del();
    const photos = await scrubGame(trx, tenant, rid, gid);
    // Silent for a wish (#863) and a guest game (#1681) — see the JSON backend.
    if (!game.wish && !game.guestGame) {
      await addActivity(trx, tenant, rid, 'game_deleted', { title: game.title }, actorMemberId);
    }

    return { image: game.image, photos };
  });
}

// Bulk retire (#832). See the JSON backend for the contract — every id must name
// a game of this round, an already-archived game is skipped rather than refused,
// and one count-bearing Chronik entry stands in for N rows.
//
// The rows are read `forUpdate` before being written, the same lock discipline
// moveGames and acquireWishExpansion use: two concurrent bulk retires over
// overlapping selections then serialize instead of each merging its patch onto
// the pre-retire `data` and one losing.
async function retireGames(tenant, rid, gameIds, actorMemberId) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const want = [...new Set(gameIds)];
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', want)
      .orderBy('id')
      .forUpdate()
      .select('id', 'data');
    if (rows.length !== want.length) return 'unknown_game';

    // Already-archived games are skipped, so the count reports what CHANGED.
    const todo = rows.filter((r) => !r.data.retired).map((r) => r.id);
    if (todo.length) {
      await trx('games').where({ round_id: rid, tenant_id: tenant }).whereIn('id', todo).update({
        data: mergeOutOfGuest({
          retired: true,
          retiredAt: new Date().toISOString(),
          completed: false, completedAt: null, wish: false, wishAt: null,
        }),
      });
      await addActivity(trx, tenant, rid, 'games_retired', { count: todo.length }, actorMemberId);
    }
    return { retired: todo.length };
  });
}

// Mirrors the JSON backend's method of the same name (#972) — see it for the
// contract: replace-not-merge, a wish skipped rather than refused, and why a
// clear removes the key instead of storing `[]`.
//
// The clear drops to the `-` operator for the reason `updateGame` above gives:
// `mergeData` can never remove a key. Same shape moveGames uses to strip owners
// off a reparented game.
async function setGameOwners(tenant, rid, gameIds, ownerIds) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const want = [...new Set(gameIds)];
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', want)
      .orderBy('id')
      .forUpdate()
      .select('id', 'data');
    if (rows.length !== want.length) return 'unknown_game';

    // Wishes are skipped, so the count reports what was actually stamped.
    const todo = rows.filter((r) => !r.data.wish && !r.data.guestGame).map((r) => r.id);
    if (todo.length) {
      await trx('games').where({ round_id: rid, tenant_id: tenant }).whereIn('id', todo).update({
        data: ownerIds.length ? mergeData({ ownerIds }) : knex.raw("data - 'ownerIds'"),
      });
    }
    return { updated: todo.length };
  });
}


// Bulk tag delta (#1000). See the JSON backend for the contract — in particular
// why it ADDS and REMOVES rather than replacing, why a wish is not skipped, and
// why `updated` counts games that actually changed.
async function setGameTags(tenant, rid, gameIds, { add = [], remove = [] } = {}) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const want = [...new Set(gameIds)];
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', want)
      .orderBy('id')
      .forUpdate()
      .select('id', 'data');
    if (rows.length !== want.length) return 'unknown_game';

    // Computed per row rather than as one UPDATE: the delta depends on what each
    // game already carries, so there is no single value to write. Batched into
    // two statements — one per resulting list — would need the lists grouped by
    // value, which is more machinery than a shelf-sized selection is worth.
    let updated = 0;
    for (const row of rows) {
      const before = row.data.tagIds || [];
      const next = [...new Set([...before.filter((x) => !remove.includes(x)), ...add])]
        .filter((x) => !remove.includes(x));
      if (next.length === before.length && next.every((x) => before.includes(x))) continue;
      await trx('games').where({ id: row.id, round_id: rid, tenant_id: tenant }).update({
        // An empty result REMOVES the key, so a cleared game is byte-identical
        // to one nobody ever tagged (absent-key parity, as setGameOwners does).
        data: next.length ? mergeData({ tagIds: next }) : knex.raw("data - 'tagIds'"),
      });
      updated += 1;
    }
    return { updated };
  });
}

// Bulk delete (#832). See the JSON backend for the contract, including why this
// one does NOT refuse a game that is still on the shelf.
async function deleteGames(tenant, rid, gameIds, actorMemberId) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const want = [...new Set(gameIds)];
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', want)
      .orderBy('id')
      .forUpdate()
      .select('id', 'data');
    if (rows.length !== want.length) return 'unknown_game';
    if (!rows.length) return { deleted: 0, images: [] };

    const ids = new Set(rows.map((r) => r.id));
    await trx('games').where({ round_id: rid, tenant_id: tenant }).whereIn('id', [...ids]).del();
    const photos = await scrubGames(trx, tenant, rid, ids);
    // The count reports what was OWNED, the return value what was removed (#863).
    const reported = rows.filter((r) => !r.data.wish && !r.data.guestGame).length;
    if (reported) {
      await addActivity(trx, tenant, rid, 'games_deleted', { count: reported }, actorMemberId);
    }

    return { deleted: rows.length, images: [...rows.map((r) => r.data.image).filter(Boolean), ...photos] };
  });
}

// Scrub removed games' ids out of the round's sessions and activity feed — drop
// them from gameIds + all votes, reset the choice if it was a chosen game,
// delete sessions that end up empty. Mirrors the JSON backend's helper of the
// same name; shared by deleteGame, deleteGames and acquireWishExpansion, all of
// which take rows out of `games`. Sequential awaits: one transaction is one
// connection.
//
// It takes a SET for the reason the JSON backend's does, and the cost is far
// sharper here: one call per deleted game would re-read and re-write every
// session of the round over the wire, so undoing a 200-game import would be
// 200 x (sessions) round trips inside a single transaction. One pass writes each
// session at most once.
//
// Returns the session photo paths it freed (#1774) — see the JSON backend.
async function scrubGames(trx, tenant, rid, gids) {
  const photos = [];
  const sessions = await trx('sessions').where({ round_id: rid, tenant_id: tenant }).select('id', 'data');
  for (const row of sessions) {
    const s = row.data;
    s.gameIds = (s.gameIds || []).filter((x) => !gids.has(x));
    if (s.gameIds.length === 0) {
      if (s.photo) photos.push(s.photo);
      await trx('sessions').where({ id: row.id, tenant_id: tenant }).del();
      continue;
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
    await trx('sessions').where({ id: row.id, tenant_id: tenant }).update({ data: J(s) });
  }
  await trx('activities').where({ round_id: rid, tenant_id: tenant })
    .whereIn(knex.raw("data->>'gameId'"), [...gids]).del();
  return photos;
}

async function scrubGame(trx, tenant, rid, gid) {
  return scrubGames(trx, tenant, rid, new Set([gid]));
}

// See the JSON backend for the contract and why the append and the delete may
// not be two calls. The Postgres specifics: both game rows are read in ONE
// id-ordered `forUpdate` statement, so two concurrent acquires onto the same
// base game serialize rather than each reading the pre-append list and one
// overwriting the other's entry — the same lock discipline moveGames documents.
async function acquireWishExpansion(tenant, rid, gid, baseGameId, limits, actorMemberId) {
  return tx(tenant, async (trx) => {
    const rows = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .whereIn('id', [gid, baseGameId])
      .orderBy('id')
      .forUpdate()
      .select('id', 'data');
    const wishRow = rows.find((r) => r.id === gid);
    if (!wishRow) return null;
    const game = wishRow.data;
    if (game.wish !== true || !Array.isArray(game.expansionOf)) return 'not_wish';
    const baseRow = rows.find((r) => r.id === baseGameId && r.id !== gid);
    if (!baseRow) return 'unknown_base';
    const base = baseRow.data;

    const already = ownsExpansion(base, game);
    if (!already && limits && (base.expansions || []).length + 1 > limits.maxExpansions) {
      return 'quota_expansions';
    }

    let updated = { id: baseRow.id, ...base };
    if (!already) {
      const merged = [...(base.expansions || []), expansionEntryOf(game, newId)];
      // mergeData J()s the patch, which is what keeps the `expansions` ARRAY
      // from being bound as a Postgres array literal (22P02).
      const written = await trx('games').where({ id: baseRow.id, round_id: rid, tenant_id: tenant })
        .update({ data: mergeData({ expansions: merged }) }).returning(['id', 'data']);
      if (!written[0]) return null;
      updated = withId(written[0]);
    }

    await trx('games').where({ id: gid, tenant_id: tenant }).del();
    const photos = await scrubGame(trx, tenant, rid, gid);
    await addActivity(trx, tenant, rid, 'game_expansion_added', {
      gameId: baseRow.id, title: base.title, count: 1,
    }, actorMemberId);

    return { game: updated, image: game.image, photos };
  });
}

// Move games of one round into another round of the same tenant — the whole
// shelf, or just the `gameIds` subset (#402) — merging tags by name (#253).
// See the JSON backend for the contract and the rationale for the quota check
// living here.
//
// Both round rows are locked in ONE statement ordered by id, so two concurrent
// moves between the same pair of rounds in opposite directions serialize
// instead of deadlocking (each would otherwise hold the row the other wants).
// Sequential awaits throughout: one transaction runs on one connection.
async function moveGames(tenant, rid, targetRid, limits, gameIds) {
  return tx(tenant, async (trx) => {
    if (rid === targetRid) return 'same_round';
    const rows = await trx('rounds')
      .whereIn('id', [rid, targetRid])
      .andWhere({ tenant_id: tenant })
      .orderBy('id')
      .forUpdate()
      .select('id', 'name', 'tags');
    const src = rows.find((r) => r.id === rid);
    const target = rows.find((r) => r.id === targetRid);
    if (!src || !target) return null;

    // Filtered in JS rather than with a `whereIn` so the subset (#402) is
    // decided exactly as the JSON backend decides it — including the
    // 'unknown_game' refusal, which is a COUNT comparison and would need a
    // second query otherwise. The full shelf was already being read, and it is
    // capped by the games quota, so this costs nothing extra.
    let moving = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .orderBy('seq')
      .select('id', 'data');
    if (gameIds) {
      const want = new Set(gameIds);
      moving = moving.filter((g) => want.has(g.id));
      if (moving.length !== want.size) return 'unknown_game';
    }
    const targetTags = target.tags || [];

    // Shared with copyGames and with the JSON backend (lib/repo/import-copy.js);
    // the rows carry the game under `data`, which the helper reads directly.
    const { remap, created, mergedTags } =
      mergeTagsInto(src.tags, moving.map((g) => g.data), targetTags, newId);

    if (limits) {
      const [{ count }] = await trx('games').where({ round_id: targetRid, tenant_id: tenant }).count();
      if (Number(count) + moving.length > limits.maxGames) return 'quota_games';
      if (targetTags.length + created.length > limits.maxTags) return 'quota_tags';
    }

    const movedGames = moving.length;
    if (created.length) {
      // `tags` is an ARRAY — J() it (see the header note on the JSONB footgun).
      await trx('rounds')
        .where({ id: targetRid, tenant_id: tenant })
        .update({ tags: J([...targetTags, ...created]) });
    }

    // Reparent one game at a time, in the source's shelf order, taking a FRESH
    // `seq` for each. Reads order by seq, so keeping the old values would
    // interleave the moved games among the target's existing ones by original
    // insertion time — the JSON backend appends them, and the contract suite
    // compares the assembled rounds, so the two must agree.
    const movedIds = new Set();
    for (const g of moving) {
      movedIds.add(g.id);
      // `ownerIds` names members of the SOURCE round and is DROPPED (#971), and so is
      // a `loan` (#1775, the same reason) — see
      // the JSON backend for why it is not remapped like tags. jsonb's `-`
      // operator removes the key, which is what keeps the moved row's shape equal
      // to the JSON backend's `delete` (absent, not `[]`); it is a no-op on a row
      // that never carried one, so the expression is unconditional and the tag
      // remap composes onto it with `||`.
      const patch = {
        round_id: targetRid,
        seq: knex.raw("nextval(pg_get_serial_sequence('games', 'seq'))"),
        data: Array.isArray(g.data.tagIds)
          ? knex.raw("(data - 'ownerIds' - 'loan') || ?::jsonb",
            [J({ tagIds: g.data.tagIds.map((x) => remap.get(x)).filter(Boolean) })])
          : knex.raw("data - 'ownerIds' - 'loan'"),
      };
      await trx('games').where({ id: g.id, tenant_id: tenant }).update(patch);
    }

    // Scrub the moved games out of the SOURCE round's sessions, same rules as
    // deleteGame; the target's sessions are untouched.
    const photos = []; // freed session photos (#1774), as scrubGames collects them
    const sessions = await trx('sessions').where({ round_id: rid, tenant_id: tenant }).select('id', 'data');
    for (const row of sessions) {
      const s = row.data;
      s.gameIds = (s.gameIds || []).filter((x) => !movedIds.has(x));
      if (s.gameIds.length === 0) {
        if (s.photo) photos.push(s.photo);
        await trx('sessions').where({ id: row.id, tenant_id: tenant }).del();
        continue;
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
      await trx('sessions').where({ id: row.id, tenant_id: tenant }).update({ data: J(s) });
    }

    if (movedGames) {
      await addActivity(trx, tenant, rid, 'games_moved_out', {
        count: movedGames, roundId: targetRid, roundName: target.name,
      });
      await addActivity(trx, tenant, targetRid, 'games_moved_in', {
        count: movedGames, roundId: rid, roundName: src.name,
      });
    }

    return { movedGames, mergedTags, createdTags: created.length, photos };
  });
}

// Copy games of one round onto another EXISTING round's shelf (#916). See the
// JSON backend for the contract and for what the copy does and does not carry.
//
// Both round rows are locked in ONE id-ordered statement, for the reason
// moveGames documents: two concurrent transfers between the same pair of rounds
// in opposite directions serialize instead of deadlocking.
//
// Unlike the move there is no `seq` subtlety to get wrong — every copy is a fresh
// INSERT, so it takes a fresh `seq` by construction and lands after the target's
// own games in the source's shelf order, which is what the JSON backend's array
// push does.
async function copyGames(tenant, rid, targetRid, limits, gameIds) {
  return tx(tenant, async (trx) => {
    if (rid === targetRid) return 'same_round';
    const rows = await trx('rounds')
      .whereIn('id', [rid, targetRid])
      .andWhere({ tenant_id: tenant })
      .orderBy('id')
      .forUpdate()
      .select('id', 'name', 'tags');
    const src = rows.find((r) => r.id === rid);
    const target = rows.find((r) => r.id === targetRid);
    if (!src || !target) return null;

    // Filtered in JS rather than with a `whereIn`, for moveGames' reason: the
    // 'unknown_game' refusal is a COUNT comparison and would need a second query.
    let copying = await trx('games')
      .where({ round_id: rid, tenant_id: tenant })
      .orderBy('seq')
      .select('id', 'data');
    if (gameIds) {
      const want = new Set(gameIds);
      copying = copying.filter((g) => want.has(g.id));
      if (copying.length !== want.size) return 'unknown_game';
    }
    const targetTags = target.tags || [];

    const { remap, created, mergedTags } =
      mergeTagsInto(src.tags, copying.map((g) => g.data), targetTags, newId);

    if (limits) {
      const [{ count }] = await trx('games').where({ round_id: targetRid, tenant_id: tenant }).count();
      if (Number(count) + copying.length > limits.maxGames) return 'quota_games';
      if (targetTags.length + created.length > limits.maxTags) return 'quota_tags';
    }

    const copiedGames = copying.length;
    if (created.length) {
      // `tags` is an ARRAY — J() it (see the header note on the JSONB footgun).
      await trx('rounds')
        .where({ id: targetRid, tenant_id: tenant })
        .update({ tags: J([...targetTags, ...created]) });
    }

    // Sequential awaits: one transaction runs on one connection.
    for (const row of copying) {
      const data = copyGame(row.data, newId(), remap, newId);
      const { id: gid, ...rest } = data;
      await trx('games').insert({ id: gid, round_id: targetRid, tenant_id: tenant, data: J(rest) });
    }

    if (copiedGames) {
      await addActivity(trx, tenant, rid, 'games_copied_out', {
        count: copiedGames, roundId: targetRid, roundName: target.name,
      });
      await addActivity(trx, tenant, targetRid, 'games_copied_in', {
        count: copiedGames, roundId: rid, roundName: src.name,
      });
    }

    return { copiedGames, mergedTags, createdTags: created.length };
  });
}

async function isImageReferenced(tenant, image) {
  const row = await qt(tenant, (trx) =>
    trx('games').whereRaw("data->>'image' = ?", [image]).andWhere({ tenant_id: tenant }).first(knex.raw('1')));
  return !!row;
}

/* --------------------------------- Sessions -------------------------------- */

// `filters` ({ tagIds, excludeTagIds, count }) is the draw-flow's remembered
// session-start preset (#252), written onto the round in the SAME transaction
// as the session insert. Direct-pick sessions pass nothing, so they never read
// or overwrite the preset.
async function createSession(tenant, rid, session, filters) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!round) return null;
    const sid = newId();
    await trx('sessions').insert({ id: sid, round_id: rid, tenant_id: tenant, data: J(session) });
    if (filters) {
      await trx('rounds')
        .where({ id: rid, tenant_id: tenant })
        .update({ last_session_filters: J(filters) });
    }
    return { id: sid, ...session };
  });
}

// One batch of an imported play history (#1665) in one transaction — see the
// JSON backend for the contract. The round row is locked FOR UPDATE so two
// imports of the same export serialize, which is what makes the importRef check
// below atomic with the insert. Members and games carry ids minted by
// lib/session-import.js (the sessions refer to them), sessions get theirs here.
async function importSessions(tenant, rid, batch, actorMemberId, limits) {
  return tx(tenant, async (trx) => {
    const round = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('id');
    if (!round) return null;
    // The stored refs only, never the blobs: an import is checked against every
    // session the round holds, and the round may hold thousands. The typeof
    // guard keeps an absent key (every non-imported session) out of the set.
    const rows = await trx('sessions')
      .where({ round_id: rid, tenant_id: tenant })
      .whereRaw("jsonb_typeof(data->'importRef') = 'object'")
      .select(trx.raw("data->'importRef'->>'source' AS source"), trx.raw("data->'importRef'->>'id' AS ref"));
    const key = (source, ref) => `${source}\u0000${ref}`;
    const seen = new Set(rows.map((r) => key(r.source, r.ref)));
    const fresh = [];
    let skipped = 0;
    for (const session of batch.sessions) {
      const k = key(session.importRef.source, session.importRef.id);
      if (seen.has(k)) { skipped += 1; continue; }
      seen.add(k);
      fresh.push({ id: newId(), ...session });
    }
    if (!fresh.length) return { sessions: [], skipped, members: [], games: [] };
    // Only what a surviving session names — see the JSON backend.
    const { members, games } = importReferenced(batch, fresh);
    if (limits) {
      const [{ n: haveMembers }] = await trx('members').where({ round_id: rid, tenant_id: tenant }).count('* as n');
      if (Number(haveMembers) + members.length > limits.maxMembers) return 'quota_members';
      const [{ n: haveGames }] = await trx('games').where({ round_id: rid, tenant_id: tenant }).count('* as n');
      if (Number(haveGames) + games.length > limits.maxGames) return 'quota_games';
    }
    // One INSERT per table, in candidate order, so `seq` follows the batch —
    // the tiebreak readers fall back on for two plays stamped alike.
    if (members.length) {
      await trx('members').insert(members.map((m) => ({
        id: m.id, round_id: rid, tenant_id: tenant, data: J({ name: m.name }),
      })));
      for (const m of members) {
        await addActivity(trx, tenant, rid, 'member_added', { name: m.name }, actorMemberId);
      }
    }
    if (games.length) {
      await trx('games').insert(games.map(({ id: gid, ...data }) => ({
        id: gid, round_id: rid, tenant_id: tenant, data: J(data),
      })));
      const shelved = games.filter((g) => !g.retired).length;
      if (shelved) await addActivity(trx, tenant, rid, 'games_imported', { count: shelved }, actorMemberId);
    }
    await trx('sessions').insert(fresh.map(({ id: sid, ...data }) => ({
      id: sid, round_id: rid, tenant_id: tenant, data: J(data),
    })));
    return { sessions: fresh, skipped, members, games };
  });
}

// Load a session row FOR UPDATE, apply `mutate` (the same closures the JSON
// backend uses) and write it back — one atomic read-modify-write per row.
async function withSession(tenant, rid, sid, mutate, events) {
  return tx(tenant, async (trx) => {
    const row = await trx('sessions').where({ id: sid, round_id: rid, tenant_id: tenant }).forUpdate().first('data');
    if (!row) return null;
    const data = row.data;
    mutate(data);
    // Inside the FOR UPDATE transaction, so the log entry and the change it
    // records commit together or not at all (#209).
    // `events` may be a function (see the JSON twin, #1891).
    const entries = typeof events === 'function' ? events() : events;
    if (entries) pushSessionEvents(data, entries);
    await trx('sessions').where({ id: sid, tenant_id: tenant }).update({ data: J(data) });
    return { id: sid, ...data };
  });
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

// Write ONE person's column of a per-device session (#209). See the JSON twin
// for the reasoning; the atomicity it relies on is this backend's `FOR UPDATE`
// in withSession, which serializes two simultaneous submissions instead of
// letting the later one clobber the earlier one's column.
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

// Close a per-device session's voting (#209), keeping the collected votes.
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

// Take one person out of a session (#1538). The rules live in
// lib/session-remove-person.js, shared with the JSON twin; `roundMemberIds` only
// matters for a legacy session without `memberIds`.
async function removeSessionPerson(tenant, rid, sid, personId, roundMemberIds, events) {
  return withSession(tenant, rid, sid, (s) => {
    removePersonFromSession(s, personId, roundMemberIds);
  }, events);
}

// Put a removed person back (#1655) — the inverse of the above, rules in the
// same file and shared with the JSON twin.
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

// Persist the multi-table proposals, FIRST WRITER WINS (#796). See the JSON twin
// for the reasoning; the atomicity it relies on is this backend's `FOR UPDATE` in
// withSession, which serializes two simultaneous first opens of the builder
// instead of letting the later one replace what the earlier reader is looking at.
async function setSessionTableProposals(tenant, rid, sid, proposals) {
  return withSession(tenant, rid, sid, (s) => {
    if (!Array.isArray(s.tableProposals)) s.tableProposals = proposals;
  });
}

// Link a split parent to its children (#796), first writer wins. The log entry is
// pushed inside the closure so only the claiming writer records it — see the JSON
// twin.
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

// See the JSON backend: null for an unknown session, else { images } with its
// photo path. `.returning('data')` hands the row back from the DELETE itself,
// so the path is collected in the same statement that removes the only place
// it was stored.
async function deleteSession(tenant, rid, sid) {
  const rows = await qt(tenant, (trx) => trx('sessions')
    .where({ id: sid, round_id: rid, tenant_id: tenant }).del().returning('data'));
  if (!rows.length) return null;
  const photo = rows[0].data && rows[0].data.photo;
  return { images: photo ? [photo] : [] };
}

// See the JSON backend for the contract. Under the row lock, so the `finished`
// check and the write cannot be split by a concurrent un-finish.
async function setSessionPhoto(tenant, rid, sid, photo) {
  return tx(tenant, async (trx) => {
    const row = await trx('sessions').where({ id: sid, round_id: rid, tenant_id: tenant }).forUpdate().first('data');
    if (!row) return null;
    const data = row.data;
    if (photo && data.finished !== true) return 'not_played';
    const previous = data.photo || null;
    if (photo) data.photo = photo;
    else delete data.photo;
    await trx('sessions').where({ id: sid, tenant_id: tenant }).update({ data: J(data) });
    return { session: { id: sid, ...data }, previous };
  });
}

async function countSessionPhotos(tenant) {
  const row = await qt(tenant, (trx) => trx('sessions')
    .where({ tenant_id: tenant }).whereRaw("data->>'photo' IS NOT NULL").count({ n: '*' }).first());
  return Number(row.n);
}

/* -------------------------------- Activities ------------------------------- */

// The round's activity feed (insertion order, like the JSON model's array).
// Returns null when the round is missing — the feed is not part of getRound.
async function listActivities(tenant, rid) {
  // One round trip: round-existence probe + the feed (READ_SQL rationale above).
  const { rows } = await knex.raw(READ_SQL.activities, [tenant, rid, rid]);
  if (!rows[0].round) return null;
  return rows[0].acts.map(withId);
}

async function deleteActivity(tenant, rid, aid) {
  const n = await qt(tenant, (trx) => trx('activities').where({ id: aid, round_id: rid, tenant_id: tenant }).del());
  return n > 0;
}

/* -------------------------------- Background -------------------------------- */

// The retired per-round design (see the JSON backend's setBackground for why it
// outlives its route, #1202).
async function setBackground(tenant, rid, bg) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('background');
    if (!row) return null;
    const previous = row.background ?? null;
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ background: J(bg) });
    return { previous };
  });
}

// Switch the round's draw boost (#1777) on or off — the JSON backend's
// setDrawBoost contract: { drawBoost } back, or null when the round is missing
// or belongs to another tenant. A plain boolean column, so no J().
async function setDrawBoost(tenant, rid, on) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!row) return null;
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ draw_boost: on });
    return { drawBoost: on };
  });
}

// „Spieldauer aus euren Sessions" (#1876) — setDrawBoost's shape exactly, over
// the nullable `measured_playtime` column.
async function setMeasuredPlaytime(tenant, rid, on) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!row) return null;
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ measured_playtime: on });
    return { measuredPlaytime: on };
  });
}

// Store the round's group challenge and its history (#1779) — the JSON
// backend's setChallenge contract. Two jsonb columns, so J(); a null challenge
// and an empty history are stored as NULL, which assemble() reads as absent.
async function setChallenge(tenant, rid, { challenge, history }) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!row) return null;
    const list = history && history.length ? history : null;
    await trx('rounds').where({ id: rid, tenant_id: tenant })
      .update({ challenge: challenge ? J(challenge) : null, challenge_history: list ? J(list) : null });
    return { challenge: challenge || null, challengeHistory: list || [] };
  });
}

// Set the round's colour marker (#1187) — the sibling of setBackground, and the
// contract the JSON backend's setMarker matches: the stored index back, or null
// when the round is missing or belongs to another tenant. `marker` is a plain
// smallint column, so no J() — that wrapper exists for the JSONB footgun and
// would store the literal string "3" here.
async function setMarker(tenant, rid, index) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');
    if (!row) return null;
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ marker: index });
    return { marker: index };
  });
}

/* ----------------------------------- Tags ----------------------------------- */

// Create a round-level tag (#238), reusing an existing one whose name matches
// (the route trims; compared case-insensitively). Returns the tag, or null if
// the round is gone. FOR UPDATE serializes concurrent creates so two same-name
// tags can't race past the dedupe. `tags` is an ARRAY — J() it (see header).
async function addTag(tenant, rid, name, icon) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('tags');
    if (!row) return null;
    const tags = row.tags || [];
    const existing = tags.find((tg) => tg.name.toLowerCase() === name.toLowerCase());
    // A duplicate name reuses the existing tag and deliberately does NOT adopt
    // the passed icon: creating a tag must never silently restyle one the round
    // already has (#255).
    if (existing) return existing;
    const tag = { id: newId(), name };
    // `icon` stays absent when unset — absent-key parity with the JSON backend.
    if (icon) tag.icon = icon;
    tags.push(tag);
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ tags: J(tags) });
    return tag;
  });
}

// Patch a tag's name and/or icon (#255 icon, #1004 rename). See the JSON backend
// for the contract and for why the name DEDUPE lives in the mutator rather than
// in the route — this is the backend that makes it load-bearing: FOR UPDATE
// serializes concurrent writes to the tags array, so a check outside the
// transaction would let two renames both pass and produce two tags with one
// name, a state addTag can never reach.
async function updateTag(tenant, rid, tagId, patch) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('tags');
    if (!row) return null;
    const tags = row.tags || [];
    const tag = tags.find((tg) => tg.id === tagId);
    if (!tag) return null;
    const p = patch || {};
    if (p.name !== undefined) {
      const name = String(p.name).trim();
      const clash = tags.some(
        (tg) => tg.id !== tagId && tg.name.toLowerCase() === name.toLowerCase());
      if (clash) return 'name_taken';
      tag.name = name;
    }
    if (p.icon !== undefined) {
      if (p.icon) tag.icon = p.icon;
      else delete tag.icon;
    }
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ tags: J(tags) });
    return tag;
  });
}

// Put a round's tags in a hand-chosen order (#1159). See the JSON backend for
// the contract and for why the permutation must be EXACT. This is the backend
// that makes the FOR UPDATE load-bearing: the whole array is rewritten, so a
// read outside the transaction would let a reorder clobber a create or a delete
// that landed in between — the array would simply be written back without it.
// `tags` is an ARRAY — J() it (see the JSONB footgun in the header).
async function reorderTags(tenant, rid, tagIds) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('tags');
    if (!row) return null;
    const tags = row.tags || [];
    const ids = Array.isArray(tagIds) ? tagIds.map(String) : [];
    if (ids.length !== tags.length) return 'tags_changed';
    const byId = new Map(tags.map((tg) => [tg.id, tg]));
    const next = [];
    for (const tagId of ids) {
      const tag = byId.get(tagId);
      // A repeated id reads as unknown — the first occurrence consumed it.
      if (!tag) return 'tags_changed';
      byId.delete(tagId);
      next.push(tag);
    }
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ tags: J(next) });
    return next;
  });
}

// Dismiss a recommendation (#782) — see the JSON backend for why this is a list
// on the round and never a `games` row. FOR UPDATE serializes concurrent writes
// to the array, exactly like addTag/deleteTag, so a double-tap cannot race two
// entries for the same id past the dedupe. `dismissed_recommendations` is an
// ARRAY — J() it (see the JSONB footgun in the header).
async function dismissRecommendation(tenant, rid, { externalId, title }, limit = Infinity) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate()
      .first('dismissed_recommendations as dismissedRecommendations');
    if (!row) return null;
    const list = row.dismissedRecommendations || [];
    const id = String(externalId);
    // The stored entry wins: a repeat must not restamp `at`, which is the moment
    // the round actually decided.
    const existing = list.find((d) => d.externalId === id);
    if (existing) return existing;
    // Inside the FOR UPDATE, so the count and the append cannot be raced apart —
    // see the JSON backend for why the cap does not live in the route.
    if (list.length >= limit) return 'quota';
    const entry = { externalId: id, title: String(title || ''), at: new Date().toISOString() };
    list.push(entry);
    await trx('rounds').where({ id: rid, tenant_id: tenant })
      .update({ dismissed_recommendations: J(list) });
    return entry;
  });
}

// Restore one dismissed title. Returns true/false (found) — a missing round
// reads like a missing entry, matching the JSON backend and deleteTag.
async function undismissRecommendation(tenant, rid, externalId) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate()
      .first('dismissed_recommendations as dismissedRecommendations');
    if (!row) return false;
    const list = row.dismissedRecommendations || [];
    const idx = list.findIndex((d) => d.externalId === String(externalId));
    if (idx === -1) return false;
    list.splice(idx, 1);
    await trx('rounds').where({ id: rid, tenant_id: tenant })
      .update({ dismissed_recommendations: J(list) });
    return true;
  });
}

// Delete a round tag and silently unassign it from every game that had it.
// Returns true/false (found) — a missing round reads like a missing tag.
async function deleteTag(tenant, rid, tagId) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate().first('tags');
    if (!row) return false;
    const tags = row.tags || [];
    const idx = tags.findIndex((tg) => tg.id === tagId);
    if (idx === -1) return false;
    tags.splice(idx, 1);
    await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ tags: J(tags) });
    const games = await trx('games').where({ round_id: rid, tenant_id: tenant }).select('id', 'data');
    for (const g of games) {
      if (Array.isArray(g.data.tagIds) && g.data.tagIds.includes(tagId)) {
        const tagIds = g.data.tagIds.filter((x) => x !== tagId);
        await trx('games').where({ id: g.id, tenant_id: tenant }).update({ data: mergeData({ tagIds }) });
      }
    }
    return true;
  });
}

/* ------------------------------ Saved filters ------------------------------ */

// A round's named session filters (#1328). See the JSON backend for the
// contract. This is the backend that makes the shared rules' placement
// load-bearing: FOR UPDATE serializes writes to the array, so the uniqueness,
// the cap and the permutation are checked against the list that is then
// written — two concurrent saves cannot both pass the cap. `saved_filters` is
// an ARRAY — J() it (see the JSONB footgun in the header). NULL until the first
// save, so assemble() emits the key only once written (absent-key parity).
async function withSavedFilters(tenant, rid, op) {
  return tx(tenant, async (trx) => {
    const row = await trx('rounds').where({ id: rid, tenant_id: tenant }).forUpdate()
      .first('saved_filters as savedFilters');
    if (!row) return { missing: true };
    const out = op(row.savedFilters);
    if (out && typeof out === 'object') {
      await trx('rounds').where({ id: rid, tenant_id: tenant }).update({ saved_filters: J(out.list) });
    }
    return { out };
  });
}

async function createSavedFilter(tenant, rid, filter, limit = Infinity) {
  const r = await withSavedFilters(tenant, rid, (list) => insertSavedFilter(list, filter, limit, newId));
  if (r.missing) return null;
  return typeof r.out === 'string' ? r.out : r.out.entry;
}

async function updateSavedFilter(tenant, rid, fid, patch) {
  const r = await withSavedFilters(tenant, rid, (list) => renameSavedFilter(list, fid, (patch || {}).name));
  if (r.missing || !r.out) return null;
  return typeof r.out === 'string' ? r.out : r.out.entry;
}

async function reorderSavedFilters(tenant, rid, ids) {
  const r = await withSavedFilters(tenant, rid, (list) => permuteSavedFilters(list, ids));
  if (r.missing) return null;
  return typeof r.out === 'string' ? r.out : r.out.list;
}

async function deleteSavedFilter(tenant, rid, fid) {
  const r = await withSavedFilters(tenant, rid, (list) => removeSavedFilter(list, fid));
  return !r.missing && !!r.out;
}

/* ------------------------------- Round chat --------------------------------- */
/*
 * One message thread per round (#1781) — see the JSON backend for the contract
 * and migration 20261112120000_round_messages.js for the storage. `round_messages`
 * is tenant-scoped under FORCE RLS like `activities`, so every statement runs in
 * tx(tenant); `round_message_reads` is global and keyed by account, like
 * `price_watches`, so it takes plain knex. `seq` is a bigserial, which pg hands
 * back as a STRING — every read funnels it through Number() so the two backends
 * agree under strict comparison (the count() gotcha, postgres-backend.md).
 */

const messageRow = (r) => {
  const out = {
    id: r.id, seq: Number(r.seq), authorUserId: r.author_user_id,
    text: r.data.text, createdAt: r.data.createdAt,
  };
  if (r.data.editedAt) out.editedAt = r.data.editedAt;
  // #1782: absent on a round-level message, matching the JSON backend.
  if (r.session_id) out.sessionId = r.session_id;
  return out;
};
const MSG_COLS = ['id', 'seq', 'author_user_id', 'data', 'session_id'];

const sessionInRound = (trx, tenant, rid, sid) =>
  trx('sessions').where({ id: sid, round_id: rid, tenant_id: tenant }).first('id');

const roundExists = (trx, tenant, rid) =>
  trx('rounds').where({ id: rid, tenant_id: tenant }).first('id');

// Without `sessionId` the whole round's conversation, session comments
// included — see the JSON backend (#1782).
async function listRoundMessages(tenant, rid, { before = null, limit = 50, sessionId = null } = {}) {
  return tx(tenant, async (trx) => {
    if (!(await roundExists(trx, tenant, rid))) return null;
    if (sessionId != null && !(await sessionInRound(trx, tenant, rid, sessionId))) return null;
    const q = trx('round_messages').where({ round_id: rid, tenant_id: tenant });
    if (sessionId != null) q.andWhere({ session_id: sessionId });
    if (before != null) q.andWhere('seq', '<', before);
    // One past the page, newest first, so `hasMore` needs no second count.
    const rows = await q.orderBy('seq', 'desc').limit(limit + 1).select(MSG_COLS);
    const hasMore = rows.length > limit;
    return { messages: rows.slice(0, limit).reverse().map(messageRow), hasMore };
  });
}

async function createRoundMessage(tenant, rid, { authorUserId, text, at, sessionId = null }) {
  return tx(tenant, async (trx) => {
    if (!(await roundExists(trx, tenant, rid))) return null;
    // The FK would refuse a session of ANOTHER round only if it did not exist
    // at all; this check is what keeps a comment inside its own round.
    if (sessionId != null && !(await sessionInRound(trx, tenant, rid, sessionId))) return null;
    const [row] = await trx('round_messages')
      .insert({
        id: newId(), round_id: rid, tenant_id: tenant, author_user_id: authorUserId,
        session_id: sessionId, data: J({ text, createdAt: at }),
      })
      .returning(MSG_COLS);
    return messageRow(row);
  });
}

async function getRoundMessage(tenant, rid, mid) {
  const row = await qt(tenant, (trx) =>
    trx('round_messages').where({ id: mid, round_id: rid, tenant_id: tenant }).first(MSG_COLS));
  return row ? messageRow(row) : null;
}

async function updateRoundMessage(tenant, rid, mid, { text, editedAt }) {
  const rows = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ id: mid, round_id: rid, tenant_id: tenant })
      .update({ data: mergeData({ text, editedAt }) })
      .returning(MSG_COLS));
  return rows.length ? messageRow(rows[0]) : null;
}

async function deleteRoundMessage(tenant, rid, mid) {
  const rows = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ id: mid, round_id: rid, tenant_id: tenant })
      .del()
      .returning(MSG_COLS));
  return rows.length ? messageRow(rows[0]) : null;
}

async function countRoundMessages(tenant, authorUserId = null) {
  const row = await qt(tenant, (trx) => {
    const q = trx('round_messages').where({ tenant_id: tenant });
    if (authorUserId != null) q.andWhere({ author_user_id: authorUserId });
    return q.count('* as n').first();
  });
  return Number(row.n);
}

async function deleteRoundMessagesByAuthor(tenant, rid, authorUserId) {
  return qt(tenant, (trx) => trx('round_messages')
    .where({ tenant_id: tenant, round_id: rid, author_user_id: authorUserId }).del());
}

async function roundMessageHeads(tenant, roundIds, exceptUserId) {
  if (!roundIds.length) return {};
  const rows = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ tenant_id: tenant })
      .whereIn('round_id', roundIds)
      .andWhereNot({ author_user_id: exceptUserId })
      .groupBy('round_id')
      .select('round_id', knex.raw('max(seq) as head')));
  const heads = {};
  for (const r of rows) heads[r.round_id] = Number(r.head);
  return heads;
}

// Forward-only upsert: GREATEST keeps a stale tab from un-reading a thread.
async function markRoundMessagesRead(userId, rid, seq) {
  const [row] = await knex.raw(`
INSERT INTO round_message_reads (user_id, round_id, last_seq) VALUES (?, ?, ?)
ON CONFLICT (user_id, round_id)
DO UPDATE SET last_seq = GREATEST(round_message_reads.last_seq, EXCLUDED.last_seq)
RETURNING last_seq`, [userId, rid, seq]).then((r) => r.rows);
  return Number(row.last_seq);
}

async function getRoundMessageReads(userId) {
  const rows = await knex('round_message_reads').where({ user_id: userId }).select('round_id', 'last_seq');
  const out = {};
  for (const r of rows) out[r.round_id] = Number(r.last_seq);
  return out;
}

// See the JSON backend (#1784): roundMessageHeads' filter, counted.
async function countUnreadRoundMessages(tenant, rid, userId, afterSeq) {
  const [row] = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ tenant_id: tenant, round_id: rid })
      .andWhereNot({ author_user_id: userId })
      .andWhere('seq', '>', afterSeq)
      .count({ n: '*' }));
  return Number(row.n);
}

// See the JSON backend (#1782).
async function countSessionMessages(tenant, rid) {
  const rows = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ tenant_id: tenant, round_id: rid })
      .whereNotNull('session_id')
      .groupBy('session_id')
      .select('session_id', knex.raw('count(*) as n')));
  const out = {};
  for (const r of rows) out[r.session_id] = Number(r.n);
  return out;
}

// See the JSON backend (#1782). `IS DISTINCT FROM`, not `<>`: a round-level
// message has a NULL session_id, and `NULL <> 'sid'` is never true — the plain
// comparison would skip exactly the messages this exists to find.
async function firstUnreadOutsideSession(tenant, rid, userId, afterSeq, sessionId) {
  const row = await qt(tenant, (trx) =>
    trx('round_messages')
      .where({ tenant_id: tenant, round_id: rid })
      .andWhereNot({ author_user_id: userId })
      .andWhere('seq', '>', afterSeq)
      .andWhereRaw('session_id IS DISTINCT FROM ?', [sessionId])
      .min({ first: 'seq' })
      .first());
  return row && row.first != null ? Number(row.first) : null;
}

// Cross-tenant READ under the admin escape; never a write (admin-cross-tenant-escape.md).
async function findRoundMessage(mid) {
  const row = await atx((trx) =>
    trx('round_messages')
      .leftJoin('rounds', 'rounds.id', 'round_messages.round_id')
      .where('round_messages.id', mid)
      .first(
        'round_messages.id', 'round_messages.seq', 'round_messages.author_user_id',
        'round_messages.data', 'round_messages.session_id',
        'round_messages.tenant_id', 'round_messages.round_id',
        'rounds.name as round_name',
      ));
  if (!row) return null;
  return { ...messageRow(row), tenantId: row.tenant_id, roundId: row.round_id, roundName: row.round_name || null };
}

// The tenant is resolved under atx(), the DELETE runs under that tenant — a
// DELETE inside atx() matches zero rows while the route would report success.
async function removeRoundMessage(mid) {
  const found = await findRoundMessage(mid);
  if (!found) return null;
  const gone = await deleteRoundMessage(found.tenantId, found.roundId, mid);
  return gone ? found : null;
}

module.exports = {
  // Direct messages (#1783) — global, keyed by an account pair.
  ...directMessages.api,
  // Web push (#1785) — global, keyed by account.
  ...pushStore.api,
  // OAuth for the MCP server (#1898) — global, keyed by account.
  ...oauthStore.api,
  ...mcpUsage.api,
  READ_SQL, // for the plain-role RLS ordering probe in test/repo.postgres.test.js
  init,
  end,
  instanceMetrics,
  publicGameAggregates,
  publicPlayHistory,
  ping,
  listRounds,
  listRoundSummaries,
  getRoundSummary,
  getRound,
  getRoundMeta,
  getSession,
  getGame,
  findGamesByBggId,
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
