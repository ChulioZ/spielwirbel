---
paths:
  - "lib/oauth/**"
  - "lib/routes/oauth.js"
  - "lib/routes/connected-apps.js"
  - "lib/routes/mcp.js"
  - "lib/mcp/**"
  - "lib/repo/oauth-*.js"
  - "public/js/views-connect.js"
---
# The OAuth server in front of /mcp (#1898) — what is ours and what is the library's

`oidc-provider` does the protocol. What it does **not** do, and we must keep:

- **`consume()` must be atomic.** The library reads a code, then marks it used, as
  two steps; two simultaneous requests would both get tokens. `adapter.js` throws
  `InvalidGrant` for the loser, backed by a conditional write in both backends.
- **The interaction cookie ties a decision to the browser that started it.** The
  consent API is Bearer-authenticated (so no CSRF), but without the cookie check
  an attacker could start a request, send the `/connect/<uid>` link to someone
  signed in, and collect the code. Never let `requests/:uid` work on the uid alone.
- **Revoking deletes the grant AND its tokens; `verifyMcpToken` still re-reads the
  grant.** That read covers a refresh in flight during the disconnect, which can
  write a fresh token after the deletion. Don't drop it as redundant.
- **Registration is rebuilt; routes and authorize parameters are allowlists.**
  Never pass a client's metadata, an unknown path or parameter on to the library.
- **`/oauth/authorize` never redirects off this site itself.** The library sends
  request errors to the redirect address, and anyone may register one: a link to
  us became a link to any website. `build()` turns every such answer into
  `/connect/expired`; only a decision on the consent screen leaves.
- **Open registration is bounded by the sweep** (`UNUSED_CLIENT_MAX`), oldest
  first, not by refusing: a refusal would let one flood lock everybody out.
- **DPoP is off** because `/mcp` checks no proof. Turn on both or neither.
- **The app's own name is hostile text.** It is stripped of control and bidi
  characters, and shown next to the redirect host, the part a stranger can't fake.
- **`write` is the account holder's tick, not the client's ask.** A client that
  follows our 401 asks for `read` only, so both scopes are always up for decision;
  the ask only pre-ticks the box.

Anything that ends sessions must also call `oauth.revokeAllFor(userId)`.

## The tools behind it (`lib/mcp/`)

- **A round is reached only through `openRound`** (`tools.js`): it resolves shared
  rounds and hides running votes. A tool calling `getRound` itself loses both.
- **Answers are built field by field in `shape.js`**, never a stored object passed
  on, so a new stored field stays private until someone adds it there.
- **A write tool calls the app's own route** (`api.js`), never the repo: role,
  quota, badges and feed are then the UI's. `callApi` takes the identity from `ctx`
  and mounts only the routers listed there; keep its order equal to `lib/app.js`.
- **Two writes in one tool need `finishUp`**: "try again" after the first one
  succeeded makes the model create it twice.
- **Say a day through `days.js`**, with the caller's `timeZone`: a day logged by hand
  is stored as 20:00 local, which in America is the next day in UTC. A session
  without a recorded time is answered as a day, never with the stand-in hour.
- **A tool that creates something must refuse its own repeat**: clients call again
  after a timeout. `log_past_session` compares game, day and people (`playedAgain`
  overrides).
- **A read-only connection's `tools/list` leaves out the write tools; `wrap` is still
  the guard** for a call, so do not move the scope check into the listing.
- **Never let a tool guess a person.** An unknown or ambiguous name is a refusal
  listing the candidates with ids.
- **`cast_vote` takes no person.** The app's vote route accepts any seat's column
  (one phone goes round the table); an AI app speaks for its account only, so the
  seat is `ownSeat(ctx.userId)`. No tool returns a rating of a running vote, and
  the draw's silently dropped filters are reported (`filtersNotApplied`).
- **Batches are refused** (`lib/routes/mcp.js`): one request with hundreds of calls
  would cost the account's limit a single unit.
- **`/mcp` is outside the global limiter** and brings its own two. Per IP, only
  calls WITHOUT a valid token count: a hosted service's users share its addresses.
- **Usage is stored as sums per day and tool** (`mcp_usage`), with no account in it,
  so `ADMIN_EXCLUDE_TENANTS` applies when counting and cannot be applied later.
- **A new tool** needs its name in `tool-names.js`; `test/mcp.test.js`'s tenant
  test then goes red until the tool has its line there.

The library is ESM-only and loaded through `import()`; it is built once per
issuer + secret. Its session cookie is stripped on purpose: no session is kept, so
every connection needs a decision.

**Related:** `.claude/rules/accounts-mode-gate.md`,
`.claude/rules/trust-proxy-is-a-hop-count.md`,
`.claude/rules/security-middleware.md`.
