# Security Policy

## Project stage

This app runs **live in production** at <https://spielwirbel.app> (Railway,
managed PostgreSQL, TLS — see
[`docs/deploy-railway.md`](docs/deploy-railway.md)) on a token-first account
model with per-tenant data isolation ([`CLAUDE.md`](CLAUDE.md),
[`.claude/rules/tenancy-rls.md`](.claude/rules/tenancy-rls.md)).
**Public self-registration is open** — it went live on 2026-07-24, when
`AUTH_PASSWORD` was removed, so there is no shared-password gate in front of the
production instance and anyone can create an account. A bare local checkout
still defaults to no authentication (same as any self-hosted instance you run
without setting `AUTH_PASSWORD`) — that default is documented, not a bug, and
is expected to run on a trusted network if left as-is.

**A guest demo is enabled** (#427, live since 2026-07-27): a single
unauthenticated `POST /api/account/demo` mints a throwaway account with its own
tenant and returns a valid token pair — no e-mail, no password, no verification
step. The account is bounded (a live-demo ceiling plus a per-IP limiter), holds
no password identity, cannot send friend requests or round invitations, and is
purged automatically after 24 h.

Please keep this context in mind when assessing severity: treat this as a real,
internet-facing production service, open to the public, holding real user data
across many independent tenants. **Reaching the authenticated surface costs an
attacker nothing at all** — not even a self-service registration, since the demo
endpoint hands out working tokens to an anonymous caller. Anything exploitable
from inside an ordinary account should be assessed as reachable with no setup,
no identity and no rate-limited signup step in front of it.

Security issues especially relevant given the current architecture:

- **Cross-tenant data leakage** — one account/tenant seeing another's rounds,
  members, games, sessions, or cover images (see
  [`.claude/rules/tenancy-rls.md`](.claude/rules/tenancy-rls.md)). Round data is
  enforced by RLS; **uploaded bytes** are enforced separately, at
  `/uploads` (`lib/upload-access.js`, #955) — a way to fetch another tenant's
  cover **by key**, with any account including a guest demo, is in scope. Account
  profile pictures are deliberately readable by every signed-in account (#841,
  privacy policy §16) and are not a finding. Note that
  *aggregate* cross-tenant figures are published **by design** on the landing
  page and at `/entdecken` (`GET /api/stats/public`, and since #1732
  `GET /api/stats/public/more` with the top ten places and every past week's and
  month's winner), behind k-anonymity thresholds
  (`PUBLIC_STATS_MIN_*`, `lib/public-stats.js`) — a way to read those below the
  thresholds, or to attribute one of them to a particular tenant, is in scope;
  the published totals themselves are not.
- **The round chat** (#1781) and **session comments** (#1782,
  `…/sessions/:sid/messages`, the same router) — user-authored text shown to
  OTHER accounts. Reading or posting in a round's or a session's thread without
  access to that round (an
  outsider, a revoked grantee, another tenant), editing someone else's message,
  deleting one without being its author or the round's owner/co-owner, any way
  to make message text execute or render as markup, a link with a scheme other
  than http(s), or message text reaching the logs is in scope.
- **Direct messages** (#1783, `/api/account/messages`) — user-authored text
  between two accounts, reached ahead of the tenant gate and scoped to the
  caller by the route itself. Reading a conversation you are not part of,
  writing to someone who is not (or no longer) your friend, editing or deleting
  the other side's message, reaching it at all from a guest-demo account, or
  learning whether two other accounts ever talked is in scope, as is anything
  the round chat bullet above names.
- **Connecting AI apps** (#1898: `/oauth/*`, `/.well-known/oauth-*`, `/mcp` and
  `/api/account/connected-apps`). The first three are reachable without an
  account. In scope: getting a token without the account holder approving that app
  in their own browser, a code or token that works twice or after it was revoked,
  a code reaching an address the app did not register, a token doing more than was
  approved (a read-only one changing anything, or any one doing more than the
  account's role in that round allows), an `/mcp` token opening `/api` or a web session opening `/mcp`, one
  account's token reading another's data or the votes of a session still
  collecting them, and a code or token in the logs. That
  anyone can register an app, and choose the name it shows, is by design: the
  consent screen also shows where the answer goes.
- **The weekly quiz's answer key** (#743). `GET /api/quiz/sample` is public by
  design: one teaser question, without its answer, from games the week's scored
  questions do not use. Reading the answer to a **scored** question before
  answering it (from any endpoint, as any account), changing an answer once its
  result was shown, playing as a guest demo, or seeing the leaderboard entry of
  an account that is not a confirmed friend or that hid its numbers is in scope.
  A second registered account learning the key by playing first is a known
  limit of a shared weekly round, not a finding. `GET /api/quiz/archive` is
  public too and carries percentages only: an account id or name in it, a player
  count or any absolute count one could be read off, or the running week's
  choices, key or pick split, is in scope.
- **Abuse of the four write routes that sit OUTSIDE the auth gate.** Everything
  under `/api` is gated in `lib/app.js`, with deliberate exceptions mounted ahead
  of it. Four of them accept writes: `/api/account` (register, login, the demo);
  **`/api/contact`** (#224), the public contact form, which lets anyone store a
  submission in the operator's inbox (`repo.createContactNotice`, or
  `repo.createFeedback` for the feedback category) and mail the operator — getting
  submitted text rendered as markup rather than text in the panel or that mail,
  or reaching any other data through it, is in scope, while accepting anonymous
  submissions at all is by design; **`/api/vote`** — the shared vote link (#652), which lets an unauthenticated
  holder of a capability token **write** a participant's votes, so forging or
  guessing such a token, reaching a session other than the one it names, or
  escaping it into any other round data is in scope; and **`/api/client-error`**
  (#1149), which lets anyone put a browser fault report into a surface the
  **operator** reads with operator privileges. For that last one the in-scope
  findings are: getting any value past the closed payload allowlist in
  `lib/routes/client-error.js` (particularly text that the panel would render as
  markup rather than as `textContent`), evicting or otherwise reaching the
  *instance* warn/error buffer behind `GET /api/admin/logs`, or reaching any
  round, session or account data through it. That the endpoint accepts reports
  from unauthenticated callers at all is **by design** and is not a finding.
- **Round invite links** (`/join/<token>`, `POST /api/account/join`,
  `lib/routes/join.js`, #1515) — a capability token the round's owner shares,
  which lets any **signed-in** account that holds it join that round as an
  editor (demo accounts excepted). In scope: forging or guessing a token, joining a round other than the
  one it names, obtaining any role but editor or any seat but the one the owner
  chose, using a link after it was revoked, replaced, consumed or expired, or
  reaching the token through a log, an error report or a data export. That a
  link works for whoever holds it, until one of those ends it, is **by design**.
- **The per-design web manifest** (`GET /manifest.webmanifest?design=<id>`,
  `lib/web-manifest.js`, #1199) — a read route outside the gate, as open as the
  static file it stands in front of. It reads no account and no round; the id is
  checked against the instance's selectable designs, so the in-scope findings
  are reflecting any request input into the response, or getting a design that
  is not released on this instance (`enabled: false` in production) served.
- **The guide pages** (`GET /<lang>/<slug>`, e.g. `/de/was-spielen-wir-heute`,
  `lib/guide.js`, #1171) — nine read-only, server-rendered pages outside the
  gate and outside the global per-IP limiter (like `robots.txt`). They read no
  account and no round and interpolate no request input; the router answers only
  the nine exact paths and passes everything else to the SPA. In-scope findings
  are reflecting any request input into the response, or reaching anything but
  those nine documents through the route.
- Auth/session bypass — forging or replaying access/refresh tokens, the shared
  session cookie, or the `/uploads` cookie gate (see
  [`.claude/rules/accounts-mode-gate.md`](.claude/rules/accounts-mode-gate.md),
  [`.claude/rules/user-accounts.md`](.claude/rules/user-accounts.md)).
- Ways to read or write files outside the app's data directory (path
  traversal), including via the S3-compatible object-storage backend.
- Server-side request forgery (SSRF) through the add-game lookup providers or
  the BoardGameGeek collection import.
- Injection or remote code execution reachable from a request (including SQL
  injection against the Postgres backend).
- Leaking secrets (`SESSION_SECRET`, `DATABASE_URL`, S3/mailbox.org credentials) or
  another tenant's private data.
- Dependency vulnerabilities with a realistic exploitation path here.

## Supported versions

There are no tagged releases. Only the current `main` branch is supported; fixes
land there.

## Reporting a vulnerability

**Please report privately — do not open a public issue for a security problem.**

Use GitHub's **private vulnerability reporting**: go to the repository's
**Security** tab and click **"Report a vulnerability"**
([Security Advisories](https://github.com/ChulioZ/spielwirbel/security/advisories/new)).
This opens a private advisory visible only to you and the maintainers.

When reporting, please include:

- a description of the issue and its impact,
- steps to reproduce (a minimal proof of concept if possible),
- the affected file(s), route(s), or dependency, and
- any suggested fix or mitigation you have in mind.

This is a hobby project maintained in spare time, so responses are best-effort
rather than on a fixed SLA. We will acknowledge your report, work with you to
confirm and fix the issue, and credit you in the fix if you would like.
