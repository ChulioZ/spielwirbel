/* Spielwirbel – how long a session's game really took (#1770).
 *
 * A session in play carries `startedPlayingAt` (stamped when its game is chosen,
 * or when „Jetzt spielen" creates it) and, once played, `durationMinutes`: what
 * the timer measured, or what someone typed. This file holds the rules both ends
 * share — the bounds the result's field offers and `PUT …/sessions/:sid/duration`
 * validates, the timer's own reading, and the round's typical figure the
 * Spielepass prints — so the client and the route cannot disagree about any of
 * them (.claude/rules/shared-constants-across-the-stack.md). Pure and
 * dependency-free; both repo backends require it for `settlePlayDuration`.
 *
 * Part of the frontend; all files share one global script scope (load order: see
 * index.html). */

// A recorded duration, in whole minutes: one minute to one day. The ceiling is
// a full day's play, short of a timer nobody stopped for a week.
const DURATION_MIN = 1;
const DURATION_MAX = 1440;

// The timer records nothing below this. Choosing a game and marking it played
// straight away — a group that only opens the app after the game — reads as
// a one-minute play otherwise, and two of those would put a filler's figure on
// the Spielepass of a two-hour game. Typing a short figure stays possible: the
// floor only applies to what the timer writes by itself.
const DURATION_TIMER_FLOOR = 5;

function isValidDuration(v) {
  return Number.isInteger(v) && v >= DURATION_MIN && v <= DURATION_MAX;
}

// Whole minutes between two instants, or null when either is missing or
// unparsable, or the span is negative. Not clamped: callers decide what an
// out-of-range reading means (the running line shows it, the stamp refuses it).
function elapsedMinutes(startIso, endIso) {
  const a = Date.parse(startIso);
  const b = Date.parse(endIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.floor((b - a) / 60000);
}

// The finish transition's write, run by BOTH backends inside their session lock
// (so it is decided against the stored state, never a snapshot). Mutates `s`.
//
// Only when nothing is recorded yet: every winner-chip tap re-POSTs /finish,
// and an un-finish + re-finish must not overwrite a figure somebody corrected by
// hand. A reading under the floor or past a day records nothing — the field on
// the result stays empty for the group to fill in.
function settlePlayDuration(s, nowIso) {
  if (s.finished || isValidDuration(s.durationMinutes) || !s.startedPlayingAt) return;
  const m = elapsedMinutes(s.startedPlayingAt, nowIso);
  if (m != null && m >= DURATION_TIMER_FLOOR && m <= DURATION_MAX) s.durationMinutes = m;
}

// The round's own typical duration for one game: the median over its played
// sessions with a recorded duration, rounded to 5 minutes. Null below two such
// sessions — one evening is an anecdote, not „bei euch". Computed on demand from
// the sessions (CLAUDE.md: never denormalized), so deleting a session or
// clearing its minutes removes its effect.
const DURATION_MEDIAN_MIN_SESSIONS = 2;

function durationMedianOf(mins) {
  if (mins.length < DURATION_MEDIAN_MIN_SESSIONS) return null;
  const sorted = [...mins].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { minutes: Math.max(5, Math.round(median / 5) * 5), count: sorted.length };
}

const countsTowardDuration = (s) => s && s.finished && !s.cancelled && isValidDuration(s.durationMinutes);

function roundGameDuration(sessions, gameId) {
  return durationMedianOf((sessions || [])
    .filter((s) => countsTowardDuration(s) && s.chosenGameId === gameId)
    .map((s) => s.durationMinutes));
}

// Every game's typical duration at once (#1874): a Map of game id → what
// roundGameDuration answers, holding only the games that have one — built once
// per render or request from the round's sessions, never stored, so a newly
// timed session moves the figure everywhere on the next read.
//
// With `seatsOf` (#1877) — a session → seat count function, the caller's
// `sessionSeatCount` bound to the round — each entry also carries `bySeats`: a
// Map of seat count → { minutes, count } holding only the seat counts that pass
// the same DURATION_MEDIAN_MIN_SESSIONS threshold through the same median. A
// split evening contributes per table, at each table's own size, because only
// its finished child sessions count. Without `seatsOf` there is no `bySeats`.
function roundDurations(sessions, seatsOf) {
  const byGame = new Map();
  (sessions || []).forEach((s) => {
    if (!countsTowardDuration(s) || !s.chosenGameId) return;
    if (!byGame.has(s.chosenGameId)) byGame.set(s.chosenGameId, []);
    byGame.get(s.chosenGameId).push(s);
  });
  const index = new Map();
  byGame.forEach((list, gid) => {
    const d = durationMedianOf(list.map((s) => s.durationMinutes));
    if (!d) return;
    if (seatsOf) {
      const atSeats = new Map();
      list.forEach((s) => {
        const n = seatsOf(s);
        if (!isSeatCount(n)) return;
        if (!atSeats.has(n)) atSeats.set(n, []);
        atSeats.get(n).push(s.durationMinutes);
      });
      d.bySeats = new Map();
      [...atSeats.keys()].sort((a, b) => a - b).forEach((n) => {
        const m = durationMedianOf(atSeats.get(n));
        if (m) d.bySeats.set(n, m);
      });
    }
    index.set(gid, d);
  });
  return index;
}

const isSeatCount = (n) => Number.isInteger(n) && n > 0;

// The session → seat count function for `round`: the caller's `seatCount`, else
// the shared-scope `sessionSeatCount` (session-people.js) in the browser. Under
// Node that global does not exist, so a server caller that forgot to pass it
// THROWS rather than silently measuring every game at no table size.
function durationSeatsOf(round, deps) {
  const seatCount = (deps && deps.seatCount)
    || (typeof sessionSeatCount === 'function' ? sessionSeatCount : null);
  if (!seatCount) throw new TypeError('roundPlaytimeIndex: per-seat medians need deps.seatCount (sessionSeatCount)');
  return (s) => seatCount(round, s);
}

// Every game's medians WITH the per-seat breakdown, whatever the round setting
// (#1877) — the Spielepass's „Bei euch" informs either way.
function roundSeatDurations(round, deps) {
  return roundDurations(round && round.sessions, durationSeatsOf(round, deps));
}

// The index every playing-time reader hands `gamePlaytime` (draw-pool.js,
// #1876): `null` while the round has „Spieldauer aus euren Sessions" off, so
// the measured medians reach no figure at all, and the round's medians while it
// is on. Built from the round itself, never from a flag the caller passes
// alongside, so a reader cannot apply the medians to a round that did not
// choose them — nor forget the setting while remembering the sessions.
//
// `seats` (#1877): a reader that knows tonight's table — the draw, its setup
// preview, the vote cards and the shared ballot — passes its seat count, and
// each game then resolves to its median at EXACTLY that count, else its overall
// median. Never a guess between counts: a 3-seat table with data only at 2 and
// 4 reads the overall median. The resolved figure is folded into the index, so
// `gamePlaytime` and every reader below it stay seat-unaware. Screens without a
// table (Regal, hub, export…) pass no `seats` and get the overall medians.
function roundPlaytimeIndex(round, { seats, seatCount } = {}) {
  if (!(round && round.measuredPlaytime === true)) return null;
  if (!isSeatCount(seats)) return roundDurations(round.sessions);
  const index = new Map();
  roundSeatDurations(round, { seatCount }).forEach((d, gid) => {
    index.set(gid, d.bySeats.get(seats) || { minutes: d.minutes, count: d.count });
  });
  return index;
}

// How long a set of played sessions took together (#1772): the period recap's
// „12 Std. gespielt". Only sessions with a recorded duration contribute — an
// untimed evening is not zero minutes, it is unknown — so `timed` travels with
// the sum and the recap can say how many of `played` it covers. A split parent
// is not finished (its tables are), so a split evening counts per table, as
// the Chronik shows it.
function sessionsPlayTime(sessions) {
  let minutes = 0;
  let timed = 0;
  let played = 0;
  (sessions || []).forEach((s) => {
    if (!s || !s.finished || s.cancelled) return;
    played += 1;
    if (!isValidDuration(s.durationMinutes)) return;
    minutes += s.durationMinutes;
    timed += 1;
  });
  return { minutes, timed, played };
}

// The round's longest played session (#1772, Pokale's „Längste Session"),
// among those whose game still exists — the card names it, and a deleted game
// has nothing to name. Null until the first timed session. On a tie the most
// recent session wins: the card names ONE evening (its date is on it), and the
// fresher one is the one the group remembers.
function longestSession(sessions, games) {
  const known = new Set((games || []).map((g) => g.id));
  let best = null;
  (sessions || []).forEach((s) => {
    if (!s || !s.finished || s.cancelled || !known.has(s.chosenGameId) || !isValidDuration(s.durationMinutes)) return;
    if (!best || s.durationMinutes > best.durationMinutes
      || (s.durationMinutes === best.durationMinutes && String(s.createdAt) > String(best.createdAt))) best = s;
  });
  return best;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DURATION_MIN, DURATION_MAX, DURATION_TIMER_FLOOR, DURATION_MEDIAN_MIN_SESSIONS,
    isValidDuration, elapsedMinutes, settlePlayDuration, roundGameDuration,
    roundDurations, roundSeatDurations, roundPlaytimeIndex,
    sessionsPlayTime, longestSession,
  };
}
