# Features

What the app does, in detail. For a short overview see the
[README](../README.md); for how it is built see
[`architecture.md`](architecture.md).

- **Rounds** – a group with a name and any number of members. The home screen
  is a dashboard (issue #842): any **sessions still running** across all your
  rounds sit at the top as resume tickets — one tap back into the vote, or into
  the results screen if the vote is closed but the evening was never recorded —
  then the lobby of round cards (members, game/session counts, last result), then
  a row of tiles for the Freundeskreis, Entdecken and „Was ist neu". A lobby
  holding just one round of your own that has never been played adds a
  **„Nächster Schritt"** card under the grid — fetch the shelf from BGG, invite
  the others — in accounts mode (issues #1280, #1318). A new
  round is set up on a playful "seats around the table" screen, optionally
  importing the games list from an existing round. The **name can be corrected
  later** — click it on the round's Start screen (or in the desktop rail) and
  type, or, under Das Programmheft, edit the always-open Name field at the top
  of the round's Einstellungen (#1423); the change is noted in the Chronik, so on a shared round everyone can
  see who renamed it. Groups change, so a further
  seat can be added later from the "+" in the round's member strip. With accounts on, the seat at
  the head of that table is **yours** — the creator is seated automatically (opt
  out with "Ich spiele mit"), and on any other round a member page offers
  „Das bin ich" so your account can take its own seat. A claimed seat is what
  puts your name on your actions in the Chronik. A member who stops playing can
  be **removed from the round** on their own page — the same mechanism a game's
  „Aussortieren" uses, under deliberately different words, because the shelf's
  verb is the wrong register for a person: they leave the
  seating list, the teams, the standings and the trophies, while every vote,
  winner and team they are part of keeps counting — so no game's score moves.
  Bringing them back is one tap, and a seat created by mistake, with nothing
  attached to it at all, can be deleted outright instead.
- **Games** – each game has a title, a required player range (min–max), any
  number of custom round **tags** (see below), and an optional cover image (paste
  from clipboard or pick a file). A game's detail page can also record the
  **expansions the round owns** for it — ticked off the list BoardGameGeek
  already knows for the base game, or typed in by hand — so "do we still have
  Seefahrer?" is answered by the app. An expansion that seats more (or fewer)
  people widens the range the draw filters by, which is how the 5–6-player
  extension stops a six-person evening from hiding the game you own. An owned
  entry that widens the table says which sizes it unlocks for *that* game
  („Ermöglicht 6 Personen"), rather than repeating its own interval for the
  reader to compare in their head; one that changes nothing simply says nothing. A game can
  also record **which members own the box** — on the add sheet, on the
  BoardGameGeek import, and on the detail page — and the draw then skips a game
  whose owners are all staying home tonight, with the setup screen saying how
  many were left out for that reason. Somebody can also be **at the table without
  their shelf** — they came straight from work, or the evening is at someone
  else's place — and the setup screen offers a chip per seated member to say so;
  their boxes leave that one draw while they go on playing, voting and counting
  for teams exactly as before. A game with nobody recorded is never
  filtered, so a shelf nobody has marked up behaves exactly as it always did; the
  results screen names who is bringing the box — and names only the people who
  can actually produce it, skipping anyone who came without their shelf. A box
  can be marked **lent out** from its page's „…" menu — to a member of the round
  or any typed name, with the day it left — and the page then reads „Verliehen an
  Kim seit 3.11.", the Regal card carries a small marker, the Chronik records
  „verliehen" and „zurück" among the shelf changes, and the Kümmerliste lists a
  box that has been out for eight weeks. A lent box is **not drawn** unless the
  setup screen's „Verliehene Spiele mitwirbeln" chip is on (offered only while a
  box is out, and never remembered for the next draw); „Jetzt spielen" still
  offers it, marked. Moving or copying a game into another round drops the loan,
  and the round export carries it. When adding a
  game, the title field doubles as a **search-as-you-type lookup** against
  **BoardGameGeek**. Hits with the **same title** collapse into a **single
  row** — a game printed in several editions offers one entry to click rather
  than a dozen near-identical ones. Pick a
  suggestion to auto-fill the title, cover art and player range, and store a link
  back to the source page (shown on the game's detail
  view). The lookup is optional — manual entry works exactly as before, and the
  app degrades gracefully when the lookup is unreachable. If the title you type is already in the
  round, the sheet says so — separately for the shelf and for the archive — but
  never stops you saving it, since a second copy is sometimes exactly what you
  mean.
- **One sentence per game** (#1837) – a round can write a short line about a
  game in its own words („Würfel als Arbeiter, fies, 45 min"), at most 90
  characters on one line. It shows under the title on every vote card — the
  hot-seat wizard and the shared vote link, in every design — and on the game's
  page, where tapping it edits it; a game without one shows an invitation chip
  there instead, and the add-game sheet has an optional field for it. A game
  without a line renders its vote card exactly as before. It travels with a
  copied or moved game and is a column (`pitch`) in the round export's
  `games.csv`. Nothing is machine-written or taken from BGG; it is the group's
  own words, for people at the table who do not know the game.
- **„Auch in deinen anderen Runden ändern?"** (#1843) – every game detail is
  stored per round, so a group that keeps one game in several rounds would
  otherwise repeat each fix by hand. After a title, player range, playing time
  or pitch is saved on the game page, and the game is linked to BGG, the app
  looks for the same BGG game in the user's other rounds they can edit — their
  own and those shared with them — and offers a sheet listing each one with its
  current value → the new one. Rounds that held the old value are ticked,
  rounds that differ are listed unticked, and rounds already showing the new
  value are left out. Applying saves each ticked round through its own ordinary
  edit, so a round the user can no longer edit is refused for that round alone
  and the toast says how many went through. Nothing appears for an unlinked
  game or one no other round holds; skipping leaves the saved edit as it is.
- **„Könnte dir gefallen"** (#1839) – on a game a voter has never rated or
  played, the vote card can add one quiet line naming up to two games from the
  round that *they* liked and that share its mechanics, categories or designer
  („Könnte dir gefallen – wie Patchwork und Azul"). It follows whoever's seat is
  voting, appears only once that person has rated at least five games with BGG
  data, and never says anything negative or shows a number. It is worked out on
  the device from the round's own ratings and stores nothing. It is not shown
  on the shared vote link, which carries no round data and is opened without
  signing in.
- **Know what you are voting on** – a game linked to BoardGameGeek carries its
  community **complexity** (the 1–5 weight, shown to one decimal), its **playing
  time**, a **minimum age**, BGG's **categories** and **mechanics**, and its
  **designers** („Autor:innen" — BGG's `(Uncredited)` placeholder is never
  shown). Both
  voting screens — the hot-seat card and the shared vote link — show a small ⓘ
  next to the title that opens them in a sheet, and the game's detail page shows
  them as their own section, so a voter facing an unfamiliar game sees more than
  a cover. Playing time is shown as a **range** wherever the bounds differ
  (`20–600 Min.`), because that spread is what tells you a game is a campaign
  rather than a filler. A round can **correct the playing time by hand** on the
  game's page (tap the pill) when BGG's figure is not its own — a long setup, a
  variant, a slow table — or set one for a game BGG knows nothing about; the
  duration filter, the draw, both voting screens and the Regal then all use the
  round's number, the page notes „eigene Angabe · BGG: …" beside it, and one tap
  goes back to BGG's value. A later BGG refresh never overwrites the correction. Once a game has
  **two played sessions with a recorded duration** (#1770), its page adds the
  round's own typical length under the box figure — „Bei euch: ~110 Min.", the
  median rounded to 5 minutes, computed from the sessions (so deleting one or
  clearing its minutes corrects it). With the round setting **„Spieldauer aus
  euren Sessions"** on (Einstellungen, off by default, #1876 — it replaced #1874's
  per-game „Übernehmen"), every game that has such a median takes it as its
  playing time, ahead of BGG's figure and of a hand-set one: the duration filter,
  the draw, the hub's quick chips, both voting screens and the shared ballot, the
  Regal, the shelf profile and the export then use the round's median —
  recomputed on every read, so each new timed session moves it — and the pill
  notes „aus euren Sessions · BGG: …". A game with fewer than two timed sessions
  keeps its hand-set time or BGG's; a time typed while the median applies is kept
  and takes over once the setting is off. Where the app knows tonight's table — the draw
  and its setup preview, the vote cards of a running session and the shared
  ballot — it uses the median **at exactly that many seats** (#1877) when that
  seat count has two timed sessions of its own, else the overall median: a
  shared-seat team counts one seat, a split evening counts each table at its own
  size, and nothing is estimated between seat counts. A multi-table draw uses the
  overall median, since its tables do not exist yet. Once two seat counts have a
  median, the page's „Bei euch" lists them — „Bei euch: 2 P.: ~45 Min. · 4 P.:
  ~90 Min." — with the setting on or off. The setting travels with a round export
  and is never carried by a game copy. The recommender and the weekly quiz keep
  comparing BGG figures. BGG's **community rating** is shown on the detail page
  only, and never on either voting screen — a score next to a ballot anchors the
  vote. BGG's *rank* and *geek rating* are not imported at all, and neither is
  the game's **description** — publisher blurbs turned out to put readers off
  rather than help them decide, and playing time answers a real question in four
  characters. Games added before this feature fill in silently the next time
  their detail page opens or a session draws them; categories and mechanics stay
  in English (BGG has no translations), and designers keep BGG's spelling.
- **Pick the cover of your edition** – a board game is usually printed in a dozen
  languages, and the picture BoardGameGeek serves by default is rarely the box on
  your shelf. So wherever a game is linked to BGG you can open its **edition
  covers** and choose one: while adding the game, on its detail page, and for each
  game in the collection import. Editions in your own UI language come first,
  then English, then the rest; each tile names the edition and its year. The list
  is only fetched when you open it, and — like every other provider picture — the
  cover stays a link to BGG's own servers rather than a copy on this instance.
  The choice is **remembered**: the game's detail page names the printing under
  its cover („Ausgabe: Deutsche Erstausgabe · 2021"), and if the game is on the
  Wunschliste the price below is quoted for *that* box rather than for whichever
  edition matches the language you happen to read the app in. Picking a different
  cover moves both; pasting your own picture drops the label, since it no longer
  describes a BGG printing.
- **Import a BoardGameGeek collection** – filling a shelf one game at a time is
  the slow part of setting a round up, so link your BGG username once under
  **Konto** and the Regal can pull in everything you have marked as *owned*
  there in one go. You get a checklist to confirm — everything preselected, and
  the games already on your shelf tucked into a collapsed section below it, so
  the list you act on holds only what can actually be added — and the games
  arrive with their titles, player ranges, covers and a link back to BGG. Each
  row shows the cover it would import and lets you swap in a different edition's
  before you confirm. It is **one-shot and on demand** — never a background
  sync — and it needs no BGG password: a username is enough, and you can unlink
  it again at any time. Accounts mode only.
- **Import a Myludo collection** (issue #1758) – „Aus Myludo importieren" in
  the add-game sheet (Regal only) takes the JSON file Myludo exports of a
  ludothèque. The file is read **on the device and never uploaded**; only the
  games you pick are sent. Myludo's file names games by title and carries no
  BoardGameGeek id, so each game is searched on BGG and a match suggested —
  same title and year preselected, anything less certain marked to check — with
  its cover shown, and you can pick another hit or import it unlinked. A linked
  game arrives like a BGG import (BGG's cover, player range and metadata); an
  unlinked one keeps the file's player count and playing time. Expansions join
  their base game as owned expansions, matched by Myludo's product line or by
  title (a base already on the shelf counts too); one that matches no base is
  listed as skipped. Games already in the round are not imported twice. Works
  in every mode and in the guest demo — no account is involved. JSON only: the
  CSV and Excel exports pack players and scores into one field.
- **Provider cover art is hotlinked, not copied:** the picture is loaded straight
  from the provider's own servers rather than downloaded onto this instance,
  because re-hosting third-party box art on a public service needs a licence
  (issue #172). BoardGameGeek *does* grant one with its XML API
  token (#117), so BGG covers stay hotlinked only for want of an image-resizing
  pipeline. Your own uploaded covers are stored normally. One
  consequence to expect: if a store moves or removes an image, that cover stops
  showing. A linked game's cover editor therefore offers **"Titelbild von
  \<Anbieter\> holen"**, which re-asks the provider for the current picture —
  one click, whether the game lost its cover or never had one (issue #518).
  Details can be edited inline on the game's detail page. A game added by hand
  (with no source link) can be **linked to a provider after the fact** from its
  detail page: search BoardGameGeek, pick the match, and choose which differing
  fields (name, cover, player count) to take from it — the source
  link is always saved. A link can also be **removed again** from the same
  detail page if the match turns out to be wrong; a hotlinked provider cover is
  cleared with it (your own uploaded cover is kept). Games are never lost by accident:
  instead of deleting, they are **archived** — kept with a timestamp in a
  browsable archive and restorable any time. There are two archives, because
  the reason matters: **retired** ("Aussortiert") means the group wants rid of
  the game, **completed** ("Durchgespielt") means they finished its content — a
  campaign or a legacy box. Alongside them sits the
  **Wunschliste** — games the group wants but does not own yet, added by hand
  through the same add-game sheet or pulled in one shot from a linked
  BoardGameGeek **wishlist**. Wished **expansions** are first-class too — most of
  what a real wishlist holds is "you own Catan, you want Seefahrer" — and whether
  imported or added by hand, each one says which game it belongs to. A wish never turns up in a vote, a draw
  or any count of the shelf, because the group cannot put it on the table; "Ins
  Regal" moves it across the day they buy it, and that is when the round's
  Chronik and the Freundeskreis feed report it — wanting a game is not news,
  getting it is. "Ins Regal" on a wished expansion instead records it on its base
  game's expansion list, bringing that game along if the round does not have it
  yet, so the expansion widens what the game can be drawn at rather than becoming
  a box of its own that nobody can play. The shelf and these lists read as one
  collection: a **scope strip** — Regal · Wunschliste · Aussortiert ·
  Durchgespielt · Könnte euch gefallen, each with its count — heads the Regal
  and every list at every screen size, the current one marked, each a real
  link to its own page. A fourth list, **Gastspiele**, joins the strip once a
  guest has brought a game along (see *Guests*): those games stay off the shelf
  and out of every later draw, but the list and the game's own page lead with
  **„Jetzt spielen"**, so a box a guest brings again is played without a detour
  through the Start tab. From the list, the game's own page or the finished
  session's results they can also go **Ins Regal** — counted as an
  acquisition, like a wish — or **onto the Wunschliste**.
  Where the instance has it switched on (`PRICES_ENABLED`), opening a wished game
  that carries a provider link also shows **what it costs right now** — the
  cheapest in-stock offer including shipping via Brettspielpreise.de, with the
  time it was retrieved and a link out. The last price seen is kept: it appears immediately — led by its age
  („Preis von vor 3 Tagen") plus a checking note — while the current price is
  looked up, stands in when the price service is out, and is never passed off as
  current or shown past seven days. A lookup that settles on "nobody stocks
  this" says so instead of showing nothing. Which **edition** is priced follows
  the cover the round picked, so everyone in it sees one price for one wish;
  where it ships to and in what currency still follows each reader. No price
  history and no affiliate links of any kind.
- **Price alerts** – *accounts mode, where prices are on* (issue #680). Under a
  wished game's price, „Preis beobachten" sets an alert: tell me when this game
  costs at most X. The alert belongs to the **account and the game**, not to the
  wish — it shows on every wished copy of that game in any round, and it stays
  until its owner ends it. The account menu's **Preisalarme** lists every alert
  (threshold, the price last seen, shipping region and edition), lets you change
  or end one, and adds one by searching a game name. Prices are checked once a
  day; a drop to the threshold or below puts a message in the in-app inbox —
  never an e-mail — saying the price and when it was seen. Each dip is reported
  once, a further drop again, and a price rising back above the threshold arms
  the alert for the next dip. Up to 50 alerts per account
  (`MAX_PRICE_WATCHES_PER_USER`).
- **Weekly quiz** – *accounts mode, where the operator switched it on* (issue
  #743, `QUIZ_ENABLED`). Five questions a week about well-known board games,
  built from the BGG corpus: complexity, the box's player range and playing time,
  year, category, mechanic, designer, and a ranking duel between four games.
  Each answer is checked by the server the moment it is given and cannot be
  changed afterwards; the browser never holds the answer key of an unanswered
  question. **Wochenquiz** in the account menu and a home tile lead to `/quiz`,
  which also shows the week's leaderboard among the account's confirmed friends.
  A new round opens every Monday (Berlin time) and puts an inbox item — never an
  e-mail — in front of everyone who played before. The leaderboard leaves out a
  friend who hid their numbers (`statsVisible`). A guest demo cannot play — the
  round is the same for everyone and every answer reveals its key — so the demo
  and the logged-out landing page show a **teaser** instead: one real question
  with its choices and, in place of an answer, the way to register or sign in.
  A public **statistics and archive** page (`/quiz/archiv`, also logged out)
  publishes **percentages only** — never a player count, nor any absolute number
  one could be read off. The running week shows the share of answers right,
  overall and per question, its trickiest question so far and when the next
  round opens — never the choices or the key while it can still be played. Every
  closed week of the last year shows its questions, the right answer and each
  choice's share of the picks. No names; the totals are taken when a week closes
  and kept with the round for 52 weeks, the answers themselves only eight.
  Category, mechanic and designer
  names stay in BGG's English in every language: the data may not be modified.
  Beside those three lists the shelf offers **„Das könnte euch auch
  gefallen"** — games the round does *not* own, ranked against its own taste
  (each card carries its place, and on a wide screen they stand as tiles).
  The profile comes from the three things BoardGameGeek cannot know: which games
  this group actually rated well, which ones it keeps putting on the table, and
  how many people really sit at their table (seats, so a team sharing one hand
  counts once and a cooperative table counts everyone).
  That middle one matters most to a round that picks its games directly instead
  of voting: those evenings leave no ratings behind, so without counting the
  plays the app would know nothing about them. A game by a designer whose
  other games this round rates well gets a small lift, and only then — owning a
  designer's games the round is indifferent to, or dislikes, counts for nothing.
  Everything else — quality, complexity,
  mechanics, categories, designers, the community's verdict on player counts — comes from
  the local BGG corpus, and the two are joined by plain weighted arithmetic:
  no model, no AI, no outbound call, and every entry a real BGG row that cannot
  be invented. Each card says **why** it is there ("Ähnliche Mechaniken wie
  Wingspan und Terraforming Mars", „Am besten mit 4 Personen", „Von Uwe
  Rosenberg, wie Agricola"), and one tap
  puts it on the Wunschliste — or, with the **ban icon** beside it („Nicht
  interessiert"), takes the title off the list for good. That icon shows no
  text but is labelled for screen readers, so the card's actions fit one row on
  a phone. The dismissal belongs to the round rather than to one
  person, is undoable both on the spot and later from „Ignorierte anzeigen", and
  creates **no game row**: it hides a suggestion without claiming the round owns
  anything. It also only ever hides — it never re-trains the ranking, so nobody
  can steer the list into a corner by tapping. Games already in the round in any
  state — including retired, the sharpest signal of all — are never suggested
  back, and neither is a **reimplementation** of one: BGG links a reprint to the
  edition it replaces, so a game the round already owns in different clothes is
  dropped rather than merely ranked lower, and a list never carries two editions
  of the same game. A round with too few linked games is told so rather than
  shown a confident guess.
  Above the list sit up to **three spotlight tiles**, one game each, that the
  list itself can never surface because it only ever asks "what is most like
  you": **„Mal was ganz anderes"** (the taste match turned upside down, while
  quality, weight, players and time still count — so it is still a game they
  could play), **„Mal was Komplexeres"** or **„Mal was Leichteres"** (the round's
  complexity centre moved half a step, upward below 3.0 and downward above it),
  and **„Der Geheimtipp"** (scored normally, but only among the less-rated half of
  the database, so the head of the list is not always the same global
  favourites). A tile never repeats a title from the list below it, obeys every
  filter and dismissal the list does, and carries the same actions.
  A game is active, retired, completed or wished-for, never two at once. All
  three lists — and the recommendations beside them — are reached from the
  Regal's scope strip, at every screen size and in every design (issues #1500,
  #1853). Every row on those lists
  opens the game's own detail page, so a game keeps its full editing surface —
  title, cover, player range, tags — after it has left the shelf; the page then
  offers only the way back onto it. The distinction carries through to the Pokale tab: a
  retired game stops being named as anyone's favourite or as the game the group
  disagrees about, because retiring it withdraws that preference — while the
  nights you actually played it still count toward "Meistgespielt". A completed
  game keeps counting everywhere. Deleting one game permanently requires it to be
  off the shelf first — archived or wished-for — so nothing in the active
  collection can be erased by a single stray tap.
  A shelf can also be **tidied in bulk**. The Regal has a „Auswählen" mode (on a phone
  it sits in the toolbar's „…" menu, beside the BGG import) that turns the covers
  into a selection: it keeps the search, the tag chips, the
  metadata filters and the sort working, so „Alle auswählen" means everything you
  have narrowed to, and the picked games can be retired, have their **owners set**
  or their **tags changed** in one step — or be deleted outright. Setting owners replaces whatever each game held, so picking
  nobody clears them; a wish in the selection is skipped, since a wish is
  nobody's box yet. Tags deliberately work the other way round: each tag is
  add / remove / leave alone, so tags you do not touch stay exactly as they
  were — a selection of fifty games carries fifty different tag sets, and there
  is no single right value to replace them with. Because nothing is lost that
  the same picker cannot restore, „Übernehmen" applies the tags at once, with no
  second dialog; the result counts only the games that actually changed. A tag
  that does not exist yet can be created right in that picker, and it arrives
  set to add, so a freshly imported shelf can be organised without leaving the
  selection; a round with no tags yet gets the action too.
  Retiring, setting owners and deleting each ask first — retiring as a plain
  question, since it can be undone, and deleting in red. The same selection sits
  on the two archives and the Wunschliste, for delete only. It exists because the
  shelf can be *filled* in one action by the BoardGameGeek import: undoing a
  200-game import used to be some 400 taps. Bulk delete is the one path that
  accepts a game still on the shelf, deliberately — being made to retire 200
  games before deleting them is the two-step in bulk, i.e. the problem rather
  than the fix — and it is a co-owner action, behind a confirm naming the count
  and saying that the games leave every past session with it.
  Games can be **moved between rounds**: "Spiele verschieben" in the
  round's Einstellungen lists the round's games — archived ones included, labelled —
  each pre-checked, so confirming untouched consolidates the whole round while
  unchecking splits off just part of the shelf. Moved games keep their covers,
  provider links and tags, and same-named tags are merged into the target. The
  source round stays behind; a moved game drops out of its sessions, since a
  session cannot reference games that now live elsewhere (a session left with
  no games at all is dropped). Moving is owner-only — the action is not offered
  on a round that was shared with you.
  The same sheet also **copies** games instead of moving them: a Verschieben/
  Kopieren toggle swaps the whole flow, and a copy leaves this round exactly as
  it was while landing fresh entries on the target's shelf — cover, player
  range, provider link, metadata, owned expansions and tags all ride along.
  **Owners do not** — they name members of the round being left behind, and the
  target has different ones — so a moved or copied game arrives ownerless.
  Ratings, votes and session history never travel, because they belong to the
  round they happened in. An archived or wished-for game copies as what it is.
  Once a target round is picked, games it already has by title are flagged and
  unticked, so a shelf does not quietly gain a second copy of the same box —
  ticking one back on copies it anyway. A copy runs straight from the sheet's
  own button, since it changes nothing here; a move still asks first. Copying
  is owner-only for the same reason moving is.
- **Exporting a round's data** (issue #1702) – „Daten exportieren (CSV + JSON)"
  in the round's Einstellungen downloads one zip: `games.csv`, `sessions.csv`,
  `votes.csv`, `points.csv`, `point-categories.csv` (one row per player ×
  scoring category, #1780), `members.csv` and `tags.csv` for spreadsheets (UTF-8
  with a BOM so Excel reads accents and Hangul, ids in every table so they
  join), plus `round.json`, the complete round as the app stores it. Everyone
  with access to the round may download it — owner, co-owner and editor alike —
  since it packages nothing a member cannot already see. The numbers are the
  screens' own: a game's score and play count are the Regal's, sessions carry
  the Chronik's outcome and ending, and a session logged without a time states
  its day only. The zip is built in the browser, so the server only answers the
  ordinary round read. Covers travel as their URL or path, not as image files.
  Since #1756 `round.json` opens with a format marker (`format`,
  `formatVersion`, `exportedAt`), which is what the import reads it back by.
- **Importing a round from its export** (issue #1756) – „Aus Export
  importieren" on the new-round screen reads the export's zip (or a bare
  `round.json`) in the browser and creates a **new** round owned by the
  importer: on the same host, in another account, or across instances
  (hosted ↔ self-hosted). Never a merge into an existing round. Every id is
  re-minted, so importing one file twice gives two independent rounds. What
  does not come along, on purpose: unfinished sessions (a split counts as
  unfinished when none of its tables was played), uploaded covers and session
  photos (`/uploads` paths are dead on another host and would grant access to
  another tenant's object — a provider-linked game falls back to the
  provider's cover), account links (every seat arrives unlinked; people claim
  their seat afterwards), grant flags, the activity log, shares and
  invitations. The confirmation states the round's name and counts first; the
  toast afterwards names what was left out. Quotas refuse the whole import
  rather than truncating it, and a #1702-era export without the marker still
  imports. The translation is `lib/round-import.js`; the format check and the
  session selection are shared with the browser (`public/js/round-import-file.js`).
- **Tags** – every round can define its own free-form tags (e.g. "outside",
  "quick lunch break", "co-op") on a dedicated screen, reached from
  the Start tab or, on a wide screen, the round rail. Tags are the single way to categorize games. Assign
  any number of tags to a game — in the add-game sheet or later from the game's
  detail page, creating new tags inline — and filter both the Regal and the
  session draw by them (tri-state chips: off / include / exclude; excluded tags
  reject any match). With two or more tags included, a small control above the
  chips chooses how they combine — "all tags" (a game must carry every one, the
  default) or "any tag" (at least one); the choice is remembered with the rest of
  the round's last draw. A toggle above the chips
  selects every tag at once, or clears the whole filter in one click whenever
  anything is filtered. Each tag can carry an
  **icon** picked from a curated set, shown next to its name everywhere the tag
  appears; a tag without one keeps the default tag glyph. Both the **name and
  the icon** can be changed later from the Tags screen — so fixing a typo, or
  simply thinking of a better word, costs nothing: every game keeps the tag, and
  a round's remembered draw filters keep working, because assignments are stored
  by id rather than by name. A rename onto a name the round already uses is
  refused rather than merging the two tags. Deleting a tag simply unassigns it
  from every game. A round can also put its tags in the **order it wants**: two
  arrows on each tile of the Tags screen move a tag earlier or later — or the
  tile can simply be **dragged** into place (with a mouse at once, on a touch
  screen after a short press-and-hold, so a plain swipe still scrolls) — and that
  one order is what every surface listing tags then shows — the tiles, the
  game-detail chips, the Regal bulk-assign sheet, the filter panel and the draw
  presets. A newly created tag still lands at the end.
- **Members** – each member has a detail page (opened from the Start hero row,
  the Pokale podium, or a session's participant list): **one card in that
  member's own colour** carrying the whole record — wins, sessions joined, win
  rate, how they usually rate (their average rating, drawn as the scale's face
  and word rather than a number), their strongest game (the one they win most often
  when they play it, ranked so one lucky win cannot outweigh a solid record;
  a never-won game is never named) and their favorite
  game. Under the figures the card names, in words only, **whose taste is
  closest** to theirs and **whose is most different** — each a link to that
  member's page — measured as the mean difference of each pair's per-game
  average rating over the games both have rated, and shown only once a pair
  shares at least five (retired games don't count, retired members aren't
  named, ties are named together, and with a single qualifying pair only the
  closest is shown). The card wears that colour rather than merely being tinted by it: the
  **win rate is the ring around the avatar**, sweeping into place once when the
  page opens; the member's **initials stand as a watermark** in the card's
  corner; and the two game tiles stand as **boxes** with a ribbon naming which
  is which. The name is renamed
  in place, the avatar colour is picked by **clicking the avatar**, and the rare
  seat actions (claiming or releasing a seat, revoking a grantee's access,
  removing someone from the round or deleting an unused seat) live in a
  „…" menu at the top right. Below 1280px the card's foot seats the round's
  other members as links to their pages; above it the desktop rail carries the
  same strip. When the
  round has recorded who owns which box, the page also lists the shelf games that
  member owns; it is left out entirely for a member who owns none, so a round
  that does not use ownership never sees it.
- **Round hub** – each round is a small app of its own, with four sections (five
  with the round chat, for a signed-in account)
  presented per screen size: a floating bottom dock on phones, a tab strip at
  the top of the content column on tablets, and from 1280px a persistent left
  rail carrying the four sections and one Einstellungen entry — in Klassisch
  also the round's identity and the "start session" action, which the other
  designs keep on the Start tab (the lists off the shelf are reached
  through the Regal's scope strip, and count as the Regal's). All
  three stay visible on
  the round's sub-screens, marking the section they belong to:
  - **Start** – one **stage**, in every design (issue #1853): the members,
    one sentence that **says where the round stands** (issue #1854) —
    „Was spielen wir heute?" once a session has been played, „Abstimmung
    läuft." with how many games are in the pot and who has voted (names up to
    three, then „4 von 6"; the drawn games lie face down, so the draw stays
    secret) and its own „Weiter abstimmen", „Auf dem Tisch: <Spiel>" with that
    cover and „Ergebnis eintragen" for a session voted but not finished, and
    „12 Spiele warten auf eure erste Session." with the first covers on a round
    that has not played yet. It speaks for the newest open session; any other
    one stays a ticket under it, ABOVE the action, since it is the evening
    already in progress. Then the big "start session" button — the second
    action, „Neue Session wirbeln", while a session is open — and exactly one
    row of chips under it (none while a vote runs) that never wraps (it scrolls sideways on a phone): **„Direkt wählen"** first,
    which picks one game to play straight away, including one the group does
    not own, then the quick-start chips that open the setup with the draw
    already narrowed — the round's own **saved filters** once it has any,
    otherwise automatic ones like „unter 60 Min", „leichte Kost" …. The round's
    Einstellungen is a gear on its name. Below the stage only what a group
    needs often: **„Zuletzt gespielt"**, which also says what Abzeichen the last
    session brought („2 neue Abzeichen seit Catan"); **„Wie wär's mit"** (up to
    three games worth playing, each with its reason — never played, not out for
    months, well liked and long overdue); one folded **„Zu tun · n"** row that
    opens to the Kümmerliste (played sessions with **no result recorded at
    all** — one that records a winner *or* an ending leaves the list — boxes
    lent out for weeks, games with no cover, games with no player count; each
    deep-linking to the fix) and to the gentle retire recommendations for games
    the group's own votes rate badly, each with its „Aussortieren" and the whole
    list with its „Ausblenden"; a slim row for a running group challenge that
    opens its Pokale section; and the rare self-gating cards — a „**heute vor N
    Jahren**" anniversary when one falls on today,
    the empty table of a round without games, and the one-time „Einfacher
    Modus" offer. Nothing on the Start tab restates another screen: the
    Rundenpuls lives in the Chronik's head, the Regal-Steckbrief's sentence
    under the Regal's heading, the lists off the shelf and the recommendations
    behind the Regal's scope strip, and „Abstimmung verwerfen" in the voting
    lobby. Where a design stretches its hub tiles to a shared row height (Der
    Tisch from 1280px), „Wie wär's mit" fills that height with whole extra
    runner-up suggestions without making any row taller (issue #1683). Every
    card renders nothing at all when it has nothing to say, so a young round
    meets the stage and its one next step.
  - **Regal** (shelf) – under its heading, once the Regal-Steckbrief has
    enough to say, its one sentence („Meist für 2–4 Personen · …") as a link
    to the full Steckbrief. At the foot of the shelf, one folded **Rückblick**
    row (#484, here since #1855) opens to what the round's accumulated ratings
    say about the group: the worst-rated game, the one it disagrees about most,
    and every member's own favourite — or a „keep going" line while there is too
    little to say; hidden with the statistics under „Einfacher Modus". Above it,
    the game collection as a card grid with one „Filter"
    control holding the custom-tag chips, an **owner** filter (once anybody on
    the shelf is marked as owning a box: pick one or more members to see the
    games any of them owns), a **player-count** filter („Personen": pick one
    count from 1 to 8+ to see what plays solo, or at six — with the same rule
    the draw uses, so owned expansions widen a game's range and a game with no
    player count stays in) and the imported-BGG-metadata
    filters (see Sessions below), a search pill, sorting
    (random / name / rating),
    and the add-game sheet. Each card opens the game's detail page
    ("Spielepass"), a two-page spread: the game on the left (cover with its
    Spielwirbel-Score, editable title, chips for players / tags / owners /
    expansions, the glance facts, and a „Mehr zum Spiel" disclosure for the rest
    of the BGG metadata, whose categories, mechanics and designers each link to
    their BoardGameGeek page — issue #1638; a name the instance has no BGG id for
    yet stays plain text, and the vote cards' ⓘ sheet stays unlinked so a vote
    never leads out of the app), and the group's own verdict on the right: first
    **„Wer wie gewertet hat"** — one tile per person who has rated it, warmest
    first, carrying the mood their average across every session rounds to
    (the face, not the number; the vote count is in its tooltip), so the score on the left page can be read back to the people who made
    it — then the history as a
    *Stempelkarte* — one rubber stamp per session, inked in the score that game
    earned that evening, muted for an evening it was not taken to — with a
    **Jetzt spielen** launcher pinned at its foot. The rarer actions
    (Durchgespielt, Aussortieren, unlinking the provider) live in a „…" menu —
    and every „…" menu in the app keeps one order: change, share, what can be
    undone, and last whatever asks a destructive question (#1195).
  - **Chronik** – under its heading, from the first played session, the
    Rundenpuls as one folded line („2 Sessions in 12 Monaten · Vor 4 Tagen
    gespielt") that opens to the rest of the card. Then one month-grouped timeline of everything that happened:
    games added / retired / restored and session outcomes. A run of shelf
    changes (games added, retired, completed, moved, imported) folds behind one
    „N Regal-Änderungen" line, so the sessions carry the page; member events
    and renames stay rows of their own. The „Regal-Änderungen" filter lists the
    same shelf changes. Beside the timeline on a desktop (above it on a phone, where it
    starts as one line in some designs), a **period recap** sums up one calendar month or year — sessions played,
    distinct games, the hours played (summed over the sessions with a recorded
    duration, #1772, saying „aus 5 von 8 Sessions" when not all have one), the
    period's most-played and best-rated game, and what was
    added, retired or completed — over a picker offering only periods that
    actually have something in them. Any of them can be shared as an image: the
    card is drawn on the device and handed to the share sheet (or saved), so
    nothing is published anywhere.
  - **Pokale** (trophies) – the round's **Ehrentafel** (issue #1857), in
    three parts under the standings' scene (the podium — three pedestals,
    `[2 | 1 | 3]` with the crown in the middle, members tied on a place side by
    side on one step, nobody capped off it — or a design's own bars, table or
    grove):
    - **„Neu seit <Spiel> · <Datum>"**, at the top and only when the round's
      latest session changed something: the Abzeichen it earned (the same marks
      the result screen celebrates and the Start tab's „Zuletzt gespielt" line
      counts, one per mark), a record it took — a session longer than every
      earlier one, or the game that just became the most played — and the step
      it made in the group challenge. Each item opens where it lives: a mark
      its holder's collection, a record its game, the step the challenge.
    - **The round's plaque**: the round's name and „N Sessions seit <Monat>",
      the **Rekorde** list (#1856 — most played, best rated, current winning
      streak, the „Längste Session" once one has a duration (#1772) and the
      „Bester Kauf", each a row naming its game with its cover, or its holder,
      and the value, only when it exists), the challenge row and the round's
      own Abzeichen. Where a design splits the page it stands beside the
      standings from 1280px.
    - **One plaque per person**, in standings order: the place (only once the
      podium is shown), the avatar, the name and the wins, the earned pins with
      „+N" and „N unterwegs", opening that person's collection. Designs whose
      standings already list everyone — Ocean's and Die Brücke's bars, the
      Programmheft's and Forest's table — carry the pins in that row instead,
      so nobody is listed twice. With places the plaques tile from 1280px.

    Nothing on Pokale starts a game — that is the Start tab's job — and
    nothing on it moves at rest. Everything is derived from the sessions, so
    deleting a session updates the band, the records and the plaques alike. The
    round's **Rückblick** — totals, the worst-rated game, the one the group
    disagrees about most, and every member's own favourite — sits at the foot
    of the Regal (#1855). Pokale is the all-time record; the time-scoped view of
    the same idea is the Chronik's period recap above.

    The standings rank on the **number of wins**, and each entry shows that
    count and nothing else. The podium is simply the top three places, so a
    member who has played and never won stands if they are in them — on „0
    Siege" — and everyone else is named on their own plaque below, with their
    place. A member who has taken part in no decided session at all is not
    ranked: their plaque carries no place.

    **A young round gets no podium yet** (issues #1280, #1318): until the third
    played session, three places drawn off one or two evenings would rank people
    on noise, so the tab names the leader („Anna führt mit 2 Siegen", crowned
    and linked to their page) and says „Ein Podium braucht 3 Sessions."; the
    winning-streak tile waits for the same third session, and the Rundenpuls — whose facts (sessions in the last
    twelve months, days since the last one, games never played) appear from the
    first played session in every design (#1586) — holds its monthly bars back
    and closes on a sentence saying when series come.

    A **Challenge** (issue #1779) sits above the Abzeichen, as ONE row (issue
    #1856): a running challenge shows its goal, a bar and „4 von 10 · noch 40
    Tage", an ended one its outcome, and with none the row reads „Challenge
    starten" (or is absent for someone who cannot change the round). The row
    opens a sheet with the status, ending or archiving it, the start form and
    the history. The round picks one
    of four goals with a deadline — N games never played before, every game on
    the shelf once (a snapshot taken at the start), N sessions (a split evening
    counts once) or N different games — and plays towards it. One runs at a time;
    it can be ended early, and finished ones go into a short history. Only the
    goal is stored: progress counts the played sessions dated after the start and
    is derived on every read, so deleting a session corrects it and a deadline
    passing needs no scheduler. While it runs (and for a week after it ends) the
    Start tab carries its card; the result screen says when a session moved or
    completed it, and the Chronik keeps a row under the session that completed
    it. Hidden with the Abzeichen under „Einfacher Modus".

    **Abzeichen** (badges, issue #1388) sit on the plaques (issue #1857): the
    round's on the round's plaque, a person's on theirs (or in their bar or
    table row), each as its earned marks in small pins („+N" when they overflow
    the line), „N unterwegs" and a chevron. There is no legend. The row opens
    that holder's **collection** (a sheet on a phone, a popover on a wide
    screen), grouped into Verdient, Unterwegs and Offen. The marks are the
    first win, ten
    sessions, a game that keeps coming back, a full year of monthly play, and
    ten secret ones that show only a padlock until earned (41 entries since
    issue #1464, 43 since issue #1631 added the two record ladders: **Rekordhalter**
    1 · 3 · 10 — games in which the member broke the round's points record, a
    team's record counting for each of its members — and **Bestleistung**
    3 · 10 · 25, every „Neuer Rekord" of their own). Where order or a time window matters, the tables of one split
    session count as one evening. A mark that can no longer be earned is not
    shown at all — Gründungsmitglied for anyone who missed the round's first
    evening. In the collection each is a button that opens its card in
    place — every tier and when it was reached — with a way back to the
    collection. Nothing is stored: they are derived from the sessions on every
    render, so deleting a session removes what it earned — and a tier added to
    a ladder later (issue #1463) appears already dated at the session that first
    satisfied it. Earned and in-progress marks are full tiles; locked and
    secret ones are a strip of bare marks whose condition lives in the card
    (issue #1541). Before the first finished session the section is one line.
    The same marks appear as up to two entries on the result screen of the
    session that earned them („+N weitere" beyond that, which opens the
    section), as one row per earning under that session in the Chronik (which
    opens that holder's collection), as one line in the Start tab's „Zuletzt
    gespielt", and as the earned-only row on die Tischkarte, which ends on a
    chevron link to that member's collection in Pokale › Abzeichen (on Ocean
    from the editor split up only). Ocean draws each mark as a pearl in a Muschel
    (issue #1391): a full pearl when earned, a smaller one inside a ring while
    under way, an empty shell with a dashed rim while open, and a closed shell
    for a secret — with each holder's pearls threaded on a string along their row. Die Brücke
    draws it as a service plate with bevelled corners (issue #1392): full cyan
    when earned, a cyan outline with the running count filling it while under
    way, a grey outline while open and a hatched one for a secret, with one
    bar per tier beside the glyph (the reached ones filled) — the panel framed
    in HUD corners, and on the result screen a frame that flashes before the
    plate slides into place.
    Das Programmheft prints each mark as a medal in ink (issue #1393): a full seal
    with the glyph knocked out to paper when earned, a paper circle closed by
    an ink arc while under way, a dashed circle while open and a hatched one
    for a secret, with the tier on a seal band under the medal. Its Pokale
    rubric runs the round as a strip and, from 1024px, every person as a column
    in standings order (six columns from seven people). On the result screen
    the round's Sessions 100 · 250 · 500 and a Stammgast 100 · 250 take one of
    the two places as a vermilion „Sonderausgabe" band.
    Forest keeps a person's marks in jars with a
    bark lid (issue #1477): a jar at dusk with a firefly glowing in it when
    earned, a light jar filling with moss while under way (the count beside it
    carries the number), a dashed
    outline while open and a dark jar without light for a secret. The round's
    own marks are leaves on a branch, in the same four states. The tier stands
    on the lid (at the leaf's stem) and as one dot per tier under the name;
    on the phone the branch wraps and each person's jars stand on a shelf.

    A win counts wherever it happened, an evening played alone included. That is
    a deliberate trade: weighting a win by the size of the field it beat is
    fairer and was how the standings worked for a while, but it needed a
    paragraph to explain and left everyone but the leader on a negative number,
    which a leaderboard cannot afford. The winning-streak tile still skips
    evenings with only one person at the table, for the reason it already skipped
    nights only a guest won: an evening that was not a contest can neither break
    nor extend a streak. A table that played as one team against the game is a
    contest (issue #1624): its shared win extends the streak, its loss breaks it.
    A shared win is a full win for every winner, and it continues the streak
    for each of them (issue #1421); two who keep winning together hold it
    jointly, and the tile names both. A win shared with a guest counts the
    same way for the members in it.
- **Sessions (hot-seat voting)** – pick who is playing tonight, optionally narrow
  the collection, and draw a random set of candidate games — only games whose
  player range fits the number of joining members are eligible. Narrowing happens
  in one place: a single **„Filter"** control beside the draw count. It opens over
  the screen rather than pushing it around — an anchored panel on a desktop, a
  sheet on a phone — so the pool preview it is shaping stays where it is, and
  whatever is currently filtering sits beside the button as chips you can drop one
  at a time. It holds both kinds of filter as labelled sections. The
  first is the round's own custom tags; the second is over the metadata imported
  from BoardGameGeek rather than anything the round maintains — a playing-time
  range with a floor as well as a ceiling, meaning **containment** — „höchstens
  120 Min." keeps only games that really finish inside two hours, rather than
  games that merely *might* — a complexity range, the age of the youngest person
  at the table, category / mechanic chips that cycle through include, **exclude**
  and off (so „alles außer Party-Spiele" is one thing you can ask for), and a
  toggle for **only what BGG's community recommends at this table size**: the box
  may say 2–6, but the poll often says six is a bad idea. A game whose poll
  nobody has answered is never hidden by it. That second half offers only
  the values the round's own games actually carry — a fifteen-game shelf lists
  the handful of categories those games have, not BGG's ~84 — and it is absent
  entirely on a shelf with no such data. A game BGG knows nothing about always
  stays in the pot. The data itself is fetched in the background as the shelf is
  looked at, so on a round whose games were added before this existed the
  controls fill themselves in over the first few visits rather than staying
  empty; a draw that uses one of these filters waits briefly for that to happen. From a tablet width up the setup screen splits in two: who is
  at the table on the left, and on the right the filter control and a live panel
  showing exactly which games are currently in the pot, so
  seating one more player or excluding a tag visibly changes the shelf beside
  it. The rarer questions — teams, who came without their games, several
  tables — are a row of add-on chips under the seat ring rather than open
  fields: tapping one opens just that control, and a chip that has been used says
  so („2 Teams", „Ben ohne Spiele"), so nothing an evening actually set is
  hidden. Guests are not among them: they are people at the table, so they sit on
  the ring itself. The draw count, a live summary of the table and the pot, and
  „Loswirbeln" itself sit together in one bar that stays at the bottom of the
  screen, so the button is in reach without scrolling past the options. The tags,
  filters and count a round was last drawn with are remembered and preselected
  the next time, so a group that always draws the same way just confirms.
  A group with more than one recurring draw can **save the setup under a name**
  („Filter speichern" — tags, tag mode, filters, multi-table, count and who is
  playing; guests are not saved). Saved filters are the round's, shared with
  everyone in it, at most six per round (`MAX_SAVED_FILTERS_PER_ROUND`); they
  replace the automatic quick-start chips on the Start tab, and Einstellungen
  renames, reorders and deletes them. Tapping one opens the setup with the whole
  filter applied — a seat or tag removed since is simply left out, and if none of
  the saved seats remains everyone is seated.
- **Voting** – the draw opens a **lobby** showing who has voted and who has not.
  There is nothing to configure and no mode to pick: every session works the same
  way, and each person's ratings are saved the moment they give them: five
  **faces** per drawn game, each with its word, from „gar nicht" to „unbedingt"
  — no digits, so nobody reads the score as an average of numbers they pressed
  (#1530). Rating is **one
  tap per game** — the face you press is the answer, and the card moves on by
  itself after a short beat. After the **last** game comes a short **review**:
  every game with its rating, each one tap away from its card to change it (a
  change comes straight back to the review), and one **„Absenden"** that closes
  the run — one extra tap per person, not per game. Each rating is **saved as it
  is tapped** (#1891): a run broken off half-way keeps its ratings, resumes at
  the first unrated game, and the lobby shows „wertet gerade, 2 von 5" — a count,
  never which games or how they were rated. A vote counts as cast only once every
  drawn game is rated, and closing the voting counts partial ones too. On a passed-around device each person
  reviews before the next one's handover; the shared-link card reviews the same
  way. The rating card runs **full-screen**: no top bar and
  no section navigation, so the device holds one game and one question while the
  person beside you waits for it. The card's only other control is an undo in its
  top-left corner, which reopens the last game with its rating still chosen and is
  also the way back out. The handover screen, the lobby and the result keep the
  bar.
  Three ways in, freely mixed within one evening:
  - **pass the device around** – tap whoever is next, a handover screen names
    them so nobody peeks, and when they are done the lobby leads with the next
    person still open;
  - **from your own phone** – anyone whose seat is linked to their account opens
    the round and rates from wherever they are;
  - **from a shared link** – see below.

  Nobody has to be assigned a place beforehand — whoever is holding a device
  votes with it. Ratings stay secret until someone ends the voting, which anyone
  in the round can do, so a missing player or a flat battery never strands the
  evening. Because votes are saved as they are given rather than held until the
  end, an interrupted evening loses at most the card someone was on.
- **„Wer zu kurz kommt, ist dran"** (#1777, redefined by #1830) – an opt-in round
  setting in Einstellungen, off by default. With it on, whoever recently played
  games they did not enjoy gets more say next time. Each played session adds to a
  member's boost by how they rated the game they actually played — „passt
  schon" +10 %, „nicht so" +25 %, „gar nicht" +50 % — and a game they rated „gut"
  or „begeistert" resets it; boosts add up uncapped, absent members keep theirs,
  guests and removed members are never boosted. Where someone did not rate the
  game they played (a „Jetzt spielen" evening, a late arrival, a split table), their
  earlier ratings of that game stand in. The boost acts in two places: their
  ballot weighs more in that session's result and in the table-split proposals,
  and their favourites are likelier to be drawn into the vote. The lobby and the
  result name who has a little more say („Anna hat heute etwas mehr Mitsprache")
  without any number. It only ever acts inside a session that started with the
  setting on, so switching it later re-ranks no old result — and the shelf, the
  Spielepass, Discover, the Pokale and every other statistic keep scoring the
  plain stored votes.
- **Voting by shared link, without an account** – any running session can be
  shared as one URL (a "share" button in the lobby, mint-on-demand) or held up
  as a **QR code** beside it, which is the faster of the two at a table: five
  phones scan the host's screen at once, where sharing means finding the group
  chat mid-evening. The code is drawn for the link currently in force and is
  always dark-on-light, whatever design is worn. Its holder
  opens it, claims their own name from the session's participant list and rates
  the drawn games on their phone — no sign-up, nothing to install. The link is a
  capability for exactly that one session: it shows the round name, the drawn
  games and who has voted so far, and never a single rating, the result, or
  anything else about the round. It cannot add players (the draw already filtered
  the pool by the player count), and it stops working the moment voting closes,
  the session is cancelled or deleted, or 30 days pass. Once they have voted,
  someone whose seat does not belong to an account sees one quiet line naming
  the app and linking to the front page — once per device, never for a seat that
  is already linked, and never on a demo round.
- **What happened in a session** – every session keeps a short record of who
  started it, whose votes were submitted by whom, who ended the voting and who
  recorded the result, shown while voting runs and again under the results. It
  names the account that acted, not the device: "Anna voted for Ben" is something
  the app can actually know, "Ben voted on Anna's device" is not. Shared-device
  sessions keep it too, so the list always reads as complete.
- **Guests** – a visitor who isn't part of the group takes a seat on the ring
  like everybody else: a dashed „+" seat asks for their name, and a tap on their
  seat opens their sheet — where they can be sent home again, and where they can
  **bring their own games** („Spiel mitbringen": search, or one tap for a game a
  guest brought before). A brought game joins *that* session's draw only, still
  filtered by player count and the game filters but never by tags or owners; it
  is stored as a **guest game**, marked „Gastspiel · mitgebracht von Dana" on the
  vote card, the results and the Chronik, and counts in every session figure but
  in none about the shelf. In direct play a tap on a guest's seat still sends
  them home. Guests count toward the player range the draw
  filters by, take their own
  hot-seat turn, can be recorded as a winner, and stay in that session's record
  marked as a guest — but they never join the round, so they leave the member
  list, the Pokale standings and the win streak untouched — though they do count
  as one of the parties a member's win is measured against. A guest rates on
  exactly the same five faces a member does.
- **Teams** – two or more of the people joining a session — members and guests
  in any mix — can be grouped into a team that plays and wins together, for that
  session only. Each team says whether its people have **their own seats** (the
  default — a cooperative table, or the pairs in Tichu, count everyone) or
  **share one seat** (one hand between them, so the team counts as one player).
  The draw matches a game's player range against those seats, so four people
  cooperating draw a four-player game while six people in three pairs sharing a
  hand can draw a three-player one; the recommender reads the same seat count
  and a multi-table split sizes its tables by it. The winner picker offers the
  team as a single chip: recording it credits every member individually, so the
  standings and the history read as before. A table that played as one team
  against the game counts as a contest for the win rate, the streak and the
  badges (issue #1624): a shared win raises everyone's rate and a shared
  „Verloren" lowers it, exactly as the same evening recorded without a team.
- **Removing a person** – someone ticked by mistake, or who left before the
  game, can be taken out of a session from the voting lobby or the results
  screen, even after the game is finished („Personen verwalten"). They stop
  counting as having played: they leave the session's people, tally, teams and
  winners, the Chronik and their stats. Anything they had already rated still
  counts toward each game's score on the shelf. A session keeps at least one
  person, and a session already split into tables takes removals per table.
  The same sheet lists everyone removed and can **add them back** (issue
  #1655): they count as having played again, and their kept ratings count for
  that session's result again. Winners, teams and points that the removal
  cleared are not restored; the group sets them again if needed.
- **Jetzt spielen** (play now) – when the group already knows what they want,
  launch a session for **one specific game** straight from its detail page or
  the Start tab's **„Direkt wählen"** chip under „Session
  wirbeln" (issues #1682, #1853): pick who joins and skip the vote entirely,
  landing directly on the results screen with that game chosen. The Start tab's
  chip opens a game picker — the shelf, earlier guest games, and **„Ein Spiel, das
  ihr nicht habt"**, which searches for any game and plays it as a **guest
  game** (marked „Gastspiel", off the shelf, reused when the same title comes
  back). It works on an empty shelf too, where the draw is still locked.
  The sheet also asks **Wann?** (when): a day and an optional time. Left on
  today with no time it is the ordinary direct play; a past day, or a time on
  any day, **logs** the session instead — it is created already played then,
  and lands on its results with the winner picker open. A session logged
  without a time is shown by its date alone everywhere, never with a time
  nobody entered; one logged with a time shows that time.
- **Session nachtragen** (log a past session) – the Chronik offers it for an
  evening played before the group found the app, or entered a day late: pick a
  game in the same picker (a guest game included), then the same sheet, dated
  yesterday. A logged session
  counts in the Chronik, the recaps, Pokale and the badges on its own day, and is
  not announced to friends (it is bookkeeping, not news). A session started
  live and finished on a later day is dated by its **finish** (#1725), so a
  group that votes days ahead files the play under the day it was played;
  correcting a winner afterwards does not move it again.
- **Partien importieren** (import plays, #1665) – beside „Session nachtragen",
  the Chronik brings in a whole play history: from a **BG Stats** export file,
  from a **Myludo** plays export (JSON, #1759 — date-only, players matched by
  name, games by title; both files read in the browser, never uploaded) or,
  with a BGG name linked to the
  account, from the plays logged on **BoardGameGeek**. A preview filters by
  date range, location and „only plays with someone from this round"; each
  source player is matched once to a member, a new member, a guest or nobody
  (name matches pre-selected, regulars suggested as members and one-offs as
  guests); games the round lacks are created **retired** unless put on the
  shelf, and a game known by its BGG id gets BGG's cover and player range a
  moment after the import. Each play becomes a finished session on its date with winners, points,
  teams and a co-op loss — never ratings. A re-import skips what is already
  there, and a play that looks like one this app pushed to BG Stats starts
  unchecked. Like a logged session, nothing is announced to friends.
- **Datum ändern** (change date) – any played session can be moved to another
  day, and given or stripped of a time, from its results screen; the session's
  log records who changed it.
- **Finale & results** – votes stay sealed until everyone is done, then a
  little show reveals the results: the ranked rows fill in as a race, shortest
  first, and the game that won the vote is last to finish — rows sharing first
  place sit together in one gold group. Every row states its own
  **Spielwirbel-Score** twice, as a number (colored by score, with a short line
  saying why it diverges from the plain average, e.g. „1× gar nicht") and as the
  width of the row's own fill, beside its rank, its rating distribution (one bar
  per rating, labelled by its face) and who brings the box. Picking a game puts it **on the table**: a
  band above the ranking with the box, who brings it and the one action
  („Als gespielt markieren") — and nothing at all before a game is chosen.
  While it waits to be played, **„Wer fängt an?"** (who goes first, issue
  #1769) spins a short whirl over the people at the table and lands on one —
  a team as a whole when the session has teams, never the automa; „Nochmal"
  draws again, and the answer is shown, never stored. With reduced motion the
  answer appears at once; it is announced to screen readers either way. The
  „Jetzt spielen" sheet offers the same button once two seats are taken. Once
  it is played, the table carries a stamp with the date, with the picker behind
  „Ändern", and under it **each party is listed once** (issue #1846): its
  faces, its name, a crown when it won, its points with the „neuer Rekord"
  mark, and a „Wie war's?" seat per person — in place of „Wer dabei war", a
  points block and the winners as seats, which named the same people up to four
  times. Recording the winner(s) is an
  optional follow-up step afterwards; the picker stays open while winners are
  tapped, so a shared win is recorded in one go, and „Fertig" closes it. When nobody won, the same step records
  **how it ended instead** — „Verloren" (a cooperative game beat the table),
  „Kein Sieger" (a game that is not about winning) or „Fortsetzung folgt" (a
  campaign session that is over for tonight while the campaign is not). A winner
  and an ending are mutually exclusive, every screen that lists a finished
  session says the ending where there is one, and the statistics treat a loss as
  a contested night everybody lost — whether or not the table was recorded as
  one team — while the other two count as non-competitive.
  Or
  cancel the session if nothing appealed. A settled result ends on „Noch eine
  Session", „Teilen" and „Mehr" in every design — cancelling, deleting and the
  other corrections sit behind „Mehr" (and while the winner picker is open,
  „Noch eine Session" waits until „Fertig"). The screen is laid out **by the
  phase of the evening** in every design (issue #1846): one column with the
  ranking while it is still being decided, and once a game is chosen the
  evening's column — the game on the table, its action, the foot and later the
  party list — beside the ranking from a ~900px-wide screen, pinned while the
  game is on the table; on a phone it simply comes first. The ranking's rows
  take their one-line form from the ranking's own width, not the window's. „Teilen" hands
  the result to the device's share sheet as a message **and an image** in every
  design — the round, the date and the screen's own sentence, then by stage
  (issue #1726): before a game is chosen, the ranking with its ties and each
  game's rating distribution (how many votes per vote-card value); once one is
  chosen, only that game with its score and who brings the box, plus the
  winners or the ending and every player's points when they were counted
  (teams and the automa as the result lists them); for a split evening, each
  table's game and that table's result. Drawn on the device (no cover art, no
  per-person votes); where the browser cannot share files, the message goes
  alone (issue #1628). A single game
  can be removed from a session's results.
- **Several tables from one vote** – a group too big for a single game ticks
  **„Mehrere Tische"** before the draw. The pool then admits any game that seats
  *some* table of at least the chosen minimum rather than the whole party — the
  minimum is a stepper beside the toggle, 3 seats by default and adjustable from
  2 (duo tables, so a two-player game two people want can be drawn) to 6
  (big tables only), remembered with the draw and in saved filters (issue #1730)
  — everyone votes once
  together as usual, and the results screen is replaced by a **table builder**: it
  proposes complete splits of the people and the drawn games, one per feasible
  number of tables, and the group picks between them or moves people and games by
  hand. Each table shows the Spielwirbel-Score and the *lowest* rating among
  the people actually sitting at it (as that rung's face and word), both updating live as anyone is moved, and it names —
  by name — everyone seated at a game they said they did not want to play. No
  score is shown: how many tables a room has is knowledge the app does not have,
  so the trade-off is the thing the group picks between rather than a number to
  argue with. There is no upper limit on the table count — a group of sixty gets a
  dozen tables or more. Confirming creates one ordinary session per table, with
  its game already chosen; the parent reads as **„Aufgeteilt"**, links to its
  tables, and each table links back. The proposals are computed once, on the
  server, and never move afterwards, so everyone in the room is looking at the
  same split.
- **Spieldauer** (playing time, #1770) – a session times its game: the clock
  starts when the game is chosen (or when „Jetzt spielen" starts it) and the
  results band reads „Läuft seit 42 Min." while it is on the table, read off the
  stored start, so a reload or a second device shows the same figure. Marking
  it played records the elapsed minutes („Gespielt: 110 Min."); a reading under
  5 minutes or over a day records nothing, since that is a group that marked the
  game played before or long after playing it. „Mehr" → „Spieldauer ändern" /
  „eintragen" corrects or clears the figure on any played session, and „Session
  nachtragen" asks for it as an optional field. The minutes travel in the
  round export (`sessions.csv`, `duration_min`) and the BG Stats push, and feed
  the Chronik's period recap (hours played) and Pokale's „Längste Session"
  (#1772). Out: pausing, laps, lock-screen timers.
- **Kaufpreis** (purchase price, #1773) – a game can record what the round paid
  for it: an amount and one of the price feature's currencies (EUR, GBP, USD,
  DKK, SEK), set, changed or cleared from a chip on the game page. Before the
  game's first session the chip states the price; from then on it adds what
  each session with it has cost („39,99 € · 13,33 € pro Session"), divided by
  the shelf's own play count — the sessions the Spielwirbel-Score counts as
  picks. Pokale's **„Bester Kauf"** names the game with the lowest cost per
  session among priced games played at least three times (ties share the card;
  only games in the currency most priced games use are compared — there is no
  conversion). „Ins Regal" on a wish whose current price is on screen offers,
  unticked, to take that price over. The price travels with a move or copy and
  in the round export (`games.csv`, `purchase_price` + `currency`). Out: price
  history, per-owner prices, collection totals.
- **Punkte eintragen** (enter points, #1630) – a played session can record each
  player's score: one field per person, or per team when the session had teams
  (a team's score never becomes a member's personal best). Whole numbers,
  negatives allowed; a „±" button gives a phone keypad its missing minus. The
  result lists the points best first, and a score that beats that member's best
  in this game's earlier sessions (by date) is marked **„Neuer Rekord"** — a
  first score or a tie is not. The game page shows the round's **record** (score,
  who, when) above its play history, each scored stamp names that evening's
  best, and the switch **„Niedrigere Punktzahl gewinnt"** there flips bests,
  records and the order for golf-style games. For a BoardGameGeek-linked game
  the operator can fix that direction **for every round** (#1786, the admin
  panel's „Spieleinstellungen", which lists only counts of what rounds set);
  the switch then shows the fixed value, disabled, as „Für alle Runden
  festgelegt", and the round's own setting returns if the operator revokes it.
  The same goes for the **scoring categories** (#1787, „Wertungskategorien" in
  the admin panel, which lists the category sets rounds typed with how many
  rounds use each — names and counts, no round or person): a confirmed set
  stands first in every round's sheet, cannot be renamed, removed or reordered
  there, and a round's categories of the same name keep their history under it;
  a round may still add its own categories after it, and revoking gives every
  round its own sheet back.
  Points never decide the winner,
  which is still tapped as before. Bests and records are derived from the
  sessions, never stored, so deleting or re-dating a session corrects them.
  **„Automa hinzufügen"** (issue #1672) adds the bot opponent of a solo or co-op
  game as one more line — a name („Automa", editable to „Automa (schwer)") and
  optional points. It is not a person: the session stays solo for contests, win
  rate, Abzeichen and Pokale, and its points never hold a best or the round
  record. The result lists it after the people; won or „Verloren" is still
  tapped, never inferred from the two scores.
  A member's page lists their **Bestleistungen** (issue #1631): their best score
  per game with its date, a medal on the games whose round record they hold,
  and how many records they hold and bests they have beaten — a record their
  team set counts for every member of it. The account profile shows the same
  bests across every round the account sits in (titles and scores only, no
  dates) — but since issue #1788 its medal and „hält N Rekorde" mean the
  **Spielwirbel-Rekord**, below. Both are hidden while a member has no points.
  **Spielwirbel-Rekord** (issue #1788) – the best PERSONAL score for a
  BoardGameGeek-linked game across every round on the instance, one per BGG id
  over all player counts. Only the value is shown, never who holds it: on the
  Spielepass under the round's own record („Spielwirbel-Rekord: 142"), on the
  result screen („Neuer Spielwirbel-Rekord!", or „…? Wird geprüft" while an
  outlier waits), and beside each best on the profile („128 · Rekord 142") — not on
  `/entdecken`, where a ranked card of values from different games would read
  as a ranking that does not exist. The profile's medal means holding it (ties
  share), and a sixth account Abzeichen, **Spielwirbel-Rekord** 1 · 3 · 10,
  counts the games in which the account SET one — never lost by being beaten.
  Team, guest and automa scores and demo rounds never count; unlinked games
  have none. The direction is the operator-confirmed one (#1786), else the
  majority of rounds with points, a tie going to highest-wins. A background job
  recomputes it every 15 minutes; the result screen judges a fresh score itself
  with the same checks, so its mark is immediate. Three outlier checks (more than
  3× the session's median, more than 2× over the record, beyond Q3 + 3×IQR from
  20 scores) hold a score flagged on entry back until the operator marks it
  „Gültig"; one flagged only later keeps counting until decided. The operator
  panel's „Spielwirbel-Rekorde" card lists both — values, counts and dates, never
  a round or a person — and „Nicht werten" excludes a score for good. A round's
  own points and records are never changed by any of it.
  **„Wertungskategorien"** (scoring categories, issue #1780) – the game page's
  „…" (Der Tisch: its Aktionen panel) edits an ordered list of up to 12
  category names (≤ 30 characters) for a game on the shelf. „Punkte eintragen"
  then shows a grid — a row per category, a column per player or team — and
  sums each column live; the total is still what is stored and what decides
  bests and records, the breakdown is kept beside it. One „±" flips the field
  last focused. Renaming a category keeps its history; removing one hides it
  from the sheet but keeps its values (and its name in the export) while a
  session holds any, and re-adding the same name brings them back. A seat scored
  before the game had categories keeps its total until someone types into its
  column. The game page lists each category's record („Vögel: 48 · Anna"), and
  the member page's Bestleistungen gain a „Nach Kategorie" disclosure. The
  „Niedrigere Punktzahl gewinnt" switch applies per category too. BG Stats still
  receives totals only.
- **Session-Foto** (#1774) – a played session can carry **one photo** — the
  table, or the board at the end — added, replaced or removed on its results
  screen by anyone the round is shared with. It shows under the evening's points
  and takes the session's thumbnail in the Chronik (Die Brücke, which draws no
  thumbnails there, marks the row instead). The photo is re-encoded on upload:
  turned upright from the camera's orientation tag, capped at 1280px on the long
  edge, and stripped of all metadata, GPS included. It is visible only inside the
  round — never in the Freundeskreis, on public pages or through a shared vote
  link — and the upload button carries a hint to ask everyone in the picture
  first. It goes with its session, with the round, and with the session's result
  if the played game is deleted or moved. Capped per tenant
  (`MAX_PHOTOS_PER_TENANT`, default 500); only a first photo counts, so a
  replacement at the cap still works.
- **Push a play to BG Stats** – a finished session can be handed to
  [BG Stats](https://www.bgstatsapp.com/) as a play: the game, the date, who took
  part and who won, as one link the user taps on their own device (nothing is
  sent server-side, and ratings deliberately do not travel — BG Stats has no
  per-player rating field). A session with points also sends each player's score
  (a team's to each of its members) and the game's direction. An automa
  opponent travels as a player of its own, with its points, and is marked as
  the winner when the session ended „Verloren". Off by default and enabled per account under
  **Konto → BG Stats**, because a website cannot tell whether the app is
  installed and the push happens on the tapping person's own device.
- **Einfacher Modus (simple mode)** – under **Konto → Einfacher Modus** an
  account can hide whole areas of the app from its OWN view: Pokale & Abzeichen,
  the Start tab's stats cards, game suggestions, the Kümmerliste, the Chronik's
  period recap, the game pass's rating details and expansions/BGG details, and
  the account-level extras (Freundeskreis, Entdecken, Wochenquiz, Preisalarme,
  „Was ist neu", the profile record). Each option stands alone; a parent box
  hides everything at once, and an account that chose that also gets any area
  added later hidden. Nothing stops being recorded — badges are still derived,
  points and Chronik entries still written — and other members of a shared round
  see everything. Hidden areas leave the navigation, not the URL. The operator
  panel's Konten card counts uptake per option (`public/js/simple-mode.js`).
  Because nobody goes looking for it on Konto, every account is **offered the
  choice once** (#1768): a card on the Start tab of the first round it opens
  that has a finished session, below the CTA — „Alles behalten" or „Einfachen
  Modus nutzen" (everything hidden), with a pointer to Konto for single items.
  Either answer, the ×, or setting the mode on Konto stamps
  `simpleModePromptSeen`, so it never comes back; demos and accounts-off
  instances never see it (`public/js/simple-mode-prompt.js`).
- **Ratings on demand** – a game's rating is always computed live from all
  session votes, so deleting a session automatically corrects every number.
- **The Spielwirbel-Score** – the figure every screen ranks a game by is not a
  plain mean of the votes. Each vote is weighed first, so a „gar nicht" counts
  for more than its numeric distance
  suggests: two games with the same average are *not* the same recommendation
  when one of them has somebody at the table who does not want to play. Where it
  diverges the screen says why. At **shelf** scope the unit of evidence is the
  **evening**: each session that rated a game counts once with that evening's
  score, each time the group chose it counts as a pick worth the top of the scale
  (being chosen reads like „unbedingt" from the table, so another pick can never
  lower a score — unless the table says afterwards it was not, see „Wie war's?" below), and the whole is shrunk toward a fixed neutral expectation
  worth one evening. So a game three people rated 5,5,5 on its one evening stops
  outranking a staple the round keeps playing, a six-person evening weighs the
  same as a four-person one, and a round that runs its evenings by direct pick
  still gets a ranked shelf (those sessions write no votes).
  Nothing about the *other* games on a shelf enters the number, so the same votes
  and plays on a game read the same in every round and on /entdecken. Tonight's podium
  and every other per-session number are deliberately **not** shrunk: there `n`
  is the whole electorate rather than a sample. The game's own page shows the
  score alone, with an ⓘ explaining the principle.
- **„Wie war's?"** – after a played session, the people who sat at that table
  can say on the result how it was, on the vote's five faces — alone, with no word under them (the vote's
  words answer "do you want to play this?"; each face is named in retrospect
  for screen readers, #1849): optional, seat by seat on a shared device or on their own, with no time
  limit and editable later. The party list shows *who* has answered, never *what*. A
  verdict replaces its seat's share of the play's assumed pick value in the
  shelf score — when the whole table answers, the play is worth the score of
  their verdicts, and an unanswered seat keeps the assumption — so a game that
  disappointed no longer earns full marks for being played. It also counts as a
  rating everywhere a figure describes how someone likes a game (a member's
  averages and favourites, the Pokale, the Chronik's period card, the taste
  neighbour, recommendations, the draw boost's favourites and /entdecken), but
  never where a figure describes a ballot (tonight's result, the tally, vote
  weights, the vote link) (issue #1838).
- **Colour marker** – each round carries **one colour**, picked right on
  Einstellungen and shown to everyone in the round: on the lobby
  tile, beside the round's name in the top bar, on the session screens and along
  the head of the recap card a group shares. It is **not** a design — the colour
  is stored as one of eight *slots*, and each design paints those slots in its
  own way, so the same round reads as the green one whichever look you are
  wearing. A new round is given one automatically (issue #1187). A round that
  wore one of the retired round designs and never picked a marker shows the
  marker its old design maps to — a Salbei round stays sage under Klassisch, a
  Forest round is sage there too (issue #1202).
- **Designs (per round)** – *retired* (issue #1202). Rounds used to pick a
  colour scheme or a world (Forest, Sci-Fi, Ocean, Chess, Horror, Dinosaurs,
  Burg) with its own typeface and scenery; the look is now per person (see
  **Design (per user)** below), and a round keeps only its colour marker.
- **Languages** – German, English, Spanish, French, Italian, Dutch, Portuguese, Finnish and Korean, following the system language by
  default, switchable any time via the picker in the top bar.
- **Shareable links & reload-safe navigation** – the URL reflects the current
  screen (home, a round tab, a game, a member, a session result, …), so a
  reload keeps you where you were and any stable view can be bookmarked or
  linked to. Browser Back/Forward move between visited views. Every screen the
  persistent navigation does *not* reach — a game, a member, a session's
  results, the archives, the round's settings screens, a profile, the new-round
  form — opens with a back control at the top of the content, which returns you
  where you came from rather than to a fixed parent. Opening a screen always
  lands you at its top; going back restores the position you left.
- **Denser lists on small screens** – a phone shows two shelf columns instead of
  one, roughly halving the scroll of a full shelf, and the home lobby tiles its
  round cards once there is room for a second one.
- **Installable app (PWA)** – a web app manifest and a service worker make the
  app installable to a phone or desktop home screen and let the app shell load
  **offline** (the shell and static assets are cached; live round data still
  needs the network). In keeping with the no-build-step stance, the service
  worker and icons are plain static files, and the manifest is the static file
  re-dressed per design by the server (issue #1199). Two places offer the install
  rather than leaving it to be discovered (issue #616): a permanent section on
  the Konto screen, and one dismissible card after a session is finished. Where
  the browser supports it that section opens the real install dialog; on iOS,
  which has no such API, it shows the two Share-menu steps instead.
- **Link previews** – sharing the app's URL in a messenger or on social media
  renders a card (title, description and a 1200×630 brand image) instead of a
  bare link. The Open Graph/Twitter tags live statically in `index.html` because
  scrapers don't run JavaScript; every deep link shows the same generic card, so
  no round or member name ever ends up in a preview. The card is German by
  default; a link with `?lang=<code>` (e.g. `https://spielwirbel.app/?lang=fr`)
  gets the title, description and image in that language, and opens the app in
  it for a visitor who has not picked a language (#1727).
- **Feedback** – a button in the top bar opens the contact form with a
  **Feedback** category preselected, together with the screen it was written on
  (issue #321). Submissions are **anonymous by default**: giving an e-mail
  address so the operator can reply is optional, for every category. The operator
  reads what comes in from the moderation panel (see
  [`configuration.md`](configuration.md)) — there is no
  third-party feedback service and no analytics script involved.
- **FAQ** – a public page at `/faq` (issue #489), linked from the site footer and
  from the bottom of the logged-out landing page, answering what people ask
  before signing up: whether everyone needs an account, whether it is really
  free, whether there is an app, whether it does more than board games, and what
  happens to the data. **One language per page, in every shipped locale** (issue
  #1088): an explicit `?lang=` wins, then the browser's `Accept-Language`, then
  German — and a small row at the top links the other eight. German stays the
  reference text every translation is made from, which each translated page says
  in one line. It is
  **server-rendered**, and that is what keeps it honest on a self-hosted
  instance: an answer that instance cannot truthfully give — donations where
  `DONATE_URL` is unset, the account answers with accounts off, the data answers
  where no privacy policy is published — is left out of the page entirely rather
  than hidden with JavaScript a crawler never runs. Questions touching personal
  data link `/datenschutz` instead of restating it. With `FAQ_FORUMS=true` (the
  hosted instance only, issue #1684) it also answers where to talk with other
  people about Spielwirbel, listing the forum threads the maintainer posts in —
  each page only its own language's threads.
- **„Was spielen wir heute?" guide** – one public page per shipped language
  (issue #1171), at a path in that language (`/de/was-spielen-wir-heute`,
  `/en/what-should-we-play-tonight`, …), written as a guide rather than a pitch:
  how groups usually decide what to play, what actually matters in the choice
  (player count, time, weight, who knows the rules, a clear no), a ten-minute
  method that works with pen and paper, and then how Spielwirbel does it. It
  ends in the demo where the instance offers one (otherwise in a plain link to
  the app), and links the FAQ and the other eight languages. Server-rendered,
  indexable — its own canonical, `hreflang` alternates, Open Graph tags and a
  sitemap entry per language — and linked from the bottom of the landing page
  and from every FAQ page in the reader's language. German is the reference
  text. No tracking script: reach is read in the search engines' own consoles
  (`docs/configuration.md`).
- **Support link (donations)** – when the operator sets `DONATE_URL`, a heart
  button in the top bar opens a small sheet whose single action is a plain
  link to the operator's donation page (new tab). Donations are voluntary and
  unlock nothing; the app contains no payment code and embeds no third-party
  widget — nothing is loaded from (or sent to) the donation platform until the
  link is clicked. With `DONATE_URL` unset the button does not exist.
- **Guest demo** – *accounts mode only*, when the operator sets
  `DEMO_ENABLED` (issues #427, #953). The landing page's primary action mints a
  throwaway account with **no e-mail and no password**: one request, and the
  visitor is inside a fully writable tenant seeded with three rounds, each on
  its own colour marker — a three-person round with a played history, a
  two-player shelf, and a big group whose last session was split across two
  tables with guests and a team — so every screen has something to show.
  A banner names it as a demo throughout; the tenant and everything in it are
  deleted after 24 hours, and demo accounts are excluded from the product
  counters and the public statistics. Registering from the banner — or from the
  „Gefällt dir das?" card leading each demo round's Start tab — starts a real
  account; nothing carries over.
- **Changing your e-mail address** – *accounts mode only* (issue #1076). Under
  **Konto → „E-Mail-Adresse ändern“**, confirmed by a link sent to the **new**
  address and re-authenticated with the current password. Nothing moves until
  that link is opened, so the old address keeps working — and a typo can never
  lock anyone out. The address that is losing the account is notified when the
  swap completes, and a pending change can be cancelled or resent from the same
  screen. Not offered to a demo account, which has no address of its own.
- **Passkeys** – *accounts mode only* (issue #418). Sign in with a fingerprint,
  face or device PIN instead of a password. A passkey is an **additional**
  credential, never a replacement: the password and the e-mail reset stay
  exactly as they are, so losing every device cannot lock anyone out. Set them
  up under **Konto → Passkeys** (several per account, each renamable and
  removable) — adding one asks for the **current password** first, like
  changing the password or the address does (#1741), so a session left open on
  someone else's device cannot enrol a credential; the login screen then offers **"Mit Passkey anmelden"**, which
  needs **no e-mail address typed at all** — the device offers whichever
  credential it holds for the site. Every device class works: Touch ID on a Mac,
  Windows Hello, Android and iOS biometrics, credentials synced through iCloud
  Keychain / Google Password Manager / 1Password, roaming hardware keys, and the
  cross-device QR flow (register on a laptop, sign in on a phone). **No
  biometric data ever reaches the server** — the fingerprint or face never
  leaves the device, and only a public key, which can unlock nothing, is stored.
  The button appears only on browsers that support WebAuthn.
- **Connecting an AI app** – *accounts mode only* (issue #1898). An AI app that
  speaks MCP can be connected to an account at `/mcp`. The account holder decides
  on a consent screen whether it may only read the rounds or also add and correct
  games, start a vote or a direct play, cast the holder's own vote, record results and log past sessions; it can
  never delete, retire, share or rate for anyone else. **Konto
  → „Verbundene Apps"** lists the connected apps and disconnects them. No AI runs
  on the server. Setup, tools and tested apps: [`mcp.md`](mcp.md).
- **Sharing a round, with roles** – *accounts mode only* (issues #207, #137).
  The owner invites another account by its **username** from Einstellungen →
  „Mitspielende einladen", fixing both the **seat** they take (an existing
  user-less member, or a fresh one) and their **role**. On the member page of
  an unclaimed seat the owner also finds an **„Einladen"** button, which opens
  the same sheet with that seat already fixed (#1618). The sheet asks the seat
  once at the top, then switches between inviting by **„Nutzername"** and by
  **„Link"** (below), and its footer always carries just that mode's action.
  Two roles are on offer:
  - **Mitspielen** (player) – the default, and everything a round is normally
    for: start sessions and vote in them, add and edit games, retire or complete
    them, manage seats, tags and the round's colour marker.
  - **Mitverwaltung** (co-manager) – all of that, plus the destructive actions:
    delete a session, delete a Chronik entry, delete an archived game, and
    rename the round.

  Some things stay with the **owner alone**, whatever role they hand out:
  deleting the round, changing or revoking anyone's access, relinking a seat to
  an account, and moving or copying games into another round. So a co-manager is
  trusted with the round's *content*, never with who may reach it — they cannot
  promote themselves. The role can be changed later, or the share revoked, from
  that person's member page; a grantee can always leave a round themselves.
  Whatever the UI offers, the server decides: an action a role may not perform
  is refused even if the request is made by hand.
- **Invite links** – *accounts mode only* (issue #1515). In the same
  „Einladen" sheet, under „Link", the owner can also create a **link** and share it anywhere
  (the group chat, a message). Whoever opens it and is signed in sees „Runde X
  beitreten?" and joins with one tap as **Mitspielen** (player) — any account
  but a guest demo, which cannot join a real round; a logged-out
  visitor is told what the link is and sent to sign in, landing back on it
  afterwards. The owner fixes the seat when creating the link, exactly as for an
  invitation: a **fresh seat** (the link stays usable for everyone who opens it)
  or one **unclaimed seat** (the link works once). There is at most one link per
  seat choice — a new one replaces the old — and every link expires after
  **7 days**; the sheet lists the live ones to share again or revoke. The
  round's member quota bounds how many people a fresh-seat link can bring in.
- **Round chat** – *accounts mode only* (issue #1781). Every round has a fifth
  hub section, **Chat**: one plain-text thread for every account with access to
  the round (owner and every invited role). Messages are at most 2000
  characters, links are clickable, the newest sit at the bottom and older ones
  load on request; an open thread checks for new messages every 20 seconds. The
  author can edit (marked „bearbeitet") and delete their own; the owner and
  co-owners can delete anyone's. An **unread dot** on the Chat tab and on the
  round's home card is per account and clears when the thread is opened; your
  own messages never light it. New messages from someone else also put **one
  inbox item per round** into the in-app inbox („3 neue Nachrichten in
  »Spieleabend«", issue #1784) — updated as more arrive, moved to the top, and
  cleared when the thread is opened; never the message text and never an e-mail.
  It can be switched off under Konto → Benachrichtigungen (default on); a
  dismissed item comes back only with the next new message. Every message from someone else carries a
  **report** link into the contact form, prefilled with the message id, which
  the operator looks up and removes in the admin panel („Chat-Nachricht
  entfernen", logged). Messages live as long as the round; deleting an account
  deletes every message it wrote, in every round. Posting is limited per account
  (`CHAT_RATE_LIMIT_MAX`) and messages per tenant (`MAX_MESSAGES_PER_TENANT`), of
  which one account may hold `MAX_MESSAGES_PER_AUTHOR`. The owner and co-owners
  can remove all of one person's messages in the round at once.
- **Session comments** – *accounts mode only* (issue #1782). Every session's
  result screen — planned, running or played — carries a **Kommentare** thread
  („wer bringt Snacks", the banter afterwards) with the round chat's rules: the
  same people, cap, edit/delete, report link, quota and limits. Comments are part
  of the round's conversation, so they also appear in the **Chat** tab, each with
  a „zu: Catan, 12. Nov." line linking to its session, and they count toward the
  round's unread dot and inbox item. Reading them on the result screen clears the
  dot only up to the first unread message elsewhere in the round. A Chronik row
  shows its session's comment count. Comments are deleted with their session
  (also when a game delete or transfer leaves the session with no games).
- **Friends (Freundeskreis)** – *accounts mode only* (issue #325). Send a friend
  request to another account by its **username**; the recipient accepts or
  declines it in the in-app inbox. Friends then see each other's activity in a
  **Freundeskreis feed** (a tile on the home dashboard plus a dedicated
  view at `/freunde`): only "*added a game*", "*played a game*" and — for a
  BoardGameGeek collection import — "*added ‹game› and N more games*" notes, with
  the **game title and cover** and, for that last one, a plain count — plus
  „‹friend› · Sessions 100" when a friend reaches a new tier of an account
  Abzeichen at a session finish (issue #1389; Sessions, Siege and — since issue
  #1464 — Spiele, each tier
  announced once, never while the friend's record is hidden, and never for a
  tier the friend already held before that finish — so a newly added tier is
  not announced retroactively), pictured by the
  badge's own earned mark — the disc, pin, pearl, plate or medal the Spielerkarte shows — rather
  than a glyph that could read as a game with no cover (issue #1428); never
  member names, ratings, votes or round names, and only for activity after you
  became friends. The screen itself is **three full-width bands** — what is
  waiting on you, your people, what is new — stacked in that order at every
  width, so a request you have not answered always leads whatever the friend
  count. Each friend is a compact tile carrying what that person last did (or how
  long you have been friends) and, behind it, a wash of the cover they last
  played; tapping one opens their profile, where removing them lives. The feed
  below is a **wall of tiles** rather than a column of rows, and it **keeps
  loading as you scroll** (a „Mehr laden" button the scroll clicks for you), as
  does the feed on a friend's profile; each event is kept for **12 months**
  (issue #1357). A friendship shares
  **no round data**; it is purely social. Unfriending is unilateral and immediate in both
  directions. With accounts off the whole feature is inert.
- **Direct messages** – *accounts mode only* (issue #1783). Two confirmed
  friends can write to each other. The Freundeskreis screen has a **Nachrichten**
  band — one row per friend (and per ex-friend you have history with), newest
  conversation first, an unread dot on the ones with something new — and each
  row opens the conversation at `/freunde/nachrichten/<account>`. It is the round
  chat's thread: plain text up to 2000 characters, clickable links, older pages
  on request, a light poll while open, edit and delete for the author. A new
  message puts one collapsed **inbox item per conversation** into the
  recipient's inbox („2 neue Nachrichten von bo"), under the same Konto switch as
  the round chat; never the text, never an e-mail. **Ending the friendship is the
  block**: neither side can write anything new (not even an edit), the history
  stays readable to both, and each can still delete their own messages. Deleting
  either account deletes the **whole conversation**. Guest-demo accounts have no
  access at all. Every message from the other side carries a **report** link; the
  operator looks it up by id in the same admin card as a round-chat message and
  can remove it (logged as `remove_direct_message`). Posting shares the chat's
  per-account rate limit (`CHAT_RATE_LIMIT_MAX`); one account may hold
  `MAX_DIRECT_MESSAGES_PER_USER` direct messages (default 5000).
- **Push notifications for messages** – *accounts mode only, and only where the
  operator has set the VAPID keys* (issue #1785). Under Konto → Benachrichtigungen
  a per-**device** switch („Benachrichtigungen bei neuen Nachrichten") asks the
  browser's permission — only on that tap, never on load. A new round-chat
  message, session comment or direct message then notifies every other account
  with access on each device they switched on: the round's name (or the sender's
  username) and „Neue Nachricht", **never the text**; tapping opens the thread.
  One push per thread per ten minutes while it stays unread (a read resets it),
  and a second push replaces the first notification rather than stacking. Each
  thread carries a **bell** that mutes it for the account on every device;
  muting a round also mutes its session comments. Signing out removes this
  device's subscription; a subscription the push service reports dead is
  deleted. On iPhone and iPad it works once the app is on the home screen —
  the Konto row says so instead of offering a switch that cannot work.
- **E-mail for actionable inbox items** – *accounts mode only* (issue #618). A
  round invitation or a friend request is also **e-mailed** to its recipient, not
  only dropped in the in-app inbox — an invitation exists to reach someone who is
  *not* in the app, so in-app-only delivery meant an invited stranger saw it
  whenever they next happened to log in. Only those two item types are mailed
  (an explicit allowlist, so a future inbox type mails nobody until someone
  decides it should), and nothing about the Freundeskreis feed ever is. Both can
  be switched off individually under **Konto → Benachrichtigungen**; the mail
  links there. Bounded three ways: at most **one message per recipient per
  hour** (several requests inside the window are combined into one that names
  the count), a quarter of the daily send budget reserved for verification and
  password mail that notifications may never touch, and no mail at all to guest
  demo accounts or unverified addresses. The body names the sender's public
  username and the kind of request — never a round name or any other free text.
- **„Was ist neu"** (issue #741). A small screen at `/neu`, reached from the
  account menu, listing the handful of genuinely new capabilities that have
  shipped — newest first, in your language: every entry is written in **every
  shipped locale** (issue #1087), so the screen never falls back to English for a
  language the rest of the app speaks. A **dot on the account button**
  appears when there is an entry you have not seen, and the „Was ist neu" row
  inside that menu repeats it (issue #764) — the button is a menu rather than a
  destination, so without the second mark the trail ends at five unlabelled
  rows. Opening the screen is the acknowledgement and clears both. Deliberately **pulled, never pushed**: no
  banner, no toast, no interstitial, because the app already has one strip that
  legally has to be read (the terms-change notice) and a second one on a cadence
  would teach people to dismiss both unread. The bar for adding an entry is high
  — a new capability, never a fix, a tweak or a redesign — so most releases add
  nothing to it. Entries live in the deployed code, so a
  self-hosted instance shows exactly what shipped with its version. With accounts
  off the screen still opens; there is simply no account to badge it against.
- **Account profiles** – *accounts mode only* (issues #558, #1132). Every account
  has a profile at `/u/‹username›`, reachable by clicking a name in the
  Freundeskreis and usable to check you have the right person **before** sending
  a request. Since #1132 the whole page is **one card in that account's own
  colour** — die Spielerkarte, the member page's Tischkarte for an account: the
  picture or initials inside a ring that IS the win rate, the initials again as a
  watermark, "member since ‹month› · N rounds · N games" under the name, a chip
  saying what the two of you are to each other, and — at most — the one friend
  action the moment calls for (send a request, or accept/decline one). Everything
  rarer moves into the „…" menu beside „Zurück": unfriend, withdraw a request,
  and report the account. On your own profile the picture wears a pencil and
  leads to Konto, which is where it is actually changed.
  Below the card — beside it from 1100px wide, in every design (#1583), with
  the card in the left column — is that account's activity, as a grid of tiles
  rather than a column of rows — **only between accepted friends**, and still only for activity
  after you became friends. No e-mail address is ever shown. Signing in is
  required, so profiles are not public web pages and are not crawlable.
- **Your own profile, and your record across rounds** – *accounts mode only*
  (issue #1089). „Mein Profil" in the account menu — and the handle on the Konto
  screen — open your own profile. It carries your **play record aggregated over
  every round you hold a seat in**, your own and ones shared with you: sessions
  played, wins, win rate, how you usually rate, the number of rounds and
  of distinct games played, and your favourite and strongest game. A
  game that sits on the shelf in several rounds counts once — entries are merged
  by their provider id, or by title when neither carries one. Below that is your
  own activity feed, with no cutoff. Accepted friends see the same record unless
  you switch it off (Konto → Profil; on by default); strangers and pending
  requests never do, and you always see your own. The record names **no round,
  no other member and no individual session or rating** — only figures and game
  titles (the favourite and strongest game, and the titles behind the
  Bestleistungen panel, issue #1631). Since #1132 it is the four figures of the card's strip —
  wins, win rate, sessions and how you usually rate — while the two that
  describe breadth rather than performance, the
  round and game counts, are the line under your name. The favourite and
  strongest game are the two ribboned boxes at the foot of the card.
  Under the figures sit the six **account Abzeichen** (issue #1389) —
  Sessions 25 · 100 · 250 · 500 · 1000, Siege 10 · 25 · 50 · 100 · 250,
  Runden 2 · 3 · 5, Jahre 1 · 2 · 3 (ladders lengthened in issue #1463),
  Spiele 10 · 25 · 50 · 100 (distinct games played, issue #1464) and
  Spielwirbel-Rekord 1 · 3 · 10 (issue #1788) —
  the round badges' own tiles and card, counted from the same totals the card
  prints (Jahre from the registration date). They reach exactly who the record
  reaches, and a demo account shows none.
- **„Dein Rückblick"** – *accounts mode only* (issue #1147). Your own profile —
  and only yours; friends never see it — has the Chronik's month/year picker for
  **you**, across every round you sit in: how many sessions you played, how many
  different games, your most-played game, the game **you** rated highest (your
  own ratings, not the group's score) and the games you played for the first
  time ever. It records what you played, not who won, so it carries no wins and
  no win rate. Months are counted by your device's own calendar, exactly like the
  Chronik's. „Teilen" makes the same shareable picture as the round recap, headed
  with your username instead of a round name.
- **Profile pictures** – *accounts mode only* (issue #841). An account can upload
  a picture, replace it or remove it again from the Konto screen; without one the
  app keeps showing the coloured tile with your initials, which also stands in if
  a picture ever fails to load. It appears wherever the account already does: the
  profile page, Freundeskreis tiles and requests, the friend feed, and any round
  seat linked to that account — the seat's **name** is unchanged either way.
  Uploads are re-encoded server-side to one square format with the image file's
  metadata (EXIF/GPS) stripped, so a phone photo's coordinates are never stored.
  Guest-demo accounts cannot set one, and since #877 they cannot read a profile
  at all — otherwise "signed-in" would include an account anyone gets in one
  unauthenticated request. Pictures are visible to real signed-in accounts only,
  and are reportable from the profile and from a feed tile.
- **Design (per user)** – *Der Tisch by default, Klassisch one tap away*
  (issues #1184, #1186, #1202). A design is the look the whole app wears **for
  you** — not for the round. Six are live: **Der Tisch** — dark felt, brass and
  paper cards, as if everything lay on the games table — **Ocean** (#1222), a
  light, water-blue design with rounded forms, **Das Programmheft** (#1383),
  black on paper with big numbers and a single vermilion, set like a printed
  theatre programme, **Die Brücke** (#1249), a dark command bridge of softly lit
  plates in cyan and amber, whose hub button reads „Mission starten",
  **Forest** (#1478), a light clearing at the edge of a wood — pale green
  paper, leaf-shaped corners and fireflies at dusk, where a Session's games are
  gathered on a tree stump — and **Klassisch**, the
  look the app started with, which stays selectable for good. Since the flip
  (#1202) Der Tisch is what every account wears until it chooses, and what a
  logged-out visitor sees (landing, sign-in, FAQ, legal pages). An account that
  has never been asked gets a one-time card offering the choice — picking
  Klassisch brings it back, „Später entscheiden" keeps Der Tisch — and the design
  can be changed any time with the **palette button in the top bar**, beside the
  language picker (#1429), or under **Konto → Design**; signed in, it applies on
  every screen and every device you sign in on. The palette button is there for
  everyone: a **logged-out visitor** picks for this device, and at login the
  account's design takes over again. Arrow keys preview a design; a tap, Enter or
  Space keeps it. The language picker beside it is drawn as a globe icon, like
  the bar's other buttons, and opens the same list.
  On a narrow phone, buttons that do not fit beside the home link fold into a
  **„…" button** at the end of the bar (#1460) — language first, then feedback,
  design, support, inbox and account last — and its menu does exactly what each
  folded button does. A folded inbox or account hands its unread dot to „…".
  Which designs exist is decided in code (`public/js/designs.js`), so a design
  under construction stays off a live instance until it is enabled
  (`docs/design/README.md`). An instance running **without accounts** keeps the
  choice on the device, and starts on Der Tisch.
- **Entdecken** – *live by default; PUBLIC_STATS_ENABLED=false takes it down* (issue #564). Publishes
  the whole instance at a glance: how many rounds, players, shelf games and
  played sessions it holds, plus the games on the most shelves and the ones most
  played this week / month / year / ever, and the best-rated. The three periods are
  *calendar* ones rather than the last 7/30/365 days (issue #964), so the
  month and year cards name the period they are showing („Meistgespielt im
  September 2026"); a period starts empty, so its card simply stays absent until
  enough has happened in it. The all-time card („Spielwirbels Dauerbrenner",
  issue #1035) names no period at all — it is the one durable fact about the
  instance's shelf, and it sits between the year card and the best-rated one.
  The best-rated card ranks on the same Spielwirbel-Score a round's Regal
  prints, plays included, and a game qualifies on ratings and plays together —
  so its line reads „Score 4,2 — 2 Bewertungen · 12 Sessions" (issue #1329).
  After the game cards come three *name* cards (issue #1557): the favourite
  designer, category and mechanic — the name whose games score highest on
  average, counting only games that already clear the best-rated card's
  evidence bar, and only once at least three such games across two accounts
  carry it. The names are BoardGameGeek's own, so they stay in English, and
  each links to its BoardGameGeek page when the instance knows its BGG id
  (issue #1638).
  Each name's game count („Score 4,3 — aus 4 Spielen") opens the games behind
  it — cover, title linking to BoardGameGeek and each game's own score, best
  first (issue #1560) — as a popover on a wide screen and a sheet on a phone.
  Every card is a short ranked list rather than one winner (issue #1424): the
  leader with its cover, then places 2 and 3 as compact rows. Each place clears
  the card's own minimum, so a card may show fewer than three and is never
  padded. Equal values share a place (1, 1, 3 — issue #1648), judged on the
  number the card shows, so two games both at „Score 4,2" are tied rather than
  ranked; everyone tied with third place is shown, up to five entries per card.
  Inside a tie the order is fixed rather than arbitrary: on the play cards the
  game that reached the count first leads, on the shelf card the one in more
  accounts' rounds, on „Bestbewertet" the higher unrounded score. Under Das Programmheft the four „Meistgespielt" cards are drawn as
  bars, each sized as a share of the leader's sessions. From 1280px the
  screen widens past the reading measure, so the cards run five across (three
  in Die Brücke and Das Programmheft) instead of leaving the margins empty.
  On the `/entdecken` screen only, two controls go deeper (issue #1732). The
  shelf, all-time, best-rated and three name cards get „Mehr anzeigen", which
  opens their top ten places — the same floors, the same shared places, never
  padded, and no button when nothing lies beyond what the card shows. The week
  and month cards get „Frühere Sieger": every completed week's or month's most
  played game, newest first, named by its date range or month — no session
  count, all tied games on a tie, and a period nobody cleared the card's
  minimum in left out. The history is recomputed from the sessions on every
  rebuild rather than stored, so raising a floor can remove an old winner. The
  landing page and the home tile stay at three places with neither control.
  The section appears on the logged-out landing
  page, on a shareable `/entdecken` screen and as a home-dashboard tile showing
  the first few rankings with their cover art —
  and, unlike everything above, is **public**: a visitor with no account sees it.
  Two consequences follow from that. Every game name comes from BoardGameGeek
  rather than from the title someone typed, so nothing user-authored can reach
  the page — which also means a hand-typed game counts in the totals but never
  appears in the rankings. And each figure stays hidden until enough is behind
  it (a ranking needs several *different* accounts behind it, not one account
  with several rounds),
  so the page fills in on its own as an instance grows instead of publishing a
  number that flatters nobody. Demo accounts are excluded throughout.
  Because the `/entdecken` screen is meant to be *shared* with people who have
  never seen the app, a logged-out visitor is offered a way in at the bottom of
  it (issue #786): the demo where the instance has one, otherwise registering or
  logging in. A logged-in visitor sees the statistics alone.
