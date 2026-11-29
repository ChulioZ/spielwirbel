'use strict';

/*
 * Data-access layer entry point — picks the backend once, at require time.
 *
 * Routes do `require('../lib/repo')` and get whichever backend is configured:
 *   - DATABASE_URL set  -> ./postgres.js (managed PostgreSQL)
 *   - otherwise         -> ./json.js     (the default: data/data.json)
 *
 * The default stays the zero-dependency JSON store, so local dev and the test
 * suite run without a database (issue #127). Both backends implement the same
 * async contract (see json.js for the documented shape); a caller must
 * `await repo.init()` once before serving so the Postgres backend can ensure its
 * schema (json.init() is a no-op). server.js does this before listening.
 *
 * Tenancy (issue #136): every round-scoped method takes the caller's tenant id
 * as its FIRST argument and never returns another tenant's data. Routes don't
 * pass it themselves — the tenant middleware (lib/tenant.js) resolves the
 * caller's tenant once per request and sets `req.repo = repo.forTenant(tid)`,
 * so the scope is enforced in one place, not per-handler. The user methods
 * (createUser/getUserById/getUserByUsername/...) stay global: users are the
 * identity layer that tenants hang off (each user carries a `tenantId` field),
 * queried by email at login — and by username (#320) from the admin lookup —
 * before any tenant is known.
 *
 * The operator methods (findImageOwner/takedownImage/logModeration/
 * listModeration/listUsers — issue #268; exportTenant/exportAccountData/
 * eraseAccount — issues #273/#397;
 * findRoundOwner/tenantSummary/roundContent/redactText/moderationActions —
 * issue #275) are global too, and are the ONE place that deliberately reaches
 * past the tenant facade: an abuse notice names an image, a round link or an
 * e-mail address, and an erasure request names an account — none of which is a
 * tenant the caller already holds. They are absent from TENANT_METHODS on
 * purpose, so they are reachable only on the module-level repo from the
 * admin-gated routes (lib/routes/admin/) — never via req.repo, which is all an
 * ordinary request handler holds. See
 * .claude/rules/admin-moderation-surface.md.
 *
 * The operator's own passkeys (listAdminPasskeys/addAdminPasskey/
 * updateAdminPasskey/removeAdminPasskey — issue #1670) are global for the
 * plainest reason: the operator is not an account and has no tenant. Absent from
 * TENANT_METHODS, reached only from lib/routes/admin/. Their sessions
 * (createAdminSession/getAdminSession/deleteAdminSession/
 * deleteAdminSessionsForPasskey — 2026-10-22) are global for the same reason,
 * reached from lib/admin.js and lib/routes/admin/.
 *
 * User feedback (createFeedback/listFeedback/deleteFeedback — issues #260/#389)
 * is global for the same reason: it is data ABOUT the app, addressed to the
 * operator, who reads it across every tenant. Also absent from TENANT_METHODS —
 * since #321 the write is reached on the module-level repo from lib/routes/contact.js
 * (the 'feedback' category of the public contact form) and the read/delete only
 * from the admin-gated lib/routes/admin/notices.js.
 *
 * Contact notices (createContactNotice/listContactNotices/deleteContactNotice/…
 * — issues #272/#389) follow the feedback pattern exactly: a stored abuse notice
 * / contact submission is addressed to the operator and usually comes from
 * someone who is not a user at all, so the store is global and absent from
 * TENANT_METHODS.
 *
 * The per-user inbox (addInboxItem/listInbox/markInboxRead/dismissInboxItem —
 * issue #207) is global for a different reason: it is keyed by the RECIPIENT's
 * account id (the identity layer), not a tenant, so it is absent from
 * TENANT_METHODS too. It is the one global store deliberately reached from
 * user-facing routes (lib/routes/account.js) rather than only the admin ones, so
 * every method takes the caller's userId and scopes to it — the enforcement is
 * in the handler, not the facade.
 *
 * Round grants (createGrant/listGrantsForUser/listGrantsForRound/deleteGrant —
 * issue #207) are global too, and for the sharpest version of the reason: a
 * grant POINTS a grantee at a round in ANOTHER tenant, so it cannot be scoped to
 * either party's tenant. Absent from TENANT_METHODS. The resolver that reads a
 * caller's grants and runs their request under the round's OWNER tenant (so RLS
 * stays un-widened) is a later slice of #207; this ships only the store. Note
 * `createMember` — added alongside — IS tenant-scoped (a member belongs to a
 * round in a tenant) and so is listed in TENANT_METHODS above.
 *
 * Price watches (listPriceWatches/getPriceWatch/createPriceWatch/updatePriceWatch/
 * deletePriceWatch/listDuePriceWatches/claimPriceWatch/recordPriceWatchCheck —
 * issue #680) are global and keyed by account, like the inbox they write into:
 * a watch belongs to a person and a BGG game, never to a tenant. Absent from
 * TENANT_METHODS.
 *
 * The weekly quiz (getQuizRound/listQuizRounds/createQuizRound/
 * claimQuizAnnouncement/getQuizSubmission/listQuizSubmissions/recordQuizAnswer/
 * listQuizPlayers/putQuizRoundItem/purgeQuizBefore/listQuizWeekAnswers/
 * setQuizRoundStats — issue #743) is global: a
 * round is built from public BGG facts and belongs to no tenant, and a
 * submission belongs to an account. Absent from TENANT_METHODS.
 *
 * Round invite links (createRoundInviteLink/findRoundInviteLink/
 * listRoundInviteLinks/deleteRoundInviteLink/deleteExpiredRoundInviteLinks —
 * issue #1515) are global like the vote links: a token is what produces the
 * tenant, so there is nothing to scope the lookup by. Absent from TENANT_METHODS.
 *
 * Invitations (createInvitation/getInvitation/listInvitationsForRound/
 * resolveInvitation — issue #207) are global for the same reason as grants (an
 * invitation crosses tenants: the inviter owns the round, the invitee is a
 * stranger to it), so they are absent from TENANT_METHODS too. Accepting one
 * creates the round_grant + the member; the send/accept/decline routes hold the
 * validation (owner-only send, at-most-one-member-per-round, seat re-check).
 *
 * Friendships (createFriendRequest/listFriendships/acceptFriendRequest/
 * deleteFriendshipById) and the Freundeskreis feed (addFeedEvent/listFeedEvents —
 * issue #325) are global too: both are keyed by ACCOUNT ids (the identity layer),
 * not a tenant, exactly like the inbox — so they are absent from TENANT_METHODS
 * and reached from the account routes (lib/routes/friends.js), which scope every query
 * to the authenticated caller. A friendship shares NO round data; only feed events
 * (a fixed title/coverUrl allowlist enforced by addFeedEvent) flow between friends.
 *
 * The BGG corpus (replaceCorpus/corpusStats/getCorpusEntries/listCorpusEntries/
 * listCorpusPending/updateCorpusEntries — issues #681, #682, #829) is global for the plainest reason of
 * the lot: it is not the app's data at all. A game's BGG rank, weight and player counts are public facts about
 * a published product, identical for every tenant, so scoping them would store
 * thousands of identical rows per tenant and ask BGG once per tenant. Absent from
 * TENANT_METHODS; written only from the admin-gated lib/routes/admin/corpus.js and the
 * scheduler's enrichment job.
 */

const backend = process.env.DATABASE_URL ? require('./postgres') : require('./json');
const { confirmedLoader, settingsCache, overlayRound, overlayGame } = require('../game-scoring');
const { overlayRoundCategories, overlayGameCategories } = require('../game-categories');
const { buildIndex: buildRecordIndex, overlayRoundRecords, overlayGameRecords } = require('../game-record-overlay');

// Every method that reads or writes round data — i.e. everything that must be
// tenant-scoped. Kept as an explicit list so a new repo method can't silently
// bypass the facade: forgetting to add it here makes req.repo.<method> throw.
const TENANT_METHODS = [
  'listRounds',
  'listRoundSummaries',
  'getRoundSummary',
  'getRound',
  'getRoundMeta',
  'getSession',
  'getGame',
  // #1843: the same BGG game in this tenant's rounds — the game page's
  // "also change it in your other rounds" prompt.
  'findGamesByBggId',
  'createRound',
  // #1756: a round export back in as a new round, in one write.
  'importRound',
  'renameRound',
  'deleteRound',
  'createMember',
  'joinRound',
  'claimMemberSeat',
  'updateMember',
  'retireMember',
  'deleteMember',
  'createGame',
  'createGames',
  'updateGame',
  'setGameProviderInfo',
  'setGameProviderInfoMany',
  'fillGameCards',
  'setGameExpansions',
  'retireGame',
  'setGameLoan',
  'completeGame',
  'wishGame',
  'releaseGuestGame',
  'acquireWishExpansion',
  'deleteGame',
  'retireGames',
  'setGameOwners',
  'setGameTags',
  'deleteGames',
  'moveGames',
  'copyGames',
  'isImageReferenced',
  'createSession',
  'importSessions',
  'saveSessionResults',
  'saveSessionPersonVotes',
  'closeSessionVoting',
  'setSessionChoice',
  'finishSession',
  'setSessionDate',
  'setSessionScores',
  'setSessionDuration',
  'setSessionVerdict',
  'cancelSession',
  'removeSessionGame',
  'removeSessionPerson',
  'restoreSessionPerson',
  'setSessionTableProposals',
  'splitSession',
  'deleteSession',
  'setSessionPhoto',
  'countSessionPhotos',
  'listActivities',
  'deleteActivity',
  'setBackground',
  'setMarker',
  'setDrawBoost',
  'setMeasuredPlaytime',
  'setChallenge',
  'addTag',
  'updateTag',
  'reorderTags',
  'deleteTag',
  // Saved session filters (#1328) — round data like tags.
  'createSavedFilter',
  'updateSavedFilter',
  'reorderSavedFilters',
  'deleteSavedFilter',
  // Dismissed recommendations (#782) — round-scoped data like tags, so they are
  // reached through req.repo and never on the module-level repo.
  'dismissRecommendation',
  'undismissRecommendation',
  // Round chat (#1781) — round data like activities. The read markers
  // (markRoundMessagesRead/getRoundMessageReads) are keyed by ACCOUNT and stay
  // global, like the inbox; findRoundMessage/removeRoundMessage are the
  // operator's cross-tenant pair, reached only from lib/routes/admin/.
  'listRoundMessages',
  'createRoundMessage',
  'getRoundMessage',
  'updateRoundMessage',
  'deleteRoundMessage',
  'countRoundMessages',
  'deleteRoundMessagesByAuthor',
  'roundMessageHeads',
  // #1784: the chat inbox item's count — round data, so tenant-scoped like the
  // heads above. The item itself (putChatInboxItem/removeChatInboxItem) and
  // getUserByTenant are keyed by ACCOUNT and stay global, like the inbox.
  'countUnreadRoundMessages',
  'countSessionMessages',
  'firstUnreadOutsideSession',
];

// The operator's confirmed scoring directions (#1786), overlaid on every round
// and game READ the facade hands out — never written into a tenant's rows, so a
// revoked confirmation restores each round's own value. One overlay here covers
// both backends and every caller holding a scoped repo (routes, the profile's
// stats, vote links, demos). The global settings methods themselves
// (list/get/put/deleteGameScoringSetting, gameScoringRounds) are absent from
// TENANT_METHODS: they belong to no tenant and are reached only from
// lib/routes/admin/game-scoring.js — plus the one fresh read in
// lib/routes/games.js that refuses a round's change to a locked game.
// The category settings (list/get/put/deleteGameCategorySetting,
// gameCategoryRounds, #1787) are global the same way: reached from
// lib/routes/admin/game-categories.js and the two fresh reads in the games
// and sessions routes.
const confirmedScoring = confirmedLoader(() => backend.listGameScoringSettings());

// Its sibling (#1787): the operator's confirmed scoring CATEGORIES per BGG game,
// overlaid the same way (lib/game-categories.js). The map is bggId -> base list.
const confirmedCategories = settingsCache(() => backend.listGameCategorySettings(), (rows) => {
  const map = new Map();
  for (const s of rows) {
    if (s.state === 'confirmed' && Array.isArray(s.categories) && s.categories.length) map.set(String(s.bggId), s.categories);
  }
  return map;
});

// The Spielwirbel-Rekorde (#1788): `game.swRecord` on every BGG-linked game,
// from the two global tables the scheduler's recompute writes
// (lib/game-records.js). Round-local by construction (lib/game-record-overlay.js):
// a round learns the value and its OWN score keys, nothing about other rounds.
// Applied AFTER the direction overlay, so a game with no record yet takes the
// confirmed direction as its own.
const recordsIndex = settingsCache(
  () => Promise.all([backend.listGameRecords(), backend.listScoreReviews()]),
  buildRecordIndex,
);

const OVERLAID = {
  getRound: (round, dir, cats, recs) => overlayRoundRecords(overlayRoundCategories(overlayRound(round, dir), cats), recs),
  listRounds: (rounds, dir, cats, recs) => (rounds || []).map((r) => overlayRoundRecords(overlayRoundCategories(overlayRound(r, dir), cats), recs)),
  // getGame(rid, gid): the round id is what finds this round's own score keys.
  getGame: (game, dir, cats, recs, args) => overlayGameRecords(overlayGameCategories(overlayGame(game, dir), cats), args[0], recs),
};

// A view of the repo with the tenant baked into every round-scoped method, so a
// route holding it CANNOT reach another tenant's rounds.
function forTenant(tenantId) {
  const scoped = {};
  for (const name of TENANT_METHODS) scoped[name] = backend[name].bind(null, tenantId);
  // The game AS STORED, without either overlay — for the two write paths that
  // must translate between the effective sheet and the stored one (#1787:
  // lib/routes/games.js category edits, lib/routes/sessions.js points). Reading
  // the overlaid game there and writing it back would store global ids.
  scoped.getStoredGame = scoped.getGame;
  for (const [name, overlay] of Object.entries(OVERLAID)) {
    const read = scoped[name];
    scoped[name] = async (...args) => {
      const out = await read(...args);
      if (!out) return out;
      const [dir, cats, recs] = await Promise.all([confirmedScoring(), confirmedCategories(), recordsIndex()]);
      return overlay(out, dir, cats, recs, args);
    };
  }
  return scoped;
}

module.exports = { ...backend, forTenant, confirmedScoring, confirmedCategories, recordsIndex };
