/* Per-tap vote saving (#1891): every rating tap writes the voter's column SO FAR,
   so a phone that dies mid-run keeps what was already rated and the lobby can
   show „2 von 5" while someone is still at it.

   One request in flight at a time, and only the LATEST column is sent next.
   That ordering is the whole point of this file: two taps fired as two
   concurrent requests can land the wrong way round, and the server merges, so an
   older column landing last would put back a rating the voter had just changed.
   Serialised, the server always sees the voter's columns in the order they were
   made — and every request carries the whole column, so a dropped one costs
   nothing the next does not resend.

   A failed tap is not reported on its own (the next tap or the final send
   retries it); `flush()` rejects only when the LAST send failed, which is what
   the submit step has to know. */
function createVoteSync(send) {
  let pending = null;
  let inFlight = null;
  let lastError = null;
  let lastResult;

  function pump() {
    if (inFlight) return inFlight;
    if (!pending) return Promise.resolve();
    const column = pending;
    pending = null;
    inFlight = Promise.resolve()
      .then(() => send(column))
      .then((r) => { lastError = null; lastResult = r; }, (e) => { lastError = e; })
      // The next column goes as soon as this one is answered, not at the next
      // tap — or a voter's last rating would wait for a flush that may never come.
      .then(() => { inFlight = null; pump(); });
    return inFlight;
  }

  return {
    // Queue `column` as the newest state; a send still running carries an older
    // one, and this replaces whatever was waiting behind it.
    push(column) {
      pending = { ...column };
      pump();
    },
    // Resolve once everything pushed has been sent, with the last send's answer;
    // reject if the last send failed.
    async flush() {
      while (inFlight || pending) await pump();
      if (lastError) throw lastError;
      return lastResult;
    },
  };
}

// The cards a voter still has to rate: resuming a run starts at the first game
// they have not rated yet, and the server only ever tells them WHICH (never the
// values), so the run carries on with the remainder.
function unratedGames(games, ratedIds) {
  const rated = new Set(ratedIds || []);
  const rest = games.filter((g) => !rated.has(g.id));
  return rest.length ? rest : games;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createVoteSync, unratedGames };
}
