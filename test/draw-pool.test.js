'use strict';

/* The shared draw-pool predicates (#634) and — the point of the whole exercise —
   that the session-setup screen's live preview really applies them.

   `test/draw.test.js` covers the server's side of this. The cross-boundary
   PARITY check — that the setup screen's live preview really applies these same
   predicates — lives in test/draw-pool-preview.test.js since #1005: it boots the
   jsdom harness and renders a view, where everything here calls a pure function
   directly, and the two halves are never edited for each other's reason. */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  isActiveGame,
  fitsPlayerCount,
  requiredExpansions,
  expansionAddedCounts,
  fitsMetadataFilters: fitsMetadataFiltersWith,
  metadataFilterOptions: metadataFilterOptionsWith,
  hasMetadataFilterOptions,
  normalizeMetadataFilters,
  countMetadataFilters,
  fitsRecommendedCount,
  WEIGHT_CHOICES,
} = require('../public/js/draw-pool');
const { drawPool } = require('../lib/draw');

// Every spec here is about a round with „Spieldauer aus euren Sessions" OFF —
// the explicit `null` index (#1876). The measured half lives in
// test/measured-playtime.test.js; the readers THROW without the argument.
const fitsMetadataFilters = (g, f, playtimes = null) => fitsMetadataFiltersWith(g, f, playtimes);
const metadataFilterOptions = (games, playtimes = null) => metadataFilterOptionsWith(games, playtimes);

// The canonical "nothing is filtered" shape, minted the way the app mints it.
const NO_FILTERS = normalizeMetadataFilters(null, {});
// Everything on offer, for the normalizer cases that are about the VALUE rather
// than about a shelf that cannot offer it.
const ALL_OPTIONS = {
  playtimeMax: true,
  playtimeMin: true,
  weight: true,
  age: true,
  categories: ['Economic', 'Party Game'],
  mechanics: ['Deck Building', 'Dice Rolling'],
};

test('isActiveGame is false for either archive and true for a plain game', () => {
  assert.equal(isActiveGame({}), true);
  assert.equal(isActiveGame({ retired: true }), false);
  assert.equal(isActiveGame({ completed: true }), false);
  // Exclusivity is enforced in the repo, but the predicate must not depend on it.
  assert.equal(isActiveGame({ retired: true, completed: true }), false);
});

test('fitsPlayerCount admits exactly the declared range, bounds included', () => {
  const duo = { minPlayers: 2, maxPlayers: 2 };
  assert.equal(fitsPlayerCount(duo, 1), false);
  assert.equal(fitsPlayerCount(duo, 2), true, 'both bounds are inclusive');
  assert.equal(fitsPlayerCount(duo, 3), false);
});

test('an absent bound means "any table size" — not zero and not infinity', () => {
  // The typeof guards are what make this true; defaulting a missing min to 0
  // would read the same here but not for a game with no range at all, below.
  assert.equal(fitsPlayerCount({ minPlayers: 4 }, 99), true, 'no maximum');
  assert.equal(fitsPlayerCount({ maxPlayers: 4 }, 1), true, 'no minimum');
  for (const n of [1, 4, 99]) {
    assert.equal(fitsPlayerCount({}, n), true, `a game with no range fits ${n}`);
  }
});

/* ---- owned expansions widen the range (#653) --------------------------------
   The union of the base box and every owned expansion, never their hull. The
   two traps are asserted directly below because both produce a plausible pool
   rather than an error — see .claude/rules/expansions-widen-by-union.md. */

test('an owned expansion makes its game drawable at the counts it admits', () => {
  const catan = {
    minPlayers: 3,
    maxPlayers: 4,
    expansions: [{ title: '5–6 Spieler', minPlayers: 5, maxPlayers: 6 }],
  };
  assert.equal(fitsPlayerCount(catan, 4), true, 'the base box still fits');
  assert.equal(fitsPlayerCount(catan, 5), true, 'the expansion admits five');
  assert.equal(fitsPlayerCount(catan, 6), true);
  assert.equal(fitsPlayerCount(catan, 7), false, 'nothing owned admits seven');
  assert.equal(fitsPlayerCount(catan, 2), false, 'and the base minimum still binds');
});

test('the widening is a UNION, not a hull — a solo expansion does not admit two', () => {
  // The case that separates the two implementations: hulling 3–4 with 1–1 gives
  // 1–4, which admits a table of 2 that no box in the cupboard supports.
  const game = {
    minPlayers: 3,
    maxPlayers: 4,
    expansions: [{ title: 'Solo', minPlayers: 1, maxPlayers: 1 }],
  };
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((n) => fitsPlayerCount(game, n)),
    [true, false, true, true, false]
  );
});

test('an absent range means the OPPOSITE thing on an expansion', () => {
  // On the base game it means "any table size" (asserted above). On an
  // expansion it must widen nothing, or one expansion BGG has no numbers for
  // makes its game drawable at every count.
  const vague = { minPlayers: 3, maxPlayers: 4, expansions: [{ title: 'Unbekannt' }] };
  assert.equal(fitsPlayerCount(vague, 6), false, 'no numbers, no widening');
  assert.equal(fitsPlayerCount(vague, 1), false);
  assert.equal(fitsPlayerCount(vague, 3), true, 'the base box is untouched');

  // A HALF-declared range is the same case: it widens only over a range it
  // states in full, so a stray bound can never open one end to infinity.
  const halfMax = { minPlayers: 3, maxPlayers: 4, expansions: [{ maxPlayers: 6 }] };
  assert.equal(fitsPlayerCount(halfMax, 6), false, 'a bare maximum states no minimum');
  assert.equal(fitsPlayerCount(halfMax, 1), false, 'and must not open the bottom end');
  const halfMin = { minPlayers: 3, maxPlayers: 4, expansions: [{ minPlayers: 5 }] };
  assert.equal(fitsPlayerCount(halfMin, 5), false, 'a bare minimum states no maximum');
  assert.equal(fitsPlayerCount(halfMin, 99), false);
});

test('a base game with no range keeps fitting everything, expansions or not', () => {
  const g = { expansions: [{ title: 'Solo', minPlayers: 1, maxPlayers: 1 }] };
  for (const n of [1, 4, 99]) assert.equal(fitsPlayerCount(g, n), true);
});

test('requiredExpansions names only what the BASE box cannot seat', () => {
  const game = {
    minPlayers: 3,
    maxPlayers: 4,
    expansions: [
      { id: 'e1', title: '5–6 Spieler', minPlayers: 5, maxPlayers: 6 },
      { id: 'e2', title: 'Seefahrer', minPlayers: 3, maxPlayers: 6 },
      { id: 'e3', title: 'Ohne Angabe' },
    ],
  };
  assert.deepEqual(requiredExpansions(game, 4), [], 'the base box fits — nothing is required');
  assert.deepEqual(
    requiredExpansions(game, 5).map((e) => e.id),
    ['e1', 'e2'],
    'both owned expansions that admit five are named'
  );
  assert.deepEqual(requiredExpansions(game, 9), [], 'a count nothing admits names nothing');
  assert.deepEqual(requiredExpansions({ minPlayers: 3, maxPlayers: 4 }, 5), []);
});

/* What the expansions EDITOR says each owned box unlocks (#1144). Same family as
   requiredExpansions above and here for the same reason: computing the line from
   a second rule — "its max exceeds the base's", say — lets the copy and the pool
   disagree, which is §3 of .claude/rules/expansions-widen-by-union.md pointed at
   the editor instead of the results screen. */

test('expansionAddedCounts names the table sizes the BASE box cannot seat', () => {
  const game = { minPlayers: 3, maxPlayers: 4 };
  assert.deepEqual(expansionAddedCounts(game, { minPlayers: 5, maxPlayers: 6 }), [5, 6]);
  assert.deepEqual(expansionAddedCounts(game, { minPlayers: 3, maxPlayers: 6 }), [5, 6],
    'the counts the base box already seats are not "added"');
  assert.deepEqual(expansionAddedCounts(game, { minPlayers: 3, maxPlayers: 4 }), [],
    'an expansion inside the base range adds nothing at all');
});

/* THE HULL CASE, from the rule's own worked example. A hull of the bounds would
   report 1–4 and therefore offer a table of TWO that no box in the cupboard
   seats — the same lie in the copy that the pool refuses to tell. */
test('a SOLO expansion on a 3–4 game adds 1 and never 2', () => {
  const added = expansionAddedCounts({ minPlayers: 3, maxPlayers: 4 }, { minPlayers: 1, maxPlayers: 1 });
  assert.deepEqual(added, [1]);
  assert.ok(!added.includes(2), 'a hull of the bounds would admit a pair nothing seats');
});

test('a non-contiguous set stays non-contiguous', () => {
  // Base 3–4 plus a 2–6 expansion admits 2, 5 and 6 — printing "2–6" would put
  // the hull back into the sentence after the arithmetic avoided it.
  assert.deepEqual(expansionAddedCounts({ minPlayers: 3, maxPlayers: 4 }, { minPlayers: 2, maxPlayers: 6 }),
    [2, 5, 6]);
});

test('no declared range is null — a DIFFERENT answer from "adds nothing"', () => {
  const game = { minPlayers: 3, maxPlayers: 4 };
  assert.equal(expansionAddedCounts(game, {}), null);
  assert.equal(expansionAddedCounts(game, { maxPlayers: 6 }), null, 'a bare maximum states no interval');
  assert.equal(expansionAddedCounts(game, { minPlayers: 5 }), null, 'nor does a bare minimum');
  assert.equal(expansionAddedCounts(game, null), null);
  // The two are distinguishable, which is what lets the editor render three
  // states rather than folding the missing data into "changes nothing".
  assert.deepEqual(expansionAddedCounts(game, { minPlayers: 3, maxPlayers: 3 }), []);
});

test('a base game with no range of its own is widened by nothing', () => {
  // fitsOwnRange admits every count there, so no expansion can add one — the
  // same asymmetry the predicate itself encodes, arriving at the right copy.
  assert.deepEqual(expansionAddedCounts({}, { minPlayers: 1, maxPlayers: 9 }), []);
});

/* ---- the metadata filters (#725) ------------------------------------------- */

test('an ABSENT field on the game passes every metadata filter', () => {
  // The rule the whole feature hangs on: a game BGG has no metadata for must
  // stay drawable, or the first touch of any filter silently hides every
  // storefront game, every hand-typed one, and an entire shelf on an instance
  // with no BGG token. Asserted field by field rather than on one bare {} —
  // a single guard written the wrong way round would still pass that.
  const filters = {
    maxPlaytime: 30, weightMin: 2, weightMax: 3, youngestAge: 8,
    categories: ['Economic'], mechanics: ['Dice Rolling'],
  };
  assert.equal(fitsMetadataFilters({}, filters), true, 'a game with no metadata at all');
  assert.equal(fitsMetadataFilters({ minPlaytime: 20 }, filters), true, 'only playtime known');
  assert.equal(fitsMetadataFilters({ weight: 2.5 }, filters), true, 'only weight known');
  assert.equal(fitsMetadataFilters({ minAge: 8 }, filters), true, 'only age known');
  assert.equal(fitsMetadataFilters({ categories: [] }, filters), true, 'an empty list is absent');
  assert.equal(fitsMetadataFilters({ mechanics: [] }, filters), true, 'an empty list is absent');
});

test('an empty filter set admits everything, including a fully described game', () => {
  const game = {
    minPlaytime: 240, maxPlaytime: 600, weight: 4.7, minAge: 14,
    categories: ['Economic'], mechanics: ['Deck Building'],
  };
  assert.equal(fitsMetadataFilters(game, NO_FILTERS), true);
  assert.equal(fitsMetadataFilters(game, {}), true);
  assert.equal(fitsMetadataFilters(game, undefined), true);
});

test('"at most M" means the game FINISHES inside M — its maxPlaytime, not its minimum', () => {
  // CONTAINMENT (#1025), reversing the overlap doctrine of #724/#1001/#1023. If
  // you say you have two hours you want to be sure you finish, not a game that
  // *might* come in under the wire at its absolute floor.
  assert.equal(fitsMetadataFilters({ minPlaytime: 120, maxPlaytime: 180 }, { maxPlaytime: 120 }), false,
    'a 120-180 game is out of "at most 120"');
  assert.equal(fitsMetadataFilters({ minPlaytime: 60, maxPlaytime: 120 }, { maxPlaytime: 120 }), true,
    'a 60-120 game fits it');
  assert.equal(fitsMetadataFilters({ minPlaytime: 120, maxPlaytime: 120 }, { maxPlaytime: 120 }), true,
    'a game pinned at the ceiling fits it — the bound is inclusive');

  // THE DELIBERATE LOSS, asserted so it reads as a decision rather than as a
  // regression. Toriki is 20-600 and #724 was decided on it: under overlap it
  // fitted every budget, under containment it fits none below 600. The class
  // that genuinely loses is campaign/legacy/epic games, where the top of the
  // range is a different activity — and those are games a group PLANS rather
  // than draws (#1025).
  assert.equal(fitsMetadataFilters({ minPlaytime: 20, maxPlaytime: 600 }, { maxPlaytime: 120 }), false,
    'a 20-600 campaign is out of every budget below 600 — accepted');
  assert.equal(fitsMetadataFilters({ minPlaytime: 20, maxPlaytime: 600 }, { maxPlaytime: 600 }), true);
});

test('"at least N" is the mirror — the game\'s minPlaytime must reach N', () => {
  assert.equal(fitsMetadataFilters({ minPlaytime: 20, maxPlaytime: 60 }, { minPlaytime: 60 }), false,
    'a 20-60 game is out of "at least 60"');
  assert.equal(fitsMetadataFilters({ minPlaytime: 60, maxPlaytime: 120 }, { minPlaytime: 60 }), true);
  assert.equal(fitsMetadataFilters({ minPlaytime: 60, maxPlaytime: 60 }, { minPlaytime: 60 }), true,
    'a game pinned at the floor fits it — inclusive');
  assert.equal(fitsMetadataFilters({ minPlaytime: 20, maxPlaytime: 600 }, { minPlaytime: 120 }), false,
    'the mirror of the deliberate loss');
});

test('an ABSENT bound on the game still never excludes it — per field', () => {
  // The rule that survives #1025 unchanged, and it is now stated per field in
  // the new direction: "at most M" reads the game's maxPlaytime, so a game BGG
  // gave only a minimum for passes it, and vice versa.
  assert.equal(fitsMetadataFilters({ minPlaytime: 120 }, { maxPlaytime: 30 }), true, 'no upper bound known');
  assert.equal(fitsMetadataFilters({ maxPlaytime: 30 }, { minPlaytime: 120 }), true, 'no lower bound known');
  assert.equal(fitsMetadataFilters({}, { minPlaytime: 120, maxPlaytime: 30 }), true, 'nothing known at all');
});

test('an inverted playtime pair is SWAPPED, exactly like complexity', () => {
  // Under overlap this pair was a real query ("spans from under 30 to over
  // 120" — Toriki) and the normalizer pointedly did not swap it. Containment
  // makes it genuinely empty: no game both finishes inside 30 and runs at
  // least 120. So it swaps, in the SHARED normalizer, so the preview and the
  // draw cannot disagree about what a hand-crafted one means.
  const out = normalizeMetadataFilters({ minPlaytime: 120, maxPlaytime: 30 }, ALL_OPTIONS);
  assert.equal(out.minPlaytime, 30);
  assert.equal(out.maxPlaytime, 120);
  assert.equal(fitsMetadataFilters({ minPlaytime: 45, maxPlaytime: 60 }, out), true,
    'and the swapped pair is a query a game can satisfy');
});

test('the two playtime controls are gated SEPARATELY, each on the field it reads', () => {
  // Each control is gated on the field ITS OWN clause reads, and #1025
  // UN-CROSSED that: "at least N" reads the game's minPlaytime, "at most M" its
  // maxPlaytime. A shelf whose games carry only a lower bound can therefore
  // offer "at least" and must NOT offer "at most" - every game would pass the
  // latter, i.e. a control that can never do anything, the inverse of the empty
  // pool section 3 of
  // .claude/rules/provider-metadata-is-a-filter-not-a-tag.md rules out.
  const lowerOnly = metadataFilterOptions([{ minPlaytime: 30 }]);
  assert.equal(lowerOnly.playtimeMin, true);
  assert.equal(lowerOnly.playtimeMax, false);
  const upperOnly = metadataFilterOptions([{ maxPlaytime: 90 }]);
  assert.equal(upperOnly.playtimeMin, false);
  assert.equal(upperOnly.playtimeMax, true);
  // Either half alone is enough to render the panel at all.
  assert.equal(hasMetadataFilterOptions(upperOnly), true);
  assert.equal(hasMetadataFilterOptions(lowerOnly), true);
  // ...and a bound this shelf cannot offer is dropped, like every other vanished
  // referent, so no chip can survive over a control that is not on screen.
  assert.deepEqual(
    normalizeMetadataFilters({ minPlaytime: 60, maxPlaytime: 60 }, lowerOnly),
    { ...NO_FILTERS, minPlaytime: 60 });
});

test('the complexity bounds are inclusive and each acts on its own', () => {
  assert.equal(fitsMetadataFilters({ weight: 2 }, { weightMin: 2 }), true);
  assert.equal(fitsMetadataFilters({ weight: 1.9 }, { weightMin: 2 }), false);
  assert.equal(fitsMetadataFilters({ weight: 3 }, { weightMax: 3 }), true);
  assert.equal(fitsMetadataFilters({ weight: 3.1 }, { weightMax: 3 }), false);
  assert.equal(fitsMetadataFilters({ weight: 2.5 }, { weightMin: 2, weightMax: 3 }), true);
});

test('"the youngest at the table is N" admits a game whose own minimum is at most N', () => {
  assert.equal(fitsMetadataFilters({ minAge: 8 }, { youngestAge: 8 }), true, 'inclusive');
  assert.equal(fitsMetadataFilters({ minAge: 6 }, { youngestAge: 8 }), true);
  assert.equal(fitsMetadataFilters({ minAge: 12 }, { youngestAge: 8 }), false);
});

test('categories and mechanics are OR within a list and AND between them', () => {
  const game = { categories: ['Economic', 'Negotiation'], mechanics: ['Trading'] };
  // OR within: one match out of two picks is enough. AND-ing these would collapse
  // the pool to near-zero, since a game carries 3–8 of BGG's ~84 categories.
  assert.equal(fitsMetadataFilters(game, { categories: ['Economic', 'Party Game'] }), true);
  assert.equal(fitsMetadataFilters(game, { categories: ['Party Game'] }), false);
  // AND between: the mechanic clause must also hold.
  assert.equal(
    fitsMetadataFilters(game, { categories: ['Economic'], mechanics: ['Trading'] }), true);
  assert.equal(
    fitsMetadataFilters(game, { categories: ['Economic'], mechanics: ['Deck Building'] }), false,
    'a matching category cannot carry a failing mechanic');
});

test('an EXCLUDED category removes a game that carries it — AND-NOT, not OR (#1003)', () => {
  const party = { categories: ['Party Game', 'Economic'], mechanics: ['Dice Rolling'] };
  const euro = { categories: ['Economic'], mechanics: ['Worker Placement'] };

  assert.equal(fitsMetadataFilters(party, { excludeCategories: ['Party Game'] }), false);
  assert.equal(fitsMetadataFilters(euro, { excludeCategories: ['Party Game'] }), true);

  // AND-NOT, the exact opposite combinator from the include list's OR — and the
  // thing a later reader will try to "fix" into symmetry. ANY excluded value
  // present removes the game, so listing two exclusions narrows further rather
  // than less.
  assert.equal(fitsMetadataFilters(euro, { excludeCategories: ['Party Game', 'Economic'] }), false,
    'a second exclusion narrows; ORing the rejections would have kept it');

  // The mirror for mechanics, and the AND between the two lists.
  assert.equal(fitsMetadataFilters(party, { excludeMechanics: ['Dice Rolling'] }), false);
  assert.equal(fitsMetadataFilters(party, { excludeMechanics: ['Worker Placement'] }), true);
});

test('exclusion BEATS inclusion on the same game, and the precedence is asserted', () => {
  // The one case the tri-state chips cannot produce (one chip, one state) and a
  // hand-crafted preset can. A game carrying an excluded value is out even when
  // it also carries an included one — exclusion is the stronger statement, and
  // the alternative silently makes an exclusion unreachable.
  const game = { categories: ['Party Game', 'Economic'] };
  assert.equal(
    fitsMetadataFilters(game, { categories: ['Economic'], excludeCategories: ['Party Game'] }), false);

  // …and the normalizer makes the contradictory pair unrepresentable by dropping
  // the value from the INCLUDE list, so the chip can only ever paint one state.
  const out = normalizeMetadataFilters(
    { categories: ['Economic', 'Party Game'], excludeCategories: ['Party Game'] }, ALL_OPTIONS);
  assert.deepEqual(out.categories, ['Economic']);
  assert.deepEqual(out.excludeCategories, ['Party Game']);
});

test('an ABSENT field on the game is never EXCLUDED either', () => {
  // The permissiveness rule, restated for the new direction — and it is the one
  // that would empty a shelf. A game BGG knows no categories for carries none of
  // the excluded ones, so it stays in, exactly as it passes every include list.
  assert.equal(fitsMetadataFilters({}, { excludeCategories: ['Party Game'] }), true);
  assert.equal(fitsMetadataFilters({ categories: [] }, { excludeCategories: ['Party Game'] }), true);
  assert.equal(fitsMetadataFilters({}, { excludeMechanics: ['Trading'] }), true);
});

test('an exclusion of a value no shelf game carries is DROPPED, like every vanished referent', () => {
  // Same rule as the include list: a filter the user can neither see nor clear
  // would otherwise sit behind an active-filter count over a chip that is gone.
  const out = normalizeMetadataFilters(
    { excludeCategories: ['Economic', 'Wargame'], excludeMechanics: ['Trading'] }, ALL_OPTIONS);
  assert.deepEqual(out.excludeCategories, ['Economic']);
  assert.deepEqual(out.excludeMechanics, [], 'Trading is on no game this shelf offers');
  assert.equal(countMetadataFilters(out), 1, 'and the dropped list contributes no count');
});

test('countMetadataFilters counts the category CONTROL once, whichever way it filters', () => {
  // One chip row, one control — the same reasoning the complexity range and the
  // playtime pair already get. A badge reading 2 over one visible row could not
  // be reconciled.
  assert.equal(countMetadataFilters({ ...NO_FILTERS, categories: ['Economic'] }), 1);
  assert.equal(countMetadataFilters({ ...NO_FILTERS, excludeCategories: ['Economic'] }), 1);
  assert.equal(countMetadataFilters(
    { ...NO_FILTERS, categories: ['Economic'], excludeCategories: ['Party Game'] }), 1);
  assert.equal(countMetadataFilters(
    { ...NO_FILTERS, excludeCategories: ['Economic'], excludeMechanics: ['Trading'] }), 2,
    'categories and mechanics are still two controls');
});

// A 2–6 box the community calls best at four, fine at five, wrong at six — the
// exact shape #1005 was reported against.
const POLLED = { minPlayers: 2, maxPlayers: 6, bestWith: [4], recommendedWith: [3, 4, 5] };

test('the recommendation toggle hides a count BGG does not endorse (#1005)', () => {
  assert.equal(fitsRecommendedCount(POLLED, 5, true), true, 'recommended at five');
  assert.equal(fitsRecommendedCount(POLLED, 4, true), true, 'best at four');
  assert.equal(fitsRecommendedCount(POLLED, 6, true), false, 'the box says 6, the community does not');
  assert.equal(fitsRecommendedCount(POLLED, 2, true), false, 'and neither list holds two');

  // OFF is a strict no-op, which is what keeps every pool before #1005
  // byte-identical.
  assert.equal(fitsRecommendedCount(POLLED, 6, false), true);
  assert.equal(fitsRecommendedCount(POLLED, 6, undefined), true);
});

test('an UNANSWERED poll means no opinion, never "not recommended"', () => {
  // The failure that would hide games on the strength of missing data — the
  // absent-value rule one step over. Three shapes of "unanswered": both lists
  // empty, and a game that predates the field entirely.
  assert.equal(fitsRecommendedCount({ minPlayers: 1, maxPlayers: 8, bestWith: [], recommendedWith: [] }, 6, true), true);
  assert.equal(fitsRecommendedCount({ minPlayers: 1, maxPlayers: 8 }, 6, true), true, 'no keys at all');
  assert.equal(fitsRecommendedCount({}, 6, true), true, 'nothing known about the game whatsoever');
});

test('the poll has no opinion OUTSIDE the box, so an expansion count is never hidden', () => {
  // BGG's poll only carries rows inside the box (its "N+" bucket is dropped at
  // parse time), so at a count reached through an owned expansion the poll says
  // nothing — and silence must not read as rejection. Deliberately the BASE
  // range, not `fitsPlayerCount`'s union with the expansions: the union is
  // precisely the region the poll cannot speak about.
  assert.equal(fitsRecommendedCount(POLLED, 7, true), true, 'a 5-6 expansion count is not rejected');
  assert.equal(fitsRecommendedCount(POLLED, 1, true), true, 'nor a solo expansion count');
  // The control — INSIDE the box, an unendorsed count is still rejected, so the
  // clause above cannot pass by having turned the whole predicate off.
  assert.equal(fitsRecommendedCount(POLLED, 6, true), false);
  // A game with no declared range has no "outside", so its poll applies at every
  // count rather than at none.
  assert.equal(fitsRecommendedCount({ bestWith: [4], recommendedWith: [4] }, 6, true), false);
});

test('the toggle is offered only where some game carries a NON-EMPTY poll', () => {
  // `[]` is a stored value here, unlike an absent number, so gating on the KEY
  // would render a toggle that can never do anything on a shelf BGG has polled
  // nowhere — the inverse of the empty pool.
  assert.equal(metadataFilterOptions([POLLED]).recommended, true);
  assert.equal(metadataFilterOptions([{ bestWith: [], recommendedWith: [] }]).recommended, false);
  assert.equal(metadataFilterOptions([{ title: 'Handgetippt' }]).recommended, false);
  // Either half alone is enough.
  assert.equal(metadataFilterOptions([{ recommendedWith: [3] }]).recommended, true);
  // …and on its own it is enough to render the panel at all.
  assert.equal(hasMetadataFilterOptions(metadataFilterOptions([POLLED])), true);
});

test('a stored onlyRecommended is dropped on a shelf that cannot offer it', () => {
  const offered = normalizeMetadataFilters({ onlyRecommended: true }, { ...ALL_OPTIONS, recommended: true });
  assert.equal(offered.onlyRecommended, true);
  const gone = normalizeMetadataFilters({ onlyRecommended: true }, ALL_OPTIONS);
  assert.equal(gone.onlyRecommended, false, 'no poll on this shelf, so no chip over a missing toggle');
  assert.equal(countMetadataFilters(gone), 0);
  assert.equal(countMetadataFilters(offered), 1, 'and it is its own control');
  // Junk collapses to false rather than riding through as a truthy string.
  assert.equal(
    normalizeMetadataFilters({ onlyRecommended: 'yes' }, { ...ALL_OPTIONS, recommended: true }).onlyRecommended,
    true, 'coerced, not passed through');
});

test('metadataFilterOptions offers only what the SHELF carries, deduped and sorted', () => {
  const games = [
    { minPlaytime: 30, categories: ['Party Game', 'Economic'] },
    { minAge: 10, categories: ['Economic'], mechanics: ['Dice Rolling'] },
    { title: 'no metadata at all' },
  ];
  const o = metadataFilterOptions(games);
  assert.equal(o.playtimeMin, true, 'a game carries a lower bound');
  assert.equal(o.playtimeMax, false, 'none carries an upper one');
  assert.equal(o.age, true);
  assert.equal(o.weight, false, 'no game carries a weight, so complexity is not offered');
  assert.deepEqual(o.categories, ['Economic', 'Party Game'], 'BGG\'s ~84 are not on offer');
  assert.deepEqual(o.mechanics, ['Dice Rolling']);
});

test('a shelf carrying no metadata at all offers nothing — the disclosure is absent', () => {
  const bare = metadataFilterOptions([{ title: 'Azul' }, { title: 'Uno' }]);
  assert.equal(hasMetadataFilterOptions(bare), false);
  assert.equal(hasMetadataFilterOptions(metadataFilterOptions([])), false);
  // …and any one field is enough to bring it back, or the "hide it entirely"
  // branch would be reachable on a shelf that has something to offer.
  assert.equal(hasMetadataFilterOptions(metadataFilterOptions([{ minAge: 8 }])), true);
  assert.equal(
    hasMetadataFilterOptions(metadataFilterOptions([{ mechanics: ['Trading'] }])), true);
});

test('normalizeMetadataFilters drops a value this shelf can no longer offer', () => {
  // The vanished referent: a category whose last game was archived, and a
  // numeric filter on a field nothing on the shelf carries. Left in place, each
  // would count toward the badge over a control the disclosure never renders.
  const out = normalizeMetadataFilters(
    { maxPlaytime: 60, weightMin: 2, youngestAge: 10, categories: ['Economic', 'Gone'], mechanics: ['Trading'] },
    { playtimeMax: true, playtimeMin: true, weight: false, age: false, categories: ['Economic'], mechanics: [] }
  );
  assert.deepEqual(out, {
    maxPlaytime: 60,
    minPlaytime: null,
    weightMin: null,
    weightMax: null,
    youngestAge: null,
    categories: ['Economic'],
    mechanics: [],
    excludeCategories: [],
    excludeMechanics: [],
    onlyRecommended: false,
  });
});

test('normalizeMetadataFilters accepts only the ladder steps the UI offers', () => {
  // Membership, not a range — so a hand-crafted 37-minute budget or a 2.3
  // complexity bound collapses to "unfiltered" instead of 400ing, and the client
  // cannot offer a step the server would reject.
  //
  // 2.3 rather than the 2.5 this used to say: #855 halved the weight step, so
  // 2.5 is now ON the ladder and the case would have gone on passing while
  // testing nothing (.claude/rules/break-the-code-on-purpose.md). Pick a value
  // that is off the ladder under the ladder in force.
  const out = normalizeMetadataFilters(
    { maxPlaytime: 37, weightMin: 2.3, weightMax: 9, youngestAge: 7 }, ALL_OPTIONS);
  assert.deepEqual(out, { ...NO_FILTERS });
  const good = normalizeMetadataFilters(
    { maxPlaytime: 90, weightMin: 2, weightMax: 4, youngestAge: 12 }, ALL_OPTIONS);
  assert.deepEqual(good, { ...NO_FILTERS, maxPlaytime: 90, weightMin: 2, weightMax: 4, youngestAge: 12 });
});

test('the complexity ladder runs in half steps, exactly as literals (#855)', () => {
  // The ladder itself, pinned as a value: BGG's weight is a float and real
  // shelves cluster in the 2–3 band, so whole numbers left "nothing heavier than
  // a mid-weight" unsayable.
  assert.deepEqual(WEIGHT_CHOICES, [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);

  // Membership is exact float equality against the double a client's JSON parses
  // to, so every rung must round-trip on its own. A generated ladder happens to
  // survive at 0.5 and would silently drop rungs at 0.1 — hence the literals.
  for (const v of WEIGHT_CHOICES) {
    assert.deepEqual(
      normalizeMetadataFilters({ weightMin: v, weightMax: v }, ALL_OPTIONS),
      { ...NO_FILTERS, weightMin: v, weightMax: v },
      `rung ${v} did not survive normalization`);
  }

  // The swap still has to work ACROSS half steps, not only between integers.
  assert.deepEqual(
    normalizeMetadataFilters({ weightMin: 3.5, weightMax: 2.5 }, ALL_OPTIONS),
    { ...NO_FILTERS, weightMin: 2.5, weightMax: 3.5 });

  // And a step between the new rungs is still rejected — the ladder got finer,
  // not open-ended.
  for (const off of [1.25, 2.3, 2.7, 4.9]) {
    assert.deepEqual(normalizeMetadataFilters({ weightMin: off }, ALL_OPTIONS), NO_FILTERS,
      `off-ladder ${off} must collapse to unfiltered`);
  }

  // An integer bound stored by a pre-#855 preset still normalizes unchanged —
  // all five old rungs survive on the wider ladder, so no migration is needed.
  for (const legacy of [1, 2, 3, 4, 5]) {
    assert.deepEqual(normalizeMetadataFilters({ weightMax: legacy }, ALL_OPTIONS),
      { ...NO_FILTERS, weightMax: legacy });
  }
});

test('a half-step band admits exactly the games between its bounds (#855)', () => {
  const band = { weightMin: 2.5, weightMax: 3.5 };
  assert.equal(fitsMetadataFilters({ weight: 3 }, band), true);
  assert.equal(fitsMetadataFilters({ weight: 2.5 }, band), true, 'the bounds are inclusive');
  assert.equal(fitsMetadataFilters({ weight: 3.5 }, band), true, 'the bounds are inclusive');
  assert.equal(fitsMetadataFilters({ weight: 2 }, band), false);
  assert.equal(fitsMetadataFilters({ weight: 4 }, band), false);
  // The absent-value rule survives the finer ladder.
  assert.equal(fitsMetadataFilters({ title: 'Handgetippt' }, band), true);
});

test('normalizeMetadataFilters survives junk of every shape', () => {
  for (const junk of [null, undefined, 'nope', 42, [], { categories: 'Economic' }, { categories: [7, null] }]) {
    assert.deepEqual(normalizeMetadataFilters(junk, ALL_OPTIONS), NO_FILTERS,
      `junk input ${JSON.stringify(junk)} must normalize to the empty filter set`);
  }
});

test('an inverted complexity range is SWAPPED, not left to empty the pool', () => {
  // Unreachable through the UI (each select carries the other along), so this is
  // about a hand-crafted body. Swapping here, in the shared function, is what
  // keeps the preview and the draw from disagreeing about what it means.
  const out = normalizeMetadataFilters({ weightMin: 4, weightMax: 2 }, ALL_OPTIONS);
  assert.equal(out.weightMin, 2);
  assert.equal(out.weightMax, 4);
});

test('countMetadataFilters counts CONTROLS — the complexity range is one', () => {
  assert.equal(countMetadataFilters(NO_FILTERS), 0);
  assert.equal(countMetadataFilters({ ...NO_FILTERS, weightMin: 2 }), 1);
  assert.equal(countMetadataFilters({ ...NO_FILTERS, weightMin: 2, weightMax: 4 }), 1,
    'two bounds are one visible row, so a badge of 2 could not be reconciled');
  assert.equal(countMetadataFilters({ ...NO_FILTERS, minPlaytime: 120 }), 1);
  assert.equal(countMetadataFilters({ ...NO_FILTERS, minPlaytime: 120, maxPlaytime: 180 }), 1,
    'the playtime row is one control too');
  assert.equal(countMetadataFilters({
    minPlaytime: 30, maxPlaytime: 60, weightMin: 2, weightMax: 4, youngestAge: 10,
    categories: ['Economic'], mechanics: ['Trading'],
  }), 5, 'all five controls');
  assert.equal(countMetadataFilters({ ...NO_FILTERS, categories: [] }), 0, 'an empty list filters nothing');
});

test('drawPool applies the recommendation toggle — and a MULTI-TABLE draw does not', () => {
  const shelf = {
    games: [
      { id: 'a', title: 'Passt', minPlayers: 2, maxPlayers: 6, bestWith: [6], recommendedWith: [5, 6] },
      { id: 'b', title: 'Kaputt', minPlayers: 2, maxPlayers: 6, bestWith: [2], recommendedWith: [2, 3] },
      { id: 'c', title: 'Ungefragt', minPlayers: 2, maxPlayers: 6, bestWith: [], recommendedWith: [] },
    ],
  };
  const titles = (opts) => drawPool(shelf, { playerCount: 6, ...opts }).map((g) => g.title).sort();

  assert.deepEqual(titles({ metadata: { ...NO_FILTERS, onlyRecommended: true } }), ['Passt', 'Ungefragt']);
  // The regression guard: off, and absent, are both the pre-#1005 pool.
  assert.deepEqual(titles({ metadata: NO_FILTERS }), ['Kaputt', 'Passt', 'Ungefragt']);
  assert.deepEqual(titles({}), ['Kaputt', 'Passt', 'Ungefragt']);

  // MULTI-TABLE skips the clause entirely. The relaxed pool asks "can this box
  // seat SOME table of three or more?", and those tables do not exist yet — so
  // there is no one table size the community could have an opinion about, and
  // applying the party count would answer a question nobody asked.
  assert.deepEqual(
    titles({ multiTable: true, metadata: { ...NO_FILTERS, onlyRecommended: true } }),
    ['Kaputt', 'Passt', 'Ungefragt']);
});

test('drawPool applies the metadata filters, and is untouched without them', () => {
  const shelf = {
    games: [
      // 20-30 rather than 20-45 since #1025: under CONTAINMENT "at most 30"
      // reads the game's own maximum, so a 20-45 game is out of it and the
      // fixture would have stopped discriminating (a filter that drops
      // everything but 'Unbekannt' proves nothing about which bound is read).
      { id: 'a', title: 'Kurz', minPlaytime: 20, maxPlaytime: 30 },
      { id: 'b', title: 'Lang', minPlaytime: 120, maxPlaytime: 240 },
      { id: 'c', title: 'Unbekannt' },
    ],
  };
  const titles = (metadata) => drawPool(shelf, { metadata, playerCount: 3 }).map((g) => g.title).sort();
  // The regression guard: no filter set must produce exactly the pre-#725 pool.
  assert.deepEqual(titles(undefined), ['Kurz', 'Lang', 'Unbekannt']);
  assert.deepEqual(titles(NO_FILTERS), ['Kurz', 'Lang', 'Unbekannt']);
  assert.deepEqual(titles({ ...NO_FILTERS, maxPlaytime: 30 }), ['Kurz', 'Unbekannt']);
  // The server picks the new bound up through the same shared predicate, with no
  // change of its own - and it discriminates the other way round from the line
  // above, which is what proves the two clauses are not the same one twice.
  assert.deepEqual(titles({ ...NO_FILTERS, minPlaytime: 90 }), ['Lang', 'Unbekannt']);
});
