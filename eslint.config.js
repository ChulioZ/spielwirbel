'use strict';

// Flat ESLint config. No build step in this project, so this only lints.
// Two worlds: the Node.js backend (CommonJS) and the frontend classic
// `<script>`s under public/js, which share ONE global scope in a fixed load
// order (see public/index.html and .claude/rules/frontend-script-load-order.md).

const js = require('@eslint/js');
const globals = require('globals');

// Names the frontend scripts define at top level and reference across files.
// Declaring them here lets `no-undef` catch typos and load-order mistakes
// (referencing something not yet defined) without flagging the legitimate
// cross-file calls. 'writable' = reassigned somewhere; 'readonly' = not.
const frontendGlobals = {
  // error-report.js (issue #1149) — loads FIRST, so a load-time throw anywhere
  // in the rest of the shell is still reported.
  CLIENT_ERROR_KINDS: 'readonly', CLIENT_ERROR_MESSAGE_MAX: 'readonly',
  CLIENT_ERROR_MAX_PER_LOAD: 'readonly', CLIENT_ERROR_SCREENS: 'readonly',
  CLIENT_ERROR_ROUND_TABS: 'readonly', CLIENT_ERROR_ROUND_ITEMS: 'readonly',
  CLIENT_ERROR_SCRIPT_RE: 'readonly', CLIENT_ERROR_OPAQUE: 'readonly',
  clientErrorPathShape: 'readonly', isClientErrorPathShape: 'readonly', redactCapabilityPath: 'readonly',
  clientErrorSource: 'readonly', clientErrorMessage: 'readonly',
  clientErrorReport: 'readonly', resetClientErrorBudget: 'readonly',
  reportClientError: 'readonly', installClientErrorReporting: 'readonly',
  clientErrorsSent: 'writable', clientErrorsSeen: 'writable',
  // locales.js
  LOCALES: 'readonly', SUPPORTED_LOCALES: 'readonly', LOCALE_LABELS: 'readonly',
  LOCALE_TAGS: 'readonly', localeTag: 'readonly',
  // guide-paths.js (issue #1171)
  GUIDE_SLUGS: 'readonly', guidePath: 'readonly',
  // i18n.js
  I18N: 'writable',
  locale: 'writable', detectLocale: 'readonly', initLocale: 'readonly',
  applyTabTitle: 'readonly',
  getLocale: 'readonly', setLocale: 'readonly', t: 'readonly', tn: 'readonly',
  pluralRules: 'readonly', pluralCategory: 'readonly',
  fmtDateTime: 'readonly', fmtDate: 'readonly', fmtMonth: 'readonly', fmtMonthKey: 'readonly', fmtWeekKey: 'readonly', fmtLoanDay: 'readonly', fmtMoney: 'readonly',
  fmtRelativeDays: 'readonly',
  fmtAvg: 'readonly', fmtCount: 'readonly',
  // reorder-drag.js (issue #1180) — the one wrapper around vendor/sortable.min.js
  reorderOptions: 'readonly', reorderDrop: 'readonly', makeReorderable: 'readonly',
  // live-region.js (issue #1168) — the two aria-live regions, split out of core.js
  toastEl: 'readonly', toastStatusEl: 'readonly', toastAlertEl: 'readonly', toastTimer: 'writable', toast: 'readonly',
  TOAST_TONES: 'readonly', TOAST_ICONS: 'readonly', TOAST_MS: 'readonly', TOAST_ACTION_MS: 'readonly',
  toastReturnFocus: 'writable', toastButton: 'readonly', clearToast: 'readonly', hideToast: 'readonly',
  srLiveEl: 'readonly', announceTimer: 'writable', announce: 'readonly',
  // core.js
  app: 'readonly', context: 'readonly',
  currentView: 'writable', h: 'readonly', esc: 'readonly',
  cardSlot: 'readonly', slotOf: 'readonly',
  api: 'readonly', setContext: 'readonly', setDocTitle: 'readonly',
  voteScreen: 'readonly',
  backRow: 'readonly', joinNames: 'readonly',
  // doc-title.js
  docTitle: 'readonly', DOC_TITLE_SEP: 'readonly', DOC_TITLE_BRAND_SEP: 'readonly',
  // popover-fit.js (issue #739)
  popoverFit: 'readonly', popoverRoom: 'readonly', POPOVER_GAP: 'readonly',
  // topbar-fit.js (issue #1460)
  topbarKeep: 'readonly', topbarRowWidth: 'readonly', TOPBAR_FIT_SLACK: 'readonly',
  // report-link.js
  feedReportUrl: 'readonly', setContactAvailable: 'readonly',
  // The round chat (#1781): js/round-chat.js and js/views-round-chat.js.
  CHAT_MESSAGE_MAX: 'readonly', CHAT_PAGE_SIZE: 'readonly', normalizeChatText: 'readonly',
  chatSegments: 'readonly', chatUnread: 'readonly',
  chatAvailable: 'readonly', renderChatTab: 'readonly', renderSessionComments: 'readonly', mountChatThread: 'readonly',
  mountPushBell: 'readonly', buildPushToggle: 'readonly',
  // push-client.js (#1785) — web push on this device, and the per-thread mutes.
  pushSupported: 'readonly', pushNeedsInstall: 'readonly', loadPushState: 'readonly',
  resetPushState: 'readonly', pushKeyBytes: 'readonly', currentPushSubscription: 'readonly',
  enablePush: 'readonly', disablePush: 'readonly', pushOffered: 'readonly',
  syncPushSubscription: 'readonly', isPushMuted: 'readonly', setPushMuted: 'readonly',
  sessionCommentBadge: 'readonly', loadSessionCommentBadges: 'readonly', hubChatDot: 'readonly', renderChatUnreadItem: 'readonly', renderMessagesBand: 'readonly', showDirectThread: 'readonly', hubSections: 'readonly',
  // views-friends.js (#1092)
  renderPersonCard: 'readonly', renderPersonTile: 'readonly', personTileLine: 'readonly',
  renderAddTile: 'readonly', renderBand: 'readonly',
  // views-friends.js (#1094 — the cover wash)
  lastEventOf: 'readonly',
  // views-friends.js (#1093 — the avatar band)
  REPORT_SUBJECT_MAX: 'readonly', REPORT_USERNAME_MAX: 'readonly',
  // install-prompt.js (issue #616)
  INSTALL_DISMISSED_KEY: 'readonly', isIosDevice: 'readonly', installStateFrom: 'readonly',
  installEnv: 'readonly', installState: 'readonly', runInstallPrompt: 'readonly',
  installOfferDismissed: 'readonly', dismissInstallOffer: 'readonly', hideOnInstalled: 'readonly',
  fetchRound: 'readonly', invalidateRoundCache: 'readonly',
  fetchActivities: 'readonly', fetchRoundList: 'readonly', fetchRoundFresh: 'readonly',
  swrStore: 'readonly', swrRenderToken: 'writable', uiBusy: 'readonly',
  // swr.js
  createSwrStore: 'readonly',
  // focus-trap.js
  trapFocus: 'readonly', focusables: 'readonly', focusInto: 'readonly', FOCUSABLE: 'readonly',
  // page-lock.js
  lockPage: 'readonly', unlockPage: 'readonly',
  guardDragDismiss: 'readonly', DRAG_SLOP: 'readonly',
  visibleBand: 'readonly', followVisualViewport: 'readonly',
  // session-path.js
  sessionSetupPath: 'readonly', sessionStepPath: 'readonly',
  sessionFinalePath: 'readonly', parseSessionPath: 'readonly',
  // nav-link.js (issue #330)
  isPlainClick: 'readonly', navLink: 'readonly',
  applyStaticTexts: 'readonly', setupLangPicker: 'readonly', initFooter: 'readonly',
  gamesSort: 'writable',
  regalFilters: 'writable', regalFiltersRid: 'writable',
  chronikFilter: 'writable', chronikFilterRid: 'writable', CHRONIK_FILTERS: 'readonly',
  TAG_STATES: 'readonly', cycleTagState: 'readonly',
  paintTagChip: 'readonly', matchesTagFilter: 'readonly',
  renderTagBulkToggle: 'readonly',
  renderTagModeToggle: 'readonly', includedTagCount: 'readonly',
  tagIconPicker: 'readonly',
  randomOrderCache: 'readonly', randomOrderedGames: 'readonly',
  gameStatsForSession: 'readonly', gameStats: 'readonly',
  rawGameStats: 'readonly', shelveStats: 'readonly', roundScoreIndex: 'readonly',
  gameRaters: 'readonly',
  retireRecommendations: 'readonly', minimizedRecs: 'readonly',
  STANDARD_ACCENT: 'readonly',
  paintDesign: 'readonly', setThemeColor: 'readonly', avgColor: 'readonly',
  setScheme: 'readonly', isDarkScheme: 'readonly',
  scoreColor: 'readonly', displayScore: 'readonly',
  // #1191: the RUNG of a design's discrete score ramp, the siblings of the two
  // colour functions above — rampStop takes a rating, scoreStop a score.
  rampStop: 'readonly', scoreStop: 'readonly',
  scoreReason: 'readonly',
  // score-info.js (issue #893)
  infoButton: 'readonly', wireInfoButtons: 'readonly', openInfoSheet: 'readonly', INFO_SHEETS: 'readonly',
  MEMBER_COLORS: 'readonly', TAG_NAME_MAX: 'readonly', CSV_FORMULA_LEAD: 'readonly', memberColor: 'readonly', memberHex: 'readonly',
  memberIsActive: 'readonly', activeMembers: 'readonly',
  memberTone: 'readonly', initials: 'readonly',
  personColor: 'readonly', personNameInk: 'readonly', designPersonTone: 'readonly',
  renderSeatPicker: 'readonly', createGuestList: 'readonly', openGuestSheet: 'readonly', guestGameNote: 'readonly', guestGameOffers: 'readonly', releaseGuestGame: 'readonly', renderTeamPicker: 'readonly', renderStartPlayer: 'readonly', startPlayerReducedMotion: 'readonly', START_PLAYER_MIN_UNITS: 'readonly', canDrawStartPlayer: 'readonly', pickStartPlayer: 'readonly', startPlayerWhirl: 'readonly', whirlDelays: 'readonly', draftSession: 'readonly',
  renderSetupAddons: 'readonly',
  hasGameInfo: 'readonly', gameInfoButton: 'readonly', openGameInfoSheet: 'readonly',
  gameGlanceFacts: 'readonly', gameInfoRest: 'readonly', playtimeText: 'readonly',
  playtimeRangeText: 'readonly',
  wantsGameInfo: 'readonly', mergeGameInfo: 'readonly',
  foldGameInfoList: 'readonly', refreshShelfGameInfo: 'readonly',
  // username-policy.js
  USERNAME_MIN: 'readonly', USERNAME_MAX: 'readonly', USERNAME_RE: 'readonly',
  isValidUsername: 'readonly',
  RESERVED_USERNAMES: 'readonly', RESERVED_FRAGMENTS: 'readonly',
  normalizeUsername: 'readonly', isReservedUsername: 'readonly',
  // passkey.js (issue #418)
  b64urlToBytes: 'readonly', bytesToB64url: 'readonly',
  toCreateOptions: 'readonly', toRequestOptions: 'readonly',
  registrationToJson: 'readonly', assertionToJson: 'readonly',
  passkeysSupported: 'readonly', isPasskeyCancel: 'readonly',
  createPasskey: 'readonly', getPasskey: 'readonly',
  // ...and the view-side halves (account.js, views-account.js). Used only
  // within their own files today, so lint would not flag their absence — they
  // are listed because every sibling helper in those files is, and the list is
  // what turns a future cross-file typo into an error rather than a silent
  // runtime failure (.claude/rules/eslint-frontend-shared-scope.md).
  wirePasskeyLogin: 'readonly', buildPasskeySection: 'readonly', renderPasskeyRow: 'readonly',
  // views-account.js / views-auth.js (#1076)
  buildEmailForm: 'readonly', renderEmailChangeLanding: 'readonly',
  // round-roles.js (issue #137) — also required by lib/round-access.js and the
  // rounds/members/invitations routes
  ROUND_ROLES: 'readonly', ROLE_RANK: 'readonly', LEGACY_GRANT_ROLE: 'readonly',
  CAPABILITY_ROLE: 'readonly', DEFAULT_CAPABILITY_ROLE: 'readonly',
  normalizeRole: 'readonly', capabilityRole: 'readonly', can: 'readonly',
  roundCan: 'readonly',
  // game-loan.js (#1775) — also required by lib/draw.js and lib/routes/games.js
  LOAN_TO_MAX: 'readonly', LOAN_LONG_DAYS: 'readonly', isLoanDay: 'readonly', isLentOut: 'readonly', fitsLoanFilter: 'readonly',
  loanBorrowerName: 'readonly', loanDayIndex: 'readonly', loanToday: 'readonly', longLoans: 'readonly',
  // draw-pool.js (issues #634, #653) — also required by lib/draw.js
  isActiveGame: 'readonly', isBroughtGame: 'readonly', fitsPlayerCount: 'readonly', fitsPlayerCountFrom: 'readonly', matchesPlayerFilter: 'readonly',
  PLAYER_FILTER_CHOICES: 'readonly', PLAYER_FILTER_TOP: 'readonly', requiredExpansions: 'readonly',
  expansionAddedCounts: 'readonly',
  ownedByParty: 'readonly', shelfParty: 'readonly', fitsRecommendedCount: 'readonly',
  // provider-info-fields.js (shared with lib/, #717/#724; client since the 2026-09-08 audit)
  PROVIDER_INFO_FIELDS: 'readonly', CHIPPED_PROVIDER_INFO_FIELDS: 'readonly',
  UNCHIPPED_PROVIDER_INFO_FIELDS: 'readonly', hasProviderField: 'readonly', assignProviderInfo: 'readonly',
  BGG_UNCREDITED: 'readonly', creditedDesigners: 'readonly',
  // bgg-links.js (shared with lib/, #1638)
  BGG_LINK_TYPES: 'readonly', BGG_LINK_NAMES_MAX: 'readonly', BGG_LINK_NAME_MAX: 'readonly',
  isBggLinkType: 'readonly', bggLinkUrl: 'readonly', bggLinkedNames: 'readonly',
  resolveBggLinks: 'readonly', bggLinkCache: 'readonly',
  // game-info.js / views-shelf-profile.js (#1638)
  linkGameInfoNames: 'readonly', linkShelfTopNames: 'readonly',
  EXPANSION_TITLE_MAX: 'readonly',
  expansionBaseCandidates: 'readonly', expansionAcquirePlan: 'readonly', acquirableBases: 'readonly',
  expansionParentTitles: 'readonly',
  // draw-pool.js's metadata filters (issue #725) — also required by lib/draw.js
  // and lib/routes/sessions.js
  fitsMetadataFilters: 'readonly', metadataFilterOptions: 'readonly',
  gamePlaytime: 'readonly', PLAYTIME_OVERRIDE_MAX: 'readonly',
  hasMetadataFilterOptions: 'readonly', normalizeMetadataFilters: 'readonly',
  countMetadataFilters: 'readonly', isFiniteNum: 'readonly',
  PLAYTIME_CHOICES: 'readonly', AGE_CHOICES: 'readonly', WEIGHT_CHOICES: 'readonly',
  // filter-panel.js (issues #725, #827, #844)
  renderMetadataFilter: 'readonly', renderFilterPanel: 'readonly',
  clearMetadataFilters: 'readonly', activeFilterChips: 'readonly',
  tagFilterChips: 'readonly', ownerFilterChips: 'readonly',
  // vote-score.js (issue #893) — also required by lib/recommend.js
  TILE_VALUE: 'readonly', SCORE_MIN: 'readonly',
  tileValue: 'readonly', scoreRatings: 'readonly', scoreWeightedRatings: 'readonly', scoreTally: 'readonly',
  SHRINK_M: 'readonly', PRIOR_DEFAULT: 'readonly',
  PRIOR_EVENINGS: 'readonly', PICK_VALUE: 'readonly',
  shrinkScore: 'readonly', eveningEvidence: 'readonly',
  shelfScore: 'readonly', playCounts: 'readonly',
  playValue: 'readonly', playEvidence: 'readonly', // #1838
  // session-ratings.js (issue #1838): votes and „Wie war's?" verdicts as one stream
  RATING_KINDS: 'readonly', personRatings: 'readonly', sessionRatings: 'readonly',
  verdictOf: 'readonly', hasAnyRating: 'readonly',
  // rating-faces.js (issues #890, #909) — frontend only, by design; it also
  // holds the vote scale's own bounds since #909 folded vote-scale.js away
  MOODS: 'readonly', ratingFace: 'readonly', ratingRung: 'readonly',
  RATING_MIN: 'readonly', RATING_MAX: 'readonly',
  // vote-advance.js (issue #1168): the beat between a rating tap and the next card
  VOTE_ADVANCE_MS: 'readonly', VOTE_ADVANCE_REDUCED_MS: 'readonly',
  VOTE_TAP_GUARD_MS: 'readonly',
  voteAdvanceMs: 'readonly', createVoteAdvance: 'readonly',
  // vote-sync.js (issue #1891): per-tap vote saving, one request in flight
  createVoteSync: 'readonly', unratedGames: 'readonly',
  // session-people.js (issue #458)
  MAX_SESSION_GUESTS: 'readonly', GUEST_NAME_MAX: 'readonly', MIN_TEAM_SIZE: 'readonly',
  MAX_GUEST_GAMES: 'readonly', broughtGames: 'readonly',
  sessionPeople: 'readonly', personLabel: 'readonly',
  sessionRaters: 'readonly', // #1538
  sessionPartyGroups: 'readonly',
  // Pre-existing omissions from the same file, folded in while adding the line
  // above: both are top-level names in the shared scope and neither was listed.
  resolveTeamMembers: 'readonly', sessionPartyCount: 'readonly', isContestSession: 'readonly',
  sessionSeatCount: 'readonly', teamSharesSeat: 'readonly',
  // bulk-tidy.js (issue #832)
  selectionTouchesHistory: 'readonly',
  setupArchiveSelection: 'readonly',
  // session-outcome.js (issue #796) — also required by lib/routes/sessions.js
  sessionChildIds: 'readonly', sessionOutcome: 'readonly', isSplitParent: 'readonly',
  sessionHasVotes: 'readonly', sessionEnding: 'readonly', ENDINGS: 'readonly',
  ENDING_LABELS: 'readonly', endingText: 'readonly',
  // table-split.js (issue #796) — also required by lib/draw.js and lib/session-split.js
  DEFAULT_MIN_TABLE_SEATS: 'readonly', MIN_TABLE_SEATS_LOWEST: 'readonly',
  MIN_TABLE_SEATS_HIGHEST: 'readonly', minTableSeatsOf: 'readonly',
  VIOLATION_MAX: 'readonly', NEUTRAL_RATING: 'readonly',
  MAX_TABLE_PROPOSALS: 'readonly', seatRating: 'readonly', tableFeedback: 'readonly',
  admittedTableSizes: 'readonly', fitsSomeTable: 'readonly',
  feasibleTableCounts: 'readonly', scoreSplit: 'readonly', compareSplits: 'readonly',
  proposeTableSplits: 'readonly',
  // …and its search internals. Nothing outside that file uses them, but they are
  // top-level names in the one shared global scope all the same, so they are
  // listed for the reason the rule gives: an unlisted name makes a cross-file typo
  // silent rather than a `no-undef`. They carry a `split`/`table` prefix for the
  // same reason `isFiniteNum` is not called `isNumber` — `no-redeclare` is off
  // here, so a second file declaring `improve` or `seedFrom` would take over for
  // everyone with load order deciding (.claude/rules/eslint-frontend-shared-scope.md).
  splitSeedFrom: 'readonly', mulberry32: 'readonly', shuffleSeeded: 'readonly',
  chooseTableSizes: 'readonly', seedTableAssignment: 'readonly',
  trySplitMove: 'readonly', trySplitSwap: 'readonly', trySplitGameSwap: 'readonly',
  improveSplit: 'readonly', bestSplitForCount: 'readonly', restartBudget: 'readonly',
  // session-log.js
  SESSION_EVENTS: 'readonly', SESSION_LOG_MAX: 'readonly', sessionLogLines: 'readonly',
  partyName: 'readonly', teamsForPeople: 'readonly',
  // news.js (issue #741)
  NEWS: 'readonly', newsRevision: 'readonly', newsText: 'readonly',
  SIMPLE_MODE_GROUPS: 'readonly', SIMPLE_MODE_FEATURES: 'readonly', normalizeSimpleMode: 'readonly',
  simpleModeHides: 'readonly', simpleModeParentState: 'readonly', simpleModeToggleAll: 'readonly',
  simpleModeToggle: 'readonly', simpleHidden: 'readonly',
  // avatar-policy.js + member-avatar.js (issue #841)
  AVATAR_MAX_BYTES: 'readonly', AVATAR_SIZE: 'readonly', AVATAR_EXT: 'readonly',
  AVATAR_ACCEPT: 'readonly', AVATAR_MAX_PIXELS: 'readonly',
  avatarFace: 'readonly', primeAvatars: 'readonly', rememberAvatar: 'readonly',
  ownerPresetFor: 'readonly', ownerNames: 'readonly', renderOwnerChips: 'readonly', boxBringers: 'readonly',
  ownerFilterMembers: 'readonly', matchesOwnerFilter: 'readonly',
  renderPlayerFilter: 'readonly', playerFilterChips: 'readonly',
  ownerChip: 'readonly', renderOwnerFilter: 'readonly',
  knownAvatar: 'readonly', installAvatarFallback: 'readonly', resetAvatarCache: 'readonly',
  // cover-policy.js (issue #867)
  COVER_MAX_BYTES: 'readonly', COVER_MAX_MB: 'readonly', COVER_MAX_DIM: 'readonly',
  COVER_EXT: 'readonly', COVER_MAX_PIXELS: 'readonly',
  // photo-policy.js + session-photo-view.js (issue #1774)
  PHOTO_MAX_BYTES: 'readonly', PHOTO_MAX_MB: 'readonly',
  renderSessionPhoto: 'readonly', sessionPhotoErrorKey: 'readonly',
  sessionTeams: 'readonly', sessionParties: 'readonly',
  TEAM_TOKEN_MEMBER: 'readonly', TEAM_TOKEN_GUEST: 'readonly',
  activePopover: 'writable', closePopover: 'readonly', openPopover: 'readonly',
  repositionPopover: 'readonly',
  // the „…" menu's one builder and its order (issue #1195)
  MENU_KINDS: 'readonly', fillMenu: 'readonly', menuItemButtons: 'readonly', sortMenuItems: 'readonly', menuRank: 'readonly',
  splitConfirmQuestion: 'readonly',
  readClipboardImage: 'readonly', shuffled: 'readonly', iconText: 'readonly',
  createCoverLoader: 'readonly',
  makeGameLink: 'readonly', makeMemberLink: 'readonly',
  GAME_ICON: 'readonly', playersText: 'readonly',
  // account.js (issue #138): onboarding + token wiring, shared with core.js api()
  accountsMode: 'writable', accountUser: 'writable',
  SA_ACCESS: 'readonly', SA_REFRESH: 'readonly', saStore: 'readonly',
  SA_DEMO: 'readonly', demoMarkerFollowsRotation: 'readonly',
  HANDLER_401: 'readonly',
  // memoized /api/config, gating the two links to the legal pages (issue #520)
  accountCfg: 'writable', withAppConfig: 'readonly',
  getAccessToken: 'readonly', getRefreshToken: 'readonly',
  setTokens: 'readonly', clearTokens: 'readonly',
  getDemoToken: 'readonly', setDemoToken: 'readonly', clearDemoToken: 'readonly',
  accountsActive: 'readonly', isLoggedIn: 'readonly', authFetch: 'readonly',
  currentUserId: 'readonly', currentUsername: 'readonly',
  isDemoAccount: 'readonly', bgStatsEnabled: 'readonly', setCachedPref: 'readonly',
  startDemo: 'readonly', setupDemoBanner: 'readonly', leaveDemoForRegister: 'readonly', leaveDemoForLogin: 'readonly',
  setupTermsBanner: 'readonly',
  enterDemo: 'readonly', resumeDemo: 'readonly', endDemo: 'readonly',
  authErrorKey: 'readonly',
  probeMe: 'readonly', refreshAccessToken: 'readonly', recoverExpiredSession: 'readonly', onSessionLost: 'readonly',
  logout: 'readonly', linkToken: 'readonly', bootApp: 'readonly',
  initAccounts: 'readonly', enterApp: 'readonly', authScreen: 'readonly',
  openAuth: 'readonly', setAuthDocTitle: 'readonly', authError: 'readonly', setError: 'readonly',
  // routed auth screens (issue #501)
  isAuthRoute: 'readonly', isVoteLinkRoute: 'readonly', isPublicStatsRoute: 'readonly',
  pendingPath: 'writable', authScreensAvailable: 'readonly',
  showLogin: 'readonly', showRegister: 'readonly', showForgot: 'readonly',
  // Cross-file since #969 split account.js: the boot gate calls it, views-auth.js
  // defines it.
  showRateLimited: 'readonly',
  showAuthDone: 'readonly', buildResend: 'readonly', renderVerifyLanding: 'readonly',
  renderResetLanding: 'readonly', setupAccountUi: 'readonly',
  accountApi: 'readonly', setupInboxUi: 'readonly', renderAccountFace: 'readonly', accountBtnLabel: 'readonly', setInboxDot: 'readonly',
  refreshInboxBadge: 'readonly',
  // account.js — the „Was ist neu" dot (issue #741)
  hasUnseenNews: 'readonly', setNewsDot: 'readonly', markNewsSeen: 'readonly',
  // views-news.js (issue #741)
  showNews: 'readonly', renderNewsEntry: 'readonly',
  // views-stats.js (issue #564)
  showEntdecken: 'readonly', renderPublicStats: 'readonly', loadPublicStats: 'readonly',
  publicStatsHasContent: 'readonly', mountLandingStats: 'readonly',
  mountHomeStatsPanel: 'readonly', statsCard: 'readonly',
  renderEntdeckenCta: 'readonly',
  STATS_PODIUMS: 'readonly', STATS_COUNTERS: 'readonly', STATS_FAVOURITES: 'readonly', statsEntries: 'readonly', statsCardsHtml: 'readonly',
  // views-inbox.js (issue #207)
  showInbox: 'readonly', renderInboxItem: 'readonly',
  renderInvitationItem: 'readonly', renderGenericItem: 'readonly',
  unreadDot: 'readonly', afterRemove: 'readonly',
  // views-friends.js (issue #325)
  showFriends: 'readonly', renderHomeFriends: 'readonly',
  renderFriendRequestItem: 'readonly',
  friendAvatar: 'readonly', friendName: 'readonly',
  friendSendError: 'readonly', accountReportButton: 'readonly',
  // views-friends.js — the account's own colour (#1132)
  accountColor: 'readonly',
  // feed-view.js — the friend feed's two presentations (#325, #1132)
  feedText: 'readonly', renderFeedEvent: 'readonly',
  FEED_TILES_COLLAPSED: 'readonly', feedTileVerb: 'readonly', feedSubject: 'readonly',
  renderFeedTile: 'readonly', renderFeedTiles: 'readonly',
  // views-profile.js — the account profile (issue #558, rebuilt in #1132)
  showProfile: 'readonly', renderProfileCard: 'readonly', renderProfileState: 'readonly',
  profileMenuItems: 'readonly', profileGameTile: 'readonly',
  renderAccountRecapSection: 'readonly', ACCOUNT_RECAP_NEW_SHOWN: 'readonly',
  friendRowMain: 'readonly', wireFriendRowMain: 'readonly',
  // views-account.js (issue #482)
  showAccount: 'readonly', renderKontoFact: 'readonly',
  buildPasswordForm: 'readonly', setKontoError: 'readonly',
  // self-service account deletion (issue #419)
  buildDeleteSection: 'readonly', openDeleteSheet: 'readonly',
  // inbox-mail opt-outs (issue #618) + the BG Stats opt-in (issue #485), which
  // share one account-preference toggle row
  buildNotifyForm: 'readonly', buildPrefToggle: 'readonly', buildBgStatsForm: 'readonly', buildSimpleModeForm: 'readonly',
  simpleModePromptDue: 'readonly', simpleModePromptCard: 'readonly',
  // views-account-tisch.js (issue #1265): Konto as Der Tisch's dashboard
  renderKontoDashboard: 'readonly', buildKontoDuCard: 'readonly',
  kontoToggleValue: 'readonly', kontoRow: 'readonly', buildKontoBggCard: 'readonly',
  // views-account-index.js (issues #1376, #1582): Konto's index beside its sections
  composeKontoIndex: 'readonly', composeKontoCards: 'readonly',
  // views-account-forest.js (issue #1470): Konto as Forest's index card + section cards
  composeKontoForest: 'readonly',
  // …and the three views-account.js builders it is the first other file to call
  buildInstallSection: 'readonly', buildAvatarForm: 'readonly', buildProfileStatsForm: 'readonly',
  // support.js (issue #173)
  showSupport: 'readonly', initSupport: 'readonly', setupSupportUi: 'readonly',
  // confirm-dialog.js (issue #939): the themed replacement for window.confirm
  confirmDialog: 'readonly',
  // core.js (issue #1090): the top bar's „Anmelden" link
  showLoginLink: 'readonly',
  // landing-moments.js (issue #1091): the hero stage that plays the app's loop
  renderLandingMoments: 'readonly', stopLandingMoments: 'readonly',
  wireLandingMomentsReplay: 'readonly', lmReducedMotion: 'readonly',
  lmScenePot: 'readonly', lmSceneVote: 'readonly', lmSceneResult: 'readonly',
  lmRow: 'readonly', lmGame: 'readonly', lmTimers: 'writable',
  LM_POT_TITLES: 'readonly', LM_RANK: 'readonly', LM_SEATS: 'readonly',
  LM_VOTER: 'readonly', LM_VOTE: 'readonly', LM_WINNERS: 'readonly',
  LM_PRESS: 'readonly', LM_RELEASE: 'readonly', LM_VOTE_AT: 'readonly',
  LM_RATE: 'readonly', LM_RESULT: 'readonly', LM_RACE: 'readonly',
  LM_LIFT: 'readonly', LM_UNROLL: 'readonly',
  // views-landing.js (issue #322): logged-out landing page
  showLanding: 'readonly', LANDING_FEATURES: 'readonly', LANDING_WALK: 'readonly',
  LANDING_SHOTS: 'readonly', landingShots: 'readonly', LANDING_REPO_URL: 'readonly',
  landingCfg: 'writable', landingRevealOperatorClaims: 'readonly',
  renderLandingOffer: 'readonly', wireLandingOffer: 'readonly',
  // ranking.js + lookup-cover.js + lookup-title.js + lookup-score.js +
  // cover.js + tag-icons.js (also CommonJS modules for tests — hence `module`)
  computePlaces: 'readonly', module: 'readonly',
  // podium.js (issue #836): the shared rank-per-column podium
  podiumColumns: 'readonly', podiumColHtml: 'readonly',
  // recap.js (issue #484). The internal helpers are listed too, like every
  // other helper module's: they share the one global scope whether or not
  // another file calls them, and no-redeclare is off — so an unlisted name is
  // a future silent collision rather than a private one.
  RECAP_MIN_RATINGS: 'readonly', roundRecap: 'readonly', recapMean: 'readonly',
  collectRatings: 'readonly', bestAndWorst: 'readonly', mostDivisive: 'readonly',
  memberFavourites: 'readonly', retiredIds: 'readonly', isNameableGame: 'readonly',
  // vote-boost.js (#1830): the rating-based boost for the vote and the draw
  BOOST_STEP: 'readonly', BOOST_RESET_FROM: 'readonly', VOTE_WEIGHT_BASE: 'readonly', voteBoostDeps: 'readonly',
  boostAfter: 'readonly', memberBoosts: 'readonly', favouritesByMember: 'readonly',
  sessionVoteWeights: 'readonly', boostedSeatIds: 'readonly',
  // period-recap.js + recap-card.js (issue #800) — internal helpers listed for
  // the same reason.
  periodKeyOf: 'readonly', dayIndexOf: 'readonly', monthsBetween: 'readonly',
  inPeriod: 'readonly', playedSessions: 'readonly',
  SHELF_EVENTS: 'readonly', shelfEvents: 'readonly', periodsOf: 'readonly',
  playTally: 'readonly', bestRated: 'readonly', periodRecap: 'readonly',
  // hub-insights.js (#923) — the Start tab's derivations
  SUGGEST_MIN_SHELF: 'readonly', SUGGEST_RECENT_DAYS: 'readonly',
  PULSE_MONTHS: 'readonly', PULSE_MIN_SESSIONS: 'readonly', CARE_ROW_MAX: 'readonly',
  gameSuggestions: 'readonly', quickPresets: 'readonly', roundPulse: 'readonly',
  careList: 'readonly', anniversary: 'readonly',
  // shelf-profile.js (#1173) — the Regal-Steckbrief's builder
  SHELF_PROFILE_MIN_GAMES: 'readonly', SHELF_PROFILE_FEW: 'readonly', SHELF_PROFILE_TOP: 'readonly',
  SHELF_SEAT_BANDS: 'readonly', SHELF_TIME_BANDS: 'readonly', shelfBandIsGap: 'readonly',
  SHELF_WEIGHT_BANDS: 'readonly', shelfNum: 'readonly', shelfList: 'readonly',
  shelfHasData: 'readonly', shelfSeatKnown: 'readonly', shelfSeatBands: 'readonly',
  shelfDimension: 'readonly', shelfTop: 'readonly', shelfProfile: 'readonly',
  shelfHeadline: 'readonly', shelfHeadlineRun: 'readonly', SHELF_HEADLINE_SHARE: 'readonly',
  // shelf-profile-card.js (#1173) — the Steckbrief's share image
  SHELF_CARD_W: 'readonly', SHELF_CARD_SCALE: 'readonly', SHELF_CARD_PAD: 'readonly',
  SHELF_CARD_HEAD_H: 'readonly', SHELF_CARD_ROW_H: 'readonly', SHELF_CARD_LIST_ROW_H: 'readonly',
  SHELF_CARD_GAP: 'readonly', SHELF_CARD_FOOT_H: 'readonly', SHELF_CARD_MAX_GAPS: 'readonly',
  shelfCardPalette: 'readonly', shelfCardFont: 'readonly', shelfDimH: 'readonly',
  SHELF_CARD_LISTS_PER_PANEL: 'readonly', shelfListPanels: 'readonly', shelfListPanelH: 'readonly',
  shelfListsH: 'readonly', shelfGapsH: 'readonly', shelfCardHeight: 'readonly',
  shelfRect: 'readonly', drawShelfHead: 'readonly', drawShelfDim: 'readonly',
  drawShelfLists: 'readonly', drawShelfGaps: 'readonly', drawShelfFoot: 'readonly',
  drawShelfCard: 'readonly', shelfProfileCardBlob: 'readonly',
  // result-card.js (#1628) — the session result's share image under Klassisch
  RESULT_CARD_W: 'readonly', RESULT_CARD_SCALE: 'readonly', RESULT_CARD_PAD: 'readonly',
  RESULT_CARD_GAP: 'readonly', RESULT_CARD_ROW_H: 'readonly', RESULT_CARD_FOOT_H: 'readonly',
  RESULT_CARD_LINE_H: 'readonly', RESULT_CARD_MAX_ROWS: 'readonly', RESULT_CARD_MAX_LINES: 'readonly',
  resultCardBringers: 'readonly', resultCardSentence: 'readonly', resultCardSpec: 'readonly',
  drawShareDist: 'readonly', drawSharePoints: 'readonly', shareCardContent: 'readonly', shareCardTables: 'readonly',
  resultCardWrap: 'readonly', resultPlayedH: 'readonly', resultRowsH: 'readonly',
  resultCardHeight: 'readonly', resultPill: 'readonly', drawResultPlayed: 'readonly',
  drawResultRows: 'readonly', drawResultCard: 'readonly', resultCardBlob: 'readonly',
  YOUNG_ROUND_SERIES_FROM: 'readonly', YOUNG_ROUND_PODIUM_FROM: 'readonly',
  youngRoundPlayed: 'readonly',
  RECAP_CARD_W: 'readonly', RECAP_CARD_PAD: 'readonly', RECAP_CARD_GAP: 'readonly',
  RECAP_CARD_TILE_H: 'readonly', RECAP_CARD_ROW_H: 'readonly', RECAP_CARD_SHELF_H: 'readonly',
  recapToken: 'readonly', recapPalette: 'readonly', recapFit: 'readonly',
  recapFont: 'readonly', recapPanel: 'readonly', recapCardBlocks: 'readonly',
  recapCardHeight: 'readonly', drawRecapCard: 'readonly', recapCardBlob: 'readonly',
  recapShelfEntries: 'readonly',
  // account-recap.js (#1147) — „Dein Rückblick" on the own profile
  accountPeriodsOf: 'readonly', accountRecap: 'readonly',
  accountRecapGame: 'readonly', accountRecapByTitle: 'readonly',
  // session-share.js (issue #526) — internal helpers listed for the same reason.
  sessionShareText: 'readonly', shareRatingLines: 'readonly', shareHeadline: 'readonly',
  shareStage: 'readonly', shareDistLine: 'readonly', sharePointLines: 'readonly', sharePointsFit: 'readonly',
  shareTableResult: 'readonly',
  SHARE_MEDALS: 'readonly', SHARE_TROPHY: 'readonly', SHARE_ENDING_TITLES: 'readonly',
  // bgstats.js (issue #485) — internal helpers listed for the same reason.
  BGSTATS_SOURCE: 'readonly', BGSTATS_CREATE_PLAY: 'readonly', BGSTATS_URL_MAX: 'readonly',
  bgStatsPlayDate: 'readonly', bgStatsGuestId: 'readonly', bgStatsAutomaId: 'readonly', bgStatsNameId: 'readonly', bgStatsTeamLabel: 'readonly',
  bgStatsBggId: 'readonly', bgStatsPlay: 'readonly', bgStatsPlayUrl: 'readonly',
  scoreHit: 'readonly', foldTitle: 'readonly', existingTitleState: 'readonly',
  rankLookupHits: 'readonly', hitShelfState: 'readonly',
  gameHue: 'readonly', coverPlaceholder: 'readonly',
  // empty-state.js (issue #869)
  emptyState: 'readonly', emptyStateAction: 'readonly',
  coverUrl: 'readonly', COVER_THUMB: 'readonly', COVER_CARD: 'readonly',
  COVER_HERO: 'readonly', COVER_RESIZERS: 'readonly', COVER_UNSAFE_RE: 'readonly',
  isThumbCover: 'readonly',
  providerMatchCover: 'readonly', pickedTitle: 'readonly',
  // lookup-nav.js (issue #542)
  nextLookupIndex: 'readonly', lookupOptionIndex: 'readonly',
  // bgg-covers.js + cover-picker.js (issue #519)
  BGG_LANGUAGES: 'readonly', bggCoverLanguage: 'readonly', coverRank: 'readonly',
  sortEditionCovers: 'readonly', coverCaption: 'readonly',
  editionFromCover: 'readonly', editionLabel: 'readonly', editionFields: 'readonly',
  editionCoverPicker: 'readonly',
  TAG_ICONS: 'readonly', tagIconClass: 'readonly',
  // views-home.js
  showHome: 'readonly', showNewRound: 'readonly', tischLobbyAlt: 'readonly',
  // views-round.js (hub + Start tab) and its siblings loaded right after it:
  // views-regal.js, views-chronik.js, views-pokale.js, views-archive.js,
  // views-round-detail.js, views-round-settings.js, views-round-actions.js,
  // views-round-lookup.js. They
  // share one global scope, so all their top-level names are listed together.
  showRoundSettings: 'readonly', cardMeta: 'readonly',
  showRound: 'readonly', showRetired: 'readonly', showCompleted: 'readonly',
  showWishlist: 'readonly', showGuestGames: 'readonly', showRecommendations: 'readonly',
  recReasonText: 'readonly', recFacts: 'readonly', recEmptyKey: 'readonly',
  showArchive: 'readonly', ARCHIVES: 'readonly', acquireWishedExpansion: 'readonly',
  // round-marker.js (#1187): a round's colour marker, the one thing a round
  // still owns about its own look. Design-neutral by construction, so it is
  // listed with neither registry above.
  MARKER_COUNT: 'readonly', LEGACY_MARKER_INDEX: 'readonly', LEGACY_PAGE_DESIGN: 'readonly',
  legacyDesignId: 'readonly', markerIndexFromId: 'readonly',
  isMarkerIndex: 'readonly', resolveMarker: 'readonly',
  roundMarker: 'readonly', markerColors: 'readonly', applyMarker: 'readonly', markerStyle: 'readonly',
  // designs.js + design.js (#1184 — the per-USER design layer, distinct from the
  // per-ROUND registry above; the two coexist until the flip, #1202)
  DESIGN_REGISTRY: 'readonly', FACE_DESIGN: 'readonly', CLASSIC_DESIGN: 'readonly', designById: 'readonly',
  selectableDesigns: 'readonly', selectableDesignIds: 'readonly', isSelectableDesign: 'readonly',
  designMarkers: 'readonly', markerOf: 'readonly', markerInk: 'readonly', markerInkOf: 'readonly', DEFAULT_MARKER_INK: 'readonly',
  activeDesign: 'readonly', designIs: 'readonly', designViewsReady: 'readonly', designScheme: 'readonly', loadDesignStylesheet: 'readonly',
  applyDesign: 'readonly', requestedDesign: 'readonly', initDesign: 'readonly',
  DESIGN_CHOOSER_REVISION: 'readonly', applyAccountDesign: 'readonly', storeDesign: 'readonly',
  // #1199 — a design's brand marks and the manifest URL that carries them.
  designMarks: 'readonly', manifestHref: 'readonly',
  // card-glyphs.js + recap-card-tisch.js (#1199) — Der Tisch's share card.
  CARD_GLYPHS: 'readonly', CARD_GLYPH_BOX: 'readonly', CARD_FACES: 'readonly',
  tischCardBlob: 'readonly', designCard: 'readonly', shareResultCard: 'readonly',
  recapColor: 'readonly', recapMarker: 'readonly',
  // …and the four the Regal-Steckbrief's card (#1173) paints Der Tisch with.
  tischPalette: 'readonly', tischCardFelts: 'readonly', tischFont: 'readonly', tischBadge: 'readonly',
  // recap-card-ocean.js (#1220) — Ocean's share card in three formats; the
  // two helpers tischWrap/tischBadge it reuses are recap-card-tisch.js's.
  oceanCardBlob: 'readonly', oceanShareKind: 'readonly', tischWrap: 'readonly',
  // recap-card-bruecke.js (#1247) — Die Brücke's period card; period-recap.js's
  // periodMonths feeds its bars from both share models.
  brueckeCardBlob: 'readonly', periodMonths: 'readonly',
  // recap-card-programmheft.js (#1381) and the two counts it shares with the
  // Pokale (session-tally.js).
  programmheftCardBlob: 'readonly', programmheftEdition: 'readonly', tischRuns: 'readonly',
  winStreak: 'readonly', sessionNumber: 'readonly', sessionWinNumber: 'readonly', sessionPlayNumber: 'readonly',
  // recap-card-forest.js (#1475) — Forest's card; it tracks its kicker with the
  // Programmheft’s letter-by-letter helper and draws its glyphs with Der Tisch’s.
  forestCardBlob: 'readonly', forestCardEdition: 'readonly', programmheftTracked: 'readonly', tischGlyph: 'readonly',
  offeredDesigns: 'readonly', designTile: 'readonly', renderDesignPicker: 'readonly',
  maybeShowDesignChooser: 'readonly', showDesignChooser: 'readonly',
  buildDesignSection: 'readonly', saveAccountDesign: 'readonly',
  // design-menu.js (#1429) — the top-bar design button, wired by main.js.
  setupDesignMenu: 'readonly',
  // topbar-overflow.js (#1460) — the top bar's „…" menu, wired by main.js.
  setupTopbarOverflow: 'readonly', fitTopbar: 'readonly',
  showGameDetail: 'readonly',
  // game-editors.js (#968 — the five field editors, split out of
  // views-round-detail.js; each takes an explicit context)
  openPlayersPopover: 'readonly', openOwnersPopover: 'readonly',
  openTagsPopover: 'readonly', openImagePopover: 'readonly',
  openLoanEditor: 'readonly', returnLoan: 'readonly', loanChipText: 'readonly',
  openExpansionEditor: 'readonly', saveExpansions: 'readonly', showAddGame: 'readonly',
  editorRowButton: 'readonly', editorActions: 'readonly',
  setExpansionsCap: 'readonly',
  // game-editor-playtime.js (#1627) — the playing-time editor
  openPlaytimePopover: 'readonly', playtimeOverrideFrom: 'readonly',
  // purchase-price.js (#1773, pure, shared with the route) and
  // game-editor-price.js (its chip, editor and the wish-acquire offer)
  PURCHASE_PRICE_CURRENCIES: 'readonly', PURCHASE_PRICE_MAX_CENTS: 'readonly', BEST_BUY_MIN_PLAYS: 'readonly',
  isValidPurchasePrice: 'readonly', parsePurchaseAmount: 'readonly', costPerPlay: 'readonly', bestBuy: 'readonly',
  fmtPurchaseCents: 'readonly', purchasePriceChipText: 'readonly', defaultPurchaseCurrency: 'readonly',
  openPurchasePricePopover: 'readonly', askAcquireWithPrice: 'readonly',
  // game-pitch.js (#1837, pure, shared with the route), game-editor-pitch.js
  // (its editor and the game page's line) and the vote cards' pitch line
  GAME_PITCH_MAX: 'readonly', gamePitchFrom: 'readonly',
  openPitchPopover: 'readonly', gamePitchLine: 'readonly', votePitchHtml: 'readonly',
  // game-twins.js (#1843) — "also change it in your other rounds"
  offerTwinEdit: 'readonly',
  // saved-filters.js (#1328) — the hub chips, the setup save control, the
  // Einstellungen list
  setSavedFilterLimits: 'readonly', savedFilterPrefill: 'readonly',
  renderSaveFilterAction: 'readonly', renderSavedFiltersSection: 'readonly',
  // draw-boost-setting.js (#1777, #1830) — the Einstellungen toggle and the boost hint
  renderDrawBoostSection: 'readonly', voteBoostNote: 'readonly',
  // measured-playtime-setting.js (#1876) — „Spieldauer aus euren Sessions"
  renderMeasuredPlaytimeSection: 'readonly',
  OFF_SHELF_LISTS: 'readonly', offShelfListOf: 'readonly',
  showTags: 'readonly', showTransferGames: 'readonly',
  // round-export.js (#1702) — the round settings' data export.
  downloadRoundExport: 'readonly', roundExportUnzip: 'readonly',
  // round-import-file.js + round-import-view.js (#1756) — the export's format
  // marker and the new-round screen's „Aus Export importieren".
  withRoundExportMarker: 'readonly', readRoundExport: 'readonly', roundExportSummary: 'readonly',
  ROUND_IMPORT_BYTES_MAX: 'readonly', pickRoundExportFile: 'readonly',
  showInvite: 'readonly', inviteError: 'readonly', insertFriendPicker: 'readonly',
  showBggImport: 'readonly', canImportBgg: 'readonly', bggImportError: 'readonly',
  buildBggForm: 'readonly',
  HUB_TABS: 'readonly', HUB_TAB_OF: 'readonly', hubTabOwning: 'readonly',
  // round-rail.js
  RAIL_OWN_ENTRY: 'readonly', RAIL_SETTINGS_SUB: 'readonly', railItem: 'readonly',
  buildRoundRail: 'readonly', railIsLean: 'readonly',
  renderHubTabs: 'readonly', renderSubScreenTabs: 'readonly', renderStartTab: 'readonly',
  // views-round-start.js (#923) — the Start tab and its card grid
  hubDeps: 'readonly', hubCard: 'readonly', hubSuggestCard: 'readonly',
  hubPresetChips: 'readonly', hubTodoRow: 'readonly', hubTodoRecs: 'readonly', hubChallengeRow: 'readonly', hubSettingsGear: 'readonly', hubRunningTickets: 'readonly', stageState: 'readonly', stageVoters: 'readonly', STAGE_VOTER_NAMES: 'readonly', stageOf: 'readonly', stageVoterText: 'readonly', hubStageSay: 'readonly', hubStageTable: 'readonly', STAGE_BACKS_SHOWN: 'readonly', STAGE_YOUNG_COVERS: 'readonly', hubLastTicket: 'readonly', hubPulseCard: 'readonly',
  hubAnniversaryCard: 'readonly',
  editableRoundName: 'readonly', saveRoundName: 'readonly',
  // #1269 — Der Tisch's young-round states (hub-cards.js, views-round-start.js)
  roundIsYoung: 'readonly', hubSentenceCard: 'readonly',
  hubEmptyTable: 'readonly',
  // hub-reflow.js (#1496) — moving a hub's cells between its phone and desktop arrangements
  reflowAt: 'readonly',
  // ocean-hub.js (#1211) — Ocean's lobby tiles and round hub composition
  oceanHubFrame: 'readonly', oceanShell: 'readonly', oceanHeroCompose: 'readonly',
  oceanRoundCard: 'readonly', oceanResumeNotice: 'readonly',
  // programmheft-hub.js (#1372) — the Programmheft's lobby tiles and round hub composition
  phHubFrame: 'readonly', phPresetsLabel: 'readonly', phHeroCompose: 'readonly', phLead: 'readonly',
  phRoundCard: 'readonly', phResumeNotice: 'readonly', phLobbyKicker: 'readonly',
  // #1377 — its empty and young states
  phLocked: 'readonly', phYoungSide: 'readonly',
  phFirstRun: 'readonly',
  // bruecke-hub.js (#1238) — Die Brücke's lobby notice and round hub composition
  brueckeHubFrame: 'readonly', brueckeMission: 'readonly', brueckeMissionEmpty: 'readonly', brueckeHeroCompose: 'readonly',
  brueckeStatus: 'readonly', brueckeResumeNotice: 'readonly', brueckeUpLink: 'readonly',
  // forest-hub.js (#1466) — Forest's lobby tiles, notice and round hub composition
  forestHubFrame: 'readonly', forestStump: 'readonly', forestPresetsLabel: 'readonly', forestMarkerLine: 'readonly',
  forestHeroCompose: 'readonly', forestLead: 'readonly', forestRoundCard: 'readonly', forestResumeNotice: 'readonly',
  // #1471 — its empty and young states
  forestYoung: 'readonly',
  forestFirstRun: 'readonly',
  // bruecke-shelf.js (#1239) — Die Brücke's Regal cards and Spielepass figures
  brueckeTitleLong: 'readonly', brueckeCard: 'readonly',
  // forest-shelf.js (#1467) — Forest's Regal cards, Spielepass figures and BGG badge
  forestNoCover: 'readonly', forestShelfCard: 'readonly', forestPassScore: 'readonly', forestShortDate: 'readonly',
  forestPassFacts: 'readonly', forestBggBadge: 'readonly',
  brueckePassStats: 'readonly', brueckePassDist: 'readonly',
  // #1280 — Der Tisch's young-round features (views-home.js, hub-cards.js, views-pokale.js)
  lobbyInviteSlip: 'readonly', lobbyNextStep: 'readonly',
  hubDemoInvite: 'readonly', pokaleYoungLead: 'readonly',
  // off-shelf.js (#1185) — the four off-shelf destinations, one definition
  offShelfEntries: 'readonly', offShelfSegments: 'readonly',
  // hub-previews.js (#1185) — the hub's three sub-page previews + „Weitere Listen"
  fitHubFill: 'readonly', hubFill: 'readonly', hubFillObserve: 'readonly', HUB_FILL_SLACK: 'readonly',
  HUB_FILL_SUGGESTIONS: 'readonly', hubSuggestRow: 'readonly',
  createRegalBulk: 'readonly', openBulkPicker: 'readonly',
  renderRegalTab: 'readonly', renderChronikTab: 'readonly', renderPokaleTab: 'readonly',
  pokaleMostPlayed: 'readonly', pokaleLatestSession: 'readonly', pokaleNewsItems: 'readonly', POKALE_RECORD_NEWS: 'readonly',
  pokaleBadgeHolder: 'readonly', renderPokaleNews: 'readonly', renderPokaleRoundPlaque: 'readonly', pokaleMemberPins: 'readonly',
  badgeName: 'readonly', openBadgeCollection: 'readonly', openChallengeOverview: 'readonly', badgeHolderRow: 'readonly',
  BADGE_ROW_PINS: 'readonly', BADGE_ROW_PINS_NARROW: 'readonly', BADGE_ROW_CUTS: 'readonly', badgeContext: 'readonly',
  CHRONIK_MILESTONES: 'readonly', chronikTier: 'readonly', isShelfChange: 'readonly',
  pokaleStatCard: 'readonly', pokaleGameCard: 'readonly', recapGames: 'readonly',
  roundStandings: 'readonly',
  gameCardHead: 'readonly', wireGameCardHead: 'readonly',
  regalRecapRow: 'readonly', // views-recap.js (#1855)
  // views-period-recap.js (#1345, split out of views-chronik.js) — the Chronik's
  // per-period recap section and the share delivery its card, the account recap
  // and the Regal-Steckbrief go out through
  renderPeriodRecapSection: 'readonly',
  canShareRecapImage: 'readonly', shareRecapCard: 'readonly', deliverShareImage: 'readonly',
  // views-shelf-profile.js (#1173) — the Regal-Steckbrief's card, screen and share
  shelfProfileDeps: 'readonly', SHELF_DIM_TITLES: 'readonly', shelfSeatName: 'readonly',
  shelfBandLabel: 'readonly', shelfGapText: 'readonly', shelfDims: 'readonly',
  shelfBars: 'readonly', shelfGapList: 'readonly', chronikPulseLine: 'readonly', regalProfileLine: 'readonly', shelfHeadlineClause: 'readonly', shelfHeadlineText: 'readonly',
  SHELF_TIME_MAX: 'readonly', SHELF_TIME_ORDER: 'readonly', shelfPanel: 'readonly',
  shelfTopPanel: 'readonly', shelfShareModel: 'readonly', shareShelfProfile: 'readonly',
  showShelfProfile: 'readonly',
  activeSheet: 'writable', closeSheet: 'readonly', openSheet: 'readonly',
  handleSheetPop: 'readonly',
  openEditor: 'readonly', formSheetDesign: 'readonly', usesEditorSheet: 'readonly', EDITOR_SHEET_BELOW: 'readonly',
  renderPriceSection: 'readonly', renderPriceNoOffers: 'readonly', priceAge: 'readonly',
  startDirectSession: 'readonly',
  showDirectPlayPicker: 'readonly',
  // A session's day when it is not today (#1616): played-on.js (pure, shared
  // with the server) and session-date.js (the field and the two sheets).
  PLAYED_ON_MIN: 'readonly', localDayKey: 'readonly', isPastDay: 'readonly', playedOnInstant: 'readonly',
  // …and its optional time (#1629): the field's second input, the date-only
  // marker every session date reads through, and its formatter (i18n.js).
  localTimeKey: 'readonly', isFuturePlayedOn: 'readonly', isDateOnlySession: 'readonly',
  fmtSessionWhen: 'readonly',
  playedOnField: 'readonly', readPlayedOn: 'readonly', showSessionDateSheet: 'readonly',
  // The two session orders (#1616, #1622): session-order.js, shared with the repo.
  sortSessionsByDate: 'readonly', newestSessionsFirst: 'readonly',
  // A finished session's points (#1630): point-records.js (pure, shared with the
  // route) and session-points.js (the sheet and the result's block).
  POINTS_MIN: 'readonly', POINTS_MAX: 'readonly', isValidPoints: 'readonly', AUTOMA_NAME_MAX: 'readonly', parseAutoma: 'readonly', pointsBeat: 'readonly',
  gamePointRecords: 'readonly', sessionPointLines: 'readonly', memberPointRecords: 'readonly',
  // game-records.js (#1788) — the Spielwirbel-Rekord's mark on the result screen.
  swRecordMark: 'readonly', swLineMark: 'readonly',
  // Scoring categories (#1780): point-records.js too.
  SCORE_CATEGORY_MAX: 'readonly', SCORE_CATEGORY_NAME_MAX: 'readonly', scoreCategoryList: 'readonly', activeScoreCategories: 'readonly',
  mergeScoreCategories: 'readonly', parseScoreParts: 'readonly', consistentScoreParts: 'readonly', seatScoreParts: 'readonly',
  gameCategoryRecords: 'readonly', memberCategoryBests: 'readonly',
  // A session's playing time (#1770): session-duration.js (pure, shared with the
  // route and both repo backends).
  DURATION_MIN: 'readonly', DURATION_MAX: 'readonly', DURATION_TIMER_FLOOR: 'readonly', DURATION_MEDIAN_MIN_SESSIONS: 'readonly',
  isValidDuration: 'readonly', elapsedMinutes: 'readonly', settlePlayDuration: 'readonly', roundGameDuration: 'readonly',
  roundDurations: 'readonly', roundSeatDurations: 'readonly', roundPlaytimeIndex: 'readonly',
  sessionsPlayTime: 'readonly', longestSession: 'readonly', fmtPlayHours: 'readonly',
  // session-playtime.js (#1770): the band's timer and record lines, the sheet.
  fmtPlayMinutes: 'readonly', syncPlayClock: 'readonly', playTimerNote: 'readonly', playDurationNote: 'readonly',
  parseDurationInput: 'readonly', durationField: 'readonly', durationInvalidToast: 'readonly', showSessionDurationSheet: 'readonly',
  // views-member-points.js (#1631)
  memberPointsPanel: 'readonly', profilePointsPanel: 'readonly', memberCategoryBestsBlock: 'readonly',
  parsePointsInput: 'readonly', showSessionPointsSheet: 'readonly', sessionPointsLabel: 'readonly',
  sessionSharePoints: 'readonly', playTopPointsText: 'readonly', renderGamePointRecord: 'readonly',
  sheetScoreCategories: 'readonly', buildPointsGrid: 'readonly', gridColumnSum: 'readonly', paintGridTotals: 'readonly', showScoreCategoriesEditor: 'readonly',
  // The play-history import (#1665): the pure half and its sheet.
  IMPORT_SOURCES: 'readonly', IMPORT_BATCH_MAX: 'readonly', IMPORT_KEY_MAX: 'readonly',
  importScore: 'readonly', importDayInRange: 'readonly', importDayKeyInRange: 'readonly', localStampToIso: 'readonly', parseBgStatsExport: 'readonly',
  normaliseBggPlays: 'readonly', parseMyludoPlays: 'readonly', MYLUDO_SELF_NAMES: 'readonly', myludoYes: 'readonly', suggestPeople: 'readonly', suggestGames: 'readonly',
  duplicateState: 'readonly', playMemberIds: 'readonly', playPassesFilter: 'readonly',
  buildImportBatches: 'readonly', resolveCreated: 'readonly', showPlayImport: 'readonly',
  // The Myludo shelf import (#1758): the pure half and its sheet.
  MYLUDO_IMPORT_MAX: 'readonly', MYLUDO_TITLE_MAX: 'readonly', MYLUDO_EXPANSIONS_MAX: 'readonly',
  parseMyludoRange: 'readonly', parseMyludoShelf: 'readonly', myludoMatch: 'readonly',
  attachMyludoExpansions: 'readonly', myludoShelfMatch: 'readonly', buildMyludoImport: 'readonly',
  showMyludoImport: 'readonly',
  showLogSessionPicker: 'readonly', openResultPickerOnce: 'readonly', takeResultPickerOpen: 'readonly',
  showLinkProvider: 'readonly', attachLookup: 'readonly', searchProvider: 'readonly',
  lookupDetail: 'readonly',
  searchAllProviders: 'readonly',
  // add-game-search.js (#1264): Der Tisch's search-first add step + the form it hands over to
  showAddGameSearch: 'readonly', showAddGameForm: 'readonly',
  providerLabel: 'readonly', providerLabelShort: 'readonly',
  PROVIDER_LABELS: 'readonly', PROVIDER_LABELS_SHORT: 'readonly', LOOKUP_PROVIDERS: 'readonly', MAX_SUGGESTIONS: 'readonly',
  // views-member.js
  showMember: 'readonly',
  // programmheft-tier2a.js (issue #1379): the Chronik head actions, the recap sheet, „Letzte Siege“
  programmheftChronikActions: 'readonly', openProgrammheftRecapSheet: 'readonly',
  programmheftRecentWins: 'readonly', PH_RECENT_WINS: 'readonly',
  // forest-tier2a.js (issue #1473): the Chronik's path and recap entry, the Pokale grove, the member page
  forestSessionNumbers: 'readonly', FOREST_PATH_FACES: 'readonly', forestPathRow: 'readonly', forestRecapEntry: 'readonly',
  forestGrove: 'readonly', forestMemberPage: 'readonly', FOREST_RECENT_SESSIONS: 'readonly', forestRecentSessions: 'readonly',
  // forest-tier2b.js (issue #1474): Forest's Einstellungen; the two settings helpers it shares
  composeForestSettings: 'readonly', forestNameCard: 'readonly', renderMarkerGrid: 'readonly', wireRoundNameField: 'readonly',
  // member-stats.js (#1075 — split out of views-member.js)
  memberStats: 'readonly', bestGameValue: 'readonly', BEST_GAME_PRIOR_PLAYS: 'readonly', bestGameSub: 'readonly',
  // taste-neighbour.js (#1778): die Tischkarte's closest / most different taste
  TASTE_MIN_SHARED: 'readonly', tasteAverages: 'readonly', tasteDistance: 'readonly', tasteNeighbours: 'readonly', memberTasteLine: 'readonly',
  // taste-vector.js (#1839, the similarity math shared with lib/recommend.js),
  // vote-hint.js (the vote card's taste hint) and its card line
  clamp01: 'readonly', accumulate: 'readonly', normalize: 'readonly', prefixSums: 'readonly',
  attainable: 'readonly', cosine: 'readonly',
  TASTE_HINT_NEUTRAL: 'readonly', TASTE_HINT_MIN_RATED: 'readonly', TASTE_HINT_MIN_MATCH: 'readonly',
  TASTE_HINT_WEIGHTS: 'readonly', TASTE_HINT_NAMES: 'readonly', TASTE_HINT_KEYS: 'readonly',
  hintValues: 'readonly', hasTasteMetadata: 'readonly', voterKnowsGame: 'readonly',
  voterTasteProfile: 'readonly', tasteMatch: 'readonly', hintNamedGames: 'readonly',
  voteTasteHint: 'readonly', voteHintHtml: 'readonly', voteHintDeps: 'readonly',
  // achievements.js (#1387): the Abzeichen catalogue and its derivation
  // The group challenge (#1779): challenges.js + views-challenges.js.
  CHALLENGE_KINDS: 'readonly', CHALLENGE_COUNTED: 'readonly', CHALLENGE_N_MIN: 'readonly', CHALLENGE_N_MAX: 'readonly',
  CHALLENGE_DEADLINE_MAX_DAYS: 'readonly', CHALLENGE_HISTORY_MAX: 'readonly', challengePlays: 'readonly',
  challengeProgress: 'readonly', currentChallenge: 'readonly', challengeRunning: 'readonly', challengeHistory: 'readonly',
  challengeStartError: 'readonly', challengeDeadlineInstant: 'readonly', challengeDaysLeft: 'readonly',
  CHALLENGE_HUB_LINGER_DAYS: 'readonly', challengeGoalText: 'readonly', challengeStatusText: 'readonly', challengeBar: 'readonly',
  challengeEndedAt: 'readonly', renderChallengeSection: 'readonly', challengeRefresh: 'readonly',
  endChallenge: 'readonly', challengeDay: 'readonly', openChallengeSheet: 'readonly', fillChallengeMoment: 'readonly',
  challengeChronikIndex: 'readonly', chronikChallengeRows: 'readonly',
  BADGE_CATALOGUE: 'readonly', roundBadges: 'readonly', newSince: 'readonly', accountBadges: 'readonly',
  // views-badges.js (#1388) — the Klassisch rendering every design skins.
  renderBadgeSection: 'readonly', badgeRevealTarget: 'readonly', hubBadgeLine: 'readonly', badgeChronikIndex: 'readonly',
  chronikBadgeRows: 'readonly', fillBadgeMoment: 'readonly', memberCardBadges: 'readonly', showBadges: 'readonly',
  profileCardBadges: 'readonly', badgeEmblem: 'readonly',
  openAddMember: 'readonly', addMemberBtn: 'readonly',
  // vote-card-composed.js (issue #1268): Der Tisch's vote card + the link intro
  VOTE_WORD_KEYS: 'readonly', voteWord: 'readonly', ratingMark: 'readonly', voteMoodButton: 'readonly', voteTurn: 'readonly',
  voteHandoffLine: 'readonly', voteMetaLine: 'readonly', composedVoteCard: 'readonly', composedVoteLinkIntro: 'readonly',
  voteCardComposed: 'readonly', voteSaidWord: 'readonly',
  // vote-review.js (issue #1434): the review step after a voter's last card
  voteReviewRow: 'readonly', voteReviewCard: 'readonly',
  // views-session.js
  showStartSession: 'readonly', startVoting: 'readonly', showResults: 'readonly',
  showFinale: 'readonly', canShareResult: 'readonly', shareResult: 'readonly', fitSetupPool: 'readonly',
  // views-session-setup-pool.js (issue #1543): the setup screen's pot, tag section and shelf chips
  setupPoolPreview: 'readonly', buildSetupTagSection: 'readonly', buildSetupShelfField: 'readonly',
  // views-session-result-tafel.js (issue #1543): the results screen's tally and Tafel rows
  resultArchivedBadge: 'readonly', tallyResultRows: 'readonly', buildResultTafel: 'readonly',
  // views-session-result-band.js (issue #1543): the table band, the headline and the finish
  resultUpdateTitle: 'readonly', resultRenderBand: 'readonly', resultRenderBandOnly: 'readonly', resultSaveWinners: 'readonly',
  // views-session-verdict.js (issue #1838, #1846): the played result's party list with „Wie war's?"
  resultRenderParties: 'readonly',
  // result-phase.js + result-compose.js (issue #1846): the result's phase and its one composition
  RESULT_PHASES: 'readonly', RESULT_ASIDE_END: 'readonly', resultPhaseOf: 'readonly',
  composeResultScreen: 'readonly', resultPlace: 'readonly',
  // views-session-result-actions.js (issue #1543): row actions, cancel/delete and the footers
  resultIsSoloDirectPlay: 'readonly', resultRemoveGame: 'readonly', resultRenderAction: 'readonly',
  resultUpdateChosen: 'readonly', resultSetCancelled: 'readonly', resultConfirmCancel: 'readonly',
  resultDeleteSession: 'readonly', resultRenderFoot: 'readonly',
  // views-session-setup-tisch.js (issue #1267): Der Tisch's setup composition
  composeTischSetup: 'readonly', tischDrawSummary: 'readonly',
  tischSetupDateLine: 'readonly',
  // views-session-ocean.js (issue #1213): Ocean's setup, vote sides and result columns
  oceanWorn: 'readonly', OCEAN_COUNT_BUBBLES: 'readonly', composeOceanSetup: 'readonly', paintOceanCount: 'readonly',
  oceanVoteSides: 'readonly', oceanBlind: 'readonly', composeOceanLobby: 'readonly',
  oceanDive: 'readonly', // #1221, O10.1
  // views-session-bruecke.js (issue #1240): Die Brücke's setup, vote sides and result panels
  composeBrueckeSetup: 'readonly', brueckeVoteSides: 'readonly', brueckeVoteWord: 'readonly', brueckeScoreReason: 'readonly',
  brueckeBlind: 'readonly', composeBrueckeLobby: 'readonly', // #1241
  brueckeCountPool: 'readonly', // #1248, B10.2
  // views-session-programmheft.js (issue #1374): Das Programmheft's setup, vote card and report kicker
  composeProgrammheftSetup: 'readonly', composeProgrammheftVoteCard: 'readonly', programmheftReportKicker: 'readonly',
  programmheftTablesKicker: 'readonly',
  // views-session-forest.js (issue #1468): Forest's setup, vote sides, result columns and tables head
  forestWorn: 'readonly', FOREST_COUNT_LEAVES: 'readonly', composeForestSetup: 'readonly', forestDrawSummary: 'readonly',
  paintForestCount: 'readonly', composeForestVoteCard: 'readonly', forestVoteSides: 'readonly', forestFinaleKicker: 'readonly', forestResultKicker: 'readonly',
  paintForestFacts: 'readonly', composeForestTablesHead: 'readonly',
  FOREST_DUSK_TREES: 'readonly', forestBlind: 'readonly', composeForestLobby: 'readonly', // #1469: the dusk blind and the shared vote
  programmheftBlind: 'readonly', composeProgrammheftLobby: 'readonly', // #1375
  // views-session-tables.js (issue #796)
  showTableBuilder: 'readonly', tableStateFrom: 'readonly', tablePeopleIds: 'readonly',
  tableCoverBg: 'readonly',
  renderTischSplit: 'readonly', renderTischTable: 'readonly', renderTischTableTafel: 'readonly', // #1270
  // result-tafel-composed.js (issue #1275): Der Tisch's result Tafel and foot
  composedTafelCols: 'readonly', composedTrow: 'readonly', composedPersonCrown: 'readonly', splitResultTitle: 'readonly',
  paintComposedCrowns: 'readonly', fillComposedResultFoot: 'readonly',
  // views-session-live.js
  showSessionLobby: 'readonly', stopLobbyPoll: 'readonly', mySeatIn: 'readonly',
  sessionGames: 'readonly', LOBBY_POLL_MS: 'readonly', lobbyPoll: 'writable',
  renderSessionLog: 'readonly',
  // views-session-sheets.js (issue #1574): the lobby's share, QR and remove-person sheets
  showShareUrlSheet: 'readonly', showVoteQrSheet: 'readonly',
  showRemovePersonSheet: 'readonly', removePersonEntry: 'readonly', // #1538
  removedPeopleBack: 'readonly', canManageSessionPeople: 'readonly', // #1655
  // views-vote-link.js
  showVoteLink: 'readonly', renderVoteLinkClaim: 'readonly',
  // views-join.js (#1515)
  showJoinLink: 'readonly', joinPath: 'readonly', isJoinLinkRoute: 'readonly',
  // views-connect.js (#1898)
  showConnect: 'readonly', isConnectRoute: 'readonly', buildConnectedAppsSection: 'readonly',
  // views-price-watches.js (#680)
  showPriceWatches: 'readonly', priceWatchesAvailable: 'readonly', renderPriceWatchControl: 'readonly', renderPriceDropItem: 'readonly',
  // views-quiz.js (#743)
  showQuiz: 'readonly', quizAvailable: 'readonly', renderQuizRoundItem: 'readonly', mountHomeQuiz: 'readonly', mountLandingQuiz: 'readonly',
  showQuizArchive: 'readonly', quizArchiveLink: 'readonly',
  renderVoteLinkCards: 'readonly', renderVoteLinkDone: 'readonly',
  renderVoteLinkDead: 'readonly', voteLinkClaim: 'readonly',
  setVoteLinkClaim: 'readonly', voteLinkColor: 'readonly',
  VOTE_LINK_CLAIM_KEY: 'readonly', VOTE_LINK_NOTE_KEY: 'readonly',
  voteLinkNoteShown: 'readonly', markVoteLinkNoteShown: 'readonly',
  appendVoteLinkAppNote: 'readonly',
  // router.js
  routing: 'writable', navIndex: 'writable', roundPath: 'readonly',
  gamePath: 'readonly', memberPath: 'readonly', resultsPath: 'readonly',
  profilePath: 'readonly', directThreadPath: 'readonly', votePath: 'readonly',
  syncUrl: 'readonly', navBack: 'readonly', resolveRoute: 'readonly',
  routeTo: 'readonly', showResultsById: 'readonly',
  activeFlow: 'writable', activeGuard: 'writable',
  beginFlow: 'readonly', endFlow: 'readonly', confirmLeave: 'readonly',
};

module.exports = [
  // docs/design/** holds design references, not app code: a generated React
  // runtime (support.js) and a browser-only audit script that is loaded into a
  // rendered sheet by hand. Neither runs in the app (docs/design/README.md).
  // public/js/vendor/** is third-party code committed verbatim (#1180 —
  // SortableJS, minified). It is not ours to lint, and it must not be edited
  // to satisfy a rule either: test/reorder-drag.test.js asserts it stays
  // byte-identical to the copy in node_modules. Its one global (`Sortable`)
  // is declared with a `/* global */` comment in the single file that names
  // it, js/reorder-drag.js, rather than in frontendGlobals — so no other
  // script can reach for the library without going through that wrapper.
  { ignores: ['node_modules/**', 'data/**', 'dist/**', 'docs/design/**', 'public/js/vendor/**'] },
  js.configs.recommended,
  {
    // Empty `catch {}` is a deliberate "swallow and keep the default" idiom here.
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
  {
    // Node.js backend + tests (CommonJS).
    files: ['**/*.js'],
    ignores: ['public/**'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // Frontend classic scripts: shared global scope, browser environment.
    // These files hand-roll a "module system" over one global scope, so three
    // recommended rules fight the pattern and are relaxed here:
    //  - no-redeclare: each shared name is BOTH declared in its home file and
    //    listed in `frontendGlobals` so consumers don't trip no-undef.
    //  - no-unused-vars is scoped to `vars: 'local'` so top-level functions
    //    used only from *other* files aren't flagged (ESLint lints per file and
    //    can't see cross-file use); unused *locals* inside functions still are.
    // Everything else recommended (no-dupe-keys on the lang tables, no-undef for
    // real typos, no-unreachable, valid-typeof, …) stays on.
    files: ['public/js/**/*.js'],
    ignores: ['public/js/pages/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, ...frontendGlobals },
    },
    rules: {
      'no-redeclare': 'off',
      'no-unused-vars': ['error', { vars: 'local', args: 'after-used', caughtErrors: 'all' }],
    },
  },
  {
    // Standalone-page scripts (public/js/pages/**): each is a self-contained IIFE
    // loaded only by standalone html documents (face.js by both login.html and
    // kontakt.html), so it shares nothing with the SPA's global scope — no
    // `frontendGlobals`, and the two rules relaxed above stay ON. That is what
    // makes the directory boundary real rather than a convention: a page script
    // reaching for an SPA global (`t`, `api`, `showHome`) is a `no-undef` error
    // here, and a genuinely unused top-level name inside one of these IIFEs is
    // reported instead of being excused as "used from another file" — it cannot
    // be, because nothing else loads it.
    files: ['public/js/pages/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      // Browser globals, plus the ONE SPA-adjacent name a page script may read —
      // NOT frontendGlobals. The whole point of this block is that a page script
      // reaching for an SPA global is a no-undef error.
      // `FACE_DESIGN` (#1198): login.html and kontakt.html load the
      // dependency-free designs.js so js/pages/face.js can stamp the face design
      // onto <html> before the body paints.
      // `getPasskey` & co. (#1670): admin.html loads the dependency-free
      // js/passkey.js so the panel's passkey second factor shares the
      // conversions the account passkeys use rather than copying them.
      globals: {
        ...globals.browser,
        FACE_DESIGN: 'readonly',
        getPasskey: 'readonly',
        createPasskey: 'readonly',
        passkeysSupported: 'readonly',
        isPasskeyCancel: 'readonly',
      },
    },
  },
  {
    // The service worker (public/sw.js) runs in the ServiceWorkerGlobalScope,
    // not a window: its own globals (self, caches, clients, skipWaiting, …).
    // It's outside public/js/**, so it needs its own block rather than the
    // frontend one above.
    files: ['public/sw.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.serviceworker },
    },
  },
];
