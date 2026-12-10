'use strict';

/* Vote secrecy while a session is still collecting votes (#209, widened in #655).

   `GET /api/rounds/:rid` ships every session's `votes` verbatim, and always did.
   That was harmless only while the hot-seat wizard kept every vote in a closure
   and POSTed the whole map at the end — there was simply nothing on the server to
   leak until the session was over.

   Since #655 there is no hot-seat mode: EVERY session collects each person's
   column the moment they submit it, from the lobby or through a shared vote link
   (#652). So the same untouched endpoint would hand the second voter the first
   voter's ratings — precisely what the handover screen's "don't peek" and the
   finale gate exist to prevent, delivered as JSON instead.

   So while a session is OPEN its vote VALUES are removed from the payload and
   only `votedIds` — who has finished — and `voteProgress` — how many cards each
   person has rated so far (#1891, counts only) — are left behind. That is exactly
   what the lobby needs to render "offen / 2 von 5 / abgestimmt" and nothing more. Once
   voting is closed (`done`) the full map goes out unchanged: that is the reveal,
   and every results/Chronik screen reads it.

   This used to be gated on a `deviceVoting` flag. Removing that condition made
   the redaction apply to every session rather than to an opt-in subset — one
   condition fewer, and it fails in the safe direction (it can only ever redact
   more, never less). */

// A session is open from the draw until someone closes voting. Cancelled counts
// as closed: nothing more will be collected, and a cancelled session's votes are
// already shown on its results screen.
//
// A direct-pick session (#532) is created `done: true` and so is never open —
// it has no voting phase at all, which is why this needs no mode check.
function isVotingOpen(session) {
  return !!session && !session.done && !session.cancelled;
}

// A column's rated games: only the ones this session drew and carry a numeric
// rating. A stray key (a game that was never on the table, an empty entry) is
// not a rating, so it can neither complete a column nor count towards progress.
function ratedGameIds(session, byGame) {
  if (!byGame || typeof byGame !== 'object') return [];
  return (session.gameIds || []).filter((gid) => {
    const v = byGame[gid];
    return !!v && typeof v === 'object' && Number.isFinite(v.rating);
  });
}

// Is this column COMPLETE — a rating for every drawn game? (#1891)
//
// Since #1891 a column is written one tap at a time, so a non-empty column only
// says the person has STARTED. Done means every card has a rating. A legacy
// session without `gameIds` has no list to complete against; there the
// pre-#1891 reading (any rating at all) is the only honest answer.
function isColumnComplete(session, byGame) {
  const gids = (session && session.gameIds) || [];
  if (!gids.length) return !!byGame && typeof byGame === 'object' && Object.keys(byGame).length > 0;
  return ratedGameIds(session, byGame).length === gids.length;
}

// Someone removed from the session (#1538) keeps their column for the shelf, but
// is no longer in it — counting them here would make the lobby's "3 of 4 voted"
// disagree with the four people it shows. Filtered by `removedPeople` rather than
// against the participant set, because a legacy session without `memberIds`
// has no participant list to filter against.
function presentColumns(session) {
  const votes = (session && session.votes) || {};
  const removed = new Set(((session && session.removedPeople) || []).map((r) => r.id));
  return Object.keys(votes).filter((pid) => !removed.has(pid)).map((pid) => [pid, votes[pid]]);
}

// Who has FINISHED voting (#1891: complete, not merely started). The lobby's
// "done", the hand-on, the close-as-primary and the vote link's `hasVoted` all
// read this — a person halfway through their cards is not done, and treating
// them as done would hand the phone on, or close the vote, under them.
//
// Presence of the key proves nothing (a column is created by the first tap), and
// neither does a non-empty map any more — only a rating per drawn game does.
function votedPersonIds(session) {
  return presentColumns(session)
    .filter(([, byGame]) => isColumnComplete(session, byGame))
    .map(([pid]) => pid);
}

// How far each person has got: `{ [personId]: ratedCount }` for everyone with at
// least one rating (#1891). COUNTS ONLY — which games and what values stay
// secret until the reveal, like the rest of an open session's votes.
function voteProgress(session) {
  const out = {};
  presentColumns(session).forEach(([pid, byGame]) => {
    const n = ratedGameIds(session, byGame).length;
    if (n > 0) out[pid] = n;
  });
  return out;
}

// Merge a (sanitized) partial column into the stored one, in place, and report
// whether that write is the one that COMPLETED it (#1891). Called inside the
// repo's atomic read-modify-write, so the before/after comparison and the
// `voted` log entry it decides cannot race another write of the same column.
//
// MERGED, never replaced: the client sends its whole column on every tap, but a
// resumed run (or the vote link after a reload) may carry only the cards it is
// still showing — replacing would silently delete the ratings given earlier.
function mergePersonColumn(session, personId, byGame) {
  if (!session.votes || typeof session.votes !== 'object') session.votes = {};
  const prev = session.votes[personId];
  const before = isColumnComplete(session, prev);
  session.votes[personId] = { ...(prev && typeof prev === 'object' ? prev : {}), ...byGame };
  return !before && isColumnComplete(session, session.votes[personId]);
}

// Strip in-flight vote values from a round SNAPSHOT on its way to the client.
//
// Pure: returns a new object graph for the sessions it changes and leaves the
// input untouched. The repo's reads are documented as deep-cloned snapshots, so
// mutating in place would be safe today — but this runs on every round read, and
// a redactor that quietly edits the store if that ever changes is not a trade
// worth making for one avoided allocation.
function redactRoundVotes(round) {
  if (!round || !Array.isArray(round.sessions)) return round;
  if (!round.sessions.some(isVotingOpen)) return round;
  return {
    ...round,
    sessions: round.sessions.map((s) =>
      isVotingOpen(s) ? { ...s, votes: {}, votedIds: votedPersonIds(s), voteProgress: voteProgress(s) } : s
    ),
  };
}

// Sanitize ONE person's column for a per-device write (#209).
//
// Deliberately stricter than the hot-seat `/results` path, which the data layer
// takes leniently: that one arrives from a closure the wizard just filled, while
// this is called once per person, mid-session, by whichever device that person is
// holding. So it keeps only games this session actually drew — a vote for a game
// that was never on the table would otherwise land in `gameStats()` and move a
// rating average that no screen can explain.
//
// The output shape is `{ rating }` and nothing else, identically for a member
// and a guest. It carried a second `retire` key for members only between #797
// and #909, which is the whole of what the guest asymmetry here ever was; with
// the option gone there is no per-role branch left to get wrong. An entry with
// no valid rating is dropped rather than stored as an empty vote, so "submitted
// nothing" stays distinguishable from "has not voted".
//
// It lives here rather than in lib/routes/sessions.js (its home until #652)
// because the public vote-link route now writes through the same path, and a
// second copy of these rules is how a link voter's column would quietly acquire
// a shape the in-app one refuses.
function sanitizePersonVotes(raw, session) {
  const drawn = new Set(session.gameIds || []);
  const out = {};
  Object.keys(raw && typeof raw === 'object' ? raw : {}).forEach((gid) => {
    if (!drawn.has(gid)) return;
    const v = raw[gid];
    if (!v || typeof v !== 'object') return;
    const n = Number(v.rating);
    if (!Number.isInteger(n) || n < 1 || n > 5) return;
    out[gid] = { rating: n };
  });
  return out;
}

/* Normalise a LEGACY `/results` payload: no `retire` key may be stored (#909).
 *
 * That route is the pre-#655 hot-seat wizard's, kept alive only because the
 * service worker serves the shell cache-first — so a browser still holding a
 * bundle old enough to offer a retirement control can still POST one here. It
 * takes a member's column leniently (`z.unknown()`), which is why this is a
 * normaliser rather than a validator: the point is not to reject the request,
 * it is to make sure the vote survives in the shape the readers understand.
 *
 * Same mapping as the two data migrations, and it has to stay that way — a
 * retire-ONLY vote becomes the 1, because there the flag WAS the vote and
 * dropping it alone would silently delete the opinion; a flag beside a stored
 * rating just goes. `=== true` deliberately, matching the jsonb comparison the
 * Postgres side spells by hand: the STRING "true" was never a retirement.
 *
 * It replaced `dropGuestRetireFlags()`, which stripped the flag from GUEST
 * columns only (#458) while a member's was a legitimate vote. There is no such
 * thing as a legitimate one any more, so the per-role branch collapsed into
 * this. Delete it with the route.
 */
function normalizeLegacyVotes(votes) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(votes)) return votes;
  Object.values(votes).forEach((byGame) => {
    if (!isObj(byGame)) return;
    Object.values(byGame).forEach((v) => {
      if (!isObj(v) || !('retire' in v)) return;
      if (v.retire === true && !Number.isFinite(v.rating)) v.rating = 1;
      delete v.retire;
    });
  });
  return votes;
}

// Who may have a column written for them: the members who joined plus this
// session's guests. Shared for the same reason as the sanitizer — the public
// route must admit exactly the people the in-app one does, no more.
function sessionParticipantIds(session) {
  const joined = new Set(session.memberIds || []);
  (session.guests || []).forEach((g) => joined.add(g.id));
  return joined;
}

module.exports = {
  isVotingOpen,
  votedPersonIds,
  voteProgress,
  ratedGameIds,
  isColumnComplete,
  mergePersonColumn,
  redactRoundVotes,
  sanitizePersonVotes,
  normalizeLegacyVotes,
  sessionParticipantIds,
};
