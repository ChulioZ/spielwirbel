'use strict';

/*
 * Service worker (issue #142): makes the SPA installable and usable offline.
 *
 * Strategy — deliberately minimal, no build step required (matches the app's
 * no-bundler stance):
 *  - Precache the static app shell on install (HTML/CSS/JS/manifest/icons).
 *  - Navigations: network-first, falling back to the cached shell offline, so an
 *    online visit always hits the server (which decides the auth gate, #129) and
 *    only offline serves the cached shell.
 *  - Other same-origin assets: cache-first (fast repeat loads, offline capable).
 *  - /api/ and /uploads/ are NEVER cached — API responses are live data and
 *    /uploads/ is auth-gated user cover art; both must always go to the network.
 *
 * CACHE version: bump it whenever a shell asset changes, so the cache-first
 * assets don't serve stale JS/CSS — a new name re-precaches the shell and
 * `activate` drops the old cache. The optional production build (`npm run
 * build`, #141) content-hashes the js/css AND rewrites this literal to a
 * content-derived name, so a *built* deploy self-invalidates a js/css change on
 * its own. It does NOT for anything copied through unhashed (this manifest,
 * icons, fonts, tabler-icons.css): no hashed filename moves, so the digest — and
 * the whole built sw.js — would come out byte-identical and no browser would
 * ever see an update. The build therefore mixes THIS literal into the derived
 * name (#617), which makes the manual `vN` bump the only working invalidation
 * for those assets, in production as well as dev. Bump it for any shell asset.
 * See .claude/rules/frontend-build-cache-busting.md.
 */

const CACHE = 'spielwirbel-shell-v596';

// Everything the app needs to boot offline. Kept in sync with the <script>/<link>
// order in index.html; each entry must be a real, servable path or install fails
// (cache.addAll rejects on any 404). Fonts' own woff2 files are picked up lazily
// by the cache-first handler on first use rather than listed here.
//
// The landing-page screenshots (/img/landing-*.<locale>.webp, #438/#457) are
// deliberately NOT listed, for the same reason as icons/og-image.png: only a
// logged-OUT visitor ever sees the landing page, and precaching them would cost
// every installed user ~120 KB of downloads for images their app will never
// render. Since #457 there is a set per locale, so listing them would cost that
// again per language — the reasoning got stronger, not weaker.
const SHELL = [
  '/index.html',
  '/styles.css',
  // Per-design override stylesheets (#1184). Shell assets like any other:
  // precached so a design works offline, and listed here rather than left to
  // the cache-first handler because design.js injects them at runtime — an
  // unlisted one would be fetched from the network on first wear and then
  // cached forever under whatever it happened to get.
  '/css/designs/tisch.css',
  '/css/designs/ocean.css',
  // The two Ocean faces (#1210) ARE listed, unlike every other woff2 (see the
  // comment above SHELL): the design must render in its own type offline, and a
  // face the cache-first handler has never been asked for is simply absent
  // there, so an offline Ocean would fall back to the system sans. Five files,
  // about 58 KB. The Tisch faces are still lazy, which is a question for its
  // own flip (#1202) rather than one to settle here.
  '/fonts/comfortaa-latin-700-normal.woff2',
  '/fonts/figtree-latin-400-normal.woff2',
  '/fonts/figtree-latin-500-normal.woff2',
  '/fonts/figtree-latin-600-normal.woff2',
  '/fonts/figtree-latin-700-normal.woff2',
  // Die Bruecke (#1237): its sheet and its three faces, listed for the same
  // reason as Ocean above. Eight woff2, about 136 KB.
  '/css/designs/bruecke.css',
  '/fonts/chakra-petch-latin-600-normal.woff2',
  '/fonts/chakra-petch-latin-700-normal.woff2',
  '/fonts/ibm-plex-sans-latin-400-normal.woff2',
  '/fonts/ibm-plex-sans-latin-500-normal.woff2',
  '/fonts/ibm-plex-sans-latin-600-normal.woff2',
  '/fonts/ibm-plex-mono-latin-400-normal.woff2',
  '/fonts/ibm-plex-mono-latin-500-normal.woff2',
  '/fonts/ibm-plex-mono-latin-600-normal.woff2',
  // Das Programmheft (#1371): its stylesheet and its two faces, listed for the
  // same reason as the Ocean pair above. Anton is one file (declared as the
  // weight range 400 800), Archivo three. About 80 KB.
  '/css/designs/programmheft.css',
  '/fonts/anton-latin-400-normal.woff2',
  '/fonts/archivo-latin-400-normal.woff2',
  '/fonts/archivo-latin-600-normal.woff2',
  '/fonts/archivo-latin-700-normal.woff2',
  // Forest (#1465): its stylesheet and its two faces, listed for the same
  // reason as the Ocean pair above. Young Serif is one file (declared as the
  // weight range 400 800), Alegreya Sans three. About 100 KB.
  '/css/designs/forest.css',
  '/fonts/young-serif-latin-400-normal.woff2',
  '/fonts/alegreya-sans-latin-400-normal.woff2',
  '/fonts/alegreya-sans-latin-700-normal.woff2',
  '/fonts/alegreya-sans-latin-800-normal.woff2',
  '/manifest.webmanifest',
  '/fonts/tabler-icons.css',
  '/js/error-report.js',
  '/js/locales.js',
  '/js/guide-paths.js',
  '/js/i18n.js',
  '/js/lang/en.js',
  '/js/lang/de.js',
  '/js/lang/es.js',
  '/js/lang/fr.js',
  '/js/lang/it.js',
  '/js/lang/nl.js',
  '/js/lang/pt.js',
  '/js/lang/fi.js',
  '/js/lang/ko.js',
  '/js/cover.js',
  '/js/cover-size.js',
  '/js/tag-icons.js',
  '/js/swr.js',
  '/js/focus-trap.js',
  '/js/page-lock.js',
  '/js/keyboard-viewport.js',
  '/js/sheet.js',
  '/js/session-path.js',
  '/js/nav-link.js',
  '/js/auth-error.js',
  '/js/username-policy.js',
  '/js/passkey.js',
  '/js/demo-marker.js',
  '/js/member-colors.js',
  '/js/tag-name-policy.js',
  '/js/member-active.js',
  '/js/round-marker.js',
  '/js/round-theme.js',
  '/js/designs.js',
  '/js/design-picker.js',
  '/js/design-menu.js',
  '/js/topbar-overflow.js',
  '/js/design.js',
  '/js/round-roles.js',
  '/js/draw-pool.js',
  '/js/game-loan.js',
  '/js/provider-info-fields.js',
  '/js/bgg-links.js',
  '/js/filter-panel.js',
  '/js/session-people.js',
  '/js/session-ratings.js',
  '/js/vote-score.js',
  '/js/taste-vector.js',
  '/js/rating-faces.js',
  '/js/vote-advance.js',
  '/js/vote-sync.js',
  '/js/wish-expansion.js',
  '/js/bulk-tidy.js',
  '/js/session-outcome.js',
  '/js/session-tally.js',
  '/js/table-split.js',
  '/js/session-log.js',
  '/js/played-on.js',
  '/js/play-import.js',
  '/js/myludo-import.js',
  '/js/session-order.js',
  '/js/point-records.js',
  '/js/game-records.js',
  '/js/session-duration.js',
  '/js/purchase-price.js',
  '/js/game-pitch.js',
  '/js/avatar-policy.js',
  '/js/cover-policy.js',
  '/js/photo-policy.js',
  '/js/member-avatar.js',
  '/js/owner-picker.js',
  '/js/news.js',
  '/js/simple-mode.js',
  '/js/doc-title.js',
  '/js/popover-fit.js',
  '/js/topbar-fit.js',
  '/js/report-link.js',
  '/js/round-chat.js',
  '/js/push-client.js',
  '/js/install-prompt.js',
  '/js/popover.js',
  '/js/tag-chips.js',
  '/js/vendor/sortable.min.js',
  '/js/reorder-drag.js',
  '/js/game-stats.js',
  '/js/live-region.js',
  '/js/core.js',
  '/js/empty-state.js',
  '/js/seat-picker.js',
  '/js/guest-picker.js',
  '/js/guest-games-sheet.js',
  '/js/team-picker.js',
  '/js/start-player.js',
  '/js/start-player-view.js',
  '/js/setup-addons.js',
  '/js/game-info.js',
  '/js/score-info.js',
  '/js/auth-tokens.js',
  '/js/account.js',
  '/js/views-auth.js',
  '/js/demo-account.js',
  '/js/account-chrome.js',
  '/js/ranking.js',
  '/js/podium.js',
  '/js/session-share.js',
  '/js/bgstats.js',
  '/js/recap.js',
  '/js/vote-boost.js',
  '/js/period-recap.js',
  '/js/account-recap.js',
  '/js/recap-card.js',
  '/js/card-glyphs.js',
  '/js/recap-card-tisch.js',
  '/js/recap-card-ocean.js',
  '/js/recap-card-bruecke.js',
  '/js/recap-card-programmheft.js',
  '/js/recap-card-forest.js',
  '/js/shelf-profile-card.js',
  '/js/result-card.js',
  '/js/hub-insights.js',
  '/js/shelf-profile.js',
  '/js/hub-fill.js',
  '/js/lookup-cover.js',
  '/js/vote-path.js',
  '/js/lookup-score.js',
  '/js/lookup.js',
  '/js/lookup-title.js',
  '/js/lookup-nav.js',
  '/js/bgg-covers.js',
  '/js/cover-picker.js',
  '/js/support.js',
  '/js/confirm-dialog.js',
  '/js/off-shelf.js',
  '/js/round-rail.js',
  '/js/landing-moments.js',
  '/js/views-landing.js',
  '/js/views-home.js',
  '/js/views-round.js',
  '/js/saved-filters.js',
  '/js/draw-boost-setting.js',
  '/js/measured-playtime-setting.js',
  '/js/stage-state.js',
  '/js/hub-cards.js',
  '/js/hub-stage-say.js',
  '/js/simple-mode-prompt.js',
  '/js/hub-reflow.js',
  '/js/ocean-hub.js',
  '/js/programmheft-hub.js',
  '/js/bruecke-hub.js',
  '/js/forest-hub.js',
  '/js/bruecke-shelf.js',
  '/js/forest-shelf.js',
  '/js/views-round-start.js',
  '/js/regal-bulk.js',
  '/js/views-regal.js',
  '/js/views-period-recap.js',
  '/js/views-shelf-profile.js',
  '/js/round-head-lines.js',
  '/js/views-chronik.js',
  '/js/views-pokale.js',
  '/js/views-pokale-plaques.js',
  '/js/views-recap.js',
  '/js/views-archive.js',
  '/js/views-recommend.js',
  '/js/game-editors.js',
  '/js/loan-editor.js',
  '/js/game-editor-playtime.js',
  '/js/game-editor-price.js',
  '/js/game-editor-pitch.js',
  '/js/game-twins.js',
  '/js/views-round-detail.js',
  '/js/vendor/fflate.min.js',
  '/js/csv-formula.js',
  '/js/round-import-file.js',
  '/js/round-export.js',
  '/js/round-import-view.js',
  '/js/views-round-settings.js',
  '/js/views-round-actions.js',
  '/js/views-round-lookup.js',
  '/js/views-game-link.js',
  '/js/add-game-search.js',
  '/js/bgg-import.js',
  '/js/session-date.js',
  '/js/session-playtime.js',
  '/js/play-import-view.js',
  '/js/myludo-import-view.js',
  '/js/session-points.js',
  '/js/direct-session.js',
  '/js/member-stats.js',
  '/js/taste-neighbour.js',
  '/js/vote-hint.js',
  '/js/achievements.js',
  '/js/challenges.js',
  '/js/views-badges.js',
  '/js/views-challenges.js',
  '/js/views-member-points.js',
  '/js/views-member.js',
  '/js/member-add.js',
  '/js/programmheft-tier2a.js',
  '/js/forest-tier2a.js',
  '/js/forest-tier2b.js',
  '/js/vote-card-composed.js',
  '/js/vote-review.js',
  '/js/views-session.js',
  '/js/views-session-setup-pool.js',
  '/js/result-phase.js',
  '/js/views-session-result-tafel.js',
  '/js/views-session-result-band.js',
  '/js/views-session-verdict.js',
  '/js/views-session-result-actions.js',
  '/js/session-photo-view.js',
  '/js/result-tafel-composed.js',
  '/js/result-compose.js',
  '/js/views-session-tables.js',
  '/js/views-session-live.js',
  '/js/views-session-sheets.js',
  '/js/views-session-setup-tisch.js',
  '/js/views-session-ocean.js',
  '/js/views-session-bruecke.js',
  '/js/views-session-programmheft.js',
  '/js/views-session-forest.js',
  '/js/views-vote-link.js',
  '/js/views-join.js',
  '/js/views-connect.js',
  '/js/views-price-watches.js',
  '/js/views-quiz.js',
  '/js/views-inbox.js',
  '/js/views-news.js',
  '/js/views-stats.js',
  '/js/feed-view.js',
  '/js/views-friends.js',
  '/js/views-round-chat.js',
  '/js/views-messages.js',
  '/js/views-profile.js',
  '/js/views-account.js',
  '/js/views-account-tisch.js',
  '/js/views-account-index.js',
  '/js/views-account-forest.js',
  '/js/views-account-simple.js',
  '/js/router.js',
  '/js/main.js',
  '/js/pwa.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  // (No apostrophes in comments here: the SHELL parsers read quote pairs.)
  // Der Tisch marks (#1199): only the two the PAGE itself renders while the
  // design is worn — the favicon design.js points <link rel="icon"> at, and the
  // 192 the manifest names first. The 512s, the apple-touch icon and the
  // link-preview image are fetched by the OS or a scraper at install/share time,
  // online by definition, so precaching them would cost every installed user
  // ~170 KB for nothing.
  '/icons/tisch/favicon-32.png',
  '/icons/tisch/icon-192.png',
  // Ocean marks (#1222), on the same reasoning: the favicon and the 192 only.
  '/icons/ocean/favicon-32.png',
  '/icons/ocean/icon-192.png',
  // Die Brücke and Das Programmheft marks (#1419), the same two each.
  '/icons/bruecke/favicon-32.png',
  '/icons/bruecke/icon-192.png',
  '/icons/programmheft/favicon-32.png',
  '/icons/programmheft/icon-192.png',
  '/icons/forest/favicon-32.png',
  '/icons/forest/icon-192.png',
  '/icons/powered-by-bgg.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function networkFirstShell(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(CACHE);
    const cached = await cache.match('/index.html');
    return cached || Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    // Only store our own successful, non-opaque responses.
    if (response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return Response.error();
  }
}

/* Web push for chat messages (#1785). The server sends { title, body, url, tag }
   and nothing else — never a message's text (lib/push.js). `tag` is the thread
   key, so a second push for the same thread REPLACES the first notification
   instead of stacking, and `renotify` lets that replacement still buzz. */
self.addEventListener('push', (event) => {
  let data;
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  if (!data || typeof data !== 'object') data = {};
  const title = typeof data.title === 'string' && data.title ? data.title : 'Spielwirbel';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    renotify: typeof data.tag === 'string',
    icon: '/icons/icon-192.png',
    data: { url: pushTarget(data.url) },
  }));
});

// Only an in-app path may be opened: a payload is ours, but a value that would
// navigate the app off-origin must never come out of it.
function pushTarget(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : '/';
}

// Tapping opens the thread: focus a window already on the app and send it
// there, else open one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = pushTarget(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
        await w.focus();
        if ('navigate' in w) return w.navigate(target);
        return undefined;
      }
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return; // never intercept mutations
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // leave cross-origin to the network
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return; // live data / gated covers

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstShell(request));
    return;
  }
  event.respondWith(cacheFirst(request));
});
