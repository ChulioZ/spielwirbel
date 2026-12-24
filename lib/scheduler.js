'use strict';

/*
 * Background jobs (the seam specified in #427, and which #338 would have shared
 * before it was closed). One named job per entry.
 *
 * WHY THIS IS NOT WIRED IN lib/app.js. The test suite imports createApp() dozens
 * of times, and a timer started there would leave every one of those apps
 * holding an open handle — `node --test` would then hang after the last
 * assertion instead of exiting, which presents as a stuck CI run with no failing
 * test to point at. So server.js starts the scheduler, once, after
 * `await repo.init()`, and nothing else does.
 *
 * Two smaller properties, both deliberate:
 *
 *  - EACH JOB IS EXPORTED AND RUNNABLE DIRECTLY, so a test drives `runJob(name)`
 *    and asserts on the result rather than waiting on a timer. A job that can
 *    only be observed by sleeping is a job that ends up untested.
 *  - THE INTERVAL IS `unref()`ed, so a pending tick never keeps the process
 *    alive on its own. Combined with the boot-time run below, a deploy that
 *    restarts more often than the interval still purges every time it boots.
 *
 * Multi-replica note: production can run more than one instance (#215's shared
 * store was closed unshipped), and then every replica runs this loop and they
 * overlap. That is safe rather than merely tolerated — the purge is idempotent
 * (it re-reads what is expired each tick, and eraseAccount on an
 * already-erased id answers null, which the caller skips), so a double sweep
 * does the work once and no-ops the rest.
 */

const { logger } = require('./observability');
const demo = require('./demo');
const voteLink = require('./vote-link');
const inviteLink = require('./invite-link');
const priceWatches = require('./price-watches');
const quiz = require('./quiz');
const prices = require('./prices');
const publicStats = require('./public-stats');
const corpus = require('./corpus');
const retention = require('./retention');
const storage = require('./storage');
const feed = require('./feed');
const pendingEmail = require('./pending-email');
const unverifiedAccounts = require('./unverified-accounts');
const gameRecords = require('./game-records');
const oauth = require('./oauth');

// How often the loop ticks. Long on purpose: every job here is a TTL sweep whose
// deadline is measured in hours (demos) or days (vote links), so a tighter
// interval would buy nothing and cost a database query per replica per tick.
//
// For the sweeps, nothing user-facing waits on a tick, which is what makes that
// safe: a demo is unusable the moment it expires because its tokens are rejected,
// an expired vote link is refused by the route's own gate, and a too-old stored
// price is refused by the fallback's own age check — all independently of when
// this sweep gets round to deleting the row.
//
// ONE job is user-facing (#1788): the Spielwirbel-Rekorde lag their scores by up
// to one tick, and so do the profile's medal and record Abzeichen. That was
// judged acceptable rather than a reason to tick faster, because the one place
// a lag would read as wrong — „Neuer Spielwirbel-Rekord!" on the result screen —
// does not wait for it: the client runs the same outlier checks against the
// cached value the moment points are saved (public/js/game-records.js).
const TICK_MS = 15 * 60 * 1000;

// name -> { enabled(), run() }. `enabled` is consulted per tick, never cached,
// so flipping the env var takes effect without a restart.
const JOBS = {
  purgeExpiredDemos: {
    enabled: () => demo.demoEnabled(),
    run: () => demo.purgeExpiredDemos(storage),
  },
  // Vote links past their TTL (#652). Always enabled — unlike the demo, there is
  // no env switch that can turn the feature off, so a row can always exist and
  // therefore always needs sweeping. The link stops WORKING at the same cutoff
  // via the route's own gate, so this job is the retention half only: it is what
  // makes docs/legal/retention.md's "deleted" true rather than aspirational.
  purgeExpiredVoteLinks: {
    enabled: () => true,
    run: () => voteLink.purgeExpiredVoteLinks(),
  },
  // Round invite links past their 7 days (#1515), for the vote-link reason
  // above: the join route already refuses them, this makes them gone.
  purgeExpiredInviteLinks: {
    enabled: () => true,
    run: () => inviteLink.purgeExpiredInviteLinks(),
  },
  // OAuth records (#1898): expired codes and tokens, grants nothing can use any
  // more, apps that registered and never connected. Always enabled, for the
  // vote-link reason: rows written while accounts were on must still age out.
  purgeOauth: {
    enabled: () => true,
    run: () => oauth.purgeOauth(),
  },
  // Price watches (#680): each watch at most once a day, in batched upstream
  // requests; the per-watch claim is what keeps two overlapping processes from
  // notifying twice. Gated on PRICES_ENABLED — it is an outbound call, like
  // rebuildPublicStats — and inert until a watch exists.
  checkPriceWatches: {
    enabled: () => priceWatches.enabled(),
    run: () => priceWatches.checkPriceWatches(),
  },
  // Stored last-known prices past the age at which they may still be shown
  // (#688). Always enabled, for the reason the vote-link sweep is: rows written
  // while PRICES_ENABLED was on must still be cleaned up after it is switched
  // off, and gating this on the feature flag would strand them forever — with
  // docs/legal/retention.md still promising they go.
  purgeStoredPrices: {
    enabled: () => true,
    run: () => prices.purgeStoredPrices(),
  },
  // The weekly quiz (#743): this week's round, built once on the first tick of
  // the week and announced to past players exactly once (a compare-and-set in
  // the repo). Gated on the feature, so an instance that has not opted in makes
  // no corpus read at all. Idempotent: every later tick finds the stored round.
  openQuizRound: {
    enabled: () => quiz.available(),
    run: () => quiz.openQuizRound(),
  },
  // …and its retention sweep, which runs with the feature OFF too — rows written
  // while it was on must still age out (the purgeStoredPrices reason).
  purgeQuiz: {
    enabled: () => true,
    run: () => quiz.purgeQuiz(),
  },
  // The moderation log's 3-year retention purge (#311). Always enabled, for the
  // reason the two sweeps above are: the promise in the published privacy policy
  // has no feature flag, so the sweep that keeps it must not either.
  //
  // A tick every 15 minutes for a job whose cutoff moves once a year is
  // enormously more often than it needs — and it is still the cheapest option
  // available: one indexed DELETE that matches nothing, against a second timer
  // with its own annual cadence that nothing else in the process would share and
  // that a restart-happy container would keep resetting.
  purgeModerationLog: {
    enabled: () => true,
    run: () => retention.purgeModerationLog(),
  },
  // Freundeskreis feed events past their 12-month retention (#1357). Always
  // enabled, for the reason the retention sweeps above are: the statement in
  // docs/legal/retention.md has no feature flag. Rows written while accounts
  // were on must still age out after ACCOUNTS_ENABLED is switched off.
  //
  // A full scan over the JSONB `at` on Postgres (no indexed column) — cheap at
  // a table the age limit and the per-account ceiling bound, and it is the one
  // query per tick this job adds.
  purgeExpiredFeedEvents: {
    enabled: () => true,
    run: () => feed.purgeExpiredFeedEvents(),
  },
  // An unconfirmed new e-mail address past its 24 hours (#1076; legal audit
  // 2026-10-04). Always enabled, for the reason the retention sweeps above
  // are: the privacy policy's "längstens 24 Stunden" has no feature flag, and
  // records written while accounts were on must still go after
  // ACCOUNTS_ENABLED is switched off. The routes already refuse an expired
  // record; this is what makes "deleted" true rather than "ignored".
  purgeExpiredPendingEmails: {
    enabled: () => true,
    run: () => pendingEmail.purgeExpiredPendingEmails(),
  },
  // Never-verified accounts 7 days after sign-up (#1544; legal audit
  // 2026-10-04, L-014). Always enabled, for the reason the retention sweeps
  // above are: docs/legal/retention.md's statement has no feature flag, and
  // rows written while accounts were on must still go after ACCOUNTS_ENABLED is
  // switched off. Login already refuses these accounts; this is what frees the
  // address and username they hold.
  purgeUnverifiedAccounts: {
    enabled: () => true,
    run: () => unverifiedAccounts.purgeUnverifiedAccounts(storage),
  },
  // The public statistics payload (#564). Unlike the sweeps above this is
  // not a TTL purge but a cache rebuild, and it is the one job whose `enabled()`
  // gates an OUTBOUND call: an instance that has not opted in makes no provider
  // request at all, rather than merely keeping the result unpublished.
  //
  // A tick interval measured in minutes is far finer than this needs — the
  // numbers move over days — but rebuilding costs one aggregate read plus at
  // most a handful of memoized provider hops, and sharing the existing loop is
  // cheaper than a second timer with its own cadence.
  rebuildPublicStats: {
    enabled: () => publicStats.publicStatsEnabled(),
    run: () => publicStats.rebuild(),
  },
  // The Spielwirbel-Rekorde (#1788): a full recompute of the instance-wide
  // record per BGG game and of the outlier review. Always enabled — it makes
  // no outbound call, and its cost is one cross-tenant read of the scored
  // sessions. Idempotent, so an overlapping run on a second process during a
  // deploy writes the same tables twice; the review writes never overwrite an
  // operator decision (lib/game-records.js).
  recomputeGameRecords: {
    enabled: () => true,
    run: () => gameRecords.recompute(),
  },
  // Filling in the BGG corpus's per-game attributes (#681). Unlike every job
  // above it makes OUTBOUND requests as its whole purpose, so two properties
  // matter more here than elsewhere:
  //
  //  - it is BOUNDED PER TICK (BGG_CORPUS_BATCHES_PER_TICK batches of 20 ids),
  //    not "enrich everything". A 5000-game corpus is 250 requests; spending
  //    them over hours is what BGG's "few requests, not fast ones" asks for, and
  //    it means no single tick sits in a long outbound loop. At the defaults the
  //    worst case is 10 x (30 s deadline + 2 s pause) ~ 5.3 min against a 15-min
  //    tick; raise BGG_CORPUS_BATCHES_PER_TICK far enough (it accepts up to 250)
  //    and a pass outlives the interval, which is what `running` below bounds.
  //  - it does nothing at all without a token, rather than one query per tick
  //    discovering the same thing.
  //
  // Nothing user-facing waits on a tick here either: a not-yet-enriched row is
  // simply a row the consuming features have less to say about.
  enrichBggCorpus: {
    enabled: () => corpus.enrichEnabled(),
    run: () => corpus.enrich(),
  },
};

// Run one job by name, regardless of the tick loop. Returns the job's own result
// (or null when it is disabled), so a test can assert on what it did.
async function runJob(name) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unknown scheduled job: ${name}`);
  if (!job.enabled()) return null;
  return job.run();
}

// True while a tick is in flight. `setInterval` fires on its own cadence whether
// or not the previous callback finished, so a tick that outlives TICK_MS gets a
// second one started on top of it — and the jobs would then read the same rows
// concurrently. Harmless while every job was a fast TTL sweep; not once a job
// spends its time on OUTBOUND requests, where two overlapping corpus passes take
// the same head of the enrichment queue and ask BGG for it twice (#774).
//
// PER PROCESS, deliberately. Two replicas still overlap, which is safe for the
// reason the header gives — every job is idempotent — and fixing that would need
// coordination this does not. What the flag removes is one process racing itself.
let running = false;

// One pass over every enabled job. A throwing job must not take the others down
// with it, nor kill the interval — so each is caught and logged individually.
// Answers whether this call actually ran the jobs, so a test can observe a skip.
async function tick() {
  if (running) {
    // Logged, never silent: a tick that chronically overruns its interval is a
    // real condition (too high a BGG_CORPUS_BATCHES_PER_TICK, say) and this skip
    // is the only place it is observable from outside.
    logger.warn({ event: 'scheduled_tick_skipped', reason: 'previous_tick_still_running' });
    return false;
  }
  running = true;
  try {
    for (const name of Object.keys(JOBS)) {
      try {
        await runJob(name);
      } catch (err) {
        logger.error({ event: 'scheduled_job_failed', job: name, err: err.message });
      }
    }
  } finally {
    // `finally`, so a throw escaping the per-job catch above cannot leave the
    // flag set — that would silently end all scheduled work until the next
    // deploy, with the process otherwise perfectly healthy.
    running = false;
  }
  return true;
}

let timer = null;

function start() {
  if (timer) return timer;
  // Run once at boot as well as on the interval: a container that restarts more
  // often than TICK_MS would otherwise never reach a tick at all.
  tick().catch(() => {});
  timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  timer.unref();
  return timer;
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { JOBS, TICK_MS, runJob, tick, start, stop };
