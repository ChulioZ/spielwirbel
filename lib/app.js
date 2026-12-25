'use strict';

/*
 * Builds the Express app: middleware + route mounting only. No listening here,
 * so tests can require the app and drive it (e.g. via supertest) without opening
 * a port. server.js requires this and calls listen().
 */

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { accountOrIpKey, userOrIpKey } = require('./route-limits');
const compression = require('compression');
const path = require('path');
const fs = require('fs');

const { ROOT } = require('./store');
const { requestLogger, healthz, createReadyz, errorHandler, logger } = require('./observability');
const repo = require('./repo');
const auth = require('./auth');
const accounts = require('./accounts');
const demo = require('./demo');
const quota = require('./quota');
const mail = require('./mail');
const legal = require('./legal');
const publicStats = require('./public-stats');
const { createCanonicalRedirect } = require('./canonical');
const storage = require('./storage');
const { requireUploadOwner } = require('./upload-access');
const { imageCspSources } = require('./providers');
const { createManifestRoute } = require('./web-manifest');
const { createShellLocalizer } = require('./link-preview');
// The user-design registry (#1184). A backend file requiring out of public/js/
// on purpose: the client offers the designs and the server decides which of
// them exist, so there is exactly one list
// (.claude/rules/shared-constants-across-the-stack.md).
const designs = require('../public/js/designs');

const GLOBAL_WINDOW_MS = 15 * 60 * 1000; // 15 min

// The exact set of request paths that ASSET_DIR can serve, walked once per
// createApp() and used only to exempt them from the global limiter (#464) —
// never as a serving allowlist, which stays express.static's job.
//
// An EXACT set, deliberately, rather than the obvious "does the path end in
// .js/.css/.woff2". The limiter is mounted long before express.static, so it
// cannot observe whether a request resolved to a file — and an extension test
// answers a different question than the one that matters. Measured: a GET of
// `/made-up.js` matches no file, falls through to the SPA fallback and is
// answered with the full ~10.8 KB index.html at 200. Exempting by extension
// would therefore make an unlimited number of made-up asset names free, trading
// the self-lockout this fixes for an amplification vector. Membership in this
// set is the question actually worth asking, and it needs no extension list, no
// /uploads carve-out (cover keys are `<id><ext>`, so they look exactly like
// assets) and no /api carve-out — none of those paths are files we ship.
function listAssetPaths(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = base + '/' + entry.name;
    if (entry.isDirectory()) listAssetPaths(path.join(dir, entry.name), rel, out);
    else out.add(rel);
  }
  return out;
}

function assetPathSet(dir) {
  try {
    return listAssetPaths(dir, '', new Set());
  } catch (err) {
    // Unreadable asset dir: exempt nothing. Fail closed — a limiter that counts
    // too much degrades, one that counts too little stops being a limiter. And
    // say so: the degradation is otherwise invisible (#1148).
    logger.warn({ event: 'asset_scan_failed', code: err.code || err.name });
    return new Set();
  }
}

// Which directory holds the frontend assets. In production, prefer the optional
// content-hashed build (dist/, from `npm run build` — issue #141) when it's
// there; everywhere else (dev, tests) serve the live-editable public/ tree.
// Gating on NODE_ENV=production — not mere existence — keeps `npm start` and the
// test suite deterministic (a stale local dist/ never shadows your edits) while
// letting a production host serve the minified, hashed assets. A production run
// with no dist/ built falls back to public/ rather than 404ing.
// The condition lived in lib/status.js while the operator panel reported a
// "built assets" row; that row went away with #404, so it moved back here to its
// only caller and lib/status.js no longer exports it.
function assetsBuilt() {
  return process.env.NODE_ENV === 'production'
    && fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
}

function assetDir() {
  return path.join(ROOT, assetsBuilt() ? 'dist' : 'public');
}

// Cache headers for static assets. Content-hashed build outputs (name.<8-hex>.js/
// .css from scripts/build.js, served from dist/ in production) are immutable —
// their URL changes when their bytes do — so browsers may cache them for a year.
// sw.js must instead revalidate on every fetch (no-cache) or a stale service
// worker would delay shell updates. Everything else keeps Express's default
// ETag revalidation. Exported for tests.
function assetCacheHeaders(res, filePath) {
  if (/\.[0-9a-f]{8}\.(js|css)$/.test(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (filePath.endsWith('sw.js')) {
    res.setHeader('Cache-Control', 'no-cache');
  }
  // The link-preview card (#430) is the one asset whose whole purpose is to be
  // displayed on someone else's origin. helmet's default
  // Cross-Origin-Resource-Policy: same-origin makes a browser refuse to render
  // it there — server-side scrapers (Facebook, Telegram, Slack) fetch it
  // directly and never see the header, but any preview rendered client-side
  // (opengraph.xyz and friends) shows a broken image. Opt the cards out — every
  // design's og-image.png and, since #1727, the face's per-language
  // og-image-<code>.png. Deliberately not the whole tree: /uploads/ is
  // auth-gated user data and the PWA icons are only ever loaded by our own
  // origin, so both keep the restrictive default.
  if (/(^|\/)og-image(-[a-z]{2})?\.png$/.test(filePath)) {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }
}

// Root icon path -> the face's mark it answers with (#1703). Read from the
// registry row so the next flip moves these with FACE_DESIGN.
function rootIconPaths() {
  const marks = designs.designMarks(designs.FACE_DESIGN);
  return new Map([
    ['/favicon.ico', marks.favicon.href],
    ['/apple-touch-icon.png', marks.appleTouch],
    ['/apple-touch-icon-precomposed.png', marks.appleTouch],
  ]);
}

/*
 * Auth-mode gates (issue #266). Two INDEPENDENT switches — the shared-password
 * gate (lib/auth.js, AUTH_PASSWORD) and accounts mode (lib/accounts.js,
 * ACCOUNTS_ENABLED + SESSION_SECRET) — yield four modes:
 *   neither        -> open (local dev / the test suite)
 *   password only  -> today's gated single-instance production
 *   accounts only  -> the post-go-live public multi-tenant end state
 *   both = LAYERED  -> the instance stays sealed behind the shared password
 *                     while everyone inside uses REAL accounts (register/verify/
 *                     login/own tenant). Go-live (#219) then shrinks to REMOVING
 *                     AUTH_PASSWORD, after every account flow has been exercised.
 *
 * `auth.requireAuth` is itself a no-op unless AUTH_PASSWORD is set, so composing
 * it in FRONT of the account gate yields all four modes from one expression and
 * leaves the three pre-existing modes byte-for-byte unchanged — only the both-on
 * (layered) path adds a check. See .claude/rules/accounts-mode-gate.md.
 */

// /api data routes: in accounts mode a valid Bearer access token is required
// (Bearer-only, so the state-changing routes stay CSRF-immune — the cookie is
// never honored here); in LAYERED mode the shared-password session must ALSO be
// present first. Not accounts mode -> the shared-password gate alone (a no-op
// when AUTH_PASSWORD is unset), exactly as before.
function apiGate(req, res, next) {
  if (accounts.accountsEnabled()) {
    return auth.requireAuth(req, res, () => accounts.requireApiAccount(req, res, next));
  }
  return auth.requireAuth(req, res, next);
}

// /uploads (cover images): the same layering, but the account credential may ride
// the lax `sa` cookie as well as the Bearer header, since <img>/background-image
// GETs can't send a header. In layered mode the shared `sid` cookie rides along
// on the same same-site GET, so both gates are satisfied by one request.
function uploadGate(req, res, next) {
  if (accounts.accountsEnabled()) {
    return auth.requireAuth(req, res, () => accounts.requireUploadAccount(req, res, next));
  }
  return auth.requireAuth(req, res, next);
}

// The account routes (register/login/refresh/reset + invitations/friends). In
// LAYERED mode they sit behind the shared gate, so "accounts on" does not mean
// public sign-up on an instance still sealed by the shared password — without
// this, layering would defeat its own purpose. Gated on BOTH switches (not just
// requireAuth) so password-only mode keeps answering these routes' own 404
// `accounts_disabled` rather than a 401: that mode stays unchanged, and only
// layered mode requires the shared session here. /api/auth (the shared login
// itself) and the public /api/contact + legal surfaces are deliberately NOT
// fronted with this — they must stay reachable to a logged-out visitor.
function requireSharedIfLayered(req, res, next) {
  if (auth.authEnabled() && accounts.accountsEnabled()) return auth.requireAuth(req, res, next);
  return next();
}

function createApp() {
  const app = express();
  const ASSET_DIR = assetDir();
  // The shell with its preview tags per `?lang=` (#1727), rendered once.
  const localizedShell = createShellLocalizer(ASSET_DIR);

  // Rate-limit ceilings, overridable via env so a deployment can tune them and a
  // test can drive tiny limits deterministically. Read per call (not at module
  // load) so each createApp() picks up the current env. `limit` is per IP/window.
  const globalLimit = Number(process.env.RATE_LIMIT_MAX) || 1000;
  // Credential attempts per IP (#1836: only the routes that try a password or a
  // secret token spend it — lib/route-limits.js). 100, not 20 (#399): per IP it
  // is shared by whole NAT households. It still caps online password guessing
  // at ~9.6k/day/IP against Argon2id hashes.
  const authLimit = Number(process.env.AUTH_RATE_LIMIT_MAX) || 100;
  const contactLimit = Number(process.env.CONTACT_RATE_LIMIT_MAX) || 5;
  // Browser-fault reports (#1149). 20, not 5: the client caps itself at a
  // handful per page load, so an ordinary tab can produce a few and a shared IP
  // behind one address several — while 20 is still far below what it takes to
  // churn the 200-entry buffer. See routes/client-error.js.
  const clientErrorLimit = Number(process.env.CLIENT_ERROR_RATE_LIMIT_MAX) || 20;
  // Registration is the one unauthenticated endpoint that mails a stranger's
  // address on first contact (#448), so it gets a tighter cap than the shared
  // authLimit it stacks on top of. 10, not 5: a table of friends signing up
  // together shares one NAT address, and that is the app's actual use case —
  // the #399 lesson that a per-IP ceiling is really a per-household one. It is
  // not the quota defence (rotating IPs walk around it); MAIL_DAILY_MAX in
  // lib/mail.js is. This just makes a naive bulk run ~10x more expensive.
  const registerLimit = Number(process.env.REGISTER_RATE_LIMIT_MAX) || 10;
  // The guest demo (#427) is the other unauthenticated endpoint that CREATES an
  // account — and unlike registration it also writes a whole seeded round, so
  // one call is far more expensive than one signup. Tighter than register for
  // that reason. Like register, this is not the real defence against a
  // determined caller (rotating IPs walk around any per-IP cap); MAX_LIVE_DEMOS
  // in lib/demo.js bounds the resource itself, which is what actually holds.
  const demoLimit = Number(process.env.DEMO_RATE_LIMIT_MAX) || 5;
  // Profile-picture uploads (#841). Its own low cap because this is the app's
  // only endpoint whose cost is DECODING attacker-supplied bytes: the byte cap
  // and the pixel ceiling bound one request, and this bounds how many of them a
  // caller may spend. AUTH_RATE_LIMIT_MAX (100) is the wrong order of magnitude
  // for that, and nobody changes their picture ten times a window.
  const avatarLimit = Number(process.env.AVATAR_RATE_LIMIT_MAX) || 10;
  // The public vote link (#652) is unauthenticated and its path segment is a
  // secret, so it is the app's one guessable-token surface: without a cap, an
  // unlimited stream of GET /api/vote/<guess> is free. 60, not 5 — unlike register
  // and demo this is an ORDINARY user action, and a whole table opening the same
  // link from one NAT address plus each of them submitting is easily a dozen
  // requests before anything goes wrong. 300 since #1891: every rating TAP is a
  // request now, so a table of five on one network rating six cards each spends
  // ~40 per evening on the writes alone, plus the ballot reads. It is not what
  // makes guessing hopeless (192 bits of token is); it just stops the endpoint
  // being a cheap probe loop.
  const voteLinkLimit = Number(process.env.VOTE_LINK_RATE_LIMIT_MAX) || 300;
  // Cover and session-photo uploads (#1836's endpoint audit): like the avatar,
  // their cost is DECODING caller-supplied bytes, which the byte cap and the
  // pixel ceiling bound per request and this bounds per account. 30, not the
  // avatar's 10: pasting covers onto a fresh shelf is a real burst, a changed
  // profile picture is not. Counts multipart bodies only — a JSON game edit
  // decodes nothing.
  const imageUploadLimit = Number(process.env.IMAGE_UPLOAD_RATE_LIMIT_MAX) || 30;

  // When behind a TLS-terminating reverse proxy (§4 of the roadmap: TLS lives at
  // the proxy), TRUST_PROXY tells Express to read the client IP from
  // X-Forwarded-For so rate limiting keys on the real caller. Left off by default
  // so a direct deployment can't be fooled by a spoofed header.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy)
      : trustProxy === 'true' ? true : trustProxy);
  }

  // Security headers. HSTS is set here (harmless over plain HTTP — browsers only
  // honour it over HTTPS, i.e. once TLS terminates at the proxy). The CSP keeps
  // helmet's safe defaults but: allows inline `style="…"` attributes (the views
  // build them for avatar colours, cover backgrounds, score pills) and `data:`
  // images (the background-grain SVG), and drops `upgrade-insecure-requests` so
  // the current plain-HTTP local deployment isn't forced onto HTTPS. img-src also
  // lists the cover hosts so the browser can render provider covers in the
  // add-game/link previews and lookup thumbnails — and, since #172, every SAVED
  // cover too, because provider covers are hotlinked rather than re-hosted. Drop
  // a host and those games' covers silently go blank, which is why that list is
  // NOT the live provider registry since #744: retiring a provider must not
  // revoke the render permission for covers already on people's shelves. See
  // .claude/rules/security-middleware.md and provider-cover-hotlinking.md.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', ...imageCspSources()],
        'font-src': ["'self'"],
        'connect-src': ["'self'"],
        'upgrade-insecure-requests': null,
      },
    },
  }));

  // Structured request logging (issue #132): one JSON line per request when it
  // finishes — method/path/status/timing/ip only, no bodies or query strings, so
  // no personal data is logged. Placed early so it also times rate-limited and
  // errored responses. Silence it with LOG_LEVEL=silent (the test suite does).
  app.use(requestLogger);

  // Canonical-host redirect (issue #230): 301 the branded non-canonical domains
  // (spielwirbel.de/.com + www) onto spielwirbel.app, so all traffic converges on
  // one origin. An allowlist — it never touches the canonical host, Railway's
  // *.up.railway.app, or the deploy health-check host, so health-checks don't
  // flap. Built here so it reads the current env; a no-op on local/test hosts.
  // See lib/canonical.js and .claude/rules/canonical-host-redirect.md.
  app.use(createCanonicalRedirect());

  // gzip responses (perf for the hosted deploy): round JSON compresses ~8-10x,
  // which directly cuts API latency and transfer. The middleware only compresses
  // compressible content-types, so image bytes from /uploads pass through
  // untouched, and responses under its 1 KB threshold are skipped.
  app.use(compression());

  // Liveness + readiness probes, before the rate limiter so uptime monitors
  // polling them frequently are never throttled, and before the auth gates so a
  // monitor needs no credential.
  //
  // Two endpoints, not one: /healthz says "the process is up" and answers 200
  // straight through a database outage — which is exactly the failure that takes
  // every data route down while the container looks healthy — so /readyz (#462)
  // touches the backend and answers 503 when it cannot. railway.json
  // health-checks /healthz and must keep doing so: a transient database blip
  // failing the DEPLOY health check would restart-loop the container.
  app.get('/healthz', healthz);
  app.get('/readyz', createReadyz(repo));

  // Global rate limit: a blunt DoS/abuse cap across the whole app, covering the
  // endpoints that actually cost something — /api, /uploads, the SPA fallback.
  //
  // Static shell assets are exempt (#464). index.html loads 35 <script src> tags
  // plus 6 <link>s, and the app ships 8 woff2 faces and its icons, so a load that
  // misses both the HTTP cache and the service worker costs ~50 requests — a hard
  // reload (Cmd+Shift+R) bypasses both. Against the 1000 ceiling that is ~20 hard
  // reloads before an IP locks itself out of the whole app for the rest of the
  // window, which is well inside what an operator does while diagnosing an
  // incident: the app degrades, they reload, and they trip their own DoS defence.
  // The store is in memory and per process (#215's shared store was closed
  // unshipped; railway.json's numReplicas: 1 is the accepted control), so there
  // is no way to clear such a lockout except waiting it out or restarting.
  // Counting a page load like an API write was the asymmetry; exempting the
  // shell fixes it and keeps the ceiling meaningful for everything else. The
  // shell holds no user data (its code is public), so the edge protects it.
  //
  // A page load now costs ONE request — the navigation — rather than ~50. SPA
  // deep links stay counted precisely because they are that navigation. The
  // guide pages (#1171) are exempt like robots.txt: fixed, built to be crawled.
  //
  // Keyed per VERIFIED account when the request carries a valid access token,
  // per IP otherwise (#1836) — per IP alone it was a per-household ceiling.
  // `accountOrIpKey` explains why only a verified id may choose the key.
  const assetPaths = assetPathSet(ASSET_DIR);
  const guidePaths = require('./guide').GUIDE_PATHS;
  const rootIcons = rootIconPaths();
  app.use(rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: globalLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
    keyGenerator: accountOrIpKey,
    // /mcp brings its own two (lib/routes/mcp.js says why).
    skip: (req) => req.path === '/mcp' || (req.method === 'GET' || req.method === 'HEAD')
      && (assetPaths.has(req.path) || guidePaths.has(req.path) || rootIcons.has(req.path)),
  }));

  // OAuth for AI clients (#1898): metadata, registration, authorize, token,
  // revoke. Ahead of the body parser below, because the authorization server
  // reads its own form bodies, and ahead of every gate, because a client has no
  // session. 404s unless accounts are on.
  app.use(require('./routes/oauth')({ windowMs: GLOBAL_WINDOW_MS }));

  // ONE route legitimately needs a bigger body than the rest of the app. The
  // collection import (#481) accepts up to 2000 games plus a cover URL and an
  // edition per game, and the client sends the whole selection in a single
  // request — which a realistic BGG payload (~140-char cover URLs) pushes past
  // the 100 KB default at ~431 games, well inside the schema's own cap. So the
  // transport was refusing bodies the server declared legal, and silently: the
  // parser rejects BEFORE routing, so the route never runs and the user sees a
  // generic failure.
  //
  // Scoped to that exact path instead of raising the global cap, because this
  // parser sits ahead of the auth gate — the 100 KB default is what keeps the
  // whole unauthenticated surface cheap to serve, and only this one path may
  // buffer more (the rate limiter above still bounds how often). An exact-path
  // regex, not a prefix: a sibling route under the same mount must not inherit
  // the ceiling. 1 MB is ~2x the realistic worst case of ~480 KB — the schema
  // caps counts, not bytes, so a byte bound has to live here.
  const importJson = express.json({ limit: '1mb' });
  // The play-history import (#1665) joined it: its first batch carries every
  // person and game mapping alongside up to IMPORT_BATCH_MAX plays.
  const IMPORT_BODY_PATH = /^\/api\/rounds\/[^/]+\/(?:lookup|sessions)\/import$/;
  app.use((req, res, next) => (
    req.method === 'POST' && IMPORT_BODY_PATH.test(req.path)
      ? importJson(req, res, next)
      : next()
  ));

  // Everything else, at body-parser's 100 KB default. Reached by the import path
  // too, where it is a no-op: body-parser skips a request whose body is parsed.
  //
  // EXCEPT the round import (#1756), which is skipped here and parsed by its own
  // route instead (lib/routes/rounds.js, ROUND_IMPORT_BODY_LIMIT). Its body is a
  // whole round — megabytes, not the ~1 MB the paths above need — and this
  // parser runs AHEAD of the auth gate, so buffering it here would let an
  // anonymous caller make the server hold that much per request. Parsed in the
  // route, it is buffered only for an authenticated caller. An exact path, like
  // IMPORT_BODY_PATH: no sibling may inherit the skip.
  const ROUND_IMPORT_PATH = '/api/rounds/import';
  const json = express.json();
  app.use((req, res, next) => (
    req.method === 'POST' && req.path === ROUND_IMPORT_PATH ? next() : json(req, res, next)
  ));

  // The per-route limiters (#1836). The strict credential limiter is NOT mounted
  // on any router: each route that tries a password or a secret token names it
  // (`credentialLimit`, lib/route-limits.js), so ordinary signed-in work —
  // the inbox, the friend feed, every authenticated operator action — no longer
  // spends the budget that slows down password guessing. Built here, per app,
  // so each createApp() has its own stores; the routers reach them through
  // app.locals.
  app.locals.routeLimiters = {
    credential: rateLimit({
      windowMs: GLOBAL_WINDOW_MS,
      limit: authLimit,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'rate_limited' },
    }),
    imageUpload: rateLimit({
      windowMs: GLOBAL_WINDOW_MS,
      limit: imageUploadLimit,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'rate_limited' },
      keyGenerator: userOrIpKey,
      skip: (req) => !req.is('multipart/form-data'),
    }),
  };

  // Auth gate (issue #129). Active only when AUTH_PASSWORD is set; otherwise
  // every guard below is a no-op and the app stays open (current MVP). The login
  // endpoints mount first, ahead of the gate, so they stay reachable without a
  // session.
  app.use('/api/auth', require('./routes/auth'));

  // User accounts (issue #135): register/login/refresh/reset, token-first.
  // Mounted ahead of the shared-password gate (account auth must be reachable
  // without an instance session) — but the whole
  // router 404s unless ACCOUNTS_ENABLED + SESSION_SECRET are set, so a
  // deployment that hasn't opted in exposes nothing new.
  // Round-sharing invitations (issue #207): send / accept / decline. Account-
  // scoped (the invitee reaches this before the /api tenant gate — they are a
  // stranger to the round's tenant until they accept), so it mounts here beside
  // the account router and 404s unless accounts are on, same as it. Mounted
  // BEFORE /api/account so the account router (a prefix match) doesn't field it.
  app.use('/api/account/invitations', requireSharedIfLayered, require('./routes/invitations'));
  // Joining through a round invite link (#1515) — account-scoped like invitations.
  app.use('/api/account/join', requireSharedIfLayered, require('./routes/join'));

  // Friendships & the Freundeskreis feed (issue #325): send/accept/decline/unfriend
  // and the feed read. Account-scoped (a friendship shares no round data, so no
  // tenant gate), 404s unless accounts are on. Mounted BEFORE /api/account so the
  // account router's prefix match doesn't field it, same as invitations.
  app.use('/api/account/friends', requireSharedIfLayered, require('./routes/friends'));
  // Direct messages between friends (#1783) — account-scoped like friends: a
  // conversation joins two accounts and shares no round, so it sits ahead of
  // the tenant gate and scopes every query to req.userId itself.
  app.use('/api/account/messages', requireSharedIfLayered, require('./routes/direct-messages'));
  // Web push settings (#1785) — account-scoped like direct messages: a device
  // subscription belongs to an account, never a tenant.
  app.use('/api/account/push', requireSharedIfLayered, require('./routes/push'));

  // Connecting an AI app (#1898): the consent decision and the list of
  // connected apps — account-scoped, 404s unless accounts are on.
  app.use('/api/account/connected-apps', requireSharedIfLayered, require('./routes/connected-apps'));
  // The endpoint those apps then call. Outside the /api gate on purpose: it
  // takes only its own tokens, never a web session.
  app.use('/mcp', require('./routes/mcp')({ windowMs: GLOBAL_WINDOW_MS }));

  // Public account profiles (issue #558): one read, resolving a public username
  // to the thin profile the /u/:username screen renders. Account-scoped (a
  // profile crosses no tenant and discloses nothing tenant-private), 404s unless
  // accounts are on. Mounted BEFORE /api/account so the account router's prefix
  // match doesn't field it, same as invitations and friends.
  app.use('/api/account/profile', requireSharedIfLayered, require('./routes/profile'));

  // Passkeys (issue #418): register/list/rename/remove, plus the two
  // usernameless-login endpoints under .../passkeys/login. Account-scoped (a
  // passkey is an account credential, crossing no tenant), 404s unless accounts
  // are on. Mounted BEFORE /api/account so the account router's prefix match
  // doesn't field it, same as invitations, friends and profile.
  app.use('/api/account/passkeys', requireSharedIfLayered, require('./routes/passkeys'));

  const registerLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: registerLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  // Registration's own tighter per-IP cap (#448), mounted BEFORE the account
  // router so it actually fields the request, and stacking with the credential
  // limiter rather than replacing it (a signup spends one from each). Path-scoped and
  // method-agnostic on purpose: the router only answers POST, so a GET here is
  // already a 404 and counting it costs a prober rather than a user.
  app.use('/api/account/register', registerLimiter);

  const demoLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: demoLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  // Same placement rule as register's: BEFORE the account router, or the
  // router's prefix match fields the request and this never runs.
  app.use('/api/account/demo', demoLimiter);

  const avatarLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: avatarLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  // Same placement rule as register's and demo's: BEFORE the account router, or
  // its prefix match fields the request and this never runs. Stacks with the
  // global limiter only (an upload tries no credential), and is deliberately
  // method-agnostic —
  // DELETE costs nothing to serve, but counting it costs a prober rather than a
  // user, who removes a picture once.
  app.use('/api/account/me/avatar', avatarLimiter);

  app.use('/api/account', requireSharedIfLayered, require('./routes/account'));

  // Public contact form (issue #224): mounted ahead of the gate so an
  // unauthenticated visitor can reach it (the phone-free §5 DDG second channel).
  // Its own low limiter (CONTACT_RATE_LIMIT_MAX, default 5/window) blunts spam;
  // the server-side honeypot in the route rejects bots without a signal.
  const contactLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: contactLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  app.use('/api/contact', contactLimiter, require('./routes/contact'));

  // Browser-side fault reports (issue #1149): mounted ahead of the gate for the
  // same reason as the contact form — the faults most worth hearing about are
  // the ones on the login and landing screens, where no session exists yet.
  //
  // Its OWN ceiling, stacking with the global limiter, and low: the client
  // already bounds itself to a handful of reports per page load, so a caller
  // past this is not a browser with a bug but somebody filling the buffer. The
  // ceiling has to be its own rather than the auth one, or an error storm from a
  // shared IP would spend the budget people need to log in with.
  const clientErrorLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: clientErrorLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  app.use('/api/client-error', clientErrorLimiter, require('./routes/client-error'));

  // Public, non-sensitive feature flags for the static frontend (#224/#134).
  // The shell is plain static files, so the client cannot see env — this is the
  // one place it may ask "which optional public surfaces are on?". `footer` is
  // deliberately all-or-nothing: the shared site footer holds the Kontakt link
  // (useless until mail can deliver) and the legal pages (404 until the
  // Impressum identity exists — lib/legal.js), and a partially populated
  // public face reads as broken. `donateUrl` (#173) is the operator's donation
  // page; null hides the support button entirely — absent config means the
  // feature does not exist, so self-hosted instances never advertise the
  // operator's page. Values are read per request like every other env ceiling
  // in this file; mounted ahead of the auth gates because the footer renders
  // on the login page too and the support button must work for a logged-out
  // visitor in accounts mode. Never put anything sensitive in this response.
  app.get('/api/config', (req, res) => {
    const donate = (process.env.DONATE_URL || '').trim();
    res.json({
      footer: mail.isConfigured() && legal.legalConfigured(),
      donateUrl: donate || null,
      // Whether the guest demo (#427) is available, so the landing page shows
      // its CTA only where POST /api/account/demo would actually answer. Its own
      // flag rather than a fold into `footer`: an instance can have its legal
      // surfaces configured and the demo off, and a CTA that 404s is worse than
      // no CTA. Boolean only — it reveals nothing beyond "this button works".
      demo: demo.demoEnabled(),
      // The per-game expansion ceiling (#1143) — the one quota the client is
      // told BEFORE the write, because the expansions dialog counts the ticked
      // set against it („N von 40 im Regal") instead of letting the user find
      // out from the 403's toast. A documented, operator-set constant, so it is
      // as public as the two flags above.
      //
      // `null` when quotas are inert — lib/quota.js enforces only in accounts
      // mode — rather than the number: a self-hosted round may legitimately hold
      // more than the default, and a bar calling that "over the limit" would be
      // stating a rule the server does not apply.
      expansionsPerGame: quota.enforced() ? quota.expansionsPerGame() : null,
      savedFilters: require('./routes/saved-filters').savedFilterLimits(), // #1328, see there
      // Which user designs (#1184) exist on THIS instance, and which one the
      // logged-out surfaces wear. The gate is in code rather than in an env var
      // (operator decision 2026-09-20), and it is the SERVER that applies it:
      // outside production every registered design is selectable so an
      // unfinished one can be built and reviewed, in production only the
      // enabled ones exist at all. Ids only — the client already has the
      // registry, and this is the one thing it cannot work out for itself.
      designs: designs.selectableDesignIds({ production: process.env.NODE_ENV === 'production' }),
      faceDesign: designs.FACE_DESIGN,
      // Whether price lookups — and so price watches (#680) — exist here; gates the menu row.
      prices: require('./prices').pricesEnabled(),
      // Whether the weekly quiz (#743) runs here; gates its menu row and home tile.
      quiz: require('./quiz').available(),
      // Whether web push (#1785) is configured here; gates the Konto row and thread bells.
      push: require('./push').pushEnabled(),
    });
  });

  // Instance-wide public statistics (#564): the scale counters and the four
  // game podiums the landing page and /entdecken render. Mounted ahead of the
  // auth gates for the same reason as /api/config — its primary audience is a
  // logged-out visitor.
  //
  // 404 WHEN THE FEATURE IS OFF, not an empty 200: an instance that has not
  // opted in exposes nothing at all, the accounts_disabled / ADMIN_PASSWORD
  // precedent. The payload is whatever the scheduler last built; this handler
  // never computes and never calls a provider, so it cannot be used to drive
  // upstream load. It stays under /api/ deliberately, so it spends from the
  // global per-IP limiter budget and never joins assetPathSet
  // (.claude/rules/security-middleware.md).
  app.get('/api/stats/public', (req, res) => {
    const stats = publicStats.publicStats();
    if (!stats) return res.status(404).json({ error: 'not_found' });
    return res.json(stats);
  });

  // Discover's longer lists (#1732) — the top ten places and the past winners,
  // fetched only by /entdecken. Its own route so the landing payload above does
  // not grow with the history; every rule above applies unchanged (404 when
  // off or not built yet, cached, never computed here, under /api/).
  app.get('/api/stats/public/more', (req, res) => {
    const more = publicStats.publicStatsMore();
    if (!more) return res.status(404).json({ error: 'not_found' });
    return res.json(more);
  });

  // The weekly quiz's teaser question (#743), for the logged-out landing page
  // and a guest demo. Ahead of the gates like the statistics above, 404 when the
  // quiz is off. A TEASER: shown without a way to answer (an account is the way
  // in), so it carries no answer — and it is built from games the week's scored
  // questions do not use, so it reveals nothing about them. Served from a
  // per-process memo of the stored round, so a landing-page view costs no
  // database read; under /api/, so it spends from the global per-IP limiter.
  app.get('/api/quiz/sample', async (req, res) => {
    const quiz = require('./quiz');
    if (!quiz.available()) return res.status(404).json({ error: 'not_found' });
    const question = await quiz.sampleQuestion();
    if (!question) return res.status(404).json({ error: 'not_found' });
    return res.json({ question: { type: question.type, subject: question.subject, choices: question.choices } });
  });

  // The weekly quiz's public statistics and archive (#743): anonymous totals for
  // the running week (no choices, no key) and the last year's closed weeks with
  // their answers. Public like the statistics above, 404 when the quiz is off,
  // memoised per process in lib/quiz.js.
  app.get('/api/quiz/archive', async (req, res) => {
    const quiz = require('./quiz');
    if (!quiz.available()) return res.status(404).json({ error: 'not_found' });
    return res.json(await quiz.archive());
  });

  // Public vote-by-link (issue #652): read one session's ballot, write one claimed
  // participant's votes. Mounted ahead of the gate for the same reason as the
  // contact form and the guest demo — its whole audience has no account. The token
  // in the path is the only credential, and the route answers a uniform 404 for
  // every unusable one, so nothing here distinguishes a wrong guess from a real
  // link whose session has closed. Its own per-IP limiter, stacking with the
  // global one. See lib/routes/vote-link.js.
  const voteLinkLimiter = rateLimit({
    windowMs: GLOBAL_WINDOW_MS,
    limit: voteLinkLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  app.use('/api/vote', voteLinkLimiter, require('./routes/vote-link'));

  // Impressum + Datenschutzerklärung (issue #134): public, login-free,
  // server-rendered with the operator identity from env; 404 until configured.
  app.use(require('./routes/legal'));

  // FAQ (#489) and the „Was spielen wir heute?" guide (#1171, /<lang>/<slug>):
  // public, login-free, never 404 — server-rendered so what an instance cannot
  // honestly claim is omitted rather than hidden by JS a crawler never runs.
  app.use(require('./routes/faq'));
  app.use(require('./routes/guide'));

  // Operator moderation surface (issue #268): image lookup, takedown, account
  // suspension, action log. Mounted ahead of the app's gate for the same reason
  // as the routers above — the operator must reach it in either auth mode. Its
  // password and passkey steps carry the credential limiter; the authenticated
  // panel does not (#1836 — bulk actions used to lock the operator out). It carries its
  // own, separate gate (lib/admin.js / ADMIN_PASSWORD) and the whole router 404s
  // unless that is configured, so an instance that hasn't opted in exposes
  // nothing. The tenant middleware below deliberately does NOT apply: moderation
  // is cross-tenant by definition (see .claude/rules/admin-moderation-surface.md).
  app.use('/api/admin', require('./routes/admin'));

  // Static app shell + assets stay open (they hold no user data — just the code
  // that's public on the repo anyway); the real protection is on the data below.
  // `index: false` so `/` doesn't shortcut to index.html via static — it falls
  // through to the SPA fallback, which can serve the login page when locked.
  // The manifest per design first (#1199) — as open as the file it stands in
  // front of, and falling through to it for the face; lib/web-manifest.js.
  app.get('/manifest.webmanifest', createManifestRoute(ASSET_DIR));
  // The icon paths browsers and iOS request on their own (#1703), answered
  // with the face's marks instead of falling through to the SPA shell as HTML.
  // A PNG at /favicon.ico is fine: every current browser sniffs it, and no
  // image tooling is wanted for an .ico (.claude/rules/pwa-service-worker.md).
  // Here, ahead of every gate, because the login page is itself somewhere iOS
  // asks for the icon.
  app.get([...rootIcons.keys()], (req, res, next) => {
    const rel = rootIcons.get(req.path).slice(1);
    assetCacheHeaders(res, rel);
    // Once headers are out the error is a client abort, not an instance fault.
    res.sendFile(rel, { root: ASSET_DIR }, (err) => { if (err && !res.headersSent) next(err); });
  });
  app.use(express.static(ASSET_DIR, { index: false, setHeaders: assetCacheHeaders }));
  // Cover images ARE user data, so gate /uploads (a session/account cookie rides
  // along on same-site <img> GETs). In accounts mode (#138) a valid account token
  // — Bearer header or the lax access cookie — is required; otherwise the shared
  // gate applies (a no-op when auth is disabled). The storage backend serves the
  // bytes — off local disk by default, streamed from object storage when S3 is
  // configured (issue #128) — behind this same gate.
  // ...and, since #955, only to the tenant that OWNS the object (or a grantee
  // on the round referencing it). The gate above answers "a valid account?";
  // requireUploadOwner answers "whose bytes are these?" — see lib/upload-access.js.
  // It sits in front of storage.serve, so both storage backends are covered by
  // one check rather than two.
  app.use('/uploads', uploadGate, requireUploadOwner, storage.serve);

  // Gate every data route: /api/auth and /api/account already handled their own
  // paths above, so this protects all the resource routers that follow (401 when
  // locked out). In accounts mode (#138) a valid account Bearer token is required
  // — there is no anonymous 'default' access; in LAYERED mode (#266) the shared-
  // password session is required first; otherwise the shared-password gate applies
  // (a no-op when auth is disabled). Every path answers 401 'auth_required' so the
  // SPA's api() reacts identically. See apiGate above.
  app.use('/api', apiGate);

  // Tenancy (issue #136): resolve the caller's tenant once and hand every
  // resource router a repo scoped to it (req.repo) — the single enforcement
  // point for data isolation. Mounted after the gate so only authenticated
  // requests reach it.
  app.use('/api', require('./tenant').withTenant);

  // #207: re-scope a request to the round's OWNER tenant when the caller reaches
  // it through a grant. Mounted on the :rid path so it runs for every
  // round-detail router below (and GET/DELETE of the round itself), after the
  // tenant is set and before any handler touches req.repo. A no-op without a
  // matching grant, so owners and legacy callers are unaffected.
  app.use('/api/rounds/:rid', require('./tenant').resolveRoundGrant);

  // #137: enforce the grantee's ROLE. Mounted on the same path, immediately after
  // the resolver (which has set req.grant) and before every round router, so the
  // required role for a round-level action is decided in ONE place instead of by
  // a guard each handler has to remember. Owners and legacy callers hold no grant
  // and pass straight through. See lib/round-access.js for why an UNLISTED
  // mutating route is refused rather than allowed.
  app.use('/api/rounds/:rid', require('./round-access').requireRoundRole);

  // API routes (split by resource). In-app feedback (issue #260) used to mount
  // its own POST /api/feedback here; since #321 feedback is submitted through the
  // public contact form (lib/routes/contact.js, category 'feedback') and this route
  // is retired. The operator read side stays on /api/admin (lib/routes/admin/).
  app.use('/api/rounds', require('./routes/rounds'));
  // Ahead of the games router so `import` is not read as a game id (#1758).
  app.use('/api/rounds/:rid/games/import', require('./routes/game-import'));
  app.use('/api/rounds/:rid/games', require('./routes/games'));
  app.use('/api/rounds/:rid/members', require('./routes/members'));
  // Ahead of the sessions router so its path is not read as a session id
  // (#1665). Its own file: one request writes members, games and sessions.
  app.use('/api/rounds/:rid/sessions/import', require('./routes/session-import'));
  // Session comments (#1782): the round chat's router again, for one session.
  app.use('/api/rounds/:rid/sessions/:sid/messages', require('./routes/round-messages'));
  // The session photo (#1774): its own router, being the one multipart route.
  app.use('/api/rounds/:rid/sessions/:sid/photo', require('./routes/session-photo'));
  app.use('/api/rounds/:rid/sessions', require('./routes/sessions'));
  app.use('/api/rounds/:rid/activities', require('./routes/activities'));
  // The round's colour marker (#1187). The per-round design route it replaced
  // (POST /background) was retired at the flip (#1202).
  app.use('/api/rounds/:rid/marker', require('./routes/marker'));
  // The opt-in draw boost (#1777).
  app.use('/api/rounds/:rid/draw-boost', require('./routes/draw-boost'));
  app.use('/api/rounds/:rid/measured-playtime', require('./routes/measured-playtime'));
  // The round's group challenge (#1779).
  app.use('/api/rounds/:rid/challenge', require('./routes/challenge'));
  // The round chat (#1781) — accounts mode only; the router 404s otherwise.
  app.use('/api/rounds/:rid/messages', require('./routes/round-messages'));
  app.use('/api/rounds/:rid/tags', require('./routes/tags'));
  app.use('/api/rounds/:rid/filters', require('./routes/saved-filters'));
  // Round-scoped since #294: the enabled-provider list is a property of the
  // round, so the lookup needs to know which round is asking.
  app.use('/api/rounds/:rid/lookup', require('./routes/lookup'));
  // Games the round does not own, scored from the BGG corpus (#682). Read-only
  // and round-scoped like everything above it.
  app.use('/api/rounds/:rid/recommendations', require('./routes/recommendations'));
  // The owner's round invite links (#1515): mint, list, revoke.
  app.use('/api/rounds/:rid/invite-links', require('./routes/invite-links'));
  // An account's price watches (#680) — global per account, behind the gate.
  app.use('/api/price-watches', require('./routes/price-watches'));
  // The weekly quiz (#743) — this week's round, answers and the friends
  // leaderboard; behind the gate for the price watches' reason.
  app.use('/api/quiz', require('./routes/quiz'));
  // Names -> BGG ids for the category/mechanic/designer links (#1638) —
  // instance-wide public metadata, behind the gate like the two above.
  app.use('/api/bgg-links', require('./routes/bgg-links'));
  // The same BGG game in the caller's other rounds (#1843) — read only, and
  // outside /api/rounds/:rid on purpose (see the router's header).
  app.use('/api/game-twins', require('./routes/game-twins'));

  // SPA fallback: serve the app shell for frontend GET navigations (deep links,
  // reloads) that aren't an API call, an upload, or a real static file — the
  // client-side router (public/js/router.js) then renders the matching view.
  // Placed last so express.static and the /api routers take precedence; unknown
  // /api/* paths fall through to Express's default 404 rather than the shell.
  app.get(/(.*)/, (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) return next();
    if (!req.accepts('html')) return next();
    // Pass the file relative to a `root`, not as an absolute path: res.sendFile
    // rejects (404s) any path segment starting with a dot, and an absolute path
    // includes the whole prefix — so running from a directory like a
    // `.claude/worktrees/…` checkout would otherwise fail. With `root`, only the
    // relative part ('index.html') is checked for dotfiles.
    const root = ASSET_DIR;
    // Gate the SPA shell (issue #129), checked FIRST so it holds in BOTH modes
    // where the shared gate is active — password-only AND layered (#266): an
    // unauthenticated visitor gets the standalone login page, never the SPA shell
    // (which bears the round-data UI). Only once the shared session exists — or the
    // gate is off — is the shell served. (Before #266 the accountsEnabled() branch
    // short-circuited to index.html even without the shared session, which is
    // exactly the hole layering closes: it let ACCOUNTS_ENABLED bypass login.html.)
    if (auth.authEnabled() && !auth.isAuthenticated(req)) {
      return res.sendFile('login.html', { root });
    }
    // Shared gate passed or absent. In accounts mode the SPA renders the auth UI
    // itself and the data routes above stay token-gated, so an unauthenticated
    // account still gets no round data; in every other mode this is just the shell.
    // A shared `?lang=` link gets the same document with its preview card in that
    // language (#1727); the URL carries the query, so a shared cache keys on it
    // without a Vary. Everything else — German, unknown values — is the file.
    // A shared vote link (#652) gets its own card in every language (#1886): the
    // landing pitch says „heute", and the session it votes for may be next week.
    // Same test as router.js's resolveRoute: first segment `vote`, a second one.
    const parts = req.path.split('/').filter(Boolean);
    const kind = parts[0] === 'vote' && parts[1] ? 'vote' : 'landing';
    const shell = localizedShell(req.query.lang, kind);
    if (shell) return res.type('html').set('Cache-Control', 'public, max-age=0').send(shell);
    res.sendFile('index.html', { root });
  });

  // Central error handler (issue #132): must be last. Any unexpected throw or
  // next(err) — including async rejections, which Express 5 forwards here — is
  // logged + optionally alerted and answered with a generic 500, so stack traces
  // never leak to the client. See lib/observability.js.
  app.use(errorHandler);

  return app;
}

// assetPathSet is exported for test/fault-logging.test.js only: its catch is
// the limiter's fail-closed branch, which is unreachable through createApp with
// a readable public/ tree.
module.exports = { createApp, assetCacheHeaders, assetPathSet };
