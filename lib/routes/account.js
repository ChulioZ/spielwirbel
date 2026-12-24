'use strict';

/*
 * User-account endpoints (issue #135): register, e-mail verification, login,
 * token refresh/logout, password reset, change-password (#482), and /me.
 * Token/crypto primitives live in lib/accounts.js; outbound mail in
 * lib/mail.js. Mounted under /api/account in createApp() *before* the
 * shared-password gate (like /api/auth) and behind
 * the same strict auth rate limiter — but every handler here is a 404 no-op
 * unless ACCOUNTS_ENABLED=true and SESSION_SECRET are configured, so the
 * current gated single-instance deployment is untouched until tenancy (#136)
 * and onboarding (#138) switch the app over to accounts.
 *
 * Anti-enumeration: register and forgot-password answer identically whether or
 * not the e-mail has an account; login burns the same Argon2 work for an
 * unknown identifier — e-mail or username (#431) — and answers a generic 401.
 * The username (#320) is the deliberate exception — a public handle, so
 * `username_taken` is answered openly; the repo checks it ahead of the e-mail
 * so that openness can't leak the hidden one.
 * E-mails are bilingual (DE first — the UI language — then EN) since the server
 * has no locale context; the in-app pages that consume these links arrive
 * with #138.
 */

const crypto = require('crypto');
const express = require('express');
const { credentialLimit } = require('../route-limits');
const { z } = require('zod');
const repo = require('../repo');
const accounts = require('../accounts');
const demo = require('../demo');
const oauth = require('../oauth');
const storage = require('../storage'); // ending a demo frees its cover objects (#502)
const { avatarUpload, clientAborted } = require('../upload');
const { saveAvatar } = require('../avatar');
const mail = require('../mail');
// The terms-change notice (#521). No rendering happens here — this is the
// current revision, recorded when an account accepts. The resolver that applies
// the legacy fallback is read by lib/me-projection.js, which owns the response.
const { TERMS_REVISION } = require('../legal');
// The one description of what a client may see about an account. Every response
// carrying a `user` object answers through it — /me, and the three endpoints that
// START a session, because the client seats `accountUser` from those and only
// refreshes it on the next cold load (#785).
const { meProjection } = require('../me-projection');
// What a username may be — its shape and the handles reserved as impersonations
// of an official account. Required out of public/js on purpose: the register form
// offers both checks, and a second copy here would drift
// (.claude/rules/shared-constants-across-the-stack.md).
const { USERNAME_RE, isReservedUsername } = require('../../public/js/username-policy');
// The „Was ist neu" entry list (#741), required out of public/js for the same
// reason: the SERVER decides which revision a "seen" stamp records, so a client
// cannot claim to have seen an entry that does not exist — and the list it reads
// has to be the very one the screen renders.
const { newsRevision } = require('../../public/js/news');
// The per-user design registry (#1184/#1186). Required out of public/js for the
// same reason as the two above: the picker offers exactly what this route
// validates against, so a hand-copied server list would refuse designs the UI
// shows — the #145/#420 palette bug, one feature over
// (.claude/rules/shared-constants-across-the-stack.md).
const { FACE_DESIGN, DESIGN_CHOOSER_REVISION, isSelectableDesign } = require('../../public/js/designs');
// The design resolution /me uses, and whether the chooser was ever answered.
const { accountDesign, answeredChooser } = require('../account-design');
// „Einfacher Modus" (#1646): PATCH /me stores the normalised shape.
const { normalizeSimpleMode } = require('../../public/js/simple-mode');

/* The stored shape of „Einfacher Modus" (#1646) from a request body, or null
   when the SHAPE is wrong. Shared by PATCH /me and POST /simple-mode-prompt-seen
   (#1768) so the two writers cannot accept different values. See PATCH /me for
   why a wrong shape is refused while an unknown id inside it is dropped. */
function parseSimpleModeBody(sm) {
  const ok = sm && typeof sm === 'object' && !Array.isArray(sm)
    && typeof sm.all === 'boolean'
    && Array.isArray(sm.except) && sm.except.every((f) => typeof f === 'string');
  return ok ? normalizeSimpleMode(sm) : null;
}
// The origin mailed links are built on. Shared with lib/notify.js since #618 —
// see the comment there for why it is not re-derived per sender.
const { appBaseUrl: baseUrl } = require('../canonical');
const { logger } = require('../observability');

const router = express.Router();

// Deliberately backtracking-safe (CodeQL js/polynomial-redos): the domain
// labels exclude '.', so no alternative can overlap the literal dots — the
// match is linear even on hostile input (and the schema length-guards first).
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;

// Field validators expressed as zod schemas (issue #213). Reused by the
// register/login/reset/forgot handlers, whose anti-enumeration behavior differs
// per route (register/reset 400 on a bad field; login/forgot deliberately do
// NOT — they answer the same for known/unknown accounts), so these stay
// field-level validators rather than one whole-body middleware. The email regex
// is unchanged, so its linear-time (ReDoS-safe) property is preserved; the
// `.max(254)` keeps the length guard.
const emailSchema = z.string().max(254).regex(EMAIL_RE);
const passwordSchema = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
// The app-wide public handle (#320). The pattern and its bounds live in
// public/js/username-policy.js, which the register form checks against too — see
// the require above; the reasoning for the narrow charset is there.
const usernameSchema = z.string().regex(USERNAME_RE);
// The BoardGameGeek handle whose owned collection the Regal import reads (#481).
// Deliberately NOT usernameSchema: this one names an account on somebody else's
// service, so its character set is theirs to define and narrowing it to ours
// would reject perfectly valid BGG users. Length-capped, and free of whitespace
// and of every Unicode "other" category (control, format, surrogate, unassigned)
// so it stays a single storable, loggable token. It needs no injection guard
// beyond that: URLSearchParams encodes it into the provider query.
const bggUsernameSchema = z
  .string()
  .min(1)
  .max(60)
  .refine((s) => !/[\s\p{C}]/u.test(s));

const iso = (ms) => new Date(ms).toISOString();

const normalizeEmail = (raw) => String(raw || '').trim().toLowerCase();
const validEmail = (email) => emailSchema.safeParse(email).success;
const validPassword = (pw) => passwordSchema.safeParse(pw).success;
const validUsername = (name) => usernameSchema.safeParse(name).success;
const validBggUsername = (name) => bggUsernameSchema.safeParse(name).success;
// Which designs may be STORED here. Resolved per request rather than hoisted to
// a module constant: NODE_ENV is read at call time in the tests, which run the
// same app object under both settings.
const designSelectable = (id) =>
  isSelectableDesign(id, { production: process.env.NODE_ENV === 'production' });

// Mail failures must never fail the account flow (registration/reset still
// succeed); they are logged for the operator instead.
//
// The recipient address is deliberately NOT logged. It is personal data, and
// the published policy states that request contents are not protocolled and
// that usage events never carry contents (lib/legal.js §3) — an address is
// neither pseudonymous nor absent. Nor is the error MESSAGE: an SMTP rejection
// quotes the recipient in it, so the line carries mail.mailFault()'s
// code/responseCode/command instead — enough to see that mail is failing and
// why. This path is reachable in production on every transport error AND on
// the MAIL_DAILY_MAX breaker. Same shape as lib/notify.js's
// `inbox_notification_failed`. Pinned by test/account-mail-privacy.test.js.
function sendSafe(msg) {
  return mail.send(msg).catch((e) =>
    logger.warn({ event: 'account_mail_failed', ...mail.mailFault(e) }));
}

// How long a freshly mailed link suppresses another send to the same account —
// resend-verification (#435) and forgot-password (#447) share the one number.
// This is a per-ACCOUNT cooldown and it is the real defence: the credential
// limiter (lib/route-limits.js) counts requests per IP, so rotating addresses would otherwise let
// anyone flood a known victim's inbox — and burn the operator mailbox's own
// sending quota with it, which would break registration for everyone (see
// .claude/rules/transactional-mail-provider.md).
const MAIL_COOLDOWN_MS = 60 * 1000;

// The stored verification challenge for a freshly minted link secret. `sentAt`
// is what MAIL_COOLDOWN_MS measures from; records written before #435 lack it,
// which reads as "long ago" and allows an immediate resend. Only the secret is
// hashed — never the assembled link token — so this shape survived #434
// unchanged and a legacy link still matches.
const verificationRecord = (raw) => ({
  tokenHash: accounts.hashToken(raw),
  expiresAt: iso(Date.now() + accounts.VERIFY_TTL_MS),
  sentAt: iso(Date.now()),
});

// The stored reset challenge, same shape and same `sentAt` semantics (#447):
// a record written before that change carries none, which must read as "long
// ago" so an existing account is never locked out of its own password reset.
const resetRecord = (raw) => ({
  tokenHash: accounts.hashToken(raw),
  expiresAt: iso(Date.now() + accounts.RESET_TTL_MS),
  sentAt: iso(Date.now()),
});

// Shared by both mailing endpoints. `|| ''` is load-bearing: Date.parse('') is
// NaN, so an absent sentAt falls through to "send". Never `|| 0` — Date.parse(0)
// coerces to the string '0' and resolves to the year 2000, a real timestamp.
const mailThrottled = (record) => {
  const sentAt = Date.parse((record || {}).sentAt || '');
  return Number.isFinite(sentAt) && Date.now() - sentAt < MAIL_COOLDOWN_MS;
};

// Register and resend-verification both mail this, so the body and the link
// shape can't drift apart. Lands on the in-app onboarding page (#138), which
// POSTs the token and then routes to login — not the bare JSON GET endpoint
// (still served for clients).
//
// The path is a terse `/v` and the uid rides inside the token, because the whole
// URL must fit on one quoted-printable line — see lib/accounts.js. Measure the
// result, don't eyeball it: test/account.test.js pins the length.
function mailVerification(to, uid, secret) {
  const link = `${baseUrl()}/v?t=${accounts.mintLinkToken(accounts.VERIFY_TOKEN_VERSION, uid, secret)}`;
  return sendSafe({
    to,
    subject: 'Spielwirbel: E-Mail-Adresse bestätigen / Confirm your e-mail',
    text: `Hallo!\n\nBitte bestätige deine E-Mail-Adresse für Spielwirbel, indem du diesen Link öffnest (gültig 24 Stunden):\n${link}\n\nFalls du dich nicht registriert hast, ignoriere diese E-Mail einfach.\n\n---\n\nHi!\n\nPlease confirm your e-mail address for Spielwirbel by opening this link (valid for 24 hours):\n${link}\n\nIf you didn't sign up, simply ignore this e-mail.`,
  });
}

// Mints a reset challenge, stores it, and returns the link. Forgot-password and
// the existing-address notice (#1516) both mail one, so the minting, the link
// shape and the stored record cannot drift apart. Callers check mailThrottled()
// first: the cooldown has to skip the MINT, not only the send (#447).
async function mintResetLink(user) {
  const raw = accounts.newLinkSecret();
  await repo.updateUser(user.id, { reset: resetRecord(raw) });
  // Same one-QP-line constraint as the verification link (#434).
  return `${baseUrl()}/r?t=${accounts.mintLinkToken(accounts.RESET_TOKEN_VERSION, user.id, raw)}`;
}

// Someone registered with an address that already has an account (#1516). The
// HTTP answer stays identical to a fresh signup — that is the anti-enumeration
// invariant — so the only party who learns the account exists is whoever reads
// the inbox, which is the information the operator otherwise gives out by hand.
// Sending NOTHING here was the bug: a person who forgot they had an account was
// told to check their inbox and never got anything.
//
// Every skip is silent, and every send rides an existing per-account cooldown,
// so repeated registrations cannot be used to flood a known inbox.
async function mailExistingAccount(user) {
  // A demo's synthetic .invalid address can only fail — and spend budget.
  if (demo.isDemoUser(user)) return;

  if (!user.emailVerified) {
    // Exactly resend-verification: a fresh challenge replaces the old one, so an
    // earlier link stops working.
    if (mailThrottled(user.verification)) return;
    const raw = accounts.newLinkSecret();
    await repo.updateUser(user.id, { verification: verificationRecord(raw) });
    await mailVerification(user.email, user.id, raw);
    return;
  }

  // Shares forgot-password's cooldown on purpose, so the two paths together still
  // send at most one mail per MAIL_COOLDOWN_MS.
  if (mailThrottled(user.reset)) return;
  const hasPassword = (user.identities || []).some((i) => i.type === 'password');
  const login = `${baseUrl()}/login`;

  if (hasPassword) {
    const link = await mintResetLink(user);
    await sendSafe({
      to: user.email,
      subject: 'Spielwirbel: Du hast bereits ein Konto / You already have an account',
      text: `Hallo!\n\nJemand wollte sich mit dieser Adresse bei Spielwirbel registrieren, aber es gibt bereits ein Spielwirbel-Konto mit dieser Adresse. Melde dich hier an:\n${login}\n\nPasswort vergessen? Über diesen Link setzt du ein neues (gültig 1 Stunde):\n${link}\n\nFalls du das nicht warst, ignoriere diese E-Mail — an deinem Konto ändert sich nichts.\n\n---\n\nHi!\n\nSomeone tried to sign up for Spielwirbel with this address, but you already have a Spielwirbel account with it. Sign in here:\n${login}\n\nForgot your password? Set a new one with this link (valid for 1 hour):\n${link}\n\nIf this wasn't you, ignore this e-mail — nothing about your account changes.`,
    });
    return;
  }

  // No password identity: forgot-password skips these accounts, and a reset link
  // would let reset-password ADD a password nobody asked for. The cooldown still
  // needs a sentAt, so store a marker on `reset` that is born expired and carries
  // no hash — reset-password rejects it on expiry before any comparison.
  await repo.updateUser(user.id, {
    reset: { tokenHash: null, expiresAt: iso(Date.now()), sentAt: iso(Date.now()) },
  });
  await sendSafe({
    to: user.email,
    subject: 'Spielwirbel: Du hast bereits ein Konto / You already have an account',
    text: `Hallo!\n\nJemand wollte sich mit dieser Adresse bei Spielwirbel registrieren, aber es gibt bereits ein Spielwirbel-Konto mit dieser Adresse. Du meldest dich mit deinem Passkey an:\n${login}\n\nFalls du das nicht warst, ignoriere diese E-Mail — an deinem Konto ändert sich nichts.\n\n---\n\nHi!\n\nSomeone tried to sign up for Spielwirbel with this address, but you already have a Spielwirbel account with it. You sign in with your passkey:\n${login}\n\nIf this wasn't you, ignore this e-mail — nothing about your account changes.`,
  });
}

// The whole feature is env-gated (see header) — a 404 keeps the surface
// invisible on deployments that haven't opted in.
router.use((req, res, next) => {
  if (!accounts.accountsEnabled()) return res.status(404).json({ error: 'accounts_disabled' });
  next();
});

/* -------------------------------- register --------------------------------- */

router.post('/register', credentialLimit, async (req, res) => {
  const { email: rawEmail, password, username: rawUsername } = req.body || {};
  const email = normalizeEmail(rawEmail);
  const username = String(rawUsername || '').trim();
  if (!validEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  if (!validUsername(username)) return res.status(400).json({ error: 'invalid_username' });
  // A separate code from `invalid_username`, and from the 409 `username_taken`:
  // the handle is well-formed and free, and the refusal is a policy the person
  // typing it has no way to guess — so the client owes them a message that says
  // which of the three it was. It reveals nothing (the list is static, not
  // account data), so the anti-enumeration rule in the header does not bind here.
  if (isReservedUsername(username)) return res.status(400).json({ error: 'username_reserved' });
  if (!validPassword(password)) return res.status(400).json({ error: 'invalid_password' });

  const verifyRaw = accounts.newLinkSecret();
  const user = await repo.createUser({
    email,
    // The public handle (#320), stored as typed and matched case-insensitively.
    // Required from here on, so no account can exist without one — which is why
    // this ships BEFORE registration opens (#219): there is nothing to backfill.
    username,
    createdAt: iso(Date.now()),
    // Each new account starts as its own tenant (#136) — the id every round it
    // creates is scoped to. Sharing a tenant (invites) is #138's onboarding.
    tenantId: crypto.randomBytes(8).toString('hex'),
    emailVerified: false,
    identities: [{ type: 'password', hash: await accounts.hashPassword(password) }],
    verification: verificationRecord(verifyRaw),
    // Always present, so the two backends' jsonb shapes agree from the first
    // row (.claude/rules/postgres-backend.md). Accounts predating #1076 read
    // `undefined`, which every consumer treats as "none" — see meProjection.
    pendingEmail: null,
    reset: null,
    refreshTokens: [],
    // Operator suspension (#268). Always present (null when unset) so both
    // backends round-trip identically — see .claude/rules/postgres-backend.md
    // on absent-key parity. Users predating #268 have no key, which reads as
    // falsy = not suspended, so nothing needs migrating.
    disabled: false,
    disabledAt: null,
    disabledReason: null,
    // The optional BoardGameGeek handle the Regal import reads (#481) — present
    // from the start for the same absent-key parity reason as the three above.
    bggUsername: null,
    // The profile picture (#841) — a '/uploads/<key>.webp' path once set.
    // Present-but-null from the start for the same absent-key parity reason as
    // bggUsername above; accounts predating it read the same null out of
    // meProjection rather than being migrated.
    avatar: null,
    // Whether actionable inbox items are also e-mailed (#618). Both default ON:
    // an invitation exists to reach someone who is not in the app, so opt-out is
    // the only default under which the feature does its job. Written here for
    // absent-key parity; accounts predating #618 read the same default from
    // meProjection's `!== false` rather than being migrated.
    notifyRoundInvitations: true,
    notifyFriendRequests: true,
    // #1784: unread chat threads as inbox items (never mail). Default ON, written
    // here for the same absent-key parity; meProjection's `!== false` covers the
    // accounts that predate it, and lib/chat-inbox.js reads it the same way.
    notifyChatInbox: true,
    // #1089. Written true at registration for the same reason the two above are:
    // the stored shape stays explicit, while meProjection's `!== false` is what
    // covers the accounts that predate the key.
    statsVisible: true,
    // Whether the results screen offers the BG Stats push (#485). OFF by
    // default, the opposite of the two above and deliberately so: BG Stats'
    // own integration guidance is to let the user enable the button rather
    // than show a link that dead-ends for everyone who does not use the app,
    // and a website cannot detect whether it is installed.
    bgStats: false,
    // „Einfacher Modus" (#1646): OFF, in the stored shape. Written at creation
    // for absent-key parity; older accounts read the same value out of
    // meProjection's normaliser rather than being migrated.
    simpleMode: { all: false, except: [] },
    // When this account was last sent one, for the per-recipient throttle in
    // lib/notify.js. Null, never a timestamp: "never notified" must read as
    // long ago, or the first item after registration would be suppressed.
    notifiedAt: null,
    // Which revision of the Nutzungsbedingungen this account has seen (#521).
    // Written at creation so the change notice has something to compare against;
    // accounts predating this fall back to LEGACY_TERMS_REVISION in the
    // projection below rather than being migrated (CLAUDE.md: no migration code).
    acceptedTermsRevision: TERMS_REVISION,
    // Which „Was ist neu" revision this account has seen (#741). Stamped at
    // creation so a NEW account starts caught up — without this it would be
    // dotted on its first login about entries describing features it has never
    // known the app to be without. Null while the list is empty, which is the
    // same value an account predating the field resolves to.
    lastSeenNewsRevision: newsRevision(),
    // The per-user design (#1186). Written explicitly at creation for the same
    // absent-key parity reason as the fields above — the two creation sites
    // (here and lib/demo.js) must produce the same key set or the backends
    // diverge (.claude/rules/postgres-backend.md). The value is the face (Der
    // Tisch since #1202), which is also what an unanswered account resolves to.
    design: FACE_DESIGN,
    // Null, not the current revision: a new account has NOT seen the chooser,
    // and stamping it here would mean the one screen that tells people designs
    // exist never reaches anyone who registered after the flip.
    designChooserSeen: null,
    // The one-time „Einfacher Modus" prompt on the Start tab (#1768). Null: a
    // new account has not answered it, and the prompt is how it learns the mode
    // exists — the same reasoning as designChooserSeen above.
    simpleModePromptSeen: null,
  });

  // Answered OPENLY, unlike email_taken: a username is a public identifier by
  // design, so "that one is taken" reveals nothing a lookup wouldn't — and the
  // form is unusable if it can't say so. The repo checks the username BEFORE the
  // e-mail precisely so this error can't double as an e-mail probe: a signup
  // colliding on both answers username_taken either way.
  if (user === 'username_taken') return res.status(409).json({ error: 'username_taken' });

  if (user === 'email_taken') {
    // Same response as success so the endpoint can't be used to probe for
    // existing accounts — but the inbox hears about it (#1516).
    logger.info({ event: 'account_register_existing_email' });
    const existing = await repo.getUserByEmail(email);
    if (existing) await mailExistingAccount(existing);
    return res.json({ ok: true });
  }

  await mailVerification(email, user.id, verifyRaw);
  res.json({ ok: true });
});

/* --------------------------- resend verification ---------------------------- */

// A verification mail that never arrives (spam folder, deleted, 24 h expiry) used
// to be a permanently stuck signup (#435): re-registering answered `{ ok: true }`
// without sending anything, and the address stayed occupied until the token
// expired. Since #1516 re-registering also re-sends (mailExistingAccount), but
// this endpoint stays the explicit recovery path the client offers.
router.post('/resend-verification', credentialLimit, async (req, res) => {
  const email = normalizeEmail((req.body || {}).email);
  const user = validEmail(email) ? await repo.getUserByEmail(email) : null;

  // Every skip below is SILENT — an unknown address, an already-verified account
  // and a throttled resend all answer exactly like a real send. Without that this
  // endpoint is a perfect account-existence probe, which the anti-enumeration
  // invariants in .claude/rules/user-accounts.md do not allow.
  if (user && !user.emailVerified) {
    if (!mailThrottled(user.verification)) {
      const raw = accounts.newLinkSecret();
      // Replaces the previous challenge, so an older link stops working — a
      // resend must not leave two valid tokens outstanding.
      await repo.updateUser(user.id, { verification: verificationRecord(raw) });
      await mailVerification(user.email, user.id, raw);
    }
  }
  res.json({ ok: true });
});

/* ----------------------------- e-mail verification -------------------------- */

async function verifyEmail(token) {
  const cred = accounts.parseLinkToken(accounts.VERIFY_TOKEN_VERSION, token);
  if (!cred) return false;
  const user = await repo.getUserById(cred.userId);
  const v = user && user.verification;
  if (!v || Date.parse(v.expiresAt) <= Date.now()) return false;
  if (!accounts.safeEqual(v.tokenHash, cred.hash)) return false;
  await repo.updateUser(user.id, { emailVerified: true, verification: null });
  return true;
}

// GET serves the link clicked in the mail (JSON for now; the in-app landing
// page is #138's onboarding work). POST is the API form for clients.
router.get('/verify-email', credentialLimit, async (req, res) => {
  const ok = await verifyEmail(req.query.token);
  if (!ok) return res.status(400).json({ error: 'invalid_token' });
  res.json({ ok: true });
});

// A stray `uid` in the body is accepted and ignored — it was part of the
// documented request shape before #434 and costs nothing to keep tolerating.
router.post('/verify-email', credentialLimit, async (req, res) => {
  const { token } = req.body || {};
  const ok = await verifyEmail(token);
  if (!ok) return res.status(400).json({ error: 'invalid_token' });
  res.json({ ok: true });
});

/* ---------------------------------- login ---------------------------------- */

// Issue a fresh token pair and persist the refresh token's hash on the user.
// The implementation moved to lib/accounts.js in #418 so the passkey router
// mints sessions through the identical code; this alias keeps the five call
// sites below reading as they did.
const issueTokens = accounts.issueSession;

router.post('/login', credentialLimit, async (req, res) => {
  const { login, email, password } = req.body || {};
  // The identifier is an e-mail address OR the public handle (#431). The two
  // namespaces are disjoint by construction — usernameSchema forbids '@' and
  // EMAIL_RE requires one — so this classifies rather than guessing, and no
  // username can shadow somebody's address. `email` stays accepted as an alias
  // because the SPA shell is served cache-first: a browser on a stale
  // account.js keeps POSTing it until its cache turns over.
  const raw = String(login ?? email ?? '').trim();
  // Exactly ONE repo lookup on either branch, so the two paths stay
  // timing-comparable (.claude/rules/user-accounts.md). getUserByUsername trims
  // and matches case-insensitively, so don't mangle the raw value first.
  const user = raw.includes('@')
    ? await repo.getUserByEmail(normalizeEmail(raw))
    : await repo.getUserByUsername(raw);
  const identity = user && (user.identities || []).find((i) => i.type === 'password');

  if (!identity) {
    // Burn the same Argon2 work as a real check so response timing doesn't
    // reveal whether the account exists.
    await accounts.verifyPassword(await accounts.DUMMY_HASH_PROMISE, String(password || ''));
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  if (!(await accounts.verifyPassword(identity.hash, String(password || '')))) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  // Only revealed after the correct password, so it leaks nothing to outsiders.
  if (!user.emailVerified) return res.status(403).json({ error: 'email_not_verified' });
  // Same placement, same reason: an operator-suspended account (#268) is only
  // told so once it has proven it owns the address.
  if (user.disabled) return res.status(403).json({ error: 'account_disabled' });

  const tokens = await issueTokens(user);
  // Mirror the access token into a cookie so browser-native /uploads GETs (cover
  // images) authenticate; fetch/XHR still use the Bearer token (see lib/app.js).
  accounts.setAccessCookie(res, req, tokens.accessToken);
  // The FULL projection, not a hand-built subset, because the client seats
  // `accountUser` straight from this response and only refreshes it from /me on
  // the next cold load. #521 added the terms fields here for that reason and
  // #741's news stamp was then forgotten — so the answer is to send what /me
  // sends rather than to remember a fourth field (#785).
  res.json({ ok: true, ...tokens, user: meProjection(user) });
});

/* ----------------------------------- demo ----------------------------------- */

// Mint a throwaway, pre-seeded account so a visitor can try the app without
// registering (#427). Answers the same token pair as /login, so the client's
// existing "I am now logged in" path needs no special case.
//
// Gated on DEMO_ENABLED *and* accountsEnabled() — a 404 keeps the surface
// invisible on an instance that hasn't opted in, matching how the whole router
// answers when accounts are off. It sits AFTER the router-level accounts gate
// above, so that check is already done; the demo gate re-reads both because it
// is the env var, not the mode, that this endpoint hangs off.
//
// Note this is the one endpoint here that CREATES an account for an entirely
// unauthenticated caller, which is why it is bounded twice: a dedicated per-IP
// limiter in lib/app.js, and the live-demo ceiling inside createDemoAccount.
router.post('/demo', credentialLimit, async (req, res) => {
  if (!demo.demoEnabled()) return res.status(404).json({ error: 'demo_disabled' });

  // The locale decides the seeded round/member/tag wording. Taken from the body
  // (the client knows its active locale) and falling back to German inside
  // demo-seed.js, so an absent or unknown value is never an error.
  //
  // The hashed address bounds how many live demos one source may hold (#502) —
  // it is a BOUND, never an identity: resuming a demo by IP would drop two
  // strangers behind the same NAT into one account.
  const user = await demo.createDemoAccount(
    String((req.body || {}).locale || ''),
    demo.hashIp(req.ip),
  );

  // A capacity answer, not a fault: 503 with a distinct code the client turns
  // into "very busy right now, try again shortly" while leaving the register CTA
  // in place. Deliberately NOT 429 — that is the rate limiter's code and the two
  // mean different things to the visitor.
  if (user === 'unavailable') return res.status(503).json({ error: 'demo_unavailable' });

  const tokens = await issueTokens(user);
  accounts.setAccessCookie(res, req, tokens.accessToken);
  logger.info({ event: 'demo_started' });
  // The same projection the login response answers, so `accountUser` has a
  // uniform shape whichever way the session started (#785). `demo` and
  // `demoExpiresAt` are DERIVED from the stored record rather than restated
  // here — createDemoAccount writes both — so the banner cannot end up reading a
  // hand-set flag that disagrees with what /me will report on the next load.
  res.json({ ok: true, ...tokens, user: meProjection(user) });
});

// End a demo the visitor is done with (#502), freeing its slot immediately
// instead of holding it for the rest of the TTL.
//
// This is the ONE exit we can actually recognise. Every other way of leaving —
// the banner's register CTA, a closed tab, navigating away — is either
// indistinguishable from a reload or never reaches the server at all, so those
// keep the demo alive and the client re-enters it from its own resume marker;
// the TTL purge remains the backstop for both.
//
// requireUser, then an explicit demo check: this erases an account outright, so
// it must be impossible to reach for a real one even with a valid token.
router.delete('/demo', accounts.requireUser, async (req, res) => {
  const user = await repo.getUserById(req.userId);
  if (!user || user.demo !== true) return res.status(403).json({ error: 'not_demo' });

  const result = await demo.endDemo(user.id, storage);
  // Unreachable for a demo (its tenant is 1:1 by construction) but answered
  // honestly rather than reported as a success that did not happen.
  if (result === 'tenant_shared') return res.status(409).json({ error: 'tenant_shared' });
  if (!result) return res.status(404).json({ error: 'not_found' });

  // Best-effort like /logout: the client is leaving either way, and the erased
  // account's still-valid access token resolves to ERASED -> 401 -> the SPA
  // bounces to login (.claude/rules/erased-account-token-fallback.md), so this
  // never has to race the client.
  accounts.clearAccessCookie(res, req);
  logger.info({ event: 'demo_ended', rounds: result.rounds });
  res.json({ ok: true, rounds: result.rounds });
});

/* ------------------------------ refresh / logout ---------------------------- */

router.post('/refresh', credentialLimit, async (req, res) => {
  const parsed = accounts.parseRefreshToken((req.body || {}).refreshToken);
  const user = parsed && (await repo.getUserById(parsed.userId));
  const entry = user && (user.refreshTokens || []).find((t) => accounts.safeEqual(t.tokenHash, parsed.hash));
  if (!entry || Date.parse(entry.expiresAt) <= Date.now()) {
    return res.status(401).json({ error: 'invalid_refresh_token' });
  }
  // A suspended account (#268) must not be able to mint a fresh access token —
  // otherwise its 30-day refresh token would outlive the suspension entirely.
  if (user.disabled) return res.status(403).json({ error: 'account_disabled' });
  // Rotate: the presented token is spent; issueTokens persists the replacement.
  user.refreshTokens = user.refreshTokens.filter((t) => t !== entry);
  const tokens = await issueTokens(user);
  accounts.setAccessCookie(res, req, tokens.accessToken); // keep the cover-image cookie fresh
  res.json({ ok: true, ...tokens });
});

router.post('/logout', async (req, res) => {
  const parsed = accounts.parseRefreshToken((req.body || {}).refreshToken);
  if (parsed) {
    const user = await repo.getUserById(parsed.userId);
    if (user) {
      const next = (user.refreshTokens || []).filter((t) => !accounts.safeEqual(t.tokenHash, parsed.hash));
      if (next.length !== (user.refreshTokens || []).length) {
        await repo.updateUser(user.id, { refreshTokens: next });
      }
    }
  }
  accounts.clearAccessCookie(res, req); // drop the cover-image cookie too
  res.json({ ok: true }); // best-effort: logout never errors
});

/* ------------------------------- password reset ----------------------------- */

router.post('/forgot-password', credentialLimit, async (req, res) => {
  const email = normalizeEmail((req.body || {}).email);
  const user = validEmail(email) ? await repo.getUserByEmail(email) : null;
  // The cooldown (#447) skips the MINT as well as the send, deliberately: a user
  // who double-submits the form keeps the link they were already mailed instead
  // of one their own second click silently invalidated. Being throttled is also
  // silent — a 429 here would be a perfect account-existence probe, since only
  // an address that HAS a password account can ever reach this branch.
  if (user && (user.identities || []).some((i) => i.type === 'password')
      && !mailThrottled(user.reset)) {
    const link = await mintResetLink(user);
    await sendSafe({
      to: user.email,
      subject: 'Spielwirbel: Passwort zurücksetzen / Reset your password',
      text: `Hallo!\n\nDu (oder jemand anderes) hast das Zurücksetzen deines Spielwirbel-Passworts angefordert. Öffne diesen Link (gültig 1 Stunde):\n${link}\n\nFalls du das nicht warst, ignoriere diese E-Mail — dein Passwort bleibt unverändert.\n\n---\n\nHi!\n\nYou (or someone else) requested a password reset for Spielwirbel. Open this link (valid for 1 hour):\n${link}\n\nIf this wasn't you, ignore this e-mail — your password stays unchanged.`,
    });
  }
  // Identical response either way — no probing for accounts here either.
  res.json({ ok: true });
});

router.post('/reset-password', credentialLimit, async (req, res) => {
  const { token, password } = req.body || {};
  if (!validPassword(password)) return res.status(400).json({ error: 'invalid_password' });
  const cred = accounts.parseLinkToken(accounts.RESET_TOKEN_VERSION, token);
  if (!cred) return res.status(400).json({ error: 'invalid_token' });
  const user = await repo.getUserById(cred.userId);
  const r = user && user.reset;
  if (!r || Date.parse(r.expiresAt) <= Date.now()
      || !accounts.safeEqual(r.tokenHash, cred.hash)) {
    return res.status(400).json({ error: 'invalid_token' });
  }
  const identities = (user.identities || []).filter((i) => i.type !== 'password');
  identities.push({ type: 'password', hash: await accounts.hashPassword(password) });
  // Single-use token, and every existing session is revoked with the password.
  await repo.updateUser(user.id, { identities, reset: null, refreshTokens: [] });
  await oauth.revokeAllFor(user.id); // connected AI apps go with the sessions (#1898)
  res.json({ ok: true });
});

/* ------------------------------ change password ----------------------------- */

// The logged-IN counterpart to forgot/reset (#482). Until this existed, a user
// who simply wanted a new password had to log out, claim they had forgotten it
// and wait for mail — a round-trip for something that needs none.
router.post('/change-password', credentialLimit, accounts.requireUser, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  // Same strength rule as register and reset, reached through the same schema so
  // the three paths cannot drift apart.
  if (!validPassword(newPassword)) return res.status(400).json({ error: 'invalid_password' });

  const user = await repo.getUserById(req.userId);
  const identity = user && (user.identities || []).find((i) => i.type === 'password');
  // A valid access token is NOT enough to replace the credential — it may be
  // sitting on an unattended device. Re-authenticating is the whole point of the
  // endpoint over a bare "set password" one.
  if (!identity || !(await accounts.verifyPassword(identity.hash, String(currentPassword || '')))) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  const identities = (user.identities || []).filter((i) => i.type !== 'password');
  identities.push({ type: 'password', hash: await accounts.hashPassword(newPassword) });
  // Any outstanding reset link dies here: whoever requested it, the owner has
  // just chosen a password deliberately. `refreshTokens: []` is belt-and-braces
  // — the eviction below is what actually decides the stored list — so that a
  // throw between these two writes leaves ZERO sessions rather than the old
  // ones, which is the safe direction to fail in.
  await repo.updateUser(user.id, { identities, reset: null, refreshTokens: [] });
  await oauth.revokeAllFor(user.id); // connected AI apps go with the sessions (#1898)

  // Every other session dies with the old password (a stolen one must not
  // outlive the change meant to evict it), but not the caller's own: emptying
  // the local snapshot before issueTokens — which pushes onto it and persists
  // the result — leaves the freshly minted pair as the only survivor. So the
  // person who just changed their password is not bounced to the login screen.
  user.refreshTokens = [];
  const tokens = await issueTokens(user);
  accounts.setAccessCookie(res, req, tokens.accessToken);

  // The standard defence against a silent takeover: the owner of the address
  // hears about it even if they weren't the one at the keyboard. sendSafe, so a
  // mail failure never 500s a change that has already been persisted.
  await sendSafe({
    to: user.email,
    subject: 'Spielwirbel: Passwort geändert / Password changed',
    text: `Hallo!\n\nDas Passwort deines Spielwirbel-Kontos wurde soeben geändert. Alle anderen angemeldeten Geräte wurden abgemeldet.\n\nFalls du das nicht warst, setze dein Passwort über „Passwort vergessen?“ sofort zurück.\n\n---\n\nHi!\n\nThe password for your Spielwirbel account was just changed. All other signed-in devices have been logged out.\n\nIf this wasn't you, reset your password immediately via "Forgot password?".`,
  });

  res.json({ ok: true, ...tokens });
});

/* ------------------------- changing the address (#1076) --------------------- */

/* The address is the account's login identifier and its only recovery channel,
   and it was immutable: a person who lost or retired a mailbox could only ask
   the operator, who had no tool for it either.

   CONFIRM-THEN-SWAP, never swap-then-reverify. The address is replaced only when
   the link mailed to the NEW one is opened, so a typo can never lock anyone out
   and `emailVerified` stays true throughout. A pending change is REPLACED by a
   newer request rather than accumulating, and expires with VERIFY_TTL_MS. */
const pendingEmailRecord = (email, raw) => ({
  email,
  tokenHash: accounts.hashToken(raw),
  expiresAt: iso(Date.now() + accounts.VERIFY_TTL_MS),
  sentAt: iso(Date.now()),
});

// `/e`, a third two-character path, for the reason `/v` and `/r` are terse: the
// whole URL has to fit on one quoted-printable line
// (.claude/rules/mailed-links-must-fit-one-qp-line.md). test/account.test.js
// pins the length — measure it, don't eyeball it.
function mailEmailChange(to, uid, secret) {
  const link = `${baseUrl()}/e?t=${accounts.mintLinkToken(accounts.EMAIL_TOKEN_VERSION, uid, secret)}`;
  return sendSafe({
    to,
    subject: 'Spielwirbel: Neue E-Mail-Adresse best\u00e4tigen / Confirm your new e-mail address',
    text: `Hallo!\n\nDu m\u00f6chtest die E-Mail-Adresse deines Spielwirbel-Kontos auf diese Adresse \u00e4ndern. Bitte best\u00e4tige das, indem du diesen Link \u00f6ffnest (g\u00fcltig 24 Stunden):\n${link}\n\nBis dahin bleibt deine bisherige Adresse aktiv. Falls du das nicht warst, ignoriere diese E-Mail einfach \u2014 es \u00e4ndert sich dann nichts.\n\n---\n\nHi!\n\nYou asked to change your Spielwirbel account's e-mail address to this one. Please confirm by opening this link (valid for 24 hours):\n${link}\n\nUntil then your previous address stays active. If this wasn't you, simply ignore this e-mail \u2014 nothing will change.`,
  });
}

router.post('/change-email', credentialLimit, accounts.requireUser, loadNonDemoAccount, async (req, res) => {
  const user = req.account;
  const email = normalizeEmail((req.body || {}).email);
  const { currentPassword } = req.body || {};
  if (!validEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  // A real, actionable slip rather than an enumeration risk — the caller already
  // knows this address is theirs.
  if (email === user.email) return res.status(400).json({ error: 'same_email' });

  // Same reasoning as change-password: a valid access token may be sitting on an
  // unattended device, and this endpoint moves the account's recovery channel.
  const identity = (user.identities || []).find((i) => i.type === 'password');
  if (!identity || !(await accounts.verifyPassword(identity.hash, String(currentPassword || '')))) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  /* Per-ACCOUNT cooldown. This endpoint mails an address the CALLER NAMES, so it
     is exactly the class .claude/rules/mail-sending-endpoints-need-a-per-account-cooldown.md
     covers even though it is authenticated: the IP limiter in lib/app.js would
     let a rotating-address caller flood a stranger's inbox and burn the operator
     mailbox's daily quota with it. */
  if (user.pendingEmail && mailThrottled(user.pendingEmail)) {
    return res.json({ ok: true, pendingEmail: user.pendingEmail.email });
  }

  /* An address belonging to somebody else answers EXACTLY as a free one does,
     stores nothing and sends nothing — the anti-enumeration invariant in
     .claude/rules/user-accounts.md, which binds for an authenticated caller too:
     with DEMO_ENABLED on, anyone is an authenticated caller in one request. The
     person notices the confirmation never arrives, and the pending panel shows
     the address they typed, so a typo is still visible. */
  if (await repo.getUserByEmail(email)) return res.json({ ok: true, pendingEmail: email });

  const raw = accounts.newLinkSecret();
  await repo.updateUser(user.id, { pendingEmail: pendingEmailRecord(email, raw) });
  await mailEmailChange(email, user.id, raw);
  res.json({ ok: true, pendingEmail: email });
});

// Cancel. The only way to stop a link working after a typo — short of waiting
// out the 24 hours — and it costs one field.
router.delete('/change-email', accounts.requireUser, async (req, res) => {
  await repo.updateUser(req.userId, { pendingEmail: null });
  res.json({ ok: true });
});

/* The counterpart of verifyEmail(). UNAUTHENTICATED on purpose: the link is
   opened from a mail client, where requiring a login would only bounce the
   person — and the mailbox IS the proof, which is the whole point of confirming
   there rather than here. */
router.post('/confirm-email', credentialLimit, async (req, res) => {
  const cred = accounts.parseLinkToken(accounts.EMAIL_TOKEN_VERSION, (req.body || {}).token);
  if (!cred) return res.status(400).json({ error: 'invalid_token' });
  const user = await repo.getUserById(cred.userId);
  const p = user && user.pendingEmail;
  if (!p || Date.parse(p.expiresAt) <= Date.now()) return res.status(400).json({ error: 'invalid_token' });
  if (!accounts.safeEqual(p.tokenHash, cred.hash)) return res.status(400).json({ error: 'invalid_token' });

  /* Re-checked HERE, not only at request time: the address may have been
     registered by somebody else in between. Postgres's users_email_idx is the
     real backstop — updateUser does not map 23505 — so the write is caught and
     answered the same way, and the dead record is cleared either way so the
     screen stops offering a link that can never work. */
  if (await repo.getUserByEmail(p.email)) {
    await repo.updateUser(user.id, { pendingEmail: null });
    return res.status(400).json({ error: 'invalid_token' });
  }
  const previous = user.email;
  try {
    // `reset: null` retires any password-reset link minted before the change:
    // that link was mailed to `previous`, and it is bound to the account rather
    // than to the address, so it would otherwise keep working after the swap.
    // Same as change-password, which clears it too.
    await repo.updateUser(user.id, { email: p.email, pendingEmail: null, reset: null });
  } catch (err) {
    // The user is told `invalid_token` (above), which is right for them and
    // wrong for us: a failing write is a database fault dressed as a user
    // error, and it used to be invisible (#1148). No address, and `code`
    // rather than `message` — a 23505 from this index would otherwise be the
    // one log line carrying an e-mail (unique-violation-reports-one-constraint).
    logger.error({ event: 'email_change_write_failed', code: err.code || err.name });
    await repo.updateUser(user.id, { pendingEmail: null });
    return res.status(400).json({ error: 'invalid_token' });
  }

  /* The standard defence against a silent takeover, pointed at the address that
     is LOSING the account. Deliberately NOT at \u201ePasswort vergessen?\u201c like the
     password-changed mail: a reset link goes to the account's address, which is
     no longer this one, so the only channel left is the operator. */
  await sendSafe({
    to: previous,
    subject: 'Spielwirbel: E-Mail-Adresse ge\u00e4ndert / E-mail address changed',
    text: `Hallo!\n\nDie E-Mail-Adresse deines Spielwirbel-Kontos wurde soeben auf ${p.email} ge\u00e4ndert. Diese Adresse hier kann sich nicht mehr anmelden.\n\nFalls du das nicht warst, melde dich bitte sofort \u00fcber das Kontaktformular auf spielwirbel.app \u2014 \u201ePasswort vergessen?\u201c hilft dir nicht mehr weiter, weil der Link an die neue Adresse ginge.\n\n---\n\nHi!\n\nThe e-mail address of your Spielwirbel account was just changed to ${p.email}. This address can no longer sign in.\n\nIf this wasn't you, please contact us immediately via the contact form on spielwirbel.app \u2014 "Forgot password?" will not help any more, because the link would go to the new address.`,
  });
  res.json({ ok: true });
});

/* ---------------------------- account deletion ------------------------------ */

// Self-service Art. 17 (#419). The operator-side erasure (#273,
// POST /api/admin/users/:uid/erase) stays for assisted and DSA-driven cases;
// this is the same erasure reached by its own owner, so it reuses
// repo.eraseAccount rather than implementing a second cascade.

// What the confirmation promises, in real numbers rather than "all your data".
// Read fresh when the sheet opens, so the figures are the ones true at the
// moment of confirmation and not at page load.
//
// tenantSummary and exportAccountData are GLOBAL methods (not in
// TENANT_METHODS), so they come off the module-level repo, never req.repo —
// and this router is mounted ahead of the tenant middleware anyway.
router.get('/deletion-preview', accounts.requireUser, async (req, res) => {
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  const tenantId = user.tenantId || null;

  const summary = await repo.tenantSummary(tenantId);
  const totals = (summary && summary.totals) || { rounds: 0, games: 0, sessions: 0 };
  // Only covers WE host are ours to delete and ours to promise. A hotlinked
  // provider URL (#172) has no bytes of ours behind it, so counting it would
  // promise a deletion that never happens — storage.remove() ignores it by
  // design (.claude/rules/provider-cover-hotlinking.md).
  const images = ((summary && summary.images) || []).filter(storage.isHostedImage);

  // Deleting your account revokes every grant sitting on your rounds — a
  // consequence to a THIRD party, so it must not be a surprise. Counted as
  // distinct accounts: one person invited to two of your rounds loses access
  // once, not twice. exportAccountData is the same enumeration the erasure
  // deletes, so the preview and the deletion cannot disagree about what goes.
  const shares = await repo.exportAccountData(user.id, tenantId);
  const sharedWith = new Set(
    (shares.grants || [])
      .filter((g) => tenantId && g.ownerTenantId === tenantId && g.userId !== user.id)
      .map((g) => g.userId),
  );

  res.json({
    rounds: totals.rounds,
    games: totals.games,
    sessions: totals.sessions,
    images: images.length,
    sharedWith: sharedWith.size,
  });
});

// Erase the caller's own account, its tenant's round data and its stored cover
// objects. Irreversible, so it is deliberately awkward in the same way the
// operator route is: the current password (a valid access token may be sitting
// on an unattended device) PLUS the account's own username typed out, which is
// what separates "I meant this" from a mis-click on a destructive control.
router.delete('/', credentialLimit, accounts.requireUser, async (req, res) => {
  const body = req.body || {};
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' });

  // A demo (#427) holds no password identity, so the re-authentication below
  // could only ever answer "your current password is wrong" about a password
  // that never existed — the trap .claude/rules/guest-demo-accounts.md names for
  // the change-password form. DELETE /api/account/demo is its erasure path.
  if (user.demo === true) return res.status(403).json({ error: 'demo_account' });

  // The cheap deterministic check first, so an obvious typo costs no Argon2
  // verify. It leaks nothing: the caller is already authenticated as this
  // account and the screen shows them the username they must type.
  const confirm = String(body.confirmUsername || '').trim();
  // min-length matters for the same reason confirmEmail's does on the admin
  // route: without it an empty confirmation would "match" an account that
  // somehow carries no username, turning the guard off exactly when the data is
  // already odd.
  if (!confirm || confirm.toLowerCase() !== String(user.username || '').toLowerCase()) {
    return res.status(400).json({ error: 'confirm_mismatch' });
  }

  const identity = (user.identities || []).find((i) => i.type === 'password');
  if (!identity) {
    // Burn the same Argon2 work as a real check, as login does.
    await accounts.verifyPassword(await accounts.DUMMY_HASH_PROMISE, String(body.password || ''));
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  if (!(await accounts.verifyPassword(identity.hash, String(body.password || '')))) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  // Captured BEFORE the erasure — the row it lives on is about to be gone, and
  // the farewell mail still has to reach it. The tenant comes back off the
  // erasure result instead, which is the authoritative answer for what was
  // actually cascaded.
  const email = user.email;

  const result = await repo.eraseAccount(user.id);
  // Unreachable today (registration mints a personal tenant, and #207 grants
  // keep tenants 1:1) but this is the one mistake that cannot be walked back, so
  // it is answered as a real refusal the UI renders rather than a generic error.
  if (result === 'tenant_shared') return res.status(409).json({ error: 'tenant_shared' });
  if (!result) return res.status(404).json({ error: 'not_found' });

  // Rows first, bytes second, exactly as the admin erase and /takedown do: the
  // references are already gone, so a failed object delete leaves an orphaned
  // file, never a broken cover. One failure must not abort an erasure that has
  // already happened in the database — count and report honestly instead
  // (.claude/rules/deletion-paths-must-free-cover-objects.md).
  //
  // Filtered to hosted paths so the counts mean what the confirmation promised;
  // storage.remove() would silently ignore a hotlink and inflate `removed`.
  let removed = 0;
  let failed = 0;
  for (const image of result.images.filter(storage.isHostedImage)) {
    try {
      await storage.remove(image);
      removed += 1;
    } catch (err) {
      failed += 1;
      logger.error({ event: 'account_delete_object_failed', err: err.message });
    }
  }

  // Deliberately NO e-mail address and no round or game names: this record
  // outlives the erasure, so copying the erased person's data into it would
  // defeat the erasure it evidences (.claude/rules/admin-moderation-surface.md
  // §5). The account id, tenant, date and counts are what prove the request was
  // honoured, which is the record's only job.
  //
  // A distinct action from the operator route's `user_erased`, so the panel's
  // derived action filter separates self-service from assisted erasures. Both
  // are Art. 17(3)(b)/(e) Löschnachweise and BOTH are exempt from the 3-year
  // moderation-log purge — see docs/legal/retention.md, which #311 implements.
  await repo.logModeration({
    action: 'account_deleted',
    target: user.id,
    reason: 'self-service',
    at: new Date().toISOString(),
    tenantId: result.tenantId,
    rounds: result.rounds,
    imagesRemoved: removed,
    imagesFailed: failed,
  });

  // The address is in memory from before the erasure and is not retained.
  // sendSafe, so a mail failure never 500s a deletion that has already happened.
  await sendSafe({
    to: email,
    subject: 'Spielwirbel: Konto gelöscht / Account deleted',
    text: `Hallo!\n\nDein Spielwirbel-Konto wurde soeben auf deinen Wunsch hin gelöscht — mit allen Runden, Spielen, Sessions und hochgeladenen Bildern. Diese E-Mail-Adresse ist damit wieder frei; du kannst dich jederzeit neu registrieren.\n\nWir haben deine Adresse nicht gespeichert.\n\n---\n\nHi!\n\nYour Spielwirbel account was just deleted at your request — along with every round, game, session and uploaded image. This e-mail address is free again; you can sign up any time.\n\nWe have not kept your address on file.`,
  });

  // Best-effort like /logout: the erased account's still-valid access token
  // resolves to ERASED -> 401 -> the SPA bounces to login anyway
  // (.claude/rules/erased-account-token-fallback.md), so this never has to race
  // the client.
  accounts.clearAccessCookie(res, req);
  logger.info({ event: 'account_self_deleted', tenantId: result.tenantId, rounds: result.rounds });
  res.json({ ok: true, rounds: result.rounds, imagesRemoved: removed, imagesFailed: failed });
});

/* ----------------------------------- me ------------------------------------ */

router.get('/me', accounts.requireUser, async (req, res) => {
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' }); // account deleted
  res.json(meProjection(user));
});

// Edit the settable parts of the account: the BGG handle (#481) and the two
// inbox-mail opt-outs (#618).
// E-mail and username are deliberately immutable here (the first needs a
// re-verification flow, the second is a public handle other accounts address),
// and the password has its own re-authenticating endpoint above.
//
// An ABSENT key means "leave it alone" while an explicit `null` clears the link,
// so a client that only knows about future fields can't blank this one by
// omission.
router.patch('/me', accounts.requireUser, async (req, res) => {
  const body = req.body || {};
  const patch = {};

  if (body.bggUsername !== undefined) {
    if (body.bggUsername === null) {
      patch.bggUsername = null;
    } else {
      const name = String(body.bggUsername).trim();
      // A blank string is the form's own "clear it" — treating it as invalid
      // would leave emptying the field impossible from the UI that sets it.
      if (!name) patch.bggUsername = null;
      else if (!validBggUsername(name)) return res.status(400).json({ error: 'invalid_bgg_username' });
      else patch.bggUsername = name;
    }
  }

  // The two inbox-mail opt-outs (#618). Strictly booleans: the stored value is
  // read back as `!== false`, so anything else — the string 'false', 0, null —
  // would be stored happily and then read as ON forever, i.e. a toggle the user
  // switched off that keeps mailing them. Refusing is the only honest answer.
  // #1784's chat-inbox switch shares the loop: the same `!== false` read-back, so
  // the same strictness — a stored 'false' would keep filling the inbox forever.
  for (const field of ['notifyRoundInvitations', 'notifyFriendRequests', 'notifyChatInbox']) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'boolean') return res.status(400).json({ error: 'invalid_notify_pref' });
    patch[field] = body[field];
  }

  // Whether friends see this account's statistics (#1089). Strictly a boolean for
  // exactly the reason the two above are — it is read back as `!== false`, so a
  // stored string 'false' would be accepted and then read as VISIBLE forever,
  // i.e. a switch the user turned off that keeps showing their record to friends.
  // Its own error code: this is not a mail preference, and a client mapping the
  // refusal to a message would otherwise have to guess which field it was about.
  if (body.statsVisible !== undefined) {
    if (typeof body.statsVisible !== 'boolean') return res.status(400).json({ error: 'invalid_stats_pref' });
    patch.statsVisible = body.statsVisible;
  }

  // The BG Stats push opt-in (#485). Strictly a boolean for the same reason the
  // two above are — the projection reads it back as `=== true`, so a stored
  // string 'true' would be honoured on the way in and read as OFF forever, i.e.
  // a toggle the user switched on that never appears. Its own error code rather
  // than the notify one: this is not a mail preference, and a client mapping the
  // refusal to a message would otherwise have to guess which field it was about.
  if (body.bgStats !== undefined) {
    if (typeof body.bgStats !== 'boolean') return res.status(400).json({ error: 'invalid_bgstats_pref' });
    patch.bgStats = body.bgStats;
  }

  /* „Einfacher Modus" (#1646): `{ all: boolean, except: string[] }`. The SHAPE
     is refused when wrong — a string 'true' for `all` would be stored and then
     read as off, the same trap as the booleans above — while unknown ids inside
     a well-formed list are silently DROPPED: a client a release ahead of this
     server may name a feature it does not know yet, and refusing the whole
     preference over that would make the toggle look broken. A DEMO may set it:
     it is a rendering preference, and trying the quiet mode is exactly what a
     visitor might do. */
  if (body.simpleMode !== undefined) {
    const sm = parseSimpleModeBody(body.simpleMode);
    if (!sm) return res.status(400).json({ error: 'invalid_simple_mode_pref' });
    patch.simpleMode = sm;
    // Choosing on Konto IS an answer to the Start tab's one-time prompt
    // (#1768), the designChooserSeen shape: without the stamp an account that
    // had just set the mode by hand would still be asked. Only when unset, so
    // a later change never moves the recorded answer.
    const before = await repo.getUserById(req.userId);
    if (before && !before.simpleModePromptSeen) patch.simpleModePromptSeen = new Date().toISOString();
  }

  /* The per-user design (#1186). An ALLOWLIST test against the very list the
     picker rendered, so an id this build has never heard of — or one that is
     registered but not `enabled` in production — is refused rather than put on
     <html data-design>. Its own error code, like the three above.

     A DEMO may set it (#427), unlike the avatar and the password: the chooser
     has to work for a visitor trying the app, and a design is a rendering
     preference that costs nothing and discloses nothing. Said explicitly
     because the neighbouring routes refuse a demo and the asymmetry would
     otherwise read as an oversight (.claude/rules/guest-demo-accounts.md). */
  if (body.design !== undefined) {
    if (!designSelectable(body.design)) return res.status(400).json({ error: 'invalid_design' });
    patch.design = body.design;
    // One extra read, only on a design change: whether the chooser was ever
    // answered decides the stamp below.
    const before = await repo.getUserById(req.userId);
    // A pick on Konto IS an answer to the chooser (#1202). Without the stamp an
    // account that had never answered it would go on resolving to the face —
    // accountDesign() only honours a stored design once the chooser has been
    // answered — so the pick would be saved and not worn. Only when unset: a
    // pick never re-arms or silences a LATER run of the chooser.
    if (before && !answeredChooser(before)) patch.designChooserSeen = DESIGN_CHOOSER_REVISION;
  }

  // Nothing recognised: answer the current record rather than writing an empty
  // patch, so an unknown field is a no-op instead of a 400 the UI can't explain.
  const user = Object.keys(patch).length
    ? await repo.updateUser(req.userId, patch)
    : await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  res.json(meProjection(user));
});

/* ------------------------- profile picture (#841) -------------------------- */

/*
 * An account's profile picture is a '/uploads/<key>.webp' path on the user row —
 * the same storage seam and the same auth-gated /uploads mount a game cover uses,
 * so nothing new has to be served and no second upload path exists.
 *
 * STATED DELIBERATELY, because it is a real disclosure decision rather than an
 * omission: /uploads sits behind uploadGate (lib/app.js), which admits ANY
 * authenticated account — it is not tenant-private. That is the right level for a
 * profile picture, since the profile it belongs to already requires a login. But
 * with DEMO_ENABLED on, "any authenticated account" includes anyone who mints a
 * demo in a single request. This is exactly the exposure every game cover has
 * had since #129, and it is why the avatar is re-encoded rather than stored as
 * uploaded (lib/avatar.js).
 */

// Cap on one batch resolution below. Bounds the query rather than the caller: a
// round with more members than this simply resolves in two requests.
const AVATAR_BATCH_MAX = 200;

// Read the account once and refuse a demo (#427) BEFORE multer buffers anything
// and long before the decoder runs — a demo has no friends and no profile
// audience, so a picture buys it nothing, while allowing it would turn an
// unregistered visitor into an anonymous image host whose output every logged-in
// account can fetch (.claude/rules/guest-demo-accounts.md). The account screen
// hides the control in the demo branch; this is the enforcement behind it.
async function loadNonDemoAccount(req, res, next) {
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  if (user.demo === true) return res.status(403).json({ error: 'demo_account' });
  req.account = user;
  next();
}

// multer's cap fires before a single byte is decoded, which is the entire reason
// the avatar instance carries a smaller one than the cover instance. Reported
// under its own code so the toast can state the limit instead of "something went
// wrong" — the one upload failure a user can actually act on.
const receiveAvatar = (req, res, next) => avatarUpload.single('avatar')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'avatar_too_large' });
  // A client that hung up mid-upload is not an instance fault (#1657).
  if (clientAborted(req)) return undefined;
  return next(err);
});

router.post('/me/avatar', accounts.requireUser, loadNonDemoAccount, receiveAvatar, async (req, res) => {
  // Sniff + re-encode + persist. A null covers both "did not sniff as an image"
  // and "did not decode as one" — the same answer to the uploader — and in
  // neither case has anything been written.
  const stored = await saveAvatar(req.file);
  if (!stored) return res.status(400).json({ error: 'invalid_image' });

  const previous = req.account.avatar || null;
  const updated = await repo.updateUser(req.userId, { avatar: stored });
  if (!updated) {
    // The account was erased between the read above and this write. Free the
    // object we just wrote rather than orphaning it — nothing references it.
    await storage.remove(stored);
    return res.status(401).json({ error: 'invalid_token' });
  }
  // Reference first, bytes second — the ordering takedownImage and eraseAccount
  // use, so a failed delete can never leave the row pointing at a missing
  // object. Replacing a picture frees the one it replaced (#280); the guard is
  // for the degenerate case of the storage backend handing back the same key.
  if (previous && previous !== stored) await storage.remove(previous);
  res.json(meProjection(updated));
});

// Deliberately NOT demo-gated, unlike the upload: a demo can hold no picture, so
// this is a no-op for one, and refusing an idempotent removal would only make
// the account screen have to special-case a button that already does nothing.
router.delete('/me/avatar', accounts.requireUser, async (req, res) => {
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  const previous = user.avatar || null;
  const updated = await repo.updateUser(req.userId, { avatar: null });
  if (!updated) return res.status(401).json({ error: 'invalid_token' });
  if (previous) await storage.remove(previous);
  res.json(meProjection(updated));
});

// Resolve account ids the caller already holds to their picture paths, so a
// round screen can render a linked seat's photo WITHOUT the round read growing a
// piece of the users table (#841 §3). Denormalising the path onto the seat was
// rejected for two reasons that outlive the perf argument: it goes stale the
// moment the account changes its picture, and it copies a photo of a person into
// another tenant's stored data, which Art. 17 erasure would then have to sweep
// tenants the account never belonged to.
//
// Authorization is deliberately no narrower than /uploads already is: any
// authenticated account may resolve any id it can NAME, and ids are opaque, so
// this discloses nothing the caller could not already fetch by holding the path.
router.get('/avatars', accounts.requireUser, async (req, res) => {
  const ids = String(req.query.ids || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (!ids.length) return res.json({ avatars: {} });
  if (ids.length > AVATAR_BATCH_MAX) return res.status(400).json({ error: 'too_many_ids' });
  res.json({ avatars: await repo.getUserAvatars(ids) });
});

// Acknowledge the current Nutzungsbedingungen revision (#521) — what dismissing
// the change banner calls.
//
// It takes NO body: the server decides the value, so a client cannot claim to
// have accepted a revision that does not exist (nor pin itself to an old one to
// keep the banner up). This only records that the notice was seen — §11 informs,
// it does not gate the app, so nothing anywhere refuses a caller who is behind.
//
// A demo account is not special-cased: it is created with the current revision,
// so it can never be behind, and writing the field again is a harmless no-op.
router.post('/accept-terms', accounts.requireUser, async (req, res) => {
  const user = await repo.updateUser(req.userId, { acceptedTermsRevision: TERMS_REVISION });
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  res.json(meProjection(user));
});

// Acknowledge the current „Was ist neu" revision (#741) — what OPENING the /neu
// screen calls. Visiting the page IS the acknowledgement, exactly like the terms
// banner's dismiss button; there is no separate control to click.
//
// It takes NO body, for the same reason accept-terms does not: the server reads
// `newsRevision()` from the shared list, so a client cannot stamp itself past an
// entry it never received, nor pin itself to an old revision to keep the dot lit.
//
// Note the one case this does not cover: a browser still running a CACHE-stale
// bundle (the shell is served cache-first) holds an older list, so opening /neu
// there stamps it to the server's newest revision including an entry its own
// bundle cannot render. That is the same trade accept-terms makes, and it lasts
// one navigation — a news entry ships with a release, which bumps the shell.
//
// Nothing gates on this value; the dot is a nudge, not a wall.
router.post('/news-seen', accounts.requireUser, async (req, res) => {
  const user = await repo.updateUser(req.userId, { lastSeenNewsRevision: newsRevision() });
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  res.json(meProjection(user));
});

/* Answering the first-start design chooser (#1186).

   ONE request for both halves — the pick and the seen-stamp — because two would
   leave a window in which the chooser has been answered and not recorded: a
   reload there shows it again, on top of the design it just applied.

   The REVISION is stamped server-side and never taken from the body, exactly as
   /news-seen stamps newsRevision(). A client choosing its own value could claim
   to have seen a run that does not exist and silence the chooser permanently —
   including the next one, which is the whole reason this is a revision rather
   than a boolean.

   `design` is optional: „Später entscheiden", Escape and a history Back all send
   nothing and mark it seen alone, which is what makes the promise in the copy
   ("it appears once") true. */
router.post('/design-chooser-seen', accounts.requireUser, async (req, res) => {
  const body = req.body || {};
  const patch = { designChooserSeen: DESIGN_CHOOSER_REVISION };
  const before = await repo.getUserById(req.userId);
  if (body.design !== undefined) {
    if (!designSelectable(body.design)) return res.status(400).json({ error: 'invalid_design' });
    patch.design = body.design;
  } else if (before) {
    // „Später entscheiden" keeps what the account is WEARING, and must write it
    // down (#1202): once the chooser is answered, accountDesign() honours the
    // stored design — which for every pre-flip account is a Klassisch it never
    // chose. Declining would otherwise silently undo the flip for that account.
    patch.design = accountDesign(before);
  }
  const user = await repo.updateUser(req.userId, patch);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  res.json(meProjection(user));
});

/* Answering the Start tab's one-time „Einfacher Modus" prompt (#1768), shaped
   like /design-chooser-seen: ONE request for the preference and the stamp, so
   a reload between two writes cannot show the prompt again over a mode it just
   switched on.

   The stamp is a TIMESTAMP rather than a revision string: the prompt is a
   one-time introduction with no planned second run, so "when it was answered"
   is the only thing worth keeping, and any non-empty value means answered. If a
   second run is ever wanted, that is the moment to switch to a revision (the
   designChooserSeen shape) — a timestamp cannot tell one run from the next.

   `simpleMode` is optional: „Alles behalten", the close button and any other
   dismissal send no body and record the answer alone. With one it is validated
   exactly as PATCH /me validates it. A demo may answer too (the client never
   shows it one, but a preference write costs nothing and discloses nothing —
   PATCH /me lets a demo set the mode for the same reason). */
router.post('/simple-mode-prompt-seen', accounts.requireUser, async (req, res) => {
  const body = req.body || {};
  const patch = { simpleModePromptSeen: new Date().toISOString() };
  if (body.simpleMode !== undefined) {
    const sm = parseSimpleModeBody(body.simpleMode);
    if (!sm) return res.status(400).json({ error: 'invalid_simple_mode_pref' });
    patch.simpleMode = sm;
  }
  const user = await repo.updateUser(req.userId, patch);
  if (!user) return res.status(401).json({ error: 'invalid_token' });
  res.json(meProjection(user));
});

/* --------------------------------- inbox ----------------------------------- */
// The generic per-user notification inbox (issue #207). Actionable items are
// written by later features (round invitations #207, friend requests #325); this
// slice ships the read/mark/dismiss surface the account UI drives. requireUser
// sets req.userId and every repo call scopes to it, so a caller only ever sees or
// mutates their OWN items — another user's item id is indistinguishable from a
// missing one (404). Reached on the module-level repo: the inbox is a global,
// un-scoped store (keyed by account id), so it is not on req.repo.

router.get('/inbox', accounts.requireUser, async (req, res) => {
  res.json({ items: await repo.listInbox(req.userId) });
});

router.post('/inbox/:id/read', accounts.requireUser, async (req, res) => {
  const item = await repo.markInboxRead(req.userId, req.params.id);
  if (!item) return res.status(404).json({ error: 'not_found' });
  res.json({ item });
});

router.delete('/inbox/:id', accounts.requireUser, async (req, res) => {
  const item = await repo.dismissInboxItem(req.userId, req.params.id);
  if (!item) return res.status(404).json({ error: 'not_found' });
  res.status(204).end();
});

module.exports = router;
