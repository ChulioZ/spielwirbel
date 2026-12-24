/* Spielwirbel – client-side routing. Maps the URL to a view and back, so a
   reload keeps the current screen and stable views are shareable by link.
   Part of the frontend; all files share one global script scope (load order:
   see index.html). Uses the History API (clean paths, no hash); the server
   serves index.html for these paths (SPA fallback in lib/app.js).

   The stable views call syncUrl() at their start to reflect themselves in the
   URL. The transient voting/finale/start-session screens hold unsaved local
   state, so they can't be rebuilt from a path: they push history entries like
   everything else (#329) but re-render themselves from memory via a *flow*
   (below), and cold-loading such a URL falls back to the round hub. */

'use strict';

// True only while the router itself is driving navigation (cold load or a
// Back/Forward popstate). In that case the resolved view must *replace* the
// current history entry instead of pushing a new one — pushing would corrupt
// Back/Forward and add phantom entries when a path normalizes (e.g.
// /round/:rid/start -> /round/:rid).
let routing = false;

// Monotonic index of the current history entry within *this app's* navigation.
// It starts at 0 for the entry we load into, and increments only when we push a
// new entry (a genuine forward navigation). Stored in each entry's state so a
// Back/Forward restores the right index. navBack() uses it to tell "there is an
// earlier in-app view to go back to" (idx > 0) from "this is the entry we
// cold-loaded into" (idx === 0), so a deep link's Back falls back to a parent
// instead of leaving the app.
let navIndex = 0;

// A *flow* is a run of history entries whose screens hold unsaved in-memory
// state and therefore cannot be re-rendered from their URL (today: the session
// flow — setup, hot-seat voting steps, finale). While one is registered it gets
// first refusal on popstate and re-renders its own step from memory; anything
// it doesn't recognise ends it and routes normally. A cold load registers no
// flow, so those URLs fall through to resolveRoute() and land on the hub.
let activeFlow = null;
// Optional companion predicate: "may the user leave this flow right now?".
// Answering false aborts the navigation (e.g. votes would be discarded).
let activeGuard = null;

function beginFlow(onPopstate, guard) {
  activeFlow = onPopstate;
  activeGuard = guard || null;
}

function endFlow() {
  activeFlow = null;
  activeGuard = null;
}

// Called by every in-app exit that could abandon a flow (the top-bar home
// button, the flow's own "Zurück" button, a Back that leaves it). Returns false to
// abort the navigation; on a permitted leave it also ends the flow, so callers
// only ever write `if (confirmLeave()) …`. The guard does its own teardown —
// it is the only thing that knows what "unsaved" means for that screen.
function confirmLeave() {
  if (activeGuard && !activeGuard()) return false;
  endFlow();
  return true;
}

// Canonical paths for the routable views. A view syncs its URL through these,
// and since #330 the navigation elements pointing at that view carry the same
// path as a real href — so "where does this control go?" is answered in one
// place instead of being spelled out at each call site.
// (The *transient* session-flow paths live in session-path.js: they are
// deliberately not resolvable, so they are not link targets either.)

// A round, or one of its sub-screens — the four hub tabs plus retired /
// completed / design / tags / settings. The Start tab has the bare round URL.
function roundPath(rid, sub) {
  return sub && sub !== 'start' ? `/round/${rid}/${sub}` : `/round/${rid}`;
}
// A public account profile (#558). The username is the path segment, so it is
// encoded here rather than at each link site — usernames are user-chosen and
// need not be URL-safe.
const profilePath = (username) => `/u/${encodeURIComponent(username)}`;
// One direct conversation (#1783), keyed by the other account's id rather than
// its username: a rename must not break a link already sitting in the inbox.
const directThreadPath = (uid) => `/freunde/nachrichten/${encodeURIComponent(uid)}`;
// The public vote link (#652) lives in js/vote-path.js — the server builds the
// same path when it draws the QR code (#1170), so the shape has one home.
const gamePath = (rid, gid) => `/round/${rid}/game/${gid}`;
const memberPath = (rid, mid) => `/round/${rid}/member/${mid}`;
const resultsPath = (rid, sid) => `/round/${rid}/session/${sid}`;

// Reflect the current view in the URL. Called synchronously at the start of
// each routable show*(). While the router is driving (routing === true) or the
// path already matches, it replaces; otherwise it pushes a new history entry.
//
// RETURNS whether this is a fresh ARRIVAL at the screen rather than the screen
// re-rendering itself in place (#1041). That is not the same question as
// push-vs-replace below — a Back button or a cold deep link arrives through the
// replace branch, and both are arrivals — so it is spelled separately: a
// re-render is the case where nothing is driving us and the URL is already ours
// (updateGame() -> showGameDetail() after every PATCH, and `currentView()` on a
// language switch). A view that plays an entry animation gates it on this;
// without it the whole screen replays every time a tag is edited.
//
// Returning it rather than exporting a flag keeps the answer tied to the one
// call that computes it — a getter read later would be stale after the first
// `await` in an async view.
function syncUrl(path) {
  // Every view calls this first, so it is also where an open popover editor
  // dies. openPopover() closes on mousedown-outside, Escape, scroll and resize —
  // none of which a keyboard-activated link (Enter fires click with no
  // mousedown) or the browser's Back button produces — so without this the
  // editor floated over the NEXT screen, and `activePopover` kept uiBusy() true
  // until the next mousedown (2026-09-08 audit). Sheets need nothing here: they
  // own a history marker and handleSheetPop closes them.
  closePopover();
  // It also doubles as the navigation signal for
  // the SWR cache: bumping the token retires any background refresh armed by
  // the previous view (core.js swrRead) — a late response updates the cache
  // but must never re-render a view the user already left.
  swrRenderToken += 1;
  const arrival = routing || path !== location.pathname;
  if (routing || path === location.pathname) {
    history.replaceState({ path, idx: navIndex }, '', path);
  } else {
    navIndex += 1;
    history.pushState({ path, idx: navIndex }, '', path);
    /* A forward navigation lands at the top of the new screen (#623).
       `pushState` does not touch scroll, so without this the offset carries over
       and the browser merely clamps it to the new document — measured: a Regal
       (8871px) at 2600 opening a game detail (2080px) landed at 2080, the very
       bottom of it, past the cover, the title and every chip.

       Two things here are load-bearing and both fail silently:

       - **AFTER pushState, never before.** The browser records the OUTGOING
         entry's scroll position at navigation time, so resetting first writes 0
         into that entry and destroys back-restoration. Measured in isolation:
         push-then-scroll restores 2600, scroll-then-push restores 0.
       - **This branch only.** The replace branch is also how a screen re-renders
         itself in place (updateGame() -> showGameDetail() after every PATCH, and
         the same shape in showMember/showFriends), where jumping to the top on
         every rename would be wrong. */
    window.scrollTo(0, 0);
  }
  return arrival;
}

// Generic "Zurück": return to the previous in-app view. If there is one
// (navIndex > 0, i.e. we pushed at least one entry to get here) go back through
// history — which restores the exact previous view, tab and scroll position,
// and stays consistent with the browser's Back button. Otherwise (a cold-loaded
// deep link with no in-app history behind it) run the caller's fallback so we
// land on a sensible parent instead of leaving the app.
function navBack(fallback) {
  if (navIndex > 0) {
    history.back();
  } else if (typeof fallback === 'function') {
    fallback();
  }
}

// Map a URL path to the view that renders it. Returns a zero-arg function that
// invokes the matching show*(); unknown paths fall back to Home. Routes for the
// transient voting/finale screens deliberately don't exist, so their (stale)
// URLs resolve to the round hub or Home here.
// A capability link's token segment, decoded — or left as it is when its
// percent-encoding is malformed (`/join/%ZZ`), which decodeURIComponent throws
// on mid-routing. The raw segment is no real token, so the screen's own server
// round-trip lands on its dead-link state instead of the routing failing (#1515).
function safeDecodeSegment(seg) {
  try { return decodeURIComponent(seg); } catch { return seg; }
}

function resolveRoute(pathname) {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length === 0) return () => showHome();
  if (parts[0] === 'inbox') return () => showInbox(); // #207; showInbox sends a logged-out visitor Home
  // A direct conversation (#1783); guarded in the view like the screen it hangs off.
  if (parts[0] === 'freunde' && parts[1] === 'nachrichten' && parts[2]) {
    const uid = safeDecodeSegment(parts[2]);
    return () => showDirectThread(uid);
  }
  if (parts[0] === 'freunde') return () => showFriends(); // #325; showFriends sends a logged-out visitor Home
  if (parts[0] === 'konto') return () => showAccount(); // #482; showAccount sends a logged-out visitor Home
  // „Was ist neu" (#741). Guarded in the view like its neighbours, but one step
  // looser: only an accounts-mode visitor who is logged OUT goes Home, so the
  // list still renders on a password-only or open self-hosted instance, where
  // there is no account to badge it against.
  if (parts[0] === 'neu') return () => showNews();
  // Instance-wide public statistics (#564). Unlike every other route above it is
  // NOT guarded on being logged in: the whole point of publishing this is that it
  // is public, so the URL has to be shareable to someone who has no account. The
  // screen renders its own honest empty state when the feature is off.
  if (parts[0] === 'entdecken') return () => showEntdecken();
  // A public account profile (#558); showProfile sends a logged-out visitor
  // Home. The segment is decoded here because resolveRoute splits the raw
  // pathname — profilePath encoded it.
  if (parts[0] === 'u' && parts[1]) return () => showProfile(decodeURIComponent(parts[1]));
  // The three auth screens (#501). Each show*() guards itself the way
  // showInbox/showAccount do, only inverted: a logged-IN visitor goes Home, as
  // does anyone on a legacy (accounts-off) instance, which has no auth screens
  // at all. '/' is deliberately NOT here — it stays showHome(), which hands a
  // logged-out visitor to the landing page (views-home.js).
  // Voting by shared link (#652) — the app's one PUBLIC view. It guards nothing
  // itself: the token is the whole credential, and the server decides whether it
  // still opens a ballot. Reachable logged-in as well as logged-out (a
  // participant may hold an account without having claimed the round's seat), so
  // it sits here in the ordinary table rather than being an auth-screen special
  // case — bootApp only has to make sure a logged-out visitor gets here instead
  // of the login screen.
  if (parts[0] === 'vote' && parts[1]) return () => showVoteLink(safeDecodeSegment(parts[1]));
  // A round invite link (#1515). The screen handles both states itself — the
  // confirmation for an account, the way to sign in for everyone else.
  if (parts[0] === 'join' && parts[1]) return () => showJoinLink(safeDecodeSegment(parts[1]));
  // An AI app asking for access to the account (#1898), both states like /join.
  if (parts[0] === 'connect' && parts[1]) return () => showConnect(safeDecodeSegment(parts[1]));
  // The account's price watches (#680) — guarded in the view, like /inbox.
  if (parts[0] === 'preisalarme') return () => showPriceWatches();
  // The weekly quiz (#743) — guarded in the view, like /preisalarme. Its public
  // statistics and archive answer logged out too, like /entdecken.
  if (parts[0] === 'quiz' && parts[1] === 'archiv') return () => showQuizArchive();
  if (parts[0] === 'quiz') return () => showQuiz();
  if (parts[0] === 'login') return () => showLogin();
  if (parts[0] === 'register') return () => showRegister();
  if (parts[0] === 'forgot-password') return () => showForgot();
  if (parts[0] === 'round') {
    if (parts[1] === 'new') return () => showNewRound();
    const rid = parts[1];
    if (!rid) return () => showHome();
    const sub = parts[2];
    if (!sub || sub === 'start') return () => showRound(rid, 'start');
    if (['regal', 'chronik', 'pokale', 'chat'].includes(sub)) return () => showRound(rid, sub);
    if (sub === 'retired') return () => showRetired(rid);
    if (sub === 'completed') return () => showCompleted(rid);
    if (sub === 'wishlist') return () => showWishlist(rid);
    if (sub === 'guestgames') return () => showGuestGames(rid);
    if (sub === 'recommendations') return () => showRecommendations(rid);
    if (sub === 'shelf-profile') return () => showShelfProfile(rid);
    // The marker screen's old address (#1581 put the picker on Einstellungen).
    if (sub === 'design') return () => showRoundSettings(rid);
    if (sub === 'tags') return () => showTags(rid);
    if (sub === 'settings') return () => showRoundSettings(rid);
    if (sub === 'game' && parts[3]) return () => showGameDetail(rid, parts[3]);
    if (sub === 'member' && parts[3]) return () => showMember(rid, parts[3]);
    if (sub === 'session' && parts[3]) {
      // The flow's transient screens (…/session/new, …/vote/:step, …/finale)
      // hold votes that only ever lived in memory, so a cold load can't restore
      // one — and neither can any other unknown sub-path. Land on the round hub
      // instead, where an abandoned draw is offered as an in-progress ticket.
      if (parts[3] === 'new' || parts[4]) return () => showRound(rid, 'start');
      return () => showResultsById(rid, parts[3]);
    }
    // Unknown sub-path under a round -> that round's hub.
    return () => showRound(rid, 'start');
  }
  return () => showHome();
}

// Render the view for a URL path (cold load and Back/Forward). `routing` makes
// the resolved view replace rather than push, so history stays consistent.
function routeTo(pathname) {
  routing = true;
  try {
    resolveRoute(pathname)();
  } finally {
    routing = false;
    // From here on a committed design change has a screen to re-render.
    designViewsReady();
  }
}

// Cold-load a finished session's results from IDs alone (showResults normally
// receives full objects). Falls back gracefully if the round or session is gone.
async function showResultsById(rid, sid) {
  let round;
  try {
    round = await fetchRound(rid);
  } catch {
    return showHome();
  }
  let session = round.sessions.find((s) => s.id === sid);
  // `fetchRound` is stale-while-revalidate, so a session created on ANOTHER
  // device is missing from this one's cache until the background refresh lands —
  // and by then this function has already given up and rendered the hub. Cheap
  // because it only runs when the lookup actually failed, and it is what makes a
  // shared session URL work on first open: the per-device lobby (#209) is
  // reached by exactly such a link.
  if (!session) {
    try {
      round = await fetchRoundFresh(rid);
    } catch { return showRound(rid, 'start'); }
    session = round.sessions.find((s) => s.id === sid);
  }
  if (!session) return showRound(rid, 'start');
  // A session still collecting votes shows the lobby at this URL instead of
  // results — there are no results yet, and the lobby is where every
  // participant's device belongs while voting is open. Safe to resolve on a cold
  // load precisely because its state is all server-side, which is what separates
  // it from the transient vote-step paths above. Since #655 that is every open
  // session, not an opt-in subset.
  if (!session.done && !session.cancelled) {
    return showSessionLobby(round, session);
  }
  showResults(round, session);
}

// Back/Forward: the browser has already updated location, so restore our index
// from the entry we landed on, then just re-render it. An active flow gets the
// entry first — it can rebuild its own step from memory, which routeTo() never
// could — and only a path it declines falls through to normal routing.
window.addEventListener('popstate', (e) => {
  navIndex = (e.state && typeof e.state.idx === 'number') ? e.state.idx : 0;
  // A sheet's marker gets first refusal (#333): if a sheet is open this pop is
  // Back dismissing it; if we still owe a pushed marker this pop is that marker
  // being consumed after a programmatic close. Either way the router swallows it.
  if (handleSheetPop()) return;
  if (activeFlow && activeFlow(location.pathname)) return;
  endFlow();
  routeTo(location.pathname);
});
