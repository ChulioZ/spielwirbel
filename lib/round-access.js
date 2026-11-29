'use strict';

/*
 * Per-round role enforcement (issue #137) — THE one place a round-level action's
 * required role is decided. Mounted on /api/rounds/:rid in lib/app.js, AFTER
 * resolveRoundGrant (which has already re-scoped req.repo and set req.grant) and
 * BEFORE every round router, so no handler can forget the check.
 *
 * It sets req.roundRole — 'owner' when the caller reached the round by owning it
 * (no grant, which also covers legacy accounts-off mode), otherwise the grant's
 * normalized role — and refuses the request when that role cannot perform the
 * action this path maps to.
 *
 * WHY A TABLE RATHER THAN A GUARD PER HANDLER. Before this, "who may do what"
 * was four hand-placed `if (req.grant) → 403 not_owner` checks, and the model was
 * "a new round-level route is open to grantees unless someone remembers to add
 * one". #411 is what that costs: POST …/games/move-to resolved its targetRoundId
 * through the re-scoped repo, so a grantee could move a shared round's whole
 * shelf into any round the owner had. It shipped, ran in production, and was
 * found later. The default here is the other way round — see UNLISTED below.
 *
 * WHAT THIS IS NOT. It is a FLOOR, not the whole answer: a handler may still
 * narrow further when the decision depends on the request rather than on the
 * role alone. Three do, and all three read the same capability table rather than
 * testing req.grant for truthiness:
 *   - DELETE …/shares/:userId — any grantee may remove their OWN share (leaving),
 *     only 'round.shares.manage' may remove someone else's.
 *   - PATCH …/members/:mid — name and colour are an ordinary write; the userId
 *     link needs 'member.link'.
 *   - DELETE …/sessions/:sid — discarding a session whose voting is still RUNNING
 *     (neither done nor cancelled) is an ordinary write; deleting one that has
 *     resolved either way needs 'session.delete' (#857).
 * That is the difference between "this route costs role X" (here) and "this
 * request costs role X" (there), and only the first can live in a table.
 */

const { normalizeRole, can } = require('../public/js/round-roles');

// Methods that change something. GET/HEAD/OPTIONS are not gated: resolveRoundGrant
// has already bounded the request to exactly the granted round, and every role in
// the ladder may read it, so an unlisted GET leaks nothing. Gating reads would
// also turn a typo'd path into a 403 instead of a 404 for the round's own owner.
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// `capability` is the name looked up in public/js/round-roles.js. 'round.write'
// is the ordinary case and is deliberately absent from that file's CAPABILITY_ROLE
// map, so it resolves to the default floor (editor) — naming it here anyway keeps
// every route's requirement stated rather than implied by omission.
//
// Paths are relative to the /api/rounds/:rid mount, `:param` matches one segment.
// Listed literals-first so a literal can never be shadowed by a param pattern.
const ROUTE_ROLES = [
  // The round itself.
  ['PATCH', '/', 'round.edit'],
  ['DELETE', '/', 'round.delete'],

  // Sharing. PATCH changes a grantee's role; DELETE also covers a grantee
  // leaving on their own, which the handler allows below the floor named here.
  ['PATCH', '/shares/:userId', 'round.shares.manage'],
  ['DELETE', '/shares/:userId', 'round.write'],
  // Invite links (#1515) hand out access, so minting and revoking one is the
  // same act as managing a share.
  ['POST', '/invite-links', 'round.shares.manage'],
  ['DELETE', '/invite-links/:slot', 'round.shares.manage'],

  // Shelf.
  ['POST', '/games/move-to', 'games.moveOut'],
  ['POST', '/games/copy-to', 'games.copyOut'],
  // Bulk shelf tidying (#832). Each costs exactly what its single-game
  // counterpart costs — retiring is an ordinary write, deleting takes a game's
  // whole rating history with it — because doing one of them to twenty games at
  // once changes the scale, not the kind of act.
  ['POST', '/games/bulk-retire', 'round.write'],
  ['POST', '/games/bulk-owners', 'round.write'],
  ['POST', '/games/bulk-tags', 'round.write'],
  ['POST', '/games/bulk-delete', 'game.delete'],
  ['POST', '/games/provider-info', 'round.write'],
  ['POST', '/games', 'round.write'],
  ['POST', '/games/import', 'round.write'],
  ['PATCH', '/games/:gid', 'round.write'],
  ['DELETE', '/games/:gid', 'game.delete'],
  ['POST', '/games/:gid/cover/provider', 'round.write'],
  ['PUT', '/games/:gid/expansions', 'round.write'],
  ['POST', '/games/:gid/retire', 'round.write'],
  ['POST', '/games/:gid/complete', 'round.write'],
  ['POST', '/games/:gid/wish', 'round.write'],
  ['POST', '/games/:gid/guest-game', 'round.write'],
  ['PUT', '/games/:gid/loan', 'round.write'],
  ['DELETE', '/games/:gid/loan', 'round.write'],
  ['POST', '/games/:gid/acquire-expansion', 'round.write'],

  // Seats.
  ['POST', '/members', 'round.write'],
  ['PATCH', '/members/:mid', 'round.write'],
  // Retiring a seat (#1006) is the same class as editing its name: reversible,
  // changes nothing about who may reach the round, and undoable from the
  // member's own page. Deleting one is not — it is the only act in this file
  // that removes a row outright, so it sits with the destructive four.
  ['POST', '/members/:mid/retire', 'round.write'],
  ['DELETE', '/members/:mid', 'round.delete'],

  // Sessions. Everything about running one is an ordinary write — a co-player
  // starting, voting in, closing or finishing the evening is the whole point of
  // sharing a round. Only destroying a finished one is held back.
  ['POST', '/sessions', 'round.write'],
  // Importing a play history (#1665) is logging many past sessions at once —
  // the same act as logging one, so the same floor. It also adds seats and
  // games, which an editor may do one at a time anyway.
  ['POST', '/sessions/import', 'round.write'],
  // The FLOOR only. One path carries two acts — discarding a running vote and
  // deleting a played evening — and they are told apart by the session's state,
  // which a table keyed on the path cannot see. The handler narrows (#857).
  ['DELETE', '/sessions/:sid', 'session.discard'],
  ['POST', '/sessions/:sid/votes/:pid', 'round.write'],
  ['POST', '/sessions/:sid/close', 'round.write'],
  ['POST', '/sessions/:sid/vote-link', 'round.write'],
  // Drawing that same link as a QR code mints it, so it costs exactly what
  // minting costs — never less (#1170).
  ['POST', '/sessions/:sid/vote-link/qr', 'round.write'],
  ['POST', '/sessions/:sid/results', 'round.write'],
  ['POST', '/sessions/:sid/choice', 'round.write'],
  ['POST', '/sessions/:sid/finish', 'round.write'],
  // Re-dating a finished session (#1616) is correcting the record of running
  // it, so it costs what finishing it costs.
  ['PATCH', '/sessions/:sid/date', 'round.write'],
  // The evening's photo (#1774) — part of recording it, like its points.
  ['PUT', '/sessions/:sid/photo', 'round.write'],
  ['DELETE', '/sessions/:sid/photo', 'round.write'],
  // A finished session's points (#1630) are part of the same record.
  ['PUT', '/sessions/:sid/scores', 'round.write'],
  ['PUT', '/sessions/:sid/duration', 'round.write'],
  ['PUT', '/sessions/:sid/verdicts/:pid', 'round.write'], // #1838, like a vote
  ['POST', '/sessions/:sid/cancel', 'round.write'],
  // Multi-table (#796). Both are running a session — computing the split the
  // group is standing around, and turning it into the evening's tables — so both
  // cost the same floor every other session route does.
  ['POST', '/sessions/:sid/tables', 'round.write'],
  ['POST', '/sessions/:sid/split', 'round.write'],
  ['DELETE', '/sessions/:sid/games/:gid', 'round.write'],
  // Taking a person out of a session (#1538) is running the evening, like
  // removing a game from it.
  ['DELETE', '/sessions/:sid/people/:pid', 'round.write'],
  // …and putting them back (#1655) costs exactly the same.
  ['POST', '/sessions/:sid/people/:pid/restore', 'round.write'],

  // Chronik.
  ['DELETE', '/activities/:aid', 'activity.delete'],

  // Colour marker (#1187). An ordinary round write: choosing the round's colour
  // is the same kind of act as renaming it.
  ['PATCH', '/marker', 'round.write'],

  // The draw boost (#1777). The floor anyone who can draw clears, like saved
  // filters: it shapes the draw, and it cannot name who it favours — the numbers
  // decide that — so an editor switching it on cannot tilt it towards themselves.
  ['PATCH', '/draw-boost', 'round.write'],
  ['PATCH', '/measured-playtime', 'round.write'],

  // The group challenge (#1779): a goal the whole table plays towards, set and
  // ended like the other round settings an editor already manages.
  ['POST', '/challenge', 'round.write'],
  ['DELETE', '/challenge', 'round.write'],

  // Tags.
  ['POST', '/tags', 'round.write'],
  // Listed BEFORE the parameterised sibling, exactly as the router registers it:
  // `/tags/:tagId` compiles to `^/tags/[^/]+/?$`, which already matches
  // `/tags/order`, so reordering would be granted implicitly by a pattern that
  // is not about it. Stating it keeps the table readable as the answer to "what
  // does this route cost" and survives `/tags/:tagId` ever being narrowed.
  ['PATCH', '/tags/order', 'round.write'],
  ['PATCH', '/tags/:tagId', 'round.write'],
  ['DELETE', '/tags/:tagId', 'round.write'],

  // Saved session filters (#1328). Anyone who can draw in the round may name,
  // rename, reorder and delete its filters — the same floor as the draw itself.
  // `/filters/order` listed before its parameterised sibling, as `/tags/order`.
  ['POST', '/filters', 'round.write'],
  ['PATCH', '/filters/order', 'round.write'],
  ['PATCH', '/filters/:fid', 'round.write'],
  ['DELETE', '/filters/:fid', 'round.write'],

  // Recommendations. The GET is ungated like every other read; dismissing a
  // suggestion and taking it back are ordinary round writes — a co-player saying
  // "not this one" is the same kind of act as adding a game (#782).
  ['POST', '/recommendations/dismissed', 'round.write'],
  ['DELETE', '/recommendations/dismissed/:externalId', 'round.write'],

  // Round chat (#1781). Every grant role may post and mark the thread read —
  // talking about the round is the point of sharing it. Both PATCH and DELETE
  // are FLOORS: the handler narrows editing to the author, and deleting someone
  // else's message to 'chat.moderate' (co-owner). `/messages/read` is listed
  // before its parameterised sibling, as `/tags/order` is.
  ['POST', '/messages', 'round.write'],
  ['POST', '/messages/read', 'round.write'],
  // Wiping one person's messages from the round is moderation outright, so
  // the table states it — no handler narrowing behind it.
  ['DELETE', '/messages/by-author/:mid', 'chat.moderate'],
  ['PATCH', '/messages/:mid', 'round.write'],
  ['DELETE', '/messages/:mid', 'round.write'],
  // Session comments (#1782) — the same router and the same floors, for one
  // session. No by-author route here: the flood clean-up is round-wide.
  ['POST', '/sessions/:sid/messages', 'round.write'],
  ['POST', '/sessions/:sid/messages/read', 'round.write'],
  ['PATCH', '/sessions/:sid/messages/:mid', 'round.write'],
  // Registered on the session path because the router is shared; its handler
  // answers 404 there (the clean-up is round-wide). Stated so it is not open.
  ['DELETE', '/sessions/:sid/messages/by-author/:mid', 'chat.moderate'],
  ['DELETE', '/sessions/:sid/messages/:mid', 'round.write'],

  // Provider lookup — only the bulk import writes.
  ['POST', '/lookup/import', 'round.write'],
];

// '/games/:gid/retire' -> /^\/games\/[^/]+\/retire\/?$/
function toPattern(path) {
  if (path === '/') return /^\/?$/;
  const body = path
    .split('/')
    .slice(1)
    .map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^/${body}/?$`);
}

const COMPILED = ROUTE_ROLES.map(([method, path, capability]) => ({
  method, path, capability, pattern: toPattern(path),
}));

// The capability a request needs, or null when nothing in the table claims it.
function capabilityFor(method, path) {
  const hit = COMPILED.find((r) => r.method === method && r.pattern.test(path));
  return hit ? hit.capability : null;
}

function requireRoundRole(req, res, next) {
  // No grant means the caller owns this round (resolveRoundGrant only sets one
  // for a grantee), so they may do everything in it by definition. That is also
  // what keeps legacy/accounts-off mode byte-for-byte unchanged: req.userId is
  // undefined there, no grant is ever resolved, and every request lands here.
  req.roundRole = req.grant ? normalizeRole(req.grant.role) : 'owner';
  if (!req.grant) return next();

  if (!MUTATING.has(req.method)) return next();

  // UNLISTED = REFUSED. This is the whole point of the file: a round-level route
  // added tomorrow is closed to grantees until someone states what it costs,
  // rather than being open until someone remembers to guard it (#411). The
  // failure mode is a visible 403 on a new feature, not a silent escape — and
  // test/round-roles.test.js asserts every mutating route is listed, so the
  // reminder arrives as a red suite rather than as a bug report.
  const capability = capabilityFor(req.method, req.path);
  if (!capability || !can(req.roundRole, capability)) {
    return res.status(403).json({ error: 'not_owner' });
  }
  return next();
}

module.exports = { requireRoundRole, capabilityFor, ROUTE_ROLES, COMPILED };
