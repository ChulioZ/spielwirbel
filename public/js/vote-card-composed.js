/* Spielwirbel – the vote card as Der Tisch composes it (#1268: T2.4, T4.2 and
   T12.5 of docs/design/tisch/). Part of the frontend; all files share one
   global script scope (load order: see index.html).

   Two callers, one composition: the hot-seat card (`startVoting`,
   views-session.js) and the shared-link card (`renderVoteLinkCards`,
   views-vote-link.js). Those two files already promise each other identical
   markup (see views-vote-link.js's header), so the Tisch form of it lives here
   once rather than as a second pair of copies.

   What the design composes differently, and why it is markup and not paint:
   - A HEADER ON THE FELT, outside the paper card — who rates, „Spiel 2 von 3 ·
     Person 1 von 4", one dot per game, and the secrecy pill. Klassisch's
     `.vote__who` line and per-person progress bar are inside the card.
   - The card holds the cover BESIDE the title and a meta line (players ·
     playtime · owner), then the question and the faces.
   - Every face carries its WORD („gar nicht … unbedingt"), so the separate
     two-ended scale row goes.
   - A HAND-OFF LINE under the card on a shared device: who is next, or on the
     last person, that the result comes next.

   Klassisch never reaches a builder below except `voteMoodButton`, which
   draws the one face markup every design shares (#1530).
   No module.exports: everything here builds DOM, and a required file would
   enter the coverage report mostly unreachable
   (.claude/rules/frontend-helper-modules-and-coverage.md). The specs reach it
   through the jsdom harness (test/tisch-vote-card.test.js). */

'use strict';

// The word under each face, lowest rung first. The two ends are the keys the
// Klassisch scale row has always printed, so the words never disagree with it.
const VOTE_WORD_KEYS = ['vote.scaleLow', 'vote.scale2', 'vote.scale3', 'vote.scale4', 'vote.scaleHigh'];

const voteWord = (n) => t(VOTE_WORD_KEYS[n - RATING_MIN]);

/* A person's rating as the scale draws it: the rung's face and its word, never a
   number (#1537). For an AVERAGE as much as a single vote — `ratingRung` rounds
   it — because #1530 took the digits off the scale, and a „Ø 3,5" beside a score
   pill would hand back the arithmetic mean the Spielwirbel-Score deliberately
   is not. The face is aria-hidden, so a screen reader hears the word alone.
   Lives beside `voteWord` and reads it at CALL time, so the earlier-loaded views
   that use it (member, Pokale) are fine (.claude/rules/frontend-script-load-order.md). */
const ratingMark = (avg) => {
  const n = ratingRung(avg);
  return `<span class="rating-mark"><i class="ti ${ratingFace(n)} rating-mark__face" aria-hidden="true"></i><span class="rating-mark__word">${esc(voteWord(n))}</span></span>`;
};

/* One face on the 1–5 scale — the one builder both cards use, so the hot-seat
   and link surfaces cannot drift apart on the app's central control.

   A face is its glyph and its WORD, in every design, and nothing else (#1530).
   The rung's digit is gone on purpose: a voter who pressed „4" and „5" expects
   the score to be their mean, and the Spielwirbel-Score deliberately is not
   (vote-score.js weights the bottom rung and shrinks thin evidence). With no
   digit on screen there is no average to compute, so nothing to mismatch. The
   word is the tile's accessible NAME as well, so the digit does not just move
   into what a screen reader announces. Until #1530 Klassisch printed a digit
   instead of a word, and its markup was byte-for-byte the pre-#1268 inline
   loop; that promise ended here deliberately. */
/* The round's pitch line under the title (#1837) — one sentence the group wrote
   about the game, so a voter who does not know it learns what it is before
   rating it. The SAME markup on every card (both hot-seat cards and both link
   cards), so a design styles one element. A game without one renders nothing
   at all: no empty paragraph, no gap. The text is the round's own and goes in
   through esc() — never raw. */
function votePitchHtml(game) {
  const text = game && typeof game.pitch === 'string' ? game.pitch.trim() : '';
  return text ? `<p class="vote__pitch">${esc(text)}</p>` : '';
}

/* The voter's own taste hint under the pitch (#1839): „Könnte dir gefallen –
   wie Azul und Patchwork" on a game this voter has never rated or played, when
   it resembles the games they like (vote-hint.js decides; this only draws).
   The SAME markup on every in-app card, like the pitch, so a design styles one
   element. `person` is whoever's seat is voting, so on a shared device the hint
   follows the seat. A guest, a game without metadata, or no match renders
   nothing at all. The names are the round's own titles, through esc().

   Not on the shared-link card, on purpose: the ballot carries no round data to
   derive it from, and serving it would hand a member's taste to anyone who taps
   their name on a link nobody signs in to. */
function voteHintHtml(round, person, game) {
  const liked = voteTasteHint(round, person && person.id, game);
  if (!liked) return '';
  return `<p class="vote__hint">${esc(t('vote.tasteHint', { names: joinNames(liked.map((g) => g.title)) }))}</p>`;
}

/* Whether the worn design composes its vote card here rather than drawing
   Klassisch's. Ocean (#1213) and Die Brücke (#1240) take Der Tisch's
   composition and add their own side columns; Das Programmheft (#1374) takes
   it with „Zurück" as a word and the scale ends under the cells, and Forest
   (#1468) with its side columns and the dusk strip of hidden cards. Klassisch
   draws its own. One answer for the card, its faces and the review step
   (#1434), so the three cannot disagree about which shape is on screen. */
const voteCardComposed = () => designIs('tisch') || oceanWorn() || designIs('bruecke') || designIs('programmheft') || forestWorn();

// The word a face carries, in every design. Die Brücke names the two ends
// in its own words („kein Schub" … „volle Kraft"); the middle three keep the app's.
const voteSaidWord = (n) => (designIs('bruecke') && brueckeVoteWord(n)) || voteWord(n);

/* `label` makes a face with NO word under it, named by `label` alone — the
   „Wie war's?" verdict (#1849), where the vote's words („unbedingt", „volle
   Kraft") answer "do you want to play this?", not "how was it?". One markup
   shape still, so every design's `.mood` styling reaches both. */
function voteMoodButton(n, selected, { label } = {}) {
  // Ocean's and Die Brücke's stylesheets print only the two end words under the
  // faces; the middle three keep theirs as the tile's name.
  const said = label || voteSaidWord(n);
  const word = label ? '' : `<span class="mood__word">${esc(said)}</span>`;
  // aria-pressed carries the choice (#145): the selected face is otherwise
  // marked only by its fill, so nothing announced which rating was picked.
  const b = h(`<button class="mood${selected ? ' is-selected' : ''}"
           aria-pressed="${selected}" aria-label="${esc(said)}">
           <i class="ti ${ratingFace(n)}" aria-hidden="true"></i>${word}
         </button>`);
  if (selected) {
    /* --sc, not an inline `background`: an inline background is precisely
       what a design CANNOT override, and Der Tisch paints the chosen face
       as its brass plate rather than in the ramp's colour (#1191, T2.4).
       The continuous colour stays the default in CSS, so nothing moves
       under Klassisch. */
    b.style.setProperty('--sc', avgColor(n));
  }
  return b;
}

/* Where this person stands in the evening, and who takes the device next.

   Since #655 the lobby hands the wizard ONE person, so neither answer is in
   `order` — both are read off the session the lobby is showing, with the
   lobby's own rules, so the line under the card names the person the lobby
   will then lead with (views-session-live.js, `nextUp`/`iLead`):
   - your own unused seat leads, when this device has one and it is not you;
   - otherwise the first person still open, in seat order.
   `next: null` means nobody else is open: this is the last card run, and the
   line says the result comes next instead.

   A multi-person `order` (the pre-#655 hot-seat run, still supported by
   startVoting's signature) answers from the order itself. */
function voteTurn(round, session, order, person) {
  if (order.length > 1) {
    const at = order.findIndex((p) => p.id === person.id);
    return { n: at + 1, total: order.length, next: order[at + 1] || null };
  }
  const all = sessionPeople(round, session);
  const voted = new Set(session.votedIds || []);
  const others = all.filter((p) => p.id !== person.id);
  const mine = mySeatIn(round, session);
  const open = others.filter((p) => !voted.has(p.id));
  const mineOpen = mine && open.find((p) => p.id === mine.id);
  return {
    n: others.filter((p) => voted.has(p.id)).length + 1,
    total: all.length,
    next: mineOpen || open[0] || null,
  };
}

/* The line under the card. On a SHARED device only: „pass the device on" is
   advice about a phone going round the table, and someone alone with their own
   (skipIntro) has nobody to hand it to — unless they are the last, when "the
   result comes next" is true wherever they sit. */
function voteHandoffLine(turn, sharedDevice) {
  if (!turn.next) return t('vote.handoffLast');
  return sharedDevice ? t('vote.handoffNext', { name: personLabel(turn.next) }) : '';
}

// „2–5 Personen · 45 Min. · Gehört Jonas", from whatever the game carries. The
// owner part needs the round's members, which the link ballot does not have —
// so the link card simply prints the first two.
function voteMetaLine(game, round, session) {
  // The round's measured times (#1876), at this session's seat count (#1877);
  // the link ballot has no round, and its pair already IS what the round shows
  // (lib/routes/vote-link.js resolved it, at the same seat count).
  const playtimes = round ? roundPlaytimeIndex(round, { seats: session ? sessionSeatCount(round, session) : undefined }) : null;
  const parts = [playersText(game.minPlayers, game.maxPlayers), playtimeText(game, playtimes)];
  const owners = round ? ownerNames(round, game.ownerIds) : [];
  if (owners.length) parts.push(t('result.ownedBy', { names: joinNames(owners) }));
  return parts.filter(Boolean).join(' · ');
}

/* The card itself. Returns the `.vote` root with an empty `.rating` group for
   the caller to fill with voteMoodButton()s — the caller owns every handler,
   because the two cards advance, undo and submit differently.

   `.vote vote--split` stay on the root on purpose: `.app:has(> .vote--split)`
   centres the card on a wide screen (styles.css), and the beat's
   `.vote--advancing` lock is applied to whatever `app.querySelector('.vote')`
   returns. tisch.css turns the split grid off for `.vote--composed`.

   DOM order is reading order at every width: header (back, who, count, dots,
   pill), then the card (cover, title, meta, question, faces), then the line. */
/* The header's progress marks: one per game while they fit, ONE band past
   VOTE_MARKS_MAX (#1637). A mark is 11–28px wide depending on the design, so
   a long session ran the marks off a phone's edge — or, in a header whose name
   column was the flexible one, squeezed „Julian wertet" to a word per line. Ten
   is the most every composed design fits beside its back key at 320px
   (measured, see forest.css). The band is filled to the current game: `--at`
   is data the design paints from, and the count line above it carries the exact
   numbers, so both forms stay aria-hidden. */
const VOTE_MARKS_MAX = 10;

function voteFeltMarks(gameN, gameTotal) {
  if (gameTotal > VOTE_MARKS_MAX) {
    const at = `${(gameN / gameTotal * 100).toFixed(2)}%`;
    return `<span class="vote-felt__dots vote-felt__dots--band" aria-hidden="true"><span class="vote-felt__band" style="--at:${at}"></span></span>`;
  }
  const dots = [];
  for (let i = 1; i <= gameTotal; i++) {
    const state = i < gameN ? ' is-done' : i === gameN ? ' is-current' : '';
    dots.push(`<span class="vote-felt__dot${state}"></span>`);
  }
  return `<span class="vote-felt__dots" aria-hidden="true">${dots.join('')}</span>`;
}

function composedVoteCard({ person, count, roundName, gameN, gameTotal, secret, game, meta, handoff, hint }) {
  const imgStyle = game.image ? `style="background-image:url('${coverUrl(game.image, COVER_HERO)}')"` : '';
  return h(`<div class="vote vote--split vote--composed">
      <div class="vote-felt">
        <button class="vote__undo" id="backBtn" type="button" aria-label="${esc(t('vote.back'))}" title="${esc(t('vote.back'))}"><i class="ti ti-chevron-left" aria-hidden="true"></i></button>
        <div class="vote-felt__who">
          <p class="vote-felt__name">${esc(t('vote.rates', { name: personLabel(person) }))}</p>
          <p class="vote-felt__count">${esc(count)}${roundName ? `<span class="vote-felt__round"> · ${esc(roundName)}</span>` : ''}</p>
        </div>
        ${voteFeltMarks(gameN, gameTotal)}
        ${secret ? `<div class="vote__secret"><i class="ti ti-eye-off" aria-hidden="true"></i> ${esc(t('vote.handoverSub'))}</div>` : ''}
      </div>
      <div class="vote__card">
        <div class="vote__img${isThumbCover(game.image) ? ' cover--thumb' : ''}" ${imgStyle}>${coverPlaceholder(game)}</div>
        <h1 class="vote__title" tabindex="-1">${esc(game.title)}</h1>
        ${votePitchHtml(game)}
        ${hint || ''}
        ${meta ? `<p class="vote__meta">${esc(meta)}</p>` : ''}
        <div class="vote__q" id="voteQ">${esc(t(designIs('bruecke') ? 'vote.questionBruecke' : 'vote.question'))}</div>
        <div class="rating" role="group" aria-labelledby="voteQ"></div>
      </div>
      ${handoff ? `<p class="vote__handoff">${esc(handoff)}</p>` : ''}
    </div>`);
}

/* T12.5's opening on the link: the wordmark on its brass plate, whose round
   this is, and that no account is needed. It replaces the claim step's page
   head under Der Tisch; the h1 stays an h1.

   The sheet also makes a privacy promise („… und niemand sieht, wie du
   gewertet hast"). It is untrue — after the reveal a round DOES see who rated
   what (the Spielepass's „Wer wie gewertet hat") — so the operator dropped the
   promise outright rather than soften it (merge interview, 2026-09-24). */
function composedVoteLinkIntro(ballot) {
  return h(`<header class="vote-link-intro">
      <span class="vote-link-intro__mark">${esc(t('app.title'))}</span>
      <h1 class="vote-link-intro__title">${esc(t('voteLink.introFor', { round: ballot.roundName }))}</h1>
      <p class="vote-link-intro__note">${esc(t('voteLink.introNote'))}</p>
    </header>`);
}
