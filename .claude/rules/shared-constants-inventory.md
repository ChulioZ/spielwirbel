---
paths:
  - "public/js/**"
  - "lib/**"
---

# The shared-constant instances — the running inventory

The *rule* is `.claude/rules/shared-constants-across-the-stack.md`: what the
shape is, why a backend file requires out of `public/js/`, and the two cases
where a copy is licensed instead. Read that one first — it is global, and it is
the half every session needs.

**This file is the list**, and it is scoped to the places that can create an
entry, because that is the only time anyone needs it. (`lib/**` already covers
`lib/routes/**`, where most of the requiring happens — a second glob for it
would be dead weight the scope test would have to keep checking.) It was split out
in #978: at 470 lines it was 18 % of the always-resident rules slice by itself
and growing ~30 % every six days, since adding a paragraph here is the *required*
edit for every new shared file.

## The instances

**The first is `public/js/member-colors.js`** (#420): `MEMBER_COLORS`, the member
avatar palette — the incident the rule beside this file is written from. Offered
by the colour swatches, validated by `PATCH …/members/:mid` in
`lib/routes/members.js`. It is the plain shape in its purest form, and the reason
it heads the list rather than living only in the rule's own example: the check
below reads *this* section, so an instance mentioned only over there is not
covered by anything.

**The second is `public/js/locales.js`** (#504): the shipped UI locales,
offered by the language picker and validated by `lib/routes/contact.js` for the
feedback-metadata `locale`. It replaced a hand-copied `['de', 'en']` in that
route — which had the palette bug's exact failure mode waiting, one locale
further on: feedback sent from any language nobody remembered to add there loses
the very field needed to route a "this wording is wrong" report. See
`.claude/rules/locale-set-is-data.md` for why a test over that list is *vacuous*
until you register a synthetic locale. Wire the new file into all four
places `.claude/rules/frontend-helper-modules-and-coverage.md` lists (script tag,
`SHELL`, `CACHE` bump, eslint globals — the last is a no-op if the name is
already listed).

**The third is `public/js/session-people.js`** (#458, #575): `MAX_SESSION_GUESTS`,
`GUEST_NAME_MAX`, `MIN_TEAM_SIZE` and, since #1681, `MAX_GUEST_GAMES`, offered by the guest and team pickers and
required by `lib/routes/sessions.js`. It is the sharpest case of the first three, because the server is
deliberately **lenient** — it truncates an over-long guest list and an over-long
name instead of 400ing — so a drifted client copy would silently drop guests and
clip names with **no error anywhere**, i.e. the palette bug's failure mode minus
even the eventual 400 that exposed it. See
`.claude/rules/session-guests-are-not-members.md`.

**The fourth is `public/js/session-log.js`** (#209): `SESSION_EVENTS`, the session
activity log's event types mapped to the i18n keys that phrase them, written by
`lib/session-events.js` and rendered by the lobby and the results screen. It
inverts the direction of the three above — here the **server writes** the value
and the **client renders** it — and that inversion is what makes it belong here
rather than being left as two lists: an event type the client has no phrase for
renders as **nothing at all**, so the session log would quietly lose entries with
no error, no 400, and a screen that still looks finished. The write end drops an
unknown type for the same reason `trackEvent` does
(`.claude/rules/product-event-logging.md`).

**The fifth is `public/js/username-policy.js`**: what a username may be — the
charset/length pattern **and** the handles reserved as impersonations of an
official account — offered by the register form and enforced by
`lib/routes/account.js`. The shape half is the ordinary case (the bounds had been
hand-copied into six places, down to the input's `maxlength` and the two messages
that state them in prose, which is why the prose now takes `{min}`/`{max}`
params). The reserved half has a trap one layer *down* from drift: the list is
matched against a **normalised** handle (lower-case, `_`, `-` and digits
stripped), so an entry that is not itself in that form (`no-reply`, `Admin`, a
two-letter word) can never match and silently protects nothing while making the
list look longer than it is. `test/username-policy.test.js` asserts the shape of
every entry for that reason, and loops the *whole* set through the route rather
than a sample.

**The sixth is `public/js/draw-pool.js`** (#634, extended by #653):
`isActiveGame` and `fitsPlayerCount`, the two predicates deciding which games a
session draw may pick from — applied by `lib/draw.js` to build the real pool and
by `showStartSession()` to render the live preview of that pool. It is the first
instance that shares **logic rather than a value**, and it earns the shape for the
same reason the others do: the two sides answer one question, so a drifted copy
makes the preview promise a pool the draw will not produce (or hide games it
would) with no error anywhere — and the preview is precisely where the user
decides whether to draw at all. **#971 added a fourth clause, `ownedByParty`** — whether anyone at the table can
actually bring the box — and it is the logic half again, for a reason worth
separating from the two above: nothing here is *validated* across the boundary
and neither side 400s, so a drifted copy would simply make the setup screen's
preview promise a pool the draw refuses (or hide one it would produce), silently.
Its own trap is the argument, not the function: it takes the joining **seats**,
never `playerCount`, because guests own nothing — passing the party count would
typecheck, return plausible booleans, and filter on the wrong thing.

**#1002 added `shelfParty` beside it**, which is that same trap one layer out:
the clause was always about the right *list*, and now that list has to be
COMPUTED identically on both sides — the seats minus whoever came without their
games. It is an exported function rather than a `filter` written twice because
the reduction is the whole feature; a drifted copy makes the setup screen
promise a pool the draw then refuses, with nothing on screen to explain it. Two
things it must not do, both of which would be silent: the session still stores
the FULL seat list, so the marked member votes, plays, joins a team and wins
trophies exactly as before — only the pool narrows — and an all-away party
reduces to `[]`, which `drawPool` must still treat as a real answer rather than
as "this caller predates ownership", since an empty array is truthy.

It has a SECOND consumer, and it is the sharper one: `boxBringers`
(`public/js/owner-picker.js`) names who has to bring the box, so it must not
send the table to somebody the draw had already counted as empty-handed. That
file cannot call the sibling — classic scripts, one global scope, and it is also
required from Node — so `shelfParty` is **injected with no default**, exactly as
`table-split.js` takes `tileValue`. The reason the default is the dangerous part
is worth stating, because the alternative looks harmless: a hand-written
`seated && !away` filter is behaviourally IDENTICAL and every equality test over
a session stays green against it. `test/owner-picker.test.js` therefore asserts
the ARITY — measured, that is the only assertion that reddens on the
re-implementation, the same technique `test/vote-score.test.js` uses to keep a
prior parameter from coming back. Note what
deliberately stayed duplicated: the
**tag** clauses, because the server filters on resolved include/exclude id lists
while the client holds a tri-state chip map, so one shared function would need a
third representation invented for it. Sharing the clauses that are genuinely
identical is the rule; forcing the ones that are not is how a shared file grows a
parameter nobody can explain.

**#725 added a third clause to it — `fitsMetadataFilters`, plus the three
ladders `PLAYTIME_CHOICES` / `AGE_CHOICES` / `WEIGHT_CHOICES`** — and it is both
halves of this rule at once. The predicate is the logic half again (the setup
screen's preview and the Regal must narrow the shelf exactly as the draw does);
the ladders are the plain value half, because the route validates a step by
**membership in the list the UI offers** rather than by a range, so the two sides
cannot even disagree about granularity. Note the neighbouring
`metadataFilterOptions` / `normalizeMetadataFilters` are shared for a *different*
reason — they are the frontend's own two screens agreeing with each other — and
the DOM that renders the controls deliberately did **not** join this file (see
`.claude/rules/provider-metadata-is-a-filter-not-a-tag.md` §4).

**#1627 added `gamePlaytime` and `PLAYTIME_OVERRIDE_MAX`.** The resolver is the
logic half: a round's hand-set playing time beats BGG's pair, and the filter
clause, the shelf options, the vote-link ballot (`lib/routes/vote-link.js`) and
every client surface read through it — a reader that skipped it would filter on
one number while the page shows another. The ceiling is the value half: the
route's zod bound and the editor's input.

**#743 gave the ladders a third reader, `lib/quiz-generate.js`**: the weekly quiz
asks for a game's weight and playing time in bands cut from `WEIGHT_CHOICES` and
`PLAYTIME_CHOICES`, so a quiz answer names the same bands the Regal filter and
the draw preview use. A hand-copied ladder there would let the quiz call „2–3" a
band the filter has since split, with nothing red. The same file also requires
`creditedDesigners` (the fifteenth entry), so BGG's „(Uncredited)" can never be
a designer the quiz asks about or offers.

It gained two more exports with owned expansions (#653), each for a different
half of this rule. **`requiredExpansions`** is the logic half again: the results
screen's „Braucht Erweiterung: …" line has to name the same set that made the
game drawable, so it is derived from the very predicate the pool used rather than
from a second "which ones are bigger" rule. **`EXPANSION_TITLE_MAX`** is the
plain value half — the free-text input's `maxlength` and the route's zod
`.max()`, i.e. the original palette shape. It sits here rather than in
`lib/quota.js` because the client *offers* it; the per-game **cap** is a quota,
which the client never states and only ever learns about from a 403.
See `.claude/rules/expansions-widen-by-union.md`.

**The seventh is `public/js/news.js`** (#741): `NEWS`, the „Was ist neu" entry
list, plus `newsRevision()`. It is the **fourth** direction this rule runs in —
neither side *offers* or *validates* a value; both read the same list and have to
agree on what its newest revision is. The client renders the entries and lights a
dot when the account's stamp is behind; `lib/routes/account.js` writes that stamp
from its own `newsRevision()` at registration and on `POST …/news-seen`, so a
client cannot claim to have seen an entry that does not exist. A drifted copy
would not 400 and would not blank a screen — it would stamp accounts as caught up
on a revision the list never held, permanently suppressing the dot for the entry
that mattered, with no error and a screen that still looks finished. The entry
text is deliberately **not** i18n keys but one inline object per shipped locale,
so adding an entry stays one edit and `test/i18n-parity.test.js` never has to
care. That was `de`/`en` only until #1087, which is a cautionary note on this
whole shape: the design that keeps a list out of the parity test is also what
stops anything noticing when the locale set moves past it — seven languages
shipped and the screen kept handing their readers English. `test/news-locales.test.js`
derives the required set from `locales.js` instead, and rejects a key that is
neither `revision`, `kind` (#1281) nor a shipped locale (a `kr:` typo would otherwise fall back
in silence).

**The eighth is `public/js/round-roles.js`** (#137): the owner/co-owner/editor
ladder, the capability each guarded action costs, and the `can`/`roundCan`
predicate — offered by the invite sheet's role picker and by every view that
hides an action, enforced by `lib/round-access.js` and the rounds/members routes.
It is the **logic** half of this rule, like `draw-pool.js`, and it is the sharpest
case for the shape because a drift is invisible in *both* directions: a client
copy that grants too much offers a button that 403s, and one that grants too
little hides a control the user is entitled to — with no error either way, and the
second variant indistinguishable from the feature simply not existing. Note what
deliberately did **not** join it: the route-to-capability **table**
(`ROUTE_ROLES`), because the client speaks in capabilities and never in paths, so
sharing it would export a list with no reader.

Its one trap is `roundCan`'s owner branch. A round payload carries `shared`/`role`
only for a grantee, so `can(round.role, …)` reads an owner's absent key as the
lowest role and hides every guarded action from the person who owns the round —
which is why the owner case is spelled out rather than left to `normalizeRole`'s
fallback. That fallback is itself deliberate in the other direction: an unknown
role loses power rather than gaining it.

**The ninth is `public/js/table-split.js`** (#796): the multi-table objective —
what one seating is worth, which table counts are feasible, and the seeded search
over them — plus `fitsSomeTable`, the relaxed pool predicate that mode draws with.
Logic, like `draw-pool.js`, and it runs in the **third** direction again: the
server computes the proposals once and persists them, while the builder screen
rescores every table live as people are dragged between them. So nothing is
validated across the boundary and nothing 400s — a drifted copy simply makes the
screen disagree with the recommendation it is showing, telling a group that a
table they just edited is worse (or better) than the one the server proposed, with
no error anywhere. The threshold `VIOLATION_MAX` is the sharpest single value in
it, and it is **coupled to the vote scale**: it is the bottom two rungs of the
1–5 scale, so changing the scale moves it in the same change. #909 is the worked
example — it removed the 0 the scale had carried since #797, which was a rung
`VIOLATION_MAX` was already covering, so the value stood while the sentence
justifying it moved up one.

`fitsSomeTable` lives here rather than beside `fitsPlayerCount` for a reason that
is structural rather than editorial: these are classic scripts over one global
lexical scope, so two files cannot both declare `DEFAULT_MIN_TABLE_SEATS`, and every
other user of that constant is in this file. `draw-pool.js` carries a pointer
comment to it so a `grep` for the pool predicates lands on both.

Since #1730 the minimum table size is a per-session choice (2–6, default 3), and
the default, the bounds and the reader `minTableSeatsOf` live here too: the draw
schema (`lib/draw-filters.js`), the split validation (`lib/session-split.js`),
the setup stepper and the builder all read them from this one file, so the
stepper cannot offer a value the server 400s and the builder cannot accept a
table the server refuses.

**The tenth is `public/js/session-outcome.js`** (#796): `sessionOutcome`, what
became of a session — `open`, `played`, `cancelled` or `split`. It is the
`session-log.js` direction (the server writes, the client renders) with the
validation removed entirely: sixteen sites branched on `session.cancelled` to mean
"this evening did not happen at one table", and a parent split across several
tables is neither played nor cancelled, so **every one of those sites failed
silently** — the Chronik drew it with the played icon, the hub offered to resume
it, the share text described an evening nobody played, and the recommender learned
that this round routinely plays twelve-handed. Nothing throws at any of them.

`split` is derived from the presence of child session ids rather than stored as a
third boolean, so a flag can never disagree with the links the same screens render
— the `sessionOutcome`-not-`s.cancelled` discipline is the whole rule, and it is
the shape `.claude/rules/active-games-filter-sites.md` exists for one entity over.

**#1038 added `ENDINGS`, `sessionEnding` and `ENDING_LABELS` to the same file**,
and it runs in **two** directions at once, which is why it belongs here rather
than beside `sessionOutcome`. `ENDINGS` is the plain offer/validate half — the
results screen renders one chip per value, `lib/routes/sessions.js` validates by
membership — while `ENDING_LABELS` is the `session-log.js` inversion: the server
stores the value, five screens render it, and an ending with no phrase renders
as **nothing at all**, so a winnerless night would silently lose its line.

Its own trap is the one the ninth instance warns about in another form: the
ending and `winnerIds` are **mutually exclusive**, and the exclusivity lives in
three places that fail differently — the route 400s on both at once, the
backends DELETE the key on any finish that does not carry one, and
`sessionEnding` lets winners outrank a stored ending. Only the middle one is
load-bearing for the UI: the results screen has no save button, so every winner
chip re-POSTs the whole result, and without the delete a recorded ending would
survive underneath a recorded winner with nothing on screen saying so.
**The eleventh is `public/js/avatar-policy.js`** (#841): what an account profile
picture may be — the upload byte cap, the stored square, and the accepted types.
The plain value half of this rule, like `EXPANSION_TITLE_MAX`: the Konto picker
*offers* them (the file input's `accept`, the pre-flight size check, and the
error line that states the limit in prose) and the server *validates* against
them (`lib/upload.js`'s avatar multer instance, `lib/avatar.js`'s pixel ceiling).

Its trap is that the two sides fail in **opposite directions**, so neither drift
looks like the other. A client cap larger than the server's produces the palette
bug exactly — the picker accepts a file the route then 413s. A client cap
*smaller* than the server's produces no error at all: the picker simply refuses
a picture the server would have taken, and the user reads it as their photo being
too big. The prose message takes `{mb}` derived from the shared constant for that
reason — a hand-written "at most 5 MB" is a third copy, and it is the one that
states a number nobody re-checks.

Note what deliberately did **not** join it: `AVATAR_SIZE` is *used* by the server
only. It lives here because it is the same decision as the cap — what we store —
and splitting one policy across two files to keep this one purely bidirectional
would be tidiness at the cost of the thing being findable.

**The twelfth is `public/js/cover-policy.js`** (#867): what an uploaded game
cover may be — the upload byte cap, the ceiling on the stored long edge, and the
output format. The plain value half of this rule and the direct sibling of
`avatar-policy.js`: the two paste sites *offer* the cap (the pre-flight check on
the blob and the message that states the limit) and `lib/upload.js` /
`lib/cover.js` *validate* against it.

Its trap is that the two constants fail in **different directions**, so neither
drift resembles the other. `COVER_MAX_BYTES` is the avatar case exactly — a
client cap above the server's produces the palette bug (the zone accepts a paste
the route then 413s), one below it silently refuses a cover the server would
have taken. **`COVER_MAX_DIM` no longer has a second reader at all** — corrected
in #941. It used to be justified by the admin backfill's `coverIsCurrent`
deciding against the value `lib/cover.js` writes; #941 removed that backfill (an
object can only reach the store re-encoded now, so the button could report
nothing but "nothing to do") and `coverIsCurrent` with it.

It STAYS in `cover-policy.js` regardless, and the reason is the file rather than
the constant: `COVER_MAX_BYTES` beside it is genuinely shared, so the module is
not going anywhere, and moving one of a pair of cover limits into `lib/cover.js`
would put the two halves of the same policy in two places — which is the drift
this whole document exists to prevent, spent to save nothing. Read it now as a
single-reader constant that lives with its sibling; if `COVER_MAX_BYTES` ever
stops being shared, move both. The message takes `{mb}` from the derived
`COVER_MAX_MB` for the reason `avatar-policy.js` gives: a hand-written "at most
5 MB" is the third copy, and it is the one that states a number nobody
re-checks.

Note what deliberately stayed **out**: `.claude/rules/cover-image-storage-backend.md`'s
`/uploads/<key>` path shape, and `cover-size.js`'s `COVER_THUMB`/`CARD`/`HERO`
render widths. The latter look like they belong — they are about cover sizing and
they bound `COVER_MAX_DIM`'s justification — but nothing validates them across the
boundary: they are the frontend's own render-time choice, and the server has no
opinion about them at all.

**The thirteenth is `public/js/vote-score.js`** (#893): the Spielwirbel-Score —
what a SET of votes on a game is worth, once a veto counts for more than its
numeric distance. Logic, like `draw-pool.js`, and it earns the shape because
*nothing* is validated across the boundary. The client renders every
score (Regal pills, the detail ring, session results, Pokale) and the server
weighs the same votes in `lib/recommend.js`'s taste profile and in
`lib/session-split.js`'s table proposals, so a drifted copy makes two screens
state a different number for one game with no error, no 400 and no blank.

Its trap is that the curve has **two consumers with different arithmetic**, and
only one of them is obvious. `scoreRatings` is the mean of `tileValue` over a
game's votes; `tableFeedback` in `table-split.js` sums `tileValue` over a
table's seats. Those must move together — the whole point of #893 was that the
single-table results screen and the multi-table objective had been applying
*different* value judgements to the same evening — so `table-split.js` takes
`tileValue` as an **injected** parameter with **no default**. A default would
hand back a plausible, confident, differently-scored split with no error
anywhere, which is this rule's failure mode expressed as a seating chart.

**#914 gave it a second input shape, `scoreTally`, and the reason is the trap
above seen from the other side.** The Discover podium (`lib/public-stats.js`)
ranks cross-tenant games on this score, and the aggregate feeding it is that same
SQL. Summing `TILE_VALUE` there would have hand-restated every one of its
numbers in the one place that can never require them — and this file's own header says those
numbers are *expected to be retuned*, so the copy would silently freeze the
public podium on the old curve while every other screen moved. It is the palette
bug with the blast radius pointed at the logged-out landing page.

So the aggregate reports a **per-tile histogram** — `count(*) FILTER` per tile,
which is pure *scale* and carries no curve at all — and `scoreTally` applies the
curve in JS. `scoreRatings` is now expressed through it, so the two shapes cannot
disagree. The generalisable move: when a boundary cannot take the shared
function, push the boundary **down** to something the function still owns, rather
than copying the function across it. `test/public-stats.test.js` proves the
ownership the only way that survives a retune — it changes `TILE_VALUE` in place
and asserts the published score follows, where a spec pinning a literal would
pass just as well against a SQL copy.

**#894 added a second half to the same file — the SHELF scope — and with it
`playCounts`, which is the plainest instance in this whole inventory.** That
function counts how often each game was put on the table; it was written in
`lib/recommend.js` (#778) and now lives here because the Regal's shelf score
counts a game's plays (as picks, since #1721) and the recommender's `W_PLAYS` bonus divides
by the round's most-played. Nothing validates that across the boundary and
neither side 400s, so a drifted copy would simply make the shelf and the
recommender disagree about how often a game was played — a number one of them
prints. `lib/recommend.js` re-exports it so every existing caller and spec is
untouched.

The shrinkage half (`PRIOR_DEFAULT`, `PRIOR_EVENINGS`, `PICK_VALUE`,
`eveningEvidence`, `shelfScore`, plus the recommender's per-vote `SHRINK_M` /
`shrinkScore`) is the `draw-pool.js`
direction — shared logic — and it reaches **six** consumers, which is why it had
to be one file rather than a rule people remember: `game-stats.js`'s
`roundScoreIndex` (the Regal pill and sort, the detail ring, the retirement
banner), `recap.js` via an injected lookup (the Pokale best/worst card),
`period-recap.js` via two more injected functions (the Chronik's per-period
card), `lib/recommend.js`'s `buildShelfIndex`, and — since #928 —
`lib/public-stats.js`'s `bestRated` podium. The Chronik case is the one
worth knowing: #914 had *just* finished making its „Bestbewertet" card and the
all-time card share one arithmetic, and shrinking only the all-time one split
them again within the same release — caught by
`test/chronik-period-recap.test.js`, which compares the two rendered numbers
rather than trusting either.

**#928 removed the shelf-relative prior entirely, and the shape of the fix is
this rule's own argument taken one step further.** `roundPrior` and
`PRIOR_MIN_GAMES` are gone, and `shelfScore` no longer takes a prior at all: it
is the constant `PRIOR_DEFAULT`, worth one evening since #1721, against that
game's own evenings and plays. Sharing a *function* while each caller supplied its own prior — which
this paragraph used to defend — still let two surfaces print one label
(„Spielwirbel-Score", on the same 0–5 ring) for two different quantities, and
they did: the Regal shrank toward its own shelf while `/entdecken` applied the
raw curve with no prior at all. Removing the parameter makes "which prior did
this screen use" **unrepresentable**, which is strictly stronger than sharing
the function. `test/vote-score.test.js` asserts the ARITY for that reason —
an equality between two rounds is satisfied by a shelf-relative implementation
handed two similar shelves, where `shelfScore.length === 3` fails the moment a
prior parameter comes back.

The one remaining caller-supplied prior is `shrinkScore`, which is the
arithmetic rather than the policy: `lib/recommend.js` legitimately shrinks
toward `PRIOR_DEFAULT` with **no** play lift, because the play signal already
reaches its profile through `W_PLAYS` and applying both would count it twice
(stated in `gameAffinity`'s comment with the measurement behind it, #894 §0).
Its own `UNRATED_EQUIV` floor went with #928: it existed only to stop a
collapsed shelf prior from ranking one „😐" vote below no vote at all, and a
constant 3 is above that break-even by construction.

The Discover podium is the sharpest instance in this file of the trap named
under `vote-score.js`'s curve half, one layer over: `lib/public-stats.js` can
`require()` the shared module, but the Postgres aggregate feeding it cannot —
so the play term needed an **all-time** play count the aggregate did not carry
(`plays.week/month/year` only — renamed from `d7/d30/d365` in #964, when the
three became calendar periods rather than rolling day counts). Rather than
restate the lift in SQL, the aggregate
grew a `plays.all` column in both backends and the arithmetic stays in JS. Same move
as `scoreTally`'s histogram: when a boundary cannot take the shared function,
push the boundary **down** to something the function still owns.

**#1721 pushed it down once more, to the EVENING.** The shelf score counts
rated evenings, so the aggregate also returns one per-tile histogram per
(game, session) — `ratings.evenings` — and `lib/public-stats.js` scores each
through `scoreTally` and folds them with `eveningEvidence`, exactly as the
Regal does. Both backends sort the list through `lib/repo/tile-histograms.js`,
so the floating sum is bit-identical whichever one built it; the repo contract
pins that two votes cast on one evening are ONE entry.

**What the SQL still restates is the definition of a play, and it drifted once**
(#1329). `plays.all` counted *finished* sessions — right for the „Dauerbrenner"
card — while the Regal's `playCounts` counts every **non-cancelled** session with
a `chosenGameId`, finished or not. So the score now reads its own `plays.lift`
column, and the one thing guarding the two spellings is the repo contract's
fixture with an **open** evening in it (`publicGameAggregates`, the calendar case
and the lift case). A fixture of finished plays only is green against either
definition.

Two neighbouring values deliberately did **not** join it. `VIOLATION_MAX` stays
in `table-split.js`: it is a threshold on the *tile* scale, not on the score, and
it is already coupled to the vote scale there. And `LOW_SCORE` in
`retireRecommendations` (game-stats.js) stays there — the client never states it
and the server has no opinion about it, so it is a render-time choice like
`cover-size.js`'s widths rather than a shared contract.

**The fourteenth was the round design registry** (#953) — every palette and
world a round could pick, which `lib/demo-seed.js` required to build the three
seeded rounds' stored designs. The flip (#1202) retired it with the designs
themselves; the demo now seeds a marker index per round, and what a retired
design still decides — the marker it maps to — lives in `round-marker.js`
(the twentieth, below). Its lesson is the twentieth's too: a lookup that falls
back silently for an unknown id must be fed from the registry, never from a
hand-copied value, or the drift renders a plausible default with no error.

**The fifteenth is `public/js/provider-info-fields.js`** (#717/#724, moved from
`lib/` by the 2026-09-08 audit): WHICH provider-sourced fields a game carries and
what counts as a stored value. Both repo backends, the games route, the import
copier and the lazy backfill `require` it, and the client's `wantsGameInfo`
(`game-info.js`) now asks it too — that predicate decides whether a detail page,
the hot-seat wizard or the shelf refresh should request provider info at all. It
used to be a hand-copied list of the seven names with a "keep them together"
comment and a third copy in `test/game-info-view.test.js`; a field the server
counted and the list did not would have made every open of the detail page, the
setup screen and the Regal POST `…/provider-info` for a game that can never
complete, with no error anywhere. Its two guards carry a `Provider` prefix
because a classic script's top-level `const` is a global. Since #1505 it also owns
`BGG_UNCREDITED` and `creditedDesigners`: BGG's `(Uncredited)` sentinel is
STORED (so an uncredited game completes) and dropped by every reader — the
detail page and vote sheet, the Steckbrief and `lib/recommend.js` — through that
one helper, so no reader can treat the sentinel as a prolific designer.

**The sixteenth is `public/js/member-stats.js`** (#1089): `memberStats`, one
member's whole record in one round — sessions joined, wins, win rate,
average rating given, favourite and strongest game. It is the `draw-pool.js`
direction taken as far as it goes: not a value and not a predicate but a whole
derivation, shared because the account profile (`/u/:username`) shows the SAME
statistics summed over every seat an account holds, and a second implementation
would let the member page and the profile state different numbers for one person
— each labelled „Siegquote", neither wrong-looking, with no error anywhere.

It carries the trap that this direction of sharing creates, and it is worth
stating because the obvious fix is forbidden here: `memberStats` reads four
siblings off the shared global scope (`sessionEnding`, `isContestSession`,
`sessionPartyGroups`, `isNameableGame`),
and **a public/js file cannot require() a sibling**. So they are **injected** as a
`deps` object, the shape recap.js and period-recap.js already use,
with the browser falling back to the globals when the argument is omitted. That
fallback is safe only because the failure is loud in the other direction: under
Node the globals do not exist at all, so a caller who forgets `deps` gets a
`ReferenceError` on the first call rather than a second, quieter code path.

The function also returns raw material the member page never reads — the two
contest counts, the two rating totals, and a per-game breakdown. That is
deliberate and is what keeps the aggregate honest: a win rate cannot be averaged
across seats and a rating mean cannot be un-weighted, so the account-wide figures
are recomputed from counts rather than from the per-seat rates, and the favourite
game is picked once over the merged set rather than once per round.

It also exports **`bestGameValue`** and its strength **`BEST_GAME_PRIOR_PLAYS`**
(#1715, replacing the 2026-09-22 play floor `BEST_GAME_MIN_PLAYS`): what
„Stärkstes Spiel" ranks by — a game's win rate pulled toward the member's own
rate. The member page ranks per round with it and `lib/user-stats.js` ranks the
MERGED per-game totals with it, so a hand-copied formula would let the two name
different games with nothing red. The one input that differs is the PRIOR: the
seat's rate on the member page, the merged account rate (never an average of
seat rates) on the profile.

**The seventeenth is `public/js/error-report.js`** (#1149): `CLIENT_ERROR_KINDS`,
the fault kinds a browser may report, plus `CLIENT_ERROR_MESSAGE_MAX` and
`isClientErrorPathShape`. The client OFFERS them (the two window handlers and
the six explicit call sites) and `lib/routes/client-error.js` VALIDATES against
them, so it is the plain shape — but its failure direction is the one worth
naming: a drifted server copy 400s the report, so the **fault the report was
about stays invisible**, which is the exact condition this whole feature exists
to end. A copy would silently restore the blind spot through the mechanism built
to remove it.

`isClientErrorPathShape` is the sharpest thing here and is not a value at all.
The reporter sends the route SHAPE rather than `location.pathname`, because a
client path carries round, game and member ids — and one carries a live
credential, the shared vote link's token (#652). The server therefore validates
with the **very function that produced the value**: a shape is exactly a string
that is its own shape, so there is no second regex to drift out of sync with the
route table. Generalise that rather than the constant: **where a client
normalises a value, share the normaliser and validate by idempotence**, instead
of sharing the value and writing a pattern for it at the far end.

**#1515 added `redactCapabilityPath`**, the same idea for the feedback form,
which keeps a real path (the operator wants the screen) but must not store a
vote or invite link's live token: `core.js` applies it to the link it opens and
`lib/routes/contact.js` again before storing, since the form is public.

Note what deliberately did **not** join it: `uaEngine` lives in
`lib/observability.js`, because the engine is derived **server-side** from the
request's own header and the client never sends one — it is not shared at all,
and putting it here would export a function with no second reader.

**The eighteenth is `public/js/vote-path.js`** (#1170): `votePath`, the path a
shared vote link lives at. It is the only entry where neither side *validates*
anything — both sides BUILD. The client builds the URL it hands around
(`views-session-live.js` via the share sheet, `router.js` when it reflects the
page), and since #1170 `lib/routes/sessions.js` builds the same URL to draw the
QR code people scan off a phone at the table.

That symmetry is what makes a copy here worse than usual, not better: a drifted
server copy would render a *perfectly valid* code leading to a 404, and nothing
in the app could see it. The route is client-side, so no server test resolves it;
the picture is correct as a picture; and the only instrument that reports the
failure is a phone in somebody's hand on a real evening. Where the palette bug
surfaced as a 400 the same day, this one would surface as „der Code geht nicht"
weeks later, with no way to tell which half was wrong.

**The nineteenth is `public/js/designs.js`** (#1184): the USER design registry —
which designs an account may wear, each one's page/accent/scheme and override
stylesheet, the `enabled` gate and `FACE_DESIGN`. `lib/app.js` requires it so
`GET /api/config` can report the selectable ids; since #1186
`lib/routes/account.js` validates `PATCH /me { design }` and
`POST /design-chooser-seen` against the same list, `lib/demo.js` writes
`FACE_DESIGN` at mint (Der Tisch since the flip, #1202), `lib/faq.js` and `lib/legal.js` stamp `FACE_DESIGN`
onto the standalone pages' `<html data-design>` (#1198), and `lib/me-projection.js`
RESOLVES the stored id against it on the way out (through `lib/account-design.js`
since #1201, which the operator's design tile shares) —
the half worth knowing, because `applyDesign()` on the
client is deliberately policy-free, so a projection that merely echoed the
stored value would put a design built on a dev instance onto a production page.
It also carries `DESIGN_CHOOSER_REVISION`, which the server stamps and only the
client compares (the `news.js` split).

It is the plain offer/validate shape, but the **gate** is what makes the copy
dangerous rather than merely untidy: whether a design exists is decided
server-side (`production` → `enabled` only), so a hand-copied client list would
let the picker offer a design the server refuses, and — far worse in the other
direction — a hand-copied *server* list would advertise an unfinished design on
the live instance, which is the one thing `enabled` exists to prevent. Neither
drift errors: the first 400s a request the UI thought was valid (the palette
bug), the second simply ships a half-built look to real users.

Its own trap is that the flag is a **parameter, not a read of `process.env`**.
This file runs in the browser too, where `NODE_ENV` does not exist, so
`selectableDesigns()` takes `{ production }` and the caller supplies it —
`process.env.NODE_ENV === 'production'` in `lib/app.js`, and nothing at all on
the client, which learns the answer from `/api/config`. A convenience default
that read the env would silently report the *dev* set from a production server
in any context where the var is unset, which is precisely the direction that
leaks an unfinished design.

**Since #1199 its rows also carry `marks`** — each design's app icons, favicon,
apple-touch icon and link-preview image — and `lib/web-manifest.js` is a third
backend reader: `GET /manifest.webmanifest?design=<id>` answers only for an id
`isSelectableDesign` accepts under the same `{ production }` flag, so the gate
above is also what keeps an unreleased design's icons off a live install
(`.claude/rules/design-marks-follow-the-face.md`).

Note what deliberately stayed **out**: the design's *colours* are here, but its
layout is in `public/css/designs/<id>.css`, which no backend reads at all — and
must not grow colour tokens, because the contrast suite resolves them from this
registry (`.claude/rules/design-stylesheets-are-shell-assets.md`).

**The twentieth is `public/js/round-marker.js`** (#1187): a round's colour
marker — `MARKER_COUNT`, the legacy design-id → index table, the id hash that
assigns one at creation, and `resolveMarker`. Both repo backends require it to
stamp `marker` in `createRound`, and `lib/routes/marker.js` validates `PATCH
…/marker` against the same `MARKER_COUNT`; the frontend loads it as a
shared-scope script.

Its trap is the one the design registry next door does not have: here the client
and the server really do **write the same number**, so a hand-copied bound would
fail in the *quiet* direction. A server that still said 8 while a design set grew
would accept an index no design can render, and the four surfaces would paint
`undefined` — no 400, no error, just an uncoloured round. Hence `MARKER_COUNT` in
the schema rather than `.max(7)`, and hence the whole file being dependency-free:
since the flip (#1202) it resolves a retired design itself, from the stored
blob alone — the design id, or a pre-#903 page hex through `LEGACY_PAGE_DESIGN`
— so it stays requirable from Node with no registry beside it. The two tables
are the historical record of sixteen designs that no longer exist in code:
change an entry and every legacy round mapped through it changes colour.

**The twenty-first is `public/js/member-active.js`** (#1006, required
server-side since #1328): `activeMembers`, which seats are still playing.
The session setup screen offers only those seats, and
`lib/routes/saved-filters.js` stores only those in a saved filter's
`memberIds`. It is the logic half again, in its smallest form — a one-line
`!m.retired` — and that is exactly why it is required rather than restated: a
hand-written copy on the server would be "obviously the same" until a second
off-the-table state joined `retired`, and then a saved filter would keep a seat
the screen no longer offers, which the setup screen would silently drop on use
with nothing to say why.

**The twenty-second is `public/js/achievements.js`** (#1387): the Abzeichen
catalogue and its derivation — `roundBadges`, `newSince`, and `accountBadges`,
which `lib/user-stats.js` requires for the account tier on the profile. The
`member-stats.js` direction again (a whole derivation, not a value), and for the
same reason: the Spielerkarte's Sessions/Siege/Runden marks must count from the
very totals the same card prints, so the server computes them once rather than
the client re-deriving a second „Siege". `accountBadges` needs no injected
siblings, which is why the server can call it bare; `roundBadges` takes the
memberStats-style `deps` and, under Node, throws without them. **#1389 gave it
a second backend reader, `lib/feed-events.js`**, which validates a
`badge_earned` feed row's key and tier against `BADGE_CATALOGUE` — the value
half this time: a hand-copied key list would drop a real mark silently, or let
a free-text `title` through into a friend's feed.

**The twenty-third is `public/js/guide-paths.js`** (#1171): `GUIDE_SLUGS` and
`guidePath`, where the „Was spielen wir heute?" guide lives in each language.
Like `vote-path.js` both sides BUILD rather than validate — `lib/guide.js`
serves and cross-links the nine pages from it (canonical, hreflang, sitemap
expectations in `test/seo.test.js`) and the landing screen links the reader's
own language from it. A hand-copied client list would link a path the server
answers with the SPA shell — a 200, so nothing anywhere notices. Its own trap is
encoding: the Korean slug is Hangul, so every machine-read use goes through
`encodeURI` (`encodedGuidePath`), and the router matches the ENCODED form,
because that is what `req.path` holds. A slug, once published, is permanent:
nothing redirects an old one.

**The twenty-fourth is `public/js/cover-size.js`'s `COVER_UNSAFE_RE`** (2026-10-04):
the characters a cover URL may never carry. `lib/providers/index.js` requires it
for `providerCoverUrl`, the store-time check every hotlinked cover passes, and
`coverUrl()` in the same file applies it at RENDER time, returning `''` for a
stored value that fails it. The render half is the reason it had to be one
constant: a stored value is only made inert if both halves refuse the same set,
and a value saved before the list last grew can only be caught on the way out —
there is no migration code (CLAUDE.md). It sits in `cover-size.js` rather than
a file of its own because `coverUrl` is its client reader and a public/js file
cannot require() a sibling. `test/cover-size.test.js` walks every ASCII
character through both entry points, so a hand-copied second list fails there.
Two consequences for whoever edits it: a `COVER_RESIZERS` row whose query joins
parameters with `&` now fails that spec's sized-URL check, and the render
widths beside it (`COVER_THUMB`/`CARD`/`HERO`) are still client-only —
the twelfth entry's "stayed out" note about them still holds.

**The twenty-fifth is `public/js/recap.js`** (#1089, #1147): `isNameableGame`,
which games a statistic may NAME as a favourite or a strongest game — a retired
one may not. `lib/user-stats.js` injects it into the account-wide `memberStats`
fold, and `lib/user-plays.js` withholds a retired game's rating from „Dein
Rückblick" by it (the play itself still counts), so the profile and the round's
own Pokale and member pages cannot disagree about whether a game the round has
retired still counts as someone's favourite. It was required from
#1089 on and listed only on 2026-10-04: until then the inventory test matched a
substring, and the word „recap" already stood in unrelated prose here, so the
missing entry stayed green (`.claude/rules/source-scanning-guards-enumerate-shapes.md`).
The test now matches entry headings of this shape only.

**The twenty-sixth is `public/js/played-on.js`** (#1616): the day a session
was played when it is not today. The client turns a picked calendar day into an
instant (`playedOnInstant`, 20:00 LOCAL, capped at now) and offers
`PLAYED_ON_MIN` as the date input's floor; `lib/routes/sessions.js` validates
the submitted instant with `normalizePlayedOn` from the same file. The plain
offer/validate shape — a drifted server floor or skew would 400 a date the
picker offered — with one property the others lack: the conversion that makes
the stored value correct runs where the ZONE is known, which is only the
client, so the server validates a shape and a range and never converts. Its
`toISOString` normalisation is load-bearing beyond tidiness: both backends
order a round's sessions by the raw `createdAt` string (`public/js/session-order.js`),
and an offset-carrying stamp would sort out of place among `Z` ones.

**#1629 added the optional time and the date-only marker to the same file.**
`playedOnInstant` takes an `'HH:MM'` (no time = the 20:00 stand-in), and
`isDateOnlySession` decides whether a session's stamp is shown with its time:
the stored `dateOnly` boolean wins, and without one a `logged`/`redated` entry
in its log means date-only (every session hand-dated before the marker). Both
repo backends answer the home summary's `openSessions[].dateOnly` from it — the
JSON one by requiring it, the Postgres one by restating it in SQL, pinned
branch by branch in the repo contract — and every client surface prints a
session's date through `fmtSessionWhen` (`i18n.js`), which reads it.
`requestedDateOnly` is the server's reading of a request: only an explicit
`false` means a time was entered, because a pre-#1629 client sends no flag.

**The twenty-seventh is `public/js/session-order.js`** (#1616, moved from `lib/`
by #1622): the two orders a round's sessions are read in. `sortSessionsByDate`
is what both repo backends apply when they assemble a round (chronological,
insertion order on a tie); `newestSessionsFirst` is what every newest-first
reader uses — the JSON backend's `lastPlayed`/`openSessions` summaries and a
dozen frontend lists. It is logic rather than a value, and it earns the shape
because the failure is a plausible wrong ORDER: a descending comparator written
inline keeps tied stamps in their ascending insertion order, so two sessions
logged for one past day (both 20:00 local) listed the first-entered one on top,
with nothing red anywhere. Postgres cannot require it and restates the tiebreak
as `ORDER BY createdAt DESC NULLS LAST, seq DESC` (a bare DESC puts an undated
row first); the repo contract pins both backends against a tied and an undated
fixture. `hub-insights.js` takes it injected as
`deps.newestFirst`, the shape that file's header explains.

**The twenty-eighth is `public/js/point-records.js`** (#1630): `POINTS_MIN`,
`POINTS_MAX` and `isValidPoints`, the bounds a player's points may take on a
finished session. The plain offer/validate shape — the points sheet accepts what
`PUT …/sessions/:sid/scores` accepts, so a drifted server copy would 400 a value
the sheet let through. Named "points" rather than "score" on purpose:
`vote-score.js` already owns `SCORE_MIN` in the same global scope, and a second
meaning under one word is how a reader picks up the wrong one. **#1631 gave the
derivation a server reader**: `memberPointRecords` is what `lib/user-stats.js`
folds into the profile's account-wide Bestleistungen, what the member page lists,
and what the two record Abzeichen count (injected into `achievements.js` like its
other siblings) — so a page, a profile and a badge cannot disagree about which
records a member holds. A hand-written server copy would let the profile name a
best the member page does not. **#1780 added scoring categories to the same
file**: `SCORE_CATEGORY_MAX`/`SCORE_CATEGORY_NAME_MAX` and `mergeScoreCategories`
are what the editor offers and what `PATCH …/games/:gid` stores (via
`lib/routes/games.js`), and `parseScoreParts`/`consistentScoreParts` are what the
grid sends and what `PUT …/scores` accepts — a breakdown must add up to its
total on both sides, so a server copy of the sum rule would 400 a sheet the
client let through. **#1787's `lib/game-categories.js` reads the same file**: the
locked-edit check bounds an operator base by `SCORE_CATEGORY_MAX`/`_NAME_MAX`,
and its overlay builds the effective sheet from `scoreCategoryList`, so a base
the editor could not have offered can never be confirmed.

**The twenty-ninth is `public/js/simple-mode.js`** (#1646): the „Einfacher
Modus" feature ids (`SIMPLE_MODE_FEATURES`, grouped as Konto renders them), the
`{ all, except }` predicate `simpleModeHides`, the normaliser and the two
toggles. Konto offers the ids, `PATCH /me` validates and stores
`normalizeSimpleMode`'s answer, `lib/me-projection.js` projects through it, and
both repo backends reduce the operator's per-feature figures with
`tallySimpleMode`. The plain offer/validate shape, with one property the value
half alone would not give: the stored value is a FORMULA input, not a list of
hidden ids, so an account that hid everything also hides an id added later —
and the admin card grows its line for that id with no edit, since its keys come
from this list. A hand-copied server list would silently drop the new id from
`except` (the route drops unknown ids on purpose, for a client a release ahead),
so a "keep everything except the new thing" account would lose its exception.

**The thirtieth is `public/js/bgg-links.js`** (#1638): `BGG_LINK_TYPES`
(our `category`/`mechanic`/`designer` keys mapped to BGG's own `<link type>` and
URL segment), the two request bounds, `bggLinkUrl` and the client's resolve
cache. Three backend readers: `lib/providers/bgg.js` maps a parsed link onto
our key through the table, `POST /api/bgg-links` (`lib/routes/bgg-links.js`)
validates its body against the bounds, and both repo backends clean their input
through `lib/repo/bgg-links-rows.js`, which reads the same table. The failure is
the silent kind: a type the parser stores and the client never asks about is a
table that fills and links nothing, and a client bound above the route's 400s
every heavy game's lookup, which the client swallows by design — the names just
stay plain text, exactly as before the feature, so nothing on screen says it is
broken.

**The thirty-first is `public/js/play-import.js`** (#1665): `IMPORT_SOURCES`,
`IMPORT_BATCH_MAX` and `IMPORT_KEY_MAX`, required by
`lib/routes/session-import.js`. The plain offer/validate shape: the client
builds keys up to the cap and splits a selection into batches of the size the
route accepts, so a drifted server bound would 400 the last batch of a large
import after the first had already been written. `IMPORT_SOURCES` is the
`importRef.source` vocabulary (`bgstats`, `bgg`, `myludo` since #1759), and a
source the route does not know is a whole import refused. A new source must
also join the operator panel's per-source figures (both repo backends), since
„importiert" is their sum. The parsers in the same file are client-only.

**The thirty-second is `public/js/tag-name-policy.js`** (2026-10-27 audit):
`TAG_NAME_MAX`, the longest name a round tag may have. The plain
offer/validate shape — every tag-name input renders `maxlength` from it and
`lib/routes/tags.js` validates create and rename against it. It was a literal in
the route and a hand-copied `30` in three inputs, pinned by a parity test that
read a fixed list of three files; the shelf's bulk sheet had copied the 30 in
too, unseen by that test, and the add-game sheet had no cap at all, so a long
name there came back as the route's English „Tag name is too long" in every
locale. `test/tags.test.js` now derives the input set from the placeholder keys
across all of `public/js`, so a sixth input joins the assertion by itself.

**The thirty-third is `public/js/csv-formula.js`** (2026-10-27 audit):
`CSV_FORMULA_LEAD`, the leading characters that make a spreadsheet run a cell
as a formula. Neither side offers nor validates it; both WRITE CSV with it —
`lib/csv.js` for the operator's downloads and `round-export.js` for a round's
export in the browser — and a set widened on one side only would leave the
other's files executable, with nothing red. `test/csv.test.js` and
`test/round-export.test.js` each sweep every ASCII lead through their writer
against the shared set.

**The thirty-fourth is `public/js/myludo-import.js`** (#1758):
`MYLUDO_IMPORT_MAX`, `MYLUDO_TITLE_MAX` and `MYLUDO_EXPANSIONS_MAX`, required by
`lib/routes/game-import.js`. The plain offer/validate shape: the parser refuses
a file over the row cap and the route bounds its body by the same number, so a
drifted server cap would 400 a whole shelf the preview had just offered. The
parser, the match suggestion and the body builder in the same file are
client-only.

**The thirty-fifth is `public/js/lookup-score.js`** (#1758): `foldTitle`, the
one title fold. The client folds to decide which Myludo rows the preview
reports as already on the shelf; the route folds to compute each unlinked row's
`titleKey`, and both repo backends fold the shelf inside `createGames` to skip a
duplicate atomically. Logic, and the failure is the quiet direction: a second
fold on either side (say, a plain `toLowerCase`) would let the preview call
„Café International" new while the write skips it as „Cafe International", or
the reverse — a game the user saw as present landing twice, with nothing red.

**The thirty-sixth is `public/js/session-duration.js`** (#1770): a played
session's minutes — `DURATION_MIN`/`DURATION_MAX` and `isValidDuration`, which
the results screen's minutes sheet offers and `PUT …/sessions/:sid/duration`
(and a logged create) validates — plus `settlePlayDuration`, the finish
transition's timer stamp, which BOTH repo backends run inside their session lock.
The value half is the palette shape; the logic half is the reason it is one file
rather than two copies of a three-line function: the floor
(`DURATION_TIMER_FLOOR`) and the "never over a recorded figure" rule decide what
lands on disk, so a backend that restated them differently would store a
different duration for the same evening, depending on `DATABASE_URL`, with the
repo contract the only witness. **#1874 gave the median server readers**, and #1876 made the
round setting „Spieldauer aus euren Sessions" decide whether they apply:
`roundPlaytimeIndex(round)` answers `null` while it is off and the
`roundDurations` Map (every game's median at once) while it is on, and that is
what `gamePlaytime` (draw-pool.js) takes. `lib/draw.js`, `lib/draw-filters.js`
and `lib/routes/vote-link.js` require it — so the draw, its filter options and
the shared ballot measure the same median the Spielepass prints, and only in a
round that chose it. A server copy that rounded, counted sessions or read the
setting differently would draw a game the setup screen's pot shows as too long,
with nothing red. It is passed as an argument because draw-pool.js cannot
require a sibling, and `gamePlaytime` throws when it is omitted (`null` is the
explicit "no round applies"). Since #1877 a reader that knows
tonight's table also passes `seats`, and the index resolves each game to its
median at exactly that seat count — bucketed by `sessionSeatCount`
(session-people.js, the third entry), which the server readers pass in as
`seatCount` because this file cannot require a sibling; omitting it THROWS under
Node. `lib/draw.js` and the setup preview must ask at the same count (none under
multi-table), or the preview promises a pool the draw refuses. `sessionsPlayTime` (the period recap's hours,
#1772) and `longestSession` (Pokale's „Längste Session") are client-only.

**The thirty-seventh is `public/js/vote-boost.js`** (#1830, replacing #1776's
`taste-share.js`): who recently played games they did not enjoy and by how much
(`memberBoosts`, `BOOST_STEP`), each member's favourites (`favouritesByMember`),
and a session's ballot weights (`sessionVoteWeights`). `lib/draw-boost.js` weights
the draw by it and `lib/session-split.js` the table proposals; the result screen,
the builder and the hint read the same functions. One file because the hint names
who has more say tonight and the result weighs exactly those ballots — a server
fold that ordered sessions, read the fallback rating or treated a split table
differently would boost someone the result screen does not, or split tables on
weights the builder then scores differently, with nothing red. Called with its
siblings injected as `deps` (`BOOST_DEPS` in `lib/draw-boost.js`, the one copy
the server passes), so a forgotten argument throws under Node rather than
computing something else.

**The thirty-eighth is `public/js/rating-faces.js`** (#1537, required by #1777
and #1830): `ratingRung`/`RATING_MAX`, the one rounding of a person's average to
a face. It decides what a FAVOURITE is (the top face) for the draw exactly as for
every screen that shows faces, and it is the rounding of the boost's fallback
rating (a member's earlier mean of the game they played); a server rounding of its
own would boost a member the result screen does not.

**The thirty-ninth is `public/js/purchase-price.js`** (#1773):
`PURCHASE_PRICE_CURRENCIES` and `PURCHASE_PRICE_MAX_CENTS`, which the game
page's price editor offers and `PATCH …/games/:gid` validates. The plain
offer/validate shape — a drifted server list would 400 a currency the select
offered. The currency list is the price feature's own
(`lib/prices/boardgameprices.js` `CURRENCIES`), which is what lets „Ins Regal"
take a wish's current price over; a currency added there must be added here
too, or that offer silently stops appearing for it. `costPerPlay` and `bestBuy`
in the same file are client-only and divide by `playCounts` (vote-score.js),
the shelf's own count, never a second definition of a play.

**The fortieth is `public/js/game-loan.js`** (#1775): a lent box —
`LOAN_TO_MAX` and `isLoanDay`, which the loan editor offers (the name input's
`maxlength`, the date input) and `PUT …/games/:gid/loan` validates, plus
`fitsLoanFilter`, the draw clause `lib/draw.js` applies and the setup screen's
pot applies to the same games. The value half is the palette shape; the logic
half is `draw-pool.js`'s argument again, with a default that matters: a lent box
is OUT unless the session sends a literal `includeLent: true`, so a drifted copy
on either side would make the pot promise a box the draw leaves out, or hide
one it would draw. `loanBorrowerName` (a seat's current name, else the typed
one) and `longLoans` are client-only readers that live beside them.

**The forty-first is `public/js/round-chat.js`** (#1781): `CHAT_MESSAGE_MAX`,
`CHAT_PAGE_SIZE` and `normalizeChatText`, required by
`lib/routes/round-messages.js`. The plain offer/validate shape — the composer's
`maxlength` and the route's cap are one number, and both measure the text AFTER
the same normalisation, so a composer that counted the raw `\r\n` input could
accept a message the route then refuses. `chatSegments` (the link splitter) and
`chatUnread` live beside them and are client-only.

**The forty-second is `public/js/challenges.js`** (#1779): the group challenge's
presets and bounds (`CHALLENGE_KINDS`, `CHALLENGE_N_MIN`/`MAX`, the deadline
horizon) with `challengeStartError`, which the start sheet offers and
`lib/routes/challenge.js` validates — the palette shape — plus the derivation
itself, which the route needs because the one thing it refuses (a second
challenge while one is RUNNING) is a derived state. A server copy that counted
plays differently would refuse a start the Pokale section offers, or allow one
while the screen still shows a challenge running. The route injects
`isActiveGame` (`opts.isActive`), since a public/js file cannot require its
sibling.

**The forty-third is `public/js/photo-policy.js`** (#1774): what a session photo
may be — the upload byte cap, the stored long edge, the output format and the
decoded-pixel ceiling. The direct sibling of `cover-policy.js` and
`avatar-policy.js`, and the plain value half: the result screen *offers* the cap
(the pre-flight size check and the toast that states it in `{mb}`), and
`lib/upload.js`'s photo multer instance and `lib/session-photo.js` *validate*
against it. Its cap is deliberately twice the cover's — a phone camera photo, not
a paste — so it must never be "tidied" into `cover-policy.js`: the two numbers
are separate decisions that happen to share a shape.

**The forty-fourth is `public/js/game-pitch.js`** (#1837): a game's pitch line —
`GAME_PITCH_MAX` and `gamePitchFrom`, which the game page's editor and the
add-game sheet check with and `POST`/`PATCH …/games` validate with. The plain
offer/validate shape, with one property worth naming: the length is counted in
CHARACTERS (code points), so the inputs carry no `maxlength`, which counts UTF-16
units — an emoji-heavy line would be cut short in the browser and accepted by
the route, the quiet direction of the palette bug. The counter states the cap
instead.

**The forty-fifth is `public/js/taste-vector.js`** (#1839): the taste-vector
math — `accumulate`, `normalize`, `prefixSums`, `attainable`, `cosine` and
`clamp01` — moved out of `lib/recommend.js` so the vote card's taste hint
(`vote-hint.js`) measures "similar" with the recommender's own arithmetic. Logic,
and nothing validates it across the boundary: a drifted copy would let the hint
call a game a match the recommender scores as a stranger, with nothing red. The
hint reads it through injected `deps` under Node, since a public/js file cannot
require a sibling. The measurements in its comments are the recommender's and
still bind both callers.

**The forty-sixth is `public/js/session-ratings.js`** (#1838): every rating a
session holds — a pre-play VOTE or a post-play „Wie war's?" VERDICT — as one
stream (`sessionRatings`, `personRatings`, `verdictOf`, `hasAnyRating`). Logic,
and the failure it exists to prevent is the silent one: a taste figure looping
over `session.votes` on its own simply leaves verdicts out, with nothing red.
The server's taste readers (`lib/recommend.js`, `lib/user-stats.js`,
`lib/user-plays.js`, `lib/draw-boost.js`) and the member delete guard
(`lib/routes/members.js`) require it, the client's read it off the shared scope
or take it injected, and `test/votes-read-sites.test.js` pins every remaining
direct `.votes` reader as ballot-only or storage. The SHELF score is the one
taste site that takes verdicts differently — as each seat's share of a play's
value (`playEvidence` in vote-score.js, the thirteenth) — so the Regal, the
Chronik and Discover (`lib/repo/lift-play-value.js`) share that too.

**The forty-seventh is `public/js/round-import-file.js`** (#1756): the round
export's format marker (`ROUND_EXPORT_FORMAT`, `ROUND_EXPORT_FORMAT_VERSION`,
`withRoundExportMarker`), the envelope check `roundExportProblem`, the caps
`ROUND_IMPORT_SESSIONS_MAX`/`ROUND_IMPORT_BYTES_MAX`, and `roundImportSessions`
— which sessions an import brings over. The export writes the marker and the
import reads it back on another instance, so a marker spelled twice would make
a release refuse its own files. `lib/round-import.js` requires it for the check,
the session fixed point and the route's byte limit; the browser uses the same
three to pre-check a picked file and to state the session count in the
confirmation, so the number the user approves is the number that lands.
`roundImportSessions` takes `sessionOutcome`/`sessionChildIds` injected (a
public/js file cannot require a sibling).

**The forty-eighth is `public/js/game-records.js`** (#1788): the
Spielwirbel-Rekord's three outlier checks, their thresholds, the quantile the
distribution check reads, and `swRecordMark`. `lib/game-records.js` runs the
checks in the scheduler's recompute; the result screen runs the SAME checks the
moment points are saved, for a score the recompute has not seen yet (it lags by
up to one tick). Logic, and nothing is validated across the boundary: a drifted
copy would announce „Neuer Spielwirbel-Rekord!" for a score the server then
holds back as an outlier — or say „Wird geprüft" for one it counts — with
nothing red. The ratio checks apply only while both numbers are positive; a copy
without that guard would hold back every below-zero score of a lowest-wins game.

**The forty-ninth is `public/js/owner-picker.js`** (#1898): `ownerPresetFor`,
who the add-game dialog pre-selects as owner. The MCP tool `add_game`
(`lib/mcp/write-tools.js`) sends the same default. Logic, nothing validated: the
create route stores the owners it is sent as the person's next default, so a copy
that drifted (or sending none) would silently rewrite that default.

**Each new instance must be named above.** `test/rule-enumerations.test.js`
asserts every `require('../public/js/…')` under `lib/routes/` and `lib/` appears
in it, because the list had already gone stale by one before anyone noticed. The
check reads only the `## The instances` section, so mentioning a module in this
file's own header — or in the rule beside it — does not satisfy it.
