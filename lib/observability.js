'use strict';

/*
 * Observability baseline (issue #132), logging engine now on pino/pino-http
 * (issue #212): structured logging, a request logger, a /healthz handler, and a
 * central error handler with an optional error-tracking hook.
 *
 * Product-usage events (issue #261) ride on the same logger via trackEvent —
 * see the allowlist comment there; no separate analytics service exists.
 *
 * The public exports (logger, requestLogger, healthz, captureError,
 * errorHandler) and the exact log-line shape/fields are unchanged from the
 * previous hand-rolled writer — only the engine underneath is now pino. Kept
 * deliberately minimal:
 *   - the request logger still emits ONLY method/path/status/durationMs/ip (an
 *     allowlist — never bodies, query strings, headers or cookies, which would
 *     carry personal data / secrets), so pino-http's default req/res/err
 *     serializers (which log request headers incl. Authorization/Cookie and the
 *     full URL incl. the query string) are disabled outright and the only fields
 *     logged are the ones customProps and customSuccessObject/customErrorObject
 *     build explicitly.
 *   - the error-tracking provider (Sentry vs self-hosted vs none) is still an
 *     open decision — #212 scoped the logging half only; captureError's
 *     ERROR_WEBHOOK_URL forward stays as the stand-in.
 *
 * LOG_LEVEL (silent | error | warn | info, default info) is read per log call —
 * not bound once at module load — so a deployment or a test can change it and
 * have it take effect (same reason the rate-limit ceilings are read inside
 * createApp(); see .claude/rules/security-middleware.md). Tests set 'silent'.
 */

const pino = require('pino');
const pinoHttp = require('pino-http');

const { isDemoTenant } = require('./demo-tenant');

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3 };

// The full request path with the query string stripped. Uses req.originalUrl
// (never rewritten by nested routers, unlike req.path/req.url — which are
// mangled to the mount-relative sub-path by the time the response finishes) so
// the logged path is the real, full one (e.g. /api/rounds, not / or /rounds),
// and drops everything from '?' onward so a query string never leaks into logs.
// The vote link's token (#652) is a live capability — it is the ONLY credential
// its two public routes take — and unlike every other secret in this app it rides
// in the PATH, which is exactly the field this logger exists to record. So the
// ordinary "log the path" writes a working ballot credential into every log line,
// where it sits for as long as the platform keeps logs and is readable by anyone
// with log access. Redact that one segment.
//
// The route SHAPE is kept (`/api/vote/:token`) so log search still answers "how
// much is this endpoint used" — the same log-the-count-not-the-secret discipline
// as .claude/rules/product-event-logging.md. It matches both shapes the router
// serves (`/api/vote/<token>` and `/api/vote/<token>/votes/<pid>`) AND the page
// the link opens, `/vote/<token>`: its navigation is answered by the SPA shell
// and logged like any other request.
//
// The round invite link's page (`/join/<token>`, #1515) is the second such
// credential. Only its PAGE is a path: its API takes the token in the body.
const VOTE_TOKEN_IN_PATH = /^(\/(?:(?:api\/)?vote|join)\/)[^/]+/;

function reqPath(req) {
  const u = req.originalUrl || req.url || '';
  const q = u.indexOf('?');
  const p = q === -1 ? u : u.slice(0, q);
  return p.replace(VOTE_TOKEN_IN_PATH, '$1:token');
}

// Current threshold from LOG_LEVEL (default 'info'; an unknown value falls back
// to 'info' rather than silencing everything by a typo). Every value here is
// also a valid pino level label, so it can be assigned straight to pino's
// `.level` to gate output. Tests set 'silent'.
function currentLevel() {
  const v = String(process.env.LOG_LEVEL || 'info').toLowerCase();
  return v in LEVELS ? v : 'info';
}

// Destination that defers to process.stdout.write *at call time*. Two reasons:
// pino otherwise writes straight to fd 1 (bypassing any process.stdout.write
// override a test installs to capture output), and its default SonicBoom sink
// buffers — a plain stream object writes synchronously, so a test can read a
// line immediately after logging it. One JSON line per event, no transport.
const destination = { write: (str) => process.stdout.write(str) };

// pino configured to reproduce the previous writer's exact line shape:
//   { ts: <ISO 8601>, level: <label>, ...fields }
// base:null drops pino's default pid/hostname; the custom timestamp emits `ts`
// as an ISO string (not epoch ms); the level formatter emits the label string
// (not pino's numeric level).
const base = pino({
  base: null,
  timestamp: () => `,"ts":"${new Date().toISOString()}"`,
  formatters: { level: (label) => ({ level: label }) },
}, destination);

// A bounded in-memory ring buffer of the most recent warn/error lines (issue
// #359), so the operator admin panel can show "what just went wrong on this
// running instance" without leaving for Railway's log search. Deliberately tiny
// and ephemeral — no store, no persistence, cleared on restart, per-process.
//
// Filled at the emit() seam for warn+error ONLY: info is skipped here, and the
// request logger never passes through emit (it logs via `base` directly at level
// 'info'), so per-request lines are excluded by construction. Capturing is
// INDEPENDENT of LOG_LEVEL, so the panel still works when LOG_LEVEL raises the
// stdout threshold — and so the suite (which runs LOG_LEVEL=silent) still has
// something to assert. captureError already routes through logger.error, so
// unhandled errors are captured with no extra call site.
//
// Privacy caveat: unlike the Kennzahlen card, a screenshot of this is NOT guaranteed
// harmless — an error message/stack can occasionally embed a sensitive value (a
// connection string, a token in a URL). Accepted: the surface is password-gated,
// and these are the same lines already going to stdout. See issue #359 and
// .claude/rules/admin-moderation-surface.md.
//
// PER PROCESS, and that is visible to the operator: the panel shows the lines of
// whichever container answered its request, so during Railway's zero-downtime
// overlap it can be the outgoing one's. Nothing depends on the buffer for
// correctness (.claude/rules/deploy-invariants-are-pinned-in-code.md); stdout
// remains the complete record.
const LOG_BUFFER_MAX = 200;
const logBuffer = [];

// Never throws on a malformed `fields` (a non-object is simply ignored), so a
// buggy call site can't take down the very path it was trying to log from.
function bufferLog(level, fields) {
  const entry = { ts: new Date().toISOString(), level };
  if (fields && typeof fields === 'object') Object.assign(entry, fields);
  logBuffer.push(entry);
  if (logBuffer.length > LOG_BUFFER_MAX) logBuffer.shift();
}

// Newest-first snapshot of the buffered warn/error lines. A shallow copy of the
// array so a caller (the admin route) can't mutate the buffer itself.
function recentLogs() {
  return logBuffer.slice().reverse();
}

// Test seam: empty the buffer between tests (it is per-process, so it fills
// across a whole test file otherwise).
function clearLogs() {
  logBuffer.length = 0;
}

// A SECOND ring buffer, for faults reported from a visitor's BROWSER (issue
// #1149) — POST /api/client-error, rendered by the operator panel's
// „Browser-Fehler" card.
//
// SEPARATE FROM logBuffer, and that is the load-bearing decision rather than a
// detail. Its writer is unauthenticated by design (the faults most worth hearing
// about are the ones on the login and landing screens), so sharing the #359
// buffer would let anyone on the open internet fill the 200-entry surface that
// answers "what just went wrong on THIS INSTANCE" with things that did not go
// wrong on it. That is precisely the hole
// .claude/rules/client-errors-are-not-instance-faults.md closed for the
// errorHandler's 4xx branch three days after it was opened — don't reopen it one
// endpoint over. Two buffers, two cards, no shared eviction.
//
// Ephemeral and per-process exactly like logBuffer: no store, cleared on
// restart, and the panel shows whichever container answered the request.
const CLIENT_ERROR_BUFFER_MAX = 200;
const clientErrorBuffer = [];

// The one seam through which a browser report is recorded, so the field set
// lives in one place (the same reasoning as trackEvent's allowlist). `fields` is
// already validated and truncated by the route — nothing here trusts it beyond
// putting it in an object.
//
// It ALSO logs one line at 'info', never warn/error: stdout is the only record
// that survives a restart, and `info` is the level that does not buffer, so the
// line cannot reach logBuffer by the back door. It is the client's fault, not
// ours — the same classification the 4xx branch of errorHandler applies.
function recordClientError(fields) {
  const entry = { ts: new Date().toISOString(), ...fields };
  clientErrorBuffer.push(entry);
  if (clientErrorBuffer.length > CLIENT_ERROR_BUFFER_MAX) clientErrorBuffer.shift();
  logger.info({ event: 'browser_error', ...fields });
  return entry;
}

// Newest-first snapshot, like recentLogs(); a shallow copy so the admin route
// cannot mutate the buffer.
function recentClientErrors() {
  return clientErrorBuffer.slice().reverse();
}

function clearClientErrors() {
  clientErrorBuffer.length = 0;
}

// The visitor's rendering ENGINE and its major version, derived from the
// request's own User-Agent — never the full string, which is a fingerprinting
// surface and is not what anybody needs. This is the one field that would have
// made the WebKit canvas-taint bug obvious at a glance (it failed on Safari and
// every iOS browser while the Browser pane, being Chromium, could not reproduce
// it), which is the whole reason for including anything about the browser.
//
// ORDER IS THE POINT. Chrome's UA also contains `AppleWebKit/537.36`, so a
// naive /AppleWebKit/ test labels every Chromium visitor WebKit — and a
// WebKit-only fault would then look universal. Firefox first (its UA carries a
// fixed `Gecko/20100101` that says nothing about the version, so the version
// comes off `Firefox/`), then the Chromium forks, and AppleWebKit LAST, where it
// really does mean WebKit.
//
// Every pattern captures digits only, so no attacker-supplied text can ride
// through this field whatever the header says.
const UA_ENGINES = [
  [/\bFirefox\/(\d{1,4})/, 'Gecko'],
  [/\bEdg(?:e|A|iOS)?\/(\d{1,4})/, 'Edge'],
  [/\b(?:Chrome|Chromium|CriOS)\/(\d{1,4})/, 'Chrome'],
  [/\bAppleWebKit\/(\d{1,4})/, 'WebKit'],
];

function uaEngine(ua) {
  const raw = String(ua || '');
  for (const [re, name] of UA_ENGINES) {
    const m = raw.match(re);
    if (m) return `${name}/${m[1]}`;
  }
  return 'other';
}

// Read LOG_LEVEL per call by setting pino's threshold immediately before logging
// (pino binds its level once at construction otherwise). Cheap — `.level` is a
// setter over an internal number.
function emit(level, fields) {
  base.level = currentLevel();
  // Buffer warn/error regardless of LOG_LEVEL (see the ring-buffer note above);
  // stdout output still honours the threshold via base.level.
  if (level === 'warn' || level === 'error') bufferLog(level, fields);
  base[level](fields);
}

const logger = {
  info: (fields) => emit('info', fields),
  warn: (fields) => emit('warn', fields),
  error: (fields) => emit('error', fields),
};

// Product-usage events (issue #261): the ONE seam through which a route reports
// "a user did X", so the no-personal-data allowlist below lives in one place
// instead of being re-decided at every call site.
//
// Two hard rules, both enforced here rather than by convention:
//   - the event NAME must be on EVENTS — a typo or an ad-hoc name is dropped
//     (and warned about) instead of silently becoming a new event stream;
//   - the only fields emitted are `event` and `tenantId`. Extra fields passed in
//     are IGNORED, not logged. That is deliberate: it makes "just one more
//     field" impossible to add by accident at a call site, so no game title,
//     member name, e-mail or free text can ever reach the logs (GDPR data
//     minimisation — the same discipline requestLogger's customProps applies).
//     Widening this means editing THIS function and the rule file, on purpose.
//
// Call it AFTER the repo mutation resolves successfully, never before, so a
// failed mutation can't log an event that didn't happen.
// See .claude/rules/product-event-logging.md.
const EVENTS = new Set([
  'round_created',
  'session_created',
  'session_finished',
  'game_added',
  'games_imported',
  'sessions_imported',
  // A round read back in from its data export (#1756).
  'round_imported',
  'tag_created',
  'chat_message_posted',
  'session_comment_posted',
  // A direct message between friends (#1783).
  'direct_message_posted',
  // The first device of an account opting in to chat push (#1785).
  'push_enabled',
  // An AI app connected to, or disconnected from, an account (#1898).
  'oauth_grant_created',
  'oauth_grant_revoked',
]);

// Guest demo tenants (#427) are excluded from the product counters: these
// numbers exist to answer "are people actually using this", and every tourist
// who clicks "try it" would otherwise inflate round_created / session_created
// past the point where they mean anything.
//
// It keys on the tenant id's own prefix rather than on a flag passed by the
// caller, and both halves of that matter. No call site has to know demo mode
// exists, so a future one cannot forget to opt out; and the classification is
// carried by the id itself, so it survives a multi-process deployment (#215's
// shared store was closed unshipped) where anything held in memory would
// classify the same tenant differently depending on which replica answered.
// The predicate lives in lib/demo-tenant.js — a dependency-free leaf module —
// precisely so this file can have it without requiring lib/demo.js, which
// pulls in the repo and would be a cycle from the logging module that
// everything else requires.

function trackEvent(name, { tenantId } = {}) {
  if (!EVENTS.has(name)) {
    // Loud but harmless: an unknown name is a bug at the call site, and must
    // not become an untracked event stream.
    logger.warn({ event: 'unknown_product_event', name: String(name) });
    return;
  }
  if (isDemoTenant(tenantId)) return;
  // Goes through `logger`, so LOG_LEVEL gates it exactly like every other line.
  logger.info({ event: name, tenantId: tenantId || null });
}

// Structured request logging via pino-http, constrained to the same
// no-personal-data allowlist the hand-rolled version enforced: method, route
// path (NO query string, which could carry data), status, duration and client
// IP only — nothing else. pino-http's default serializers (which would log
// headers incl. Authorization/Cookie, the full URL incl. the query string, and
// error stacks) are disabled; the logged object is exactly what customProps and
// customSuccessObject/customErrorObject build between them (the split is forced
// by pino-http evaluating customProps twice — see the note on it below).
// All requests log at 'info' — like the previous logger.info() call —
// and the probe endpoints are skipped so health checks don't flood the logs (a
// 1/min monitor on each is ~2900 lines a day of pure noise). A *failing*
// readiness probe still logs, at warn, from createReadyz — the skip hides the
// polling, not the degradation.
const PROBE_PATHS = new Set(['/healthz', '/readyz']);
const httpLogger = pinoHttp({
  logger: base,
  autoLogging: { ignore: (req) => PROBE_PATHS.has(reqPath(req)) },
  serializers: { req: () => undefined, res: () => undefined, err: () => undefined },
  customLogLevel: () => 'info',
  customSuccessMessage: () => undefined,
  customErrorMessage: () => undefined,
  // pino-http names the elapsed time `responseTime`; keep the previous key.
  customAttributeKeys: { responseTime: 'durationMs' },
  // ONLY values that are already final when the middleware runs may live here.
  // pino-http evaluates customProps TWICE — once in its middleware and again on
  // finish — and skips the second bind only when the two serialize identically.
  // A value that CHANGES between them therefore defeats that guard and re-binds
  // the whole object, so every field appears twice in the line. `status` is
  // exactly such a value (still the default 200 when the middleware runs), and
  // it duplicated all five fields on every non-200 response, with the phantom
  // 200 written FIRST. JSON.parse resolves a duplicate key to the last one, so
  // the line parsed correctly while being wrong on the wire — invisible until
  // something read the raw text. See .claude/rules/pino-http-customprops-runs-twice.md.
  customProps: () => ({ event: 'request' }),
  // Everything request-derived is emitted here instead: these run ONCE, at
  // finish. Field order is preserved deliberately (event, method, path, status,
  // ip, durationMs) — `val` carries durationMs, so it is spread last.
  customSuccessObject: (req, res, val) => ({
    method: req.method,
    path: reqPath(req),
    status: res.statusCode,
    ip: req.ip,
    ...val,
  }),
  // Same shape for the error branch (pino-http routes any 5xx through it), minus
  // the synthetic Error it manufactures from the status: pino would otherwise
  // derive a `msg` field from it, which is a sixth field the allowlist above
  // promises cannot appear.
  customErrorObject: (req, res, err, val) => {
    const rest = { ...val };
    delete rest.err;
    return {
      method: req.method,
      path: reqPath(req),
      status: res.statusCode,
      ip: req.ip,
      ...rest,
    };
  },
});

function requestLogger(req, res, next) {
  // Read LOG_LEVEL per request: pino-http logs through `base` on the response's
  // finish event, not via the `logger` wrapper above, so set the threshold here
  // for LOG_LEVEL=silent to still silence request logs.
  base.level = currentLevel();
  return httpLogger(req, res, next);
}

// LIVENESS probe: "is this process up". Cheap and side-effect-free so a load
// balancer or uptime monitor can poll it often; mounted before the rate limiter
// so probes are never throttled.
//
// It deliberately does NOT touch the database — that is /readyz's job below.
// Keep it that way: railway.json health-checks this path, so a transient
// database blip failing it would restart-loop the container.
function healthz(req, res) {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
}

// How long a readiness result is reused (#462). A monitor polling once a minute
// gains nothing from a cache; this is what stops an unauthenticated,
// un-rate-limited endpoint from being a cheap way to drive database load. Kept a
// constructor option rather than an env var: only tests need another value, and
// throttling the monitor itself would produce false alarms.
const READY_CACHE_MS = 5000;

// READINESS probe factory: "can this process actually serve requests", i.e. is
// the data backend reachable (#462). Built per createApp() so each app instance
// owns its cache, the same reasoning as the rate limiters in lib/app.js.
//
// Why this exists next to /healthz: /healthz answers 200 throughout a total
// database outage, which is precisely the failure where every data route and the
// whole admin panel stop working while the container looks perfectly healthy.
// The 503 is the point — an external monitor needs a non-2xx to alert on.
//
// It must NOT become the deploy health check (see healthz above).
function createReadyz(repo, { ttlMs = READY_CACHE_MS } = {}) {
  let cachedOk = null;
  let cachedAt = 0;
  let inflight = null;

  // Never rejects: a probe failure is an answer (false), not an exception, so
  // the request always gets a response. The warn is what puts a degradation into
  // the #359 ring buffer and into stdout, where it can be searched after the
  // fact — the request itself is not logged (see httpLogger's ignore list).
  async function probe() {
    try {
      await repo.ping();
      return true;
    } catch (err) {
      logger.warn({ event: 'readiness_failed', message: err && err.message });
      return false;
    }
  }

  // Share one in-flight probe between concurrent callers, so a burst of polls
  // costs one query rather than one each — a fresh-cache check alone would only
  // dedupe *sequential* requests.
  //
  // `inflight` is cleared in a finally, not in the then: probe() is written not
  // to reject, but if it ever did (a throw from the logger itself), clearing
  // only on success would leave the slot pinned to a rejected promise FOREVER —
  // every later poll would return it, so the endpoint whose job is to report
  // health would be the one permanently broken, until a restart.
  function check() {
    if (cachedOk !== null && Date.now() - cachedAt < ttlMs) return Promise.resolve(cachedOk);
    if (!inflight) {
      inflight = probe()
        .then((ok) => {
          cachedOk = ok;
          cachedAt = Date.now();
          return ok;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  return async function readyz(req, res) {
    const ok = await check();
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded' });
  };
}

// The single seam where unexpected errors are recorded. Always logs the error
// structurally (so log aggregation can alert on level=error), and, if
// ERROR_WEBHOOK_URL is configured, forwards a compact, personal-data-free
// notification (method, path, message — no bodies). Never throws: an error on
// the error path must not crash the response.
async function captureError(err, context = {}) {
  logger.error({
    event: 'unhandled_error',
    message: err && err.message,
    stack: err && err.stack,
    ...context,
  });

  const url = process.env.ERROR_WEBHOOK_URL;
  if (!url) return;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: `[Spielwirbel] ${context.method || ''} ${context.path || ''} → ${
          (err && err.message) || 'unknown error'
        }`.trim(),
      }),
    });
    // A rejected or misconfigured webhook answers with a status, not a throw, so
    // the catch below never sees it — before #462 that made a broken alerting
    // channel completely invisible, which is worse than having none. STATUS
    // ONLY: neither the URL (it can embed a token) nor the response body goes
    // into the log line.
    if (!res.ok) logger.warn({ event: 'error_webhook_failed', status: res.status });
  } catch {
    // Swallow: alerting is best-effort and must never mask the original error.
  }
}

// Central Express error handler (must be mounted last, after all routes). Turns
// any unexpected throw / next(err) into a generic 500 with no stack trace leaked
// to the client, after logging + optional alerting. Honours an explicit
// err.status (e.g. a 400 forwarded by upstream middleware) but never exposes
// internals in the body.
//
// A 4xx is a CLIENT error, not an instance fault, and it is recorded as one.
// Everything that reaches here with a 4xx was thrown by middleware ahead of the
// routes — in practice body-parser refusing a body that is too large (413) or
// malformed (400) — and any bot on the open internet can produce those on
// demand. Logging them as `unhandled_error` at level=error put scanner traffic
// into three places it does not belong: the operator's alert webhook, the admin
// panel's warn/error ring buffer (#359), and whatever error tracking eventually
// lands (docs/production-readiness.md §7). Two WordPress-shaped probes on
// 2026-09-12 (POST / and POST /wp-json/batch/v1) are what surfaced it.
//
// So a 4xx logs one compact line BELOW warn — no stack, no webhook, no buffer
// entry — and the request logger's own line still records its status and path.
// A 5xx is unchanged: that one really is ours.
function errorHandler(err, req, res, next) {
  const status = Number.isInteger(err && err.status) ? err.status : 500;
  // reqPath(), not req.path: for the 5xx branch this is forwarded to
  // ERROR_WEBHOOK_URL, i.e. to a third party, so it is the LAST place a
  // vote-link token may appear (#652).
  const path = reqPath(req);
  if (status >= 400 && status < 500) {
    // `type`/`code` (body-parser's machine-readable 'entity.too.large' /
    // 'entity.parse.failed'), never `message`: a SyntaxError from a malformed
    // body quotes the offending token, and this logger's allowlist promises no
    // request body ever reaches the logs.
    logger.info({
      event: 'client_error',
      method: req.method,
      path,
      status,
      type: (err && (err.type || err.code)) || null,
    });
  } else {
    // captureError is async but fire-and-forget: the response must not wait on
    // the webhook, and captureError never rejects.
    captureError(err, { method: req.method, path });
  }
  if (res.headersSent) return next(err);
  res.status(status).json({ error: status === 500 ? 'internal_error' : (err.code || 'error') });
}

module.exports = {
  logger,
  requestLogger,
  healthz,
  createReadyz,
  captureError,
  errorHandler,
  trackEvent,
  EVENTS,
  recentLogs,
  clearLogs,
  // The browser-fault buffer (#1149) — a separate surface from the two above,
  // deliberately (see recordClientError).
  recordClientError,
  recentClientErrors,
  clearClientErrors,
  // Exported for test/browser-error-reports.test.js, which pins that Safari is
  // classified as WebKit although its UA is Chrome-shaped, and that no
  // attacker-supplied text can ride through the field.
  uaEngine,
  // Exported for test/vote-link.test.js, which pins that a vote-link token (#652)
  // — a live capability carried in the path — never reaches a log line.
  reqPath,
};
