'use strict';

/* The session draw's game pool: which of a round's games a random draw may pick
   from, plus the shuffle that picks them.

   Extracted from lib/routes/sessions.js (#486) so the "is this game active"
   filter has ONE named home that can be unit-tested directly instead of only
   through an HTTP round-trip — see .claude/rules/active-games-filter-sites.md,
   which exists because that filter is duplicated across ~10 sites and the
   server-side ones fail silently. */

/* The two predicates the setup screen's live preview applies to the same games
   come from public/js/draw-pool.js (#634) — a backend file requiring out of
   public/js/ is the deliberate shape for a rule both sides must apply
   identically (.claude/rules/shared-constants-across-the-stack.md). Only the
   TAG clauses below stay here: the server resolves tags to explicit
   include/exclude id lists, while the client holds a tri-state chip map, so the
   two express the same filter over different inputs and sharing them would mean
   inventing a third representation for nobody's benefit. `isActiveGame` is
   re-exported so lib/routes/sessions.js's direct-pick guard keeps its one
   import. */
const {
  isActiveGame, isBroughtGame, fitsPlayerCount, fitsMetadataFilters, fitsRecommendedCount, ownedByParty,
} = require('../public/js/draw-pool');
// The multi-table pool predicate (#796). Its home is table-split.js rather than
// draw-pool.js — see the pointer comment beside `fitsPlayerCount` there — and it
// takes `fitsPlayerCount` as an argument because a public/js file cannot require
// a sibling in the browser.
const { fitsSomeTable, DEFAULT_MIN_TABLE_SEATS } = require('../public/js/table-split');
// A game's measured playing time (#1876): the index `fitsMetadataFilters` needs,
// built from THIS round (its setting and its sessions) on every draw — the same
// median the Spielepass shows, and `null` when the round has the setting off.
const { roundPlaytimeIndex } = require('../public/js/session-duration');
// The seat count a stored session was played at (#1877), to bucket the medians.
const { sessionSeatCount } = require('../public/js/session-people');
// The lent-box clause (#1775), shared with the setup screen's preview for the
// same reason as the predicates above.
const { fitsLoanFilter } = require('../public/js/game-loan');

// The games a draw may pick from.
//
// `playerCount` is the number of SEATS at the table — the caller computes it
// (members + guests, a team sharing one hand counting once, #575/#1610) and
// passes it in, because the same arithmetic is mirrored in the client's live
// preview and the two must agree (.claude/rules/session-teams.md §2). Deriving it from
// `round.members` here would silently drop guests.
//
// `tagIds`/`excludeTagIds` are null when unfiltered, already resolved against
// the round's own tags by the caller. Included tags combine per `tagMode`
// (#726): 'all' — the default — requires every one, 'any' at least one.
// Excluded tags reject a game carrying any of them in BOTH modes (#238,
// tri-state #241) — the mode widens what qualifies, it never softens a
// rejection.
//
// Anything other than the exact string 'any' reads as 'all', so an absent or
// malformed mode can only ever produce the pre-#726 pool.
//
// `metadata` (#725) is the filter set over BGG's imported fields, already
// normalized by the caller through `normalizeMetadataFilters`. Absent — every
// draw before #725 and every unfiltered one after it — the predicate is a no-op,
// which is what keeps the default pool byte-identical.
//
// `multiTable` (#796) swaps ONLY the range clause, for the same reason: with the
// flag off the pool must stay byte-identical to what it has always been, so the
// relaxation is a different predicate rather than a different `playerCount`.
// `minTableSeats` (#1730) is the smallest table that predicate may assume; it
// means nothing without the flag.
//
// `memberIds` (#971) are the seats whose SHELF is at the table — the ids the
// caller already resolved, not a headcount — and they drive the owner clause: a
// game whose recorded owners are all absent cannot be put on the table. It is a
// separate parameter from `playerCount` rather than derived from it because the
// two answer different questions and are computed differently: `playerCount`
// counts parties (guests in, teams flattened), while ownership is about seats
// only. Absent — a caller that predates this — the clause is a no-op, which is
// what keeps every existing pool byte-identical.
//
// Since #1002 that is the seats MINUS anyone who came without their games, and
// the caller must reduce the list with `shelfParty` rather than by hand: the
// setup screen's live preview applies the identical reduction, so a caller
// passing the raw seat list here would make the preview promise a pool this
// function then narrows (.claude/rules/shared-constants-across-the-stack.md).
// An EMPTY list is a real value meaning "no box in the cupboard is here" — the
// clause below tests `!memberIds`, and `[]` is truthy, so it still applies.
//
// `broughtIds` (#1681) is the Set of guest games the session's guests brought.
// Those join the pool through `isBroughtGame` and take only the TABLE clauses —
// range and metadata — never the tag or owner ones: a box a visitor carried in
// has no tags of this round, and its owner is sitting at the table. Absent (an
// empty Set), the pool is byte-identical to what it always was.
//
// `includeLent` (#1775): a box lent out of the house is NOT drawn unless the
// session asked for lent games too. Only a literal `true` opts in. A brought
// guest game is never lent — it is not this round's box — so the clause sits on
// the shelf half only.
function drawPool(round, { tagIds = null, excludeTagIds = null, tagMode = 'all', metadata = null, playerCount, multiTable = false, minTableSeats = DEFAULT_MIN_TABLE_SEATS, memberIds = null, broughtIds = new Set(), includeLent = false } = {}) {
  const carries = (g, x) => (g.tagIds || []).includes(x);
  // Tonight's table size picks each game's median at exactly that many seats
  // (#1877), as the setup preview does. Not under `multiTable`: the tables do
  // not exist yet, so there is no one size to ask about — the overall median
  // applies, the same reason the recommendation clause is skipped there.
  const playtimes = roundPlaytimeIndex(round, {
    seats: multiTable ? undefined : playerCount, seatCount: sessionSeatCount,
  });
  const included = (g) =>
    !tagIds || (tagMode === 'any' ? tagIds.some((x) => carries(g, x)) : tagIds.every((x) => carries(g, x)));
  // The clauses about THIS TABLE, shared by shelf and brought games alike.
  const fitsTable = (g) =>
    (multiTable ? fitsSomeTable(g, playerCount, fitsPlayerCount, minTableSeats) : fitsPlayerCount(g, playerCount)) &&
    (!metadata || fitsMetadataFilters(g, metadata, playtimes)) &&
    // BGG's suggested-players poll (#1005). A separate predicate because it
    // needs the party count, and SKIPPED under `multiTable` on purpose: the
    // toggle asks "does the community endorse this box at this table size",
    // and a session split across several tables has no one table size — the
    // relaxed pool is built for tables (of the session's minimum, #1730) that do
    // not exist yet.
    // Applying the party count there would answer a question nobody asked.
    (!metadata || multiTable || fitsRecommendedCount(g, playerCount, metadata.onlyRecommended));
  return round.games.filter(
    (g) => (isBroughtGame(g, broughtIds) && fitsTable(g)) || (
      isActiveGame(g) &&
      included(g) &&
      (!excludeTagIds || !excludeTagIds.some((x) => carries(g, x))) &&
      fitsTable(g) &&
      (!memberIds || ownedByParty(g, memberIds)) &&
      fitsLoanFilter(g, includeLent))
  );
}

// Fisher-Yates, in place — callers pass a copy when they need the original.
// `rng` is injectable (#1777) so a seeded spec can pin the exact order; the
// default is the same Math.random every caller has always drawn with.
function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

module.exports = { drawPool, isActiveGame, shuffle };
