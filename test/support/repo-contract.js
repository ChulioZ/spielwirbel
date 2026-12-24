'use strict';

const { MEMBER_COLORS } = require('../../public/js/member-colors');

/*
 * The data-access-layer contract (issue #127), as a backend-parameterized suite.
 * Both backends must satisfy it identically: test/repo.test.js runs it against
 * the JSON backend, test/repo.postgres.test.js against PostgreSQL. Keeping it in
 * one place is what proves the Postgres backend is a faithful drop-in — the same
 * assertions, same expected shapes, against each implementation.
 *
 * Tenancy (#136): every round-scoped method takes the caller's tenant first.
 * The suite runs everything as tenant T (deliberately not 'default', so nothing
 * passes by accident of the schema default) and probes isolation as OTHER — a
 * wrong-tenant call must look exactly like not-found.
 *
 * Exported as a function taking the repo module (so it doesn't pick a backend
 * itself). It is under test/ so `node --test` may load it standalone; it
 * registers no tests until called, so that run is a harmless no-op.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
// The real cutoff, not a copy — a hand-written date here would pass against a
// backend using a different one (.claude/rules/shared-constants-across-the-stack.md).
const { COVER_BACKFILL_BEFORE } = require('../../lib/repo/corpus-backfill');
// The real curve, so the histogram is checked against what the app actually
// prints rather than against a hand-copied expectation of it (#914).
const { scoreTally } = require('../../public/js/vote-score');
// The real field set and the real pool predicate, so the import is checked
// against what the app actually stores and draws with rather than against a
// hand-copied expectation of it (#921).
const { PROVIDER_INFO_FIELDS } = require('../../public/js/provider-info-fields');
const { fitsPlayerCount } = require('../../public/js/draw-pool');
const { markerIndexFromId } = require('../../public/js/round-marker');
// The offered design ids the #1201 tile is keyed by — required, never hand-copied.
const { selectableDesignIds } = require('../../public/js/designs');
// The „Einfacher Modus" feature list (#1646) — the per-feature figures are keyed by it.
const { SIMPLE_MODE_FEATURES } = require('../../public/js/simple-mode');

// A fresh identifier per call, so a suite run against a PERSISTENT database
// can't collide with an earlier run's rows. Uses crypto rather than
// Math.random(): these feed account fields (e-mail, username), and CodeQL
// rightly flags `js/insecure-randomness` when a weak source reaches one — the
// randomness is not load-bearing here, but a scanner cannot know that, and a
// secure source costs nothing.
const uniq = () => `u${crypto.randomBytes(6).toString('hex')}`;

const T = 'tenant-a';
const OTHER = 'tenant-b';

module.exports = function repoContract(repo) {
  async function freshRound(over = {}) {
    return repo.createRound(T, { name: 'R', members: ['Alice', 'Bob'], importFromRoundId: null, ...over });
  }

  const gameFields = (over = {}) => ({
    title: 'A', minPlayers: 1, maxPlayers: 4, image: null, source: null, ...over,
  });

  test('createRound mints ids and getRound round-trips it', async () => {
    const created = await repo.createRound(T, { name: 'Spielrunde', members: ['Ann', 'Bo'] });
    assert.match(created.id, /^[0-9a-f]{16}$/);
    assert.equal(created.members.length, 2);
    assert.ok(created.members.every((m) => /^[0-9a-f]{16}$/.test(m.id)));
    assert.deepEqual(created.games, []);
    assert.equal(created.background, null);
    // The tenant is scoping metadata, not payload.
    assert.equal('tenantId' in created, false);

    const fetched = await repo.getRound(T, created.id);
    assert.deepEqual(fetched, created);
  });

  // #421: the creator's seat. The absent-key half is the fragile part — a
  // Postgres default or a `userId: null` on the typed members would drift the
  // two backends apart (see .claude/rules/postgres-backend.md).
  test('createRound links ONLY the owner seat, and puts it first', async () => {
    const withOwner = await repo.createRound(T, {
      name: 'Seated', members: ['Ann', 'Bo'], owner: { name: 'chulio', userId: 'user-1' },
    });
    assert.equal(withOwner.members.length, 3);
    assert.deepEqual(withOwner.members.map((m) => m.name), ['chulio', 'Ann', 'Bo']);
    assert.equal(withOwner.members[0].userId, 'user-1');
    assert.equal('userId' in withOwner.members[1], false);
    assert.equal('userId' in withOwner.members[2], false);
    // The order has to survive a re-read, not just the create's return value.
    const fetched = await repo.getRound(T, withOwner.id);
    assert.deepEqual(fetched.members, withOwner.members);

    // Without an owner, a member is byte-identical to pre-#421: { id, name }.
    const plain = await repo.createRound(T, { name: 'Unseated', members: ['Ann'] });
    assert.deepEqual(Object.keys(plain.members[0]).sort(), ['id', 'name']);

    // #841: the HOME summary carries the link too, so the home screen's member
    // chips resolve the same profile pictures the round screen does. Asserted
    // here rather than in the summary case above because this is the only
    // fixture that produces a linked seat — and the absent-key half is what a
    // wrong jsonb_exists() would break silently, leaving home showing initials
    // for someone every other screen shows a photo of.
    const summary = (await repo.listRoundSummaries(T)).find((x) => x.id === withOwner.id);
    assert.equal(summary.members[0].userId, 'user-1');
    assert.equal('userId' in summary.members[1], false);
  });

  test('getRound returns a snapshot: mutating it does not change the store', async () => {
    const round = await freshRound();
    const snap = await repo.getRound(T, round.id);
    snap.name = 'HACKED';
    snap.members.push({ id: 'x', name: 'Injected' });

    const again = await repo.getRound(T, round.id);
    assert.equal(again.name, 'R');
    assert.equal(again.members.length, 2);
  });

  test('getRoundMeta carries identity/members/config but no games or sessions', async () => {
    const round = await freshRound({ name: 'Meta' });
    await repo.createGame(T, round.id, gameFields());
    await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: ['x'], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    const meta = await repo.getRoundMeta(T, round.id);
    assert.equal(meta.name, 'Meta');
    assert.deepEqual(meta.members.map((m) => m.name), ['Alice', 'Bob']);
    assert.equal(meta.background, null);
    // The whole point: the heavy collections are NOT part of the read.
    assert.equal('games' in meta, false);
    assert.equal('sessions' in meta, false);
    // Absent-key parity with getRound: config keys appear only once written.
    assert.equal('tags' in meta, false);
    await repo.addTag(T, round.id, 'Koop', null);
    const again = await repo.getRoundMeta(T, round.id);
    assert.equal(again.tags.length, 1);

    // Snapshot semantics + isolation, like every other read.
    again.members.push({ id: 'x', name: 'Injected' });
    assert.equal((await repo.getRoundMeta(T, round.id)).members.length, 2);
    assert.equal(await repo.getRoundMeta(OTHER, round.id), null);
    assert.equal(await repo.getRoundMeta(T, 'missing'), null);
  });

  test('getSession/getGame fetch one entity; wrong round or tenant is not-found', async () => {
    const round = await freshRound();
    const decoy = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Solo' }));
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [game.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    const s = await repo.getSession(T, round.id, session.id);
    assert.deepEqual(s.gameIds, [game.id]);
    const g = await repo.getGame(T, round.id, game.id);
    assert.equal(g.title, 'Solo');

    // A guessed id under the WRONG round (or tenant) must read as missing —
    // the routes' 404 distinction depends on it.
    assert.equal(await repo.getSession(T, decoy.id, session.id), null);
    assert.equal(await repo.getGame(T, decoy.id, game.id), null);
    assert.equal(await repo.getSession(OTHER, round.id, session.id), null);
    assert.equal(await repo.getGame(OTHER, round.id, game.id), null);
    assert.equal(await repo.getSession(T, round.id, 'missing'), null);
    assert.equal(await repo.getGame(T, round.id, 'missing'), null);

    // Snapshots: mutating the returned entity never touches the store.
    s.gameIds.push('hacked');
    assert.deepEqual((await repo.getSession(T, round.id, session.id)).gameIds, [game.id]);
  });

  test('getRound returns null for a missing round; deleteRound reports found/again', async () => {
    assert.equal(await repo.getRound(T, 'nope'), null);
    const round = await freshRound();
    assert.deepEqual(await repo.deleteRound(T, round.id), { images: [] });
    assert.equal(await repo.deleteRound(T, round.id), null);
    assert.equal(await repo.getRound(T, round.id), null);
  });

  // #280: the games cascade away with the round, so their cover paths are only
  // knowable here — an unreported one is an object nothing can ever reach again.
  test('deleteRound reports its games\' cover images, deduped', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ title: 'A', image: '/uploads/a.jpg' }));
    await repo.createGame(T, round.id, gameFields({ title: 'B', image: '/uploads/b.jpg' }));
    // A second game on the same cover (as an imported round produces) must be
    // reported once, so the route deletes the object once.
    await repo.createGame(T, round.id, gameFields({ title: 'C', image: '/uploads/a.jpg' }));
    await repo.createGame(T, round.id, gameFields({ title: 'D' })); // no cover
    // Retired games hold a cover too — they must not be missed.
    const retired = await repo.createGame(T, round.id, gameFields({ title: 'E', image: '/uploads/e.jpg' }));
    await repo.retireGame(T, round.id, retired.id, true);

    const out = await repo.deleteRound(T, round.id);
    assert.deepEqual(
      [...out.images].sort(),
      ['/uploads/a.jpg', '/uploads/b.jpg', '/uploads/e.jpg']
    );
  });

  test('listRoundSummaries computes the home-screen shape without child payloads', async () => {
    const round = await freshRound({ name: 'Sommerrunde' });
    const [alice, bob] = round.members;
    const active = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    // Both archives are excluded from gameCount (#250) — it must match what a
    // createRound import would copy.
    const retired = await repo.createGame(T, round.id, gameFields({ title: 'Old' }));
    await repo.retireGame(T, round.id, retired.id, true);
    const done = await repo.createGame(T, round.id, gameFields({ title: 'Done' }));
    await repo.completeGame(T, round.id, done.id, true);

    await repo.createSession(T, round.id, {
      createdAt: '2026-01-01T10:00:00.000Z', gameIds: [active.id], votes: {},
      chosenGameId: active.id, chosenAt: 't', finished: true, finishedAt: 't',
      winnerIds: [bob.id, alice.id, 'ghost'], cancelled: false, cancelledAt: null, done: true,
    });
    const stillVoting = await repo.createSession(T, round.id, {
      createdAt: '2026-01-02T10:00:00.000Z', gameIds: [active.id], votes: {},
      chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
      winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    const summaries = await repo.listRoundSummaries(T);
    const s = summaries.find((x) => x.id === round.id);
    assert.deepEqual(s, {
      id: round.id,
      name: 'Sommerrunde',
      members: [
        { id: alice.id, name: 'Alice' },
        { id: bob.id, name: 'Bob' },
      ],
      memberCount: 2,
      gameCount: 2,
      sessionCount: 2,
      playedCount: 1,
      background: null,
      // Stamped at creation (#1187), and carried by the summary because the
      // home tile paints from it.
      marker: markerIndexFromId(round.id),
      lastPlayed: {
        gameTitle: 'Catan',
        // winnerIds order preserved; the unknown id is dropped, not blanked.
        winnerNames: ['Bob', 'Alice'],
        at: '2026-01-01T10:00:00.000Z',
      },
      // The second session above is still collecting votes, so it rides along
      // for the home resume zone (#842). The finished one does not.
      openSessions: [{
        id: stillVoting.id, stage: 'voting', at: '2026-01-02T10:00:00.000Z',
        gameTitle: null, image: null,
      }],
    });
    // Counts must be real numbers on both backends (the Postgres count()
    // bigint-as-string trap, #288).
    assert.equal(typeof s.gameCount, 'number');
    assert.equal(typeof s.playedCount, 'number');
    // Absent-key parity: no member ever had a color written, so the key is
    // absent (not null/undefined) — a color set later must then appear.
    assert.equal('color' in s.members[0], false);
    await repo.updateMember(T, round.id, alice.id, { color: '#d85a30' });
    const again = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.deepEqual(again.members[0], { id: alice.id, name: 'Alice', color: '#d85a30' });
  });

  test('createMember appends a seat to an existing round; unknown round/tenant is null; parity holds', async () => {
    const round = await freshRound(); // members: Alice, Bob
    const before = (await repo.getRound(T, round.id)).members.length;

    const plain = await repo.createMember(T, round.id, { name: 'Charlie' });
    assert.match(plain.id, /^[0-9a-f]{16}$/);
    // No color/userId written -> those keys are ABSENT, not null (jsonb parity).
    assert.deepEqual(plain, { id: plain.id, name: 'Charlie' });

    const linked = await repo.createMember(T, round.id, { name: 'Dana', userId: 'acct-1', color: '#123456' });
    assert.equal(linked.userId, 'acct-1');
    assert.equal(linked.color, '#123456');

    // Both land in the round, appended after the originals, in order.
    const members = (await repo.getRound(T, round.id)).members;
    assert.equal(members.length, before + 2);
    assert.deepEqual(members.slice(-2).map((m) => m.name), ['Charlie', 'Dana']);

    // Missing round, or another tenant's round, is null (indistinguishable).
    assert.equal(await repo.createMember(T, 'nope', { name: 'X' }), null);
    assert.equal(await repo.createMember(OTHER, round.id, { name: 'X' }), null);
  });

  /* #1006. The whole requirement is that retiring touches NOTHING else, so the
     assertion is a deep-equal of the round with the two flags subtracted rather
     than a spot-check of a field or two. */
  test('retireMember sets the two flags and changes nothing else; restoring clears them', async () => {
    const round = await freshRound();
    const alice = (await repo.getRound(T, round.id)).members[0];
    const strip = (r) => JSON.stringify({
      ...r,
      members: r.members.map((m) => { const x = { ...m }; delete x.retired; delete x.retiredAt; return x; }),
      activities: undefined,
    });
    const before = strip(await repo.getRound(T, round.id));

    const out = await repo.retireMember(T, round.id, alice.id, true);
    assert.equal(out.retired, true);
    assert.match(out.retiredAt, /^\d{4}-\d{2}-\d{2}T/);
    const after = await repo.getRound(T, round.id);
    assert.equal(strip(after), before, 'retiring must leave every other field byte-identical');
    assert.equal(after.members[0].retired, true);

    const back = await repo.retireMember(T, round.id, alice.id, false);
    assert.equal(back.retired, false);
    assert.equal(back.retiredAt, null);

    assert.equal(await repo.retireMember(T, round.id, 'nope', true), null);
    assert.equal(await repo.retireMember(OTHER, round.id, alice.id, true), null);

    const acts = await repo.listActivities(T, round.id);
    assert.ok(acts.some((a) => a.type === 'member_retired' && a.name === 'Alice'));
    assert.ok(acts.some((a) => a.type === 'member_restored' && a.name === 'Alice'));
  });

  /* The colour FREEZE is the non-obvious half: an unset avatar colour is derived
     from the seat's POSITION, so removing a row silently re-colours everyone
     after it on every screen, historical ones included. */
  test('deleteMember removes the seat and freezes the colours that would have shifted', async () => {
    const round = await freshRound(); // Alice, Bob
    await repo.createMember(T, round.id, { name: 'Charlie' });
    const before = (await repo.getRound(T, round.id)).members;
    assert.equal(before.length, 3);
    // Nobody has picked a colour, so all three are position-derived.
    assert.ok(before.every((m) => !('color' in m)), 'fixture must start with derived colours');

    assert.equal(await repo.deleteMember(T, round.id, before[0].id), true);
    const after = (await repo.getRound(T, round.id)).members;
    assert.deepEqual(after.map((m) => m.name), ['Bob', 'Charlie']);
    // Bob was at index 1 and Charlie at 2; both keep those swatches.
    assert.equal(after[0].color, MEMBER_COLORS[1]);
    assert.equal(after[1].color, MEMBER_COLORS[2]);

    assert.equal(await repo.deleteMember(T, round.id, 'nope'), false);
    assert.equal(await repo.deleteMember(OTHER, round.id, after[0].id), false);

    const acts = await repo.listActivities(T, round.id);
    assert.ok(acts.some((a) => a.type === 'member_deleted' && a.name === 'Alice'));
  });

  // #563: a new seat is logged, because a new person in the round is real history
  // (unlike the name/colour tweaks updateMember deliberately leaves unlogged).
  // Written in the repo so BOTH callers get it — the add-member route and
  // invitation-accept (#207) — which is why it is pinned here rather than only
  // over HTTP.
  test('createMember logs a member_added activity, with the actor only when given', async () => {
    const round = await freshRound();
    const anon = await repo.createMember(T, round.id, { name: 'Charlie' });
    const byAlice = await repo.createMember(T, round.id, { name: 'Dana' }, round.members[0].id);

    const acts = await repo.listActivities(T, round.id);
    const forCharlie = acts.find((a) => a.type === 'member_added' && a.name === 'Charlie');
    const forDana = acts.find((a) => a.type === 'member_added' && a.name === 'Dana');
    assert.ok(forCharlie && forDana, 'both adds should be logged');
    // The payload carries the NAME, not a gameId/title like the shelf activities.
    assert.equal('gameId' in forCharlie, false);
    // Absent-key parity on the actor: omitted entirely when no seat was passed
    // (the invitation path), never written as null.
    assert.equal('actorMemberId' in forCharlie, false);
    assert.equal(forDana.actorMemberId, round.members[0].id);
    // The seats themselves are unaffected by the logging.
    assert.deepEqual(anon, { id: anon.id, name: 'Charlie' });
    assert.deepEqual(byAlice, { id: byAlice.id, name: 'Dana' });
  });

  test('listRoundSummaries: lastPlayed picks the newest finished session by createdAt and follows the design', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'First' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Second' }));
    const mkSession = (createdAt, game) => repo.createSession(T, round.id, {
      createdAt, gameIds: [game.id], votes: {}, chosenGameId: game.id, chosenAt: createdAt,
      finished: true, finishedAt: createdAt, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    // Inserted newest-first on purpose: the pick must order by createdAt (when
    // the session was played), not by insertion or finish time.
    await mkSession('2026-02-02T10:00:00.000Z', b);
    await mkSession('2026-01-01T10:00:00.000Z', a);
    await repo.setBackground(T, round.id, { type: 'theme', page: '#fff', accent: '#c2410c' });

    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.equal(s.lastPlayed.gameTitle, 'Second');
    assert.deepEqual(s.lastPlayed.winnerNames, []);
    assert.deepEqual(s.background, { type: 'theme', page: '#fff', accent: '#c2410c' });
    // No sessions finished -> no highlight (null, not absent).
    const bare = await freshRound();
    const bareSummary = (await repo.listRoundSummaries(T)).find((x) => x.id === bare.id);
    assert.equal(bareSummary.lastPlayed, null);
  });

  /* The home screen's resume zone (#842). This is the fixture the two backends
     are pinned against: the JSON side requires sessionChildIds from
     public/js/session-outcome.js, the Postgres side restates the whole
     predicate in SQL and cannot — the drift shape
     .claude/rules/shared-constants-across-the-stack.md exists for.

     Every branch is represented, because each one fails SILENTLY and
     differently: a missed split parent offers to resume an evening that was
     already dealt out across tables, a missed cancel offers one nobody played,
     and a legacy session with no childSessionIds key is what a real pre-#796
     round is made of. */
  test('listRoundSummaries: openSessions carries the open sessions, newest first, split parents excluded', async () => {
    const round = await freshRound({ name: 'Resume' });
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Catan', image: '/uploads/c.jpg' }));
    const base = (over) => ({
      gameIds: [game.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [],
      cancelled: false, cancelledAt: null, done: false, ...over,
    });

    // Still collecting votes -> 'voting', and title/cover null BY CONSTRUCTION.
    const voting = await repo.createSession(T, round.id, base({ createdAt: '2026-05-01T10:00:00.000Z' }));
    // Vote closed, outcome never recorded -> 'results', with the chosen game.
    const results = await repo.createSession(T, round.id, base({
      createdAt: '2026-05-03T10:00:00.000Z', done: true, chosenGameId: game.id, chosenAt: 't',
    }));
    // Settled, in three different ways: none of these may produce a ticket.
    await repo.createSession(T, round.id, base({
      createdAt: '2026-05-04T10:00:00.000Z', cancelled: true, cancelledAt: 't',
    }));
    await repo.createSession(T, round.id, base({
      createdAt: '2026-05-05T10:00:00.000Z', done: true, chosenGameId: game.id,
      finished: true, finishedAt: 't',
    }));
    const parent = await repo.createSession(T, round.id, base({
      createdAt: '2026-05-06T10:00:00.000Z', done: true, childSessionIds: ['c1', 'c2'],
    }));
    assert.ok(parent);

    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.deepEqual(s.openSessions, [
      {
        id: results.id, stage: 'results', at: '2026-05-03T10:00:00.000Z',
        gameTitle: 'Catan', image: '/uploads/c.jpg',
      },
      {
        // The draw is secret until everyone has rated, so an open vote names
        // no game — on either backend, and not merely because this fixture
        // happens to leave chosenGameId null.
        id: voting.id, stage: 'voting', at: '2026-05-01T10:00:00.000Z',
        gameTitle: null, image: null,
      },
    ]);
    // getRoundSummary answers with the identical array, not a second shape.
    assert.deepEqual((await repo.getRoundSummary(T, round.id)).openSessions, s.openSessions);

    /* The other half of the split rule, and the half that makes the parent's
       exclusion mean something: the parent is resolved, but the TABLES it was
       dealt out across are the sessions still open, and each must offer its own
       ticket. Excluding the parent by excluding everything about a split would
       satisfy the assertion above and strand every table. */
    const split = await freshRound({ name: 'Split' });
    const kids = [];
    for (const day of ['10', '11']) {
      kids.push(await repo.createSession(T, split.id, {
        createdAt: `2026-05-${day}T10:00:00.000Z`, gameIds: [], votes: {},
        chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
        winnerIds: [], cancelled: false, cancelledAt: null, done: false,
      }));
    }
    await repo.createSession(T, split.id, {
      createdAt: '2026-05-09T10:00:00.000Z', gameIds: [], votes: {},
      chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
      winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      childSessionIds: kids.map((k) => k.id),
    });
    const splitSummary = (await repo.listRoundSummaries(T)).find((x) => x.id === split.id);
    assert.deepEqual(splitSummary.openSessions.map((o) => o.id), [kids[1].id, kids[0].id],
      'the split parent suppressed its own open tables, or offered a ticket for itself');

    // A LEGACY session — no childSessionIds key at all, which is every session
    // written before #796. The Postgres side must read the absent key as "no
    // children"; a bare coalesce over a non-array would error instead.
    const legacy = await freshRound({ name: 'Legacy' });
    const created = await repo.createSession(T, legacy.id, {
      createdAt: '2026-04-01T10:00:00.000Z', gameIds: [], votes: {},
      chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
      winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });
    assert.equal('childSessionIds' in created, false, 'the fixture grew the key it is meant to lack');
    const legacySummary = (await repo.listRoundSummaries(T)).find((x) => x.id === legacy.id);
    assert.deepEqual(legacySummary.openSessions, [{
      id: created.id, stage: 'voting', at: '2026-04-01T10:00:00.000Z',
      gameTitle: null, image: null,
    }]);

    // A round with nothing open answers [] — never null, never absent, so the
    // home screen can always iterate it.
    const quiet = await freshRound({ name: 'Quiet' });
    assert.deepEqual(
      (await repo.listRoundSummaries(T)).find((x) => x.id === quiet.id).openSessions, []);
  });

  /* Whether an open session's stamp is the 20:00 stand-in (#1629) — the summary
     carries `dateOnly: true` so the resume zone prints no time nobody entered.
     A hand-dated session is born finished, so this is reached through an
     un-finish. The SQL restates played-on.js's isDateOnlySession and cannot
     require it, so every branch of the predicate is a row here: the stored
     boolean either way (FALSE must beat a `logged` entry), the legacy
     events-only reading, a malformed events value, and the app-stamped case. */
  test('listRoundSummaries: openSessions flags a date-only session, and nothing else', async () => {
    const round = await freshRound({ name: 'Dates' });
    const open = (over) => repo.createSession(T, round.id, {
      gameIds: [], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [],
      cancelled: false, cancelledAt: null, done: true, ...over,
    });
    const logged = [{ type: 'logged', at: '2026-05-20T09:00:00.000Z' }];
    const marked = await open({ createdAt: '2026-05-01T18:00:00.000Z', dateOnly: true });
    const timed = await open({ createdAt: '2026-05-02T18:00:00.000Z', dateOnly: false, events: logged });
    const legacy = await open({
      createdAt: '2026-05-03T18:00:00.000Z',
      events: [{ type: 'started', at: 't' }, { type: 'redated', at: 't' }],
    });
    const app = await open({ createdAt: '2026-05-04T18:00:00.000Z', events: [{ type: 'started', at: 't' }] });
    const odd = await open({ createdAt: '2026-05-05T18:00:00.000Z', events: { type: 'logged' }, dateOnly: 'yes' });
    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    // Capped at three, newest first: odd, app, legacy.
    assert.deepEqual(s.openSessions.map((o) => [o.id, o.dateOnly]),
      [[odd.id, undefined], [app.id, undefined], [legacy.id, true]]);
    assert.equal('dateOnly' in s.openSessions[0], false, 'absent, never false or null');

    const more = await freshRound({ name: 'Dates 2' });
    const again = (over) => repo.createSession(T, more.id, {
      gameIds: [], votes: {}, chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
      winnerIds: [], cancelled: false, cancelledAt: null, done: true, ...over,
    });
    assert.ok(marked && timed);
    const m2 = await again({ createdAt: '2026-05-01T18:00:00.000Z', dateOnly: true });
    const t2 = await again({ createdAt: '2026-05-02T18:00:00.000Z', dateOnly: false, events: logged });
    assert.ok(m2.id && t2.id, 'the fixture minted real ids');
    const summary = (await repo.getRoundSummary(T, more.id)).openSessions;
    assert.deepEqual(summary.map((o) => [o.id, o.dateOnly]), [[t2.id, undefined], [m2.id, true]],
      'a stored false beats the logged entry; a stored true needs no entry');
  });

  /* setSessionDate writes the marker only when handed a boolean (#1629), so a
     caller that does not know leaves it as it was. */
  test('setSessionDate writes dateOnly when given one, and leaves it otherwise', async () => {
    const round = await freshRound();
    const s = await repo.createSession(T, round.id, {
      createdAt: '2026-03-10T20:00:00.000Z', gameIds: [], votes: {}, chosenGameId: null, chosenAt: null,
      finished: true, finishedAt: '2026-03-10T20:00:00.000Z', winnerIds: [],
      cancelled: false, cancelledAt: null, done: true,
    });
    const at = '2026-03-09T17:15:00.000Z';
    assert.equal('dateOnly' in await repo.setSessionDate(T, round.id, s.id, at), false);
    assert.equal((await repo.setSessionDate(T, round.id, s.id, at, null, false)).dateOnly, false);
    assert.equal((await repo.setSessionDate(T, round.id, s.id, at)).dateOnly, false, 'kept');
    assert.equal((await repo.setSessionDate(T, round.id, s.id, at, null, true)).dateOnly, true);
  });

  /* The cap is what keeps this summary proportional to the sub-kilobyte screen
     it answers (.claude/rules/railway-db-same-region.md). It is a constant on
     the JSON side and a bare LIMIT in the SQL, so nothing but this makes the
     two agree — and an uncapped read is invisible until a busy round ships
     dozens of tickets to a screen that shows three. */
  test('listRoundSummaries: openSessions is capped at 3 per round, keeping the newest', async () => {
    const round = await freshRound({ name: 'Busy' });
    const made = [];
    for (const day of ['01', '02', '03', '04', '05']) {
      made.push(await repo.createSession(T, round.id, {
        createdAt: `2026-06-${day}T10:00:00.000Z`, gameIds: [], votes: {},
        chosenGameId: null, chosenAt: null, finished: false, finishedAt: null,
        winnerIds: [], cancelled: false, cancelledAt: null, done: false,
      }));
    }
    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.equal(s.openSessions.length, 3);
    assert.deepEqual(s.openSessions.map((o) => o.at), [
      '2026-06-05T10:00:00.000Z', '2026-06-04T10:00:00.000Z', '2026-06-03T10:00:00.000Z',
    ]);
    assert.deepEqual(s.openSessions.map((o) => o.id), [made[4].id, made[3].id, made[2].id]);
  });

  /* Two sessions at ONE stamp (#1622) — every session logged for the same past
     day is stored at 20:00 local, so this is the ordinary case, not an edge.
     On a tie the later-inserted session is the newer one (the round read's own
     order, public/js/session-order.js), so both newest-first summaries must
     pick it. The JSON side gets that from newestSessionsFirst; the SQL restates
     it as `seq DESC`, and a descending sort whose tiebreak stayed ascending
     picks the FIRST-entered session on both. */
  test('listRoundSummaries: a createdAt tie goes to the later-inserted session', async () => {
    const day = '2026-03-14T19:00:00.000Z';
    const round = await freshRound({ name: 'Tie' });
    const a = await repo.createGame(T, round.id, gameFields({ title: 'Entered first' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Entered second' }));
    for (const game of [a, b]) {
      await repo.createSession(T, round.id, {
        createdAt: day, gameIds: [game.id], votes: {}, chosenGameId: game.id, chosenAt: day,
        finished: true, finishedAt: day, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      });
    }
    const open = [];
    for (let i = 0; i < 2; i++) {
      open.push(await repo.createSession(T, round.id, {
        createdAt: day, gameIds: [], votes: {}, chosenGameId: null, chosenAt: null,
        finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
      }));
    }
    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.equal(s.lastPlayed.gameTitle, 'Entered second');
    assert.deepEqual(s.openSessions.map((o) => o.id), [open[1].id, open[0].id]);
    const one = await repo.getRoundSummary(T, round.id);
    assert.equal(one.lastPlayed.gameTitle, 'Entered second');
    assert.deepEqual(one.openSessions.map((o) => o.id), [open[1].id, open[0].id]);
  });

  /* A session with no `createdAt` (it predates the field) sorts LAST in both
     summaries — newestSessionsFirst's rule. Postgres' DESC puts a NULL first
     unless told otherwise, so without NULLS LAST an undated row inserted last
     becomes the home screen's „zuletzt gespielt" on one backend only. */
  test('listRoundSummaries: an undated session sorts behind every dated one', async () => {
    const round = await freshRound({ name: 'Undated' });
    const dated = await repo.createGame(T, round.id, gameFields({ title: 'Dated' }));
    const bare = await repo.createGame(T, round.id, gameFields({ title: 'Undated' }));
    const at = '2026-03-14T19:00:00.000Z';
    const finished = (game, over) => ({
      gameIds: [game.id], votes: {}, chosenGameId: game.id, chosenAt: at,
      finished: true, finishedAt: at, winnerIds: [], cancelled: false, cancelledAt: null, done: true, ...over,
    });
    const openRow = (over) => ({
      gameIds: [], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false, ...over,
    });
    await repo.createSession(T, round.id, finished(dated, { createdAt: at }));
    await repo.createSession(T, round.id, finished(bare, {}));
    const datedOpen = await repo.createSession(T, round.id, openRow({ createdAt: at }));
    const bareOpen = await repo.createSession(T, round.id, openRow({}));
    assert.equal('createdAt' in bareOpen, false, 'the fixture grew the key it is meant to lack');

    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.equal(s.lastPlayed.gameTitle, 'Dated');
    assert.deepEqual(s.openSessions.map((o) => o.id), [datedOpen.id, bareOpen.id]);
  });

  test('listRoundSummaries is tenant-scoped and returns snapshots', async () => {
    const round = await freshRound();
    await repo.setBackground(T, round.id, { type: 'theme', page: '#eee', accent: '#111111' });
    const other = await repo.listRoundSummaries(OTHER);
    assert.equal(other.some((x) => x.id === round.id), false);

    const s = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    s.background.page = 'HACKED';
    const again = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    assert.equal(again.background.page, '#eee');
  });

  test('getRoundSummary returns one round in the listRoundSummaries shape; wrong id/tenant is null', async () => {
    const round = await freshRound({ name: 'Solo' });
    const active = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const old = await repo.createGame(T, round.id, gameFields({ title: 'Old' }));
    await repo.retireGame(T, round.id, old.id, true);
    const played = await repo.createSession(T, round.id, {
      createdAt: '2026-03-03T10:00:00.000Z', gameIds: [active.id], votes: {}, chosenGameId: active.id,
      chosenAt: '2026-03-03T10:00:00.000Z', finished: true, finishedAt: '2026-03-03T10:00:00.000Z',
      winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    assert.ok(played);

    // Byte-for-byte the same object the list read produces for this round.
    const fromList = (await repo.listRoundSummaries(T)).find((x) => x.id === round.id);
    const one = await repo.getRoundSummary(T, round.id);
    assert.deepEqual(one, fromList);
    assert.equal(one.gameCount, 1); // the retired game is excluded, like the list
    assert.equal(one.lastPlayed.gameTitle, 'Catan');

    // Missing round, or another tenant's round, is null.
    assert.equal(await repo.getRoundSummary(T, 'nope'), null);
    assert.equal(await repo.getRoundSummary(OTHER, round.id), null);
  });

  // #562. The two conditional halves are what make this worth pinning in both
  // backends: an unchanged name must write NO activity (the feed is the audit
  // trail for a shared round and has to stay readable), and the entry carries
  // the new name only — never the previous one, which would outlive a
  // `redactText` of the round's name.
  test('renameRound renames, returns the round and logs one activity', async () => {
    const round = await freshRound({ name: 'Alt' });
    const [alice] = round.members;

    const renamed = await repo.renameRound(T, round.id, 'Neu', alice.id);
    assert.equal(renamed.name, 'Neu');
    // The full round shape, exactly as getRound answers it.
    assert.deepEqual(renamed, await repo.getRound(T, round.id));

    const acts = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'round_renamed');
    assert.equal(acts.length, 1);
    assert.equal(acts[0].name, 'Neu');
    assert.equal(acts[0].actorMemberId, alice.id);
    // Never the previous name (redaction of the round's name cannot reach here).
    assert.equal('previous' in acts[0], false);

    // Renaming to the SAME name is a no-op: still the round, still one entry.
    const again = await repo.renameRound(T, round.id, 'Neu');
    assert.equal(again.name, 'Neu');
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'round_renamed').length, 1);
  });

  test('renameRound is refused across tenants and for a missing round', async () => {
    const round = await freshRound({ name: 'Original' });
    assert.equal(await repo.renameRound(T, 'nope', 'X'), null);
    assert.equal(await repo.renameRound(OTHER, round.id, 'Fremd'), null);
    // The wrong-tenant call changed nothing.
    assert.equal((await repo.getRound(T, round.id)).name, 'Original');
    assert.equal((await repo.listActivities(T, round.id)).some((a) => a.type === 'round_renamed'), false);
  });

  // An unlinked seat carries no `userId`, so a rename with no actor must leave
  // the key ABSENT rather than crediting whoever sits in the first chair
  // (.claude/rules/actor-seat-needs-a-uid-guard.md).
  test('renameRound omits actorMemberId when nobody is named', async () => {
    const round = await freshRound();
    await repo.renameRound(T, round.id, 'Anonym');
    const entry = (await repo.listActivities(T, round.id)).find((a) => a.type === 'round_renamed');
    assert.equal('actorMemberId' in entry, false);
  });

  test('deleteRound is refused across tenants and frees nothing', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ image: '/uploads/kept-280.jpg' }));
    assert.equal(await repo.deleteRound(OTHER, round.id), null);
    assert.ok(await repo.getRound(T, round.id));
    assert.equal(await repo.isImageReferenced(T, '/uploads/kept-280.jpg'), true);
  });

  test('createRound import copies only ACTIVE games + logs one game_added each', async () => {
    const src = await freshRound();
    const active = await repo.createGame(T, src.id, gameFields({ title: 'Catan', minPlayers: 3, image: '/uploads/a.jpg' }));
    const retired = await repo.createGame(T, src.id, gameFields({ title: 'Old', minPlayers: 2, maxPlayers: 2 }));
    await repo.retireGame(T, src.id, retired.id, true);
    // Completed games are archived too (#250) — the import must skip them just
    // like retired ones, not only filter on `retired`.
    const done = await repo.createGame(T, src.id, gameFields({ title: 'Campaign' }));
    await repo.completeGame(T, src.id, done.id, true);

    const copy = await repo.createRound(T, { name: 'Copy', members: ['Z'], importFromRoundId: src.id });
    assert.equal(copy.games.length, 1);
    const g = copy.games[0];
    assert.equal(g.title, 'Catan');
    assert.equal(g.image, '/uploads/a.jpg');
    assert.equal(g.retired, false);
    assert.notEqual(g.id, active.id); // a fresh id, not the source game's
    // The player range travels since #921 — the widened field set is asserted
    // in full below; here it only pins that this path is the one that carries it.
    assert.equal(g.minPlayers, 3);
    const feed = await repo.listActivities(T, copy.id);
    assert.equal(feed.filter((a) => a.type === 'game_added').length, 1);
  });

  // #921: the import built a fresh row naming only title/image, so a copied game
  // arrived as a stub — no BGG link, no player range, no provider metadata, no
  // edition. The RANGE is the sharp loss and it is silent: `fitsPlayerCount`
  // reads an absent range as "any table size" (deliberately, so a free-text game
  // stays drawable), so a 3-4 game imported into a new round was offered to a
  // table of eight with no error anywhere.
  //
  // The metadata half is looped over the REAL field set rather than a hand-copied
  // key list, so a field added to PROVIDER_INFO_FIELDS is covered here
  // automatically (.claude/rules/shared-constants-across-the-stack.md).
  test('createRound import carries the full copy field set (#921)', async () => {
    const src = await freshRound();
    const source = { provider: 'bgg', externalId: '13', url: 'https://boardgamegeek.com/boardgame/13' };
    const edition = { name: 'Kosmos 2015', year: 2015, languages: ['de'] };
    const meta = {
      weight: 2.31, minPlaytime: 45, maxPlaytime: 90, minAge: 10,
      categories: ['Negotiation'], mechanics: ['Trading'], rating: 7.12,
    };
    await repo.createGame(T, src.id, gameFields({
      title: 'Catan', minPlayers: 3, maxPlayers: 4, image: '/uploads/a.jpg',
      source, edition, providerInfoAt: '2026-09-01T00:00:00.000Z', ...meta,
    }));
    // An expansion put on the shelf from the wish list keeps `expansionOf` —
    // the base games BGG says it belongs to (#664/#703). Its EMPTY form is
    // meaningful ("the provider named none") and distinct from absent, so it is
    // the case that separates a real copy from a truthiness check.
    await repo.createGame(T, src.id, gameFields({ title: 'Seefahrer', expansionOf: ['13'] }));
    await repo.createGame(T, src.id, gameFields({ title: 'Waisenkind', expansionOf: [] }));
    // A free-text game beside it: every one of those keys must stay ABSENT on
    // its copy rather than arriving as a wall of nulls (absent-key parity,
    // .claude/rules/postgres-backend.md).
    await repo.createGame(T, src.id, { title: 'Selbstgebaut', image: null });

    const copy = await repo.createRound(T, { name: 'Copy', members: ['Z'], importFromRoundId: src.id });
    const full = copy.games.find((g) => g.title === 'Catan');
    const bare = copy.games.find((g) => g.title === 'Selbstgebaut');
    assert.deepEqual(copy.games.find((g) => g.title === 'Seefahrer').expansionOf, ['13']);
    assert.deepEqual(copy.games.find((g) => g.title === 'Waisenkind').expansionOf, [],
      'an empty expansionOf is a value, not an absence');

    assert.deepEqual(full.source, source, 'the BGG link travels, so the copy is repairable');
    assert.equal(full.minPlayers, 3);
    assert.equal(full.maxPlayers, 4);
    assert.deepEqual(full.edition, edition);
    assert.equal(full.providerInfoAt, '2026-09-01T00:00:00.000Z');
    for (const key of PROVIDER_INFO_FIELDS) {
      assert.deepEqual(full[key], meta[key], `provider field ${key} travels`);
    }
    // The regression this issue is really about, asserted through the app's own
    // predicate rather than a restatement of it.
    assert.equal(fitsPlayerCount(full, 4), true, 'still drawable at its own count');
    assert.equal(fitsPlayerCount(full, 8), false, 'a 3-4 game is not drawable at eight');

    for (const key of ['source', 'edition', 'providerInfoAt', 'expansionOf', 'minPlayers', 'maxPlayers', ...PROVIDER_INFO_FIELDS]) {
      assert.equal(key in bare, false, `${key} stays absent on a game that never had it`);
    }
    // The source round is untouched by its own import.
    const after = await repo.getRound(T, src.id);
    assert.equal(after.games.length, 4);
    assert.deepEqual(after.games.find((g) => g.title === 'Catan').source, source);
  });

  // #921: tags travel too, so an imported shelf is filterable on arrival. The
  // target is brand new, so every used tag is CREATED (there is nothing to merge
  // with) — which is the one way this differs from moveGames' remap.
  test('createRound import creates the tags its games use, remapped (#921)', async () => {
    const src = await freshRound();
    const koop = await repo.addTag(T, src.id, 'Koop', 'puzzle');
    const solo = await repo.addTag(T, src.id, 'Solo');
    await repo.addTag(T, src.id, 'Ungenutzt');
    await repo.createGame(T, src.id, gameFields({ title: 'Pandemie', tagIds: [koop.id, solo.id] }));

    const copy = await repo.createRound(T, { name: 'Copy', members: ['Z'], importFromRoundId: src.id });
    assert.deepEqual((copy.tags || []).map((t) => t.name), ['Koop', 'Solo'],
      'only the tags an imported game actually uses are created');
    assert.equal(copy.tags[0].icon, 'puzzle', 'the icon rides along');
    assert.equal('icon' in copy.tags[1], false, 'and stays absent when the source has none');
    assert.ok(copy.tags.every((t) => t.id !== koop.id && t.id !== solo.id), 'fresh tag ids');
    assert.deepEqual(copy.games[0].tagIds, copy.tags.map((t) => t.id), 'the game points at the new ids');
  });

  // #1756: a round read back in from its export. The translation is
  // lib/round-import.js (pure, shared); this pins what each backend STORES.
  test('importRound writes the whole translated round, with a provenance no read names (#1756)', async () => {
    const { buildRoundImport } = require('../../lib/round-import');
    const file = {
      id: 'src-round', name: 'Aus dem Export',
      members: [{ id: 'm1', name: 'Ann', userId: 'gone' }, { id: 'm2', name: 'Ben', retired: true, retiredAt: '2026-01-01T00:00:00.000Z' }],
      games: [{ id: 'g1', title: 'Azul', minPlayers: 2, maxPlayers: 4, tagIds: ['t1'], ownerIds: ['m1'], retired: false, image: null }],
      tags: [{ id: 't1', name: 'Familie', icon: 'users' }],
      savedFilters: [{ id: 'f1', name: 'Schnell', tagIds: ['t1'], memberIds: ['m1'] }],
      drawBoost: true,
      measuredPlaytime: true,
      sessions: [
        { id: 's1', createdAt: '2026-02-01T19:00:00.000Z', memberIds: ['m1', 'm2'], gameIds: ['g1'], chosenGameId: 'g1',
          votes: { m1: { g1: { rating: 5 } } }, finished: true, finishedAt: '2026-02-01T21:00:00.000Z', winnerIds: ['m2'], scores: { m1: 3, m2: 9 } },
        { id: 's2', createdAt: '2026-03-01T19:00:00.000Z', memberIds: ['m1'], gameIds: ['g1'], finished: false },
      ],
    };
    const built = buildRoundImport(file, () => crypto.randomBytes(8).toString('hex'));
    const before = (await repo.instanceMetrics()).adoption.roundsImported;
    const round = await repo.importRound(T, built);
    // The operator's line (#1756) counts it; a round created by hand does not.
    await repo.createRound(T, { name: 'Von Hand', members: ['Z'] });
    assert.equal((await repo.instanceMetrics()).adoption.roundsImported, before + 1);
    assert.deepEqual(round, await repo.getRound(T, round.id), 'the write answers what a read answers');
    assert.equal(round.name, 'Aus dem Export');
    assert.equal(round.importedFrom, undefined, 'the provenance is never in a snapshot');
    assert.equal(round.drawBoost, true);
    assert.equal(round.measuredPlaytime, true, 'the playing-time setting is written too (#1876)');
    assert.deepEqual(round.members.map((m) => m.name), ['Ann', 'Ben']);
    assert.ok(round.members.every((m) => !('userId' in m)));
    assert.equal(round.sessions.length, 1, 'the open session is not written');
    const [s] = round.sessions;
    const [ann, ben] = round.members;
    const [g] = round.games;
    assert.equal(s.chosenGameId, g.id);
    assert.deepEqual(s.winnerIds, [ben.id]);
    assert.deepEqual(s.votes, { [ann.id]: { [g.id]: { rating: 5 } } });
    assert.deepEqual(s.scores, { [ann.id]: 3, [ben.id]: 9 });
    assert.deepEqual(g.tagIds, [round.tags[0].id]);
    assert.deepEqual(round.savedFilters[0].tagIds, [round.tags[0].id]);
    assert.deepEqual(round.savedFilters[0].memberIds, [ann.id]);
    const activities = await repo.listActivities(T, round.id);
    assert.deepEqual(activities.map((a) => [a.type, a.games, a.sessions]), [['round_imported', 1, 1]]);
    assert.equal(await repo.getRound(OTHER, round.id), null, 'written into the importer\'s tenant only');
  });

  // #921 decision: a tag cap is capped SILENTLY, in shelf order — round creation
  // must not fail over a secondary field the user did not ask for. A game whose
  // tag did not fit simply keeps the ids that exist.
  test('createRound import caps copied tags at the quota instead of refusing (#921)', async () => {
    const src = await freshRound();
    const a = await repo.addTag(T, src.id, 'Alpha');
    const b = await repo.addTag(T, src.id, 'Beta');
    await repo.createGame(T, src.id, gameFields({ title: 'Zug', tagIds: [a.id, b.id] }));

    const copy = await repo.createRound(T, {
      name: 'Copy', members: ['Z'], importFromRoundId: src.id, limits: { maxTags: 1 },
    });
    assert.equal(copy.games.length, 1, 'the round is created, not refused');
    assert.deepEqual(copy.tags.map((t) => t.name), ['Alpha']);
    assert.deepEqual(copy.games[0].tagIds, [copy.tags[0].id], 'the tag that did not fit is dropped');
  });

  // A round whose imported games carry no tags keeps `tags` ABSENT, not [].
  test('createRound import leaves tags absent when nothing is tagged (#921)', async () => {
    const src = await freshRound();
    await repo.addTag(T, src.id, 'Nie benutzt');
    await repo.createGame(T, src.id, gameFields({ title: 'Nackt' }));
    const copy = await repo.createRound(T, { name: 'Copy', members: ['Z'], importFromRoundId: src.id });
    assert.equal('tags' in copy, false);
  });

  // #481: the bulk create behind the BGG collection import. Its whole reason to
  // exist over a loop of createGame is what is asserted here — ONE activity, ONE
  // quota decision, and a dedupe that makes a re-run a no-op.
  const bggFields = (externalId, over = {}) => gameFields({
    title: `Game ${externalId}`,
    source: { provider: 'bgg', externalId, url: `https://boardgamegeek.com/boardgame/${externalId}` },
    ...over,
  });

  test('createGames imports many games under ONE activity carrying a count (#481)', async () => {
    const round = await freshRound();
    const res = await repo.createGames(T, round.id, [bggFields('13'), bggFields('822'), bggFields('9209')]);
    assert.equal(res.created.length, 3);
    assert.equal(res.skipped, 0);
    assert.deepEqual(res.created.map((g) => g.title), ['Game 13', 'Game 822', 'Game 9209']);

    // Full game records, not stubs — the import path and the lookup path must
    // produce identical rows.
    const stored = await repo.getRound(T, round.id);
    assert.equal(stored.games.length, 3);
    assert.deepEqual(stored.games.map((g) => g.title), ['Game 13', 'Game 822', 'Game 9209']);
    assert.equal(stored.games[0].source.provider, 'bgg');
    assert.equal(stored.games[0].source.externalId, '13');
    assert.equal(stored.games[0].retired, false);
    assert.equal(stored.games[0].completed, false);

    // One Chronik row for the lot. A loop over createGame would leave three
    // `game_added` rows here, which is the flood this method exists to avoid.
    const feed = await repo.listActivities(T, round.id);
    assert.equal(feed.filter((a) => a.type === 'game_added').length, 0);
    const imported = feed.filter((a) => a.type === 'games_imported');
    assert.equal(imported.length, 1);
    assert.equal(imported[0].count, 3);

    assert.equal(await repo.createGames(T, 'missing', [bggFields('1')]), null);
    assert.equal(await repo.createGames(OTHER, round.id, [bggFields('1')]), null);
  });

  test('createGames skips games already linked to the same provider record (#481)', async () => {
    const round = await freshRound();
    await repo.createGames(T, round.id, [bggFields('13'), bggFields('822')]);

    // Re-running an unchanged collection adds nothing and writes no activity —
    // a "0 imported" row every time someone re-checks would be pure noise.
    const again = await repo.createGames(T, round.id, [bggFields('13'), bggFields('822')]);
    assert.deepEqual(again, { created: [], skipped: 2 });
    assert.equal((await repo.getRound(T, round.id)).games.length, 2);
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'games_imported').length, 1);

    // A grown collection imports only the delta.
    const grown = await repo.createGames(T, round.id, [bggFields('13'), bggFields('9209')]);
    assert.equal(grown.created.length, 1);
    assert.equal(grown.skipped, 1);
    assert.equal(grown.created[0].source.externalId, '9209');

    // A candidate list that repeats an id cannot slip two copies past the check,
    // because each candidate is compared against the shelf AS IT GROWS.
    const dupes = await repo.createGames(T, round.id, [bggFields('555'), bggFields('555')]);
    assert.equal(dupes.created.length, 1);
    assert.equal(dupes.skipped, 1);

    // A game with no source link is never matched by the dedupe (it belongs to
    // no provider record), so two unlinked games both land.
    const plain = await repo.createGames(T, round.id, [gameFields({ title: 'P1' }), gameFields({ title: 'P2' })]);
    assert.equal(plain.created.length, 2);
  });

  // #1758: a FILE import's three extras. An unlinked row carries the folded
  // title the route computed and is skipped against the shelf (in any state,
  // linked or not) and against earlier rows of the same batch; the playing time
  // and the owned expansions land on the row, and stay absent on every other.
  test('createGames dedupes unlinked rows by titleKey and stores playtime + expansions (#1758)', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ title: 'Café International' }));
    await repo.createGames(T, round.id, [bggFields('13', { title: 'CATAN' })]);
    const res = await repo.createGames(T, round.id, [
      gameFields({ title: 'Cafe international', titleKey: 'cafe international' }),
      gameFields({ title: 'Catan', titleKey: 'catan' }),
      gameFields({ title: 'Forêt Mixte', titleKey: 'foret mixte', playtimeOverride: { min: 30, max: 45 },
        expansions: [{ title: 'Alpes', source: null, minPlayers: 1, maxPlayers: 5 }] }),
      gameFields({ title: 'FORET MIXTE', titleKey: 'foret mixte' }),
      // No key: never matched by title, like every pre-#1758 caller.
      gameFields({ title: 'Catan' }),
    ]);
    assert.deepEqual(res.created.map((g) => g.title), ['Forêt Mixte', 'Catan']);
    assert.equal(res.skipped, 3);
    const stored = (await repo.getRound(T, round.id)).games;
    const foret = stored.find((g) => g.title === 'Forêt Mixte');
    assert.deepEqual(foret.playtimeOverride, { min: 30, max: 45 });
    assert.equal(foret.expansions.length, 1);
    assert.equal(foret.expansions[0].title, 'Alpes');
    assert.ok(foret.expansions[0].id && foret.expansions[0].addedAt, 'an expansion is minted like the editor mints one');
    assert.equal('titleKey' in foret, false, 'the dedupe key is never stored');
    const plainCatan = stored.find((g) => g.title === 'Catan' && !g.source);
    assert.equal('playtimeOverride' in plainCatan, false);
    assert.equal('expansions' in plainCatan, false);
  });

  test('createGames refuses the WHOLE import over quota, writing nothing (#481)', async () => {
    const round = await freshRound();
    await repo.createGames(T, round.id, [bggFields('1'), bggFields('2')]);

    // Checked against the resulting total, before any write: a capped round must
    // never be left half-imported, since there is no undo for a bulk add.
    const refused = await repo.createGames(T, round.id, [bggFields('3'), bggFields('4')], undefined, { maxGames: 3 });
    assert.equal(refused, 'quota_games');
    assert.equal((await repo.getRound(T, round.id)).games.length, 2, 'nothing was written');
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'games_imported').length, 1);

    // Already-present candidates do not count toward the total, so a re-run of a
    // collection that fits stays possible at the cap.
    const fits = await repo.createGames(T, round.id, [bggFields('1'), bggFields('3')], undefined, { maxGames: 3 });
    assert.equal(fits.created.length, 1);
    assert.equal(fits.skipped, 1);
  });

  // #1665: an imported play history — members, games and sessions in one write.
  const importBlob = (ref, over = {}) => ({
    createdAt: '2025-03-07T18:30:00.000Z', dateOnly: true, memberIds: [], gameIds: [], votes: {},
    chosenGameId: null, chosenAt: '2025-03-07T18:30:00.000Z', finished: true,
    finishedAt: '2025-03-07T18:30:00.000Z', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    importRef: { source: 'bgstats', id: ref }, ...over,
  });
  const importGame = (gid, over = {}) => ({
    id: gid, title: `G ${gid}`, minPlayers: null, maxPlayers: null, image: null, retired: true,
    retiredAt: '2026-01-01T00:00:00.000Z', completed: false, completedAt: null, wish: false, wishAt: null,
    source: { provider: 'bgg', externalId: gid, url: `https://boardgamegeek.com/boardgame/${gid}` }, ...over,
  });

  test('importSessions writes the new seats, games and sessions together (#1665)', async () => {
    const round = await freshRound();
    const seat = round.members[0].id;
    const res = await repo.importSessions(T, round.id, {
      members: [{ id: 'aaaaaaaaaaaaaaa1', name: 'Cem' }],
      games: [importGame('1000000000000001'), importGame('1000000000000002', { retired: false, retiredAt: null })],
      sessions: [
        importBlob('p1', { memberIds: [seat, 'aaaaaaaaaaaaaaa1'], gameIds: ['1000000000000001'], chosenGameId: '1000000000000001', winnerIds: [seat] }),
        importBlob('p2', { createdAt: '2024-01-01T19:00:00.000Z', memberIds: [seat], gameIds: ['1000000000000002'], chosenGameId: '1000000000000002' }),
      ],
    }, seat);
    assert.equal(res.sessions.length, 2);
    assert.equal(res.skipped, 0);
    assert.ok(res.sessions.every((s) => /^[0-9a-f]{16}$/.test(s.id)), 'session ids are minted by the repo');

    const stored = await repo.getRound(T, round.id);
    assert.deepEqual(stored.members.map((m) => m.name), ['Alice', 'Bob', 'Cem']);
    assert.equal(stored.members[2].id, 'aaaaaaaaaaaaaaa1', 'a member keeps the id the sessions name it by');
    assert.deepEqual(stored.games.map((g) => [g.id, g.retired]), [['1000000000000001', true], ['1000000000000002', false]]);
    assert.deepEqual(stored.sessions.map((s) => s.importRef.id), ['p2', 'p1'], 'read in date order, like every session');
    assert.deepEqual(stored.sessions[1].winnerIds, [seat]);

    // One seat → one member_added; only the shelved game is announced.
    const feed = await repo.listActivities(T, round.id);
    assert.equal(feed.filter((a) => a.type === 'member_added').length, 1);
    const imported = feed.filter((a) => a.type === 'games_imported');
    assert.equal(imported.length, 1);
    assert.equal(imported[0].count, 1);
    assert.equal(imported[0].actorMemberId, seat);

    assert.equal(await repo.importSessions(T, 'missing', { members: [], games: [], sessions: [importBlob('x')] }), null);
    assert.equal(await repo.importSessions(OTHER, round.id, { members: [], games: [], sessions: [importBlob('x')] }), null);
  });

  test('importSessions skips a play the round already holds, and a batch of only those writes nothing (#1665)', async () => {
    const round = await freshRound();
    await repo.importSessions(T, round.id, { members: [], games: [], sessions: [importBlob('p1')] });
    const again = await repo.importSessions(T, round.id, {
      members: [{ id: 'bbbbbbbbbbbbbbb1', name: 'Dio' }],
      games: [importGame('2000000000000001')],
      sessions: [importBlob('p1')],
    });
    assert.deepEqual(again, { sessions: [], skipped: 1, members: [], games: [] });
    const stored = await repo.getRound(T, round.id);
    assert.equal(stored.sessions.length, 1);
    assert.equal(stored.members.length, 2, 'no seat for a batch that imported nothing');
    assert.equal(stored.games.length, 0);

    // The same source id from ANOTHER source is a different play; a repeat
    // inside one batch is not.
    const mixed = await repo.importSessions(T, round.id, { members: [], games: [], sessions: [
      importBlob('p1', { importRef: { source: 'bgg', id: 'p1' } }), importBlob('p9'), importBlob('p9'),
    ] });
    assert.equal(mixed.sessions.length, 2);
    assert.equal(mixed.skipped, 1);
    // An ordinary session (no importRef) never collides with anything.
    await repo.createSession(T, round.id, importBlob('ignored', { importRef: undefined }));
    assert.equal((await repo.importSessions(T, round.id, { members: [], games: [], sessions: [importBlob('p10')] })).sessions.length, 1);
  });

  test('importSessions refuses the whole batch over the member or game quota (#1665)', async () => {
    const round = await freshRound();
    const batch = {
      members: [{ id: 'ccccccccccccccc1', name: 'Eli' }],
      games: [importGame('3000000000000001'), importGame('3000000000000002')],
      sessions: [
        importBlob('q1', { memberIds: ['ccccccccccccccc1'], gameIds: ['3000000000000001'], chosenGameId: '3000000000000001' }),
        importBlob('q2', { memberIds: ['ccccccccccccccc1'], gameIds: ['3000000000000002'], chosenGameId: '3000000000000002' }),
      ],
    };
    assert.equal(await repo.importSessions(T, round.id, batch, undefined, { maxMembers: 2, maxGames: 10 }), 'quota_members');
    assert.equal(await repo.importSessions(T, round.id, batch, undefined, { maxMembers: 3, maxGames: 1 }), 'quota_games');
    const stored = await repo.getRound(T, round.id);
    assert.equal(stored.sessions.length, 0, 'nothing was written');
    assert.equal(stored.members.length, 2);
    assert.equal(stored.games.length, 0);
    assert.equal((await repo.importSessions(T, round.id, batch, undefined, { maxMembers: 3, maxGames: 2 })).sessions.length, 2);
  });

  test('importSessions writes only the new seats and games a surviving session names, quota measured after dedupe (#1665)', async () => {
    const round = await freshRound();
    await repo.importSessions(T, round.id, { members: [], games: [], sessions: [importBlob('d1')] });
    // A re-run whose only play is a duplicate: its new seat would break the cap,
    // but it would never be written, so the batch is not refused.
    const rerun = await repo.importSessions(T, round.id, {
      members: [{ id: 'ddddddddddddddd1', name: 'Fay' }], games: [],
      sessions: [importBlob('d1', { memberIds: ['ddddddddddddddd1'] })],
    }, undefined, { maxMembers: 2, maxGames: 10 });
    assert.deepEqual(rerun, { sessions: [], skipped: 1, members: [], games: [] });
    // A fresh play naming one of two new seats writes that one only.
    const res = await repo.importSessions(T, round.id, {
      members: [{ id: 'ddddddddddddddd2', name: 'Gus' }, { id: 'ddddddddddddddd3', name: 'Hal' }],
      games: [importGame('4000000000000001'), importGame('4000000000000002')],
      sessions: [importBlob('d2', { memberIds: ['ddddddddddddddd2'], gameIds: ['4000000000000001'], chosenGameId: '4000000000000001' })],
    });
    assert.deepEqual(res.members.map((m) => m.name), ['Gus']);
    assert.deepEqual(res.games.map((g) => g.id), ['4000000000000001']);
    const stored = await repo.getRound(T, round.id);
    assert.deepEqual(stored.members.map((m) => m.name), ['Alice', 'Bob', 'Gus']);
    assert.deepEqual(stored.games.map((g) => g.id), ['4000000000000001']);
  });

  test('createGames records the acting member on its one activity (#481)', async () => {
    const round = await freshRound();
    const seat = round.members[0].id;
    await repo.createGames(T, round.id, [bggFields('13')], seat);
    const entry = (await repo.listActivities(T, round.id)).find((a) => a.type === 'games_imported');
    assert.equal(entry.actorMemberId, seat);

    // Absent — not null — without one, matching every other activity writer.
    await repo.createGames(T, round.id, [bggFields('822')]);
    const anon = (await repo.listActivities(T, round.id))
      .filter((a) => a.type === 'games_imported')
      .find((a) => a.count === 1 && !a.actorMemberId);
    assert.equal('actorMemberId' in anon, false);
  });

  test('updateGame applies only the given patch; unknown round/game -> null', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ minPlayers: 2, maxPlayers: 2 }));
    const updated = await repo.updateGame(T, round.id, game.id, { title: 'B', minPlayers: 3 });
    assert.equal(updated.title, 'B');
    assert.equal(updated.minPlayers, 3);
    assert.equal(updated.maxPlayers, 2); // untouched
    assert.equal(await repo.updateGame(T, round.id, 'missing', { title: 'X' }), null);
    assert.equal(await repo.updateGame(T, 'missing', game.id, { title: 'X' }), null);
  });

  // Unlinking a game (#282) patches source/image to null rather than removing
  // the keys. Both backends must round-trip that as a PRESENT null: the JSON
  // one via Object.assign, Postgres via jsonb `||` (which sets JSON null, it
  // does not delete the key). A backend that dropped the key instead would
  // still satisfy the route's `if (!game.source)` check, so only asserting the
  // shape here catches a divergence.
  test('updateGame patches a field to a present null (unlink shape)', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({
      image: 'https://cf.geekdo-images.com/x/pic.jpg',
      source: { provider: 'bgg', externalId: '13', url: 'https://boardgamegeek.com/boardgame/13' },
    }));
    assert.equal(game.source.provider, 'bgg');

    const cleared = await repo.updateGame(T, round.id, game.id, { source: null, image: null });
    assert.equal(cleared.source, null);
    assert.equal(cleared.image, null);
    assert.equal('source' in cleared, true, 'the key stays present, holding null');
    assert.equal('image' in cleared, true);

    // and it survives a re-read, not just the returning clause
    const reread = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    assert.equal(reread.source, null);
    assert.equal(reread.image, null);
  });

  /* ------------------- provider info (#717, widened by #724) ---------------- */

  // Every field the provider fills in. Listed here rather than required from
  // lib/provider-info.js on purpose: that module pulls in the provider registry,
  // and this suite must stay a statement of the CONTRACT the backends owe rather
  // than a mirror of the caller that happens to use it.
  const INFO_FIELDS = ['weight', 'minPlaytime', 'maxPlaytime', 'minAge', 'categories', 'mechanics', 'rating'];
  const FULL_INFO = {
    weight: 2.28,
    minPlaytime: 60,
    maxPlaytime: 120,
    minAge: 10,
    categories: ['Economic', 'Negotiation'],
    mechanics: ['Dice Rolling', 'Trading'],
    rating: 7.09,
  };
  const NO_INFO = Object.fromEntries(INFO_FIELDS.map((k) => [k, null]));

  test('setGameProviderInfo accretes every field, stamps the attempt, keys stay absent until then', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields());
    // Absent-key parity: a game nobody asked the provider about carries none of
    // the keys (.claude/rules/postgres-backend.md).
    for (const key of [...INFO_FIELDS, 'providerInfoAt']) {
      assert.equal(key in game, false, `${key} present on a fresh game`);
    }

    const saved = await repo.setGameProviderInfo(T, round.id, game.id, FULL_INFO);
    for (const key of INFO_FIELDS) assert.deepEqual(saved[key], FULL_INFO[key], `${key} not stored`);
    assert.equal(typeof saved.providerInfoAt, 'string');

    // A later fetch the provider answers with nothing must not erase what an
    // earlier one stored — values accrete, only the attempt stamp moves. The
    // empty ARRAYS are the sharp half: [] is "BGG named no categories", so it
    // must be skipped like a null rather than overwriting a real list.
    const again = await repo.setGameProviderInfo(T, round.id, game.id, { ...NO_INFO, categories: [], mechanics: [] });
    for (const key of INFO_FIELDS) assert.deepEqual(again[key], FULL_INFO[key], `${key} erased by an empty answer`);

    const reread = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    for (const key of INFO_FIELDS) assert.deepEqual(reread[key], FULL_INFO[key], `${key} lost on re-read`);

    // An all-null attempt on an untouched game stamps ONLY providerInfoAt — the
    // "provider has no data" case the TTL suppresses re-fetches with.
    const bare = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    const stamped = await repo.setGameProviderInfo(T, round.id, bare.id, { ...NO_INFO, categories: [], mechanics: [] });
    assert.equal(typeof stamped.providerInfoAt, 'string');
    for (const key of INFO_FIELDS) assert.equal(key in stamped, false, `${key} written by an empty answer`);

    assert.equal(await repo.setGameProviderInfo(T, round.id, 'missing', { weight: 1 }), null);
    assert.equal(await repo.setGameProviderInfo(T, 'missing', game.id, { weight: 1 }), null);
    assert.equal(await repo.setGameProviderInfo(OTHER, round.id, game.id, { weight: 1 }), null);
  });

  test('setGameProviderInfoMany writes a whole batch in ONE persist (#829)', async () => {
    /* The corpus-first fill can cover a whole shelf at once, so the per-game
     * writer would rewrite the entire data.json once per game on the JSON
     * backend and open a transaction per game on Postgres.
     *
     * Same guards as the single-game writer, because it is the same write: an
     * empty list and a null must not erase a stored value, and every game in the
     * batch shares ONE `providerInfoAt` -- it is one attempt, at one moment. */
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields());
    const b = await repo.createGame(T, round.id, gameFields());

    const out = await repo.setGameProviderInfoMany(T, round.id, [
      { gameId: a.id, info: FULL_INFO },
      { gameId: b.id, info: { ...FULL_INFO, weight: 3.5 } },
      // An id this round does not hold is SKIPPED, never created -- the rule
      // updateCorpusEntries follows for an id that left the corpus.
      { gameId: 'no-such-game', info: FULL_INFO },
    ]);
    assert.deepEqual(out, { updated: 2 });

    const games = (await repo.getRound(T, round.id)).games;
    const byId = new Map(games.map((g) => [g.id, g]));
    for (const k of INFO_FIELDS) assert.deepEqual(byId.get(a.id)[k], FULL_INFO[k], k);
    assert.equal(byId.get(b.id).weight, 3.5);
    assert.equal(byId.get(a.id).providerInfoAt, byId.get(b.id).providerInfoAt,
      'one attempt, one moment -- the batch must share a stamp');

    // Accretion, exactly as the single-game writer: an empty list and a null are
    // "the provider named none", never an instruction to erase.
    await repo.setGameProviderInfoMany(T, round.id, [
      { gameId: a.id, info: { ...NO_INFO, categories: [], mechanics: [] } },
    ]);
    const after = (await repo.getRound(T, round.id)).games.find((g) => g.id === a.id);
    assert.deepEqual(after.categories, FULL_INFO.categories, 'an empty list erased a stored one');
    assert.equal(after.weight, FULL_INFO.weight, 'a null erased a stored value');

    assert.deepEqual(await repo.setGameProviderInfoMany(T, round.id, []), { updated: 0 });
    assert.equal(await repo.setGameProviderInfoMany(T, 'no-such-round', [{ gameId: a.id, info: FULL_INFO }]),
      null, 'an unknown round must answer null, not pretend to have written');
  });

  test('fillGameCards fills a missing cover and range, never what is already set', async () => {
    /* The play import's follow-up (lib/provider-cards.js) lands behind a
     * response already sent, so a user's edit in between must win: a stored
     * cover is kept, and a range is filled only as a pair, only when neither
     * end is set (a half-set range is an edit; topping it up could invert it). */
    const round = await freshRound();
    const bare = await repo.createGame(T, round.id, gameFields({ minPlayers: null, maxPlayers: null }));
    const set = await repo.createGame(T, round.id, gameFields({ image: 'https://cf.geekdo-images.com/mine.jpg' }));
    const half = await repo.createGame(T, round.id, gameFields({ minPlayers: 3, maxPlayers: null }));
    const card = { image: 'https://cf.geekdo-images.com/bgg.jpg', minPlayers: 2, maxPlayers: 5 };

    const out = await repo.fillGameCards(T, round.id, [
      { gameId: bare.id, ...card },
      { gameId: set.id, ...card },
      { gameId: half.id, ...card, image: null },
      { gameId: 'no-such-game', ...card },
    ]);
    assert.deepEqual(out, { updated: 1 }, 'only bare changes: set and half have nothing left to fill');

    const byId = new Map((await repo.getRound(T, round.id)).games.map((g) => [g.id, g]));
    assert.equal(byId.get(bare.id).image, card.image);
    assert.equal(byId.get(bare.id).minPlayers, 2);
    assert.equal(byId.get(bare.id).maxPlayers, 5);
    assert.equal(byId.get(set.id).image, 'https://cf.geekdo-images.com/mine.jpg', 'a stored cover was overwritten');
    assert.equal(byId.get(set.id).minPlayers, 1, 'a stored range was overwritten');
    assert.equal(byId.get(set.id).maxPlayers, 4);
    assert.equal(byId.get(half.id).minPlayers, 3);
    assert.equal(byId.get(half.id).maxPlayers, null, 'a half-set range was topped up');
    assert.equal(byId.get(half.id).image, null);

    assert.deepEqual(await repo.fillGameCards(T, round.id, []), { updated: 0 });
    assert.equal(await repo.fillGameCards(T, 'no-such-round', [{ gameId: bare.id, ...card }]), null);
    assert.equal(await repo.fillGameCards(OTHER, round.id, [{ gameId: bare.id, ...card }]), null,
      'another tenant must not reach the round');
  });

  test('createGame stores resolved provider info; free-text games stay byte-identical', async () => {
    const round = await freshRound();
    const withInfo = await repo.createGame(T, round.id, gameFields({
      ...FULL_INFO, providerInfoAt: new Date().toISOString(),
    }));
    for (const key of INFO_FIELDS) assert.deepEqual(withInfo[key], FULL_INFO[key], `${key} not stored on create`);
    assert.equal(typeof withInfo.providerInfoAt, 'string');
    const reread = (await repo.getRound(T, round.id)).games.find((g) => g.id === withInfo.id);
    for (const key of INFO_FIELDS) assert.deepEqual(reread[key], FULL_INFO[key], `${key} lost on re-read`);

    // A free-text game grows none of the keys, even though the route now passes
    // the whole set through with nulls in it.
    const plain = await repo.createGame(T, round.id, gameFields({ title: 'Frei', ...NO_INFO }));
    for (const key of INFO_FIELDS) assert.equal(key in plain, false, `${key} present on a free-text game`);
  });

  test('a field outside the set is ignored by both writers (#729)', async () => {
    /* `description` was one of these fields until #729. Both mutators copy
     * through the shared guard map rather than assigning the input, so a caller
     * still sending the old key writes nothing — which is what lets the field be
     * dropped without a migration or a purge (CLAUDE.md). Asserted on BOTH
     * backends because `updateGame` Object.assigns its patch, so an unguarded
     * write would reach the store on one side and split absent-key parity. */
    const round = await freshRound();
    const created = await repo.createGame(T, round.id, gameFields({ description: 'Verlagstext.' }));
    assert.equal('description' in created, false, 'createGame stored a dropped field');

    const game = await repo.createGame(T, round.id, gameFields({ title: 'Zwei' }));
    const info = await repo.setGameProviderInfo(T, round.id, game.id, { ...FULL_INFO, description: 'Verlagstext.' });
    assert.equal('description' in info, false, 'setGameProviderInfo stored a dropped field');
    assert.equal(info.weight, FULL_INFO.weight, 'the rest of the write was skipped too');

    const reread = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    assert.equal('description' in reread, false, 'a dropped field survived a re-read');
  });

  /* ------------------------- expansions (#653) ------------------------------ */

  const expFields = (over = {}) => ({ title: 'Seefahrer', source: null, minPlayers: null, maxPlayers: null, ...over });

  test('setGameExpansions mints ids + addedAt and leaves the key ABSENT until used', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields());
    // Absent-key parity: a game that never had expansions must not grow the key
    // in either backend (a Postgres column default or a `[]` here would split
    // them — .claude/rules/postgres-backend.md).
    assert.equal('expansions' in game, false);
    assert.equal('expansions' in (await repo.getRound(T, round.id)).games[0], false);

    const saved = await repo.setGameExpansions(T, round.id, game.id, [
      expFields({ title: '5–6 Spieler', minPlayers: 5, maxPlayers: 6 }),
      expFields(),
    ]);
    assert.equal(saved.expansions.length, 2);
    assert.ok(saved.expansions.every((e) => /^[0-9a-f]{16}$/.test(e.id)), 'ids are minted server-side');
    assert.ok(saved.expansions.every((e) => typeof e.addedAt === 'string'));
    assert.equal(saved.expansions[0].maxPlayers, 6);

    const reread = (await repo.getRound(T, round.id)).games[0];
    assert.deepEqual(reread.expansions, saved.expansions, 'and it survives a re-read');

    assert.equal(await repo.setGameExpansions(T, round.id, 'missing', []), null);
    assert.equal(await repo.setGameExpansions(T, 'missing', game.id, []), null);
    assert.equal(await repo.setGameExpansions(OTHER, round.id, game.id, []), null);
  });

  test('a re-save keeps a kept expansion\'s id and addedAt, and mints only for new ones', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields());
    const first = await repo.setGameExpansions(T, round.id, game.id, [expFields({ title: 'Seefahrer' })]);
    const kept = first.expansions[0];

    // Plant a distinguishable stored timestamp before re-saving. Comparing two
    // freshly minted ones instead would be VACUOUS: they land in the same
    // millisecond, so the assertion passes just as well against a merge that
    // re-stamps every entry (measured — the break was silent).
    const OLD = '2020-01-01T00:00:00.000Z';
    await repo.updateGame(T, round.id, game.id, { expansions: [{ ...kept, addedAt: OLD }] });

    // The client sends back the id it already holds; anything else is new. A
    // client-supplied id that is NOT on this game must not be honoured either.
    const second = await repo.setGameExpansions(T, round.id, game.id, [
      { ...expFields({ title: 'Seefahrer' }), id: kept.id },
      { ...expFields({ title: 'Städte & Ritter' }), id: 'not-a-real-id', addedAt: '1999-01-01T00:00:00.000Z' },
    ]);
    assert.equal(second.expansions[0].id, kept.id);
    assert.equal(second.expansions[0].addedAt, OLD, 'a kept entry does not look re-added');
    assert.notEqual(second.expansions[1].id, 'not-a-real-id', 'a caller cannot dictate an id');
    assert.notEqual(second.expansions[1].addedAt, '1999-01-01T00:00:00.000Z');

    // Dropping one is a plain replace.
    const third = await repo.setGameExpansions(T, round.id, game.id, [{ ...expFields({ title: 'Seefahrer' }), id: kept.id }]);
    assert.deepEqual(third.expansions.map((e) => e.title), ['Seefahrer']);
  });

  test('one count-carrying activity per save, and none when nothing was added', async () => {
    const round = await freshRound();
    const seat = round.members[0].id;
    const game = await repo.createGame(T, round.id, gameFields());

    // Two ticked at once is ONE row, not two — the games_imported reasoning.
    const saved = await repo.setGameExpansions(T, round.id, game.id, [expFields({ title: 'A' }), expFields({ title: 'B' })], seat);
    let feed = await repo.listActivities(T, round.id);
    let acts = feed.filter((a) => a.type === 'game_expansion_added');
    assert.equal(acts.length, 1);
    assert.equal(acts[0].count, 2);
    assert.equal(acts[0].title, game.title, 'the GAME\'s title — expansion titles stay on the game row');
    assert.equal(acts[0].gameId, game.id);
    assert.equal(acts[0].actorMemberId, seat);
    // Anti-vacuous: the feed really does hold the game_added too, so a filter
    // that matched nothing could not pass the assertions above.
    assert.equal(feed.filter((a) => a.type === 'game_added').length, 1);

    // A re-save of the same set adds nothing, so it is not an event.
    await repo.setGameExpansions(T, round.id, game.id, saved.expansions, seat);
    // Neither is a removal.
    await repo.setGameExpansions(T, round.id, game.id, [], seat);
    feed = await repo.listActivities(T, round.id);
    acts = feed.filter((a) => a.type === 'game_expansion_added');
    assert.equal(acts.length, 1, 'still just the one');

    // Absent, not null, without an actor — matching every other activity writer.
    await repo.setGameExpansions(T, round.id, game.id, [expFields({ title: 'C' })]);
    const anon = (await repo.listActivities(T, round.id))
      .filter((a) => a.type === 'game_expansion_added')
      .find((a) => !a.actorMemberId);
    assert.equal('actorMemberId' in anon, false);
  });

  test('expansions survive a move between rounds and a round copy, on fresh ids', async () => {
    const src = await freshRound();
    const dst = await freshRound({ name: 'Ziel' });
    const game = await repo.createGame(T, src.id, gameFields({ title: 'Catan' }));
    const saved = await repo.setGameExpansions(T, src.id, game.id, [expFields({ minPlayers: 5, maxPlayers: 6 })]);

    // A copy takes them along on FRESH ids — a shared id would alias the two
    // rounds in the JSON backend and make a redaction ambiguous in both.
    const copy = await repo.createRound(T, { name: 'Copy', members: ['Z'], importFromRoundId: src.id });
    assert.equal(copy.games[0].expansions.length, 1);
    assert.equal(copy.games[0].expansions[0].title, 'Seefahrer');
    assert.notEqual(copy.games[0].expansions[0].id, saved.expansions[0].id);

    // A move is a true reparent, so the game keeps its own row and its ids.
    await repo.moveGames(T, src.id, dst.id);
    const moved = (await repo.getRound(T, dst.id)).games.find((g) => g.title === 'Catan');
    assert.deepEqual(moved.expansions, saved.expansions);
  });

  test('an expansion title is redactable, and the expansion itself survives (#653)', async () => {
    const round = await freshRound();
    const other = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const saved = await repo.setGameExpansions(T, round.id, game.id, [
      expFields({ title: 'Seefahrer', minPlayers: 3, maxPlayers: 6 }),
      expFields({ title: 'Städte & Ritter' }),
    ]);
    const target = saved.expansions[0];

    // The operator picks from a flat list, so the surface has to offer them.
    const content = await repo.roundContent(round.id);
    assert.deepEqual(content.expansions.map((e) => e.title), ['Seefahrer', 'Städte & Ritter']);
    assert.equal(content.expansions[0].id, target.id);
    assert.equal(other.id !== game.id, true);

    const done = await repo.redactText({ kind: 'expansion', roundId: round.id, id: target.id }, '[entfernt]');
    assert.equal(done.previous, 'Seefahrer');
    assert.equal(done.kind, 'expansion');
    assert.equal(done.roundId, round.id);

    const reread = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    assert.equal(reread.expansions[0].title, '[entfernt]');
    // Like a tag, the row survives: the id and the player range it widens by are
    // untouched, so redacting a name never silently shrinks a draw pool.
    assert.equal(reread.expansions[0].id, target.id);
    assert.equal(reread.expansions[0].maxPlayers, 6);
    assert.equal(reread.expansions[1].title, 'Städte & Ritter', 'its sibling is untouched');

    assert.equal(await repo.redactText({ kind: 'expansion', roundId: round.id, id: 'nope' }, 'x'), null);
  });

  /* ------------------ wished expansions (#664) ------------------------------ */

  // A wishlist import row for an expansion: an ordinary game row plus the base
  // games BGG says it belongs to. `wish` is the sixth argument to createGames.
  const wishExpansion = (externalId, parents, over = {}) =>
    bggFields(externalId, { expansionOf: parents, ...over });

  const importWish = (rid, fields) => repo.createGames(T, rid, fields, undefined, null, true);

  test('createGames persists expansionOf, and leaves the key ABSENT on a plain game', async () => {
    const round = await freshRound();
    const res = await importWish(round.id, [
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }]),
      bggFields('9209'),
    ]);
    assert.deepEqual(res.created[0].expansionOf, [{ providerId: '13', title: 'CATAN' }]);
    // Absent-key parity: an ordinary imported game must not grow the key in
    // either backend — and it is the key's PRESENCE that marks a row as an
    // expansion, so a `[]` default would make every wished game acquirable onto
    // another game (.claude/rules/postgres-backend.md).
    assert.equal('expansionOf' in res.created[1], false);
    const games = (await repo.getRound(T, round.id)).games;
    assert.deepEqual(games[0].expansionOf, [{ providerId: '13', title: 'CATAN' }]);
    assert.equal('expansionOf' in games[1], false, 'and it survives a re-read absent');
    // An empty parent list is a real state — BGG does not always report an
    // inbound link — and must round-trip as [] rather than collapsing to absent.
    const orphan = await importWish(round.id, [wishExpansion('4002', [])]);
    assert.deepEqual(orphan.created[0].expansionOf, []);
  });

  test('createGame persists expansionOf too, and leaves the key ABSENT otherwise (#703)', async () => {
    // The singular add is the hand-add path's writer (a BGG expansion wished
    // through the add-game search); same absent-key parity rules as the bulk
    // import above.
    const round = await freshRound();
    const marked = await repo.createGame(T, round.id,
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }], { wish: true }), undefined);
    assert.deepEqual(marked.expansionOf, [{ providerId: '13', title: 'CATAN' }]);
    const orphan = await repo.createGame(T, round.id,
      wishExpansion('4002', [], { wish: true }), undefined);
    assert.deepEqual(orphan.expansionOf, []);
    const plain = await repo.createGame(T, round.id, bggFields('9209', { wish: true }), undefined);
    assert.equal('expansionOf' in plain, false);

    const games = (await repo.getRound(T, round.id)).games;
    assert.deepEqual(games.find((g) => g.id === marked.id).expansionOf,
      [{ providerId: '13', title: 'CATAN' }]);
    assert.deepEqual(games.find((g) => g.id === orphan.id).expansionOf, []);
    assert.equal('expansionOf' in games.find((g) => g.id === plain.id), false,
      'absent after a re-read too');
  });

  /* ------------------ the picked edition (#742) ----------------------------- */

  test('both writers persist the picked edition, and leave the key ABSENT otherwise', async () => {
    // Same absent-key parity rules as expansionOf above, and the same reason for
    // covering BOTH writers: the single add and the bulk import build their rows
    // independently in each backend, so a field wired into one is silently
    // missing from the other (.claude/rules/postgres-backend.md).
    const edition = { name: 'Deutsche Erstausgabe', year: 2021, languages: ['German'] };
    const round = await freshRound();

    const picked = await repo.createGame(T, round.id, bggFields('342942', { edition }), undefined);
    assert.deepEqual(picked.edition, edition);
    const plain = await repo.createGame(T, round.id, bggFields('13'), undefined);
    assert.equal('edition' in plain, false);

    const imported = await repo.createGames(T, round.id, [
      bggFields('230802', { edition }),
      bggFields('9209'),
    ], undefined, null);
    assert.deepEqual(imported.created[0].edition, edition);
    assert.equal('edition' in imported.created[1], false);

    const games = (await repo.getRound(T, round.id)).games;
    const byId = Object.fromEntries(games.map((g) => [g.id, g]));
    // The languages array is what selects the price edition, so it has to survive
    // the round trip as an array rather than as a JSON string — the serialization
    // footgun the Knex query builder exists to sidestep.
    assert.deepEqual(byId[picked.id].edition, edition);
    assert.deepEqual(byId[imported.created[0].id].edition.languages, ['German']);
    assert.equal('edition' in byId[plain.id], false, 'and it survives a re-read absent');
    assert.equal('edition' in byId[imported.created[1].id], false);
  });

  test('updateGame replaces and CLEARS the edition', async () => {
    // The route sends `null` to clear, exactly as it does for `source` on an
    // unlink — a stored edition must not outlive the cover it describes.
    const round = await freshRound();
    const game = await repo.createGame(T, round.id,
      bggFields('342942', { edition: { name: 'Deutsche Erstausgabe', year: 2021, languages: ['German'] } }), undefined);

    const swapped = await repo.updateGame(T, round.id, game.id,
      { edition: { name: 'English first edition', year: 2019, languages: ['English'] } });
    assert.deepEqual(swapped.edition, { name: 'English first edition', year: 2019, languages: ['English'] });

    const cleared = await repo.updateGame(T, round.id, game.id, { edition: null });
    assert.equal(cleared.edition, null);
    assert.equal((await repo.getRound(T, round.id)).games[0].edition, null, 'and it stays cleared');
  });

  test('acquireWishExpansion moves the wish onto its base game in ONE step', async () => {
    const round = await freshRound();
    const seat = round.members[0].id;
    const base = await repo.createGame(T, round.id, gameFields({
      title: 'Catan',
      source: { provider: 'bgg', externalId: '13', url: 'https://boardgamegeek.com/boardgame/13' },
    }));
    const { created } = await importWish(round.id, [
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }], { minPlayers: 5, maxPlayers: 6 }),
    ]);
    const wish = created[0];

    const res = await repo.acquireWishExpansion(T, round.id, wish.id, base.id, null, seat);
    assert.equal(res.game.id, base.id);
    assert.equal(res.game.expansions.length, 1);
    // The stored entry is the shape PUT …/expansions produces, so an expansion
    // that arrived through the wish list is indistinguishable from a ticked one.
    const entry = res.game.expansions[0];
    assert.match(entry.id, /^[0-9a-f]{16}$/);
    assert.equal(entry.title, 'Game 325');
    assert.equal(entry.minPlayers, 5);
    assert.equal(entry.maxPlayers, 6);
    assert.deepEqual(entry.source, wish.source);
    assert.ok(typeof entry.addedAt === 'string');
    assert.equal('image' in entry, false, 'an expansion carries no cover anywhere in the app');

    // BOTH halves, or the operation was not atomic: the row is gone AND the
    // entry is on the base game, after a fresh read.
    const reread = await repo.getRound(T, round.id);
    assert.deepEqual(reread.games.map((g) => g.title), ['Catan']);
    assert.deepEqual(reread.games[0].expansions, res.game.expansions);

    // The acquisition IS the event — the same activity a tick on the detail page
    // writes, naming the GAME rather than the expansion.
    const acts = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_expansion_added');
    assert.equal(acts.length, 1);
    assert.equal(acts[0].count, 1);
    assert.equal(acts[0].title, 'Catan');
    assert.equal(acts[0].gameId, base.id);
    assert.equal(acts[0].actorMemberId, seat);
    // Wanting it was silent, so there must be exactly ONE game_added: the base
    // game's own. Anti-vacuous for the filter above too.
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_added').length, 1);
  });

  test('acquireWishExpansion refuses anything that is not a wished expansion', async () => {
    const round = await freshRound();
    const base = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const { created } = await importWish(round.id, [
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }]),
      bggFields('9209'),
    ]);
    const [wish, plainWish] = created;

    assert.equal(await repo.acquireWishExpansion(T, round.id, 'missing', base.id, null), null);
    assert.equal(await repo.acquireWishExpansion(T, 'missing', wish.id, base.id, null), null);
    assert.equal(await repo.acquireWishExpansion(OTHER, round.id, wish.id, base.id, null), null);
    // A wished GAME has no expansionOf key, so it can never be folded into
    // another game's expansion list — where it would stop being votable with no
    // way back.
    assert.equal(await repo.acquireWishExpansion(T, round.id, plainWish.id, base.id, null), 'not_wish');
    // Neither can a game that is on the shelf.
    assert.equal(await repo.acquireWishExpansion(T, round.id, base.id, plainWish.id, null), 'not_wish');
    assert.equal(await repo.acquireWishExpansion(T, round.id, wish.id, 'nope', null), 'unknown_base');
    assert.equal(await repo.acquireWishExpansion(T, round.id, wish.id, wish.id, null), 'unknown_base');

    // Every refusal left the shelf exactly as it was.
    const reread = await repo.getRound(T, round.id);
    assert.deepEqual(reread.games.map((g) => g.title).sort(), ['Catan', 'Game 325', 'Game 9209']);
    assert.equal('expansions' in reread.games.find((g) => g.title === 'Catan'), false);
  });

  test('acquireWishExpansion refuses over quota WHOLE, keeping the wish', async () => {
    const round = await freshRound();
    const base = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    await repo.setGameExpansions(T, round.id, base.id, [expFields({ title: 'Städte & Ritter' })]);
    const { created } = await importWish(round.id, [
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }]),
    ]);
    const wish = created[0];

    const refused = await repo.acquireWishExpansion(T, round.id, wish.id, base.id, { maxExpansions: 1 });
    assert.equal(refused, 'quota_expansions');
    // The wish is the only record that the group wanted this, so a refusal has
    // to leave it standing — a half-applied acquire has no undo.
    const reread = await repo.getRound(T, round.id);
    assert.ok(reread.games.some((g) => g.id === wish.id), 'the refused wish was deleted anyway');
    assert.equal(reread.games.find((g) => g.id === base.id).expansions.length, 1);

    // Room for one more goes through.
    const ok = await repo.acquireWishExpansion(T, round.id, wish.id, base.id, { maxExpansions: 2 });
    assert.equal(ok.game.expansions.length, 2);
  });

  test('acquiring an expansion the game already owns drops the wish without duplicating it', async () => {
    const round = await freshRound();
    const base = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const source = { provider: 'bgg', externalId: '325', url: 'https://boardgamegeek.com/boardgameexpansion/325' };
    await repo.setGameExpansions(T, round.id, base.id, [expFields({ title: 'Seefahrer', source })]);
    const { created } = await importWish(round.id, [
      wishExpansion('325', [{ providerId: '13', title: 'CATAN' }]),
    ]);

    const res = await repo.acquireWishExpansion(T, round.id, created[0].id, base.id, null);
    assert.equal(res.game.expansions.length, 1, 'the same provider record must not land twice');
    assert.equal(res.game.expansions[0].title, 'Seefahrer', 'and the stored entry is untouched');
    const reread = await repo.getRound(T, round.id);
    assert.equal(reread.games.length, 1, 'the wish row still goes — the group has it either way');
  });

  // #250: Active / Retired / Completed are mutually exclusive, and the data
  // layer — not just the UI — is what enforces it, so a client that calls both
  // endpoints can never produce a game that is in two archives at once.
  test('completeGame archives a game and clears any retired state (and vice versa)', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Pandemic Legacy' }));
    assert.equal(game.completed, false);
    assert.equal(game.completedAt, null);

    const done = await repo.completeGame(T, round.id, game.id, true);
    assert.equal(done.completed, true);
    assert.ok(done.completedAt, 'a completion timestamp is stamped');
    assert.ok((await repo.listActivities(T, round.id)).some((a) => a.type === 'game_completed'));

    // Retiring a completed game moves it across, it does not stack.
    const retired = await repo.retireGame(T, round.id, game.id, true);
    assert.equal(retired.retired, true);
    assert.equal(retired.completed, false);
    assert.equal(retired.completedAt, null);

    // ...and back the other way.
    const again = await repo.completeGame(T, round.id, game.id, true);
    assert.equal(again.completed, true);
    assert.equal(again.retired, false);
    assert.equal(again.retiredAt, null);

    // Un-completing returns it to the active collection.
    const active = await repo.completeGame(T, round.id, game.id, false);
    assert.equal(active.completed, false);
    assert.equal(active.completedAt, null);
    assert.equal(active.retired, false);
    assert.ok((await repo.listActivities(T, round.id)).some((a) => a.type === 'game_uncompleted'));

    assert.equal(await repo.completeGame(T, round.id, 'missing', true), null);
    assert.equal(await repo.completeGame(T, 'missing', game.id, true), null);
  });

  // #560: the Wunschliste is the THIRD state, and the exclusivity is three-way.
  // Each of the three mutators has to clear the other two, in both backends —
  // a game listed as both wished-for and retired is a game the round both wants
  // and has thrown out.
  test('wishGame is mutually exclusive with BOTH archives, in both directions', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Ark Nova' }));
    assert.equal(game.wish, false);
    assert.equal(game.wishAt, null);

    const wished = await repo.wishGame(T, round.id, game.id, true);
    assert.equal(wished.wish, true);
    assert.ok(wished.wishAt, 'a wish timestamp is stamped');

    // Retiring a wish clears it — and so does completing one.
    const retired = await repo.retireGame(T, round.id, game.id, true);
    assert.equal(retired.retired, true);
    assert.equal(retired.wish, false);
    assert.equal(retired.wishAt, null);

    await repo.wishGame(T, round.id, game.id, true);
    const done = await repo.completeGame(T, round.id, game.id, true);
    assert.equal(done.completed, true);
    assert.equal(done.wish, false);
    assert.equal(done.wishAt, null);

    // ...and wishing for an archived game clears whichever archive it was in.
    const again = await repo.wishGame(T, round.id, game.id, true);
    assert.equal(again.wish, true);
    assert.equal(again.completed, false);
    assert.equal(again.completedAt, null);
    assert.equal(again.retired, false);
    assert.equal(again.retiredAt, null);

    assert.equal(await repo.wishGame(T, round.id, 'missing', true), null);
    assert.equal(await repo.wishGame(T, 'missing', game.id, true), null);
  });

  // Only the ACQUISITION is an event: clearing the flag writes the ordinary
  // `game_added` activity, so a game reaching the shelf via the wish list is
  // indistinguishable from one added directly. Setting it writes nothing —
  // wanting a game is not something the Chronik reports.
  test('a wish is silent; putting it on the shelf writes game_added', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Wingspan', wish: true }));
    assert.equal(game.wish, true);
    assert.ok(game.wishAt);
    assert.equal(
      (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_added').length, 0,
      'creating a wish must write no Chronik entry',
    );

    await repo.wishGame(T, round.id, game.id, false);
    const added = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_added');
    assert.equal(added.length, 1, 'reaching the shelf writes exactly one game_added');
    assert.equal(added[0].title, 'Wingspan');

    // Going back onto the list writes nothing further.
    await repo.wishGame(T, round.id, game.id, true);
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_added').length, 1);
  });

  // Absent-key parity (.claude/rules/postgres-backend.md): every creation path
  // writes both keys, so the two backends agree, and a PRE-EXISTING game that
  // carries neither still reads as a non-wish everywhere.
  test('wish/wishAt are written by every creation path, and absent reads as false', async () => {
    const round = await freshRound();
    const one = await repo.createGame(T, round.id, gameFields({ title: 'Solo' }));
    assert.equal(one.wish, false);
    assert.equal(one.wishAt, null);

    const bulk = await repo.createGames(T, round.id, [gameFields({ title: 'Bulk' })], undefined, null);
    assert.equal(bulk.created[0].wish, false);
    assert.equal(bulk.created[0].wishAt, null);

    const wishes = await repo.createGames(T, round.id, [gameFields({ title: 'Wanted' })], undefined, null, true);
    assert.equal(wishes.created[0].wish, true);
    assert.ok(wishes.created[0].wishAt);
    assert.equal(
      (await repo.listActivities(T, round.id)).filter((a) => a.type === 'games_imported').length, 1,
      'only the OWNED import writes a games_imported entry',
    );

    // The copy a new round takes writes them too — and takes no wishes with it.
    const copy = await repo.createRound(T, { name: 'Copy', members: ['A'], importFromRoundId: round.id });
    assert.deepEqual(copy.games.map((g) => g.title).sort(), ['Bulk', 'Solo']);
    copy.games.forEach((g) => {
      assert.equal(g.wish, false);
      assert.equal(g.wishAt, null);
    });
    assert.equal((await repo.getRoundSummary(T, copy.id)).gameCount, 2);
  });

  // The GAME PREDATING #560 carries neither key, and no repo method can produce
  // one — every creation path writes both — so it is deliberately NOT tested
  // here. `updateGame(…, { wish: undefined })` looks like it would, and does
  // not: JSON.stringify drops an undefined value, so the Postgres patch is `{}`
  // and the stored `false` survives, i.e. the assertion would pass without ever
  // seeing an absent key on the backend that actually runs in production.
  // `test/repo.postgres.test.js` inserts a legacy-shaped row through knex
  // instead, which is the only way to construct the case at all.

  // A wish counts as neither an active game nor an archived one: the home
  // screen's gameCount and the operator summary's activeGames both drop it.
  test('a wish is excluded from gameCount and from tenantSummary activeGames', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    const want = await repo.createGame(T, round.id, gameFields({ title: 'Wanted' }));

    assert.equal((await repo.getRoundSummary(T, round.id)).gameCount, 2);
    await repo.wishGame(T, round.id, want.id, true);
    assert.equal((await repo.getRoundSummary(T, round.id)).gameCount, 1);

    const summary = await repo.tenantSummary(T);
    const row = summary.rounds.find((r) => r.id === round.id);
    assert.equal(row.games, 2, 'a wish still holds a row (the quota counts it)');
    assert.equal(row.activeGames, 1);
  });

  // A wish is deletable exactly like an archived game — the guard is "not in the
  // active collection", not "in one of the two archives".
  test('deleteGame accepts a wish', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Wanted', image: '/uploads/w.png' }));
    assert.equal(await repo.deleteGame(T, round.id, game.id), 'not_archived');
    await repo.wishGame(T, round.id, game.id, true);
    assert.deepEqual(await repo.deleteGame(T, round.id, game.id), { image: '/uploads/w.png', photos: [] });
    assert.equal((await repo.getRound(T, round.id)).games.length, 0);
  });

  // Removing a wish is the one half of the wish list that used to be LOUD
  // (#863). Every other wish transition is silent — creating one, importing a
  // BGG wishlist, moving a shelf game onto the list, editing one — because the
  // group never owned the game. Its removal carries even less information, so
  // the deletion path (written for retired/completed games, which really were
  // on the shelf) must skip the entry too.
  test('deleting a wish writes NO game_deleted entry', async () => {
    const round = await freshRound();
    const wanted = await repo.createGame(T, round.id, gameFields({ title: 'Wanted' }));
    const owned = await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    await repo.wishGame(T, round.id, wanted.id, true);
    await repo.retireGame(T, round.id, owned.id, true);

    await repo.deleteGame(T, round.id, wanted.id);
    assert.equal(
      (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_deleted').length, 0,
      'a wish was never on the shelf, so its removal is not a Chronik event',
    );

    // The guard is the wish flag, not "deleteGame went quiet": an archived game
    // was owned, and its deletion still reports.
    await repo.deleteGame(T, round.id, owned.id);
    const deleted = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_deleted');
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0].title, 'Owned');
  });

  // #1681: a GUEST GAME — a box a session guest brought — is the fourth state
  // off the shelf. It is created silent (the round acquired nothing), it is
  // counted nowhere a shelf figure is, and the key is ABSENT on every other game
  // so an ordinary row is byte-identical to what it always was.
  test('a guest game is created silent, and only a guest game carries the key', async () => {
    const round = await freshRound();
    const plain = await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    assert.equal('guestGame' in plain, false, 'an ordinary game grows no guestGame key');
    const guest = await repo.createGame(T, round.id, gameFields({ title: 'Azul', guestGame: true }));
    assert.equal(guest.guestGame, true);
    assert.equal(guest.wish, false);
    assert.equal('ownerIds' in guest, false, 'a guest game is owned by nobody here');
    const added = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_added');
    assert.deepEqual(added.map((a) => a.title), ['Owned'], 'bringing a game is not an acquisition');
    assert.equal((await repo.getRound(T, round.id)).games.find((g) => g.id === guest.id).guestGame, true);
  });

  test('a guest game is excluded from gameCount, activeGames and a round copy', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    await repo.createGame(T, round.id, gameFields({ title: 'Azul', guestGame: true }));
    assert.equal((await repo.getRoundSummary(T, round.id)).gameCount, 1);
    const row = (await repo.tenantSummary(T)).rounds.find((r) => r.id === round.id);
    assert.equal(row.games, 2, 'a guest game still holds a row (the quota counts it)');
    assert.equal(row.activeGames, 1);
    const copy = await repo.createRound(T, { name: 'Copy', members: ['A'], importFromRoundId: round.id });
    assert.deepEqual(copy.games.map((g) => g.title), ['Owned']);
  });

  // Leaving the state: onto the shelf is an ACQUISITION (the ordinary
  // game_added, like a wish reaching the shelf); onto the wish list is silent.
  test('releaseGuestGame moves a guest game onto the shelf or the wish list', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'Azul', guestGame: true }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Cascadia', guestGame: true }));

    const shelved = await repo.releaseGuestGame(T, round.id, a.id, 'shelf');
    assert.equal('guestGame' in shelved, false, 'the key goes, so the row reads as any shelf game');
    assert.equal(shelved.wish, false);
    const wished = await repo.releaseGuestGame(T, round.id, b.id, 'wish');
    assert.equal('guestGame' in wished, false);
    assert.equal(wished.wish, true);
    assert.ok(wished.wishAt);

    const added = (await repo.listActivities(T, round.id)).filter((x) => x.type === 'game_added');
    assert.deepEqual(added.map((x) => x.title), ['Azul'], 'only the shelf move is an event');
    assert.equal((await repo.getRoundSummary(T, round.id)).gameCount, 1);

    // Only a guest game can be released — a second call is refused, not repeated.
    assert.equal(await repo.releaseGuestGame(T, round.id, a.id, 'shelf'), 'not_guest_game');
    assert.equal(await repo.releaseGuestGame(T, round.id, 'missing', 'shelf'), null);
    assert.equal(await repo.releaseGuestGame(T, 'missing', a.id, 'shelf'), null);
    assert.equal(await repo.releaseGuestGame(OTHER, round.id, a.id, 'shelf'), null);
  });

  // Exclusivity, four-way: setting any other state takes the game out of this one.
  test('retiring, completing or wishing a guest game clears the guest state', async () => {
    const round = await freshRound();
    for (const [name, call] of [
      ['retire', (gid) => repo.retireGame(T, round.id, gid, true)],
      ['complete', (gid) => repo.completeGame(T, round.id, gid, true)],
      ['wish', (gid) => repo.wishGame(T, round.id, gid, true)],
      ['bulk retire', async (gid) => {
        await repo.retireGames(T, round.id, [gid]);
        return (await repo.getRound(T, round.id)).games.find((g) => g.id === gid);
      }],
    ]) {
      const g = await repo.createGame(T, round.id, gameFields({ title: name, guestGame: true }));
      const after = await call(g.id);
      assert.equal('guestGame' in after, false, `${name} must clear guestGame`);
    }
  });

  test('deleteGame accepts a guest game, and writes no game_deleted entry', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul', guestGame: true, image: '/uploads/a.png' }));
    assert.deepEqual(await repo.deleteGame(T, round.id, g.id), { image: '/uploads/a.png', photos: [] });
    assert.equal((await repo.listActivities(T, round.id)).filter((a) => a.type === 'game_deleted').length, 0);
  });

  // The bulk counterpart (#863). The count reports what the round actually
  // OWNED, while the returned `deleted` keeps counting every removed row — that
  // is what the caller's toast reports. An all-wish selection (the only shape
  // the wish list's own bulk action can produce, since each archive screen shows
  // one kind) writes no entry at all.
  test('deleteGames counts only non-wishes, and is silent when all were wishes', async () => {
    const round = await freshRound();
    const w1 = await repo.createGame(T, round.id, gameFields({ title: 'W1' }));
    const w2 = await repo.createGame(T, round.id, gameFields({ title: 'W2' }));
    const owned = await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    await repo.wishGame(T, round.id, w1.id, true);
    await repo.wishGame(T, round.id, w2.id, true);

    assert.deepEqual(await repo.deleteGames(T, round.id, [w1.id, owned.id]), { deleted: 2, images: [] });
    const mixed = (await repo.listActivities(T, round.id)).filter((a) => a.type === 'games_deleted');
    assert.equal(mixed.length, 1, 'a mixed selection still writes one counted row');
    assert.equal(mixed[0].count, 1, 'the count is what was owned, not what was removed');

    assert.deepEqual(await repo.deleteGames(T, round.id, [w2.id]), { deleted: 1, images: [] });
    assert.equal(
      (await repo.listActivities(T, round.id)).filter((a) => a.type === 'games_deleted').length, 1,
      'an all-wish selection adds nothing',
    );
  });

  // A completed game is deletable exactly like a retired one — the delete guard
  // covers both archives, not just `retired`.
  test('deleteGame accepts a completed game', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Done', image: '/uploads/d.png' }));
    assert.equal(await repo.deleteGame(T, round.id, game.id), 'not_archived');
    await repo.completeGame(T, round.id, game.id, true);
    assert.deepEqual(await repo.deleteGame(T, round.id, game.id), { image: '/uploads/d.png', photos: [] });
    assert.equal((await repo.getRound(T, round.id)).games.length, 0);
  });

  test('deleteGame refuses active games, scrubs retired ones from sessions', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ image: '/uploads/x.png' }));
    const keep = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [game.id, keep.id], votes: { m1: { [game.id]: { rating: 5 } } },
      chosenGameId: game.id, chosenAt: 't', finished: true, finishedAt: 't', winnerIds: ['m1'],
      cancelled: false, cancelledAt: null, done: true,
    });

    assert.equal(await repo.deleteGame(T, round.id, game.id), 'not_archived');
    await repo.retireGame(T, round.id, game.id, true);
    const result = await repo.deleteGame(T, round.id, game.id);
    assert.deepEqual(result, { image: '/uploads/x.png', photos: [] });

    const after = await repo.getRound(T, round.id);
    assert.equal(after.games.length, 1);
    const s = after.sessions.find((x) => x.id === session.id);
    assert.deepEqual(s.gameIds, [keep.id]); // scrubbed
    assert.equal(s.chosenGameId, null); // reset because the chosen game was deleted
    assert.equal(s.votes.m1[game.id], undefined);
    assert.ok((await repo.listActivities(T, round.id)).some((a) => a.type === 'game_deleted'));
    assert.equal(await repo.deleteGame(T, round.id, 'gone'), null);
  });

  // ---- Bulk shelf tidying (#832) ----
  // The counterparts of retireGame/deleteGame, for undoing a collection import.
  // Both backends must answer identically, including the two places they are
  // deliberately NOT the single-game path: an already-archived game is skipped
  // rather than refused, and bulk-delete accepts a game still on the shelf.

  test('retireGames retires the named games and counts what CHANGED', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'A' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    const c = await repo.createGame(T, round.id, gameFields({ title: 'C' }));
    await repo.retireGame(T, round.id, a.id, true);

    // `a` is already retired, so it is skipped rather than refused — and must
    // not be counted, or the caller's toast claims work that did not happen.
    assert.deepEqual(await repo.retireGames(T, round.id, [a.id, b.id]), { retired: 1 });

    const after = await repo.getRound(T, round.id);
    const byId = Object.fromEntries(after.games.map((g) => [g.id, g]));
    assert.equal(byId[a.id].retired, true);
    assert.equal(byId[b.id].retired, true);
    assert.ok(byId[b.id].retiredAt, 'the timestamp is stamped as the single path does');
    assert.equal(byId[c.id].retired, false, 'an unnamed game is untouched');
  });

  // Exclusivity is enforced in the repo, not the UI (#250/#560) — a bulk path
  // that skipped it could leave a game both wished-for and retired.
  test('retireGames clears the completed and wish flags it supersedes', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'A' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    await repo.completeGame(T, round.id, a.id, true);
    await repo.wishGame(T, round.id, b.id, true);

    assert.deepEqual(await repo.retireGames(T, round.id, [a.id, b.id]), { retired: 2 });
    const byId = Object.fromEntries((await repo.getRound(T, round.id)).games.map((g) => [g.id, g]));
    for (const g of [byId[a.id], byId[b.id]]) {
      assert.equal(g.retired, true);
      assert.equal(g.completed, false);
      assert.equal(g.wish, false);
    }
  });

  // ONE counted row, not N — the games_imported reasoning. An undo of a
  // 200-game import would otherwise bury every other event the round has had.
  test('both bulk paths write ONE counted activity, never one per game', async () => {
    const round = await freshRound();
    const ids = [];
    for (const title of ['A', 'B', 'C']) {
      ids.push((await repo.createGame(T, round.id, gameFields({ title }))).id);
    }
    await repo.retireGames(T, round.id, ids);
    await repo.deleteGames(T, round.id, ids);

    const acts = await repo.listActivities(T, round.id);
    const retired = acts.filter((a) => a.type === 'games_retired');
    const deleted = acts.filter((a) => a.type === 'games_deleted');
    assert.equal(retired.length, 1);
    assert.equal(retired[0].count, 3);
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0].count, 3);
    assert.equal(acts.filter((a) => a.type === 'game_retired').length, 0);
    assert.equal(acts.filter((a) => a.type === 'game_deleted').length, 0);
  });

  // A stale client is refused WHOLE rather than partly obeyed — moveGames'
  // 'unknown_game' contract, and for the same reason: silently acting on the
  // subset it got right is worse than an error the caller can show.
  test('both bulk paths refuse an id from another round, changing nothing', async () => {
    const round = await freshRound();
    const other = await freshRound({ name: 'Elsewhere' });
    const mine = await repo.createGame(T, round.id, gameFields({ title: 'Mine' }));
    const theirs = await repo.createGame(T, other.id, gameFields({ title: 'Theirs' }));

    assert.equal(await repo.retireGames(T, round.id, [mine.id, theirs.id]), 'unknown_game');
    assert.equal(await repo.deleteGames(T, round.id, [mine.id, theirs.id]), 'unknown_game');
    const after = await repo.getRound(T, round.id);
    assert.equal(after.games.length, 1);
    assert.equal(after.games[0].retired, false);
  });

  test('both bulk paths report a missing round as null', async () => {
    assert.equal(await repo.retireGames(T, 'nope', ['x']), null);
    assert.equal(await repo.deleteGames(T, 'nope', ['x']), null);
  });

  // A wrong-tenant call must look exactly like not-found — never a partial write.
  test('both bulk paths are tenant-scoped', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields({ title: 'A' }));
    assert.equal(await repo.retireGames(OTHER, round.id, [g.id]), null);
    assert.equal(await repo.deleteGames(OTHER, round.id, [g.id]), null);
    assert.equal((await repo.getRound(T, round.id)).games.length, 1);
  });

  // THE decision this pair exists for: unlike deleteGame, bulk-delete accepts a
  // game still on the shelf. Making the user retire 200 games and then delete
  // them is the two-step in bulk, i.e. the problem rather than the fix.
  test('deleteGames accepts an ACTIVE game, which deleteGame refuses', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields({ title: 'A', image: '/uploads/a.png' }));
    assert.equal(await repo.deleteGame(T, round.id, g.id), 'not_archived');
    assert.deepEqual(await repo.deleteGames(T, round.id, [g.id]),
      { deleted: 1, images: ['/uploads/a.png'] });
    assert.equal((await repo.getRound(T, round.id)).games.length, 0);
  });

  // Every deleted cover must come back, or a shelf purge silently leaks the
  // objects (.claude/rules/deletion-paths-must-free-cover-objects.md). A game
  // with no cover contributes nothing rather than a null the caller must filter.
  test('deleteGames returns every cover path and scrubs all of them in ONE pass', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'A', image: '/uploads/a.png' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'B', image: '/uploads/b.png' }));
    const bare = await repo.createGame(T, round.id, gameFields({ title: 'No cover', image: null }));
    const keep = await repo.createGame(T, round.id, gameFields({ title: 'Keep' }));
    const shared = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [a.id, keep.id], votes: { m1: { [a.id]: { rating: 5 }, [keep.id]: { rating: 3 } } },
      chosenGameId: a.id, chosenAt: 't', finished: true, finishedAt: 't', winnerIds: ['m1'],
      cancelled: false, cancelledAt: null, done: true,
    });
    const doomed = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [b.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    const res = await repo.deleteGames(T, round.id, [a.id, b.id, bare.id]);
    assert.equal(res.deleted, 3);
    assert.deepEqual([...res.images].sort(), ['/uploads/a.png', '/uploads/b.png']);

    const after = await repo.getRound(T, round.id);
    assert.deepEqual(after.games.map((g) => g.id), [keep.id]);
    const s = after.sessions.find((x) => x.id === shared.id);
    assert.deepEqual(s.gameIds, [keep.id]);
    assert.equal(s.chosenGameId, null, 'the chosen game was deleted, so the choice is reset');
    assert.equal(s.votes.m1[a.id], undefined);
    assert.equal(s.votes.m1[keep.id].rating, 3, 'the kept game keeps its vote');
    assert.equal(after.sessions.some((x) => x.id === doomed.id), false,
      'a session left with no games at all is dropped');
  });

  test('deleteGames drops the deleted games\' activity rows, keeping the others\'', async () => {
    const round = await freshRound();
    const a = await repo.createGame(T, round.id, gameFields({ title: 'A' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    await repo.deleteGames(T, round.id, [a.id]);
    const acts = await repo.listActivities(T, round.id);
    assert.equal(acts.some((x) => x.gameId === a.id), false);
    assert.equal(acts.some((x) => x.gameId === b.id), true);
  });

  test('isImageReferenced sees images across the tenant\'s rounds, not other tenants\'', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields({ image: '/uploads/shared.jpg' }));
    assert.equal(await repo.isImageReferenced(T, '/uploads/shared.jpg'), true);
    assert.equal(await repo.isImageReferenced(T, '/uploads/none.jpg'), false);
    // Image files never cross tenants, so neither does the reference check.
    assert.equal(await repo.isImageReferenced(OTHER, '/uploads/shared.jpg'), false);
  });

  test('createSession stores the draw-flow filter preset on the round (#252)', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const base = {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    };

    // Absent until a draw-flow session has ever run — both backends omit the
    // key entirely rather than emitting null.
    assert.equal('lastSessionFilters' in (await repo.getRound(T, round.id)), false);
    assert.equal('lastSessionFilters' in (await repo.listRounds(T)).find((r) => r.id === round.id), false);

    const filters = { tagIds: ['t1'], excludeTagIds: ['t2'], count: 4 };
    await repo.createSession(T, round.id, base, filters);
    assert.deepEqual((await repo.getRound(T, round.id)).lastSessionFilters, filters);
    assert.deepEqual(
      (await repo.listRounds(T)).find((r) => r.id === round.id).lastSessionFilters, filters);

    // Omitting the argument (direct-pick) leaves the stored preset untouched.
    await repo.createSession(T, round.id, base);
    assert.deepEqual((await repo.getRound(T, round.id)).lastSessionFilters, filters);

    const next = { tagIds: [], excludeTagIds: [], count: 1 };
    await repo.createSession(T, round.id, base, next);
    assert.deepEqual((await repo.getRound(T, round.id)).lastSessionFilters, next);

    // The tag-combination mode (#726) rides in the same JSONB blob, so it needs
    // no column and no migration — but it must survive the round trip on BOTH
    // backends (Postgres stores the preset with J(); a key that failed to
    // serialize would come back missing, and the sheet would silently reopen on
    // the wrong mode).
    const anyMode = { tagIds: ['t1', 't2'], excludeTagIds: [], count: 3, tagMode: 'any' };
    await repo.createSession(T, round.id, base, anyMode);
    assert.deepEqual((await repo.getRound(T, round.id)).lastSessionFilters, anyMode);
    assert.deepEqual(
      (await repo.listRounds(T)).find((r) => r.id === round.id).lastSessionFilters, anyMode);

    // And a later AND draw clears it — the preset is replaced, never merged, so
    // the key must be gone rather than left behind at its previous value.
    await repo.createSession(T, round.id, base, next);
    assert.equal('tagMode' in (await repo.getRound(T, round.id)).lastSessionFilters, false);
  });

  test('session mutators persist through getRound', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });
    assert.match(session.id, /^[0-9a-f]{16}$/);

    await repo.setSessionChoice(T, round.id, session.id, g.id);
    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: ['m1'] });
    const after = (await repo.getRound(T, round.id)).sessions[0];
    assert.equal(after.chosenGameId, g.id);
    assert.equal(after.finished, true);
    assert.deepEqual(after.winnerIds, ['m1']);

    assert.deepEqual(await repo.deleteSession(T, round.id, session.id), { images: [] });
    assert.equal(await repo.deleteSession(T, round.id, session.id), null);
  });

  // A session logged after the fact (#1616) is inserted LAST while belonging
  // earlier, so both backends must read a round's sessions back by createdAt —
  // Postgres from its `seq`-ordered rows, JSON from its insertion-ordered array.
  // Equal stamps keep insertion order, which is what lets the tables of one
  // split stay in the order they were written.
  test('a round reads its sessions by createdAt; setSessionDate moves all three stamps', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const blob = (createdAt, finished) => ({
      createdAt, gameIds: [g.id], votes: {}, chosenGameId: g.id, chosenAt: createdAt,
      finished, finishedAt: finished ? createdAt : null, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const march = await repo.createSession(T, round.id, blob('2026-03-10T20:00:00.000Z', true));
    const tieA = await repo.createSession(T, round.id, blob('2026-02-01T20:00:00.000Z', true));
    const tieB = await repo.createSession(T, round.id, blob('2026-02-01T20:00:00.000Z', false));
    const order = async () => (await repo.getRound(T, round.id)).sessions.map((s) => s.id);
    assert.deepEqual(await order(), [tieA.id, tieB.id, march.id], 'by date, ties in insertion order');
    assert.deepEqual((await repo.listRounds(T)).find((r) => r.id === round.id).sessions.map((s) => s.id),
      [tieA.id, tieB.id, march.id], 'the list read agrees with the single read');

    const at = '2026-01-15T20:00:00.000Z';
    const moved = await repo.setSessionDate(T, round.id, march.id, at,
      { at: 'now', type: 'redated' });
    assert.equal(moved.createdAt, at);
    assert.equal(moved.chosenAt, at);
    assert.equal(moved.finishedAt, at);
    assert.deepEqual(moved.events.map((e) => e.type), ['redated']);
    assert.deepEqual(await order(), [march.id, tieA.id, tieB.id]);

    // An unfinished session keeps a null finishedAt rather than gaining one.
    const open = await repo.setSessionDate(T, round.id, tieB.id, at);
    assert.equal(open.finishedAt, null);
    assert.equal(await repo.setSessionDate(T, round.id, 'missing', at), null);

    // And a finish with an explicit stamp keeps it, where an absent one is now.
    const kept = await repo.finishSession(T, round.id, tieA.id, { finished: true, winnerIds: [], at });
    assert.equal(kept.finishedAt, at);
  });

  // A live session is dated by its FINISH (#1725): `redate` moves the three
  // stamps to the finish moment, but only on the transition — the results
  // screen re-POSTs the finish on every winner tap, and those must not drag
  // the date forward again.
  test('finishSession with redate moves the date on the transition only', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const started = '2026-03-01T18:00:00.000Z';
    const blob = (chosen) => ({
      createdAt: started, gameIds: [g.id], votes: {}, chosenGameId: chosen ? g.id : null,
      chosenAt: chosen ? started : null, finished: false, finishedAt: null, winnerIds: [],
      cancelled: false, cancelledAt: null, done: true,
    });
    const played = '2026-03-11T21:00:00.000Z';
    const s = await repo.createSession(T, round.id, blob(true));
    const done = await repo.finishSession(T, round.id, s.id, { finished: true, winnerIds: [], at: played, redate: true });
    assert.equal(done.createdAt, played);
    assert.equal(done.chosenAt, played);
    assert.equal(done.finishedAt, played);

    const later = '2026-03-20T10:00:00.000Z';
    const tapped = await repo.finishSession(T, round.id, s.id, { finished: true, winnerIds: ['m1'], at: later, redate: true });
    assert.equal(tapped.createdAt, played, 'a re-POST on a finished session keeps its date');
    assert.equal(tapped.chosenAt, played);

    // No chosen game: chosenAt stays null rather than gaining a stamp.
    const bare = await repo.createSession(T, round.id, blob(false));
    const bareDone = await repo.finishSession(T, round.id, bare.id, { finished: true, winnerIds: [], at: played, redate: true });
    assert.equal(bareDone.createdAt, played);
    assert.equal(bareDone.chosenAt, null);

    // Without the flag nothing but finishedAt moves — the demo seeder's path.
    const plain = await repo.createSession(T, round.id, blob(true));
    const plainDone = await repo.finishSession(T, round.id, plain.id, { finished: true, winnerIds: [], at: played });
    assert.equal(plainDone.createdAt, started);
    assert.equal(plainDone.finishedAt, played);
  });

  // „Wie war's?" (#1838): a verdict is set, replaced and cleared to ABSENCE, only
  // ever on a played session's chosen game, and a game leaving the session takes
  // its verdicts with it, as it takes its votes.
  test('verdicts: set, replace, clear to absence; played game only; removal drops them', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const other = await repo.createGame(T, round.id, gameFields({ title: 'Other' }));
    const session = await repo.createSession(T, round.id, {
      createdAt: '2026-11-08T18:00:00.000Z', gameIds: [g.id, other.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const read = async () => (await repo.getRound(T, round.id)).sessions.find((x) => x.id === session.id);
    const [a, b] = round.members.map((m) => m.id);

    await repo.setSessionChoice(T, round.id, session.id, g.id);
    await repo.setSessionVerdict(T, round.id, session.id, a, g.id, 4);
    assert.equal('verdicts' in await read(), false, 'an unfinished session takes no verdict');

    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [] });
    await repo.setSessionVerdict(T, round.id, session.id, a, other.id, 4);
    assert.equal('verdicts' in await read(), false, 'nor a verdict on a game that was not played');

    await repo.setSessionVerdict(T, round.id, session.id, a, g.id, 4);
    await repo.setSessionVerdict(T, round.id, session.id, b, g.id, 2);
    await repo.setSessionVerdict(T, round.id, session.id, a, g.id, 5);
    assert.deepEqual((await read()).verdicts, { [a]: { [g.id]: { rating: 5 } }, [b]: { [g.id]: { rating: 2 } } });

    await repo.setSessionVerdict(T, round.id, session.id, b, g.id, null);
    assert.deepEqual((await read()).verdicts, { [a]: { [g.id]: { rating: 5 } } }, 'clearing drops the person');
    await repo.setSessionVerdict(T, round.id, session.id, a, g.id, null);
    assert.equal('verdicts' in await read(), false, 'clearing the last one removes the key');

    await repo.setSessionVerdict(T, round.id, session.id, a, g.id, 3);
    await repo.removeSessionGame(T, round.id, session.id, g.id);
    assert.equal('verdicts' in await read(), false, 'a removed game takes its verdicts with it');
  });

  // A session's playing time (#1770). Choosing a game stamps the timer and
  // clearing the choice drops it; the finish TRANSITION records the elapsed
  // minutes (never over a figure already there); setSessionDuration sets and
  // clears to absence, and writes nothing on an unfinished session.
  test('the play timer: choice stamps it, finish records it, setSessionDuration sets and clears', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: '2026-11-08T18:00:00.000Z', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const read = async () => (await repo.getRound(T, round.id)).sessions[0];
    const chosen = await repo.setSessionChoice(T, round.id, session.id, g.id);
    assert.equal(chosen.startedPlayingAt, chosen.chosenAt, 'the timer starts with the choice');
    const cleared = await repo.setSessionChoice(T, round.id, session.id, null);
    assert.equal('startedPlayingAt' in cleared, false, 'and is dropped with it');
    await repo.setSessionChoice(T, round.id, session.id, g.id);

    assert.equal((await repo.setSessionDuration(T, round.id, session.id, 50)).durationMinutes, undefined,
      'an unfinished session takes no minutes');
    const done = await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [] });
    assert.equal('durationMinutes' in done, false, 'a play under the floor records nothing');

    // A start an hour back, written as the stored state a reload would read.
    const timed = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: g.id, chosenAt: 't',
      startedPlayingAt: new Date(Date.now() - 61 * 60000).toISOString(),
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const finished = await repo.finishSession(T, round.id, timed.id, { finished: true, winnerIds: [] });
    assert.equal(finished.durationMinutes, 61);
    const tap = await repo.finishSession(T, round.id, timed.id, { finished: true, winnerIds: [] });
    assert.equal(tap.durationMinutes, 61, 'a re-finish leaves it');

    await repo.setSessionDuration(T, round.id, session.id, 95);
    assert.equal((await read()).durationMinutes, 95);
    await repo.setSessionDuration(T, round.id, session.id, null);
    assert.equal('durationMinutes' in (await read()), false, 'null clears to absence');
  });

  // A finished session's points (#1630). Absent-key parity both ways: an empty
  // object CLEARS the key rather than storing {}, un-finishing keeps the points,
  // and removing the played game takes them with its result. lowScoreWins on a
  // game is the same shape — `false` deletes it.
  test('setSessionScores stores, clears and survives un-finishing; lowScoreWins clears to absence', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: g.id, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const read = async () => (await repo.getRound(T, round.id)).sessions[0];
    assert.equal('scores' in (await read()), false, 'a session grows no key on its own');

    const saved = await repo.setSessionScores(T, round.id, session.id, { m1: 42, m2: -3 }, { at: 'now', type: 'scored' });
    assert.deepEqual(saved.scores, { m1: 42, m2: -3 });
    assert.deepEqual(saved.events.map((e) => e.type), ['scored']);
    assert.deepEqual((await read()).scores, { m1: 42, m2: -3 });

    await repo.finishSession(T, round.id, session.id, { finished: false, winnerIds: [] });
    assert.deepEqual((await read()).scores, { m1: 42, m2: -3 }, 'un-finishing keeps the points');
    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [] });

    await repo.setSessionScores(T, round.id, session.id, {});
    assert.equal('scores' in (await read()), false, 'an empty object clears the key');

    await repo.setSessionScores(T, round.id, session.id, { m1: 7 });
    await repo.removeSessionGame(T, round.id, session.id, g.id);
    assert.equal('scores' in (await read()), false, 'removing the played game drops its points');
    // The session is no longer finished, so a late write (a PUT validated
    // before the removal) lands nothing and logs nothing.
    const eventsBefore = (await read()).events.length;
    await repo.setSessionScores(T, round.id, session.id, { m1: 3 }, { at: 'now', type: 'scored' });
    assert.equal('scores' in (await read()), false, 'no points on an un-played session');
    assert.equal((await read()).events.length, eventsBefore, 'and no log line');

    // Deleting the played game from the SHELF scrubs it from the session the
    // same way, points included — they must not ride along to the next game.
    const other = await repo.createGame(T, round.id, gameFields());
    const scored = await repo.createSession(T, round.id, {
      createdAt: 'u', gameIds: [g.id, other.id], votes: {}, chosenGameId: g.id, chosenAt: 'u',
      finished: true, finishedAt: 'u', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      scores: { m1: 9 },
    });
    await repo.retireGame(T, round.id, g.id, true);
    await repo.deleteGame(T, round.id, g.id);
    const after = (await repo.getRound(T, round.id)).sessions.find((x) => x.id === scored.id);
    assert.equal(after.chosenGameId, null);
    assert.equal('scores' in after, false, 'deleting the played game drops its points');
    assert.equal(await repo.setSessionScores(T, round.id, 'missing', { m1: 1 }), null);

    await repo.updateGame(T, round.id, other.id, { lowScoreWins: true });
    assert.equal((await repo.getGame(T, round.id, other.id)).lowScoreWins, true);
    await repo.updateGame(T, round.id, other.id, { lowScoreWins: false });
    assert.equal('lowScoreWins' in (await repo.getGame(T, round.id, other.id)), false, 'false is absence');
  });

  // #1780: the per-category breakdown rides setSessionScores' seventh argument
  // — undefined keeps it, an empty map clears it to absence — and leaves with
  // the played game, on the un-play AND the shelf-delete path. A game's
  // `scoreCategories: []` is absence too.
  test('setSessionScores stores and clears scoreParts; the played game takes them; scoreCategories [] is absence', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const other = await repo.createGame(T, round.id, gameFields());
    const fields = (at, extra = {}) => ({
      createdAt: at, gameIds: [g.id, other.id], votes: {}, chosenGameId: g.id, chosenAt: at,
      finished: true, finishedAt: at, winnerIds: [], cancelled: false, cancelledAt: null, done: true, ...extra,
    });
    const session = await repo.createSession(T, round.id, fields('t'));
    const read = async (sid = session.id) => (await repo.getRound(T, round.id)).sessions.find((x) => x.id === sid);

    const parts = { m1: { a: 40, b: 2 } };
    const saved = await repo.setSessionScores(T, round.id, session.id, { m1: 42 }, null, undefined, parts);
    assert.deepEqual(saved.scoreParts, parts);
    await repo.setSessionScores(T, round.id, session.id, { m1: 42 });
    assert.deepEqual((await read()).scoreParts, parts, 'undefined keeps them');
    await repo.setSessionScores(T, round.id, session.id, { m1: 42 }, null, undefined, {});
    assert.equal('scoreParts' in (await read()), false, 'an empty map clears to absence');

    await repo.setSessionScores(T, round.id, session.id, { m1: 42 }, null, undefined, parts);
    await repo.removeSessionGame(T, round.id, session.id, g.id);
    assert.equal('scoreParts' in (await read()), false, 'un-playing the game drops its breakdown');

    const scored = await repo.createSession(T, round.id, fields('u', { scores: { m1: 42 }, scoreParts: parts }));
    await repo.retireGame(T, round.id, g.id, true);
    await repo.deleteGame(T, round.id, g.id);
    assert.equal('scoreParts' in (await read(scored.id)), false, 'deleting the played game drops its breakdown');

    await repo.updateGame(T, round.id, other.id, { scoreCategories: [{ id: 'a', name: 'Vögel' }] });
    assert.deepEqual((await repo.getGame(T, round.id, other.id)).scoreCategories, [{ id: 'a', name: 'Vögel' }]);
    await repo.updateGame(T, round.id, other.id, { scoreCategories: [] });
    assert.equal('scoreCategories' in (await repo.getGame(T, round.id, other.id)), false, '[] is absence');
  });

  // #1672: the automa rides setSessionScores' sixth argument — undefined keeps
  // it, null deletes the key, an object replaces it — and leaves with the
  // played game exactly like the points do.
  test('setSessionScores stores, keeps and clears the automa; removing the played game drops it', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: g.id, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });
    const read = async () => (await repo.getRound(T, round.id)).sessions[0];
    const saved = await repo.setSessionScores(T, round.id, session.id, { m1: 70 }, null, { name: 'Automa', points: 82 });
    assert.deepEqual(saved.automa, { name: 'Automa', points: 82 });
    assert.deepEqual((await read()).automa, { name: 'Automa', points: 82 });
    await repo.setSessionScores(T, round.id, session.id, { m1: 71 });
    assert.deepEqual((await read()).automa, { name: 'Automa', points: 82 }, 'undefined keeps it');
    await repo.setSessionScores(T, round.id, session.id, { m1: 71 }, null, null);
    assert.equal('automa' in (await read()), false, 'null deletes the key');
    await repo.setSessionScores(T, round.id, session.id, {}, null, { name: 'Bot' });
    assert.deepEqual((await read()).automa, { name: 'Bot' }, 'an automa may stand without points');
    await repo.removeSessionGame(T, round.id, session.id, g.id);
    assert.equal('automa' in (await read()), false, 'removing the played game drops the automa');
  });

  // How a played session ended when nobody won (#1038). Like `guests` below it
  // lives inside the blob, so the absent-key parity is the thing that can break
  // silently — and here there is a second half the guests case does not have:
  // the key must be CLEARED again, because the results screen re-POSTs the whole
  // result on every winner-chip tap.
  test('a session carries its ending through the blob, and clearing removes the key', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });
    const read = async () => (await repo.getRound(T, round.id)).sessions[0];

    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [] });
    assert.equal('ending' in (await read()), false, 'an ordinary session grows no key');

    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [], ending: 'lost' });
    assert.equal((await read()).ending, 'lost');

    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: ['m1'] });
    assert.equal('ending' in (await read()), false, 'winners clear it');

    await repo.finishSession(T, round.id, session.id, { finished: true, winnerIds: [], ending: 'ongoing' });
    await repo.finishSession(T, round.id, session.id, { finished: false, winnerIds: [] });
    assert.equal('ending' in (await read()), false, 'un-finishing clears it');
  });

  // Guests (#458) live inside the session blob, so neither backend needed a
  // schema change — which is exactly what makes absent-key parity the thing that
  // can silently break. A `guests: []` written onto a guestless session (or a
  // Postgres column default) would split the two backends' stored shape.
  test('a session carries guests through the blob and grows no key without them', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const base = {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    };

    const plain = await repo.createSession(T, round.id, base);
    assert.equal('guests' in plain, false);
    const storedPlain = await repo.getSession(T, round.id, plain.id);
    assert.equal('guests' in storedPlain, false);

    const guests = [{ id: 'gst1', name: 'Dana' }, { id: 'gst2', name: 'Eli' }];
    const withGuests = await repo.createSession(T, round.id, { ...base, guests });
    const storedGuests = await repo.getSession(T, round.id, withGuests.id);
    assert.deepEqual(storedGuests.guests, guests);

    // A guest is a first-class vote-map and winnerIds key, so both survive the
    // ordinary mutators untouched.
    await repo.saveSessionResults(T, round.id, withGuests.id, {
      m1: { [g.id]: { rating: 4 } },
      gst1: { [g.id]: { rating: 2, retire: true } },  // a pre-#909 shape
    });
    await repo.finishSession(T, round.id, withGuests.id, { finished: true, winnerIds: ['gst2', 'm1'] });
    const after = await repo.getSession(T, round.id, withGuests.id);
    assert.deepEqual(after.guests, guests);
    assert.deepEqual(after.winnerIds, ['gst2', 'm1']);
    assert.equal(after.votes.gst1[g.id].rating, 2);
    // The store takes whatever it is handed, a stale `retire` key included:
    // normalising it away is the ROUTE's job (`normalizeLegacyVotes`, #909 —
    // `dropGuestRetireFlags` before it), and pinning that here is what proves it
    // was not quietly baked into the data layer instead, where it would also
    // rewrite history on any future re-save path.
    assert.equal(after.votes.gst1[g.id].retire, true);
  });

  // Multi-table (#796): the flag, the persisted proposals and the child links all
  // ride the same blob. Worth its own case for the reason the teams one is —
  // three separate writers, so a default added to any of them is invisible from
  // the others' assertions — plus the two first-writer-wins mutators, whose whole
  // job is to refuse a second write.
  test('a session carries its multi-table state and grows no key without it', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const base = {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    };

    const plain = await repo.createSession(T, round.id, base);
    assert.equal('multiTable' in plain, false);
    const storedPlain = await repo.getSession(T, round.id, plain.id);
    assert.equal('multiTable' in storedPlain, false);
    assert.equal('tableProposals' in storedPlain, false);
    assert.equal('childSessionIds' in storedPlain, false);

    const parent = await repo.createSession(T, round.id, { ...base, multiTable: true });
    assert.equal((await repo.getSession(T, round.id, parent.id)).multiTable, true);

    // FIRST WRITER WINS. The recommendation must never move under the group, so a
    // later request has to read back what is stored rather than replacing it.
    const proposals = [{ tables: [{ gameId: g.id, personIds: ['m1', 'm2', 'm3'] }] }];
    const written = await repo.setSessionTableProposals(T, round.id, parent.id, proposals);
    assert.deepEqual(written.tableProposals, proposals);
    const loser = await repo.setSessionTableProposals(T, round.id, parent.id, [{ tables: [] }]);
    assert.deepEqual(loser.tableProposals, proposals, 'a second computation must not replace the first');

    // Same for the children, so a double tap cannot double the evening — and the
    // log entry rides inside the claim, so only the claiming writer records it.
    const child = await repo.createSession(T, round.id, { ...base, parentSessionId: parent.id });
    const claim = await repo.splitSession(T, round.id, parent.id, [child.id], {
      at: 't', type: 'split', count: 1,
    });
    assert.equal(claim.claimed, true);
    assert.deepEqual(claim.session.childSessionIds, [child.id]);
    const second = await repo.splitSession(T, round.id, parent.id, ['other'], {
      at: 't', type: 'split', count: 9,
    });
    assert.equal(second.claimed, false);
    assert.deepEqual(second.session.childSessionIds, [child.id]);
    assert.equal(second.session.events.filter((e) => e.type === 'split').length, 1);

    // And the state survives the mutators that rewrite the rest of the blob.
    await repo.saveSessionPersonVotes(T, round.id, parent.id, 'm1', { [g.id]: { rating: 4 } });
    const after = await repo.getSession(T, round.id, parent.id);
    assert.equal(after.multiTable, true);
    assert.deepEqual(after.tableProposals, proposals);
    assert.deepEqual(after.childSessionIds, [child.id]);
    assert.equal((await repo.getSession(T, round.id, child.id)).parentSessionId, parent.id);
  });

  test('the multi-table mutators answer null for a session that is not there', async () => {
    const round = await freshRound();
    assert.equal(await repo.setSessionTableProposals(T, round.id, 'nope', []), null);
    assert.equal(await repo.splitSession(T, round.id, 'nope', ['x']), null);
  });

  // Teams (#575) ride in the same blob and take the same absent-key discipline.
  // Worth its own case rather than a line in the guest one: the two keys are
  // written by separate spreads in the route, so a default added to either is
  // invisible from the other's assertions.
  test('a session carries teams through the blob and grows no key without them', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const base = {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    };

    const plain = await repo.createSession(T, round.id, base);
    assert.equal('teams' in plain, false);
    assert.equal('teams' in (await repo.getSession(T, round.id, plain.id)), false);

    const teams = [{ id: 'tm1', personIds: ['m1', 'gst1'] }];
    const withTeams = await repo.createSession(T, round.id, { ...base, teams });
    assert.deepEqual((await repo.getSession(T, round.id, withTeams.id)).teams, teams);

    // A team is not a vote-map key — its people vote individually — but the
    // grouping must survive the mutators that rewrite the rest of the blob, or
    // finishing the session would quietly un-team everyone.
    await repo.saveSessionResults(T, round.id, withTeams.id, {
      m1: { [g.id]: { rating: 4 } },
    });
    await repo.finishSession(T, round.id, withTeams.id, { finished: true, winnerIds: ['m1', 'gst1'] });
    const after = await repo.getSession(T, round.id, withTeams.id);
    assert.deepEqual(after.teams, teams);
    assert.deepEqual(after.winnerIds, ['m1', 'gst1']);
  });

  // #1538. The rules themselves are lib/session-remove-person.js's (and its own
  // spec); what the contract pins is that BOTH backends persist the result, log
  // the event inside the same write, and keep the removed person's vote column.
  test('removeSessionPerson takes one person out, keeps their votes and logs it', async () => {
    const round = await freshRound();
    const [alice, bob] = round.members;
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], chosenGameId: g.id, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [bob.id], cancelled: false, cancelledAt: null, done: true,
      memberIds: [alice.id, bob.id],
      guests: [{ id: 'gu1', name: 'Dora' }],
      teams: [{ id: 'tm1', personIds: [bob.id, 'gu1'] }],
      tableProposals: [],
      votes: { [alice.id]: { [g.id]: { rating: 4 } }, [bob.id]: { [g.id]: { rating: 2 } }, gu1: { [g.id]: { rating: 5 } } },
    });

    const after = await repo.removeSessionPerson(T, round.id, session.id, bob.id, [alice.id, bob.id],
      { at: 'x', type: 'person_removed', personId: bob.id });
    assert.deepEqual(after.memberIds, [alice.id]);
    assert.deepEqual(after.winnerIds, []);
    assert.equal('teams' in after, false, 'a team left with one person dissolves');
    assert.equal('tableProposals' in after, false, 'proposals go back to unset');
    assert.deepEqual(after.votes[bob.id], { [g.id]: { rating: 2 } }, 'the column is kept');
    assert.deepEqual(after.removedPeople, [{ id: bob.id }]);
    assert.equal(after.events.at(-1).type, 'person_removed');

    await repo.removeSessionPerson(T, round.id, session.id, 'gu1', [alice.id, bob.id]);
    const stored = await repo.getSession(T, round.id, session.id);
    assert.deepEqual(stored.guests, []);
    assert.deepEqual(stored.removedPeople, [{ id: bob.id }, { id: 'gu1', guest: true, name: 'Dora' }]);
    assert.ok(stored.votes.gu1, 'the guest\'s column is kept too');

    assert.equal(await repo.removeSessionPerson(T, round.id, 'nope', alice.id, []), null);
  });

  // #1655, the way back. Same split as above: the rules are the mutator's own
  // spec's; the contract pins that BOTH backends persist the restore and log it
  // inside the same write.
  test('restoreSessionPerson puts a removed person back and logs it', async () => {
    const round = await freshRound();
    const [alice, bob] = round.members;
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
      memberIds: [alice.id, bob.id],
      guests: [{ id: 'gu1', name: 'Dora' }],
      votes: { [bob.id]: { [g.id]: { rating: 2 } } },
    });
    await repo.removeSessionPerson(T, round.id, session.id, bob.id, [alice.id, bob.id]);
    await repo.removeSessionPerson(T, round.id, session.id, 'gu1', [alice.id, bob.id]);

    const after = await repo.restoreSessionPerson(T, round.id, session.id, 'gu1',
      { at: 'x', type: 'person_restored', personId: 'gu1' });
    assert.deepEqual(after.guests, [{ id: 'gu1', name: 'Dora' }]);
    assert.deepEqual(after.removedPeople, [{ id: bob.id }]);
    assert.equal(after.events.at(-1).type, 'person_restored');

    await repo.restoreSessionPerson(T, round.id, session.id, bob.id);
    const stored = await repo.getSession(T, round.id, session.id);
    assert.deepEqual(stored.memberIds, [alice.id, bob.id]);
    assert.equal('removedPeople' in stored, false, 'an emptied list is not stored');
    assert.deepEqual(stored.votes[bob.id], { [g.id]: { rating: 2 } }, 'the kept column counts again');

    assert.equal(await repo.restoreSessionPerson(T, round.id, 'nope', bob.id), null);
  });

  test('removeSessionPerson materialises memberIds on a legacy "everyone" session', async () => {
    const round = await freshRound();
    const [alice, bob] = round.members;
    const g = await repo.createGame(T, round.id, gameFields());
    const legacy = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });
    assert.equal('memberIds' in legacy, false);
    const after = await repo.removeSessionPerson(T, round.id, legacy.id, alice.id, [alice.id, bob.id]);
    assert.deepEqual(after.memberIds, [bob.id]);
  });

  // Per-device voting (#209) writes ONE person's column at a time instead of
  // replacing the whole map. Both backends do it through their `withSession`
  // read-modify-write, which is what makes two people submitting at the same
  // moment safe (Postgres takes FOR UPDATE) — so the contract has to pin that a
  // second write leaves the first one's column standing.
  test('saveSessionPersonVotes writes one column without disturbing the others', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const base = {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    };

    const plain = await repo.createSession(T, round.id, base);
    assert.equal('deviceVoting' in plain, false); // absent-key parity, like guests/teams
    const session = await repo.createSession(T, round.id, { ...base, deviceVoting: true });
    assert.equal((await repo.getSession(T, round.id, session.id)).deviceVoting, true);

    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g.id]: { rating: 5 } });
    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm2', { [g.id]: { rating: 2, retire: true } });
    const both = await repo.getSession(T, round.id, session.id);
    assert.equal(both.votes.m1[g.id].rating, 5);
    assert.equal(both.votes.m2[g.id].rating, 2);
    // Still open: writing a column must not finish the session by itself.
    assert.equal(both.done, false);

    // Re-writing one column changes that column only.
    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g.id]: { rating: 1 } });
    const revised = await repo.getSession(T, round.id, session.id);
    assert.equal(revised.votes.m1[g.id].rating, 1);
    assert.equal(revised.votes.m2[g.id].rating, 2);

    assert.equal(await repo.saveSessionPersonVotes(T, round.id, 'missing', 'm1', {}), null);
  });

  // Since #1891 a column arrives one tap at a time and is MERGED: a write
  // carrying only the cards still unrated must not delete the earlier ones. And
  // the `voted` log entry belongs to the write that COMPLETES the column, once —
  // decided inside the backend's atomic read-modify-write, so a backend that
  // appended per write (or replaced the column) fails here and nowhere else.
  test('saveSessionPersonVotes merges a partial column and logs voted only on completion', async () => {
    const round = await freshRound();
    const g1 = await repo.createGame(T, round.id, gameFields());
    const g2 = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g1.id, g2.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });
    const ev = (at) => ({ at, type: 'voted', actor: null, personId: 'm1' });

    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g1.id]: { rating: 4 } }, ev('t1'));
    let s = await repo.getSession(T, round.id, session.id);
    assert.deepEqual(s.votes.m1, { [g1.id]: { rating: 4 } });
    assert.equal((s.events || []).length, 0, 'a partial column logs nothing');

    // Only the second card: the first must survive.
    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g2.id]: { rating: 2 } }, ev('t2'));
    s = await repo.getSession(T, round.id, session.id);
    assert.equal(s.votes.m1[g1.id].rating, 4);
    assert.equal(s.votes.m1[g2.id].rating, 2);
    assert.deepEqual(s.events.map((e) => e.at), ['t2'], 'the completing write logs once');

    // A revision of a complete column changes the value and logs nothing more.
    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g1.id]: { rating: 5 } }, ev('t3'));
    s = await repo.getSession(T, round.id, session.id);
    assert.equal(s.votes.m1[g1.id].rating, 5);
    assert.deepEqual(s.events.map((e) => e.at), ['t2']);
  });

  // closeSessionVoting is deliberately NOT saveSessionResults: it must flip the
  // session to done while leaving every collected column exactly as written.
  test('closeSessionVoting finishes the session and keeps the collected votes', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null,
      done: false, deviceVoting: true,
    });
    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g.id]: { rating: 4 } });

    const closed = await repo.closeSessionVoting(T, round.id, session.id);
    assert.equal(closed.done, true);
    const after = await repo.getSession(T, round.id, session.id);
    assert.equal(after.done, true);
    assert.equal(after.votes.m1[g.id].rating, 4);
    assert.equal(after.deviceVoting, true);

    assert.equal(await repo.closeSessionVoting(T, round.id, 'missing'), null);
  });

  // The session activity log (#209) is appended by `withSession` itself, so it
  // rides along with EVERY session mutator rather than being written by one of
  // them. That is what makes it atomic with what it records — and it is also why
  // it needs a contract case: a backend whose withSession forgot the append
  // would still pass every other session assertion in this file.
  test('session events append through the mutators and survive them', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [g.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null,
      done: false, deviceVoting: true,
      events: [{ at: 't0', type: 'started', actor: 'm1' }],
    });
    assert.deepEqual((await repo.getSession(T, round.id, session.id)).events.map((e) => e.type), ['started']);

    await repo.saveSessionPersonVotes(T, round.id, session.id, 'm1', { [g.id]: { rating: 4 } },
      { at: 't1', type: 'voted', actor: 'm1', personId: 'm1' });
    await repo.closeSessionVoting(T, round.id, session.id, { at: 't2', type: 'voting_closed', actor: 'm2' });
    await repo.setSessionChoice(T, round.id, session.id, g.id, { at: 't3', type: 'game_chosen', actor: 'm1', gameId: g.id });

    const after = await repo.getSession(T, round.id, session.id);
    assert.deepEqual(after.events.map((e) => e.type), ['started', 'voted', 'voting_closed', 'game_chosen']);
    // The payloads have to round-trip too, or the log renders placeholders.
    assert.equal(after.events[1].personId, 'm1');
    assert.equal(after.events[2].actor, 'm2');
    assert.equal(after.events[3].gameId, g.id);
    // The mutation itself still happened alongside its entry.
    assert.equal(after.done, true);
    assert.equal(after.chosenGameId, g.id);

    // A mutator called with no event leaves the log exactly as it was — which is
    // every pre-#209 call site, and every session drawn before this shipped.
    await repo.cancelSession(T, round.id, session.id, true);
    assert.equal((await repo.getSession(T, round.id, session.id)).events.length, 4);
  });

  test('setBackground returns the previous design and stores the new one', async () => {
    const round = await freshRound();
    const first = await repo.setBackground(T, round.id, { type: 'theme', page: 'p', accent: 'a' });
    assert.equal(first.previous, null);
    const second = await repo.setBackground(T, round.id, { type: 'none' });
    assert.deepEqual(second.previous, { type: 'theme', page: 'p', accent: 'a' });
    assert.deepEqual((await repo.getRound(T, round.id)).background, { type: 'none' });
    assert.equal(await repo.setBackground(T, 'missing', { type: 'none' }), null);
  });

  test('setMarker stores an index 0-7; a fresh round already carries one (#1187)', async () => {
    const round = await freshRound();
    // createRound stamps it, so `marker` is never absent on a round this backend
    // created — and it is always PRESENT (may be null) on one that predates it,
    // which is the key contract `background` has.
    assert.equal(markerIndexFromId(round.id), round.marker);
    assert.ok(Object.prototype.hasOwnProperty.call(await repo.getRoundMeta(T, round.id), 'marker'));

    assert.deepEqual(await repo.setMarker(T, round.id, 6), { marker: 6 });
    assert.equal((await repo.getRound(T, round.id)).marker, 6);
    assert.equal((await repo.getRoundMeta(T, round.id)).marker, 6);
    const summary = (await repo.listRoundSummaries(T)).find((r) => r.id === round.id);
    assert.equal(summary.marker, 6, 'the home tile paints from the summary read');

    // Index 0 is a real marker, so it must survive as 0 rather than as "unset" —
    // the reason the column carries no DEFAULT.
    assert.deepEqual(await repo.setMarker(T, round.id, 0), { marker: 0 });
    assert.equal((await repo.getRound(T, round.id)).marker, 0);

    assert.equal(await repo.setMarker(T, 'missing', 3), null);
    assert.equal(await repo.setMarker(OTHER, round.id, 3), null, 'another tenant cannot mark this round');
  });

  test('setDrawBoost: off by default, present only while on, tenant-scoped (#1777)', async () => {
    const round = await freshRound();
    // Off by default, and OFF is the absent key on every read — never `false`.
    assert.equal('drawBoost' in round, false);
    assert.equal('drawBoost' in await repo.getRoundMeta(T, round.id), false);

    assert.deepEqual(await repo.setDrawBoost(T, round.id, true), { drawBoost: true });
    assert.equal((await repo.getRound(T, round.id)).drawBoost, true);
    assert.equal((await repo.getRoundMeta(T, round.id)).drawBoost, true);

    // Switched back off reads exactly like never set, in both backends.
    assert.deepEqual(await repo.setDrawBoost(T, round.id, false), { drawBoost: false });
    assert.equal('drawBoost' in await repo.getRound(T, round.id), false);
    assert.equal('drawBoost' in await repo.getRoundMeta(T, round.id), false);

    assert.equal(await repo.setDrawBoost(T, 'missing', true), null);
    assert.equal(await repo.setDrawBoost(OTHER, round.id, true), null, 'another tenant cannot switch it');
    assert.equal('drawBoost' in await repo.getRound(T, round.id), false);
  });

  test('setMeasuredPlaytime: off by default, present only while on, tenant-scoped (#1876)', async () => {
    const round = await freshRound();
    assert.equal('measuredPlaytime' in round, false);
    assert.equal('measuredPlaytime' in await repo.getRoundMeta(T, round.id), false);

    assert.deepEqual(await repo.setMeasuredPlaytime(T, round.id, true), { measuredPlaytime: true });
    assert.equal((await repo.getRound(T, round.id)).measuredPlaytime, true);
    assert.equal((await repo.getRoundMeta(T, round.id)).measuredPlaytime, true);
    // The home list reads rounds too; the key must arrive with the round there.
    assert.equal((await repo.listRounds(T)).find((r) => r.id === round.id).measuredPlaytime, true);

    // Switched back off reads exactly like never set, in both backends.
    assert.deepEqual(await repo.setMeasuredPlaytime(T, round.id, false), { measuredPlaytime: false });
    assert.equal('measuredPlaytime' in await repo.getRound(T, round.id), false);
    assert.equal('measuredPlaytime' in await repo.getRoundMeta(T, round.id), false);

    assert.equal(await repo.setMeasuredPlaytime(T, 'missing', true), null);
    assert.equal(await repo.setMeasuredPlaytime(OTHER, round.id, true), null, 'another tenant cannot switch it');
    assert.equal('measuredPlaytime' in await repo.getRound(T, round.id), false);
  });

  test('setChallenge: absent until set, round-trips, empties delete, tenant-scoped (#1779)', async () => {
    const round = await freshRound();
    assert.equal('challenge' in round, false);
    assert.equal('challengeHistory' in round, false);

    const ch = { kind: 'sessions', n: 5, startedAt: '2026-11-01T10:00:00.000Z', deadline: '2026-12-31T22:59:59.999Z' };
    const old = { kind: 'wholeShelf', shelfSnapshot: ['g1', 'g2'], startedAt: '2026-10-01T10:00:00.000Z', deadline: '2026-10-20T21:59:59.999Z', endedAt: '2026-10-05T10:00:00.000Z' };
    assert.deepEqual(await repo.setChallenge(T, round.id, { challenge: ch, history: [old] }), { challenge: ch, challengeHistory: [old] });
    const read = await repo.getRound(T, round.id);
    assert.deepEqual(read.challenge, ch);
    assert.deepEqual(read.challengeHistory, [old]);

    // Cleared reads exactly like never set, in both backends.
    assert.deepEqual(await repo.setChallenge(T, round.id, { challenge: null, history: [] }), { challenge: null, challengeHistory: [] });
    const cleared = await repo.getRound(T, round.id);
    assert.equal('challenge' in cleared, false);
    assert.equal('challengeHistory' in cleared, false);

    assert.equal(await repo.setChallenge(T, 'missing', { challenge: ch, history: [] }), null);
    assert.equal(await repo.setChallenge(OTHER, round.id, { challenge: ch, history: [] }), null, 'another tenant cannot set it');
    assert.equal('challenge' in await repo.getRound(T, round.id), false);
  });

  test('addTag creates and dedupes; deleteTag unassigns from every game (#238)', async () => {
    const round = await freshRound();
    assert.equal('tags' in round, false); // absent until the first tag is created

    const first = await repo.addTag(T, round.id, 'Outside');
    assert.match(first.id, /^[0-9a-f]{16}$/);
    assert.equal(first.name, 'Outside');
    // A name matching case-insensitively reuses the existing tag.
    const dup = await repo.addTag(T, round.id, 'oUTSIDE');
    assert.deepEqual(dup, first);
    const second = await repo.addTag(T, round.id, 'Movement');
    assert.deepEqual((await repo.getRound(T, round.id)).tags, [first, second]);

    // createGame stores tagIds; updateGame replaces the assignment.
    const tagged = await repo.createGame(T, round.id, gameFields({ tagIds: [first.id, second.id] }));
    assert.deepEqual(tagged.tagIds, [first.id, second.id]);
    const plain = await repo.createGame(T, round.id, gameFields({ title: 'B' }));
    assert.equal('tagIds' in plain, false); // absent when created without tags
    const patched = await repo.updateGame(T, round.id, plain.id, { tagIds: [second.id] });
    assert.deepEqual(patched.tagIds, [second.id]);

    // Deleting a tag removes it from the round AND from every game that had it.
    assert.equal(await repo.deleteTag(T, round.id, second.id), true);
    assert.equal(await repo.deleteTag(T, round.id, second.id), false);
    const after = await repo.getRound(T, round.id);
    assert.deepEqual(after.tags, [first]);
    assert.deepEqual(after.games.find((g) => g.id === tagged.id).tagIds, [first.id]);
    assert.deepEqual(after.games.find((g) => g.id === plain.id).tagIds, []);

    assert.equal(await repo.addTag(T, 'missing', 'X'), null);
  });

  // Manual tag order (#1159). `tags` is an array in both backends, so array
  // order already IS the stored order — no `position` field, no migration.
  test('reorderTags permutes the stored order and rejects a stale list (#1159)', async () => {
    const round = await freshRound();
    const a = await repo.addTag(T, round.id, 'Muy bien a 3');
    const b = await repo.addTag(T, round.id, 'Muy bien a 4');
    const c = await repo.addTag(T, round.id, 'Muy bien a 2');
    assert.deepEqual((await repo.getRound(T, round.id)).tags.map((tg) => tg.name),
      ['Muy bien a 3', 'Muy bien a 4', 'Muy bien a 2'], 'addTag appends — the reporter’s own case');

    // A game keeps its assignment across a reorder: `tagIds` stores ids, never
    // indices, which is why reordering is safe where delete-and-recreate is not.
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Azul', tagIds: [c.id, a.id] }));

    const moved = await repo.reorderTags(T, round.id, [c.id, a.id, b.id]);
    assert.deepEqual(moved.map((tg) => tg.name), ['Muy bien a 2', 'Muy bien a 3', 'Muy bien a 4']);
    const after = await repo.getRound(T, round.id);
    assert.deepEqual(after.tags.map((tg) => tg.name),
      ['Muy bien a 2', 'Muy bien a 3', 'Muy bien a 4'], 'and it survives the round-trip');
    assert.deepEqual(after.tags, [c, a, b], 'the tag objects travel whole — ids, names and icons');
    assert.deepEqual(after.games.find((g) => g.id === game.id).tagIds, [c.id, a.id],
      'a reorder must not touch a single assignment');

    // A newly created tag still lands at the END of the manual order.
    const d = await repo.addTag(T, round.id, 'Muy bien a 5');
    assert.deepEqual((await repo.getRound(T, round.id)).tags.map((tg) => tg.id),
      [c.id, a.id, b.id, d.id]);

    // The list must be an EXACT permutation — this is what stops a stale client
    // from resurrecting a tag another tab deleted or dropping one it just made.
    assert.equal(await repo.reorderTags(T, round.id, [c.id, a.id, b.id]), 'tags_changed',
      'short of the current list');
    assert.equal(await repo.reorderTags(T, round.id, [c.id, a.id, b.id, d.id, 'ghost']), 'tags_changed',
      'an unknown id');
    assert.equal(await repo.reorderTags(T, round.id, [c.id, c.id, a.id, b.id]), 'tags_changed',
      'a repeated id — the same length as the round’s list, so length alone cannot see it');
    assert.equal(await repo.reorderTags(T, round.id, []), 'tags_changed');
    assert.deepEqual((await repo.getRound(T, round.id)).tags.map((tg) => tg.id),
      [c.id, a.id, b.id, d.id], 'a rejected reorder writes nothing');

    assert.equal(await repo.reorderTags(T, 'missing', [a.id]), null);
  });

  // Saved session filters (#1328). Round data like tags, so absent until the
  // first save and an array in both backends; the name and cap rules live
  // INSIDE the mutator, beside the lock that holds the list.
  test('saved filters: create, rename, reorder, delete — and the refusals (#1328)', async () => {
    const round = await freshRound();
    assert.equal('savedFilters' in round, false, 'absent until the first filter is saved');
    assert.equal('savedFilters' in (await repo.getRound(T, round.id)), false);

    const body = (name, over = {}) => ({
      name, tagIds: [], excludeTagIds: [], count: 3, memberIds: [round.members[0].id], ...over,
    });
    const a = await repo.createSavedFilter(T, round.id, body('Kinderabend', { multiTable: true }), 3);
    assert.match(a.id, /^[0-9a-f]{16}$/);
    assert.deepEqual({ ...a, id: undefined }, { ...body('Kinderabend', { multiTable: true }), id: undefined });
    const b = await repo.createSavedFilter(T, round.id, body('Nur Koop', { tagMode: 'any' }), 3);
    assert.deepEqual((await repo.getRound(T, round.id)).savedFilters, [a, b], 'appended, in order');
    assert.deepEqual((await repo.getRoundMeta(T, round.id)).savedFilters, [a, b], 'the light read carries them too');
    assert.equal('tagMode' in a, false, 'absent-key discipline survives the round-trip');

    // Names are unique per round, trimmed and case-insensitive — and checked
    // before the cap, so the more specific answer wins.
    assert.equal(await repo.createSavedFilter(T, round.id, body(' kinderABEND '), 3), 'name_taken');
    await repo.createSavedFilter(T, round.id, body('Dritter'), 3);
    assert.equal(await repo.createSavedFilter(T, round.id, body('Vierter'), 3), 'quota');
    assert.equal(await repo.createSavedFilter(T, round.id, body('nur koop'), 3), 'name_taken');
    assert.equal((await repo.getRound(T, round.id)).savedFilters.length, 3, 'a refusal writes nothing');

    // Rename: its own entry is excluded from the clash, so a case fix works.
    const renamed = await repo.updateSavedFilter(T, round.id, b.id, { name: 'NUR KOOP' });
    assert.equal(renamed.name, 'NUR KOOP');
    assert.deepEqual(renamed.tagIds, b.tagIds, 'renaming touches nothing but the name');
    assert.equal(await repo.updateSavedFilter(T, round.id, b.id, { name: 'kinderabend' }), 'name_taken');
    assert.equal(await repo.updateSavedFilter(T, round.id, 'ghost', { name: 'X' }), null);

    // Reorder: an exact permutation, or nothing moves.
    const ids = (await repo.getRound(T, round.id)).savedFilters.map((f) => f.id);
    const moved = await repo.reorderSavedFilters(T, round.id, [ids[2], ids[0], ids[1]]);
    assert.deepEqual(moved.map((f) => f.id), [ids[2], ids[0], ids[1]]);
    assert.deepEqual((await repo.getRound(T, round.id)).savedFilters.map((f) => f.id), [ids[2], ids[0], ids[1]]);
    assert.equal(await repo.reorderSavedFilters(T, round.id, [ids[0], ids[1]]), 'filters_changed');
    assert.equal(await repo.reorderSavedFilters(T, round.id, [ids[0], ids[0], ids[1]]), 'filters_changed');

    // Delete; the list stays an array once written, as tags do.
    assert.equal(await repo.deleteSavedFilter(T, round.id, ids[0]), true);
    assert.equal(await repo.deleteSavedFilter(T, round.id, ids[0]), false);
    await repo.deleteSavedFilter(T, round.id, ids[1]);
    await repo.deleteSavedFilter(T, round.id, ids[2]);
    assert.deepEqual((await repo.getRound(T, round.id)).savedFilters, []);

    // Missing round, and another tenant's round, read as missing.
    assert.equal(await repo.createSavedFilter(T, 'missing', body('X'), 3), null);
    assert.equal(await repo.createSavedFilter(OTHER, round.id, body('X'), 3), null, 'another tenant cannot write here');
    assert.equal(await repo.reorderSavedFilters(OTHER, round.id, []), null);
    assert.equal(await repo.deleteSavedFilter(OTHER, round.id, 'x'), false);
  });

  test('tag icons: absent by default, set on create, patchable, clearable (#255)', async () => {
    const round = await freshRound();

    // Absent-key parity: a tag created without an icon carries no `icon` key at
    // all in either backend, so old tags and new plain ones look identical.
    const plain = await repo.addTag(T, round.id, 'Plain');
    assert.equal('icon' in plain, false);

    const withIcon = await repo.addTag(T, round.id, 'Puzzles', 'puzzle');
    assert.equal(withIcon.icon, 'puzzle');
    assert.deepEqual((await repo.getRound(T, round.id)).tags, [plain, withIcon]);

    // A duplicate name reuses the existing tag and must NOT adopt the icon —
    // creating a tag may never silently restyle one the round already has.
    const dup = await repo.addTag(T, round.id, 'plain', 'rocket');
    assert.deepEqual(dup, plain);

    // updateTag sets the icon…
    const set = await repo.updateTag(T, round.id, plain.id, { icon: 'brain' });
    assert.equal(set.icon, 'brain');
    assert.equal(set.name, 'Plain', 'a key the patch omits is left alone');
    assert.equal((await repo.getRound(T, round.id)).tags[0].icon, 'brain');

    // …and clears back to the absent key, not an empty string.
    const cleared = await repo.updateTag(T, round.id, plain.id, { icon: null });
    assert.equal('icon' in cleared, false);
    assert.equal('icon' in (await repo.getRound(T, round.id)).tags[0], false);

    // RENAME (#1004), and the assignments on every game survive it — the whole
    // point of renaming rather than delete-and-recreate, which unassigns.
    const game = await repo.createGame(T, round.id, { title: 'Azul', tagIds: [plain.id] });
    const renamed = await repo.updateTag(T, round.id, plain.id, { name: '  Kenner  ' });
    assert.equal(renamed.name, 'Kenner', 'trimmed, like addTag');
    assert.equal(renamed.id, plain.id, 'the id is stable, so nothing that stored it breaks');
    assert.deepEqual((await repo.getRound(T, round.id)).games.find((g) => g.id === game.id).tagIds,
      [plain.id], 'a rename must not touch a single assignment');

    // Both keys in ONE call, so a patch can never land half-applied.
    const both = await repo.updateTag(T, round.id, plain.id, { name: 'Familie', icon: 'star' });
    assert.equal(both.name, 'Familie');
    assert.equal(both.icon, 'star');

    // THE DEDUPE, and it lives HERE rather than in the route: the Postgres
    // backend serializes the tags array under FOR UPDATE, so a check outside
    // the transaction lets two concurrent renames both pass and produce twins —
    // a state `addTag` can never produce, indistinguishable in every chip row.
    // Trimmed and case-insensitive, exactly as addTag dedupes.
    const other = await repo.addTag(T, round.id, 'Solo');
    assert.equal(await repo.updateTag(T, round.id, other.id, { name: 'familie' }), 'name_taken');
    assert.equal(await repo.updateTag(T, round.id, other.id, { name: '  FAMILIE ' }), 'name_taken');
    assert.equal((await repo.getRound(T, round.id)).tags.find((tg) => tg.id === other.id).name, 'Solo',
      'a refused rename changes nothing at all');

    // Renaming a tag to its OWN name is not a collision — which is what makes a
    // pure case fix („kenner" -> „Kenner") reachable at all.
    const cased = await repo.updateTag(T, round.id, other.id, { name: 'SOLO' });
    assert.equal(cased.name, 'SOLO');

    // A missing round and a missing tag both read as not-found.
    assert.equal(await repo.updateTag(T, round.id, 'nope', { icon: 'star' }), null);
    assert.equal(await repo.updateTag(T, 'missing', plain.id, { icon: 'star' }), null);
  });

  test('dismissed recommendations: a round-scoped id list, never a game row (#782)', async () => {
    const round = await freshRound();
    // Absent until the round dismisses something — absent-key parity, so a
    // round that never used the feature is byte-for-byte what it was.
    assert.equal('dismissedRecommendations' in round, false);

    const first = await repo.dismissRecommendation(T, round.id, { externalId: '999', title: 'Ark Nova' });
    assert.equal(first.externalId, '999');
    assert.equal(first.title, 'Ark Nova');
    assert.match(first.at, /^\d{4}-\d{2}-\d{2}T/);

    const second = await repo.dismissRecommendation(T, round.id, { externalId: '998', title: 'Wingspan' });
    const stored = await repo.getRound(T, round.id);
    assert.deepEqual(stored.dismissedRecommendations, [first, second]);

    // It is NOT a game: the whole point of the issue is that dismissing costs
    // no shelf row, so nothing about the shelf may move.
    assert.deepEqual(stored.games, []);

    // Dismissing the same id twice is idempotent — the card can be double-tapped
    // and an undo can race the re-dismiss.
    const again = await repo.dismissRecommendation(T, round.id, { externalId: '999', title: 'Ark Nova (again)' });
    assert.deepEqual(again, first, 'the stored entry wins; a second dismiss never restamps it');
    assert.equal((await repo.getRound(T, round.id)).dismissedRecommendations.length, 2);

    // The LIGHT validation read deliberately does NOT carry the list: every
    // mutation route pays for getRoundMeta and none of them can act on it, so
    // both backends keep it off that path. Pinned here because the two would
    // otherwise be free to drift — one shaping the key in, one leaving it out.
    assert.equal('dismissedRecommendations' in (await repo.getRoundMeta(T, round.id)), false);

    // Undismiss removes exactly one, and reports whether it found it.
    assert.equal(await repo.undismissRecommendation(T, round.id, '999'), true);
    assert.equal(await repo.undismissRecommendation(T, round.id, '999'), false);
    assert.deepEqual((await repo.getRound(T, round.id)).dismissedRecommendations, [second]);

    // Ids are compared as STRINGS in both backends — a corpus externalId arrives
    // as a string from the client and is stored as one, so a numeric-looking id
    // must not depend on the backend's JSON coercion.
    await repo.dismissRecommendation(T, round.id, { externalId: 12345, title: 'Numeric' });
    const nums = (await repo.getRound(T, round.id)).dismissedRecommendations;
    assert.equal(nums[nums.length - 1].externalId, '12345');
    assert.equal(await repo.undismissRecommendation(T, round.id, '12345'), true);

    // A REFUSED dismiss must leave the key exactly as it found it. On a round
    // that has never dismissed anything the key is absent, and a backend that
    // seeds an empty list on the way to the refusal diverges from the other —
    // silently, and only for a round that has only ever hit the ceiling.
    const fresh = await freshRound();
    assert.equal(await repo.dismissRecommendation(T, fresh.id, { externalId: '1', title: 'X' }, 0), 'quota');
    assert.equal('dismissedRecommendations' in (await repo.getRound(T, fresh.id)), false);
    // The limit is honoured on a non-empty list too, and the append below it is not.
    assert.ok(await repo.dismissRecommendation(T, fresh.id, { externalId: '1', title: 'X' }, 1));
    assert.equal(await repo.dismissRecommendation(T, fresh.id, { externalId: '2', title: 'Y' }, 1), 'quota');
    // …while a REPEAT resolves before the check, so a re-tap is never refused.
    assert.ok(await repo.dismissRecommendation(T, fresh.id, { externalId: '1', title: 'X' }, 1));
    assert.equal((await repo.getRound(T, fresh.id)).dismissedRecommendations.length, 1);

    // A missing round reads as not-found on both, never as a throw.
    assert.equal(await repo.dismissRecommendation(T, 'missing', { externalId: '1', title: 'X' }), null);
    assert.equal(await repo.undismissRecommendation(T, 'missing', '1'), false);
    // …and so does the right round under the wrong tenant.
    assert.equal(await repo.dismissRecommendation(OTHER, round.id, { externalId: '1', title: 'X' }), null);
    assert.equal(await repo.undismissRecommendation(OTHER, round.id, second.externalId), false);
    assert.deepEqual((await repo.getRound(T, round.id)).dismissedRecommendations, [second]);
  });

  test('a round never grows a `providers` key — the setting is gone (#744)', async () => {
    const round = await freshRound();

    // #294 stored which lookup providers a round queried, in three states
    // (absent / a list / empty). #744 retired the four storefronts it existed to
    // switch off, so nothing writes the key any longer.
    //
    // NOTE what this half can and cannot see. A fresh round has never had the
    // key, so these assertions stay green whether or not the read paths still
    // SHAPE it — verified by reinstating the shaping line on purpose (141/141
    // still passed). They pin absent-key parity between the backends, which is
    // worth having; the leftover-value half needs a stored value and lives in
    // the JSON runner, which can plant one.
    assert.equal('providers' in round, false);
    for (const shape of [
      await repo.getRound(T, round.id),
      await repo.getRoundMeta(T, round.id),
      (await repo.listRounds(T)).find((r) => r.id === round.id),
      await repo.renameRound(T, round.id, `${round.name} II`, null),
    ]) assert.equal('providers' in shape, false);
    assert.equal(typeof repo.setProviders, 'undefined', 'the writer is gone with the setting');
  });

  /* -------------------- Playing-time override (#1627) --------------------- */

  test('updateGame stores a playing-time override and a cleared one leaves NO key', async () => {
    const round = await freshRound({ name: 'Playtime' });
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Massive Darkness' }));
    // The provider pair is what a BGG fill writes; the override sits beside it.
    await repo.setGameProviderInfo(T, round.id, game.id, { minPlaytime: 60, maxPlaytime: 90 });

    const set = await repo.updateGame(T, round.id, game.id, { playtimeOverride: { min: 120, max: 180 } });
    assert.deepEqual(set.playtimeOverride, { min: 120, max: 180 });

    // A later fill with DIFFERENT numbers must not touch it — the whole reason it
    // is a separate key (assignProviderInfo overwrites the provider pair).
    await repo.setGameProviderInfo(T, round.id, game.id, { minPlaytime: 45, maxPlaytime: 75 });
    let read = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    assert.deepEqual(read.playtimeOverride, { min: 120, max: 180 });
    assert.equal(read.maxPlaytime, 75, 'the provider pair stays the provider\'s');

    // Cleared alongside another field in the same patch: the other field lands,
    // the key goes — absent, never a stored null, identically in both backends.
    await repo.updateGame(T, round.id, game.id, { title: 'Massive Darkness 2', playtimeOverride: null });
    read = (await repo.getRound(T, round.id)).games.find((g) => g.id === game.id);
    assert.equal('playtimeOverride' in read, false);
    assert.equal(read.title, 'Massive Darkness 2');
  });

  /* -------------------------- Purchase price (#1773) ----------------------- */

  test('updateGame stores a purchase price, copyGames carries it, and a cleared one leaves NO key', async () => {
    const src = await freshRound({ name: 'Priced' });
    const dst = await freshRound({ name: 'Priced copy' });
    const game = await repo.createGame(T, src.id, gameFields({ title: 'Brass' }));
    const plain = await repo.createGame(T, src.id, gameFields({ title: 'Unpriced' }));
    assert.equal('purchasePrice' in plain, false, 'absent until written');

    const set = await repo.updateGame(T, src.id, game.id, { purchasePrice: { amount: 5999, currency: 'EUR' } });
    assert.deepEqual(set.purchasePrice, { amount: 5999, currency: 'EUR' });

    assert.ok(await repo.copyGames(T, src.id, dst.id, null, [game.id, plain.id]));
    const copied = (await repo.getRound(T, dst.id)).games;
    assert.deepEqual(copied.find((g) => g.title === 'Brass').purchasePrice, { amount: 5999, currency: 'EUR' });
    assert.equal('purchasePrice' in copied.find((g) => g.title === 'Unpriced'), false,
      'a copy must not invent a price the source never had');

    // Cleared alongside another field in the same patch: absent, never null.
    await repo.updateGame(T, src.id, game.id, { title: 'Brass: Birmingham', purchasePrice: null });
    const read = (await repo.getRound(T, src.id)).games.find((g) => g.id === game.id);
    assert.equal('purchasePrice' in read, false);
    assert.equal(read.title, 'Brass: Birmingham');
  });

  /* ---------------------------- Pitch line (#1837) ------------------------- */

  test('createGame and updateGame store a pitch, copyGames carries it, and a cleared one leaves NO key', async () => {
    const src = await freshRound({ name: 'Pitched' });
    const dst = await freshRound({ name: 'Pitched copy' });
    const made = await repo.createGame(T, src.id, gameFields({ title: 'Kartographen', pitch: 'Karten zeichnen, ruhig' }));
    assert.equal(made.pitch, 'Karten zeichnen, ruhig', 'createGame keeps a typed pitch');
    const plain = await repo.createGame(T, src.id, gameFields({ title: 'Plain' }));
    assert.equal('pitch' in plain, false, 'absent until written');

    const set = await repo.updateGame(T, src.id, plain.id, { pitch: 'Würfel als Arbeiter' });
    assert.equal(set.pitch, 'Würfel als Arbeiter');

    const untouched = await repo.createGame(T, src.id, gameFields({ title: 'Untouched' }));
    assert.ok(await repo.copyGames(T, src.id, dst.id, null, [made.id, untouched.id]));
    const copied = (await repo.getRound(T, dst.id)).games;
    assert.equal(copied.find((g) => g.title === 'Kartographen').pitch, 'Karten zeichnen, ruhig');
    assert.equal('pitch' in copied.find((g) => g.title === 'Untouched'), false,
      'a copy must not invent a pitch the source never had');

    // Cleared alongside another field in the same patch: absent, never null.
    await repo.updateGame(T, src.id, plain.id, { title: 'Plain again', pitch: null });
    const read = (await repo.getRound(T, src.id)).games.find((g) => g.id === plain.id);
    assert.equal('pitch' in read, false);
    assert.equal(read.title, 'Plain again');
  });

  /* ----------------------- Game twins (#1843) ------------------------------ */

  test('findGamesByBggId lists this tenant\'s copies of one BGG game, narrowed to a round on request', async () => {
    // A fresh numeric id per run, so a persistent database cannot answer with an
    // earlier run's rows.
    const bggId = String(parseInt(crypto.randomBytes(4).toString('hex'), 16));
    const bgg = { provider: 'bgg', externalId: bggId };
    const a = await freshRound({ name: `Twins A ${uniq()}` });
    const b = await freshRound({ name: `Twins B ${uniq()}` });
    const inA = await repo.createGame(T, a.id, gameFields({ title: 'Catan', source: bgg, minPlayers: 3, maxPlayers: 4 }));
    const inB = await repo.createGame(T, b.id, gameFields({ title: 'Die Siedler', source: bgg, minPlayers: 2, maxPlayers: 6 }));
    await repo.updateGame(T, b.id, inB.id, { playtimeOverride: { min: 60, max: 90 }, pitch: 'Handeln, bauen' });
    // A retired copy is still that round's copy.
    const retired = await repo.createGame(T, b.id, gameFields({ title: 'Catan (alt)', source: bgg }));
    await repo.retireGame(T, b.id, retired.id, true);
    // None of these is a twin: another provider with the same id, an unlinked
    // game of the same title, another tenant's copy.
    await repo.createGame(T, a.id, gameFields({ title: 'Catan', source: { provider: 'other', externalId: bggId } }));
    await repo.createGame(T, a.id, gameFields({ title: 'Catan' }));
    const foreign = await repo.createRound(OTHER, { name: 'Foreign', members: ['X'], importFromRoundId: null });
    await repo.createGame(OTHER, foreign.id, gameFields({ title: 'Catan', source: bgg }));

    const all = await repo.findGamesByBggId(T, bggId);
    assert.deepEqual(all.map((t) => t.gameId).sort(), [inA.id, inB.id, retired.id].sort());
    assert.ok(all.every((t) => t.roundId === a.id || t.roundId === b.id), 'never another tenant\'s round');
    // Ordered by round name: A before B.
    assert.equal(all[0].roundId, a.id);

    const rowA = all.find((t) => t.gameId === inA.id);
    assert.deepEqual(rowA, {
      roundId: a.id, roundName: a.name, gameId: inA.id, title: 'Catan',
      minPlayers: 3, maxPlayers: 4, minPlaytime: null, maxPlaytime: null,
    }, 'absent override and pitch are ABSENT, never null');
    const rowB = all.find((t) => t.gameId === inB.id);
    assert.deepEqual(rowB.playtimeOverride, { min: 60, max: 90 });
    assert.equal(rowB.pitch, 'Handeln, bauen');
    assert.equal(rowB.title, 'Die Siedler');

    // Narrowed: only round B, which is how a granted round is read.
    const onlyB = await repo.findGamesByBggId(T, bggId, b.id);
    assert.deepEqual(onlyB.map((t) => t.gameId).sort(), [inB.id, retired.id].sort());
    // A round of another tenant named as the narrowing finds nothing.
    assert.deepEqual(await repo.findGamesByBggId(T, bggId, foreign.id), []);
    assert.deepEqual(await repo.findGamesByBggId(T, `9${bggId}9`), [], 'an id no game carries');
  });

  /* -------------------------- Game owners (#971) --------------------------- */

  test('createGame stores ownerIds, and leaves the key OFF when there are none', async () => {
    const round = await freshRound({ name: 'Owners', members: ['Anna', 'Ben'] });
    const [anna, ben] = round.members;

    const owned = await repo.createGame(T, round.id, gameFields({ title: 'Azul', ownerIds: [anna.id, ben.id] }));
    assert.deepEqual(owned.ownerIds, [anna.id, ben.id]);
    // Absent, never `[]` — an unmarked shelf's rows must keep the shape they had
    // before #971 existed, identically in both backends (absent-key parity).
    const plain = await repo.createGame(T, round.id, gameFields({ title: 'Uno' }));
    assert.equal('ownerIds' in plain, false);
    const emptied = await repo.createGame(T, round.id, gameFields({ title: 'Nobody', ownerIds: [] }));
    assert.equal('ownerIds' in emptied, false, 'an empty list is not a key');

    const read = await repo.getRound(T, round.id);
    assert.deepEqual(read.games.find((g) => g.id === owned.id).ownerIds, [anna.id, ben.id]);
  });

  test('createGames stamps ONE owner selection across the whole batch (#971)', async () => {
    const round = await freshRound({ name: 'Import owners', members: ['Anna'] });
    const anna = round.members[0];
    const made = await repo.createGames(T, round.id, [
      gameFields({ title: 'One', ownerIds: [anna.id], source: { provider: 'bgg', externalId: '1' } }),
      gameFields({ title: 'Two', ownerIds: [anna.id], source: { provider: 'bgg', externalId: '2' } }),
    ], undefined, null);
    assert.equal(made.created.length, 2);
    assert.ok(made.created.every((g) => JSON.stringify(g.ownerIds) === JSON.stringify([anna.id])));

    const none = await repo.createGames(T, round.id, [
      gameFields({ title: 'Three', source: { provider: 'bgg', externalId: '3' } }),
    ], undefined, null);
    assert.equal('ownerIds' in none.created[0], false);
  });

  test('updateMember remembers an owner preset, empty list included (#971)', async () => {
    const round = await freshRound({ name: 'Preset', members: ['Anna', 'Ben'] });
    const [anna, ben] = round.members;
    assert.equal('ownerPreset' in anna, false, 'a fresh seat carries no preset');

    const set = await repo.updateMember(T, round.id, anna.id, { ownerPreset: [anna.id, ben.id] });
    assert.deepEqual(set.ownerPreset, [anna.id, ben.id]);
    // "I took myself off the list" has to survive, so [] is a stored value and
    // not a reason to leave the previous selection standing.
    const cleared = await repo.updateMember(T, round.id, anna.id, { ownerPreset: [] });
    assert.deepEqual(cleared.ownerPreset, []);

    const read = await repo.getRound(T, round.id);
    assert.deepEqual(read.members.find((m) => m.id === anna.id).ownerPreset, []);
    assert.equal('ownerPreset' in read.members.find((m) => m.id === ben.id), false);
  });

  // Owners name seats of the SOURCE round, and the target has different ones —
  // so all three reparenting paths must drop them. Keeping them would filter the
  // target's draws on ids nobody there can match: the moved games would be
  // invisible to every session while looking perfectly normal on the shelf.
  test('move, copy and round-import all strip ownerIds (#971)', async () => {
    const src = await freshRound({ name: 'From', members: ['Anna'] });
    const dst = await freshRound({ name: 'To', members: ['Ben'] });
    const anna = src.members[0];

    const mover = await repo.createGame(T, src.id, gameFields({ title: 'Mover', ownerIds: [anna.id] }));
    const copier = await repo.createGame(T, src.id, gameFields({ title: 'Copier', ownerIds: [anna.id] }));

    assert.ok(await repo.copyGames(T, src.id, dst.id, null, [copier.id]));
    const imported = await repo.createRound(T, { name: 'Imported', members: ['Cy'], importFromRoundId: src.id });

    assert.ok(await repo.moveGames(T, src.id, dst.id, null, [mover.id]));

    const target = await repo.getRound(T, dst.id);
    for (const title of ['Mover', 'Copier']) {
      const g = target.games.find((x) => x.title === title);
      assert.ok(g, `${title} reached the target`);
      assert.equal('ownerIds' in g, false, `${title} must arrive ownerless`);
    }
    const importedGames = (await repo.getRound(T, imported.id)).games;
    // Anti-vacuous: with nothing imported the loop below asserts nothing at all,
    // which is exactly how a mistyped option name would pass here.
    assert.equal(importedGames.length, 2, 'the import actually carried both games');
    for (const g of importedGames) {
      assert.equal('ownerIds' in g, false, 'a round-creation import carries no owners either');
    }
  });

  // „Verliehen an …" (#1775). The loan is ABSENT when the box is home — on both
  // backends, after a return as well as before any loan — and each direction
  // writes exactly one Chronik line carrying the borrower.
  test('setGameLoan lends, re-dates silently, changes hands, returns — absent key both ends (#1775)', async () => {
    const round = await freshRound({ name: 'Loans', members: ['Kim'] });
    const kim = round.members.find((m) => m.name === 'Kim');
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    assert.equal('loan' in g, false);

    const lent = await repo.setGameLoan(T, round.id, g.id, { to: 'Kim', memberId: kim.id, since: '2026-11-03' }, kim.id);
    assert.deepEqual(lent.loan, { to: 'Kim', memberId: kim.id, since: '2026-11-03' });
    // Re-dating the same loan is a correction, not a second „verliehen".
    const redated = await repo.setGameLoan(T, round.id, g.id, { to: 'Kim', memberId: kim.id, since: '2026-11-02' });
    assert.equal(redated.loan.since, '2026-11-02');
    // A typed name has no seat key at all, not `memberId: undefined`.
    const typed = await repo.setGameLoan(T, round.id, g.id, { to: 'Nachbarin', since: '2026-11-04' });
    assert.deepEqual(typed.loan, { to: 'Nachbarin', since: '2026-11-04' });
    const back = await repo.setGameLoan(T, round.id, g.id, null);
    assert.equal('loan' in back, false, 'a returned box carries no loan key');
    assert.equal('loan' in (await repo.getRound(T, round.id)).games.find((x) => x.id === g.id), false);

    const acts = (await repo.listActivities(T, round.id)).filter((a) => /^game_(lent|returned)$/.test(a.type));
    assert.deepEqual(acts.map((a) => `${a.type}:${a.to}`).sort(),
      ['game_lent:Kim', 'game_lent:Nachbarin', 'game_returned:Nachbarin']);
    const first = acts.find((a) => a.type === 'game_lent' && a.to === 'Kim');
    assert.equal(first.memberId, kim.id);
    assert.equal(first.actorMemberId, kim.id);
    assert.equal(first.gameId, g.id);
    assert.equal('memberId' in acts.find((a) => a.type === 'game_returned'), false);
  });

  test('setGameLoan refuses a box the round does not own, a return with nothing out, and other tenants', async () => {
    const round = await freshRound({ name: 'Loans2', members: ['Kim'] });
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Home' }));
    const wish = await repo.createGame(T, round.id, gameFields({ title: 'Wanted', wish: true }));
    assert.equal(await repo.setGameLoan(T, round.id, wish.id, { to: 'Kim', since: '2026-11-03' }), 'not_owned');
    assert.equal(await repo.setGameLoan(T, round.id, g.id, null), 'not_lent');
    assert.equal(await repo.setGameLoan(T, round.id, 'nope', { to: 'Kim', since: '2026-11-03' }), null);
    assert.equal(await repo.setGameLoan('tenant-b', round.id, g.id, { to: 'Kim', since: '2026-11-03' }), null);
    assert.equal('loan' in (await repo.getRound(T, round.id)).games.find((x) => x.id === g.id), false, 'nothing was written');
    const acts = (await repo.listActivities(T, round.id)).filter((a) => /^game_(lent|returned)$/.test(a.type));
    assert.equal(acts.length, 0, 'a refusal writes no Chronik line');
  });

  // A loan names this round's seat and this round's lending, so a moved, copied
  // or imported box arrives at home — the owners' reason (#971).
  test('move, copy and round-import all drop the loan (#1775)', async () => {
    const src = await freshRound({ name: 'LoanFrom', members: ['Kim'] });
    const dst = await freshRound({ name: 'LoanTo', members: ['Ben'] });
    const kim = src.members.find((m) => m.name === 'Kim');
    const mover = await repo.createGame(T, src.id, gameFields({ title: 'LentMover' }));
    const copier = await repo.createGame(T, src.id, gameFields({ title: 'LentCopier' }));
    for (const x of [mover, copier]) {
      await repo.setGameLoan(T, src.id, x.id, { to: 'Kim', memberId: kim.id, since: '2026-11-03' });
    }
    assert.ok(await repo.copyGames(T, src.id, dst.id, null, [copier.id]));
    const imported = await repo.createRound(T, { name: 'LoanImported', members: ['Cy'], importFromRoundId: src.id });
    assert.ok(await repo.moveGames(T, src.id, dst.id, null, [mover.id]));
    const target = await repo.getRound(T, dst.id);
    for (const title of ['LentMover', 'LentCopier']) {
      const g = target.games.find((x) => x.title === title);
      assert.ok(g, `${title} reached the target`);
      assert.equal('loan' in g, false, `${title} must arrive at home`);
    }
    const importedGames = (await repo.getRound(T, imported.id)).games;
    assert.equal(importedGames.length, 2, 'the import carried both games');
    for (const g of importedGames) assert.equal('loan' in g, false, 'an import carries no loan');
    // The copy leaves the SOURCE's loan alone.
    assert.ok((await repo.getRound(T, src.id)).games.find((x) => x.id === copier.id).loan);
  });

  /* The single write path clears the same way the bulk one does (#972): an empty
     list stores ABSENCE, not `[]`. Two shapes for one user action — differing by
     which screen the user reached it from — is what this pins shut. */
  test('updateGame clears owners by removing the key, like every other writer', async () => {
    const round = await freshRound({ name: 'Single clear', members: ['Anna', 'Ben'] });
    const [anna, ben] = round.members;
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul', ownerIds: [anna.id] }));

    const swapped = await repo.updateGame(T, round.id, g.id, { ownerIds: [ben.id] });
    assert.deepEqual(swapped.ownerIds, [ben.id], 'a non-empty list still replaces');

    const cleared = await repo.updateGame(T, round.id, g.id, { ownerIds: [] });
    assert.equal('ownerIds' in cleared, false, 'the returned row must carry no key');
    assert.equal('ownerIds' in (await repo.getGame(T, round.id, g.id)), false, 'nor the stored one');
  });

  /* The subtle half of the Postgres implementation: `mergeData` cannot remove a
     key, so the clear merges first and subtracts after. Subtracting the key from
     the ROW before merging — or merging without subtracting — loses one of the
     two halves, and only a patch carrying both can tell. */
  test('a patch clearing owners AND setting another field lands both', async () => {
    const round = await freshRound({ name: 'Mixed patch', members: ['Anna'] });
    const anna = round.members[0];
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul', ownerIds: [anna.id] }));

    const out = await repo.updateGame(T, round.id, g.id, { title: 'Azul II', ownerIds: [] });
    assert.equal(out.title, 'Azul II', 'the other field must still land');
    assert.equal('ownerIds' in out, false, 'and the owners must still be cleared');

    const read = await repo.getGame(T, round.id, g.id);
    assert.equal(read.title, 'Azul II');
    assert.equal('ownerIds' in read, false);
  });

  /* ------------------------ Bulk game owners (#972) ------------------------ */

  test('setGameOwners replaces the owner set across the selection', async () => {
    const round = await freshRound({ name: 'Bulk owners', members: ['Anna', 'Ben'] });
    const [anna, ben] = round.members;
    const a = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Brass' }));
    const c = await repo.createGame(T, round.id, gameFields({ title: 'Cascadia', ownerIds: [anna.id] }));

    assert.deepEqual(await repo.setGameOwners(T, round.id, [a.id, b.id], [anna.id, ben.id]), { updated: 2 });

    const games = Object.fromEntries((await repo.getRound(T, round.id)).games.map((g) => [g.id, g]));
    assert.deepEqual(games[a.id].ownerIds, [anna.id, ben.id]);
    assert.deepEqual(games[b.id].ownerIds, [anna.id, ben.id]);
    assert.deepEqual(games[c.id].ownerIds, [anna.id], 'a game outside the selection is untouched');

    // Replace, not merge — otherwise a name could never come back off a shelf.
    assert.deepEqual(await repo.setGameOwners(T, round.id, [a.id], [ben.id]), { updated: 1 });
    assert.deepEqual((await repo.getGame(T, round.id, a.id)).ownerIds, [ben.id]);
  });

  /* The half most likely to drift between the backends: `mergeData` is
     `data || patch`, which cannot REMOVE a key, so Postgres has to drop to the
     `-` operator where the JSON backend just `delete`s. A copy that stored `[]`
     instead would read identically everywhere and be invisible outside here. */
  test('setGameOwners CLEARS by removing the key, not by storing []', async () => {
    const round = await freshRound({ name: 'Clearing', members: ['Anna'] });
    const anna = round.members[0];
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul', ownerIds: [anna.id] }));
    assert.deepEqual(g.ownerIds, [anna.id], 'fixture: owned to start with');

    assert.deepEqual(await repo.setGameOwners(T, round.id, [g.id], []), { updated: 1 });
    assert.equal('ownerIds' in (await repo.getGame(T, round.id, g.id)), false);
    // And through the round read too, since the two go down different paths.
    const read = (await repo.getRound(T, round.id)).games.find((x) => x.id === g.id);
    assert.equal('ownerIds' in read, false, 'absent-key parity with a never-owned game');
  });

  test('setGameOwners skips a wish rather than stamping or counting it', async () => {
    const round = await freshRound({ name: 'Wishes', members: ['Anna'] });
    const anna = round.members[0];
    const shelf = await repo.createGame(T, round.id, gameFields({ title: 'Owned' }));
    const wish = await repo.createGame(T, round.id, gameFields({ title: 'Wanted', wish: true }));

    assert.deepEqual(
      await repo.setGameOwners(T, round.id, [shelf.id, wish.id], [anna.id]), { updated: 1 });
    assert.deepEqual((await repo.getGame(T, round.id, shelf.id)).ownerIds, [anna.id]);
    assert.equal('ownerIds' in (await repo.getGame(T, round.id, wish.id)), false);
  });

  /* ------------------------- Bulk game tags (#1000) ------------------------- */

  test('setGameTags ADDS and REMOVES — it never replaces the set', async () => {
    /* THE semantic decision of #1000, and the one that would be destructive if
       taken by reflex from its sibling above: a 50-game selection carries 50
       different tag sets, so replacing would silently strip every tag those
       games already had — on the action whose whole purpose is organising a
       freshly imported shelf. */
    const round = await freshRound({ name: 'Bulk tags' });
    const kenner = await repo.addTag(T, round.id, 'Kenner');
    const familie = await repo.addTag(T, round.id, 'Familie');
    const party = await repo.addTag(T, round.id, 'Party');
    const a = await repo.createGame(T, round.id, gameFields({ title: 'Azul', tagIds: [familie.id] }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Brass' }));
    const c = await repo.createGame(T, round.id, gameFields({ title: 'Cascadia', tagIds: [party.id] }));

    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id, b.id], { add: [kenner.id] }), { updated: 2 });
    const games = Object.fromEntries((await repo.getRound(T, round.id)).games.map((g) => [g.id, g]));
    assert.deepEqual(games[a.id].tagIds, [familie.id, kenner.id],
      'the tag it already had SURVIVED — this is the whole difference from setGameOwners');
    assert.deepEqual(games[b.id].tagIds, [kenner.id]);
    assert.deepEqual(games[c.id].tagIds, [party.id], 'a game outside the selection is untouched');

    // Remove takes only what it names.
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id], { remove: [familie.id] }), { updated: 1 });
    assert.deepEqual((await repo.getGame(T, round.id, a.id)).tagIds, [kenner.id]);

    // Both directions in one call, which is what the tri-state picker sends.
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id], { add: [party.id], remove: [kenner.id] }),
      { updated: 1 });
    assert.deepEqual((await repo.getGame(T, round.id, a.id)).tagIds, [party.id]);
  });

  test('setGameTags counts games that CHANGED, and removing the last tag drops the key', async () => {
    const round = await freshRound({ name: 'Counting' });
    const kenner = await repo.addTag(T, round.id, 'Kenner');
    const a = await repo.createGame(T, round.id, gameFields({ title: 'Azul', tagIds: [kenner.id] }));
    const b = await repo.createGame(T, round.id, gameFields({ title: 'Brass' }));

    // A no-op on `a`, a real change on `b` — so the toast can say something true
    // rather than reporting the selection size back at the user.
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id, b.id], { add: [kenner.id] }), { updated: 1 });
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id, b.id], { add: [kenner.id] }), { updated: 0 },
      'nothing moved the second time');

    /* Clearing removes the KEY, never stores []. `mergeData` is `data || patch`
       and cannot remove one, so Postgres drops to the `-` operator where the
       JSON backend `delete`s — a copy storing [] would read identically
       everywhere and be invisible outside this suite. */
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [a.id], { remove: [kenner.id] }), { updated: 1 });
    assert.equal('tagIds' in (await repo.getGame(T, round.id, a.id)), false);
    const read = (await repo.getRound(T, round.id)).games.find((x) => x.id === a.id);
    assert.equal('tagIds' in read, false, 'absent-key parity with a never-tagged game');
  });

  test('setGameTags lets REMOVE win over ADD, and does not skip a wish', async () => {
    const round = await freshRound({ name: 'Edges' });
    const kenner = await repo.addTag(T, round.id, 'Kenner');
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    // A wish CAN carry tags (the single PATCH takes tagIds for one) and
    // organising the wish list is exactly this action's job — unlike owners,
    // where a wish is nobody's box yet.
    const wish = await repo.createGame(T, round.id, gameFields({ title: 'Wanted', wish: true }));

    // Unreachable from the tri-state chip (one chip, one state); a hand-rolled
    // body can send it, so the precedence is stated rather than left to
    // statement order.
    assert.deepEqual(
      await repo.setGameTags(T, round.id, [g.id], { add: [kenner.id], remove: [kenner.id] }),
      { updated: 0 });
    assert.equal('tagIds' in (await repo.getGame(T, round.id, g.id)), false);

    assert.deepEqual(await repo.setGameTags(T, round.id, [wish.id], { add: [kenner.id] }),
      { updated: 1 });
    assert.deepEqual((await repo.getGame(T, round.id, wish.id)).tagIds, [kenner.id]);
  });

  test('setGameTags refuses a stale selection WHOLE, like every other bulk path', async () => {
    const round = await freshRound({ name: 'Mine' });
    const other = await freshRound({ name: 'Theirs' });
    const kenner = await repo.addTag(T, round.id, 'Kenner');
    const mine = await repo.createGame(T, round.id, gameFields({ title: 'Mine' }));
    const theirs = await repo.createGame(T, other.id, gameFields({ title: 'Theirs' }));

    assert.equal(
      await repo.setGameTags(T, round.id, [mine.id, theirs.id], { add: [kenner.id] }),
      'unknown_game');
    assert.equal('tagIds' in (await repo.getGame(T, round.id, mine.id)), false,
      'a refused selection writes nothing at all');
    assert.equal(await repo.setGameTags(T, 'missing', [mine.id], { add: [kenner.id] }), null);
  });

  test('setGameOwners refuses a stale selection WHOLE, exactly as moveGames does', async () => {
    const round = await freshRound({ name: 'Mine', members: ['Anna'] });
    const other = await freshRound({ name: 'Theirs' });
    const anna = round.members[0];
    const mine = await repo.createGame(T, round.id, gameFields({ title: 'Mine' }));
    const theirs = await repo.createGame(T, other.id, gameFields({ title: 'Theirs' }));

    assert.equal(await repo.setGameOwners(T, round.id, [mine.id, theirs.id], [anna.id]), 'unknown_game');
    assert.equal('ownerIds' in (await repo.getGame(T, round.id, mine.id)), false,
      'the valid half must not have been written');
  });

  test('setGameOwners answers null for a missing round and across tenants', async () => {
    const round = await freshRound({ name: 'Scoped', members: ['Anna'] });
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    assert.equal(await repo.setGameOwners(T, 'nope', ['x'], []), null);
    assert.equal(await repo.setGameOwners(OTHER, round.id, [g.id], []), null);
  });

  test('moveGames reparents every game and merges tags by name (#253)', async () => {
    const src = await freshRound({ name: 'Source' });
    const dst = await freshRound({ name: 'Target' });

    const outside = await repo.addTag(T, src.id, 'Outside', 'tent');
    const party = await repo.addTag(T, src.id, 'Party', 'confetti');
    const unused = await repo.addTag(T, src.id, 'Unused');
    // Same tag by name (different case + padding) already on the target: reused,
    // not duplicated. 'Party' has no match there, so it is created.
    const dstOutside = await repo.addTag(T, dst.id, '  oUTSIDE  '.trim());

    const tagged = await repo.createGame(T, src.id, gameFields({ title: 'Tagged', tagIds: [outside.id, party.id] }));
    const plain = await repo.createGame(T, src.id, gameFields({ title: 'Plain', image: '/uploads/a.jpg' }));
    const archived = await repo.createGame(T, src.id, gameFields({ title: 'Archived' }));
    await repo.retireGame(T, src.id, archived.id, true);
    await repo.createGame(T, dst.id, gameFields({ title: 'Keeper' }));

    const result = await repo.moveGames(T, src.id, dst.id);
    assert.deepEqual(result, { movedGames: 3, mergedTags: 1, createdTags: 1, photos: [] });

    const after = await repo.getRound(T, src.id);
    const target = await repo.getRound(T, dst.id);
    assert.deepEqual(after.games, []); // source left in place, now empty
    assert.equal(after.name, 'Source');
    // Moved games are APPENDED, keeping their order, after the target's own.
    assert.deepEqual(target.games.map((g) => g.title), ['Keeper', 'Tagged', 'Plain', 'Archived']);

    // A true reparent: ids, covers and archived state survive.
    assert.equal(target.games.find((g) => g.title === 'Plain').id, plain.id);
    assert.equal(target.games.find((g) => g.title === 'Plain').image, '/uploads/a.jpg');
    assert.equal(target.games.find((g) => g.title === 'Archived').retired, true);

    // The reused tag keeps the TARGET's id AND its own spelling — matching is
    // case-insensitive, but the target round is never renamed by the move. The
    // unmatched source tag becomes a fresh tag there; the unused one is skipped.
    assert.deepEqual(target.tags.map((tg) => tg.name), ['oUTSIDE', 'Party']);
    const created = target.tags.find((tg) => tg.name === 'Party');
    assert.equal(target.tags[0].id, dstOutside.id);
    assert.notEqual(created.id, party.id);
    assert.deepEqual(target.games.find((g) => g.id === tagged.id).tagIds, [dstOutside.id, created.id]);

    // An icon rides along with a newly created tag, but a REUSED one is never
    // restyled — same rule addTag applies to a duplicate name (#255). ('Outside'
    // carries 'tent' in the source; the target's same-named tag has no icon.)
    assert.equal(created.icon, 'confetti');
    assert.equal('icon' in target.tags[0], false);
    // The source keeps its own tag list, including the one no moved game used —
    // an unused round tag is not invalid and is never cleaned up here.
    assert.deepEqual((await repo.getRound(T, src.id)).tags.map((tg) => tg.id), [outside.id, party.id, unused.id]);

    // One bulk entry per round, not one per game.
    const outFeed = await repo.listActivities(T, src.id);
    const inFeed = await repo.listActivities(T, dst.id);
    const movedOut = outFeed.filter((a) => a.type === 'games_moved_out');
    const movedIn = inFeed.filter((a) => a.type === 'games_moved_in');
    assert.equal(movedOut.length, 1);
    assert.equal(movedIn.length, 1);
    assert.equal(movedOut[0].count, 3);
    assert.equal(movedOut[0].roundId, dst.id);
    assert.equal(movedOut[0].roundName, 'Target');
    assert.equal(movedIn[0].roundName, 'Source');
  });

  test('moveGames scrubs the source round\'s sessions and leaves the target\'s alone', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const moved = await repo.createGame(T, src.id, gameFields({ title: 'Moved' }));
    const stays = await repo.createGame(T, dst.id, gameFields({ title: 'Stays' }));
    const mid = src.members[0].id;

    const session = await repo.createSession(T, src.id, {
      createdAt: 't', gameIds: [moved.id], votes: { [mid]: { [moved.id]: 5 } },
      chosenGameId: moved.id, chosenAt: 't', finished: true, finishedAt: 't',
      winnerIds: [mid], cancelled: false, cancelledAt: null, done: true,
    });
    const kept = await repo.createSession(T, dst.id, {
      createdAt: 't', gameIds: [stays.id], votes: { [dst.members[0].id]: { [stays.id]: 4 } },
      chosenGameId: stays.id, chosenAt: 't', finished: true, finishedAt: 't',
      winnerIds: [], cancelled: false, cancelledAt: null, done: true,
    });

    await repo.moveGames(T, src.id, dst.id);

    // The session held only the moved game, so it is dropped outright — exactly
    // what deleteGame does with a session left holding nothing.
    const after = await repo.getRound(T, src.id);
    assert.deepEqual(after.sessions, []);
    assert.equal(session.gameIds.length, 1); // it really did hold just the one

    // The target's own history is untouched by the move.
    const target = await repo.getRound(T, dst.id);
    const survivor = target.sessions.find((s) => s.id === kept.id);
    assert.deepEqual(survivor.gameIds, [stays.id]);
    assert.equal(survivor.chosenGameId, stays.id);
    assert.equal(survivor.finished, true);
  });

  test('moveGames partially scrubs a session that keeps another game', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    // A session referencing an id that isn't a game of this round ('ghost' —
    // the shape a session can be left in) survives the move, so this exercises
    // the scrub path rather than the drop-the-session path above.
    const a = await repo.createGame(T, src.id, gameFields({ title: 'A' }));
    const mid = src.members[0].id;
    await repo.createSession(T, src.id, {
      createdAt: 't', gameIds: [a.id, 'ghost'], votes: { [mid]: { [a.id]: 3, ghost: 2 } },
      chosenGameId: a.id, chosenAt: 't', finished: true, finishedAt: 't',
      winnerIds: [mid], cancelled: false, cancelledAt: null, done: true,
    });

    await repo.moveGames(T, src.id, dst.id);

    // 'ghost' keeps the session alive, so it is scrubbed rather than dropped:
    // the moved game leaves gameIds and every vote map, and the choice + finish
    // state it carried is reset.
    const [session] = (await repo.getRound(T, src.id)).sessions;
    assert.deepEqual(session.gameIds, ['ghost']);
    assert.deepEqual(session.votes[mid], { ghost: 2 });
    assert.equal(session.chosenGameId, null);
    assert.equal(session.chosenAt, null);
    assert.equal(session.finished, false);
    assert.equal(session.finishedAt, null);
    assert.deepEqual(session.winnerIds, []);
  });

  test('moveGames moves only the named subset and leaves the rest in place (#402)', async () => {
    const src = await freshRound({ name: 'Source' });
    const dst = await freshRound({ name: 'Target' });

    const goes = await repo.addTag(T, src.id, 'Goes');
    const stays = await repo.addTag(T, src.id, 'Stays');
    const a = await repo.createGame(T, src.id, gameFields({ title: 'A', tagIds: [goes.id] }));
    const b = await repo.createGame(T, src.id, gameFields({ title: 'B' }));
    const c = await repo.createGame(T, src.id, gameFields({ title: 'C', tagIds: [stays.id] }));
    await repo.retireGame(T, src.id, b.id, true);

    // An archived game is movable like any other; the request order (C, A) is
    // deliberately not the shelf order — the move follows the SHELF.
    const result = await repo.moveGames(T, src.id, dst.id, null, [c.id, a.id, b.id]);
    assert.deepEqual(result, { movedGames: 3, mergedTags: 0, createdTags: 2, photos: [] });

    let after = await repo.getRound(T, src.id);
    let target = await repo.getRound(T, dst.id);
    assert.deepEqual(after.games, []);
    assert.deepEqual(target.games.map((g) => g.title), ['A', 'B', 'C']);
    assert.equal(target.games.find((g) => g.title === 'B').retired, true);

    // Now the real subset case: one of three moves, the other two stay put and
    // keep their shelf order, and only the tag the moved game carries is
    // created in the target.
    const src2 = await freshRound({ name: 'Source2' });
    const dst2 = await freshRound({ name: 'Target2' });
    const keep1 = await repo.createGame(T, src2.id, gameFields({ title: 'Keep1' }));
    const carried = await repo.addTag(T, src2.id, 'Carried');
    const idle = await repo.addTag(T, src2.id, 'Idle');
    const picked = await repo.createGame(T, src2.id, gameFields({ title: 'Picked', tagIds: [carried.id] }));
    const keep2 = await repo.createGame(T, src2.id, gameFields({ title: 'Keep2', tagIds: [idle.id] }));

    assert.deepEqual(await repo.moveGames(T, src2.id, dst2.id, null, [picked.id]),
      { movedGames: 1, mergedTags: 0, createdTags: 1, photos: [] });

    after = await repo.getRound(T, src2.id);
    target = await repo.getRound(T, dst2.id);
    assert.deepEqual(after.games.map((g) => g.id), [keep1.id, keep2.id]);
    assert.deepEqual(target.games.map((g) => g.title), ['Picked']);
    // Only the moved game's tag crosses; the kept game's tag is not created
    // there even though the source still has it.
    assert.deepEqual(target.tags.map((tg) => tg.name), ['Carried']);
    assert.deepEqual(target.games[0].tagIds, [target.tags[0].id]);
    // The source keeps its full tag list — a move never prunes tags.
    assert.deepEqual(after.tags.map((tg) => tg.id), [carried.id, idle.id]);

    // One bulk activity pair, counting the SUBSET.
    const movedOut = (await repo.listActivities(T, src2.id)).filter((x) => x.type === 'games_moved_out');
    assert.equal(movedOut.length, 1);
    assert.equal(movedOut[0].count, 1);
  });

  test('moveGames with a subset scrubs only the moved game from a session (#402)', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const moved = await repo.createGame(T, src.id, gameFields({ title: 'Moved' }));
    const kept = await repo.createGame(T, src.id, gameFields({ title: 'Kept' }));
    const mid = src.members[0].id;

    // A session over both games: unlike the all-games move, this one SURVIVES —
    // the kept game holds it open — so it must be scrubbed rather than dropped.
    await repo.createSession(T, src.id, {
      createdAt: 't', gameIds: [moved.id, kept.id],
      votes: { [mid]: { [moved.id]: 5, [kept.id]: 3 } },
      chosenGameId: moved.id, chosenAt: 't', finished: true, finishedAt: 't',
      winnerIds: [mid], cancelled: false, cancelledAt: null, done: true,
    });

    await repo.moveGames(T, src.id, dst.id, null, [moved.id]);

    const [session] = (await repo.getRound(T, src.id)).sessions;
    assert.deepEqual(session.gameIds, [kept.id]);
    assert.deepEqual(session.votes[mid], { [kept.id]: 3 });
    // The moved game was the winner, so the choice + finish state resets.
    assert.equal(session.chosenGameId, null);
    assert.equal(session.chosenAt, null);
    assert.equal(session.finished, false);
    assert.equal(session.finishedAt, null);
    assert.deepEqual(session.winnerIds, []);
    // The target gains no history from the game it received.
    assert.deepEqual((await repo.getRound(T, dst.id)).sessions, []);
  });

  test('moveGames refuses an unknown game id and counts a subset against the quota (#402)', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const tag = await repo.addTag(T, src.id, 'Solo');
    const one = await repo.createGame(T, src.id, gameFields({ title: 'One', tagIds: [tag.id] }));
    const two = await repo.createGame(T, src.id, gameFields({ title: 'Two' }));
    const elsewhere = await repo.createGame(T, dst.id, gameFields({ title: 'Elsewhere' }));

    // An id that isn't a game of the SOURCE round refuses the whole move —
    // including one that exists but lives in the target round.
    assert.equal(await repo.moveGames(T, src.id, dst.id, null, ['nope']), 'unknown_game');
    assert.equal(await repo.moveGames(T, src.id, dst.id, null, [one.id, 'nope']), 'unknown_game');
    assert.equal(await repo.moveGames(T, src.id, dst.id, null, [elsewhere.id]), 'unknown_game');
    // Refused atomically: nothing moved, no tag created.
    assert.equal((await repo.getRound(T, src.id)).games.length, 2);
    assert.deepEqual((await repo.getRound(T, dst.id)).games.map((g) => g.title), ['Elsewhere']);
    assert.equal('tags' in (await repo.getRound(T, dst.id)), false);

    // The caps count the SUBSET, not the whole shelf: the target already holds
    // one game, so a cap of 2 refuses two more but admits one.
    assert.equal(await repo.moveGames(T, src.id, dst.id, { maxGames: 2, maxTags: 99 }, [one.id, two.id]), 'quota_games');
    // Likewise the tags: only a tag the SELECTED games carry would be created,
    // so the tagged game trips a zero cap and the untagged one sails past it.
    assert.equal(await repo.moveGames(T, src.id, dst.id, { maxGames: 99, maxTags: 0 }, [one.id]), 'quota_tags');
    assert.deepEqual(await repo.moveGames(T, src.id, dst.id, { maxGames: 99, maxTags: 0 }, [two.id]),
      { movedGames: 1, mergedTags: 0, createdTags: 0, photos: [] });
  });

  test('moveGames refuses a missing, identical or over-quota target', async () => {
    const src = await freshRound();
    const dst = await freshRound();

    assert.equal(await repo.moveGames(T, 'missing', dst.id), null);
    assert.equal(await repo.moveGames(T, src.id, 'missing'), null);
    assert.equal(await repo.moveGames(T, src.id, src.id), 'same_round');
    // Identity is decided BEFORE the round lookup, so a missing id answers the
    // same either way — the two backends check in that order or they diverge.
    assert.equal(await repo.moveGames(T, 'missing', 'missing'), 'same_round');

    const tag = await repo.addTag(T, src.id, 'Solo');
    await repo.createGame(T, src.id, gameFields({ title: 'One', tagIds: [tag.id] }));
    await repo.createGame(T, src.id, gameFields({ title: 'Two' }));

    // Both caps refuse ATOMICALLY — nothing moves, no tag is created.
    assert.equal(await repo.moveGames(T, src.id, dst.id, { maxGames: 1, maxTags: 99 }), 'quota_games');
    assert.equal(await repo.moveGames(T, src.id, dst.id, { maxGames: 99, maxTags: 0 }), 'quota_tags');
    const untouched = await repo.getRound(T, dst.id);
    assert.deepEqual(untouched.games, []);
    assert.equal('tags' in untouched, false); // still absent, not an empty array
    assert.equal((await repo.getRound(T, src.id)).games.length, 2);

    // Within the caps it goes through.
    const ok = await repo.moveGames(T, src.id, dst.id, { maxGames: 2, maxTags: 1 });
    assert.deepEqual(ok, { movedGames: 2, mergedTags: 0, createdTags: 1, photos: [] });
  });

  test('moveGames on an empty source round is a no-op with no feed entry', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const result = await repo.moveGames(T, src.id, dst.id);
    assert.deepEqual(result, { movedGames: 0, mergedTags: 0, createdTags: 0, photos: [] });
    assert.deepEqual(await repo.listActivities(T, src.id), []);
    assert.deepEqual(await repo.listActivities(T, dst.id), []);
  });


  /* --- copyGames (#916): the move's sibling that leaves the source alone ---
     The assertions that matter are the ones moveGames CANNOT make: the source
     round comes out byte-identical, every copy is a fresh row, and a copied
     archived game is still archived on the other side. */

  test('copyGames lands fresh rows on the target and leaves the source untouched (#916)', async () => {
    const src = await freshRound({ name: 'Source' });
    const dst = await freshRound({ name: 'Target' });

    const outside = await repo.addTag(T, src.id, 'Outside', 'tent');
    const party = await repo.addTag(T, src.id, 'Party', 'confetti');
    const unused = await repo.addTag(T, src.id, 'Unused');
    // Same tag by name (different case + padding) already on the target: reused,
    // not duplicated — the move's rule, shared through mergeTagsInto.
    const dstOutside = await repo.addTag(T, dst.id, '  oUTSIDE  '.trim());

    const tagged = await repo.createGame(T, src.id, gameFields({
      title: 'Tagged', tagIds: [outside.id, party.id], minPlayers: 2, maxPlayers: 5,
    }));
    await repo.createGame(T, src.id, gameFields({ title: 'Plain', image: '/uploads/a.jpg' }));
    const archived = await repo.createGame(T, src.id, gameFields({ title: 'Archived' }));
    await repo.retireGame(T, src.id, archived.id, true);
    await repo.createGame(T, dst.id, gameFields({ title: 'Keeper' }));

    const before = await repo.getRound(T, src.id);
    const result = await repo.copyGames(T, src.id, dst.id);
    assert.deepEqual(result, { copiedGames: 3, mergedTags: 1, createdTags: 1 });

    // The whole point: the source is exactly as it was, down to the shelf order.
    const after = await repo.getRound(T, src.id);
    assert.deepEqual(after, before);

    const target = await repo.getRound(T, dst.id);
    // Appended in the SOURCE's shelf order, after the target's own games.
    assert.deepEqual(target.games.map((g) => g.title), ['Keeper', 'Tagged', 'Plain', 'Archived']);

    // A copy is a NEW game: fresh id, no id from the source round survives.
    const srcIds = new Set(before.games.map((g) => g.id));
    for (const g of target.games) assert.equal(srcIds.has(g.id), false, `${g.title} kept the source id`);

    // Everything but the history rides along, including the shared cover path.
    const copied = target.games.find((g) => g.title === 'Tagged');
    assert.equal(copied.minPlayers, 2);
    assert.equal(copied.maxPlayers, 5);
    assert.equal(target.games.find((g) => g.title === 'Plain').image, '/uploads/a.jpg');
    // An archived game copies as archived — it is the same game over there.
    assert.equal(target.games.find((g) => g.title === 'Archived').retired, true);

    // Tags merge by name exactly as the move does; the unused one is skipped.
    assert.deepEqual(target.tags.map((tg) => tg.name), ['oUTSIDE', 'Party']);
    const created = target.tags.find((tg) => tg.name === 'Party');
    assert.equal(target.tags[0].id, dstOutside.id);
    assert.equal(created.icon, 'confetti');
    assert.equal('icon' in target.tags[0], false);
    assert.deepEqual(copied.tagIds, [dstOutside.id, created.id]);
    // The source's own tag list is untouched, unused tag included.
    assert.deepEqual(after.tags.map((tg) => tg.id), [outside.id, party.id, unused.id]);
    assert.equal(tagged.id !== copied.id, true);

    // One bulk entry per round, naming the round on the other side.
    const outFeed = (await repo.listActivities(T, src.id)).filter((a) => a.type === 'games_copied_out');
    const inFeed = (await repo.listActivities(T, dst.id)).filter((a) => a.type === 'games_copied_in');
    assert.equal(outFeed.length, 1);
    assert.equal(inFeed.length, 1);
    assert.equal(outFeed[0].count, 3);
    assert.equal(outFeed[0].roundId, dst.id);
    assert.equal(outFeed[0].roundName, 'Target');
    assert.equal(inFeed[0].roundName, 'Source');
    // And NOT the move's entries — the two must stay tellable apart, since the
    // period recap counts one of them and ignores the other.
    assert.equal((await repo.listActivities(T, src.id)).some((a) => a.type === 'games_moved_out'), false);
  });

  test('copyGames leaves the source round\'s sessions, votes and ratings alone', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const game = await repo.createGame(T, src.id, gameFields({ title: 'Played' }));
    const mid = src.members[0].id;
    await repo.createSession(T, src.id, {
      createdAt: 't', gameIds: [game.id], votes: { [mid]: { [game.id]: { rating: 4 } } },
      chosenGameId: game.id, chosenAt: 't', finished: true, finishedAt: 't', winnerIds: [mid],
    });

    const before = await repo.getRound(T, src.id);
    assert.deepEqual(await repo.copyGames(T, src.id, dst.id),
      { copiedGames: 1, mergedTags: 0, createdTags: 0 });

    // This is the move's session scrub NOT happening — the assertion that would
    // go red if copyGames were ever implemented on top of moveGames.
    assert.deepEqual(await repo.getRound(T, src.id), before);

    // History never travels: the copy is a different game in a different round.
    const target = await repo.getRound(T, dst.id);
    assert.deepEqual(target.sessions, []);
    assert.equal(target.games.length, 1);
    assert.notEqual(target.games[0].id, game.id);
  });

  test('copyGames copies only the named subset, in shelf order (#916)', async () => {
    const src = await freshRound({ name: 'Source2' });
    const dst = await freshRound({ name: 'Target2' });
    const carried = await repo.addTag(T, src.id, 'Carried');
    const idle = await repo.addTag(T, src.id, 'Idle');
    const first = await repo.createGame(T, src.id, gameFields({ title: 'First', tagIds: [carried.id] }));
    await repo.createGame(T, src.id, gameFields({ title: 'Middle', tagIds: [idle.id] }));
    const last = await repo.createGame(T, src.id, gameFields({ title: 'Last' }));

    // The request order (Last, First) is deliberately not the shelf order — the
    // copy follows the SHELF, so both backends can reach the same answer.
    assert.deepEqual(await repo.copyGames(T, src.id, dst.id, null, [last.id, first.id]),
      { copiedGames: 2, mergedTags: 0, createdTags: 1 });

    const target = await repo.getRound(T, dst.id);
    assert.deepEqual(target.games.map((g) => g.title), ['First', 'Last']);
    // Only the copied game's tag crosses, even though the source still has both.
    assert.deepEqual(target.tags.map((tg) => tg.name), ['Carried']);
    assert.deepEqual(target.games[0].tagIds, [target.tags[0].id]);
    assert.equal('tagIds' in target.games[1], false);
    assert.equal((await repo.getRound(T, src.id)).games.length, 3);

    const outFeed = (await repo.listActivities(T, src.id)).filter((x) => x.type === 'games_copied_out');
    assert.equal(outFeed.length, 1);
    assert.equal(outFeed[0].count, 2);
  });

  test('copyGames refuses a missing, identical or over-quota target — atomically', async () => {
    const src = await freshRound();
    const dst = await freshRound();

    assert.equal(await repo.copyGames(T, 'missing', dst.id), null);
    assert.equal(await repo.copyGames(T, src.id, 'missing'), null);
    assert.equal(await repo.copyGames(T, src.id, src.id), 'same_round');
    // Identity is decided BEFORE the round lookup, exactly as the move does it.
    assert.equal(await repo.copyGames(T, 'missing', 'missing'), 'same_round');

    const tag = await repo.addTag(T, src.id, 'Solo');
    const one = await repo.createGame(T, src.id, gameFields({ title: 'One', tagIds: [tag.id] }));
    await repo.createGame(T, src.id, gameFields({ title: 'Two' }));
    const elsewhere = await repo.createGame(T, dst.id, gameFields({ title: 'Elsewhere' }));

    // An id the SOURCE does not hold is refused, even when it is a real game of
    // the target's — a stale client is refused whole, never partly obeyed.
    assert.equal(await repo.copyGames(T, src.id, dst.id, null, ['nope']), 'unknown_game');
    assert.equal(await repo.copyGames(T, src.id, dst.id, null, [one.id, 'nope']), 'unknown_game');
    assert.equal(await repo.copyGames(T, src.id, dst.id, null, [elsewhere.id]), 'unknown_game');

    // Both caps refuse ATOMICALLY — nothing is copied, no tag is created, and
    // `tags` stays ABSENT on a target that had none (absent-key parity).
    assert.equal(await repo.copyGames(T, src.id, dst.id, { maxGames: 1, maxTags: 99 }), 'quota_games');
    assert.equal(await repo.copyGames(T, src.id, dst.id, { maxGames: 99, maxTags: 0 }), 'quota_tags');
    const untouched = await repo.getRound(T, dst.id);
    assert.deepEqual(untouched.games.map((g) => g.title), ['Elsewhere']);
    assert.equal('tags' in untouched, false);
    assert.equal((await repo.getRound(T, src.id)).games.length, 2);

    // The target's EXISTING games count toward the cap, like the move's do.
    assert.equal(await repo.copyGames(T, src.id, dst.id, { maxGames: 2, maxTags: 99 }), 'quota_games');
    const ok = await repo.copyGames(T, src.id, dst.id, { maxGames: 3, maxTags: 1 });
    assert.deepEqual(ok, { copiedGames: 2, mergedTags: 0, createdTags: 1 });
  });

  test('copyGames on an empty source round is a no-op with no feed entry', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    assert.deepEqual(await repo.copyGames(T, src.id, dst.id),
      { copiedGames: 0, mergedTags: 0, createdTags: 0 });
    assert.deepEqual(await repo.listActivities(T, src.id), []);
    assert.deepEqual(await repo.listActivities(T, dst.id), []);
  });

  test('copyGames mints fresh expansion ids and carries the wish state (#916)', async () => {
    const src = await freshRound();
    const dst = await freshRound();
    const owned = await repo.createGame(T, src.id, gameFields({ title: 'Owned' }));
    await repo.setGameExpansions(T, src.id, owned.id, [expFields({ title: 'Seefahrer' })]);
    const wished = await repo.createGame(T, src.id, gameFields({ title: 'Wished', wish: true }));

    assert.deepEqual(await repo.copyGames(T, src.id, dst.id),
      { copiedGames: 2, mergedTags: 0, createdTags: 0 });

    const before = (await repo.getRound(T, src.id)).games.find((g) => g.title === 'Owned');
    const target = await repo.getRound(T, dst.id);
    const copy = target.games.find((g) => g.title === 'Owned');
    assert.deepEqual(copy.expansions.map((e) => e.title), ['Seefahrer']);
    // A shared expansion id would make the operator's redaction ambiguous across
    // games — the reason createRound's import deep-copies them too (#653).
    assert.notEqual(copy.expansions[0].id, before.expansions[0].id);

    // A wish copies as a wish: the picker offers it, so reviving it here would
    // claim the target round owns a game nobody has bought.
    const wishCopy = target.games.find((g) => g.title === 'Wished');
    assert.equal(wishCopy.wish, true);
    assert.notEqual(wishCopy.id, wished.id);
  });

  test('copyGames cannot reach another tenant\'s round in either direction', async () => {
    const mine = await freshRound();
    await repo.createGame(T, mine.id, gameFields({ title: 'Mine' }));
    const theirs = await repo.createRound(OTHER, { name: 'Theirs', members: ['Zoe'] });

    assert.equal(await repo.copyGames(T, mine.id, theirs.id), null);
    assert.equal(await repo.copyGames(T, theirs.id, mine.id), null);
    assert.deepEqual((await repo.getRound(OTHER, theirs.id)).games, []);
  });

  test('listActivities serves the feed; rounds no longer embed it', async () => {
    const round = await freshRound();
    assert.equal('activities' in round, false); // not on the created round…
    await repo.createGame(T, round.id, gameFields());
    assert.equal('activities' in (await repo.getRound(T, round.id)), false); // …nor on getRound
    const feed = await repo.listActivities(T, round.id);
    assert.equal(feed.length, 1);
    assert.equal(feed[0].type, 'game_added');
    assert.match(feed[0].id, /^[0-9a-f]{16}$/);
    assert.equal(await repo.listActivities(T, 'missing'), null);
  });

  test('an activity records the acting member (#207) — actorMemberId, absent when none', async () => {
    const round = await freshRound(); // members: Alice, Bob
    const alice = round.members[0];

    // No actor passed → the key is ABSENT (a single-actor round's feed is unchanged).
    await repo.createGame(T, round.id, gameFields({ title: 'Solo' }));
    assert.equal('actorMemberId' in (await repo.listActivities(T, round.id))[0], false);

    // With an actor → the member seat is recorded on game_added…
    const g = await repo.createGame(T, round.id, gameFields({ title: 'ByAlice' }), alice.id);
    const added = (await repo.listActivities(T, round.id)).find((a) => a.title === 'ByAlice');
    assert.equal(added.actorMemberId, alice.id);
    // …and on retire / complete / delete.
    await repo.retireGame(T, round.id, g.id, true, alice.id);
    assert.equal((await repo.listActivities(T, round.id)).find((a) => a.type === 'game_retired').actorMemberId, alice.id);
    await repo.deleteGame(T, round.id, g.id, alice.id);
    assert.equal((await repo.listActivities(T, round.id)).find((a) => a.type === 'game_deleted').actorMemberId, alice.id);
  });

  test('deleteActivity removes a feed entry by id', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields());
    const aid = (await repo.listActivities(T, round.id))[0].id;
    assert.equal(await repo.deleteActivity(T, round.id, aid), true);
    assert.equal(await repo.deleteActivity(T, round.id, aid), false);
    assert.equal((await repo.listActivities(T, round.id)).length, 0);
  });

  test('listRounds returns every round of the tenant assembled, in creation order', async () => {
    const a = await repo.createRound(T, { name: 'L-A', members: ['x'] });
    const b = await repo.createRound(T, { name: 'L-B', members: ['y', 'z'] });
    await repo.createGame(T, a.id, gameFields({ title: 'G', maxPlayers: 2 }));

    const all = await repo.listRounds(T);
    const byId = new Map(all.map((r) => [r.id, r]));
    assert.equal(byId.get(a.id).name, 'L-A');
    assert.equal(byId.get(a.id).games.length, 1); // children are assembled
    assert.equal(byId.get(a.id).background, null);
    assert.equal(byId.get(b.id).members.length, 2);
    // Creation order is preserved (a was created before b).
    assert.ok(all.findIndex((r) => r.id === a.id) < all.findIndex((r) => r.id === b.id));
  });

  test('updateMember applies a validated patch or reports missing', async () => {
    const round = await freshRound();
    const mid = round.members[0].id;
    const m = await repo.updateMember(T, round.id, mid, { name: 'Renamed', color: '#1d9e75' });
    assert.equal(m.name, 'Renamed');
    assert.equal(m.color, '#1d9e75');
    assert.equal(await repo.updateMember(T, round.id, 'nobody', { name: 'X' }), null);
    assert.equal(await repo.updateMember(T, 'nowhere', mid, { name: 'X' }), null);
  });

  /* ---------------------------- Tenant isolation (#136) ---------------------- */

  test('another tenant cannot read a round — every lookup is not-found', async () => {
    const round = await freshRound();
    await repo.createGame(T, round.id, gameFields());

    assert.equal(await repo.getRound(OTHER, round.id), null);
    assert.equal(await repo.listActivities(OTHER, round.id), null);
    assert.ok(!(await repo.listRounds(OTHER)).some((r) => r.id === round.id));
  });

  test('another tenant cannot mutate a round — every mutator is not-found', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields());
    const mid = round.members[0].id;
    const session = await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [game.id], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    assert.equal(await repo.createGame(OTHER, round.id, gameFields({ title: 'evil' })), null);
    assert.equal(await repo.updateGame(OTHER, round.id, game.id, { title: 'evil' }), null);
    assert.equal(await repo.retireGame(OTHER, round.id, game.id, true), null);
    assert.equal(await repo.deleteGame(OTHER, round.id, game.id), null);
    assert.equal(await repo.moveGames(OTHER, round.id, 'anywhere', null), null);
    assert.equal(await repo.updateMember(OTHER, round.id, mid, { name: 'evil' }), null);
    assert.equal(await repo.createSession(OTHER, round.id, { createdAt: 't', gameIds: [game.id], votes: {} }), null);
    assert.equal(await repo.setSessionChoice(OTHER, round.id, session.id, game.id), null);
    assert.equal(await repo.finishSession(OTHER, round.id, session.id, { finished: true, winnerIds: [] }), null);
    assert.equal(await repo.cancelSession(OTHER, round.id, session.id, true), null);
    assert.equal(await repo.removeSessionGame(OTHER, round.id, session.id, game.id), null);
    assert.equal(await repo.saveSessionResults(OTHER, round.id, session.id, {}), null);
    assert.equal(await repo.deleteSession(OTHER, round.id, session.id), null);
    assert.equal(await repo.setBackground(OTHER, round.id, { type: 'none' }), null);
    assert.equal(await repo.addTag(OTHER, round.id, 'evil'), null);
    assert.equal(await repo.deleteTag(OTHER, round.id, 'any'), false);
    assert.equal(await repo.deleteActivity(OTHER, round.id, 'any'), false);
    assert.equal(await repo.deleteRound(OTHER, round.id), null);

    // The round is fully intact for its own tenant after all of that.
    const intact = await repo.getRound(T, round.id);
    assert.equal(intact.games.length, 1);
    assert.equal(intact.games[0].title, 'A');
    assert.equal(intact.sessions.length, 1);
    assert.equal(intact.members.find((m) => m.id === mid).name, 'Alice');
  });

  test('createRound cannot import games from another tenant\'s round', async () => {
    const src = await freshRound();
    await repo.createGame(T, src.id, gameFields({ title: 'Mine' }));
    const copy = await repo.createRound(OTHER, { name: 'C', members: ['m'], importFromRoundId: src.id });
    assert.deepEqual(copy.games, []);
  });

  test('tenants list only their own rounds', async () => {
    const mine = await repo.createRound(T, { name: 'Mine', members: ['x'] });
    const theirs = await repo.createRound(OTHER, { name: 'Theirs', members: ['y'] });
    const ofT = await repo.listRounds(T);
    const ofOther = await repo.listRounds(OTHER);
    assert.ok(ofT.some((r) => r.id === mine.id));
    assert.ok(!ofT.some((r) => r.id === theirs.id));
    assert.ok(ofOther.some((r) => r.id === theirs.id));
    assert.ok(!ofOther.some((r) => r.id === mine.id));
  });

  /* -------------------------------- Users (#135) ----------------------------- */

  // Route-shaped user fields: every key present (null when unset) so both
  // backends round-trip identically — see .claude/rules/postgres-backend.md.
  // tenantId rides along since #136 (minted at registration).
  function userFields(over = {}) {
    return {
      email: `${uniq()}@example.com`,
      username: uniq(), // the app-wide public handle (#320), unique per call

      createdAt: '2026-07-18T00:00:00.000Z',
      tenantId: 'tenant-of-user',
      emailVerified: false,
      identities: [{ type: 'password', hash: 'argon2-hash' }],
      verification: { tokenHash: 'vh', expiresAt: '2027-01-01T00:00:00.000Z' },
      reset: null,
      refreshTokens: [],
      ...over,
    };
  }

  test('createUser mints an id, round-trips by id and email, enforces unique email', async () => {
    const fields = userFields();
    const user = await repo.createUser(fields);
    assert.match(user.id, /^[0-9a-f]{16}$/);
    assert.deepEqual(user, { id: user.id, ...fields });
    assert.deepEqual(await repo.getUserById(user.id), user);
    assert.deepEqual(await repo.getUserByEmail(fields.email), user);
    assert.equal(await repo.createUser(userFields({ email: fields.email })), 'email_taken');
    assert.equal(await repo.getUserById('nope'), null);
    assert.equal(await repo.getUserByEmail('nope@example.com'), null);
  });

  test('the username is app-wide unique case-insensitively and resolves either casing', async () => {
    const fields = userFields({ username: 'Anna_91' });
    const user = await repo.createUser(fields);
    assert.equal(user.username, 'Anna_91'); // stored exactly as typed

    // Matched case-insensitively in BOTH directions: the stored casing does not
    // decide what a lookup must spell.
    assert.deepEqual(await repo.getUserByUsername('Anna_91'), user);
    assert.deepEqual(await repo.getUserByUsername('anna_91'), user);
    assert.deepEqual(await repo.getUserByUsername('ANNA_91'), user);
    assert.equal(await repo.getUserByUsername('anna_9'), null);
    assert.equal(await repo.getUserByUsername(''), null);

    // A different casing is the SAME handle, so it is refused.
    assert.equal(await repo.createUser(userFields({ username: 'anna_91' })), 'username_taken');
    assert.equal(await repo.createUser(userFields({ username: 'ANNA_91' })), 'username_taken');
  });

  test('a taken username outranks a taken e-mail, so the open error cannot probe the hidden one', async () => {
    // lib/routes/account.js answers username_taken openly (a public handle) but hides
    // email_taken behind { ok: true }. If a row colliding on BOTH reported the
    // e-mail, an attacker holding one taken username could ask "does this address
    // exist?" and read the answer off which error came back. The repo therefore
    // checks the username first — in both backends, whatever order the database's
    // own unique indexes would happen to fire in.
    const first = await repo.createUser(userFields());
    assert.equal(
      await repo.createUser(userFields({ email: first.email, username: first.username })),
      'username_taken',
    );
    // ...and a fresh username with that same e-mail still reports the e-mail.
    assert.equal(await repo.createUser(userFields({ email: first.email })), 'email_taken');
  });

  test('the „Einfacher Modus" prompt stamp (#1768) is null at creation and lands with the mode in ONE write', async () => {
    // The route-shaped creation writes the key as null, so both backends must
    // hand back a present null rather than dropping it (absent-key parity).
    const user = await repo.createUser(userFields({ simpleMode: { all: false, except: [] }, simpleModePromptSeen: null }));
    assert.equal((await repo.getUserById(user.id)).simpleModePromptSeen, null);
    assert.ok('simpleModePromptSeen' in (await repo.getUserById(user.id)), 'a present null, not an absent key');

    // POST /simple-mode-prompt-seen writes the preference and the stamp in one
    // updateUser; the merge must keep both — and every other key — intact.
    const stamp = '2026-11-09T12:00:00.000Z';
    const updated = await repo.updateUser(user.id, { simpleMode: { all: true, except: [] }, simpleModePromptSeen: stamp });
    assert.equal(updated.simpleModePromptSeen, stamp);
    const back = await repo.getUserById(user.id);
    assert.deepEqual(back.simpleMode, { all: true, except: [] });
    assert.equal(back.simpleModePromptSeen, stamp);
    assert.equal(back.email, user.email, 'the merge leaves the rest of the record alone');
  });

  test('a forced rename (#320) replaces the username and frees the old one', async () => {
    const user = await repo.createUser(userFields({ username: 'Slur42' }));
    const neutral = `user-${user.id}`;
    await repo.updateUser(user.id, { username: neutral });

    assert.equal(await repo.getUserByUsername('slur42'), null); // released
    assert.equal((await repo.getUserByUsername(neutral)).id, user.id);
    // Releasing it must actually free it for someone else — a unique index that
    // kept the old value would make the rename a one-way loss of a handle.
    const other = await repo.createUser(userFields({ username: 'Slur42' }));
    assert.equal(other.username, 'Slur42');
  });

  test('a passkey resolves its account by credential id, and a blank id resolves nothing (#418)', async () => {
    const cid = `cred-${Math.random().toString(36).slice(2)}`;
    const user = await repo.createUser(userFields());
    // updateUser replaces whole top-level keys, so the identities array is
    // always written COMPLETE — never appended to.
    await repo.updateUser(user.id, {
      identities: [
        { type: 'password', hash: 'argon2-hash' },
        {
          type: 'passkey',
          credentialId: cid,
          publicKey: 'cHVibGlj',
          counter: 0,
          transports: ['internal'],
          name: 'MacBook',
          createdAt: '2026-08-07T10:00:00.000Z',
          lastUsedAt: null,
        },
      ],
    });

    assert.equal((await repo.getUserByCredentialId(cid)).id, user.id);
    assert.equal(await repo.getUserByCredentialId('cred-nope'), null);

    assert.equal(await repo.getUserByCredentialId(''), null);
    assert.equal(await repo.getUserByCredentialId(null), null);
    assert.equal(await repo.getUserByCredentialId(undefined), null);

    const plain = await repo.createUser(userFields());
    assert.equal(await repo.getUserByCredentialId(plain.id), null);
  });

  test('the credential lookup is scoped to type "passkey", not to any identity holding the id (#418)', async () => {
    // lib/accounts.js documents `identities` as the credential-provider array
    // and names 'apple'/'google' as the next entries. A social identity would
    // naturally carry the provider's own subject id under some key — so the
    // lookup matches on type AND id, never on the id alone.
    //
    // This is the assertion that makes the type discriminator load-bearing.
    // Measured: with `type === 'passkey'` deleted, the other two passkey specs
    // in this file stay GREEN (a password identity carries no credentialId, so
    // it can never collide) and only this one goes red. Without it the guard
    // would read as belt-and-braces and be a fair candidate for deletion.
    const shared = `cred-${Math.random().toString(36).slice(2)}`;
    const user = await repo.createUser(userFields());
    await repo.updateUser(user.id, {
      identities: [{ type: 'oauth-future', credentialId: shared, hash: null }],
    });
    assert.equal(await repo.getUserByCredentialId(shared), null);
  });

  test('removing a passkey makes its credential id unresolvable (#418)', async () => {
    const cid = `cred-${Math.random().toString(36).slice(2)}`;
    const user = await repo.createUser(userFields());
    const passkey = { type: 'passkey', credentialId: cid, publicKey: 'cHVibGlj', counter: 3, transports: [], name: null, createdAt: '2026-08-07T10:00:00.000Z', lastUsedAt: null };
    await repo.updateUser(user.id, { identities: [passkey] });
    assert.equal((await repo.getUserByCredentialId(cid)).id, user.id);

    // Deleting a passkey is a rewrite of the array, so the lookup must stop
    // resolving — otherwise a removed credential would still log its owner in.
    await repo.updateUser(user.id, { identities: [{ type: 'password', hash: 'argon2-hash' }] });
    assert.equal(await repo.getUserByCredentialId(cid), null);
  });

  test('updateUser replaces whole top-level keys; deleteUser reports found/again', async () => {
    const user = await repo.createUser(userFields());
    const tokens = [{ tokenHash: 'th', createdAt: 't', expiresAt: '2027-01-01T00:00:00.000Z' }];
    const updated = await repo.updateUser(user.id, {
      emailVerified: true, verification: null, refreshTokens: tokens,
    });
    assert.equal(updated.emailVerified, true);
    assert.equal(updated.verification, null);
    assert.deepEqual(updated.refreshTokens, tokens);
    assert.equal(updated.email, user.email); // untouched keys stay
    assert.equal(updated.tenantId, 'tenant-of-user'); // untouched keys stay
    assert.deepEqual(await repo.getUserById(user.id), updated);
    assert.equal(await repo.updateUser('nope', { emailVerified: true }), null);

    assert.equal(await repo.deleteUser(user.id), true);
    assert.equal(await repo.deleteUser(user.id), false);
    assert.equal(await repo.getUserById(user.id), null);
  });

  /* The pending e-mail change sweep (#1076, legal audit 2026-10-04): the policy
     keeps the new address "längstens 24 Stunden", and an expired record used to
     be only IGNORED. Asserted on the ROWS, not on the count — this suite shares
     a dataset, so a count is satisfied by clearing somebody else's record. */
  test('clearExpiredPendingEmails nulls expired and malformed records, and only those', async () => {
    const now = '2026-10-04T12:00:00.000Z';
    const record = (expiresAt) => ({ email: `${uniq()}@example.com`, tokenHash: 'ph', expiresAt, sentAt: '2026-10-03T12:00:00.000Z' });
    const live = await repo.createUser(userFields({ pendingEmail: record('2026-10-04T12:00:00.001Z') }));
    const edge = await repo.createUser(userFields({ pendingEmail: record(now) }));
    const old = await repo.createUser(userFields({ pendingEmail: record('2026-10-01T00:00:00.000Z') }));
    // A record with no expiry is malformed; the confirm route can never accept
    // it, so it fails closed and goes — matching the vote-link sweep's reading.
    const broken = await repo.createUser(userFields({ pendingEmail: { email: 'x@example.com', tokenHash: 'ph' } }));
    const none = await repo.createUser(userFields({ pendingEmail: null }));
    // An account predating #1076 carries NO key, and must keep carrying none:
    // writing `pendingEmail: null` onto it would break absent-key parity.
    const legacy = await repo.createUser(userFields());

    const cleared = await repo.clearExpiredPendingEmails(now);
    assert.equal(typeof cleared, 'number', 'a count, coerced on both backends');
    assert.ok(cleared >= 3);

    assert.deepEqual((await repo.getUserById(live.id)).pendingEmail, live.pendingEmail, 'a live change survives');
    // `<=`: the confirm route treats a record as live only while expiresAt > now,
    // so at the instant of expiry it is already dead.
    assert.equal((await repo.getUserById(edge.id)).pendingEmail, null, 'expired at exactly now');
    assert.equal((await repo.getUserById(old.id)).pendingEmail, null, 'long expired');
    assert.equal((await repo.getUserById(broken.id)).pendingEmail, null, 'no expiry at all');
    assert.equal((await repo.getUserById(none.id)).pendingEmail, null);
    assert.equal('pendingEmail' in (await repo.getUserById(legacy.id)), false, 'no key written onto a legacy row');

    // Nothing else on a cleared row moves.
    const after = await repo.getUserById(old.id);
    assert.equal(after.email, old.email);
    assert.deepEqual(after.identities, old.identities);

    // Idempotent: a second sweep over the same instant finds nothing of ours.
    await repo.clearExpiredPendingEmails(now);
    assert.deepEqual((await repo.getUserById(live.id)).pendingEmail, live.pendingEmail);
  });

  test('listStaleUnverifiedUsers lists only explicitly-unverified, non-demo accounts at or before the cutoff', async () => {
    // The caller ERASES what this returns (#1544), so every exclusion is a
    // test: a row this sweep cannot vouch for must be kept, not deleted.
    const cutoff = '2026-09-29T10:00:00.000Z';
    const at = (createdAt, over = {}) => repo.createUser(userFields({ createdAt, ...over }));
    const old = await at('2026-09-01T00:00:00.000Z');
    const edge = await at(cutoff);
    const young = await at('2026-09-29T10:00:00.001Z');
    const verified = await at('2026-09-01T00:00:00.000Z', { emailVerified: true });
    // No flag at all: not something this sweep can vouch for.
    const flagless = await at('2026-09-01T00:00:00.000Z', { emailVerified: undefined });
    const demo = await at('2026-09-01T00:00:00.000Z', { demo: true, demoExpiresAt: '2099-01-01T00:00:00.000Z' });
    const undated = await at('');

    const ids = await repo.listStaleUnverifiedUsers(cutoff);
    assert.ok(Array.isArray(ids));
    assert.ok(ids.includes(old.id), 'a week-old unverified account');
    assert.ok(ids.includes(edge.id), 'created exactly at the cutoff');
    assert.ok(!ids.includes(young.id), 'one millisecond younger than the cutoff');
    assert.ok(!ids.includes(verified.id), 'a verified account');
    assert.ok(!ids.includes(demo.id), 'a demo account belongs to the demo sweep');
    assert.ok(!ids.includes(undated.id), 'a row without createdAt is kept, not read as ancient');
    assert.ok(!ids.includes(flagless.id), 'a row without an explicit false flag');
  });

  test('getUserById returns a snapshot: mutating it does not change the store', async () => {
    const user = await repo.createUser(userFields());
    const snap = await repo.getUserById(user.id);
    snap.emailVerified = true;
    snap.refreshTokens.push({ tokenHash: 'injected' });
    const again = await repo.getUserById(user.id);
    assert.equal(again.emailVerified, false);
    assert.deepEqual(again.refreshTokens, []);
  });

  /* --------------------------------- Inbox ---------------------------------- */
  /*
   * The per-user notification inbox (#207). Global and un-scoped like `users`,
   * but keyed by the RECIPIENT account id and reached from user-facing routes, so
   * every method must scope to that id — the isolation assertions below are the
   * point: user B's items are invisible to A, and A can neither mark nor dismiss
   * one of B's. (Contrast the moderation methods, which deliberately cross.)
   */

  const ALICE = 'user-alice';
  const BOB = 'user-bob';

  test('inbox: add mints the item; list returns the caller\'s items newest-first', async () => {
    const first = await repo.addInboxItem(ALICE, { type: 'round_invitation', payload: { roundName: 'Spieleabend' } });
    assert.match(first.id, /^[0-9a-f]{16}$/);
    assert.equal(first.userId, ALICE);
    assert.equal(first.type, 'round_invitation');
    assert.deepEqual(first.payload, { roundName: 'Spieleabend' });
    assert.equal(first.read, false);
    assert.match(first.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);

    const second = await repo.addInboxItem(ALICE, { type: 'friend_request', payload: { from: 'bob' } });
    assert.deepEqual((await repo.listInbox(ALICE)).map((i) => i.id), [second.id, first.id]); // newest first

    // A missing payload defaults to an empty object, never undefined.
    assert.deepEqual((await repo.addInboxItem(ALICE, { type: 'x' })).payload, {});
  });

  test('inbox: mark-read and dismiss operate on the caller\'s own item', async () => {
    const item = await repo.addInboxItem(ALICE, { type: 'round_invitation', payload: {} });

    const read = await repo.markInboxRead(ALICE, item.id);
    assert.equal(read.read, true);
    assert.equal((await repo.listInbox(ALICE)).find((i) => i.id === item.id).read, true);

    const removed = await repo.dismissInboxItem(ALICE, item.id);
    assert.equal(removed.id, item.id);
    assert.equal((await repo.listInbox(ALICE)).find((i) => i.id === item.id), undefined);

    // Gone now: both operations report not-found (null).
    assert.equal(await repo.markInboxRead(ALICE, item.id), null);
    assert.equal(await repo.dismissInboxItem(ALICE, item.id), null);
  });

  test('inbox: a user can never see, mark or dismiss another user\'s items', async () => {
    const mine = await repo.addInboxItem(ALICE, { type: 'round_invitation', payload: {} });
    await repo.addInboxItem(BOB, { type: 'round_invitation', payload: {} });

    const bobList = await repo.listInbox(BOB);
    assert.equal(bobList.every((i) => i.userId === BOB), true);
    assert.equal(bobList.some((i) => i.id === mine.id), false);

    // Bob cannot touch Alice's item — indistinguishable from not-found...
    assert.equal(await repo.markInboxRead(BOB, mine.id), null);
    assert.equal(await repo.dismissInboxItem(BOB, mine.id), null);
    // ...and Alice's item is untouched by the attempts.
    assert.equal((await repo.listInbox(ALICE)).find((i) => i.id === mine.id).read, false);
  });

  test('inbox: the per-user cap prunes the oldest on write (env MAX_INBOX_ITEMS)', async () => {
    const CAP = 'user-cap';
    const prev = process.env.MAX_INBOX_ITEMS;
    process.env.MAX_INBOX_ITEMS = '3';
    try {
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push((await repo.addInboxItem(CAP, { type: 'x', payload: { i } })).id);
      // Only the newest 3 survive, newest first.
      assert.deepEqual((await repo.listInbox(CAP)).map((i) => i.id), [ids[4], ids[3], ids[2]]);
    } finally {
      if (prev === undefined) delete process.env.MAX_INBOX_ITEMS;
      else process.env.MAX_INBOX_ITEMS = prev;
    }
  });

  /* ------------------------------ Round grants ------------------------------ */
  /*
   * Per-round access grants (#207). Global and un-scoped — a grant is cross-tenant
   * by nature (it points a grantee at another tenant's round), so no tenant
   * argument, mirroring the user/inbox methods. This pins the store; the resolver
   * that turns a grant into access is a later slice.
   */

  test('round grants: unique per (round, user); read by user and by round; delete', async () => {
    const g1 = await repo.createGrant({ roundId: 'round-1', ownerTenantId: 'owner-t', userId: 'user-x' });
    assert.match(g1.id, /^[0-9a-f]{16}$/);
    assert.equal(g1.roundId, 'round-1');
    assert.equal(g1.userId, 'user-x');
    assert.equal(g1.ownerTenantId, 'owner-t');
    assert.equal(g1.memberId, null); // default
    assert.equal(g1.role, 'editor'); // default (#137 — 'member' until then)
    assert.match(g1.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);

    // A second grant for the SAME (round, user) is refused, not duplicated.
    assert.equal(
      await repo.createGrant({ roundId: 'round-1', ownerTenantId: 'owner-t', userId: 'user-x' }),
      'grant_exists',
    );

    // Same user on a DIFFERENT round, and a DIFFERENT user on the same round, are fine.
    const g2 = await repo.createGrant({ roundId: 'round-2', ownerTenantId: 'owner-t', userId: 'user-x', memberId: 'seat-9', role: 'coowner' });
    assert.equal(g2.memberId, 'seat-9');
    assert.equal(g2.role, 'coowner');
    await repo.createGrant({ roundId: 'round-1', ownerTenantId: 'owner-t', userId: 'user-y' });

    // Read by user: user-x holds two (round-1, round-2).
    assert.deepEqual((await repo.listGrantsForUser('user-x')).map((g) => g.roundId).sort(), ['round-1', 'round-2']);
    // Read by round: round-1 has two grantees (user-x, user-y).
    assert.deepEqual((await repo.listGrantsForRound('round-1')).map((g) => g.userId).sort(), ['user-x', 'user-y']);

    // #137: the role is changeable in place, and ONLY the role changes — the
    // grant keeps its id, seat and ownerTenantId, so a promotion cannot silently
    // re-point or re-seat the grant. Changing a role nobody holds is null, the
    // same not-found shape deleteGrant uses.
    const promoted = await repo.updateGrantRole('round-2', 'user-x', 'coowner');
    assert.equal(promoted.role, 'coowner');
    assert.equal(promoted.id, g2.id);
    assert.equal(promoted.memberId, 'seat-9');
    assert.equal(promoted.ownerTenantId, 'owner-t');
    assert.equal(promoted.createdAt, g2.createdAt);
    const demoted = await repo.updateGrantRole('round-2', 'user-x', 'editor');
    assert.equal(demoted.role, 'editor');
    // It persists — a read after the write agrees with what the write returned.
    assert.equal((await repo.listGrantsForUser('user-x')).find((g) => g.roundId === 'round-2').role, 'editor');
    assert.equal(await repo.updateGrantRole('round-2', 'nobody', 'coowner'), null);
    assert.equal(await repo.updateGrantRole('no-such-round', 'user-x', 'coowner'), null);

    // Delete one grant; it disappears from both reads, and re-deleting is null.
    const removed = await repo.deleteGrant('round-1', 'user-x');
    assert.equal(removed.userId, 'user-x');
    assert.deepEqual((await repo.listGrantsForUser('user-x')).map((g) => g.roundId), ['round-2']);
    assert.equal((await repo.listGrantsForRound('round-1')).some((g) => g.userId === 'user-x'), false);
    assert.equal(await repo.deleteGrant('round-1', 'user-x'), null);
  });

  /* --------------------------- Session vote links --------------------------- */
  /*
   * Vote links (#652). Global and un-scoped like grants, and for a sharper reason:
   * the caller is unauthenticated, so resolving the token is what PRODUCES the
   * tenant. Pins the token's shape, the mint's idempotency and both cascades.
   */

  test('session vote links: unguessable token, one per session, resolvable by token', async () => {
    const link = await repo.createSessionVoteLink({ tenantId: 'vl-t', roundId: 'vl-r1', sessionId: 'vl-s1' });
    // 24 random bytes as base64url — 32 chars, no padding, URL-safe alphabet only.
    // Asserted as a SHAPE rather than a length alone: a token that came out of
    // `id()` (16 hex chars) would pass a bare truthiness check while carrying half
    // the entropy this capability rests on.
    assert.match(link.id, /^[A-Za-z0-9_-]{32}$/, `token was ${JSON.stringify(link.id)}`);
    assert.equal(link.tenantId, 'vl-t');
    assert.equal(link.roundId, 'vl-r1');
    assert.equal(link.sessionId, 'vl-s1');
    assert.match(link.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);

    // Two mints for the SAME session return the SAME token: the link already in
    // the group chat must keep working rather than being silently replaced.
    const again = await repo.createSessionVoteLink({ tenantId: 'vl-t', roundId: 'vl-r1', sessionId: 'vl-s1' });
    assert.equal(again.id, link.id);

    // A different session of the same round gets its own, distinct token.
    const other = await repo.createSessionVoteLink({ tenantId: 'vl-t', roundId: 'vl-r1', sessionId: 'vl-s2' });
    assert.notEqual(other.id, link.id);

    // Resolving by token yields the three ids the public route needs, and nothing
    // it does not: there is no listing, by design.
    const found = await repo.findSessionVoteLink(link.id);
    assert.equal(found.tenantId, 'vl-t');
    assert.equal(found.roundId, 'vl-r1');
    assert.equal(found.sessionId, 'vl-s1');
    assert.equal(typeof repo.listSessionVoteLinks, 'undefined', 'a listing would leak capabilities into a screen');

    // An unknown token resolves to null — never a throw, never a near-match.
    assert.equal(await repo.findSessionVoteLink('does-not-exist'), null);
    assert.equal(await repo.findSessionVoteLink(link.id.slice(0, -1)), null);

    // Deleting one link leaves the round's other session alone, and re-deleting
    // reports null rather than pretending to have removed something.
    const removed = await repo.deleteSessionVoteLink('vl-r1', 'vl-s1');
    assert.equal(removed.id, link.id);
    assert.equal(await repo.findSessionVoteLink(link.id), null);
    assert.equal((await repo.findSessionVoteLink(other.id)).sessionId, 'vl-s2');
    assert.equal(await repo.deleteSessionVoteLink('vl-r1', 'vl-s1'), null);
  });

  test('the vote-link TTL sweep drops only rows older than the cutoff', async () => {
    const t = `vlx-${Math.random().toString(16).slice(2)}`;
    const fresh = await repo.createSessionVoteLink({ tenantId: t, roundId: `${t}-r`, sessionId: 'x-new' });

    // Everything minted before "now" is expired under a cutoff of now — including
    // the row above — so the cutoff has to be a moment the fixtures straddle.
    // Sweeping with a cutoff in the distant PAST must therefore delete nothing.
    assert.equal(await repo.deleteExpiredSessionVoteLinks('2000-01-01T00:00:00.000Z'), 0);
    assert.ok(await repo.findSessionVoteLink(fresh.id), 'a fresh link survives a past cutoff');

    // …and a cutoff in the future sweeps it. Asserted on the ROW rather than only
    // on the count: a count is satisfied by deleting somebody else's row, and this
    // suite shares a dataset across tests.
    const removed = await repo.deleteExpiredSessionVoteLinks('2999-01-01T00:00:00.000Z');
    assert.ok(removed >= 1);
    assert.equal(await repo.findSessionVoteLink(fresh.id), null, 'an aged link is swept');

    // Idempotent: a second sweep over the same window finds nothing left of ours.
    await repo.deleteExpiredSessionVoteLinks('2999-01-01T00:00:00.000Z');
    assert.equal(await repo.findSessionVoteLink(fresh.id), null);
  });

  test('joinRound (#1604): claim, seat and grant land together — and a refusal writes nothing', async () => {
    const t = `jr-${uniq()}`;
    const round = await repo.createRound(t, { name: 'Joinbar', members: ['Ann', 'Bo', 'Cy'] });
    const [ann, bo, cy] = round.members;
    const u = (k) => `jr-user-${k}-${uniq()}`;
    const grantOf = async (uid) => (await repo.listGrantsForUser(uid)).find((g) => g.roundId === round.id);
    const membersNow = async () => (await repo.getRoundMeta(t, round.id)).members;

    // A seat link: the link is consumed, the seat taken, the grant written.
    const link = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: ann.id });
    const u1 = u(1);
    const ok = await repo.joinRound(t, round.id, { userId: u1, memberId: ann.id, memberName: 'x', role: 'editor', claim: { link: link.id } });
    assert.equal(ok.memberId, ann.id);
    assert.equal((await grantOf(u1)).memberId, ann.id);
    assert.equal((await membersNow()).find((m) => m.id === ann.id).userId, u1);
    assert.equal(await repo.findRoundInviteLink(link.id), null, 'the link is consumed');

    // An invitation into a fresh seat: accepted, seat created, grant with the role.
    const u2 = u(2);
    const inv = await repo.createInvitation({ roundId: round.id, ownerTenantId: t, inviterUserId: 'owner', inviteeUserId: u2, memberId: null, role: 'coowner' });
    const fresh = await repo.joinRound(t, round.id, { userId: u2, memberName: 'Dee', role: 'coowner', claim: { invitation: inv.id } });
    assert.equal((await membersNow()).find((m) => m.id === fresh.memberId).name, 'Dee');
    assert.equal((await grantOf(u2)).role, 'coowner');
    assert.equal((await repo.getInvitation(inv.id)).status, 'accepted');

    // Refusals, each leaving everything exactly as it was.
    const seats = async () => (await membersNow()).map((m) => ({ id: m.id, name: m.name, userId: m.userId || null }));
    const before = await seats();
    const u3 = u(3);
    const inv3 = await repo.createInvitation({ roundId: round.id, ownerTenantId: t, inviterUserId: 'owner', inviteeUserId: u3, memberId: bo.id, role: 'editor' });
    const link3 = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: bo.id });
    // The seat is taken in between (here: by u1's own seat, the one already claimed).
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberId: ann.id, memberName: 'x', claim: { invitation: inv3.id } }), 'seat_unavailable');
    assert.equal((await repo.getInvitation(inv3.id)).status, 'pending', 'the claim rolled back with the refusal');
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberId: 'gone', memberName: 'x', claim: { link: link3.id } }), 'seat_unavailable');
    assert.ok(await repo.findRoundInviteLink(link3.id), 'the link survives a refused join');
    await repo.retireMember(t, round.id, cy.id, true);
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberId: cy.id, memberName: 'x' }), 'seat_unavailable', 'a retired seat');
    assert.equal(await repo.joinRound(t, round.id, { userId: u1, memberName: 'again' }), 'already_member');
    // An account linked to a seat by the owner, with NO grant: only the seat
    // check can see it (the grant index cannot), so it is pinned on its own.
    const linkedOnly = u('linked');
    await repo.updateMember(t, round.id, bo.id, { userId: linkedOnly });
    assert.equal(await repo.joinRound(t, round.id, { userId: linkedOnly, memberName: 'twice' }), 'already_member');
    await repo.updateMember(t, round.id, bo.id, { userId: null });
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberName: 'x', claim: { link: 'no-such-link' } }), 'claim_lost');
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberName: 'x', claim: { invitation: inv.id } }), 'claim_lost', 'no longer pending');
    const count = (await membersNow()).length;
    assert.equal(await repo.joinRound(t, round.id, { userId: u3, memberName: 'x', memberLimit: count }), 'quota_members');
    assert.equal(await repo.joinRound(`${t}-other`, round.id, { userId: u3, memberName: 'x' }), 'round_gone', 'another tenant cannot reach the round');
    assert.deepEqual(await seats(), before, 'no refusal added, claimed or changed a seat');
    assert.equal(await grantOf(u3), undefined, 'and no refusal wrote a grant');

    // A grant WITHOUT a seat, joining a full round: both backends say
    // already_member — the state, not the quota, is the answer.
    const grantOnly = u('grant-only');
    await repo.createGrant({ roundId: round.id, ownerTenantId: t, userId: grantOnly, memberId: null, role: 'editor' });
    assert.equal(await repo.joinRound(t, round.id, { userId: grantOnly, memberName: 'x', memberLimit: 0 }), 'already_member');

    // A fresh-seat link is checked, not consumed; a gone one refuses the join.
    const freshLink = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: null });
    const u4 = u(4);
    assert.ok((await repo.joinRound(t, round.id, { userId: u4, memberName: 'Ed', claim: { link: freshLink.id, consume: false } })).memberId);
    assert.ok(await repo.findRoundInviteLink(freshLink.id), 'a reusable link survives a join');
    await repo.deleteRoundInviteLink(freshLink.id);
    assert.equal(await repo.joinRound(t, round.id, { userId: u(5), memberName: 'x', claim: { link: freshLink.id, consume: false } }), 'claim_lost',
      'a fresh link revoked before the write refuses the join');

    // claimMemberSeat: the conditional claim an owner's self-claim goes through.
    const free = (await membersNow()).find((m) => !m.userId && !m.retired);
    const owner = u('owner');
    assert.equal((await repo.claimMemberSeat(t, round.id, free.id, owner)).userId, owner);
    assert.equal((await repo.claimMemberSeat(t, round.id, free.id, owner)).userId, owner, 'their own seat again is fine');
    assert.equal(await repo.claimMemberSeat(t, round.id, ann.id, owner), 'seat_taken', 'never overwrites another account');
    assert.equal((await membersNow()).find((m) => m.id === ann.id).userId, u1);
    assert.equal(await repo.claimMemberSeat(t, round.id, 'nope', owner), null);
    await repo.updateMember(t, round.id, free.id, { userId: null });

    // Two accounts racing for one seat link: exactly one gets it.
    const race = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: bo.id });
    const [ra, rb] = [u('ra'), u('rb')];
    const results = await Promise.all([ra, rb].map((uid) =>
      repo.joinRound(t, round.id, { userId: uid, memberId: bo.id, memberName: 'x', claim: { link: race.id } })));
    assert.equal(results.filter((r) => r && r.memberId === bo.id).length, 1, `one winner: ${JSON.stringify(results)}`);
    assert.equal([await grantOf(ra), await grantOf(rb)].filter(Boolean).length, 1);

    // Five accounts racing for the LAST fresh seat under the quota: exactly one
    // gets it. The count and the insert share the round's lock — without it,
    // several read the same count and all insert.
    const limit = (await membersNow()).length + 1;
    const racers = [1, 2, 3, 4, 5].map((k) => u(`q${k}`));
    const outcomes = await Promise.all(racers.map((uid) =>
      repo.joinRound(t, round.id, { userId: uid, memberName: 'racer', memberLimit: limit })));
    assert.equal(outcomes.filter((r) => r && r.memberId).length, 1, `one seat under the quota: ${JSON.stringify(outcomes)}`);
    assert.equal((await membersNow()).length, limit);
  });

  test('weekly quiz (#743): one round per week, announced once, one final answer per question, purged by week', async () => {
    const tag = uniq();
    // Week keys far from any real week, so other cases' rounds never collide.
    const wk = (n) => `19${String(10 + (parseInt(tag.slice(1, 3), 16) % 80)).padStart(2, '0')}-W${String(n).padStart(2, '0')}`;
    const round = { week: wk(10), generatedAt: '2026-10-09T00:00:00.000Z', dumpDate: '2026-10-01', questions: [{ type: 'year', answer: 1 }], sample: null };
    const created = await repo.createQuizRound(round);
    assert.equal(created.week, wk(10));
    assert.equal(created.announcedAt, null);
    assert.equal(await repo.createQuizRound({ ...round, questions: [] }), 'exists');
    assert.deepEqual((await repo.getQuizRound(wk(10))).questions, round.questions, 'the first round stands');
    assert.equal(await repo.getQuizRound(wk(11)), null);
    await repo.createQuizRound({ ...round, week: wk(9) });
    assert.deepEqual((await repo.listQuizRounds(1000)).filter((r) => r.week.startsWith(wk(1).slice(0, 4))).map((r) => r.week), [wk(10), wk(9)], 'newest first');

    // Announced exactly once.
    assert.equal(await repo.claimQuizAnnouncement(wk(10), '2026-10-09T01:00:00.000Z'), true);
    assert.equal(await repo.claimQuizAnnouncement(wk(10), '2026-10-09T01:00:01.000Z'), false);
    assert.equal(await repo.claimQuizAnnouncement(wk(11), '2026-10-09T01:00:00.000Z'), false, 'no round, nothing to claim');

    // Answers: created on the first, each question final.
    const uid = `qz-${tag}`;
    const other = `qz-other-${tag}`;
    const first = await repo.recordQuizAnswer(uid, wk(10), 1, 3, { choice: 2, correct: true });
    assert.equal(first.userId, uid);
    assert.equal(first.week, wk(10));
    assert.equal(first.score, 1);
    assert.equal(first.answers.length, 3);
    assert.equal(first.answers[0], null, 'an unanswered slot stays null, not absent');
    assert.equal(await repo.recordQuizAnswer(uid, wk(10), 1, 3, { choice: 0, correct: false }), 'answered');
    const second = await repo.recordQuizAnswer(uid, wk(10), 0, 3, { choice: 0, correct: false });
    assert.equal(second.score, 1);
    assert.deepEqual(second.answers.map((a) => a && a.choice), [0, 2, null]);
    assert.equal((await repo.getQuizSubmission(uid, wk(10))).id, first.id, 'one submission per account and week');
    assert.equal(await repo.getQuizSubmission(other, wk(10)), null);
    // Racing answers to ONE question of an EXISTING submission: exactly one is
    // recorded. The submission must exist first — a first answer is already
    // serialised by the insert's unique index, so racing that would stay green
    // with the row lock deleted (measured on Postgres).
    await repo.recordQuizAnswer(other, wk(10), 0, 3, { choice: 0, correct: false });
    const raced = await Promise.all([0, 1, 2].map((c) => repo.recordQuizAnswer(other, wk(10), 2, 3, { choice: c, correct: c === 1 })));
    assert.equal(raced.filter((r) => r === 'answered').length, 2, 'a raced question took more than one answer');
    await repo.recordQuizAnswer(other, wk(9), 0, 3, { choice: 0, correct: true });

    assert.deepEqual((await repo.listQuizSubmissions(wk(10), [uid, other, 'nobody'])).map((x) => x.userId).sort(), [other, uid].sort());
    assert.deepEqual(await repo.listQuizSubmissions(wk(10), []), []);
    const players = await repo.listQuizPlayers(wk(10));
    assert.ok(players.includes(other), 'played an earlier week');
    assert.ok(!players.includes(uid), 'played only the current week');

    // The round item replaces the account's previous one and leaves the rest —
    // and is refused for an account that does not exist (erased since the
    // fan-out read its list).
    assert.equal(await repo.putQuizRoundItem(`qz-gone-${tag}`, { week: wk(10), questions: 5 }), null);
    const owner = (await repo.createUser({ email: `${uid}@example.test`, username: uid, tenantId: uid })).id;
    await repo.addInboxItem(owner, { type: 'friend_request', payload: {} });
    await repo.putQuizRoundItem(owner, { week: wk(9), questions: 5 });
    await repo.putQuizRoundItem(owner, { week: wk(10), questions: 5 });
    const inbox = await repo.listInbox(owner);
    assert.deepEqual(inbox.filter((it) => it.type === 'quiz_round').map((it) => it.payload.week), [wk(10)]);
    assert.equal(inbox.filter((it) => it.type === 'friend_request').length, 1);
    assert.equal(inbox.find((it) => it.type === 'quiz_round').read, false);

    // The anonymous read for the statistics: answers only, no account ids.
    const weekAnswers = await repo.listQuizWeekAnswers(wk(10));
    assert.equal(weekAnswers.length, 2);
    assert.ok(weekAnswers.every((a) => Array.isArray(a) && a.length === 3));
    assert.ok(!JSON.stringify(weekAnswers).includes(uid), 'the anonymous read carries an account id');
    // A closed week's totals are written once and kept.
    assert.equal(await repo.setQuizRoundStats(wk(10), { players: 2, scoreSum: 1, questions: [] }), true);
    assert.equal(await repo.setQuizRoundStats(wk(10), { players: 9, scoreSum: 9, questions: [] }), false);
    assert.equal((await repo.getQuizRound(wk(10))).stats.players, 2);
    assert.equal(await repo.setQuizRoundStats(wk(11), { players: 1 }), false, 'no round, no totals');

    // Purge, two horizons: answers before one week, rounds before another.
    const kept = await repo.purgeQuizBefore({ roundsBefore: wk(1), submissionsBefore: wk(10) });
    assert.equal(kept.rounds, 0, 'a round older than the answers horizon but inside its own stays');
    assert.ok(await repo.getQuizRound(wk(9)));
    assert.equal(await repo.getQuizSubmission(other, wk(9)), null);
    const removed = await repo.purgeQuizBefore({ roundsBefore: wk(10), submissionsBefore: wk(10) });
    assert.ok(removed.rounds >= 1);
    assert.equal(await repo.getQuizRound(wk(9)), null);
    assert.ok(await repo.getQuizRound(wk(10)));
    assert.equal(await repo.getQuizSubmission(other, wk(9)), null);
    assert.ok(await repo.getQuizSubmission(other, wk(10)));
    await repo.purgeQuizBefore({ roundsBefore: wk(99), submissionsBefore: wk(99) });
  });

  test('price watches (#680): one per account and game, owner-scoped, claimed once, recorded with one inbox item', async () => {
    const tag = uniq();
    const uid = `pw-${tag}`;
    const other = `pw-other-${tag}`;
    const fields = (externalId) => ({ externalId, title: `Spiel ${externalId}`, thresholdCents: 3000, destination: 'DE', currency: 'EUR', editionLang: 'DE' });
    const a = await repo.createPriceWatch(uid, fields(String(parseInt(tag.slice(1, 9), 16))));
    assert.equal(a.userId, uid);
    assert.equal(a.armed, true);
    assert.equal(a.lastCheckedAt, null);
    assert.equal(await repo.createPriceWatch(uid, fields(a.externalId)), 'exists');
    const theirs = await repo.createPriceWatch(other, fields(a.externalId));
    assert.notEqual(theirs, 'exists', 'another account may watch the same game');

    assert.deepEqual((await repo.listPriceWatches(uid)).map((w) => w.id), [a.id]);
    assert.equal(await repo.getPriceWatch(other, a.id), null, 'scoped to the owner');
    assert.equal(await repo.updatePriceWatch(other, a.id, { thresholdCents: 1 }), null);
    assert.equal((await repo.updatePriceWatch(uid, a.id, { thresholdCents: 2500 })).thresholdCents, 2500);

    // Due, then claimed exactly once.
    const due = await repo.listDuePriceWatches('2999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 10000);
    assert.ok(due.some((w) => w.id === a.id));
    const at = new Date().toISOString();
    assert.equal(await repo.claimPriceWatch(a.id, null, at), true);
    assert.equal(await repo.claimPriceWatch(a.id, null, at), false, 'the second claimer saw a stale attempt');
    const notDue = await repo.listDuePriceWatches('2999-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', 10000);
    assert.ok(!notDue.some((w) => w.id === a.id), 'an attempt pauses the watch');

    // Recording: state + one inbox item, replacing this watch's previous one and
    // leaving every other item alone.
    await repo.addInboxItem(uid, { type: 'friend_request', payload: { x: 1 } });
    await repo.recordPriceWatchCheck(a.id, { lastCheckedAt: at, armed: false }, { watchId: a.id, amountCents: 2400 });
    await repo.recordPriceWatchCheck(a.id, { lastCheckedAt: at }, { watchId: a.id, amountCents: 2300 });
    const inbox = await repo.listInbox(uid);
    const priceDrops = inbox.filter((it) => it.type === 'price_drop');
    assert.equal(priceDrops.length, 1);
    assert.equal(priceDrops[0].payload.amountCents, 2300);
    assert.ok(inbox.some((it) => it.type === 'friend_request'));
    assert.equal((await repo.getPriceWatch(uid, a.id)).armed, false);
    assert.equal((await repo.recordPriceWatchCheck(a.id, {}, null)).id, a.id, 'no item without a payload');
    assert.equal((await repo.listInbox(uid)).filter((it) => it.type === 'price_drop').length, 1);

    // A record decided against a threshold that has since changed is dropped.
    await repo.updatePriceWatch(uid, a.id, { thresholdCents: 2000, armed: true });
    assert.equal(await repo.recordPriceWatchCheck(a.id, { armed: false }, null, 2500), null);
    assert.equal((await repo.getPriceWatch(uid, a.id)).armed, true, 'the edit stands');

    // Ending the watch takes its price message with it, and nothing else.
    assert.equal((await repo.deletePriceWatch(uid, a.id)).id, a.id);
    assert.equal(await repo.deletePriceWatch(uid, a.id), null);
    const after = await repo.listInbox(uid);
    assert.equal(after.filter((it) => it.type === 'price_drop').length, 0);
    assert.ok(after.some((it) => it.type === 'friend_request'));
  });

  test('round invite links (#1515): one per slot, replaced on re-mint, consumed once, swept by age', async () => {
    const t = `ril-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(t, { name: 'Invited', members: ['Ann', 'Bo'] });
    const [ann] = round.members;

    const first = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: null });
    assert.ok(/^[A-Za-z0-9_-]{32,}$/.test(first.id), `an unguessable base64url token (got ${first.id})`);
    assert.equal(first.memberId, null);
    assert.equal(first.ownerTenantId, t);
    const seat = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: ann.id });
    assert.equal(seat.memberId, ann.id);

    // Re-minting the fresh slot REPLACES its link; the seat slot is untouched.
    const second = await repo.createRoundInviteLink({ roundId: round.id, ownerTenantId: t, memberId: null });
    assert.notEqual(second.id, first.id);
    assert.equal(await repo.findRoundInviteLink(first.id), null, 'the replaced token no longer resolves');
    const listed = await repo.listRoundInviteLinks(round.id);
    assert.deepEqual(listed.map((l) => l.id).sort(), [second.id, seat.id].sort());
    assert.equal((await repo.findRoundInviteLink(seat.id)).roundId, round.id);
    assert.equal(await repo.findRoundInviteLink(seat.id.slice(0, -1)), null, 'a truncated token resolves nothing');

    // Consumed exactly once — the join route's claim relies on it.
    assert.equal((await repo.deleteRoundInviteLink(seat.id)).id, seat.id);
    assert.equal(await repo.deleteRoundInviteLink(seat.id), null);

    // The sweep: a past cutoff spares the live row, a future one takes it.
    assert.equal(await repo.deleteExpiredRoundInviteLinks('2000-01-01T00:00:00.000Z'), 0);
    assert.ok(await repo.findRoundInviteLink(second.id));
    assert.ok((await repo.deleteExpiredRoundInviteLinks('2999-01-01T00:00:00.000Z')) >= 1);
    assert.equal(await repo.findRoundInviteLink(second.id), null);
  });

  test('deleting a round takes its invite links with it, and only its own', async () => {
    const t = `rid-${Math.random().toString(16).slice(2)}`;
    const doomedRound = await repo.createRound(t, { name: 'Gone', members: ['Ann'] });
    const kept = await repo.createRound(t, { name: 'Kept', members: ['Bo'] });
    const doomed = await repo.createRoundInviteLink({ roundId: doomedRound.id, ownerTenantId: t, memberId: null });
    const survivor = await repo.createRoundInviteLink({ roundId: kept.id, ownerTenantId: t, memberId: null });
    assert.ok(await repo.deleteRound(t, doomedRound.id));
    assert.equal(await repo.findRoundInviteLink(doomed.id), null);
    assert.ok(await repo.findRoundInviteLink(survivor.id), 'another round\'s link survives');
  });

  test('deleting a round takes its vote links with it, and only its own', async () => {
    const tenant = `vld-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Linked', members: ['Ann'] });
    const keeper = await repo.createRound(tenant, { name: 'Kept', members: ['Bo'] });
    const doomed = await repo.createSessionVoteLink({ tenantId: tenant, roundId: round.id, sessionId: 'sv-1' });
    const survivor = await repo.createSessionVoteLink({ tenantId: tenant, roundId: keeper.id, sessionId: 'sv-2' });

    assert.ok(await repo.deleteRound(tenant, round.id));
    assert.equal(await repo.findSessionVoteLink(doomed.id), null, 'the deleted round\'s link must not outlive it');
    assert.ok(await repo.findSessionVoteLink(survivor.id), 'a sibling round\'s link is untouched');

    // A wrong-tenant delete removes nothing at all — including the links, which
    // are keyed by round id alone and would otherwise be reachable across tenants.
    assert.equal(await repo.deleteRound(`${tenant}-x`, keeper.id), null);
    assert.ok(await repo.findSessionVoteLink(survivor.id));
  });

  /* ---------------------------- Last known prices ---------------------------- */
  /*
   * The price fallback store (#688). Global, un-scoped, keyed by the price
   * source's own cache key. Upsert-by-key, read-by-key, sweep-by-age.
   */

  test('last prices: writing the same key twice overwrites rather than accumulating', async () => {
    const key = `bgp:info:DE:EUR:DE:lp-${Math.random().toString(16).slice(2)}`;
    const first = { available: true, source: 'boardgameprices', amount: 49.89, currency: 'EUR', fetchedAt: '2026-08-01T10:00:00.000Z' };
    await repo.putLastPrice(key, first);
    assert.deepEqual((await repo.getLastPrice(key)).price, first);
    assert.equal((await repo.getLastPrice(key)).fetchedAt, first.fetchedAt);

    // One row per lookup, always the newest: this store holds the LAST price, not
    // a history (#688 scopes history out), so a second write must replace.
    const second = { ...first, amount: 44.5, fetchedAt: '2026-08-02T10:00:00.000Z' };
    await repo.putLastPrice(key, second);
    const row = await repo.getLastPrice(key);
    assert.equal(row.price.amount, 44.5);
    assert.equal(row.fetchedAt, '2026-08-02T10:00:00.000Z');

    // An unknown key is null, never a throw and never a near-match: the key
    // encodes the market and the edition, so a neighbouring key is a DIFFERENT
    // box at a different price and must not answer for this one.
    assert.equal(await repo.getLastPrice(`${key}-nope`), null);
    assert.equal(await repo.getLastPrice(key.replace(':DE:EUR:', ':GB:GBP:')), null);
  });

  test('last prices: a nested payload survives the round trip intact', async () => {
    // The payload is the whole served answer, including the nested `edition`
    // object. In Postgres it goes through jsonb, so a shape that stringifies
    // wrongly would surface here rather than in production.
    const key = `bgp:info:DE:EUR:DE:lpn-${Math.random().toString(16).slice(2)}`;
    const price = {
      available: true, source: 'boardgameprices', currency: 'EUR', amount: 49.89,
      product: 44.99, shipping: 4.9, shippingKnown: true, country: 'DE', destination: 'DE',
      offerCount: 8, inStockCount: 5, edition: { title: 'Arche Nova', lang: 'DE' },
      url: 'https://brettspielpreise.de/item/show/1/arche-nova',
      fetchedAt: '2026-08-03T10:00:00.000Z',
    };
    await repo.putLastPrice(key, price);
    assert.deepEqual((await repo.getLastPrice(key)).price, price);
  });

  test('the last-price sweep drops only rows older than the cutoff', async () => {
    const key = `bgp:info:DE:EUR:DE:lps-${Math.random().toString(16).slice(2)}`;
    await repo.putLastPrice(key, { available: true, amount: 1, fetchedAt: '2026-08-01T10:00:00.000Z' });

    // A cutoff BEFORE the row's own timestamp must leave it alone. Asserted on the
    // row, not the count: this suite shares a dataset, so "deleted 0" could be
    // true while somebody else's row went.
    assert.equal(await repo.deleteExpiredLastPrices('2000-01-01T00:00:00.000Z'), 0);
    assert.ok(await repo.getLastPrice(key), 'a row newer than the cutoff survives');

    const removed = await repo.deleteExpiredLastPrices('2999-01-01T00:00:00.000Z');
    assert.ok(removed >= 1);
    assert.equal(await repo.getLastPrice(key), null, 'an aged row is swept');

    // Idempotent, so overlapping ticks from two replicas do the work once.
    await repo.deleteExpiredLastPrices('2999-01-01T00:00:00.000Z');
    assert.equal(await repo.getLastPrice(key), null);
  });

  test('a row whose age cannot be judged is swept, on BOTH backends', async () => {
    // A row with no `fetchedAt` can never be shown (the fallback refuses it) and
    // must not be able to outlive every sweep either. The two backends reach that
    // from opposite directions and only agree because Postgres carries an
    // explicit NULL arm: `data->>'fetchedAt' < ?` answers NULL rather than true,
    // so without it the row would survive there forever while JSON deleted it —
    // a divergence exactly where the row is unreachable (the `demoIpHash` shape,
    // .claude/rules/per-ip-live-caps.md §2).
    const broken = `bgp:info:DE:EUR:DE:lpb-${Math.random().toString(16).slice(2)}`;
    const good = `bgp:info:DE:EUR:DE:lpg-${Math.random().toString(16).slice(2)}`;
    await repo.putLastPrice(broken, { available: true, amount: 1 });
    await repo.putLastPrice(good, { available: true, amount: 1, fetchedAt: '2026-08-01T10:00:00.000Z' });

    // A cutoff in the distant PAST: nothing is old enough to expire on age, so
    // the only row that may go is the one whose age is unknowable.
    await repo.deleteExpiredLastPrices('2000-01-01T00:00:00.000Z');
    assert.equal(await repo.getLastPrice(broken), null, 'an unjudgeable row is swept, not kept');
    assert.ok(await repo.getLastPrice(good), 'and a well-formed row is untouched by it');
  });

  /* ------------------------------ Invitations ------------------------------- */
  /*
   * Round-sharing invitations (#207). Global and un-scoped like grants. The
   * inviter's seat decision (memberId, or null for a fresh member) round-trips,
   * and resolve is a one-way pending→accepted/declined that cannot fire twice.
   */

  test('invitations: create round-trips the seat decision; resolve is pending-once', async () => {
    const inv = await repo.createInvitation({
      roundId: 'round-9', ownerTenantId: 'owner-t', inviterUserId: 'inviter-1',
      inviteeUserId: 'invitee-1', memberId: 'seat-3',
    });
    assert.match(inv.id, /^[0-9a-f]{16}$/);
    assert.equal(inv.roundId, 'round-9');
    assert.equal(inv.ownerTenantId, 'owner-t');
    assert.equal(inv.inviterUserId, 'inviter-1');
    assert.equal(inv.inviteeUserId, 'invitee-1');
    assert.equal(inv.memberId, 'seat-3'); // the inviter's take-over choice
    assert.equal(inv.status, 'pending');
    assert.equal(inv.resolvedAt, null);
    assert.match(inv.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    assert.deepEqual(await repo.getInvitation(inv.id), inv);

    // A fresh-member invite carries memberId: null (default).
    const fresh = await repo.createInvitation({
      roundId: 'round-9', ownerTenantId: 'owner-t', inviterUserId: 'inviter-1', inviteeUserId: 'invitee-2',
    });
    assert.equal(fresh.memberId, null);

    // Both are visible on the round.
    assert.deepEqual((await repo.listInvitationsForRound('round-9')).map((i) => i.inviteeUserId).sort(), ['invitee-1', 'invitee-2']);

    // Resolve once (accept), then a second resolve is refused (null) — no double-accept.
    const accepted = await repo.resolveInvitation(inv.id, 'accepted');
    assert.equal(accepted.status, 'accepted');
    assert.match(accepted.resolvedAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    assert.equal(await repo.resolveInvitation(inv.id, 'declined'), null); // already resolved
    assert.equal((await repo.getInvitation(inv.id)).status, 'accepted'); // unchanged

    // Decline the other; unknown id is null.
    assert.equal((await repo.resolveInvitation(fresh.id, 'declined')).status, 'declined');
    assert.equal(await repo.resolveInvitation('nope', 'accepted'), null);
  });

  /* ------------------------------ Friendships ------------------------------- */
  /*
   * Friendships (#325). Global and un-scoped, one row per unordered account pair.
   * A request pends until the addressee accepts; declining/cancelling/unfriending
   * all delete the row via deleteFriendshipById, gated on the caller being a party.
   */

  test('friendships: one row per unordered pair; markers report the conflict', async () => {
    const f = await repo.createFriendRequest({ requesterUserId: 'fr-a', addresseeUserId: 'fr-b' });
    assert.match(f.id, /^[0-9a-f]{16}$/);
    assert.equal(f.requesterUserId, 'fr-a');
    assert.equal(f.addresseeUserId, 'fr-b');
    assert.equal(f.status, 'pending');
    assert.equal(f.acceptedAt, null);
    assert.match(f.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);

    // A second request for the SAME pair is refused, in EITHER direction.
    assert.equal(await repo.createFriendRequest({ requesterUserId: 'fr-a', addresseeUserId: 'fr-b' }), 'request_pending');
    assert.equal(await repo.createFriendRequest({ requesterUserId: 'fr-b', addresseeUserId: 'fr-a' }), 'request_pending');

    // Both parties see it via listFriendships; a stranger does not.
    assert.equal((await repo.listFriendships('fr-a')).some((x) => x.id === f.id), true);
    assert.equal((await repo.listFriendships('fr-b')).some((x) => x.id === f.id), true);
    assert.equal((await repo.listFriendships('fr-c')).some((x) => x.id === f.id), false);
  });

  test('friendships: only the addressee can accept a pending request, once', async () => {
    const f = await repo.createFriendRequest({ requesterUserId: 'ac-a', addresseeUserId: 'ac-b' });

    // The requester cannot accept their own request; a stranger cannot either.
    assert.equal(await repo.acceptFriendRequest(f.id, 'ac-a'), null);
    assert.equal(await repo.acceptFriendRequest(f.id, 'ac-c'), null);

    const accepted = await repo.acceptFriendRequest(f.id, 'ac-b');
    assert.equal(accepted.status, 'accepted');
    assert.match(accepted.acceptedAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    // A once-accepted request is no longer pending, so a second accept is null.
    assert.equal(await repo.acceptFriendRequest(f.id, 'ac-b'), null);

    // A fresh request between an accepted pair is refused with 'already_friends'.
    assert.equal(await repo.createFriendRequest({ requesterUserId: 'ac-b', addresseeUserId: 'ac-a' }), 'already_friends');
  });

  test('friendships: deleteFriendshipById needs the caller to be a party; frees the pair', async () => {
    const f = await repo.createFriendRequest({ requesterUserId: 'del-a', addresseeUserId: 'del-b' });

    // A non-party cannot delete it (indistinguishable from not-found).
    assert.equal(await repo.deleteFriendshipById(f.id, 'del-c'), null);
    // Either party can — here the requester cancels the outgoing request.
    const removed = await repo.deleteFriendshipById(f.id, 'del-a');
    assert.equal(removed.id, f.id);
    assert.deepEqual(await repo.listFriendships('del-a'), []);
    assert.deepEqual(await repo.listFriendships('del-b'), []);
    // Re-deleting is null, and the pair is free to be re-requested.
    assert.equal(await repo.deleteFriendshipById(f.id, 'del-a'), null);
    assert.match((await repo.createFriendRequest({ requesterUserId: 'del-b', addresseeUserId: 'del-a' })).id, /^[0-9a-f]{16}$/);
  });

  /* --------------------------- Freundeskreis feed ---------------------------- */
  /*
   * Feed events (#325). The allowlist is the point: addFeedEvent must store ONLY
   * type/title/coverUrl/at and DROP everything else, so a member name, score or
   * round name passed by a call site can never reach a friend's feed.
   */

  test('feed: addFeedEvent stores only the allowlisted fields and drops the rest', async () => {
    const ev = await repo.addFeedEvent('feed-u', {
      type: 'game_added',
      title: 'Azul',
      coverUrl: 'https://example.test/azul.jpg',
      // Everything below MUST be dropped — it never belongs in a friend's feed.
      memberName: 'Anna', score: 5, roundName: 'Familienrunde', votes: { x: 1 }, uid: 'someone-else',
    });
    assert.match(ev.id, /^[0-9a-f]{16}$/);
    assert.equal(ev.uid, 'feed-u');
    assert.equal(ev.type, 'game_added');
    assert.equal(ev.title, 'Azul');
    assert.equal(ev.coverUrl, 'https://example.test/azul.jpg');
    assert.match(ev.at, /^\d{4}-\d\d-\d\dT.*Z$/);
    // The stored row carries no leaked field, whatever the call site passed.
    assert.deepEqual(Object.keys(ev).sort(), ['at', 'coverUrl', 'id', 'title', 'type', 'uid']);
    const stored = (await repo.listFeedEvents(['feed-u']))[0];
    assert.deepEqual(Object.keys(stored).sort(), ['at', 'coverUrl', 'id', 'title', 'type', 'uid']);

    // An unknown type is dropped (null), never a new untyped stream. coverUrl is optional.
    assert.equal(await repo.addFeedEvent('feed-u', { type: 'made_up', title: 'X' }), null);
    assert.equal((await repo.addFeedEvent('feed-u', { type: 'session_played', title: 'Catan' })).coverUrl, null);
  });

  /* The allowlist's one widening (#1079): a games_imported row keeps an integer
     `count`, so an import can say "and 22 more games" instead of naming one game
     out of the batch. Both backends store the row as a single JSON blob, so the
     key must be ABSENT — not 0, not null — on the other two types, or the two
     backends' jsonb shapes drift apart by type and by age
     (.claude/rules/postgres-backend.md). */
  test('feed: only games_imported keeps a count, and only an integer one', async () => {
    const ev = await repo.addFeedEvent('feed-c', {
      type: 'games_imported', title: 'Catan', coverUrl: null, count: 23,
      roundName: 'Familienrunde', // still dropped — the widening is one field, not a door
    });
    assert.equal(ev.count, 23);
    assert.deepEqual(Object.keys(ev).sort(), ['at', 'count', 'coverUrl', 'id', 'title', 'type', 'uid']);
    const stored = (await repo.listFeedEvents(['feed-c']))[0];
    assert.equal(stored.count, 23, 'the count did not survive the round trip');

    // Typed at the store, never trusted from the caller.
    for (const bad of [-1, 1.5, '3', null]) {
      const row = await repo.addFeedEvent('feed-c', { type: 'games_imported', title: 'X', count: bad });
      assert.equal(row.count, undefined, `count ${String(bad)} was stored`);
      assert.ok(!Object.prototype.hasOwnProperty.call(row, 'count'), 'a rejected count still left its key');
    }

    // And the two older types carry no count KEY at all, even when one is passed.
    for (const type of ['game_added', 'session_played']) {
      const row = await repo.addFeedEvent('feed-c', { type, title: 'X', count: 7 });
      assert.ok(!Object.prototype.hasOwnProperty.call(row, 'count'), `${type} grew a count key`);
      const back = (await repo.listFeedEvents(['feed-c']))[0];
      assert.ok(!Object.prototype.hasOwnProperty.call(back, 'count'), `${type} persisted a count key`);
    }
  });

  /* The allowlist's second widening (#1389): an account-tier Abzeichen is its
     catalogue KEY (in `title`) and its TIER, and nothing else — no cover, no
     round, no person. Validated at the store against the catalogue, so a call
     site cannot put free text into a friend's feed through `title`. */
  test('feed: a badge_earned row is key + tier only, and only a real account tier', async () => {
    const ev = await repo.addFeedEvent('feed-b', {
      type: 'badge_earned', title: 'accountSessions', tier: 100,
      coverUrl: 'https://example.test/x.jpg', roundId: 'r1', roundName: 'Familienrunde', memberName: 'Anna',
    });
    assert.deepEqual(Object.keys(ev).sort(), ['at', 'coverUrl', 'id', 'tier', 'title', 'type', 'uid']);
    assert.deepEqual([ev.title, ev.tier, ev.coverUrl], ['accountSessions', 100, null]);
    const stored = (await repo.listFeedEvents(['feed-b']))[0];
    assert.deepEqual([stored.title, stored.tier, stored.coverUrl], ['accountSessions', 100, null]);
    assert.deepEqual(Object.keys(stored).sort(), ['at', 'coverUrl', 'id', 'tier', 'title', 'type', 'uid']);

    // Dropped outright: a round mark, a made-up key, free text, a tier the entry
    // does not have, a tier of the wrong type.
    for (const bad of [
      { title: 'regular', tier: 10 },
      { title: 'Familienrunde', tier: 25 },
      { title: 'accountSessions', tier: 99 },
      { title: 'accountSessions', tier: '100' },
      { title: 'accountWins' },
    ]) {
      assert.equal(await repo.addFeedEvent('feed-b', { type: 'badge_earned', ...bad }), null, JSON.stringify(bad));
    }
    assert.equal((await repo.listFeedEvents(['feed-b'])).length, 1, 'nothing invalid was stored');

    // The other types never grow a tier key.
    const row = await repo.addFeedEvent('feed-b', { type: 'session_played', title: 'X', tier: 25 });
    assert.ok(!Object.prototype.hasOwnProperty.call(row, 'tier'), 'session_played grew a tier key');
    assert.ok(!Object.prototype.hasOwnProperty.call((await repo.listFeedEvents(['feed-b']))[0], 'tier'));
  });

  test('feed: listFeedEvents reads the given uids newest-first; empty ids read nothing', async () => {
    await repo.addFeedEvent('feed-x', { type: 'game_added', title: 'One' });
    const two = await repo.addFeedEvent('feed-y', { type: 'game_added', title: 'Two' });
    await repo.addFeedEvent('feed-z', { type: 'game_added', title: 'Three' }); // not a requested uid

    const events = await repo.listFeedEvents(['feed-x', 'feed-y']);
    assert.equal(events.some((e) => e.title === 'Three'), false); // feed-z excluded
    assert.equal(events[0].id, two.id); // newest first (feed-y written after feed-x)
    assert.deepEqual((await repo.listFeedEvents([])).length ? 'nonempty' : 'empty', 'empty');
    assert.deepEqual(await repo.listFeedEvents(['nobody']), []);
  });

  /* #1357: retention is an AGE limit. The count (MAX_FEED_EVENTS) survives only
     as a safety ceiling whose default is far above 50 — the old default, which
     is what made a friend's profile feed stop at their last 50 actions. */
  test('feed: writing does not cap an account at 50 rows any more', async () => {
    const prev = process.env.MAX_FEED_EVENTS;
    delete process.env.MAX_FEED_EVENTS;
    try {
      for (let i = 0; i < 60; i++) await repo.addFeedEvent('feed-many', { type: 'game_added', title: `m${i}` });
      assert.equal((await repo.listFeedEvents(['feed-many'], 1000)).length, 60);
    } finally {
      if (prev !== undefined) process.env.MAX_FEED_EVENTS = prev;
    }
  });

  /* Date is mocked, not the env shortened: the rows have to be genuinely OLD by
     the clock addFeedEvent stamps them with. Only 'Date' — the pool's timers stay
     real. */
  test('feed: expired rows go on the writer\'s next write, and the sweep takes the rest', async (t) => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    t.mock.timers.enable({ apis: ['Date'], now: now - 400 * day });
    try {
      await repo.addFeedEvent('feed-age', { type: 'game_added', title: 'ancient-1' });
      await repo.addFeedEvent('feed-age', { type: 'game_added', title: 'ancient-2' });
      await repo.addFeedEvent('feed-idle', { type: 'game_added', title: 'ancient-idle' });
      t.mock.timers.setTime(now - 300 * day);
      await repo.addFeedEvent('feed-age', { type: 'game_added', title: 'ten-months' });
      t.mock.timers.setTime(now);
      await repo.addFeedEvent('feed-age', { type: 'game_added', title: 'fresh' });
    } finally {
      t.mock.timers.reset();
    }
    // The writer's own expired rows went; its 300-day-old one is inside the year.
    assert.deepEqual((await repo.listFeedEvents(['feed-age'])).map((e) => e.title), ['fresh', 'ten-months']);
    // An account that writes nothing keeps its rows until the sweep…
    assert.deepEqual((await repo.listFeedEvents(['feed-idle'])).map((e) => e.title), ['ancient-idle']);
    const cutoff = new Date(now - 365 * day).toISOString();
    const removed = await repo.purgeExpiredFeedEvents(cutoff);
    assert.equal(typeof removed, 'number');
    assert.ok(removed >= 1, 'the idle account\'s row was swept');
    assert.deepEqual(await repo.listFeedEvents(['feed-idle']), []);
    assert.equal((await repo.listFeedEvents(['feed-age'])).length, 2, 'the sweep keeps what is inside the year');
    // Idempotent: a second run over the same cutoff finds nothing.
    assert.equal(await repo.purgeExpiredFeedEvents(cutoff), 0);
  });

  /* The paging cursor (#1357): { id, at } of the last row consumed. Rows STRICTLY
     older in store order, across uids, even when written in the same millisecond
     — which is why the id and not the timestamp positions the page. */
  test('feed: listFeedEvents pages with a before cursor, with no gap and no repeat', async (t) => {
    const ids = [];
    // Every row in ONE millisecond: a cursor that positioned by timestamp alone
    // would lose the rest of the page here, which is the case it has to survive.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      for (let i = 0; i < 7; i++) {
        const uid = i % 2 ? 'feed-pg-a' : 'feed-pg-b';
        ids.push((await repo.addFeedEvent(uid, { type: 'game_added', title: `p${i}` })).id);
      }
      await repo.addFeedEvent('feed-pg-other', { type: 'game_added', title: 'not asked for' });
    } finally {
      t.mock.timers.reset();
    }
    const uids = ['feed-pg-a', 'feed-pg-b'];
    const seen = [];
    let before = null;
    for (let guard = 0; guard < 10; guard++) {
      const rows = await repo.listFeedEvents(uids, 3, before);
      seen.push(...rows.map((e) => e.id));
      if (rows.length < 3) break;
      const last = rows[rows.length - 1];
      before = { id: last.id, at: last.at };
    }
    assert.deepEqual(seen, [...ids].reverse());
    // A cursor row that has GONE (aged out, erased) falls back to its timestamp.
    const gone = { id: 'ffffffffffffffff', at: '9999-12-31T00:00:00.000Z' };
    assert.equal((await repo.listFeedEvents(uids, 100, gone)).length, 7);
    assert.deepEqual(await repo.listFeedEvents(uids, 100, { ...gone, at: '2000-01-01T00:00:00.000Z' }), []);
  });

  test('feed: the safety ceiling still prunes the oldest on write (env MAX_FEED_EVENTS)', async () => {
    const prev = process.env.MAX_FEED_EVENTS;
    process.env.MAX_FEED_EVENTS = '3';
    try {
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push((await repo.addFeedEvent('feed-cap', { type: 'game_added', title: `g${i}` })).id);
      assert.deepEqual((await repo.listFeedEvents(['feed-cap'])).map((e) => e.id), [ids[4], ids[3], ids[2]]);
    } finally {
      if (prev === undefined) delete process.env.MAX_FEED_EVENTS;
      else process.env.MAX_FEED_EVENTS = prev;
    }
  });

  /* ------------------------------- Moderation ------------------------------- */
  /*
   * The operator methods (#268) are the one deliberately CROSS-TENANT read path:
   * an abuse notice names an image, not a tenant. So unlike every other case in
   * this suite, these assert that a lookup DOES see tenant OTHER's row — that is
   * the feature, and on Postgres it is what proves the read-only RLS admin
   * escape (migration 20260720140000) actually works under FORCE RLS.
   */

  test('findImageOwner resolves an image to its game/round/tenant, across tenants', async () => {
    const mine = await freshRound();
    await repo.createGame(T, mine.id, gameFields({ title: 'Mine', image: '/uploads/mine.jpg' }));

    const theirs = await repo.createRound(OTHER, { name: 'Their round', members: ['Zoe'] });
    await repo.createGame(OTHER, theirs.id, gameFields({ title: 'Theirs', image: '/uploads/theirs.jpg' }));

    const own = await repo.findImageOwner('/uploads/mine.jpg');
    assert.equal(own.tenantId, T);
    assert.equal(own.roundId, mine.id);
    assert.equal(own.roundName, 'R');
    assert.equal(own.gameTitle, 'Mine');
    assert.equal(own.image, '/uploads/mine.jpg');

    // The point of the operator lookup: another tenant's object resolves too.
    const other = await repo.findImageOwner('/uploads/theirs.jpg');
    assert.equal(other.tenantId, OTHER);
    assert.equal(other.gameTitle, 'Theirs');

    assert.equal(await repo.findImageOwner('/uploads/nobody.jpg'), null);
  });

  test('takedownImage clears the cover across tenants and reports the count', async () => {
    const mine = await freshRound();
    const g1 = await repo.createGame(T, mine.id, gameFields({ title: 'One', image: '/uploads/bad.jpg' }));
    const theirs = await repo.createRound(OTHER, { name: 'Their round', members: ['Zoe'] });
    await repo.createGame(OTHER, theirs.id, gameFields({ title: 'Two', image: '/uploads/bad.jpg' }));
    // An unrelated cover must survive.
    const keep = await repo.createGame(T, mine.id, gameFields({ title: 'Keep', image: '/uploads/ok.jpg' }));

    assert.equal(await repo.takedownImage('/uploads/bad.jpg'), 2);

    const after = await repo.getRound(T, mine.id);
    assert.equal(after.games.find((g) => g.id === g1.id).image, null);
    assert.equal(after.games.find((g) => g.id === keep.id).image, '/uploads/ok.jpg');
    const afterOther = await repo.getRound(OTHER, theirs.id);
    assert.equal(afterOther.games[0].image, null);

    // Nothing references it any more, so a repeat is an honest no-op.
    assert.equal(await repo.takedownImage('/uploads/bad.jpg'), 0);
    assert.equal(await repo.findImageOwner('/uploads/bad.jpg'), null);
    // The takedown must not have widened writes: the untouched game is intact.
    assert.equal(await repo.isImageReferenced(T, '/uploads/ok.jpg'), true);
  });

  /* --------------- Cover re-encode backfill (#867) -------------------------- */

  test('listGameImages reports every distinct cover across tenants, deduped', async () => {
    const mine = await freshRound();
    await repo.createGame(T, mine.id, gameFields({ title: 'A', image: '/uploads/a.jpg' }));
    // Two rows naming ONE object — what importFromRoundId produces. The backfill
    // must convert it once, not once per reference, so the dedupe is the point.
    await repo.createGame(T, mine.id, gameFields({ title: 'A copy', image: '/uploads/a.jpg' }));
    await repo.createGame(T, mine.id, gameFields({ title: 'No cover' }));
    // A hotlinked provider cover (#172) is listed raw: the ROUTE decides which
    // are ours, exactly as it does for tenantSummary's images.
    await repo.createGame(T, mine.id, gameFields({ title: 'Linked', image: 'https://cf.geekdo-images.com/x.jpg' }));

    const theirs = await repo.createRound(OTHER, { name: 'Their round', members: ['Zoe'] });
    await repo.createGame(OTHER, theirs.id, gameFields({ title: 'B', image: '/uploads/b.jpg' }));

    const images = await repo.listGameImages();
    assert.equal(images.filter((i) => i === '/uploads/a.jpg').length, 1, 'deduped');
    assert.ok(images.includes('/uploads/b.jpg'), 'another tenant\'s cover is listed too');
    assert.ok(images.includes('https://cf.geekdo-images.com/x.jpg'), 'hotlinks are not filtered here');
    assert.equal(images.includes(null), false);
    assert.equal(images.includes(undefined), false);
  });


  /* ------------------- Account profile pictures (#841) ---------------------- */

  test('getUserAvatars answers a batch, with null for an account that has none', async () => {
    const withPic = await repo.createUser(userFields({ avatar: '/uploads/face.webp' }));
    const without = await repo.createUser(userFields({ avatar: null }));

    const map = await repo.getUserAvatars([withPic.id, without.id, 'no-such-id']);
    assert.equal(map[withPic.id], '/uploads/face.webp');
    // Present-and-null, not absent: the client caches what it asked for, and an
    // absent key would make it re-request that id on every render.
    assert.equal(map[without.id], null);
    // An unknown id is simply not named — "no such account" and "no picture" are
    // the same non-answer to a caller holding an opaque id.
    assert.equal('no-such-id' in map, false);

    // An empty ask must not become a full scan.
    assert.deepEqual(await repo.getUserAvatars([]), {});
  });

  test('findImageOwner resolves an avatar to its ACCOUNT, and says which kind it found', async () => {
    const mine = await freshRound();
    await repo.createGame(T, mine.id, gameFields({ title: 'Cover', image: '/uploads/cover.jpg' }));
    // A path of its own: the contract suite shares one dataset across tests, and
    // the getUserAvatars case above already owns '/uploads/face.webp'.
    const user = await repo.createUser(userFields({ avatar: '/uploads/owner-face.webp' }));

    const cover = await repo.findImageOwner('/uploads/cover.jpg');
    assert.equal(cover.kind, 'game');
    assert.equal(cover.gameTitle, 'Cover');

    const face = await repo.findImageOwner('/uploads/owner-face.webp');
    assert.equal(face.kind, 'account');
    assert.equal(face.userId, user.id);
    assert.equal(face.username, user.username);
    assert.equal(face.tenantId, user.tenantId);
    assert.equal(face.image, '/uploads/owner-face.webp');

    // The trap this guard exists for: `u.avatar === image` with both undefined
    // matches the first account that has NO picture — i.e. it would hand the
    // operator an innocent stranger for a blank lookup.
    await repo.createUser(userFields({ avatar: null }));
    assert.equal(await repo.findImageOwner(''), null);
    assert.equal(await repo.findImageOwner(null), null);
    assert.equal(await repo.findImageOwner(undefined), null);
  });

  test('takedownImage clears an account avatar too, and counts it', async () => {
    const user = await repo.createUser(userFields({ avatar: '/uploads/bad-face.webp' }));
    const bystander = await repo.createUser(userFields({ avatar: '/uploads/fine.webp' }));

    assert.equal(await repo.takedownImage('/uploads/bad-face.webp'), 1);
    assert.equal((await repo.getUserById(user.id)).avatar, null);
    // The write must not have widened: nobody else lost their picture.
    assert.equal((await repo.getUserById(bystander.id)).avatar, '/uploads/fine.webp');

    // Honest no-op on a repeat, like the cover path.
    assert.equal(await repo.takedownImage('/uploads/bad-face.webp'), 0);
    assert.equal(await repo.findImageOwner('/uploads/bad-face.webp'), null);
  });

  test('eraseAccount frees the avatar object along with the tenant\'s covers', async () => {
    const user = await repo.createUser(userFields({
      tenantId: 'erase-with-face', avatar: '/uploads/gone-face.webp',
    }));
    const round = await repo.createRound('erase-with-face', { name: 'R', members: ['Ann'] });
    await repo.createGame('erase-with-face', round.id, gameFields({ title: 'G', image: '/uploads/gone-cover.jpg' }));

    const result = await repo.eraseAccount(user.id);
    // Collected while the row was still in hand — after the delete the path is
    // unreachable and the object would be billable forever.
    assert.deepEqual([...result.images].sort(), ['/uploads/gone-cover.jpg', '/uploads/gone-face.webp']);
    assert.equal(await repo.getUserById(user.id), null);
  });

  /* ------------------- Broader lookup & redaction (#275) -------------------- */
  /*
   * Cross-tenant like the #268 methods above, and for the same reason: a notice
   * names a round link or an e-mail address, not a tenant. Note what these
   * assertions can and cannot prove on Postgres — the suite connects as a
   * SUPERUSER, which bypasses RLS entirely, so "the redaction landed" here does
   * not prove it would land on a hardened deploy. That is what the plain-role
   * probe in test/repo.postgres.test.js exists for.
   */

  test('findRoundOwner resolves a round to its tenant, across tenants', async () => {
    const mine = await freshRound({ name: 'Mine' });
    const theirs = await repo.createRound(OTHER, { name: 'Theirs', members: ['Zoe'] });

    const own = await repo.findRoundOwner(mine.id);
    assert.deepEqual(own, { roundId: mine.id, roundName: 'Mine', tenantId: T });

    // The point of the operator lookup: another tenant's round resolves too.
    const other = await repo.findRoundOwner(theirs.id);
    assert.equal(other.tenantId, OTHER);
    assert.equal(other.roundName, 'Theirs');

    assert.equal(await repo.findRoundOwner('nosuchround'), null);
  });

  test('tenantSummary counts what a tenant holds and collects its cover paths', async () => {
    const round = await freshRound({ name: 'Summary' });
    await repo.createGame(T, round.id, gameFields({ title: 'Active', image: '/uploads/s1.jpg' }));
    const gone = await repo.createGame(T, round.id, gameFields({ title: 'Gone', image: '/uploads/s2.jpg' }));
    // A second reference to an already-collected path: an imported round shares
    // the path rather than the file, so `images` must be deduped.
    await repo.createGame(T, round.id, gameFields({ title: 'Dup', image: '/uploads/s1.jpg' }));
    await repo.retireGame(T, round.id, gone.id, true);
    await repo.addTag(T, round.id, 'Koop', null);
    await repo.createSession(T, round.id, {
      createdAt: 't', gameIds: [], votes: {}, chosenGameId: null, chosenAt: null,
      finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
    });

    const summary = await repo.tenantSummary(T);
    const row = summary.rounds.find((r) => r.id === round.id);
    assert.equal(row.name, 'Summary');
    assert.equal(row.games, 3);
    // An archived game still holds a row and a cover, so it counts here — but
    // not as ACTIVE (.claude/rules/active-games-filter-sites.md).
    assert.equal(row.activeGames, 2);
    assert.equal(row.members, 2);
    assert.equal(row.sessions, 1);
    assert.equal(row.tags, 1);

    // Counts must be real numbers on both backends: Postgres count() is a
    // bigint that pg hands back as a STRING, which would make the totals below
    // concatenate instead of add (#288's lesson, applied to new counts).
    for (const key of ['rounds', 'games', 'activeGames', 'sessions', 'members', 'tags']) {
      assert.equal(typeof summary.totals[key], 'number', key);
    }
    assert.equal(summary.totals.rounds, summary.rounds.length);
    assert.equal(
      summary.totals.games,
      summary.rounds.reduce((n, r) => n + r.games, 0),
    );

    // Deduped, and scoped to this tenant.
    assert.equal(summary.images.filter((i) => i === '/uploads/s1.jpg').length, 1);
    assert.ok(summary.images.includes('/uploads/s2.jpg'));

    // A tenant with nothing is an empty summary, not null — the operator asked
    // about a real account and gets a real (empty) answer.
    const empty = await repo.tenantSummary('tenant-with-no-rounds');
    assert.deepEqual(empty.rounds, []);
    assert.equal(empty.totals.rounds, 0);
    assert.deepEqual(empty.images, []);
  });

  test('roundContent lists a round\'s user-authored text', async () => {
    const round = await freshRound({ name: 'Content' });
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const tag = await repo.addTag(T, round.id, 'Koop', null);

    const content = await repo.roundContent(round.id);
    assert.equal(content.roundId, round.id);
    assert.equal(content.roundName, 'Content');
    assert.equal(content.tenantId, T);
    assert.deepEqual(content.members.map((m) => m.name), ['Alice', 'Bob']);
    assert.deepEqual(content.games, [{ id: game.id, title: 'Catan' }]);
    assert.deepEqual(content.tags, [{ id: tag.id, name: 'Koop' }]);
    assert.deepEqual(content.filters, [], 'no saved filters yet, and the key is still there');

    assert.equal(await repo.roundContent('nosuchround'), null);
  });

  // A saved filter's name is user-authored text (#1328), so a notice about it
  // needs the same takedown path as a tag: the name is blanked, the filter
  // survives with its seats.
  test('roundContent lists saved filter names and redactText blanks one (#1328)', async () => {
    const round = await freshRound();
    const f = await repo.createSavedFilter(T, round.id,
      { name: 'Anstößig', tagIds: [], excludeTagIds: [], count: 2, memberIds: [round.members[0].id] }, 6);
    const content = await repo.roundContent(round.id);
    assert.deepEqual(content.filters, [{ id: f.id, name: 'Anstößig' }]);

    const done = await repo.redactText({ kind: 'filter', roundId: round.id, id: f.id }, '[entfernt]');
    assert.equal(done.previous, 'Anstößig');
    assert.equal(done.kind, 'filter');
    const [after] = (await repo.getRound(T, round.id)).savedFilters;
    assert.equal(after.name, '[entfernt]');
    assert.deepEqual(after.memberIds, [round.members[0].id], 'the filter itself survives');
    assert.equal(await repo.redactText({ kind: 'filter', roundId: round.id, id: 'nope' }, 'x'), null);
  });

  // A lent box's borrower is free text about a third party (#1822). The Chronik
  // keeps its own copy on every lend/return line, and those outlive the loan, so
  // the takedown has to reach them too — or the name stays on screen.
  test('roundContent lists every borrower name per box and redactText blanks loan and Chronik copies (#1822)', async () => {
    const round = await freshRound({ members: ['Kim'] });
    const kim = round.members.find((m) => m.name === 'Kim');
    const lent = await repo.createGame(T, round.id, gameFields({ title: 'Azul' }));
    const back = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    await repo.createGame(T, round.id, gameFields({ title: 'Never lent' }));
    await repo.setGameLoan(T, round.id, lent.id, { to: 'Kim', memberId: kim.id, since: '2026-11-03' });
    await repo.setGameLoan(T, round.id, lent.id, { to: 'Nachbarin Eva', since: '2026-11-04' });
    await repo.setGameLoan(T, round.id, back.id, { to: 'Onkel Udo', since: '2026-11-01' });
    await repo.setGameLoan(T, round.id, back.id, null);

    const content = await repo.roundContent(round.id);
    assert.deepEqual(content.loans, [
      { id: lent.id, to: 'Kim, Nachbarin Eva' },
      { id: back.id, to: 'Onkel Udo' },
    ], 'a returned box is listed too, from its Chronik lines');

    const done = await repo.redactText({ kind: 'loan', roundId: round.id, id: lent.id }, '[entfernt]');
    assert.equal(done.kind, 'loan');
    assert.equal(done.id, lent.id);
    assert.equal(done.previous, 'Kim, Nachbarin Eva');
    const game = (await repo.getRound(T, round.id)).games.find((g) => g.id === lent.id);
    assert.deepEqual(game.loan, { to: '[entfernt]', since: '2026-11-04' }, 'still lent, so still out of the draw');

    const gone = await repo.redactText({ kind: 'loan', roundId: round.id, id: back.id }, '[entfernt]');
    assert.equal(gone.previous, 'Onkel Udo');
    assert.equal('loan' in (await repo.getRound(T, round.id)).games.find((g) => g.id === back.id), false,
      'redacting a returned box does not lend it again');

    const acts = (await repo.listActivities(T, round.id)).filter((a) => /^game_(lent|returned)$/.test(a.type));
    assert.equal(acts.length, 4);
    assert.deepEqual([...new Set(acts.map((a) => a.to))], ['[entfernt]'], 'no Chronik line keeps a name');
    assert.equal(acts.find((a) => a.memberId).memberId, kim.id, 'the seat link survives');
    assert.deepEqual((await repo.roundContent(round.id)).loans.map((l) => l.to), ['[entfernt]', '[entfernt]']);

    assert.equal(await repo.redactText({ kind: 'loan', roundId: round.id, id: 'nope' }, 'x'), null);
  });

  // A scoring category's name (#1780, #1822): blanked by name, its id kept, so
  // a session's stored breakdown still resolves. Tombstones are listed too.
  test('roundContent lists scoring category names and redactText blanks one, id kept (#1822)', async () => {
    const round = await freshRound();
    const g = await repo.createGame(T, round.id, gameFields());
    const other = await repo.createGame(T, round.id, gameFields());
    await repo.updateGame(T, round.id, g.id, {
      scoreCategories: [{ id: 'c1', name: 'Vögel' }, { id: 'c2', name: 'Anstößig', removed: true }],
    });
    await repo.updateGame(T, round.id, other.id, { scoreCategories: [{ id: 'c3', name: 'Eier' }] });
    const at = '2026-11-01T20:00:00.000Z';
    const parts = { m1: { c1: 40, c2: 2 } };
    const session = await repo.createSession(T, round.id, {
      createdAt: at, gameIds: [g.id], votes: {}, chosenGameId: g.id, chosenAt: at, finished: true,
      finishedAt: at, winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      scores: { m1: 42 }, scoreParts: parts,
    });

    const content = await repo.roundContent(round.id);
    assert.deepEqual(content.scoreCategories, [
      { id: 'c1', name: 'Vögel' }, { id: 'c2', name: 'Anstößig' }, { id: 'c3', name: 'Eier' },
    ]);

    const done = await repo.redactText({ kind: 'scoreCategory', roundId: round.id, id: 'c2' }, '[entfernt]');
    assert.equal(done.previous, 'Anstößig');
    assert.equal(done.kind, 'scoreCategory');
    const after = await repo.getRound(T, round.id);
    assert.deepEqual(after.games.find((x) => x.id === g.id).scoreCategories,
      [{ id: 'c1', name: 'Vögel' }, { id: 'c2', name: '[entfernt]', removed: true }]);
    assert.deepEqual(after.games.find((x) => x.id === other.id).scoreCategories, [{ id: 'c3', name: 'Eier' }]);
    assert.deepEqual(after.sessions.find((x) => x.id === session.id).scoreParts, parts, 'the breakdown still resolves');

    assert.equal(await repo.redactText({ kind: 'scoreCategory', roundId: round.id, id: 'nope' }, 'x'), null);
  });

  test('redactText blanks one text field and returns what was there', async () => {
    const round = await freshRound({ name: 'Bad round name' });
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Bad title' }));
    const tag = await repo.addTag(T, round.id, 'Bad tag', null);
    await repo.updateGame(T, round.id, game.id, { tagIds: [tag.id] });
    const before = await repo.getRound(T, round.id);
    const member = before.members[0];

    const r = await repo.redactText({ kind: 'round', roundId: round.id, id: round.id }, '[x]');
    assert.equal(r.previous, 'Bad round name');
    assert.equal(r.tenantId, T);
    assert.equal((await repo.getRound(T, round.id)).name, '[x]');

    const g = await repo.redactText({ kind: 'game', roundId: round.id, id: game.id }, '[x]');
    assert.equal(g.previous, 'Bad title');
    const m = await repo.redactText({ kind: 'member', roundId: round.id, id: member.id }, '[x]');
    assert.equal(m.previous, member.name);
    const tg = await repo.redactText({ kind: 'tag', roundId: round.id, id: tag.id }, '[x]');
    assert.equal(tg.previous, 'Bad tag');

    const after = await repo.getRound(T, round.id);
    assert.equal(after.games[0].title, '[x]');
    assert.equal(after.members[0].name, '[x]');
    assert.equal(after.tags[0].name, '[x]');
    // Redaction blanks TEXT and never deletes a row: the tag keeps its id, so
    // the game that carries it does not silently lose a tag as a side effect.
    assert.equal(after.tags[0].id, tag.id);
    assert.deepEqual(after.games[0].tagIds, [tag.id]);

    // Unknown targets are not-found, never a silent success.
    assert.equal(await repo.redactText({ kind: 'game', roundId: round.id, id: 'nope' }, '[x]'), null);
    assert.equal(await repo.redactText({ kind: 'round', roundId: 'nope', id: 'nope' }, '[x]'), null);
    assert.equal(await repo.redactText({ kind: 'tag', roundId: round.id, id: 'nope' }, '[x]'), null);

    // An unknown KIND is not-found too, on both backends. The route's z.enum
    // makes this unreachable today, but a `kind === 'game' ? games : members`
    // dispatch would quietly make members the fallback for anything it did not
    // recognise — so pin the refusal down rather than the enum.
    assert.equal(await repo.redactText({ kind: 'password', roundId: round.id, id: member.id }, '[x]'), null);
    assert.equal((await repo.getRound(T, round.id)).members[0].name, '[x]'); // unchanged by the above

    // A game id from ANOTHER round is not-found even though the id exists: the
    // read and the write are scoped to the named round on both backends.
    const other = await freshRound({ name: 'Elsewhere' });
    const elsewhere = await repo.createGame(T, other.id, gameFields({ title: 'Not yours' }));
    assert.equal(await repo.redactText({ kind: 'game', roundId: round.id, id: elsewhere.id }, '[x]'), null);
    assert.equal((await repo.getRound(T, other.id)).games[0].title, 'Not yours');
  });

  // #1825: a game title and a member name are COPIED onto Chronik lines and
  // friend-feed rows, and a takedown that leaves those copies on screen took
  // nothing down. Lines with an id match by id; the id-less ones (game_deleted,
  // member_*) and every feed row match by the old text — a same-named twin in
  // the same round is blanked too, accepted for a takedown (operator, 2026-11-14).
  test('redactText of a game or member also blanks its Chronik and friend-feed copies (#1825)', async () => {
    const round = await freshRound({ members: ['Kim'] });
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Bad title' }));
    const keep = await repo.createGame(T, round.id, gameFields({ title: 'Good title' }));
    await repo.retireGame(T, round.id, game.id, true);
    await repo.retireGame(T, round.id, game.id, false);
    await repo.setGameLoan(T, round.id, game.id, { to: 'Eva', since: '2026-11-03' });
    await repo.retireGame(T, round.id, keep.id, true);
    // A deleted twin: its Chronik line has no gameId, only the text.
    const twin = await repo.createGame(T, round.id, gameFields({ title: 'Bad title' }));
    await repo.retireGame(T, round.id, twin.id, true);
    await repo.deleteGame(T, round.id, twin.id);

    // A member who was deleted and re-added under the same name, then retired.
    const first = await repo.createMember(T, round.id, { name: 'Bad name' });
    await repo.deleteMember(T, round.id, first.id);
    const member = await repo.createMember(T, round.id, { name: 'Bad name' });
    await repo.retireMember(T, round.id, member.id, true);

    // Feed rows: the owner's own account, a grantee in ANOTHER tenant, and a
    // stranger with no access to this round whose row happens to match.
    const mk = async (tenantId) => repo.createUser({
      email: `${uniq()}@example.com`, username: uniq(), tenantId, createdAt: '2026-11-01T00:00:00.000Z',
    });
    const owner = await mk(T);
    const grantee = await mk(`other-${uniq()}`);
    const stranger = await mk(`other-${uniq()}`);
    await repo.createGrant({ roundId: round.id, ownerTenantId: T, userId: grantee.id });
    await repo.addFeedEvent(owner.id, { type: 'game_added', title: 'Bad title', coverUrl: null });
    await repo.addFeedEvent(owner.id, { type: 'game_added', title: 'Good title', coverUrl: null });
    await repo.addFeedEvent(grantee.id, { type: 'session_played', title: 'Bad title', coverUrl: null });
    await repo.addFeedEvent(grantee.id, { type: 'games_imported', title: 'Bad title', coverUrl: null, count: 3 });
    await repo.addFeedEvent(stranger.id, { type: 'game_added', title: 'Bad title', coverUrl: null });

    const g = await repo.redactText({ kind: 'game', roundId: round.id, id: game.id }, '[entfernt]');
    assert.equal(g.previous, 'Bad title', 'the log keeps the row\'s own text');
    const m = await repo.redactText({ kind: 'member', roundId: round.id, id: member.id }, '[entfernt]');
    assert.equal(m.previous, 'Bad name');

    const acts = await repo.listActivities(T, round.id);
    const leaks = acts.filter((a) => a.title === 'Bad title' || a.name === 'Bad name');
    assert.deepEqual(leaks, [], 'no Chronik line keeps the old text');
    const gameLines = acts.filter((a) => a.gameId === game.id);
    assert.ok(gameLines.length >= 4, `the game's own lines are present (${gameLines.length})`);
    assert.ok(gameLines.every((a) => a.title === '[entfernt]'));
    assert.equal(gameLines.find((a) => a.type === 'game_lent').to, 'Eva', 'the borrower is a separate redaction');
    assert.equal(acts.find((a) => a.type === 'game_deleted').title, '[entfernt]', 'the id-less twin by text');
    assert.deepEqual(
      acts.filter((a) => /^member_/.test(a.type) && a.name === '[entfernt]').map((a) => a.type).sort(),
      ['member_added', 'member_added', 'member_deleted', 'member_retired'],
    );
    assert.ok(acts.some((a) => a.gameId === keep.id && a.title === 'Good title'), 'another game is untouched');

    const feed = await repo.listFeedEvents([owner.id, grantee.id]);
    assert.deepEqual(feed.filter((e) => e.title === 'Bad title'), [], 'no friend sees the old title');
    assert.equal(feed.filter((e) => e.title === '[entfernt]').length, 3);
    assert.ok(feed.some((e) => e.title === 'Good title'), 'another title is untouched');
    assert.equal(feed.find((e) => e.type === 'games_imported').count, 3, 'only the text moves');
    assert.equal((await repo.listFeedEvents([stranger.id]))[0].title, 'Bad title',
      'an account with no access to the round is out of scope');
  });

  test('logModeration appends and listModeration returns newest first', async () => {
    const a = await repo.logModeration({ action: 'takedown', target: '/uploads/a.jpg', reason: 'notice 1', at: '2026-07-20T10:00:00.000Z' });
    assert.match(a.id, /^[0-9a-f]{16}$/);
    await repo.logModeration({ action: 'user_disabled', target: 'u1', reason: 'notice 2', at: '2026-07-20T11:00:00.000Z' });

    const log = await repo.listModeration(10);
    assert.equal(log.length, 2);
    assert.equal(log[0].action, 'user_disabled'); // newest first
    assert.equal(log[1].action, 'takedown');
    assert.equal(log[1].reason, 'notice 1');

    assert.equal((await repo.listModeration(1)).length, 1);
  });

  // Paging (#288). The two backends page from opposite ends internally — JSON
  // reverses an append-ordered array, Postgres runs orderBy('seq','desc') — so
  // an offset applied to the wrong end is exactly the kind of split only a
  // contract test catches. Asserted on identifiable entries, not just lengths.
  // This suite shares state across its cases, so everything below is relative to
  // the count on entry rather than an absolute total.
  test('listModeration pages backwards through history with (limit, offset)', async () => {
    const before = await repo.countModeration();
    for (const n of [1, 2, 3]) {
      await repo.logModeration({
        action: 'takedown', target: `/uploads/p${n}.jpg`, reason: `page ${n}`,
        at: `2026-07-20T1${n}:00:00.000Z`,
      });
    }
    assert.equal(await repo.countModeration(), before + 3);

    // The three newest are ours, newest first.
    assert.deepEqual((await repo.listModeration(2, 0)).map((e) => e.reason), ['page 3', 'page 2']);
    assert.equal((await repo.listModeration(1, 2))[0].reason, 'page 1');

    // Offsetting past the end is an empty page — not an error, and not a
    // wrapped-around one.
    assert.deepEqual(await repo.listModeration(2, before + 3), []);

    // Paging must partition: walking the whole log a page at a time yields every
    // entry exactly once, in the same order one big read gives.
    const whole = await repo.listModeration(before + 3, 0);
    const walked = [];
    for (let off = 0; off < before + 3; off += 2) walked.push(...await repo.listModeration(2, off));
    assert.deepEqual(walked.map((e) => e.id), whole.map((e) => e.id));
  });

  // Filtering (#275). The two backends implement it very differently — a JS
  // predicate over an array vs. `data->>'…'` SQL — so a disagreement about what
  // a filter MEANS (especially the inclusive date bounds) is exactly the split
  // only a shared contract catches.
  test('listModeration and countModeration narrow to a tenant, action and date range', async () => {
    const marker = 'filter-fixture';
    for (const [action, tenantId, at] of [
      ['takedown', 'f-tenant-1', '2026-07-18T09:00:00.000Z'],
      ['redact_game', 'f-tenant-1', '2026-07-19T09:00:00.000Z'],
      ['redact_game', 'f-tenant-2', '2026-07-20T09:00:00.000Z'],
      ['user_disabled', 'f-tenant-1', '2026-07-21T09:00:00.000Z'],
    ]) {
      await repo.logModeration({
        action, target: marker, reason: marker, at, tenantId,
      });
    }

    const reasons = async (filters) => (await repo.listModeration(100, 0, filters)).map((e) => e.at);

    // One tenant.
    const byTenant = { tenantId: 'f-tenant-1' };
    assert.equal(await repo.countModeration(byTenant), 3);
    assert.equal((await repo.listModeration(100, 0, byTenant)).every((e) => e.tenantId === 'f-tenant-1'), true);

    // One action, across tenants.
    assert.equal(await repo.countModeration({ action: 'redact_game' }), 2);

    // Combined filters are AND, not OR.
    assert.equal(await repo.countModeration({ action: 'redact_game', tenantId: 'f-tenant-2' }), 1);

    // Date bounds are INCLUSIVE at both ends — an entry exactly on the boundary
    // instant must be inside the range, not silently dropped from the record.
    const range = { from: '2026-07-19T00:00:00.000Z', to: '2026-07-20T23:59:59.999Z' };
    assert.deepEqual(await reasons({ ...range, action: 'redact_game' }), [
      '2026-07-20T09:00:00.000Z', '2026-07-19T09:00:00.000Z',
    ]);
    assert.equal(
      await repo.countModeration({ from: '2026-07-20T09:00:00.000Z', to: '2026-07-20T09:00:00.000Z', target: null }),
      1,
    );

    // The count must agree with the list, or the panel's "n von m" lies about
    // what the "Mehr laden" button can still reach.
    const combined = { tenantId: 'f-tenant-1', from: '2026-07-19T00:00:00.000Z' };
    assert.equal(await repo.countModeration(combined), (await repo.listModeration(100, 0, combined)).length);

    // Paging still partitions once a filter is on.
    assert.deepEqual(
      (await repo.listModeration(1, 1, byTenant)).map((e) => e.at),
      [(await repo.listModeration(100, 0, byTenant))[1].at],
    );

    // No filter (and an all-empty filter) means everything — the pre-#275 call.
    const all = await repo.countModeration();
    assert.equal(await repo.countModeration({}), all);
    assert.equal(await repo.countModeration({ tenantId: null, action: null, from: null, to: null }), all);
  });

  test('moderationActions lists the distinct action names present', async () => {
    await repo.logModeration({
      action: 'redact_member', target: 't', reason: 'r', at: '2026-07-21T12:00:00.000Z', tenantId: T,
    });
    const actions = await repo.moderationActions();
    assert.ok(actions.includes('redact_member'));
    // Distinct and sorted, so the panel's select has no duplicate options.
    assert.deepEqual(actions, [...new Set(actions)].sort());
  });

  /* The 3-year retention purge (#311). Both backends answer a lexicographic ISO
     comparison — JSON walks the array, Postgres runs `data->>'at' < ?` — so the
     BOUNDARY and the `user_erased` exemption are exactly the kind of thing the
     two could disagree about silently.

     This suite shares state across its cases, so everything below works on
     entries it writes itself and asserts relative to the count on entry. */
  test('purgeModerationLog drops expired entries, keeps the erasure records', async () => {
    /* A cutoff in 2020, deliberately: this suite SHARES STATE, and every other
       case writes entries dated 2026-07-xx. A cutoff after those makes the purge
       sweep them too and the exact count below reads 11 instead of 1 (measured).
       Dating the fixtures around an era nothing else uses is what keeps
       `deleted` an exact assertion rather than a `>= 1`. */
    const CUTOFF = '2020-01-01T00:00:00.000Z';
    const before = await repo.countModeration();

    // One entry per claim, each identifiable by its target.
    await repo.logModeration({ action: 'takedown', target: 'p-old', reason: 'expired', at: '2019-12-31T23:59:59.999Z' });
    await repo.logModeration({ action: 'takedown', target: 'p-boundary', reason: 'exactly at the cutoff', at: CUTOFF });
    await repo.logModeration({ action: 'takedown', target: 'p-new', reason: 'inside the window', at: '2020-01-01T00:00:00.001Z' });
    await repo.logModeration({ action: 'user_erased', target: 'p-erased', reason: 'kept forever', at: '2015-01-01T00:00:00.000Z' });
    await repo.logModeration({ action: 'account_deleted', target: 'p-self', reason: 'self-service', at: '2015-01-01T00:00:00.000Z' });
    await repo.logModeration({ action: 'redact_member', target: 'p-undated', reason: 'no at at all' });
    assert.equal(await repo.countModeration(), before + 6);

    const deleted = await repo.purgeModerationLog(CUTOFF);
    assert.equal(deleted, 1, 'exactly the one expired, non-erasure entry');
    assert.equal(await repo.countModeration(), before + 5);

    const targets = (await repo.listModeration(500)).map((e) => e.target);
    assert.ok(!targets.includes('p-old'), 'the expired entry is gone');
    assert.ok(targets.includes('p-boundary'),
      'an entry exactly AT the cutoff is kept — the comparison is strictly "before"');
    assert.ok(targets.includes('p-new'), 'an entry inside the window is kept');
    assert.ok(targets.includes('p-erased'),
      'a user_erased record is kept regardless of age — the Art. 17(3) Löschnachweis');
    assert.ok(targets.includes('p-self'),
      'an account_deleted record is kept too — since #419 the SELF-SERVICE erasure is the '
      + 'normal case, and #311 as written exempted only the operator-side one');
    assert.ok(targets.includes('p-undated'),
      'an entry with no `at` is KEPT, not deleted: destroying a record because its date '
      + 'is unreadable loses evidence the operator may owe an authority');

    // Idempotent: the same cutoff a second time has nothing left to do.
    assert.equal(await repo.purgeModerationLog(CUTOFF), 0);

    /* The four survivors are left in place. There is no repo method to delete a
       single moderation entry — by design, the log is append-only apart from
       this purge — and every case in this suite computes its own `before`, so
       leftovers cost nothing. */
  });

  // Feedback (#260) is global and un-scoped like the moderation log, so it is
  // covered here rather than among the tenant-isolation cases — there is no
  // tenant argument to isolate on. The submitter's tenant rides along inside
  // `context` as ordinary metadata.
  test('createFeedback appends and listFeedback returns newest first', async () => {
    const first = await repo.createFeedback({
      message: 'first note',
      context: { path: '/', locale: 'en', tenantId: T },
      createdAt: '2026-07-20T10:00:00.000Z',
    });
    assert.match(first.id, /^[0-9a-f]{16}$/);
    await repo.createFeedback({
      message: 'second note',
      context: { path: '/round/x', locale: 'de', tenantId: 'tenant-b', email: 'who@example.com' },
      createdAt: '2026-07-20T11:00:00.000Z',
    });

    const entries = await repo.listFeedback(10);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].message, 'second note'); // newest first
    // Both tenants' feedback comes back from one un-scoped read — that IS the
    // contract here, the opposite of every round-scoped method above.
    assert.equal(entries[0].context.tenantId, 'tenant-b');
    assert.equal(entries[0].context.email, 'who@example.com');
    assert.equal(entries[1].message, 'first note');
    assert.equal(entries[1].context.tenantId, T);
    // An anonymous entry round-trips with the key genuinely absent, not as null
    // — both backends must agree (.claude/rules/postgres-backend.md).
    assert.equal(entries[1].context.email, undefined);

    assert.equal((await repo.listFeedback(1)).length, 1);
  });

  test('listFeedback pages and countFeedback totals the whole set (#288)', async () => {
    const before = await repo.countFeedback();
    for (const n of [1, 2, 3]) {
      await repo.createFeedback({
        message: `paged ${n}`,
        context: { path: '/', locale: 'de', tenantId: T },
        createdAt: `2026-07-20T1${n}:00:00.000Z`,
      });
    }
    assert.equal(await repo.countFeedback(), before + 3);

    assert.deepEqual((await repo.listFeedback(2, 0)).map((f) => f.message), ['paged 3', 'paged 2']);
    assert.equal((await repo.listFeedback(1, 2))[0].message, 'paged 1');
    assert.deepEqual(await repo.listFeedback(2, before + 3), []);

    // A count is a plain JS number on both backends — Postgres count() is a
    // bigint that pg returns as a string, so a missing coercion would split the
    // backends here rather than anywhere visible.
    assert.equal(typeof (await repo.countFeedback()), 'number');
  });

  // Deletion (#389): freely deletable, no retention duty. The repo removes any
  // id and reports the deleted row vs. null, mirroring the other admin methods.
  test('deleteFeedback removes one entry; unknown id is null (#389)', async () => {
    const before = await repo.countFeedback();
    const entry = await repo.createFeedback({
      message: 'delete me',
      context: { path: '/', locale: 'de', tenantId: T },
      createdAt: '2026-07-25T09:00:00.000Z',
    });
    assert.equal(await repo.countFeedback(), before + 1);

    const removed = await repo.deleteFeedback(entry.id);
    assert.equal(removed.id, entry.id);
    assert.equal(removed.message, 'delete me');
    assert.equal(await repo.countFeedback(), before);
    // Gone now: a repeat delete and an unknown id both report not-found (null).
    assert.equal(await repo.deleteFeedback(entry.id), null);
    assert.equal(await repo.deleteFeedback('doesnotexist'), null);
  });

  // Contact notices (#272) follow the feedback pattern: global, un-scoped,
  // newest-first — the store behind POST /api/contact and the panel's
  // Meldungen inbox.
  test('createContactNotice appends; list pages newest first; count is a number', async () => {
    const first = await repo.createContactNotice({
      createdAt: '2026-07-21T10:00:00.000Z',
      name: 'Reporter',
      email: 'reporter@example.com',
      subject: null,
      message: 'That cover is mine',
      category: 'copyright',
      url: '/uploads/stolen.jpg',
      goodFaith: true,
      status: 'open',
      decidedAt: null,
      decisionNote: null,
      decisionSentAt: null,
    });
    assert.match(first.id, /^[0-9a-f]{16}$/);
    await repo.createContactNotice({
      createdAt: '2026-07-21T11:00:00.000Z',
      name: null,
      email: 'hi@example.com',
      subject: 'Frage',
      message: 'Just a question',
      category: null,
      url: null,
      goodFaith: null,
      status: 'open',
      decidedAt: null,
      decisionNote: null,
      decisionSentAt: null,
    });

    const entries = await repo.listContactNotices(10);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].message, 'Just a question'); // newest first
    assert.equal(entries[1].category, 'copyright');
    // null round-trips as null on both backends (the always-present-keys shape
    // the users rows established — .claude/rules/postgres-backend.md).
    assert.equal(entries[0].category, null);
    assert.equal(entries[1].url, '/uploads/stolen.jpg');

    assert.equal((await repo.listContactNotices(1)).length, 1);
    assert.equal((await repo.listContactNotices(1, 1))[0].id, first.id);
    assert.equal(typeof (await repo.countContactNotices()), 'number');
    assert.equal(await repo.countContactNotices(), 2);
  });

  test('setContactNoticeStatus applies the decision fields; unknown id is null', async () => {
    const notice = (await repo.listContactNotices(10)).find((n) => n.category === 'copyright');
    const updated = await repo.setContactNoticeStatus(notice.id, {
      status: 'actioned',
      decidedAt: '2026-07-21T12:00:00.000Z',
      decisionNote: 'Cover entfernt',
      decisionSentAt: '2026-07-21T12:00:00.000Z',
    });
    assert.equal(updated.status, 'actioned');
    assert.equal(updated.decisionNote, 'Cover entfernt');
    // The untouched submission fields survive the patch.
    assert.equal(updated.message, 'That cover is mine');

    const reread = await repo.getContactNotice(notice.id);
    assert.equal(reread.status, 'actioned');
    assert.equal(reread.decidedAt, '2026-07-21T12:00:00.000Z');

    assert.equal(await repo.setContactNoticeStatus('doesnotexist', { status: 'rejected' }), null);
    assert.equal(await repo.getContactNotice('doesnotexist'), null);
  });

  // Deletion (#389): the repo removes ANY notice, including a decided one — the
  // Art. 17 retention guard is a ROUTE concern (lib/routes/admin/ reads decidedAt
  // and demands ?force=1), deliberately not baked into the store.
  test('deleteContactNotice removes any notice; unknown id is null (#389)', async () => {
    const notice = await repo.createContactNotice({
      createdAt: '2026-07-25T09:30:00.000Z',
      name: null, email: null, subject: null, message: 'to delete',
      category: 'other', url: null, goodFaith: null,
      status: 'open', decidedAt: null, decisionNote: null, decisionSentAt: null,
    });
    // A decided notice is still deletable at the repo layer — proving the guard
    // is not here.
    await repo.setContactNoticeStatus(notice.id, {
      status: 'actioned', decidedAt: '2026-07-25T10:00:00.000Z',
      decisionNote: null, decisionSentAt: null,
    });

    const removed = await repo.deleteContactNotice(notice.id);
    assert.equal(removed.id, notice.id);
    assert.equal(removed.message, 'to delete');
    // Gone: the read and a repeat delete are both not-found (null).
    assert.equal(await repo.getContactNotice(notice.id), null);
    assert.equal(await repo.deleteContactNotice(notice.id), null);
    assert.equal(await repo.deleteContactNotice('doesnotexist'), null);
  });

  // The Art. 17 statement flow (#272): load one entry, mark its statement sent.
  test('getModeration and markModerationStatement round-trip one log entry', async () => {
    const entry = await repo.logModeration({
      action: 'takedown', target: '/uploads/x.jpg', reason: 'NB §5', at: '2026-07-21T12:30:00.000Z',
      tenantId: T, gameTitle: 'Bad Game',
    });
    const loaded = await repo.getModeration(entry.id);
    assert.equal(loaded.gameTitle, 'Bad Game');
    // Not sent yet: the key is genuinely absent, not null — both backends agree.
    assert.equal(loaded.statementSentAt, undefined);

    const marked = await repo.markModerationStatement(entry.id, '2026-07-21T13:00:00.000Z');
    assert.equal(marked.statementSentAt, '2026-07-21T13:00:00.000Z');
    assert.equal(marked.reason, 'NB §5'); // the rest of the entry is untouched
    assert.equal((await repo.getModeration(entry.id)).statementSentAt, '2026-07-21T13:00:00.000Z');

    assert.equal(await repo.getModeration('doesnotexist'), null);
    assert.equal(await repo.markModerationStatement('doesnotexist', 'now'), null);
  });

  // The operator panel's "did this deploy migrate?" field (#274). Both backends
  // must answer in ONE shape, so the panel renders the same card either way —
  // the JSON backend has no schema, and says so, rather than throwing or
  // returning null and forcing a special case into the view.
  // Sits AFTER the feedback cases rather than with the other #275 ones on
  // purpose: this suite shares one dataset, and those cases assert absolute
  // feedback counts, so creating an entry before them would break them.
  test('redactText reaches another tenant\'s round and one feedback message', async () => {
    // Cross-tenant IS the contract for an operator method — a notice about
    // another tenant's round has to be actionable.
    const theirs = await repo.createRound(OTHER, { name: 'Their bad name', members: ['Zoe'] });
    const done = await repo.redactText({ kind: 'round', roundId: theirs.id, id: theirs.id }, '[x]');
    assert.equal(done.previous, 'Their bad name');
    assert.equal(done.tenantId, OTHER);
    assert.equal((await repo.getRound(OTHER, theirs.id)).name, '[x]');

    const fb = await repo.createFeedback({
      message: 'illegal text',
      context: { path: '/', locale: 'de', tenantId: OTHER },
      createdAt: '2026-07-21T10:00:00.000Z',
    });
    const red = await repo.redactText({ kind: 'feedback', roundId: null, id: fb.id }, '[x]');
    assert.equal(red.previous, 'illegal text');
    // Feedback is global, so its tenant comes off the stored context.
    assert.equal(red.tenantId, OTHER);
    assert.equal(red.roundId, null);

    const stored = (await repo.listFeedback(50)).find((f) => f.id === fb.id);
    assert.equal(stored.message, '[x]');
    // The rest of the entry is untouched — the redaction is one field, not the row.
    assert.equal(stored.context.path, '/');

    assert.equal(await repo.redactText({ kind: 'feedback', roundId: null, id: 'nope' }, '[x]'), null);
  });

  test('ping resolves on a healthy backend (the /readyz probe, #462)', async () => {
    // Takes no tenant: it is a global method, and must stay out of
    // TENANT_METHODS (asserted on the facade in test/observability.test.js).
    assert.equal(await repo.ping(), true);
  });

  // The operator's Kennzahlen card (#404). Global like every other operator
  // method, so it takes no tenant and stays out of TENANT_METHODS.
  //
  // The suite shares one store, so every assertion here is a DELTA against a
  // baseline taken at the top of the case — an absolute count would pass alone
  // and fail in file order.
  test('instanceMetrics counts the instance, excluding demo tenants', async (t) => {
    const NOW = '2026-07-28T12:00:00.000Z';
    const daysAgo = (n) => new Date(Date.parse(NOW) - n * 86400000).toISOString();
    const before = await repo.instanceMetrics();

    const tenant = `metrics-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Zählrunde', members: ['Ann', 'Bo'] });
    const g1 = await repo.createGame(tenant, round.id, {
      title: 'Eins', minPlayers: 1, maxPlayers: 4, image: null, source: null,
    });
    await repo.createGame(tenant, round.id, {
      title: 'Zwei', minPlayers: 1, maxPlayers: 4, image: null, source: null,
    });
    await repo.addTag(tenant, round.id, 'Kurz', null);
    await repo.createSession(tenant, round.id, {
      gameIds: [g1.id], votes: {}, createdAt: daysAgo(2), finished: true,
    });
    await repo.createSession(tenant, round.id, {
      gameIds: [g1.id], votes: {}, createdAt: daysAgo(90), finished: false,
    });

    await t.test('rounds, games, sessions and their maxima all move', async () => {
      const m = await repo.instanceMetrics();
      assert.equal(m.rounds.total, before.rounds.total + 1);
      assert.equal(m.content.games, before.content.games + 2);
      assert.equal(m.content.sessions, before.content.sessions + 2);
      assert.equal(m.content.sessionsFinished, before.content.sessionsFinished + 1);
      assert.ok(m.peaks.gamesPerRound >= 2);
      assert.ok(m.peaks.tagsPerRound >= 1);
      assert.ok(m.peaks.roundsPerTenant >= 1);
      // Postgres count() is a bigint pg hands back as a STRING, so EVERY count
      // needs its ::int (or a Number()) or the two backends disagree — '3' here
      // where the other answers 3. Swept over every field rather than a
      // hand-picked list: half of any such list is vacuous, because a value that
      // is reduced or Number()-ed in JS is a number whatever SQL returned, and
      // the fields that would actually catch a dropped cast are the ones nobody
      // remembers to add.
      /* RECURSES to the leaves since #941, which added a nested design block
         (a per-round histogram then, per-account since #1201) and two history
         series, since removed by #1124. Stopping at the first level
         would have reported a nested block as "not a number" — and the tempting
         fix, an allowlist of known-nested fields, has to be maintained by
         whoever just added the nesting. Recursing has no such gap. */
      const leaves = (node, path) => {
        for (const [k, v] of Object.entries(node)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) { leaves(v, `${path}.${k}`); continue; }
          assert.equal(typeof v, 'number', `${path}.${k} is not a number`);
        }
      };
      leaves(m, 'metrics');
    });

    await t.test('a demo tenant contributes to nothing', async () => {
      const mid = await repo.instanceMetrics();
      const demoTenant = `demo-${Math.random().toString(16).slice(2)}`;
      const demoRound = await repo.createRound(demoTenant, { name: 'Demo', members: ['Gast'] });
      await repo.createGame(demoTenant, demoRound.id, {
        title: 'Demo-Spiel', minPlayers: 1, maxPlayers: 4, image: null, source: null,
      });
      await repo.createSession(demoTenant, demoRound.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), finished: true,
      });
      await repo.createUser({ ...userFields(), tenantId: demoTenant, demo: true, createdAt: daysAgo(1) });
      /* The vote-link table is the one the demo filter reads out of `data`
         rather than off a `tenant_id` COLUMN (it is not tenant-scoped and not
         under RLS), so it is the one whose filter can be wrong on its own. */
      const demoSession = await repo.createSession(demoTenant, demoRound.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), finished: false,
        scores: { m1: 7 }, automa: { name: 'Bot', points: 5 },
      });
      await repo.createSessionVoteLink({
        tenantId: demoTenant, roundId: demoRound.id, sessionId: demoSession.id,
      });

      // A demo that picked Klassisch — demos may change their design (#1186),
      // and the tile must still never count one. Answered, so it is a row the
      // tile WOULD count were it not a demo.
      await repo.createUser({
        ...userFields(), tenantId: demoTenant, demo: true, createdAt: daysAgo(1),
        design: 'klassisch', designChooserSeen: '2026-09-22',
      });

      const m = await repo.instanceMetrics();
      assert.deepEqual(m.rounds, mid.rounds);
      assert.deepEqual(m.content, mid.content);
      assert.deepEqual(m.accounts, mid.accounts);
      assert.deepEqual(m.adoption, mid.adoption, 'a demo tenant must not move an adoption figure');
      assert.deepEqual(m.designAdoption, mid.designAdoption, 'a demo account must not move the design tile');
    });

    await t.test('the social counts see accepted rows only, never a demo one', async () => {
      const mid = await repo.instanceMetrics();
      const demoTenant = `demo-${Math.random().toString(16).slice(2)}`;
      const real = await repo.createUser({ ...userFields(), tenantId: `t-${Math.random().toString(16).slice(2)}` });
      const guest = await repo.createUser({ ...userFields(), tenantId: demoTenant, demo: true });

      // Two grants on ONE round: a round shared with two people is still one
      // shared round.
      const shared = `sr-${Math.random().toString(16).slice(2)}`;
      await repo.createGrant({ roundId: shared, ownerTenantId: tenant, userId: real.id });
      await repo.createGrant({ roundId: shared, ownerTenantId: tenant, userId: guest.id });
      // A grant owned by a demo tenant is not a shared round of this instance.
      await repo.createGrant({ roundId: `sr-${Math.random().toString(16).slice(2)}`, ownerTenantId: demoTenant, userId: real.id });

      await repo.createInvitation({
        roundId: shared, ownerTenantId: tenant, inviterUserId: real.id, inviteeUserId: guest.id,
      });
      const demoInv = await repo.createInvitation({
        roundId: 'r-demo', ownerTenantId: demoTenant, inviterUserId: guest.id, inviteeUserId: real.id,
      });
      // A resolved invitation is not an open one.
      await repo.resolveInvitation(demoInv.id, 'declined');

      // Pending is not a friendship; and one involving a demo account never is.
      const pending = await repo.createFriendRequest({ requesterUserId: real.id, addresseeUserId: guest.id });
      const withDemo = await repo.createFriendRequest({ requesterUserId: guest.id, addresseeUserId: real.id });
      assert.equal(withDemo, 'request_pending', 'the pair already exists in the other direction');
      await repo.acceptFriendRequest(pending.id, guest.id);

      const m = await repo.instanceMetrics();
      assert.equal(m.social.sharedRounds, mid.social.sharedRounds + 1);
      assert.equal(m.social.invitationsOpen, mid.social.invitationsOpen + 1);
      assert.equal(m.social.friendships, mid.social.friendships, 'a demo friendship must not count');
    });

    await t.test('accounts count by state, and by the 30-day window', async () => {
      const mid = await repo.instanceMetrics();
      await repo.createUser({
        ...userFields(), tenantId: `t-${Math.random().toString(16).slice(2)}`,
        createdAt: daysAgo(3), emailVerified: true,
      });
      await repo.createUser({
        ...userFields(), tenantId: `t-${Math.random().toString(16).slice(2)}`,
        createdAt: daysAgo(20), emailVerified: false, disabled: true,
      });
      await repo.createUser({
        ...userFields(), tenantId: `t-${Math.random().toString(16).slice(2)}`,
        createdAt: daysAgo(200), emailVerified: true,
      });

      const m = await repo.instanceMetrics();
      assert.equal(m.accounts.total, mid.accounts.total + 3);
      assert.equal(m.accounts.verified, mid.accounts.verified + 2);
      assert.equal(m.accounts.disabled, mid.accounts.disabled + 1);
    });

    /* ---- #941: the numbers the panel gained, and the two the backends can
       silently disagree about --------------------------------------------- */

    await t.test('withAvatar agrees on a CLEARED avatar, null and empty string alike', async () => {
      /* The one place these two backends can drift without anything failing.
         JSON tests `!!u.avatar`, which is falsy for null, undefined AND ''. A
         Postgres `data->>'avatar' is not null` agrees on JSON null but COUNTS an
         empty string — so the takedown path (which writes `avatar: null`) would
         be fine while a cleared-to-'' row inflated the figure on one backend
         only. Hence `coalesce(data->>'avatar', '') <> ''`, asserted with all
         three shapes present. */
      const mid = await repo.instanceMetrics();
      const mk = (avatar) => repo.createUser({
        ...userFields(), tenantId: `av-${Math.random().toString(16).slice(2)}`,
        createdAt: daysAgo(1), avatar,
      });
      await mk('/uploads/a.webp');   // counted
      await mk(null);                // cleared by the takedown path
      await mk('');                  // cleared to empty
      await mk(undefined);           // never set

      const m = await repo.instanceMetrics();
      assert.equal(m.accounts.total, mid.accounts.total + 4);
      assert.equal(m.accounts.withAvatar, mid.accounts.withAvatar + 1,
        'only the account with real bytes behind it may count');
    });

    await t.test('rounds-with-retired/completed/wish count ROUNDS, not games', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `shelf-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Regal', members: ['Ann'] });
      // TWO archived games in ONE round: the round must count once.
      for (const title of ['A', 'B']) {
        const g = await repo.createGame(tn, r.id, gameFields({ title }));
        await repo.updateGame(tn, r.id, g.id, { retired: true });
      }
      const w = await repo.createGame(tn, r.id, gameFields({ title: 'W' }));
      await repo.updateGame(tn, r.id, w.id, { wish: true });

      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.roundsWithRetired, mid.adoption.roundsWithRetired + 1,
        'two archived games in one round is ONE round using the archive');
      assert.equal(m.adoption.roundsWithWish, mid.adoption.roundsWithWish + 1);
      assert.equal(m.adoption.roundsWithCompleted, mid.adoption.roundsWithCompleted,
        'nothing was marked completed');
    });

    /* ---- #1201: which design ACCOUNTS wear ------------------------------- */

    // Every stored shape an account can carry, each on its own tenant. `absent`
    // is the account predating #1186 — userFields() writes no `design` key, so
    // the legacy shape is the default here rather than something to build.
    const designAccounts = async () => {
      const mk = (over) => repo.createUser({
        ...userFields(), tenantId: `dsn-${Math.random().toString(16).slice(2)}`, ...over,
      });
      // `seen` is an ANSWERED chooser. Since the flip (#1202) an account that
      // never answered wears the face whatever it stores — the pre-flip shape is
      // exactly `design: 'klassisch'` with no answer.
      const seen = { designChooserSeen: '2026-09-22' };
      // An OLDER chooser revision is still an answer: any run of it counts.
      const older = { designChooserSeen: '2000-01-01' };
      await mk({});                                                   // absent -> the face
      await mk({ design: 'klassisch' });                              // pre-flip, untouched -> the face
      await mk({ design: 'klassisch', designChooserSeen: '' });       // '' is no answer -> the face
      await mk({ design: 'klassisch', ...seen });
      await mk({ design: 'tisch', ...seen });
      await mk({ design: 'not-a-design', ...seen });                  // unknown -> the face
      await mk({ design: 'klassisch', ...older });
      await mk({ design: 'tisch', ...older });
      /* The #1201 switch-back flag used to ride on four of these, plus a fifth
         account storing it as the STRING 'true' to pin the jsonb comparison.
         #1480 removed the field and its only reader, so the flags went and the
         string case went with them — it tested a comparison that no longer
         exists, and what is left of that account (an answered Klassisch) is
         the fourth row above. */
    };

    await t.test('design adoption counts only ANSWERED accounts, by the design they are SHOWN', async () => {
      /* #1362: the per-design lines count only accounts that have answered the
         chooser or picked on Konto — both write the same `designChooserSeen`
         stamp. An account that never answered drops out of every line, whatever
         it stores: it never saw the alternatives. A SKIP stamps the same field
         and writes the face, so a skipper counts under Der Tisch — storage
         cannot tell it from a confirmed Tisch, and the tile's wording says so.

         Answered accounts still resolve as /me does (lib/account-design.js): an
         id this instance does not offer counts as the face. The KEYS are the
         offered ids, never a stored string — a stored 'not-a-design' must not
         appear, which is what keeps user-reachable text off the card. */
      const mid = await repo.instanceMetrics();
      await designAccounts();
      const m = await repo.instanceMetrics();
      const d = (k) => m.designAdoption.byDesign[k] - mid.designAdoption.byDesign[k];
      const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

      assert.deepEqual(Object.keys(m.designAdoption.byDesign), selectableDesignIds({ production: false }),
        'one key per offered design, in registry order, and nothing else');
      assert.equal(d('klassisch'), 2, 'only the accounts that ANSWERED with Klassisch wear it');
      assert.equal(d('tisch'), 3,
        'a skipper/confirmed Tisch, an older-revision Tisch and an unknown id — never an unanswered account');
      assert.equal(sum(m.designAdoption.byDesign) - sum(mid.designAdoption.byDesign), 5,
        'the three accounts that never answered (absent, pre-flip klassisch, empty stamp) count NOWHERE');
      assert.deepEqual(Object.keys(m.designAdoption), ['byDesign'],
        'designAdoption carries the per-design lines only — the switch-back share was dropped (#1480)');
      assert.equal(m.adoption.accountsTotal - mid.adoption.accountsTotal, 8,
        'the headline denominator still counts every account, answered or not');
    });

    await t.test('in production an unoffered design counts as the face, like /me', async () => {
      /* A design production does not offer (the state the next design is in
         while it is built) is a stored value production never shows. The tile
         must report what the account SEES — otherwise it would count users of a
         design nobody on the instance can wear. */
      const prod = async () => {
        const was = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
          return await repo.instanceMetrics();
        } finally {
          if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
        }
      };
      const mid = await prod();
      await designAccounts();
      const m = await prod();
      assert.deepEqual(Object.keys(m.designAdoption.byDesign), selectableDesignIds({ production: true }));
      const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
      assert.equal(sum(m.designAdoption.byDesign) - sum(mid.designAdoption.byDesign), 5,
        'every ANSWERED account lands on an offered line — none dropped, no unanswered one added');
    });

    /* ---- #1124: the adoption figures ------------------------------------- */

    // Every figure asserted from a fixture that makes it NON-ZERO and from one
    // that leaves it at zero. The zero half is the one that matters: a predicate
    // written as "the key is present" instead of "present and non-empty" passes
    // the first half of every one of these and fails only the second.
    const ADOPTION = [
      'roundsWithRetired', 'roundsWithCompleted', 'roundsWithWish', 'roundsWithGuestGame',
      // #1823
      'roundsWithChat', 'roundsWithChallenge', 'roundsWithActiveChallenge', 'roundsWithDrawBoost',
      'roundsWithInviteLink', 'sessionsWithComment', 'sessionsWithVerdicts', 'accountsWithPriceWatch',
      'gamesWithPurchasePrice', 'gamesLent', 'gamesWithScoreCategories', 'gamesWithPlaytimeOverride',
      'roundsWithMeasuredPlaytime',
      'accountsWithPasskey',
      'sessionsImported', 'sessionsImportedBgStats',
      'sessionsWithPoints', 'sessionsWithAutoma',
    ];

    // A running challenge and a finished one, in setChallenge's own shapes.
    const CHALLENGE = { kind: 'sessions', n: 5, startedAt: '2026-11-01T10:00:00.000Z', deadline: '2026-12-31T22:59:59.999Z' };
    const ENDED = { ...CHALLENGE, endedAt: '2026-11-05T10:00:00.000Z' };
    const watchFields = (externalId) => ({
      externalId, title: `Spiel ${externalId}`, thresholdCents: 3000, destination: 'DE', currency: 'EUR', editionLang: 'DE',
    });

    await t.test('every adoption figure moves on a fixture that uses the feature', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `ad-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Genutzt', members: ['Ann'] });
      // #1823: a running challenge, the draw boost and an invite link — TWO
      // links (fresh seat + one seat), so the round must count once.
      await repo.setChallenge(tn, r.id, { challenge: CHALLENGE, history: [ENDED] });
      await repo.setDrawBoost(tn, r.id, true);
      await repo.setMeasuredPlaytime(tn, r.id, true);
      await repo.createRoundInviteLink({ roundId: r.id, ownerTenantId: tn });
      await repo.createRoundInviteLink({ roundId: r.id, ownerTenantId: tn, memberId: r.members[0].id });

      // An ordinary linked game that uses none of the Spiele features.
      await repo.createGame(tn, r.id, gameFields({
        title: 'Verknüpft',
        image: 'https://cf.geekdo-images.test/x.jpg',
        source: { provider: 'bgg', externalId: '13' },
      }));
      // The four Spiele features (#1803), all on ONE game.
      const own = await repo.createGame(tn, r.id, gameFields({ title: 'Eigen', image: '/uploads/a.webp' }));
      await repo.updateGame(tn, r.id, own.id, {
        purchasePrice: { amount: 4999, currency: 'EUR' },
        scoreCategories: [{ id: 'v', name: 'Vögel' }],
        playtimeOverride: { min: 60, max: 90 },
      });
      await repo.setGameLoan(tn, r.id, own.id, { to: 'Kim', since: '2026-11-01' });
      // The three shelf states, on ONE round, so the union counts once.
      const shelved = await repo.createGame(tn, r.id, gameFields({ title: 'Regal' }));
      await repo.updateGame(tn, r.id, shelved.id, { retired: true, completed: true, wish: true });
      // A guest game (#1681) — and a SECOND one, so the figure counts the round once.
      await repo.createGame(tn, r.id, gameFields({ title: 'Gast 1', guestGame: true }));
      await repo.createGame(tn, r.id, gameFields({ title: 'Gast 2', guestGame: true }));

      const session = await repo.createSession(tn, r.id, {
        gameIds: [own.id],
        votes: {},
        createdAt: daysAgo(1),
        finished: true,
        chosenGameId: own.id,
        importRef: { source: 'bgstats', id: 'p1' },
        scores: { [r.members[0].id]: 42 },
        automa: { name: 'Automa', points: 38 },
      });
      await repo.setSessionVerdict(tn, r.id, session.id, r.members[0].id, own.id, 4);
      // Two round-level messages and two comments on ONE session: one round
      // with chat, one session with a comment.
      const say = (sessionId = null) => repo.createRoundMessage(tn, r.id, {
        authorUserId: 'u-chat', text: 'Hallo', at: daysAgo(1), sessionId,
      });
      await say(); await say(); await say(session.id); await say(session.id);

      const watcher = await repo.createUser({
        ...userFields(), tenantId: `au-${Math.random().toString(16).slice(2)}`,
        identities: [{ type: 'passkey', credentialId: 'c1' }],
      });
      // Two watches, one account.
      await repo.createPriceWatch(watcher.id, watchFields(`1${Math.floor(Math.random() * 1e8)}`));
      await repo.createPriceWatch(watcher.id, watchFields(`2${Math.floor(Math.random() * 1e8)}`));

      const m = await repo.instanceMetrics();
      for (const key of ADOPTION) {
        assert.equal(m.adoption[key], mid.adoption[key] + 1, `${key} did not move`);
      }
      // The denominators move with them, or the shares the panel renders are
      // measured against a total that never grew.
      assert.equal(m.content.games, mid.content.games + 5);
      assert.equal(m.content.sessions, mid.content.sessions + 1);
      assert.equal(m.accounts.total, mid.accounts.total + 1);
    });

    await t.test('the Spiele figures count presence only — not cleared, not BGG categories, not demos (#1803)', async () => {
      const KEYS = ['gamesWithPurchasePrice', 'gamesLent', 'gamesWithScoreCategories', 'gamesWithPlaytimeOverride'];
      const mid = await repo.instanceMetrics();
      const tn = `sp-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Spiele', members: ['Ann'] });

      /* BoardGameGeek's `categories` on a game WITHOUT scoring categories: the
         field mix-up this figure would make if it read the wrong key. */
      const bgg = await repo.createGame(tn, r.id, gameFields({ title: 'BGG', source: { provider: 'bgg', externalId: '9' } }));
      await repo.setGameProviderInfo(tn, r.id, bgg.id, {
        weight: 2.5, minPlaytime: 30, maxPlaytime: 60, minAge: 10,
        categories: ['Economic'], mechanics: ['Trading'], rating: 7,
      });

      // Every feature set and then CLEARED again — the clear is absence.
      const cleared = await repo.createGame(tn, r.id, gameFields({ title: 'Zurück' }));
      await repo.updateGame(tn, r.id, cleared.id, {
        purchasePrice: { amount: 999, currency: 'EUR' },
        scoreCategories: [{ id: 'a', name: 'Gold' }],
        playtimeOverride: { min: 20, max: 30 },
      });
      await repo.updateGame(tn, r.id, cleared.id, { purchasePrice: null, scoreCategories: [], playtimeOverride: null });
      await repo.setGameLoan(tn, r.id, cleared.id, { to: 'Bo', since: '2026-11-01' });
      await repo.setGameLoan(tn, r.id, cleared.id, null);

      // The positive game.
      const used = await repo.createGame(tn, r.id, gameFields({ title: 'Genutzt' }));
      await repo.updateGame(tn, r.id, used.id, {
        purchasePrice: { amount: 2999, currency: 'EUR' },
        scoreCategories: [{ id: 'b', name: 'Karten' }],
        playtimeOverride: { min: 45, max: 60 },
      });
      await repo.setGameLoan(tn, r.id, used.id, { to: 'Kim', since: '2026-11-02' });

      // A DEMO tenant's game using all four must not count.
      const dt = `demo-${tn}`;
      const dr = await repo.createRound(dt, { name: 'Demo', members: ['Ann'] });
      const demo = await repo.createGame(dt, dr.id, gameFields({ title: 'Demo' }));
      await repo.updateGame(dt, dr.id, demo.id, {
        purchasePrice: { amount: 2999, currency: 'EUR' },
        scoreCategories: [{ id: 'c', name: 'Punkte' }],
        playtimeOverride: { min: 45, max: 60 },
      });
      await repo.setGameLoan(dt, dr.id, demo.id, { to: 'Kim', since: '2026-11-02' });

      const m = await repo.instanceMetrics();
      for (const key of KEYS) {
        assert.equal(m.adoption[key] - mid.adoption[key], 1, `${key} counted ${m.adoption[key] - mid.adoption[key]}, not 1`);
      }
      assert.equal(m.adoption.gamesTotal - mid.adoption.gamesTotal, 3, 'the denominator holds all three real games');
    });

    await t.test('an imported session counts under its own source, and in the total (#1665)', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `adi-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Import', members: ['Ann'] });
      await repo.createSession(tn, r.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), finished: true, importRef: { source: 'bgg', id: '7#1' },
      });
      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.sessionsImportedBgg, mid.adoption.sessionsImportedBgg + 1);
      assert.equal(m.adoption.sessionsImportedBgStats, mid.adoption.sessionsImportedBgStats);
      assert.equal(m.adoption.sessionsImported, mid.adoption.sessionsImported + 1);
    });

    await t.test('a Myludo import counts under its own source, and in the total (#1759)', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `adm-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Myludo', members: ['Ann'] });
      await repo.createSession(tn, r.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), finished: true,
        importRef: { source: 'myludo', id: '1915@2025-03-07@ann' },
      });
      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.sessionsImportedMyludo, mid.adoption.sessionsImportedMyludo + 1);
      assert.equal(m.adoption.sessionsImportedBgg, mid.adoption.sessionsImportedBgg);
      assert.equal(m.adoption.sessionsImported, mid.adoption.sessionsImported + 1);
    });

    await t.test('„Letzte sieben Tage" counts what happened in the window, imports apart', async () => {
      /* Against the REAL clock, not NOW above: the window is the last 7 × 24 h
         before the call. Every case sits clearly inside or outside it, and the
         figures are read as deltas because the database is shared. */
      const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
      const recent = ago(2);
      const old = ago(8);
      const tn = `lw-${Math.random().toString(16).slice(2)}`;
      const mid = await repo.instanceMetrics();

      // Registrations: one inside, one outside, one demo inside.
      await repo.createUser({ ...userFields(), tenantId: tn, createdAt: recent });
      await repo.createUser({ ...userFields(), tenantId: tn, createdAt: old });
      await repo.createUser({ ...userFields(), tenantId: `demo-${tn}`, createdAt: recent });
      /* Active accounts: a refresh token issued in the window (login OR the
         rotation an open app does), not the registration date — the old
         account counts, the old-token one does not, nor a malformed list.
         TWO active accounts against ONE recent registration, so a figure that
         read the registration date instead would answer 1, not 2. */
      const tok = (createdAt) => ({ tokenHash: 'h', createdAt, expiresAt: ago(-30) });
      await repo.createUser({ ...userFields(), tenantId: tn, refreshTokens: [tok(old), tok(recent)] });
      await repo.createUser({ ...userFields(), tenantId: tn, refreshTokens: [tok(recent)] });
      await repo.createUser({ ...userFields(), tenantId: tn, refreshTokens: [tok(old)] });
      await repo.createUser({ ...userFields(), tenantId: tn, refreshTokens: 'x' });
      await repo.createUser({ ...userFields(), tenantId: `demo-${tn}`, refreshTokens: [tok(recent)] });

      const r = await repo.createRound(tn, { name: 'Woche', members: ['Ann', 'Bo'] });
      const s = (fields) => repo.createSession(tn, r.id, { gameIds: [], votes: {}, ...fields });
      await s({ createdAt: recent, finished: false }); // started
      await s({ createdAt: old, finished: true, finishedAt: recent }); // played, started earlier
      await s({ createdAt: recent, cancelled: true, cancelledAt: recent }); // started + cancelled
      await s({ createdAt: old, finished: true, finishedAt: old }); // nothing
      // An import counts ONLY as an import, dated by its `imported` event — its
      // createdAt/finishedAt are the PLAY date, not the moment it was imported.
      await s({
        createdAt: recent, finished: true, finishedAt: recent, importRef: { source: 'bgg', id: '1' },
        events: [{ at: recent, type: 'imported', source: 'bgg' }],
      });
      await s({
        createdAt: recent, finished: true, finishedAt: recent, importRef: { source: 'bgstats', id: '2' },
        events: [{ at: old, type: 'imported', source: 'bgstats' }],
      });
      // A split parent is outside the funnel, and so outside this card.
      await s({ createdAt: recent, childSessionIds: ['child'] });
      // A malformed stamp counts as nothing — and must not error the query.
      // ('t' sorts AFTER every digit, so only the upper bound keeps it out.)
      await s({ createdAt: 't', finished: true, finishedAt: 'later', cancelled: true, cancelledAt: 't' });

      // Rounds shared: one round with two grants is ONE shared round.
      const a = await repo.createUser({ ...userFields(), tenantId: `${tn}-a` });
      const b = await repo.createUser({ ...userFields(), tenantId: `${tn}-b` });
      await repo.createGrant({ roundId: r.id, ownerTenantId: tn, userId: a.id });
      await repo.createGrant({ roundId: r.id, ownerTenantId: tn, userId: b.id });

      // Friendships: accepted counts, pending does not.
      const req = await repo.createFriendRequest({ requesterUserId: a.id, addresseeUserId: b.id });
      await repo.acceptFriendRequest(req.id, b.id);
      const c = await repo.createUser({ ...userFields(), tenantId: `${tn}-c` });
      await repo.createFriendRequest({ requesterUserId: a.id, addresseeUserId: c.id });

      // Chat (#1823): a round-level message and a session comment inside the
      // window count together; an old one and a malformed stamp do not.
      const started = (await repo.getRound(tn, r.id)).sessions[0];
      const say = (at, sessionId = null) => repo.createRoundMessage(tn, r.id, { authorUserId: 'u-lw', text: 'x', at, sessionId });
      await say(recent);
      await say(recent, started.id);
      await say(old);
      await say('t');

      const m = await repo.instanceMetrics();
      const d = (k) => m.adoption.lastWeek[k] - mid.adoption.lastWeek[k];
      assert.deepEqual(
        Object.fromEntries(Object.keys(m.adoption.lastWeek).map((k) => [k, d(k)])),
        {
          registrations: 1, activeAccounts: 2, sessionsStarted: 2, sessionsPlayed: 1, sessionsCancelled: 1,
          sessionsImported: 1, roundsShared: 1, friendships: 1, messages: 2,
          directMessages: 0, // counted in test/support/direct-messages-contract.js (#1783)
        },
      );

      // ADMIN_EXCLUDE_TENANTS reaches the card like every other figure. The
      // friendship's two accounts sit in their own tenants, so exclude those too.
      process.env.ADMIN_EXCLUDE_TENANTS = [tn, `${tn}-a`, `${tn}-b`].join(',');
      let hidden;
      try {
        hidden = await repo.instanceMetrics();
      } finally {
        delete process.env.ADMIN_EXCLUDE_TENANTS;
      }
      assert.deepEqual(hidden.adoption.lastWeek, mid.adoption.lastWeek);
    });

    await t.test('an automa without points counts as automa only (#1675)', async () => {
      /* #1672 stores an automa with nobody's points, so „mit Automa" is a share
         of the Sessions card, never a subset of „mit Punkten". */
      const mid = await repo.instanceMetrics();
      const tn = `ada-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Solo', members: ['Ann'] });
      await repo.createSession(tn, r.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), finished: true, automa: { name: 'Bot' },
      });
      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.sessionsWithAutoma, mid.adoption.sessionsWithAutoma + 1);
      assert.equal(m.adoption.sessionsWithPoints, mid.adoption.sessionsWithPoints);
    });

    await t.test('a round using NOTHING moves no adoption figure', async () => {
      /* `guests`, `teams`, `expansions`, `ownerIds` and `tags` are ABSENT keys on
         an unused row by deliberate design, so this is where a predicate that
         tests presence rather than non-emptiness fails — and where a Postgres
         jsonb_array_length on a missing key would error the whole query rather
         than count zero. */
      const mid = await repo.instanceMetrics();
      const tn = `ad0-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Schlicht', members: ['Ann'] });
      const g = await repo.createGame(tn, r.id, gameFields({ title: 'Nackt' }));
      await repo.createSession(tn, r.id, {
        gameIds: [g.id], votes: {}, createdAt: daysAgo(1), finished: true,
        // No route writes an empty points map (#1630), but the predicate must
        // still read it as „no points" — the same present-but-empty trap.
        scores: {},
      });
      // An explicitly EMPTY list is not adoption either — the same trap one step
      // over, and the shape a round that once had a tag and lost it leaves behind.
      await repo.setGameExpansions(tn, r.id, g.id, [], null);
      await repo.updateGame(tn, r.id, g.id, { ownerIds: [] });
      /* #1823's CLEARED shapes: a challenge set and cleared, the draw boost
         switched on and off (Postgres then stores `false`, not NULL), and a
         verdict given and withdrawn (the key is pruned). */
      await repo.setChallenge(tn, r.id, { challenge: CHALLENGE, history: [] });
      await repo.setChallenge(tn, r.id, { challenge: null, history: [] });
      await repo.setDrawBoost(tn, r.id, true);
      await repo.setDrawBoost(tn, r.id, false);
      await repo.setMeasuredPlaytime(tn, r.id, true);
      await repo.setMeasuredPlaytime(tn, r.id, false);
      const played = await repo.createSession(tn, r.id, {
        gameIds: [g.id], votes: {}, createdAt: daysAgo(1), finished: true, chosenGameId: g.id,
      });
      await repo.setSessionVerdict(tn, r.id, played.id, r.members[0].id, g.id, 4);
      await repo.setSessionVerdict(tn, r.id, played.id, r.members[0].id, g.id, null);
      await repo.createUser({
        ...userFields(), tenantId: `au0-${Math.random().toString(16).slice(2)}`,
        bggUsername: null, identities: [],
      });

      const m = await repo.instanceMetrics();
      for (const key of ADOPTION) {
        assert.equal(m.adoption[key], mid.adoption[key], `${key} counted a row that uses nothing`);
      }
      assert.equal(m.content.games, mid.content.games + 1, 'the denominator still moved');
    });

    await t.test('a DEMO round, link, message and watch move none of the #1823 figures', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `demo-ad-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Demo', members: ['Ann'] });
      const g = await repo.createGame(tn, r.id, gameFields({ title: 'Demo' }));
      await repo.setChallenge(tn, r.id, { challenge: CHALLENGE, history: [ENDED] });
      await repo.setDrawBoost(tn, r.id, true);
      await repo.setMeasuredPlaytime(tn, r.id, true);
      await repo.createRoundInviteLink({ roundId: r.id, ownerTenantId: tn });
      const session = await repo.createSession(tn, r.id, {
        gameIds: [g.id], votes: {}, createdAt: daysAgo(1), finished: true, chosenGameId: g.id,
      });
      await repo.setSessionVerdict(tn, r.id, session.id, r.members[0].id, g.id, 5);
      await repo.createRoundMessage(tn, r.id, { authorUserId: 'u-demo', text: 'Hi', at: new Date().toISOString() });
      await repo.createRoundMessage(tn, r.id, {
        authorUserId: 'u-demo', text: 'Hi', at: new Date().toISOString(), sessionId: session.id,
      });
      const demoUser = await repo.createUser({ ...userFields(), tenantId: tn });
      await repo.createPriceWatch(demoUser.id, watchFields(`3${Math.floor(Math.random() * 1e8)}`));

      const m = await repo.instanceMetrics();
      for (const key of ['roundsWithChat', 'roundsWithChallenge', 'roundsWithActiveChallenge',
        'roundsWithDrawBoost', 'roundsWithMeasuredPlaytime', 'roundsWithInviteLink', 'sessionsWithComment', 'sessionsWithVerdicts',
        'accountsWithPriceWatch', 'roundsTotal', 'sessionsTotal', 'accountsTotal']) {
        assert.equal(m.adoption[key], mid.adoption[key], `${key} counted a demo row`);
      }
      assert.equal(m.adoption.lastWeek.messages, mid.adoption.lastWeek.messages, 'a demo message counted');
    });

    await t.test('a FINISHED challenge alone counts as used, not as active (#1779)', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `ch-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Vorbei', members: ['Ann'] });
      await repo.setChallenge(tn, r.id, { challenge: null, history: [ENDED] });
      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.roundsWithChallenge - mid.adoption.roundsWithChallenge, 1,
        'a round whose challenge finished no longer counted as having used one');
      assert.equal(m.adoption.roundsWithActiveChallenge, mid.adoption.roundsWithActiveChallenge);
    });

    /* ------------------- the session funnel (#1174) ----------------------- */
    /* Deliberately NOT folded into ADOPTION above: those fifteen are all
       „does this row use the feature" and move by exactly one on a fixture that
       does. The funnel is a set of independent shares, the bands are a
       partition, and the four denominators move on every fixture — so they need
       their own states rather than a sixteenth entry in a list whose semantics
       they do not share. */

    await t.test('the funnel stages and the habit bands agree across backends', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `fn-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Trichter', members: ['Ann', 'Bo'] });
      const mk = (over) => repo.createSession(tn, r.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), ...over,
      });
      // Two raters, which is what „bewertet" asks for. A person key whose object
      // is EMPTY is a seat that was asked and never answered — the one shape a
      // naive Object.keys(votes).length would miscount, in both backends.
      await mk({ votes: { p1: { g: { rating: 4 } }, p2: { g: { rating: 2 } }, p3: {} } });
      await mk({ done: true, chosenGameId: 'g1' });
      await mk({ finished: true, winnerIds: ['m1'] });
      await mk({ finished: true, winnerIds: [], ending: 'noWinner' });
      await mk({ finished: true, winnerIds: [] });      // played, no result recorded
      await mk({ cancelled: true });
      // An `ending` the allowlist does not know reads as unrecorded, never as a
      // result — the SQL spells the same three values out for that reason.
      await mk({ finished: true, winnerIds: [], ending: 'somethingNew' });

      const m = await repo.instanceMetrics();
      const d = (k) => m.adoption.funnel[k] - mid.adoption.funnel[k];
      assert.equal(d('started'), 7);
      assert.equal(d('rated'), 1, 'an empty seat entry counted as a rater');
      // #1823 dropped „Abstimmung beendet": the stage must not come back.
      assert.equal('closed' in m.adoption.funnel, false);
      assert.equal(d('chosen'), 1);
      assert.equal(d('played'), 4);
      assert.equal(d('result'), 2, 'winners or a KNOWN ending, nothing else');
      assert.equal(d('cancelled'), 1);

      // Four finished sessions in one round: the habit band, not four rounds.
      assert.equal(m.adoption.roundsByFinished.many - mid.adoption.roundsByFinished.many, 1);
      assert.equal(
        m.adoption.roundsByFinished.none + m.adoption.roundsByFinished.one
          + m.adoption.roundsByFinished.many,
        m.adoption.roundsTotal,
        'the bands stopped partitioning the rounds on the card',
      );
    });

    await t.test('a split parent is outside the funnel while its tables are in it', async () => {
      const mid = await repo.instanceMetrics();
      const tn = `sp-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Zwei Tische', members: ['Ann'] });
      const mk = (over) => repo.createSession(tn, r.id, {
        gameIds: [], votes: {}, createdAt: daysAgo(1), ...over,
      });
      const a = await mk({ finished: true, winnerIds: ['m1'] });
      const b = await mk({ finished: true, winnerIds: ['m2'] });
      await mk({ multiTable: true, childSessionIds: [a.id, b.id], votes: { p1: { g: { rating: 5 } }, p2: { g: { rating: 3 } } } });

      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.funnel.started - mid.adoption.funnel.started, 2);
      assert.equal(m.adoption.funnel.rated - mid.adoption.funnel.rated, 0);
      // …but it is still a session the instance holds, so the card's session
      // denominator counts all three. `childSessionIds` is an ABSENT key on an
      // ordinary session, which is where a jsonb_array_length without the
      // typeof guard would error the whole query rather than count zero.
      assert.equal(m.adoption.sessionsTotal - mid.adoption.sessionsTotal, 3);
    });

    await t.test('the two account figures and the four denominators agree', async () => {
      const mid = await repo.instanceMetrics();
      const settled = `st-${Math.random().toString(16).slice(2)}`;
      await repo.createRound(settled, { name: 'Hat eine', members: ['Ann'] });
      await repo.createUser({ ...userFields(), tenantId: settled, bgStats: true });
      await repo.createUser({
        ...userFields(), tenantId: `nr-${Math.random().toString(16).slice(2)}`, bgStats: false,
      });

      const m = await repo.instanceMetrics();
      assert.equal(m.adoption.accountsTotal - mid.adoption.accountsTotal, 2);
      assert.equal(m.adoption.roundsTotal - mid.adoption.roundsTotal, 1);
      assert.equal(m.adoption.accountsWithBgStats - mid.adoption.accountsWithBgStats, 1);
      /* By TENANT — the only link that exists between an account and a round.
         The Postgres side must read `rounds` under the admin escape here: a
         plain query returns zero rows rather than an error, which would report
         every account as roundless with a perfectly plausible number. */
      assert.equal(m.adoption.accountsWithoutRound - mid.adoption.accountsWithoutRound, 1,
        'the account whose tenant holds a round read as roundless');
    });

    await t.test('„Einfacher Modus" figures count the EFFECTIVE hide per feature (#1646)', async () => {
      const mid = await repo.instanceMetrics();
      const tn = () => `sm-${Math.random().toString(16).slice(2)}`;
      // komplett: everything hidden, nothing excepted.
      await repo.createUser({ ...userFields(), tenantId: tn(), simpleMode: { all: true, except: [] } });
      // all, with ONE feature kept — counts toward every line but `trophies`.
      await repo.createUser({ ...userFields(), tenantId: tn(), simpleMode: { all: true, except: ['trophies'] } });
      // not all, ONE feature hidden.
      await repo.createUser({ ...userFields(), tenantId: tn(), simpleMode: { all: false, except: ['recap'] } });
      // Off (stored), off (legacy: no key at all) and a demo — none of them count.
      await repo.createUser({ ...userFields(), tenantId: tn(), simpleMode: { all: false, except: [] } });
      await repo.createUser({ ...userFields(), tenantId: tn() });
      await repo.createUser({ ...userFields(), tenantId: `demo-${tn()}`, simpleMode: { all: true, except: [] } });
      // A malformed stored value counts as nothing — and must not error the query (Postgres).
      await repo.createUser({ ...userFields(), tenantId: tn(), simpleMode: { all: false, except: 'stats' } });

      const m = await repo.instanceMetrics();
      const d = (k) => m.adoption[k] - mid.adoption[k];
      assert.equal(d('accountsSimpleModeAll'), 1, 'komplett');
      assert.equal(d('accountsSimpleModeAny'), 3, 'at least one feature hidden');
      const hidden = (f) => m.adoption.accountsSimpleModeHidden[f] - (mid.adoption.accountsSimpleModeHidden[f] || 0);
      assert.equal(hidden('trophies'), 1, 'the excepted account does not hide trophies');
      assert.equal(hidden('recap'), 3, 'both all-accounts and the one that hid it alone');
      assert.equal(hidden('stats'), 2);
      // One key per feature in the shared list, every leaf a number.
      assert.deepEqual(Object.keys(m.adoption.accountsSimpleModeHidden), SIMPLE_MODE_FEATURES);
    });

    await t.test('a legacy account with NO tenantId is resolved to the default tenant', async () => {
      /* No fixture in the suite expresses this shape, because every account the
         app creates carries a tenantId (#136) — so the two backends' fallbacks
         are the kind of branch that agrees with any implementation until
         somebody writes it down
         (.claude/rules/defaulted-account-fields-need-a-legacy-shape-spec.md).
         They are NOT the same expression: the JSON side reads
         `u.tenantId || DEFAULT_TENANT`, the SQL side
         `coalesce(nullif(data->>'tenantId', ''), 'default')` — the `nullif` is
         what makes an empty string behave like an absent key, which `coalesce`
         alone would not. */
      const mid = await repo.instanceMetrics();
      await repo.createUser({ ...userFields(), tenantId: undefined });
      const orphan = await repo.instanceMetrics();
      assert.equal(orphan.adoption.accountsWithoutRound - mid.adoption.accountsWithoutRound, 1,
        'a tenantless account must read as roundless while no default-tenant round exists');

      // Give the DEFAULT tenant a round, and the same account must flip to
      // settled — which only happens if both backends resolved it to 'default'.
      await repo.createRound('default', { name: 'Alt', members: ['Ann'] });
      const settled = await repo.instanceMetrics();
      assert.equal(settled.adoption.accountsWithoutRound, orphan.adoption.accountsWithoutRound - 1,
        'the tenantless account did not resolve to the default tenant');
    });

    await t.test('ADMIN_EXCLUDE_TENANTS removes a tenant from the card only', async () => {
      const tn = `ex-${Math.random().toString(16).slice(2)}`;
      const r = await repo.createRound(tn, { name: 'Ausgenommen', members: ['Ann'] });
      await repo.setChallenge(tn, r.id, { challenge: CHALLENGE, history: [] });
      await repo.setDrawBoost(tn, r.id, true);
      await repo.setMeasuredPlaytime(tn, r.id, true);
      await repo.createRoundInviteLink({ roundId: r.id, ownerTenantId: tn });
      const eins = await repo.createGame(tn, r.id, gameFields({ title: 'Eins', image: '/uploads/e.webp' }));
      await repo.updateGame(tn, r.id, eins.id, { purchasePrice: { amount: 1999, currency: 'EUR' } });
      const sx = await repo.createSession(tn, r.id, {
        gameIds: [eins.id], votes: {}, createdAt: daysAgo(1), finished: true, winnerIds: ['m1'],
        chosenGameId: eins.id, scores: { m1: 12 }, automa: { name: 'Bot' },
      });
      await repo.setSessionVerdict(tn, r.id, sx.id, r.members[0].id, eins.id, 3);
      await repo.createRoundMessage(tn, r.id, { authorUserId: 'u-ex', text: 'x', at: new Date().toISOString() });
      await repo.createRoundMessage(tn, r.id, {
        authorUserId: 'u-ex', text: 'x', at: new Date().toISOString(), sessionId: sx.id,
      });
      const exUser = await repo.createUser({
        ...userFields(), tenantId: tn, bgStats: true, design: 'klassisch',
        designChooserSeen: '2026-09-22', emailVerified: true,
      });
      await repo.createPriceWatch(exUser.id, watchFields(`4${Math.floor(Math.random() * 1e8)}`));

      const plain = await repo.instanceMetrics();
      /* With the variable unset each Konten twin (#1480) equals its
         instance-wide figure — the property that makes the twins look like a
         no-op, and the baseline the exclusion below must break. */
      assert.equal(plain.adoption.accountsTotal, plain.accounts.total);
      assert.equal(plain.adoption.accountsVerified, plain.accounts.verified);
      process.env.ADMIN_EXCLUDE_TENANTS = tn;
      let hidden;
      try {
        hidden = await repo.instanceMetrics();
      } finally {
        delete process.env.ADMIN_EXCLUDE_TENANTS;
      }

      for (const key of ['roundsTotal', 'gamesTotal', 'sessionsTotal', 'accountsTotal',
        'accountsVerified',
        'roundsWithChat', 'roundsWithChallenge', 'roundsWithActiveChallenge', 'roundsWithDrawBoost',
        'roundsWithMeasuredPlaytime',
        'roundsWithInviteLink', 'sessionsWithComment', 'sessionsWithVerdicts', 'accountsWithPriceWatch',
        'gamesWithPurchasePrice', 'accountsWithBgStats',
        'sessionsWithPoints', 'sessionsWithAutoma']) {
        assert.equal(plain.adoption[key] - hidden.adoption[key], 1, `${key} was not excluded`);
      }
      assert.equal(plain.adoption.funnel.played - hidden.adoption.funnel.played, 1);
      assert.equal(plain.adoption.lastWeek.messages - hidden.adoption.lastWeek.messages, 2);
      assert.equal(plain.adoption.roundsByFinished.one - hidden.adoption.roundsByFinished.one, 1);
      assert.equal(plain.designAdoption.byDesign.klassisch - hidden.designAdoption.byDesign.klassisch, 1,
        'the design tile divides by accountsTotal on the same card and must follow it');

      /* …and NOTHING outside that card moves. lib/public-stats.js reads
         `content` for the public landing counters, and an operator hidden from
         `peaks` would be blind to the quota they are about to hit. */
      assert.deepEqual(hidden.content, plain.content);
      assert.deepEqual(hidden.rounds, plain.rounds);
      assert.deepEqual(hidden.accounts, plain.accounts);
      assert.deepEqual(hidden.peaks, plain.peaks);
    });
  });

  /* ------------- storage-facing globals (#941) ------------------------------ */

  test('referencedImages is the UNION of game covers and account avatars', async () => {
    /* One method, not two the caller has to remember to combine — an orphan
       report built from half the references would name live objects as
       deletable, which is the one way that feature could do harm. */
    const tenant = `ref-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Bilder', members: ['Ann'] });
    await repo.createGame(tenant, round.id, gameFields({ title: 'Mit Cover', image: '/uploads/cover-x.webp' }));
    // A hotlink rides along exactly as listGameImages returns it: the caller
    // filters to /uploads/, and a union that dropped them would be a second
    // place that has to know the difference.
    await repo.createGame(tenant, round.id, gameFields({ title: 'Hotlink', image: 'https://cf.geekdo-images.com/y.jpg' }));
    const user = await repo.createUser({
      ...userFields(), tenantId: tenant, avatar: '/uploads/avatar-x.webp',
    });
    await repo.createUser({ ...userFields(), tenantId: `${tenant}-2`, avatar: null });

    const refs = await repo.referencedImages();
    assert.ok(refs.includes('/uploads/cover-x.webp'), 'a game cover is missing');
    assert.ok(refs.includes('/uploads/avatar-x.webp'), 'an account avatar is missing');
    assert.ok(refs.includes('https://cf.geekdo-images.com/y.jpg'), 'a hotlink must ride along');
    assert.equal(refs.includes(null), false);
    assert.equal(refs.length, new Set(refs).size, 'the union must be deduplicated');
    assert.ok(user);
  });

  /* ------------------------- session photos (#1774) ------------------------ */
  /* The photo is a key in the session's blob; everything below is about the one
     place its object key lives going away, and about the operator surfaces that
     must see it. A fresh random tenant per case keeps the instance-wide reads
     (owner lookup, references, metrics) independent of every other case. */
  const photoTenant = () => `ph-${Math.random().toString(16).slice(2)}`;
  async function photoRound(tn, name = 'Fotos') {
    const round = await repo.createRound(tn, { name, members: ['Ann'] });
    const g = await repo.createGame(tn, round.id, gameFields({ title: 'Catan' }));
    const played = await repo.createSession(tn, round.id, {
      gameIds: [g.id], votes: {}, done: true, chosenGameId: g.id, finished: true, winnerIds: [],
      createdAt: new Date().toISOString(),
    });
    return { round, g, played };
  }

  test('setSessionPhoto sets, replaces and clears — only on a played session', async () => {
    const tn = photoTenant();
    const { round, g, played } = await photoRound(tn);
    const open = await repo.createSession(tn, round.id, { gameIds: [g.id], votes: {}, createdAt: new Date().toISOString() });

    assert.equal(await repo.setSessionPhoto(tn, round.id, open.id, '/uploads/p0.webp'), 'not_played');
    assert.equal(await repo.setSessionPhoto(tn, round.id, 'nope', '/uploads/p0.webp'), null);
    assert.equal(await repo.setSessionPhoto(OTHER, round.id, played.id, '/uploads/p0.webp'), null, 'another tenant');

    const first = await repo.setSessionPhoto(tn, round.id, played.id, '/uploads/p1.webp');
    assert.equal(first.previous, null);
    assert.equal(first.session.photo, '/uploads/p1.webp');
    const second = await repo.setSessionPhoto(tn, round.id, played.id, '/uploads/p2.webp');
    assert.equal(second.previous, '/uploads/p1.webp', 'the replaced path is handed back');
    assert.equal((await repo.getSession(tn, round.id, played.id)).photo, '/uploads/p2.webp');
    assert.equal(await repo.countSessionPhotos(tn), 1);
    assert.equal(await repo.countSessionPhotos(OTHER) >= 0, true);

    // Clearing is allowed in any state and leaves the key ABSENT on both backends.
    const cleared = await repo.setSessionPhoto(tn, round.id, played.id, null);
    assert.equal(cleared.previous, '/uploads/p2.webp');
    assert.equal('photo' in (await repo.getSession(tn, round.id, played.id)), false);
    assert.equal(await repo.countSessionPhotos(tn), 0);
    assert.equal(typeof await repo.countSessionPhotos(tn), 'number');
  });

  test('deleteSession and deleteRound hand the photo path back', async () => {
    const tn = photoTenant();
    const a = await photoRound(tn, 'Eins');
    await repo.setSessionPhoto(tn, a.round.id, a.played.id, '/uploads/del-s.webp');
    assert.deepEqual(await repo.deleteSession(tn, a.round.id, a.played.id), { images: ['/uploads/del-s.webp'] });

    const b = await photoRound(tn, 'Zwei');
    await repo.setSessionPhoto(tn, b.round.id, b.played.id, '/uploads/del-r.webp');
    assert.deepEqual(await repo.deleteRound(tn, b.round.id), { images: ['/uploads/del-r.webp'] });
  });

  test('a game delete or move hands back the photos of sessions it emptied or un-played', async () => {
    const tn = photoTenant();
    const { round, g, played } = await photoRound(tn);
    // A second session holding TWO games, played on Catan: it survives the
    // delete, but its result — and with it the photo — goes.
    const other = await repo.createGame(tn, round.id, gameFields({ title: 'Azul' }));
    const both = await repo.createSession(tn, round.id, {
      gameIds: [g.id, other.id], votes: {}, done: true, chosenGameId: g.id, finished: true, winnerIds: [],
      createdAt: new Date().toISOString(),
    });
    await repo.setSessionPhoto(tn, round.id, played.id, '/uploads/emptied.webp');
    await repo.setSessionPhoto(tn, round.id, both.id, '/uploads/unplayed.webp');
    await repo.retireGame(tn, round.id, g.id, true);

    const res = await repo.deleteGame(tn, round.id, g.id);
    assert.deepEqual(res.photos.slice().sort(), ['/uploads/emptied.webp', '/uploads/unplayed.webp']);
    const kept = await repo.getSession(tn, round.id, both.id);
    assert.equal(kept.finished, false);
    assert.equal('photo' in kept, false, 'the un-played session lost its photo key');

    // The move path scrubs the same way.
    const m = await photoRound(tn, 'Quelle');
    const dst = await repo.createRound(tn, { name: 'Ziel', members: ['Bo'] });
    await repo.setSessionPhoto(tn, m.round.id, m.played.id, '/uploads/moved.webp');
    const moved = await repo.moveGames(tn, m.round.id, dst.id, null, [m.g.id]);
    assert.deepEqual(moved.photos, ['/uploads/moved.webp']);
  });

  test('the operator surfaces see a session photo: owner, takedown, references, summary, erasure', async () => {
    const tn = photoTenant();
    const { round, played } = await photoRound(tn, 'Moderiert');
    await repo.setSessionPhoto(tn, round.id, played.id, '/uploads/op.webp');

    const owner = await repo.findImageOwner('/uploads/op.webp');
    assert.deepEqual(
      { kind: owner.kind, tenantId: owner.tenantId, roundId: owner.roundId, roundName: owner.roundName, sessionId: owner.sessionId },
      { kind: 'session', tenantId: tn, roundId: round.id, roundName: 'Moderiert', sessionId: played.id },
    );
    assert.ok((await repo.referencedImages()).includes('/uploads/op.webp'),
      'an unlisted photo would be offered to the operator as a deletable orphan');
    assert.ok((await repo.tenantSummary(tn)).images.includes('/uploads/op.webp'));

    assert.equal(await repo.takedownImage('/uploads/op.webp'), 1);
    assert.equal('photo' in (await repo.getSession(tn, round.id, played.id)), false);
    assert.equal(await repo.findImageOwner('/uploads/op.webp'), null);

    // Erasure collects a photo with the tenant's covers.
    const tn2 = photoTenant();
    const user = await repo.createUser({ ...userFields(), tenantId: tn2 });
    const e = await photoRound(tn2, 'Weg');
    await repo.setSessionPhoto(tn2, e.round.id, e.played.id, '/uploads/erased.webp');
    const out = await repo.eraseAccount(user.id);
    assert.ok(out.images.includes('/uploads/erased.webp'));
  });

  test('the metrics count photos of played sessions and the fullest tenant', async () => {
    const before = await repo.instanceMetrics();
    const tn = photoTenant();
    const { round, played } = await photoRound(tn);
    const again = await repo.createSession(tn, round.id, {
      gameIds: played.gameIds, votes: {}, done: true, chosenGameId: played.chosenGameId,
      finished: true, winnerIds: [], createdAt: new Date().toISOString(),
    });
    await repo.setSessionPhoto(tn, round.id, played.id, '/uploads/m1.webp');
    await repo.setSessionPhoto(tn, round.id, again.id, '/uploads/m2.webp');
    const after = await repo.instanceMetrics();
    assert.equal(after.adoption.funnel.photo - before.adoption.funnel.photo, 2);
    assert.ok(after.peaks.photosPerTenant >= 2);
    assert.equal(typeof after.peaks.photosPerTenant, 'number');
  });

  test('databaseSize answers a number of bytes, or null — never a string', async () => {
    // pg hands bigint back as a STRING; a missing Number() would make this
    // backend answer '8384512' where the JSON one answers a number.
    const n = await repo.databaseSize();
    assert.ok(n === null || typeof n === 'number', `databaseSize returned ${typeof n}`);
    if (n !== null) assert.ok(n > 0, 'a store that exists occupies something');
  });

  /* --------------------- Public game aggregates (#564) ----------------------- */
  /*
   * Every case here uses a provider external id UNIQUE TO ITSELF, so the shared
   * store cannot let one case's rows show up in another's row. That also makes
   * every assertion absolute rather than a delta: the aggregate is keyed by the
   * provider link, so a private id yields a private row.
   */
  test('publicGameAggregates groups by provider link, not by title', async (t) => {
    /* Thursday 2026-08-13, 14:00 Berlin. Since #964 the play windows are
       CALENDAR periods, so NOW's weekday is load-bearing for the `daysAgo(1)`
       fixtures below: Wednesday the 12th is two days into the week that began on
       Monday the 10th. Moving NOW to a Monday or Tuesday would push them into
       the previous week and break cases that are not about windows at all. */
    const NOW = '2026-08-13T12:00:00.000Z';
    const daysAgo = (n) => new Date(Date.parse(NOW) - n * 86400000).toISOString();
    const rowFor = async (externalId) => (await repo.publicGameAggregates(NOW))
      .find((r) => r.externalId === externalId) || null;
    const bgg = (externalId, over = {}) => gameFields({
      source: { provider: 'bgg', externalId, url: null }, ...over,
    });

    await t.test('two tenants owning the same game are ONE row with two owners', async () => {
      const id = uniq();
      const t1 = `pga-${uniq()}`;
      const t2 = `pga-${uniq()}`;
      const r1 = await repo.createRound(t1, { name: 'A', members: ['Ann'] });
      const r2 = await repo.createRound(t2, { name: 'B', members: ['Bo'] });
      // Deliberately DIFFERENT titles for the same provider game: grouping must
      // key on the link, and the titles are what a user typed.
      await repo.createGame(t1, r1.id, bgg(id, { title: 'Die Siedler' }));
      await repo.createGame(t2, r2.id, bgg(id, { title: 'catan (2. Auflage)' }));

      const row = await rowFor(id);
      assert.equal(row.owners, 2);
      assert.equal(row.shelves, 2, 'two accounts, one round each — two shelves');
      assert.equal(row.provider, 'bgg');
      // No user-authored field may ride along; the caller resolves the name.
      assert.deepEqual(Object.keys(row).sort(),
        ['externalId', 'owners', 'plays', 'provider', 'ratings', 'shelves']);
    });

    await t.test('one account with two rounds is TWO shelves but ONE owner', async () => {
      /*
       * The card displays `shelves` and is gated on `owners` (#564): a family
       * running several rounds really does have the game on several shelves, and
       * saying so is honest — but it must not be able to reach the podium on its
       * own, which is what the separate account count is for.
       */
      const id = uniq();
      const tenant = `pga-${uniq()}`;
      const r1 = await repo.createRound(tenant, { name: 'Familie', members: ['Ann'] });
      const r2 = await repo.createRound(tenant, { name: 'Freitag', members: ['Ann'] });
      await repo.createGame(tenant, r1.id, bgg(id));
      await repo.createGame(tenant, r2.id, bgg(id));

      const row = await rowFor(id);
      assert.equal(row.shelves, 2, 'it really is on two shelves');
      assert.equal(row.owners, 1, 'but only one account owns it');
    });

    await t.test('a game with no provider link produces no row at all', async () => {
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'C', members: ['Ann'] });
      const game = await repo.createGame(tenant, round.id, gameFields({ title: 'Handgetippt' }));
      const rows = await repo.publicGameAggregates(NOW);
      assert.ok(!rows.some((r) => r.externalId === game.id));
      // And nothing in the payload carries the typed title anywhere.
      assert.ok(!JSON.stringify(rows).includes('Handgetippt'));
    });

    await t.test('a WISH is not owned; retired and completed games still are', async () => {
      const owned = uniq();
      const wished = uniq();
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'D', members: ['Ann'] });
      const game = await repo.createGame(tenant, round.id, bgg(owned));
      await repo.createGame(tenant, round.id, bgg(wished, { wish: true }));
      await repo.retireGame(tenant, round.id, game.id, true);

      assert.equal((await rowFor(owned)).owners, 1, 'a retired game is still owned');
      assert.equal(await rowFor(wished), null, 'a wish has no owner, so it has no row');
    });

    await t.test('plays land in the CALENDAR week/month/year the evening STARTED in', async () => {
      /*
       * NOW is Thursday 2026-08-13, 14:00 Berlin (#964). Its three boundaries:
       *   week  Monday 2026-08-10 00:00 CEST = 2026-08-09T22:00Z
       *   month        2026-08-01 00:00 CEST = 2026-07-31T22:00Z
       *   year         2026-01-01 00:00 CET  = 2025-12-31T23:00Z
       *
       * Every fixture below is an ABSOLUTE instant placed within an hour of one
       * of those, not a `daysAgo` offset — a fixture measured in days back is
       * satisfied by the rolling windows this replaced, which is precisely the
       * bug. Each pair straddles one boundary, so a window off by even an hour
       * (a DST slip) moves a count.
       *
       * The two stamps are deliberately on OPPOSITE sides of those boundaries
       * (#1059). They used to be identical for every row here, which made the
       * case green whichever field the aggregate bucketed on — so it survived
       * the bug it looks like it covers. `finishedAt` is rewritten by every
       * winner-chip re-POST, so each row below is "an evening that happened
       * then, corrected later": reading it instead of `createdAt` reads
       * 3 / 4 / 6 rather than 1 / 3 / 5.
       */
      const id = uniq();
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'E', members: ['Ann'] });
      const game = await repo.createGame(tenant, round.id, bgg(id));
      const play = async (createdAt, finishedAt, over = {}) => repo.createSession(tenant, round.id, {
        gameIds: [game.id], votes: {}, createdAt,
        finished: true, finishedAt, chosenGameId: game.id, ...over,
      });

      // Wednesday, this week — settled again today.
      await play('2026-08-12T09:00:00.000Z', '2026-08-13T11:00:00.000Z');
      // Sun 23:00 Berlin, one hour BEFORE the week began — settled on Wednesday.
      await play('2026-08-09T21:00:00.000Z', '2026-08-12T09:00:00.000Z');
      // Aug 1st, 00:30 Berlin — inside this month, corrected today.
      await play('2026-07-31T22:30:00.000Z', '2026-08-13T11:00:00.000Z');
      // Jul 31st, 23:00 Berlin — the previous month, settled in August.
      await play('2026-07-31T21:00:00.000Z', '2026-08-01T09:00:00.000Z');
      // Jan 1st, 00:30 Berlin — inside this year, settled a few days later.
      await play('2025-12-31T23:30:00.000Z', '2026-01-05T10:00:00.000Z');
      // Dec 31st, 23:00 Berlin — the previous year, settled in January.
      await play('2025-12-31T22:00:00.000Z', '2026-01-02T10:00:00.000Z');
      /* A row with NO usable stamp — the case that decides whether dropping the
         `finishedAt` fallback may take `|| ''` with it (#1059). It must stay out
         of all three calendar windows and still count in `all`, whose cutoff is
         the empty string.

         Discriminating on the JSON side ONLY, measured: `String(s.createdAt)`
         without the fallback yields the string `"null"`, which sorts ABOVE every
         ISO instant, so the row lands in all three windows (week reads 2). The
         SQL `coalesce` is belt-and-braces by comparison — a bare NULL comparison
         inside the FILTER excludes the row just the same, and dropping it keeps
         this case green. It stays because the two expressions are meant to be
         readable as one rule. */
      await play(null, null);
      // Neither of these is a play: one never finished, one settled on nothing.
      // (The unfinished one IS a lift play — see the end of this case.)
      await play('2026-08-12T10:00:00.000Z', '2026-08-12T10:00:00.000Z', { finished: false });
      await play('2026-08-12T10:00:00.000Z', '2026-08-12T10:00:00.000Z', { chosenGameId: null });
      // A cancelled session carrying a chosen game — a blob the routes refuse to
      // produce, which is why `playCounts` guards it anyway. Nothing counts it.
      await play('2026-08-12T10:00:00.000Z', null, { finished: false, cancelled: true });

      const row = await rowFor(id);
      assert.equal(row.plays.week.count, 1, 'only Wednesday; the Sunday-23:00 evening is the week before, however late it was settled');
      assert.equal(row.plays.month.count, 3, 'the periods nest, and the 1st at 00:30 Berlin is in');
      assert.equal(row.plays.year.count, 5, 'Dec 31st 23:00 Berlin is last year, Jan 1st 00:30 is not');
      assert.equal(row.plays.year.tenants, 1, 'one group playing five times is still one group');
      /* The ALL-TIME count (#928), which feeds the Discover podium's play lift.
         The two 2025 plays are what makes this discriminating: they are
         invisible to the year window, so an `all` wired to `year` — the
         plausible slip, and the one that would make the public number sag for a
         game that had a quiet year — reads 5 here rather than 7. The two backends spell it
         differently (an empty-string cutoff in the window loop, a bare
         `count(*)` in SQL), which is exactly why it is pinned in the contract. */
      assert.equal(row.plays.all.count, 7, 'every finished play, however old — the stamp-less row included');
      assert.equal(row.plays.all.tenants, 1);
      /* The LIFT count (#1329) is the Regal's `playCounts`: every non-cancelled
         session with a chosen game, FINISHED OR NOT. So it is `all` plus the
         open evening — 8, not 7 — and the cancelled one stays out. This is the
         pair that tells the two definitions apart, and the one that failed on
         Postgres while its plays read filtered `finished` in the WHERE. */
      assert.equal(row.plays.lift.count, 8, 'the open evening is a play on the shelf; the cancelled one is not');
      assert.equal(row.plays.lift.tenants, 1);
      /* The LATEST counted play per window (#1648), which orders a tie on the
         Discover play cards: equal counts, the game that got there first wins.
         It is the newest `createdAt` among the SAME finished plays the count
         admits, so three wrong readings each move it off Wednesday 09:00:
         `finishedAt` (Thursday 11:00), the unfinished evening (Wednesday
         10:00) and the cancelled one (also Wednesday 10:00). */
      for (const w of ['week', 'month', 'year', 'all']) {
        assert.equal(row.plays[w].lastAt, '2026-08-12T09:00:00.000Z', `${w}: the newest counted evening, by createdAt`);
      }
      assert.equal('lastAt' in row.plays.lift, false, 'the lift is a score input, not a card — it carries no date');
    });

    await t.test('the latest counted play is per WINDOW, and absent plays read null', async () => {
      /* One play last year and one last month: the year window's newest is the
         July evening, the week window counted nothing — so its date is null,
         not the year's. A single shared max would answer July for all four. */
      const id = uniq();
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'L', members: ['Ann'] });
      const game = await repo.createGame(tenant, round.id, bgg(id));
      const play = (createdAt) => repo.createSession(tenant, round.id, {
        gameIds: [game.id], votes: {}, createdAt,
        finished: true, finishedAt: createdAt, chosenGameId: game.id,
      });
      await play('2025-06-01T10:00:00.000Z');
      await play('2026-07-10T18:00:00.000Z');
      const row = await rowFor(id);
      assert.equal(row.plays.week.lastAt, null);
      assert.equal(row.plays.month.lastAt, null);
      assert.equal(row.plays.year.lastAt, '2026-07-10T18:00:00.000Z');
      assert.equal(row.plays.all.lastAt, '2026-07-10T18:00:00.000Z');

      // A game that is only OWNED has no play read at all on Postgres; it must
      // still carry the key, as null, like the JSON backend's fresh row.
      const owned = uniq();
      await repo.createGame(tenant, round.id, bgg(owned));
      const bare = await rowFor(owned);
      for (const w of ['week', 'month', 'year', 'all']) assert.equal(bare.plays[w].lastAt, null, w);
    });

    await t.test('the lift count spreads over tenants and never needs a finished play', async () => {
      /* A game played only in OPEN sessions: the finished-only counts are all
         zero, so on Postgres the grouped read yields a row whose every FILTER
         but the lift one is empty — the shape a WHERE on `finished` would have
         dropped entirely. */
      const id = uniq();
      const t1 = `pga-${uniq()}`;
      const t2 = `pga-${uniq()}`;
      for (const tenant of [t1, t2]) {
        const round = await repo.createRound(tenant, { name: 'L', members: ['Ann'] });
        const game = await repo.createGame(tenant, round.id, bgg(id));
        await repo.createSession(tenant, round.id, {
          gameIds: [game.id], votes: {}, createdAt: daysAgo(1),
          finished: false, finishedAt: null, chosenGameId: game.id,
        });
      }
      const row = await rowFor(id);
      assert.equal(row.plays.lift.count, 2);
      assert.equal(row.plays.lift.tenants, 2);
      assert.equal(row.plays.all.count, 0, 'the most-played counts stay finished-only');
      assert.equal(row.plays.week.count, 0);
    });

    await t.test('ratings bin into tiles across sessions, people and tenants', async () => {
      const id = uniq();
      const t1 = `pga-${uniq()}`;
      const t2 = `pga-${uniq()}`;
      const r1 = await repo.createRound(t1, { name: 'F', members: ['Ann', 'Bo'] });
      const r2 = await repo.createRound(t2, { name: 'G', members: ['Cy', 'Dee'] });
      const g1 = await repo.createGame(t1, r1.id, bgg(id));
      const g2 = await repo.createGame(t2, r2.id, bgg(id));
      const [ann, bo] = (await repo.getRound(t1, r1.id)).members;
      const [cy, dee] = (await repo.getRound(t2, r2.id)).members;

      await repo.createSession(t1, r1.id, {
        gameIds: [g1.id], createdAt: daysAgo(1),
        votes: {
          [ann.id]: { [g1.id]: { rating: 5 } },
          /* The LEGACY shapes, and the reason this fixture still carries them
             after #909 removed the retirement vote: the JSON backend reads
             `vote.rating` in JS while Postgres reads it in SQL that cannot
             require anything, so this is the only place the two spellings of
             one rule are compared. The rewrite (the Knex migration and
             scripts/migrate-retire-votes.js) does not reach an instance that
             has not run it, and the outgoing container of a zero-downtime
             deploy can write one after it has — so both backends have to agree
             about a row nobody writes any more.

             A retire-ONLY vote carries no rating and is therefore not a vote at
             all. That is the loss the migration exists to prevent, and pinning
             it here is what makes the cost of skipping the migration a stated
             fact rather than an assumption. */
          [bo.id]: { [g1.id]: { rating: null, retire: true } },
        },
      });
      await repo.createSession(t2, r2.id, {
        gameIds: [g2.id], createdAt: daysAgo(1),
        votes: {
          [cy.id]: { [g2.id]: { rating: 2 } },
          /* The legacy contradiction. #797 let the flag win (tile 0); #909
             reverses that, so this is a 4 — which is visible here as a BUCKET
             rather than as an arithmetic coincidence, and is exactly the
             comparison a sum could satisfy by luck. */
          [dee.id]: { [g2.id]: { rating: 4, retire: true } },
          /* A 0 is no longer a tile at all: it was the trash rung between #797
             and #909 and is now off the scale, so both backends must skip it.
             The JS side does it in `tileValue`, the SQL in `in (1,2,3,4,5)`. */
          'stray-1': { [g2.id]: { rating: 0 } },
        },
      });
      // An evening that drew the game and admitted NO rating for it (#1721):
      // it must not become a rated evening, in either backend.
      await repo.createSession(t1, r1.id, {
        gameIds: [g1.id], createdAt: daysAgo(1),
        votes: { [bo.id]: { [g1.id]: { rating: null } } },
      });

      const row = await rowFor(id);
      assert.equal(row.ratings.count, 3, 'a vote with no rating is not a vote');
      // Ann's 5, Cy's 2 and Dee's 4 — the flag beside Dee's is ignored, Bo's
      // rating-less row and the stray 0 contribute nothing, and tile 0 is a
      // permanent hole (#909).
      assert.deepEqual(row.ratings.tiles, [0, 0, 1, 0, 1, 1]);
      assert.equal(row.ratings.tenants, 2);
      // `count` is not an independent number — it must be the total of the
      // buckets, or a floor could admit a row the score cannot be computed for.
      assert.equal(row.ratings.tiles.reduce((a, b) => a + b, 0), row.ratings.count);
      /* And the reason this is asserted rather than assumed: the score is
         computed from these buckets in JS (lib/public-stats.js) precisely so the
         curve is not restated in SQL, so a drifted bucket is a wrong number on
         the logged-out landing page and nowhere else. */
      // The 2 is worth 0 on the curve since #1706 (it was 1).
      assert.equal(scoreTally(row.ratings.tiles).score, (0 + 4 + 5) / 3);
      /* One histogram per RATED evening (#1721), in the shared canonical order:
         Ann's 5 alone, then Cy's 2 + Dee's 4 together — they rated on one
         evening, so they are ONE entry, not two. The unrated third evening
         contributes nothing. The shelf score folds these, so a backend that
         grouped by game instead of by session would print a different number on
         the landing page with every count above still right. */
      assert.deepEqual(row.ratings.evenings, [[0, 0, 0, 0, 0, 1], [0, 0, 1, 0, 1, 0]]);
    });

    await t.test('a vote naming a game in ANOTHER round is ignored, not credited', async () => {
      /*
       * Game ids are globally unique, so a malformed votes blob can name a real
       * game that belongs to a different round. The JSON backend cannot credit
       * it — it only ever looks an id up in its own round's shelf — and the
       * Postgres read has to agree, or the two backends diverge on precisely the
       * input nobody writes a fixture for.
       */
      const mine = uniq();
      const theirs = uniq();
      const tenant = `pga-${uniq()}`;
      const r1 = await repo.createRound(tenant, { name: 'J', members: ['Ann'] });
      const r2 = await repo.createRound(tenant, { name: 'K', members: ['Bo'] });
      const g1 = await repo.createGame(tenant, r1.id, bgg(mine));
      const g2 = await repo.createGame(tenant, r2.id, bgg(theirs));
      const [ann] = (await repo.getRound(tenant, r1.id)).members;

      await repo.createSession(tenant, r1.id, {
        gameIds: [g1.id], createdAt: daysAgo(1),
        // The second entry points at r2's game from r1's session.
        votes: { [ann.id]: { [g1.id]: { rating: 3 }, [g2.id]: { rating: 5 } } },
        finished: true, finishedAt: daysAgo(1), chosenGameId: g2.id,
      });

      assert.equal((await rowFor(mine)).ratings.count, 1, 'the in-round vote still counts');
      const other = await rowFor(theirs);
      assert.equal(other.ratings.count, 0, 'the cross-round vote must not be credited');
      assert.equal(other.plays.week.count, 0, 'nor a cross-round chosenGameId as a play');
      assert.equal(other.plays.lift.count, 0, 'nor as a lift play');
    });

    await t.test('a demo tenant contributes to nothing', async () => {
      const id = uniq();
      const real = `pga-${uniq()}`;
      const demo = `demo-${uniq()}`;
      const rr = await repo.createRound(real, { name: 'H', members: ['Ann'] });
      const dr = await repo.createRound(demo, { name: 'Demo', members: ['Gast'] });
      const rg = await repo.createGame(real, rr.id, bgg(id));
      const dg = await repo.createGame(demo, dr.id, bgg(id));
      const [gast] = (await repo.getRound(demo, dr.id)).members;
      await repo.createSession(demo, dr.id, {
        gameIds: [dg.id], createdAt: daysAgo(1), finished: true, finishedAt: daysAgo(1),
        chosenGameId: dg.id, votes: { [gast.id]: { [dg.id]: { rating: 5 } } },
      });
      // One real play so the row exists at all and the assertion is about the
      // demo being absent, not about the row being missing.
      await repo.createSession(real, rr.id, {
        gameIds: [rg.id], createdAt: daysAgo(1), finished: true, finishedAt: daysAgo(1),
        chosenGameId: rg.id, votes: {},
      });

      const row = await rowFor(id);
      assert.equal(row.owners, 1, 'the demo shelf must not count as an owner');
      assert.equal(row.plays.week.count, 1, 'the demo night must not count as a play');
      assert.equal(row.plays.lift.count, 1, 'nor as a lift play');
      assert.equal(row.ratings.count, 0, 'the demo rating must not count');
    });

    await t.test('every number really is a number, on both backends', async () => {
      const id = uniq();
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'I', members: ['Ann'] });
      await repo.createGame(tenant, round.id, bgg(id));
      const row = await rowFor(id);
      // Swept rather than hand-listed: half of any such list is vacuous, and the
      // field that would catch a dropped ::int cast is the one nobody adds.
      for (const [name, value] of Object.entries(row.plays)) {
        assert.equal(typeof value.count, 'number', `plays.${name}.count`);
        assert.equal(typeof value.tenants, 'number', `plays.${name}.tenants`);
      }
      for (const field of ['count', 'tenants']) {
        assert.equal(typeof row.ratings[field], 'number', `ratings.${field}`);
      }
      // Six separate ::int casts since #914, i.e. six chances to hand a string
      // back — and `scoreTally` rejects a non-integer bucket silently, so a
      // dropped cast would empty the public podium rather than throw.
      assert.equal(row.ratings.tiles.length, 6);
      row.ratings.tiles.forEach((n, i) => assert.equal(typeof n, 'number', `ratings.tiles[${i}]`));
      // The per-evening histograms carry the same six casts (#1721). This
      // fixture rates nothing, so it only pins the array; the strict deepEqual
      // in "ratings bin into tiles" is what rejects a string bucket there.
      assert.ok(Array.isArray(row.ratings.evenings));
      row.ratings.evenings.forEach((h, e) => {
        assert.equal(h.length, 6);
        h.forEach((n, i) => assert.equal(typeof n, 'number', `ratings.evenings[${e}][${i}]`));
      });
      assert.equal(typeof row.owners, 'number');
    });

    await t.test('a verdict is a rating, and replaces its seat share of the lift play (#1838)', async () => {
      const id = uniq();
      const tenant = `pga-${uniq()}`;
      const round = await repo.createRound(tenant, { name: 'V', members: ['Ann', 'Bo', 'Cy', 'Di'] });
      const game = await repo.createGame(tenant, round.id, bgg(id));
      const [m1, m2, m3, m4] = round.members.map((m) => m.id);
      const votes = { [m1]: { [game.id]: { rating: 5 } }, [m2]: { [game.id]: { rating: 5 } },
        [m3]: { [game.id]: { rating: 4 } }, [m4]: { [game.id]: { rating: 4 } } };
      const s = await repo.createSession(tenant, round.id, {
        createdAt: daysAgo(1), gameIds: [game.id], votes, chosenGameId: game.id, chosenAt: daysAgo(1),
        finished: true, finishedAt: daysAgo(1), winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      });
      const before = await rowFor(id);
      assert.equal(before.plays.lift.sum, 5, 'with no verdict a play is a pick');
      await repo.setSessionVerdict(tenant, round.id, s.id, m1, game.id, 1);
      const row = await rowFor(id);
      assert.equal(row.plays.lift.count, 1);
      assert.equal(row.plays.lift.sum, 3, 'one „gar nicht" of four seats: (−3 + 3·5) / 4');
      assert.equal(row.ratings.count, 5, 'four votes and one verdict');
      assert.equal(row.ratings.tiles[1], 1);
      assert.deepEqual(row.ratings.evenings, [[0, 0, 0, 0, 2, 2]], 'the evening stays the votes alone');
    });
  });

  // The suite shares one store across cases, so assert on the delta, not on an
  // absolute count — other tests have already created users by now.
  test('publicPlayHistory returns one row per finished, linked, dated play before the cutoff (#1732)', async () => {
    /* The raw material of Discover's past winners: both backends must admit
       exactly the plays publicGameAggregates' period counts admit, and stop at
       the cutoff, so a past week's winner is decided by the same definition its
       live card used. Unique ids per case; the store is shared. */
    const id = uniq();
    const other = uniq();
    const tenant = `pph-${uniq()}`;
    const round = await repo.createRound(tenant, { name: 'H', members: ['Ann'] });
    const game = await repo.createGame(tenant, round.id, gameFields({
      source: { provider: 'bgg', externalId: id, url: null },
    }));
    const typed = await repo.createGame(tenant, round.id, gameFields({ title: 'Handgetippt' }));
    const play = (createdAt, over = {}) => repo.createSession(tenant, round.id, {
      gameIds: [game.id], votes: {}, createdAt,
      finished: true, finishedAt: createdAt, chosenGameId: game.id, ...over,
    });
    await play('2026-07-01T10:00:00.000Z');
    await play('2026-08-02T21:59:59.000Z');
    // At or after the cutoff: the running period, never history.
    await play('2026-08-03T22:00:00.000Z');
    // Not plays: unfinished, nothing chosen, no stamp at all.
    await play('2026-07-02T10:00:00.000Z', { finished: false });
    await play('2026-07-02T10:00:00.000Z', { chosenGameId: null });
    await play(null);
    // A hand-typed game has no provider link and so no row.
    await play('2026-07-03T10:00:00.000Z', { gameIds: [typed.id], chosenGameId: typed.id });
    // A demo tenant's play is never public material.
    const demo = `demo-${uniq()}`;
    const demoRound = await repo.createRound(demo, { name: 'D', members: ['Ann'] });
    const demoGame = await repo.createGame(demo, demoRound.id, gameFields({
      source: { provider: 'bgg', externalId: other, url: null },
    }));
    await repo.createSession(demo, demoRound.id, {
      gameIds: [demoGame.id], votes: {}, createdAt: '2026-07-04T10:00:00.000Z',
      finished: true, chosenGameId: demoGame.id,
    });

    const rows = await repo.publicPlayHistory('2026-08-03T22:00:00.000Z');
    const mine = rows.filter((r) => r.externalId === id)
      .sort((a, b) => (a.playedAt < b.playedAt ? -1 : 1));
    assert.deepEqual(mine, [
      { provider: 'bgg', externalId: id, tenant, playedAt: '2026-07-01T10:00:00.000Z' },
      { provider: 'bgg', externalId: id, tenant, playedAt: '2026-08-02T21:59:59.000Z' },
    ]);
    assert.ok(!rows.some((r) => r.externalId === other), 'demo tenants are excluded');
    assert.ok(!JSON.stringify(rows).includes('Handgetippt'));
  });

  test('listUsers returns every user for the operator account list', async () => {
    const before = await repo.listUsers();
    // userFields() mints a random e-mail; don't hardcode one, or a re-run
    // against a persistent database hits 'email_taken' and silently inserts
    // nothing.
    const u1 = await repo.createUser(userFields());
    const u2 = await repo.createUser(userFields());
    const after = await repo.listUsers();
    assert.equal(after.length, before.length + 2);
    const ids = after.map((u) => u.id);
    assert.ok(ids.includes(u1.id) && ids.includes(u2.id));
    // Full stored shape, so the route knows what it must strip before responding.
    assert.deepEqual(after.find((u) => u.id === u1.id), u1);
  });

  /* ------------------------- Guest demo accounts (#427) ---------------------- */

  test('the demo live-count and expiry-list are exact complements', async () => {
    // Both are measured as DELTAS against whatever the store already holds, so
    // the case works against a persistent database and in any file order.
    const now = new Date().toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();

    const liveBefore = await repo.countLiveDemoUsers(now);
    const expiredBefore = (await repo.listExpiredDemoUsers(now)).length;

    const live = await repo.createUser(userFields({ demo: true, demoExpiresAt: future }));
    const dead = await repo.createUser(userFields({ demo: true, demoExpiresAt: past }));
    // A demo row with NO expiry must read as expired, never as live: counted as
    // live it would hold a capacity slot forever, and never listed it would leak
    // rows indefinitely. Both backends decide this the same way.
    const broken = await repo.createUser(userFields({ demo: true, demoExpiresAt: null }));
    // Not a demo at all — the sweep keys on the flag, so this must be invisible
    // to both methods even though it is far older than any TTL.
    const real = await repo.createUser(userFields());

    assert.equal(await repo.countLiveDemoUsers(now), liveBefore + 1);
    // A count crosses the JSON-number / pg-bigint-string boundary, where the two
    // backends silently disagree unless the value is coerced.
    assert.equal(typeof (await repo.countLiveDemoUsers(now)), 'number');

    const expired = await repo.listExpiredDemoUsers(now);
    assert.equal(expired.length, expiredBefore + 2);
    assert.ok(expired.includes(dead.id));
    assert.ok(expired.includes(broken.id));
    assert.ok(!expired.includes(live.id));
    assert.ok(!expired.includes(real.id));
  });

  test('the per-IP live-demo cap counts only live demos from that exact hash', async () => {
    // #502. Deltas again, for the same reason as the case above.
    const now = new Date().toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();
    const mine = `hash-${uniq()}`;
    const theirs = `hash-${uniq()}`;

    assert.equal(await repo.countLiveDemoUsersByIp(now, mine), 0);

    await repo.createUser(userFields({ demo: true, demoExpiresAt: future, demoIpHash: mine }));
    await repo.createUser(userFields({ demo: true, demoExpiresAt: future, demoIpHash: mine }));
    // Expired: the cap must free the slot the moment the purge could take it,
    // so the two predicates stay exact complements the way the count above does.
    await repo.createUser(userFields({ demo: true, demoExpiresAt: past, demoIpHash: mine }));
    // Another source, and an unattributable mint — neither may land in `mine`.
    await repo.createUser(userFields({ demo: true, demoExpiresAt: future, demoIpHash: theirs }));
    const anon = await repo.createUser(userFields({ demo: true, demoExpiresAt: future, demoIpHash: null }));

    assert.equal(await repo.countLiveDemoUsersByIp(now, mine), 2);
    assert.equal(await repo.countLiveDemoUsersByIp(now, theirs), 1);
    // pg hands a count back as a STRING; the JSON backend answers a number.
    assert.equal(typeof (await repo.countLiveDemoUsersByIp(now, mine)), 'number');

    // An empty hash must answer 0, NEVER match the rows that stored null. Both
    // backends fence this, because counting on null would collapse every
    // unattributable visitor into one bucket that refuses the next one overall.
    assert.equal(await repo.countLiveDemoUsersByIp(now, null), 0);
    assert.equal(await repo.countLiveDemoUsersByIp(now, ''), 0);
    // …and that row is a perfectly ordinary live demo for the global ceiling.
    assert.equal((await repo.getUserById(anon.id)).demoIpHash, null);
  });

  test('demoIpHash keeps absent-key parity on a user that never had one', async () => {
    // The field is present-but-null on a demo and ABSENT on everyone else. A
    // column default or a blanket null on the Postgres side would split the two
    // backends here (.claude/rules/postgres-backend.md) — and this is the check
    // that catches it, since nothing else reads the key on a real account.
    const real = await repo.createUser(userFields());
    assert.equal('demoIpHash' in (await repo.getUserById(real.id)), false);
  });

  test('a demo account erases like any other, freeing its tenant and covers', async () => {
    // The purge job reuses eraseAccount rather than writing a second deletion
    // path, so what it relies on is pinned here rather than only over HTTP.
    const tenant = `demo-${Math.random().toString(16).slice(2)}`;
    const user = await repo.createUser(userFields({
      tenantId: tenant,
      demo: true,
      demoExpiresAt: new Date(Date.now() - 1000).toISOString(),
    }));
    const round = await repo.createRound(tenant, { name: 'Demo', members: ['A'] });
    await repo.createGame(tenant, round.id, {
      title: 'With a cover',
      minPlayers: null,
      maxPlayers: null,
      image: '/uploads/demo-cover.jpg',
    });

    const result = await repo.eraseAccount(user.id);
    assert.equal(result.rounds, 1);
    assert.deepEqual(result.images, ['/uploads/demo-cover.jpg']);
    assert.equal(await repo.getUserById(user.id), null);
    assert.deepEqual(await repo.listRounds(tenant), []);
  });

  /* ---------------------- Erasure & export (#273) ---------------------------- */
  /*
   * These use their own throwaway tenants rather than T: eraseAccount deletes
   * EVERY round of a tenant, which would pull the shared fixtures out from under
   * the rest of the suite.
   */

  test('exportTenant returns the tenant\'s rounds INCLUDING the activity feed', async () => {
    const tenant = `exp-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Exported', members: ['Ann'] });
    await repo.createGame(tenant, round.id, gameFields({ title: 'A game' }));

    const out = await repo.exportTenant(tenant);
    assert.equal(out.tenantId, tenant);
    assert.equal(out.rounds.length, 1);
    assert.equal(out.rounds[0].name, 'Exported');
    assert.equal(out.rounds[0].members[0].name, 'Ann');
    assert.equal(out.rounds[0].games[0].title, 'A game');
    // The whole point of the export vs. a snapshot: the feed is held data, so an
    // Art. 15 answer has to include it (getRound deliberately omits it, #197).
    assert.ok(Array.isArray(out.rounds[0].activities));
    assert.equal(out.rounds[0].activities.some((a) => a.type === 'game_added'), true);
    // Scoping metadata is ours, not the subject's.
    assert.equal('tenantId' in out.rounds[0], false);

    // Another tenant's rounds never ride along.
    const other = await repo.createRound(`${tenant}-x`, { name: 'Not theirs', members: ['Zoe'] });
    assert.equal((await repo.exportTenant(tenant)).rounds.some((r) => r.id === other.id), false);

    // An account with no tenant exports nothing rather than throwing.
    assert.deepEqual(await repo.exportTenant(null), { tenantId: null, rounds: [] });
  });

  test('exportAccountData returns the account\'s rows in the five global stores, mirroring erasure (#397)', async () => {
    const rand = () => Math.random().toString(16).slice(2);
    const oTenant = `expg-o-${rand()}`;
    const mTenant = `expg-m-${rand()}`;
    const owner = await repo.createUser(userFields({ tenantId: oTenant }));
    const me = await repo.createUser(userFields({ tenantId: mTenant }));
    const round = await repo.createRound(oTenant, { name: 'Shared', members: ['Ann'] });

    // Seed one row in each store the way eraseAccount enumerates them: a grant held
    // as grantee, an inbox item, an invitation addressed to me, a friendship, and a
    // feed event I authored.
    await repo.createGrant({ roundId: round.id, ownerTenantId: oTenant, userId: me.id });
    await repo.addInboxItem(me.id, { type: 'round_invitation', payload: { roundId: round.id } });
    await repo.createInvitation({ roundId: round.id, ownerTenantId: oTenant, inviterUserId: owner.id, inviteeUserId: me.id });
    const f = await repo.createFriendRequest({ requesterUserId: me.id, addresseeUserId: owner.id });
    await repo.addFeedEvent(me.id, { type: 'game_added', title: 'Azul' });

    const mine = await repo.exportAccountData(me.id, mTenant);
    // Exactly the five named keys — this is the export/erasure symmetry guard: it
    // must stay in step with the stores eraseAccount deletes (the erase tests below
    // pin the delete side), so a sixth store added to one shows up as a shape drift.
    assert.deepEqual(Object.keys(mine).sort(), ['connectedApps', 'directMessageReads', 'directMessages', 'feedEvents', 'friendships', 'grants', 'inbox', 'invitations', 'priceWatches', 'pushMutes', 'pushSubscriptions', 'quizSubmissions', 'roundMessageReads', 'roundMessages']);
    assert.equal(mine.grants.length, 1);
    assert.equal(mine.grants[0].roundId, round.id);
    assert.equal(mine.grants[0].userId, me.id);
    assert.equal(mine.invitations.length, 1);
    assert.equal(mine.invitations[0].inviteeUserId, me.id);
    assert.equal(mine.inbox.length, 1);
    assert.equal(mine.inbox[0].userId, me.id);
    assert.equal(mine.friendships.length, 1);
    assert.equal(mine.friendships[0].id, f.id);
    assert.equal(mine.feedEvents.length, 1);
    assert.equal(mine.feedEvents[0].title, 'Azul');

    // Owner-side rows come through the tenant, exactly as erasure clears them: the
    // grant and invitation SIT on the owner's round (ownerTenantId), the owner is
    // the invitation's inviter, and the friendship's addressee.
    const theirs = await repo.exportAccountData(owner.id, oTenant);
    assert.equal(theirs.grants.length, 1, 'the grant on the owner\'s round is theirs to export');
    assert.equal(theirs.invitations.length, 1);
    assert.equal(theirs.friendships.length, 1);

    // An account party to none of these exports empty arrays — keys present, shape stable.
    const bTenant = `expg-b-${rand()}`;
    const bystander = await repo.createUser(userFields({ tenantId: bTenant }));
    assert.deepEqual(await repo.exportAccountData(bystander.id, bTenant), {
      grants: [], invitations: [], inbox: [], friendships: [], feedEvents: [], priceWatches: [], quizSubmissions: [],
      roundMessages: [], roundMessageReads: [], directMessages: [], directMessageReads: [],
      pushSubscriptions: [], pushMutes: [], connectedApps: [],
    });
  });

  test('eraseAccount removes the user, cascades the tenant and reports freed images', async () => {
    const tenant = `era-${Math.random().toString(16).slice(2)}`;
    const user = await repo.createUser(userFields({ tenantId: tenant }));
    const round = await repo.createRound(tenant, { name: 'Erased', members: ['Ann'] });
    await repo.createGame(tenant, round.id, gameFields({ title: 'With cover', image: '/uploads/era1.jpg' }));
    await repo.createGame(tenant, round.id, gameFields({ title: 'No cover', image: null }));
    // A second round of the same tenant, so the cascade is proven to be
    // tenant-wide and not just "the one round".
    const second = await repo.createRound(tenant, { name: 'Also erased', members: ['Bo'] });
    await repo.createGame(tenant, second.id, gameFields({ title: 'Another', image: '/uploads/era2.jpg' }));

    // A neighbouring tenant that must survive untouched.
    const keep = `${tenant}-keep`;
    const kept = await repo.createRound(keep, { name: 'Kept', members: ['Zoe'] });

    const out = await repo.eraseAccount(user.id);
    assert.equal(out.tenantId, tenant);
    assert.equal(out.rounds, 2);
    assert.deepEqual([...out.images].sort(), ['/uploads/era1.jpg', '/uploads/era2.jpg']);

    // The identity row and every round of that tenant are gone…
    assert.equal(await repo.getUserById(user.id), null);
    assert.deepEqual(await repo.listRounds(tenant), []);
    assert.equal(await repo.getRound(tenant, round.id), null);
    // …and the children went with them (the image is no longer referenced
    // anywhere, which is what makes deleting the object safe).
    assert.equal(await repo.findImageOwner('/uploads/era1.jpg'), null);
    // …while the neighbouring tenant is untouched.
    assert.equal((await repo.getRound(keep, kept.id)).name, 'Kept');

    // Erasing again is a plain not-found, never a second cascade.
    assert.equal(await repo.eraseAccount(user.id), null);
    assert.equal(await repo.eraseAccount('nope'), null);
  });

  test('eraseAccount also removes the account\'s sharing rows (grants, invitations, inbox)', async () => {
    const oTenant = `shr-o-${Math.random().toString(16).slice(2)}`;
    const owner = await repo.createUser(userFields({ tenantId: oTenant }));
    const grantee = await repo.createUser(userFields({ tenantId: `shr-g-${Math.random().toString(16).slice(2)}` }));
    const round = await repo.createRound(oTenant, { name: 'Shared', members: ['Ann'] });

    // The grantee holds a grant, has an inbox item, and was invited.
    await repo.createGrant({ roundId: round.id, ownerTenantId: oTenant, userId: grantee.id });
    await repo.addInboxItem(grantee.id, { type: 'round_invitation', payload: { roundId: round.id } });
    await repo.createInvitation({ roundId: round.id, ownerTenantId: oTenant, inviterUserId: owner.id, inviteeUserId: grantee.id });

    // Erasing the GRANTEE clears their grant, inbox and the invite addressed to them.
    await repo.eraseAccount(grantee.id);
    assert.deepEqual(await repo.listGrantsForUser(grantee.id), []);
    assert.deepEqual(await repo.listInbox(grantee.id), []);
    assert.deepEqual(await repo.listInvitationsForRound(round.id), []);

    // Erasing the OWNER clears the grants sitting on their (now-deleted) round.
    const g2 = await repo.createUser(userFields({ tenantId: `shr-g2-${Math.random().toString(16).slice(2)}` }));
    await repo.createGrant({ roundId: round.id, ownerTenantId: oTenant, userId: g2.id });
    await repo.eraseAccount(owner.id);
    assert.deepEqual(await repo.listGrantsForRound(round.id), []);
  });

  test('eraseAccount also removes the tenant\'s vote links (#652)', async () => {
    const tenant = `vle-${Math.random().toString(16).slice(2)}`;
    const neighbour = `vln-${Math.random().toString(16).slice(2)}`;
    const user = await repo.createUser(userFields({ tenantId: tenant }));
    await repo.createUser(userFields({ tenantId: neighbour }));
    const round = await repo.createRound(tenant, { name: 'Erased', members: ['Ann'] });
    const kept = await repo.createRound(neighbour, { name: 'Kept', members: ['Bo'] });
    const mine = await repo.createSessionVoteLink({ tenantId: tenant, roundId: round.id, sessionId: 'e-1' });
    const theirs = await repo.createSessionVoteLink({ tenantId: neighbour, roundId: kept.id, sessionId: 'e-2' });

    await repo.eraseAccount(user.id);
    assert.equal(await repo.findSessionVoteLink(mine.id), null, 'an erased tenant\'s link must not survive');
    assert.ok(await repo.findSessionVoteLink(theirs.id), 'a neighbouring tenant\'s link is untouched');
  });

  test('eraseAccount also removes the account\'s friendships and feed events (#325)', async () => {
    const me = await repo.createUser(userFields({ tenantId: `frx-${Math.random().toString(16).slice(2)}` }));
    const friend = await repo.createUser(userFields({ tenantId: `frf-${Math.random().toString(16).slice(2)}` }));

    // A friendship (either side of the pair) and one of my feed events.
    const f = await repo.createFriendRequest({ requesterUserId: me.id, addresseeUserId: friend.id });
    await repo.acceptFriendRequest(f.id, friend.id);
    await repo.addFeedEvent(me.id, { type: 'game_added', title: 'Azul' });

    await repo.eraseAccount(me.id);
    // The friendship is gone for BOTH parties, and my feed events with it.
    assert.deepEqual(await repo.listFriendships(me.id), []);
    assert.deepEqual(await repo.listFriendships(friend.id), []);
    assert.deepEqual(await repo.listFeedEvents([me.id]), []);
  });

  test('eraseAccount refuses when a second account shares the tenant', async () => {
    const tenant = `shared-${Math.random().toString(16).slice(2)}`;
    const a = await repo.createUser(userFields({ tenantId: tenant }));
    const b = await repo.createUser(userFields({ tenantId: tenant }));
    const round = await repo.createRound(tenant, { name: 'Shared data', members: ['Ann'] });

    // Refusing is the point: the round data is partly the co-tenant's, and
    // cascading it would be an unrequested deletion of a third party's data.
    assert.equal(await repo.eraseAccount(a.id), 'tenant_shared');
    assert.ok(await repo.getUserById(a.id), 'the refusal must not have deleted the user');
    assert.equal((await repo.getRound(tenant, round.id)).name, 'Shared data');

    // Once the co-tenant is gone, the same call goes through.
    await repo.deleteUser(b.id);
    const out = await repo.eraseAccount(a.id);
    assert.equal(out.rounds, 1);
  });

  test('eraseAccount deletes an account that has no tenant data at all', async () => {
    const user = await repo.createUser(userFields({ tenantId: null }));
    const out = await repo.eraseAccount(user.id);
    assert.deepEqual(out, { tenantId: null, rounds: 0, images: [] });
    assert.equal(await repo.getUserById(user.id), null);
  });

  /* --------------------------- the BGG game corpus -------------------------- */
  /*
   * Global and un-scoped (issue #681): no tenant argument anywhere, which is the
   * enforcement — a handler holding only req.repo cannot reach these at all.
   */

  // Every case here uses ids of its own, because the suite may run against a
  // PERSISTENT database and replaceCorpus is wholesale: a hardcoded id would let
  // one case's dump decide another's answers.
  const corpusEntry = (n, over) => ({
    externalId: `c${n}`,
    name: `Game ${n}`,
    year: 2000 + n,
    rank: n,
    rating: 7.5,
    bayesRating: 6.9,
    usersRated: 1000 + n,
    ...over,
  });

  test('replaceCorpus stores the dump and its meta, and reports the row count', async () => {
    const out = await repo.replaceCorpus(
      [corpusEntry(1), corpusEntry(2)],
      { dumpDate: '2026-08-01', uploadedAt: '2026-08-14T10:00:00.000Z' },
    );
    assert.deepEqual(out, { rows: 2 });

    const stats = await repo.corpusStats();
    assert.equal(stats.rows, 2);
    assert.equal(stats.enriched, 0);
    assert.equal(stats.dumpDate, '2026-08-01');
    assert.equal(stats.uploadedAt, '2026-08-14T10:00:00.000Z');
    // Postgres count(*) is a bigint and comes back as a STRING unless coerced,
    // which passes a loose glance and breaks the moment the panel does
    // arithmetic on it (.claude/rules/postgres-backend.md).
    assert.equal(typeof stats.rows, 'number');
    assert.equal(typeof stats.enriched, 'number');
  });

  test('replaceCorpus REPLACES — a dropped game is gone, and nothing accumulates', async () => {
    await repo.replaceCorpus([corpusEntry(1), corpusEntry(2)], { dumpDate: 'd1', uploadedAt: 'u1' });
    await repo.replaceCorpus([corpusEntry(2)], { dumpDate: 'd2', uploadedAt: 'u2' });

    const stats = await repo.corpusStats();
    assert.equal(stats.rows, 1);
    assert.equal(stats.dumpDate, 'd2');
    const pending = await repo.listCorpusPending(10, '9999-12-31');
    assert.deepEqual(pending.map((e) => e.externalId), ['c2']);
  });

  test('a stored entry carries enrichedAt and info as NULL, never absent', async () => {
    await repo.replaceCorpus([corpusEntry(1)], { dumpDate: 'd', uploadedAt: 'u' });
    const [row] = await repo.listCorpusPending(10, '9999-12-31');
    // Absent-key parity: the JSON backend writes both keys, so Postgres must
    // assemble them too or the two backends answer differently-shaped rows.
    assert.ok('enrichedAt' in row);
    assert.ok('info' in row);
    assert.equal(row.enrichedAt, null);
    assert.equal(row.info, null);
    assert.equal(row.name, 'Game 1');
    assert.equal(row.year, 2001);
    assert.equal(row.rank, 1);
    assert.equal(row.usersRated, 1001);
  });

  test('updateCorpusEntries stamps the attributes and the enrichment time', async () => {
    await repo.replaceCorpus([corpusEntry(1), corpusEntry(2)], { dumpDate: 'd', uploadedAt: 'u' });
    // `imageUrl` is present because this is what a CURRENT enrichment writes
    // (#779) — a row without the key is a pre-#779 one and is deliberately still
    // pending, which the backfill spec below covers.
    const info = { weight: 3.2, minPlayers: 2, maxPlayers: 4, categories: ['Economic'], bestWith: [3], imageUrl: 'https://cf.geekdo-images.com/x.jpg' };
    const out = await repo.updateCorpusEntries([{ externalId: 'c1', enrichedAt: '2026-08-14T11:00:00.000Z', info }]);
    assert.deepEqual(out, { updated: 1 });

    assert.equal((await repo.corpusStats()).enriched, 1);
    const pending = await repo.listCorpusPending(10, '2026-08-14T10:00:00.000Z');
    // c1 is now fresher than the cutoff, so only c2 is still owed a fetch.
    assert.deepEqual(pending.map((e) => e.externalId), ['c2']);

    // Read it back through the same method with a cutoff nothing can be fresher
    // than, which is how the suite sees an already-enriched row at all. Find it
    // by id: the queue puts the never-asked c2 ahead of it, deliberately.
    const stored = (await repo.listCorpusPending(10, '9999-12-31')).find((e) => e.externalId === 'c1');
    assert.equal(stored.enrichedAt, '2026-08-14T11:00:00.000Z');
    assert.deepEqual(stored.info, info);
  });

  test('getCorpusEntries answers by id, holds the enrichment, and skips misses (#829)', async () => {
    /* The provider-info backfill's "does the corpus already know this game?"
     * lookup. It must carry BOTH halves of a row, because they come from
     * different sources and the caller needs them together: `rating` off the
     * uploaded CSV, everything else off the enrichment hop. */
    await repo.replaceCorpus([corpusEntry(1), corpusEntry(2)], { dumpDate: 'd', uploadedAt: 'u' });
    const info = { weight: 3.2, minPlaytime: 60, maxPlaytime: 120, minAge: 12, categories: ['Economic'], mechanics: ['Trading'] };
    await repo.updateCorpusEntries([{ externalId: 'c1', enrichedAt: '2026-08-26T11:00:00.000Z', info }]);

    const rows = await repo.getCorpusEntries(['c1', 'c2', 'c-not-in-the-corpus']);
    assert.deepEqual(rows.map((e) => e.externalId).sort(), ['c1', 'c2'],
      'an id the corpus does not hold must be absent, never a null row');
    const c1 = rows.find((e) => e.externalId === 'c1');
    assert.deepEqual(c1.info, info, 'the enrichment half');
    assert.equal(c1.rating, 7.5, 'the CSV half — a DIFFERENT source than info');
    assert.equal(c1.enrichedAt, '2026-08-26T11:00:00.000Z');
    // An un-enriched row still comes back: it carries the CSV half, and the
    // caller is what decides that half alone is not enough to fill a game.
    assert.equal(rows.find((e) => e.externalId === 'c2').info ?? null, null);

    assert.deepEqual(await repo.getCorpusEntries([]), [], 'an empty ask must not read the table');
    assert.deepEqual(await repo.getCorpusEntries(['c-none']), []);
  });

  test('a row enriched BEFORE covers existed is re-queued; one answered null is NOT (#779)', async () => {
    await repo.replaceCorpus([corpusEntry(1), corpusEntry(2), corpusEntry(3)], { dumpDate: 'd', uploadedAt: 'u' });
    const stamp = '2026-08-14T11:00:00.000Z';
    await repo.updateCorpusEntries([
      // c1: enriched before the cover was parsed — no imageUrl KEY at all.
      { externalId: 'c1', enrichedAt: stamp, info: { weight: 3.2, maxPlayers: 4 } },
      // c2: enriched since, and BGG had no thumbnail. A settled answer.
      { externalId: 'c2', enrichedAt: stamp, info: { weight: 2.1, imageUrl: null } },
      // c3: BGG answered nothing at all, so the row is stamped with no info.
      // It must stay out for the same reason c2 does — re-queueing it would put
      // it back at the head of the queue on every tick, forever (#736).
      { externalId: 'c3', enrichedAt: stamp },
    ]);

    // A cutoff nothing is stale against, so staleness cannot account for a hit.
    const pending = await repo.listCorpusPending(10, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(pending.map((e) => e.externalId), ['c1']);

    // ...and the clause is SELF-RETIRING: one pass writes the key, null or not,
    // and the row never matches again. Without this the queue never drains.
    await repo.updateCorpusEntries([{ externalId: 'c1', enrichedAt: stamp, info: { weight: 3.2, maxPlayers: 4, imageUrl: null } }]);
    assert.deepEqual(await repo.listCorpusPending(10, '2026-01-01T00:00:00.000Z'), []);
  });

  test('the cover backfill retires a row BGG answers NOTHING for, instead of asking forever (#779)', async () => {
    await repo.replaceCorpus([corpusEntry(1)], { dumpDate: 'd', uploadedAt: 'u' });
    // Enriched before covers existed, and its id no longer resolves upstream
    // (merged or deleted). The enrichment pass omits `info` for such a row on
    // purpose (#736 — nulling it would empty the corpus one hiccup at a time),
    // so it can NEVER gain the imageUrl key: keyed on absence alone it comes
    // back on every tick, forever, spending an upstream request each time
    // against a provider whose terms ask for few.
    await repo.updateCorpusEntries([
      { externalId: 'c1', enrichedAt: '2026-08-01T00:00:00.000Z', info: { weight: 2.4, maxPlayers: 4 } },
    ]);
    assert.deepEqual(
      (await repo.listCorpusPending(10, '2026-01-01T00:00:00.000Z')).map((e) => e.externalId),
      ['c1'],
      'it is owed exactly one re-ask',
    );

    // The pass asks, BGG answers nothing, so only `enrichedAt` moves — `info`
    // is deliberately left untouched, and the key never arrives. Moving the
    // stamp past the backfill window must retire the row anyway, which is the
    // invariant that makes the queue drain whatever BGG does.
    const afterWindow = '2026-09-01T00:00:00.000Z';
    assert.ok(afterWindow > COVER_BACKFILL_BEFORE, 'the stamp has to land past the window to test it');
    await repo.updateCorpusEntries([{ externalId: 'c1', enrichedAt: afterWindow }]);

    const still = await repo.listCorpusPending(10, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(still, [], 'a row BGG never answers for must not come back forever');
    // ...and it is genuinely still keyless, so the row retired on the window
    // rather than by quietly acquiring the key some other way.
    const row = (await repo.listCorpusPending(10, '9999-12-31')).find((e) => e.externalId === 'c1');
    assert.equal(Object.prototype.hasOwnProperty.call(row.info, 'imageUrl'), false);
  });

  test('a re-uploaded dump CARRIES OVER enrichment for the ids that survive', async () => {
    await repo.replaceCorpus([corpusEntry(1), corpusEntry(2)], { dumpDate: 'd1', uploadedAt: 'u1' });
    const info = { weight: 2.5, maxPlayers: 5 };
    await repo.updateCorpusEntries([{ externalId: 'c1', enrichedAt: '2026-08-01T00:00:00.000Z', info }]);

    // The monthly re-upload. Without the carry-over every upload would throw
    // away the whole corpus's attributes and re-fetch thousands of rows from
    // BGG — hours of requests to relearn what had not changed.
    await repo.replaceCorpus(
      [corpusEntry(1, { rank: 7, rating: 8.1 }), corpusEntry(3)],
      { dumpDate: 'd2', uploadedAt: 'u2' },
    );

    assert.equal((await repo.corpusStats()).enriched, 1);
    const all = await repo.listCorpusPending(10, '9999-12-31');
    const c1 = all.find((e) => e.externalId === 'c1');
    assert.deepEqual(c1.info, info, 'the carried-over attributes');
    assert.equal(c1.enrichedAt, '2026-08-01T00:00:00.000Z');
    // The CSV columns still come from the new dump — that is what changed.
    assert.equal(c1.rank, 7);
    assert.equal(c1.rating, 8.1);
    // The new game has no enrichment to inherit.
    assert.equal(all.find((e) => e.externalId === 'c3').enrichedAt, null);
  });

  test('an enrichment stamp for an id no longer in the corpus is skipped, not re-created', async () => {
    await repo.replaceCorpus([corpusEntry(1)], { dumpDate: 'd', uploadedAt: 'u' });
    // Exactly what a dump uploaded while the job was mid-flight leaves behind.
    const out = await repo.updateCorpusEntries([
      { externalId: 'c1', enrichedAt: '2026-08-14T12:00:00.000Z', info: { weight: 1 } },
      { externalId: 'c999', enrichedAt: '2026-08-14T12:00:00.000Z', info: { weight: 1 } },
    ]);
    assert.deepEqual(out, { updated: 1 });
    assert.equal((await repo.corpusStats()).rows, 1);
  });

  test('the pending queue is never-asked first, then oldest, then best-ranked', async () => {
    await repo.replaceCorpus(
      [corpusEntry(1), corpusEntry(2), corpusEntry(3), corpusEntry(4)],
      { dumpDate: 'd', uploadedAt: 'u' },
    );
    await repo.updateCorpusEntries([
      { externalId: 'c1', enrichedAt: '2026-08-10T00:00:00.000Z', info: {} },
      { externalId: 'c2', enrichedAt: '2026-08-02T00:00:00.000Z', info: {} },
    ]);

    // c3/c4 have never been asked about (rank order between them); then the
    // stale ones, longest-ago first. Both backends must agree on this exact
    // order — the JSON backend sorts, Postgres uses NULLS FIRST, and a drift
    // would hand the two a different queue with nothing to catch it.
    const pending = await repo.listCorpusPending(10, '9999-12-31');
    assert.deepEqual(pending.map((e) => e.externalId), ['c3', 'c4', 'c2', 'c1']);
    // And the limit really bounds it — one upstream request per 20 rows.
    assert.deepEqual((await repo.listCorpusPending(2, '9999-12-31')).map((e) => e.externalId), ['c3', 'c4']);
  });

  test('listCorpusEntries answers the WHOLE corpus, best-ranked first (#682)', async () => {
    // Its own id namespace: replaceCorpus CARRIES OVER enrichment for surviving
    // ids, so reusing c1/c2/c3 would inherit an earlier case's enrichedAt and
    // this case's "un-enriched row" assertion would fail for an unrelated reason
    // (.claude/rules/bgg-corpus.md §3).
    await repo.replaceCorpus(
      // Deliberately not in rank order, so the sort is doing something.
      [corpusEntry(82, { rank: 20 }), corpusEntry(81, { rank: 3 }), corpusEntry(83, { rank: 11 })],
      { dumpDate: 'd', uploadedAt: 'u' },
    );
    const info = { weight: 3.2, minPlayers: 2, maxPlayers: 4, mechanics: ['Drafting'] };
    await repo.updateCorpusEntries([{ externalId: 'c83', enrichedAt: '2026-08-14T11:00:00.000Z', info }]);

    const all = await repo.listCorpusEntries();
    assert.deepEqual(all.map((e) => e.externalId), ['c81', 'c83', 'c82']);
    // UN-enriched rows are included: the recommender needs to see the whole pool
    // to report how much of it it can actually score, and filtering here would
    // make "the corpus" mean something different per caller.
    assert.equal(all[0].enrichedAt, null);
    assert.equal(all[0].info, null);
    // Both halves of a row survive the round trip — the CSV columns and the
    // enrichment — since the scoring reads them together.
    const c3 = all.find((e) => e.externalId === 'c83');
    assert.deepEqual(c3.info, info);
    assert.equal(c3.name, 'Game 83');
    assert.equal(c3.rank, 11);
    assert.equal(c3.bayesRating, 6.9);
    assert.equal(c3.enrichedAt, '2026-08-14T11:00:00.000Z');
  });

  test('an empty corpus answers zeroes and an empty queue rather than throwing', async () => {
    await repo.replaceCorpus([], { dumpDate: null, uploadedAt: null });
    assert.deepEqual(await repo.corpusStats(), { rows: 0, enriched: 0, dumpDate: null, uploadedAt: null });
    assert.deepEqual(await repo.listCorpusPending(10, '9999-12-31'), []);
    assert.deepEqual(await repo.listCorpusEntries(), []);
    assert.deepEqual(await repo.updateCorpusEntries([]), { updated: 0 });
  });

  test('updateMember links and unlinks a user', async () => {
    const user = await repo.createUser(userFields({ email: 'fixed@example.com' }));

    const round = await freshRound();
    const mid = round.members[0].id;
    const linked = await repo.updateMember(T, round.id, mid, { userId: user.id });
    assert.equal(linked.userId, user.id);
    const unlinked = await repo.updateMember(T, round.id, mid, { userId: null });
    assert.equal(unlinked.userId, null);
  });

  /* ---------------------------- the BGG link table --------------------------- */
  /*
   * Global and un-scoped (#1638), like the corpus. Ids are minted per case:
   * the suite may run against a persistent database, and the table's two
   * unique keys would let one case's rows answer another's lookup.
   */
  test('upsertBggLinks stores rows, getBggLinks answers names with ids per type', async () => {
    const out = await repo.upsertBggLinks([
      { type: 'category', bggId: 880001, name: 'Contract Economic' },
      { type: 'mechanic', bggId: 880002, name: 'Contract Drafting' },
      { type: 'designer', bggId: 880003, name: 'Contract Designer' },
    ]);
    assert.equal(out.upserted, 3);
    assert.equal(typeof out.upserted, 'number');
    const ids = await repo.getBggLinks({
      category: ['Contract Economic', 'Contract Unknown'],
      mechanic: ['Contract Drafting'],
      designer: ['Contract Designer'],
    });
    assert.deepEqual(ids, {
      category: { 'Contract Economic': 880001 },
      mechanic: { 'Contract Drafting': 880002 },
      designer: { 'Contract Designer': 880003 },
    });
    // A name is resolved within its OWN type only.
    assert.deepEqual((await repo.getBggLinks({ mechanic: ['Contract Economic'] })).mechanic, {});
    // Every type is present even when nothing was asked.
    assert.deepEqual(await repo.getBggLinks({}), { category: {}, mechanic: {}, designer: {} });
  });

  test('upsertBggLinks renames an id, and a reused name moves to the id that now holds it', async () => {
    await repo.upsertBggLinks([{ type: 'category', bggId: 880011, name: 'Contract Old Name' }]);
    // BGG renamed the entry: same id, new name — the old name stops resolving.
    await repo.upsertBggLinks([{ type: 'category', bggId: 880011, name: 'Contract New Name' }]);
    let ids = await repo.getBggLinks({ category: ['Contract Old Name', 'Contract New Name'] });
    assert.deepEqual(ids.category, { 'Contract New Name': 880011 });
    // A DIFFERENT id now carries that name: the stale row gives way, so the
    // name stays unique and answers with the current id.
    await repo.upsertBggLinks([{ type: 'category', bggId: 880012, name: 'Contract New Name' }]);
    ids = await repo.getBggLinks({ category: ['Contract New Name'] });
    assert.deepEqual(ids.category, { 'Contract New Name': 880012 });
    // …and the stale row really is GONE, not merely outranked: once the new
    // holder is renamed too, nothing may answer for the name. (Checked this
    // way because a stale row left behind answers correctly above purely by
    // sitting earlier in the table.)
    await repo.upsertBggLinks([{ type: 'category', bggId: 880012, name: 'Contract Third Name' }]);
    ids = await repo.getBggLinks({ category: ['Contract New Name', 'Contract Third Name'] });
    assert.deepEqual(ids.category, { 'Contract Third Name': 880012 });
  });

  test('upsertBggLinks drops malformed rows, (Uncredited) and in-batch duplicates', async () => {
    const out = await repo.upsertBggLinks([
      { type: 'family', bggId: 880021, name: 'Contract Family' },
      { type: 'category', bggId: 0, name: 'Contract Zero' },
      { type: 'category', bggId: '880022', name: 'Contract String Id' },
      { type: 'category', bggId: 880023, name: '   ' },
      { type: 'designer', bggId: 880024, name: '(Uncredited)' },
      // The same id twice and the same name twice in one batch: last one wins,
      // and neither makes the write fail (on Postgres it would touch one row twice).
      { type: 'mechanic', bggId: 880025, name: 'Contract First' },
      { type: 'mechanic', bggId: 880025, name: 'Contract Second' },
      { type: 'mechanic', bggId: 880026, name: 'Contract Second' },
    ]);
    assert.equal(out.upserted, 1);
    const ids = await repo.getBggLinks({
      category: ['Contract Zero', 'Contract String Id'],
      designer: ['(Uncredited)'],
      mechanic: ['Contract First', 'Contract Second'],
    });
    assert.deepEqual(ids, { category: {}, mechanic: { 'Contract Second': 880026 }, designer: {} });
    assert.deepEqual(await repo.upsertBggLinks([]), { upserted: 0 });
    assert.deepEqual(await repo.upsertBggLinks(null), { upserted: 0 });
  });

  test('names are stored VERBATIM — never trimmed or re-cased, so the game row string still matches', async () => {
    // The surrounding spaces are the point: a store that "tidied" the name would
    // stop matching the untouched string a game row holds, and the name would
    // silently render unlinked.
    await repo.upsertBggLinks([{ type: 'designer', bggId: 880031, name: ' Contract Name (I) ' }]);
    const ids = await repo.getBggLinks({ designer: [' Contract Name (I) ', 'Contract Name (I)'] });
    assert.deepEqual(ids.designer, { ' Contract Name (I) ': 880031 });
  });
  // The operator's passkeys (#1670): global, keyed by the credential id.
  test('admin passkeys: add, dedupe, update the counter, list in order, remove', async () => {
    assert.deepEqual(await repo.listAdminPasskeys(), []);
    const entry = (credentialId, name) => ({
      credentialId, publicKey: 'cHVibGlj', counter: 0, transports: ['usb'],
      name, createdAt: '2026-10-18T10:00:00.000Z', lastUsedAt: null,
    });
    assert.deepEqual(await repo.addAdminPasskey(entry('cred-a', 'Key A')), entry('cred-a', 'Key A'));
    assert.ok(await repo.addAdminPasskey(entry('cred-b', null)));
    // A second enrollment of the same credential stores nothing.
    assert.equal(await repo.addAdminPasskey(entry('cred-a', 'Again')), null);

    const updated = await repo.updateAdminPasskey('cred-a', { counter: 7, lastUsedAt: '2026-10-18T11:00:00.000Z' });
    assert.equal(updated.counter, 7);
    assert.equal(updated.publicKey, 'cHVibGlj', 'an update touches only counter and lastUsedAt');
    assert.equal(await repo.updateAdminPasskey('cred-x', { counter: 1, lastUsedAt: null }), null);

    const list = await repo.listAdminPasskeys();
    assert.deepEqual(list.map((p) => [p.credentialId, p.name, p.counter]),
      [['cred-a', 'Key A', 7], ['cred-b', null, 0]]);
    assert.equal(list[0].lastUsedAt, '2026-10-18T11:00:00.000Z');

    assert.equal(await repo.removeAdminPasskey('cred-a'), true);
    assert.equal(await repo.removeAdminPasskey('cred-a'), false);
    assert.deepEqual((await repo.listAdminPasskeys()).map((p) => p.credentialId), ['cred-b']);
    await repo.removeAdminPasskey('cred-b');
  });

  // The operator's sessions (2026-10-22): global, keyed by the id's hash.
  test('admin sessions: create, look up, delete one, delete a passkey\'s, purge the expired', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 1000).toISOString();
    const entry = (idHash, credentialId, expiresAt = future) => ({
      idHash, credentialId, createdAt: '2026-10-22T21:00:00.000Z', expiresAt,
    });
    assert.equal(await repo.getAdminSession('h-a'), null);
    assert.deepEqual(await repo.createAdminSession(entry('h-a', 'cred-a')), entry('h-a', 'cred-a'));
    await repo.createAdminSession(entry('h-b', 'cred-a'));
    await repo.createAdminSession(entry('h-c', 'cred-b'));
    assert.deepEqual(await repo.getAdminSession('h-a'), entry('h-a', 'cred-a'));

    assert.equal(await repo.deleteAdminSession('h-a'), true);
    assert.equal(await repo.deleteAdminSession('h-a'), false);
    assert.equal(await repo.getAdminSession('h-a'), null);

    assert.equal(await repo.deleteAdminSessionsForPasskey('cred-a'), 1);
    assert.equal(await repo.getAdminSession('h-b'), null);
    assert.deepEqual(await repo.getAdminSession('h-c'), entry('h-c', 'cred-b'), 'another key\'s session survives');

    // An expired row is swept by the next create; a live one is not.
    await repo.createAdminSession(entry('h-old', 'cred-b', past));
    await repo.createAdminSession(entry('h-new', 'cred-b'));
    assert.equal(await repo.getAdminSession('h-old'), null, 'expired rows are purged on create');
    assert.ok(await repo.getAdminSession('h-c'));
    await repo.deleteAdminSessionsForPasskey('cred-b');
  });

  /* ------------------------------- Round chat (#1781) ------------------------------- */

  test('round chat: a thread pages oldest-first, carries its seq, and edits/deletes in place', async () => {
    const round = await freshRound();
    const at = '2026-11-12T10:00:00.000Z';
    const posted = [];
    for (let i = 1; i <= 5; i += 1) {
      posted.push(await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: `m${i}`, at }));
    }
    for (const m of posted) assert.equal(typeof m.seq, 'number', 'seq is a number on both backends');
    assert.ok(posted.every((m, i) => i === 0 || m.seq > posted[i - 1].seq), 'seq is strictly increasing');
    assert.equal('editedAt' in posted[0], false, 'editedAt is absent until an edit');

    const last = await repo.listRoundMessages(T, round.id, { limit: 2 });
    assert.deepEqual(last.messages.map((m) => m.text), ['m4', 'm5'], 'newest page, oldest first');
    assert.equal(last.hasMore, true);
    const older = await repo.listRoundMessages(T, round.id, { before: last.messages[0].seq, limit: 10 });
    assert.deepEqual(older.messages.map((m) => m.text), ['m1', 'm2', 'm3']);
    assert.equal(older.hasMore, false);

    const edited = await repo.updateRoundMessage(T, round.id, posted[1].id, { text: 'neu', editedAt: at });
    assert.equal(edited.text, 'neu');
    assert.equal(edited.editedAt, at);
    assert.equal(edited.seq, posted[1].seq, 'an edit keeps the message in place');
    const gone = await repo.deleteRoundMessage(T, round.id, posted[2].id);
    assert.equal(gone.id, posted[2].id);
    assert.equal(await repo.getRoundMessage(T, round.id, posted[2].id), null);
    assert.equal(await repo.deleteRoundMessage(T, round.id, posted[2].id), null, 'a second delete is not-found');
    assert.equal(await repo.countRoundMessages(T) >= 4, true);
    assert.equal(typeof (await repo.countRoundMessages(T)), 'number');

    // A seq is never reused after the newest is deleted, or a reader whose
    // marker sat on it would see the next message as already read.
    const newest = posted[4];
    await repo.deleteRoundMessage(T, round.id, newest.id);
    const next = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'm6', at });
    assert.ok(next.seq > newest.seq, 'the seq counter survives deleting the newest message');
    await repo.deleteRound(T, round.id);
  });

  test('round chat: one author\'s count, and removing one author\'s messages from ONE round', async () => {
    const round = await freshRound();
    const other = await freshRound();
    const at = '2026-11-12T10:00:00.000Z';
    for (const t of ['a', 'b']) await repo.createRoundMessage(T, round.id, { authorUserId: 'u-spam', text: t, at });
    await repo.createRoundMessage(T, other.id, { authorUserId: 'u-spam', text: 'elsewhere', at });
    const kept = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-ok', text: 'ok', at });
    assert.equal(await repo.countRoundMessages(T, 'u-spam'), 3);
    assert.equal(typeof (await repo.countRoundMessages(T, 'u-spam')), 'number');
    assert.equal(await repo.deleteRoundMessagesByAuthor(OTHER, round.id, 'u-spam'), 0, 'another tenant removes nothing');
    assert.equal(await repo.deleteRoundMessagesByAuthor(T, round.id, 'u-spam'), 2);
    assert.deepEqual((await repo.listRoundMessages(T, round.id)).messages.map((m) => m.id), [kept.id]);
    assert.equal((await repo.listRoundMessages(T, other.id)).messages.length, 1, 'the author\'s other round is untouched');
    await repo.deleteRound(T, round.id);
    await repo.deleteRound(T, other.id);
  });

  /* -------------------------- Session comments (#1782) -------------------------- */

  const bareSession = (gameIds) => ({
    createdAt: 't', gameIds, votes: {}, chosenGameId: null, chosenAt: null,
    finished: false, finishedAt: null, winnerIds: [], cancelled: false, cancelledAt: null, done: false,
  });

  test('session comments: a session thread lists its own, the round thread lists everything', async () => {
    const round = await freshRound();
    const decoy = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields({ title: 'Catan' }));
    const s1 = await repo.createSession(T, round.id, bareSession([game.id]));
    const s2 = await repo.createSession(T, round.id, bareSession([game.id]));
    const at = '2026-11-13T10:00:00.000Z';
    const r = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'round', at });
    const c1 = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'snacks?', at, sessionId: s1.id });
    await repo.createRoundMessage(T, round.id, { authorUserId: 'u-b', text: 'ich', at, sessionId: s1.id });
    await repo.createRoundMessage(T, round.id, { authorUserId: 'u-b', text: 'anderer Abend', at, sessionId: s2.id });

    assert.equal('sessionId' in r, false, 'a round-level message carries no sessionId key');
    assert.equal(c1.sessionId, s1.id);
    assert.deepEqual((await repo.listRoundMessages(T, round.id, { sessionId: s1.id })).messages.map((m) => m.text),
      ['snacks?', 'ich'], 'one session\'s comments, oldest first');
    assert.deepEqual((await repo.listRoundMessages(T, round.id)).messages.map((m) => m.text),
      ['round', 'snacks?', 'ich', 'anderer Abend'], 'the round thread holds the whole conversation');
    assert.equal((await repo.getRoundMessage(T, round.id, c1.id)).sessionId, s1.id);
    assert.deepEqual(await repo.countSessionMessages(T, round.id), { [s1.id]: 2, [s2.id]: 1 });
    assert.equal(typeof (await repo.countSessionMessages(T, round.id))[s1.id], 'number');

    // A session is only reachable through its own round, and not from another tenant.
    assert.equal(await repo.listRoundMessages(T, decoy.id, { sessionId: s1.id }), null);
    assert.equal(await repo.createRoundMessage(T, decoy.id, { authorUserId: 'u-a', text: 'x', at, sessionId: s1.id }), null);
    assert.equal(await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'x', at, sessionId: 'nope' }), null);
    assert.equal(await repo.listRoundMessages(OTHER, round.id, { sessionId: s1.id }), null);
    assert.deepEqual(await repo.countSessionMessages(OTHER, round.id), {});
    await repo.deleteRound(T, round.id);
    await repo.deleteRound(T, decoy.id);
  });

  test('session comments: the first unread message OUTSIDE a session, by others only', async () => {
    const round = await freshRound();
    const game = await repo.createGame(T, round.id, gameFields());
    const s1 = await repo.createSession(T, round.id, bareSession([game.id]));
    const s2 = await repo.createSession(T, round.id, bareSession([game.id]));
    const at = '2026-11-13T10:00:00.000Z';
    const post = (who, sessionId) => repo.createRoundMessage(T, round.id, { authorUserId: who, text: 'x', at, sessionId });
    const own = await post('u-me', null);
    const inS1 = await post('u-b', s1.id);
    const roundLevel = await post('u-b', null);
    const inS2 = await post('u-b', s2.id);

    assert.equal(await repo.firstUnreadOutsideSession(T, round.id, 'u-me', 0, s1.id), roundLevel.seq,
      'a round-level message counts as outside (a NULL session id), the reader\'s own does not');
    assert.equal(await repo.firstUnreadOutsideSession(T, round.id, 'u-me', roundLevel.seq, s1.id), inS2.seq,
      'another session\'s comment is outside too');
    assert.equal(await repo.firstUnreadOutsideSession(T, round.id, 'u-me', inS2.seq, s1.id), null);
    assert.equal(await repo.firstUnreadOutsideSession(T, round.id, 'u-me', 0, s2.id), inS1.seq,
      'from s2\'s side, s1\'s comment is the oldest outside');
    assert.equal(await repo.firstUnreadOutsideSession(OTHER, round.id, 'u-me', 0, s1.id), null);
    assert.ok(own.seq < inS1.seq);
    await repo.deleteRound(T, round.id);
  });

  test('session comments go with their session — deleted, emptied by a game delete or a move', async () => {
    const round = await freshRound();
    const dst = await freshRound();
    const keep = await repo.createGame(T, round.id, gameFields({ title: 'Keep' }));
    const drop = await repo.createGame(T, round.id, gameFields({ title: 'Drop' }));
    const mover = await repo.createGame(T, round.id, gameFields({ title: 'Mover' }));
    const deleted = await repo.createSession(T, round.id, bareSession([keep.id]));
    const byGame = await repo.createSession(T, round.id, bareSession([drop.id]));
    const byMove = await repo.createSession(T, round.id, bareSession([mover.id]));
    const survives = await repo.createSession(T, round.id, bareSession([keep.id, mover.id]));
    const at = '2026-11-13T10:00:00.000Z';
    for (const s of [deleted, byGame, byMove, survives]) {
      await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'c', at, sessionId: s.id });
    }
    const roundLevel = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'r', at });

    // Checked after EACH step: the JSON backend's sweep after a game delete
    // would otherwise also clear a comment deleteSession had left behind, and
    // the final count could not tell the two apart (measured on #1782).
    const counted = async () => repo.countSessionMessages(T, round.id);
    assert.ok(await repo.deleteSession(T, round.id, deleted.id));
    assert.deepEqual(await counted(), { [byGame.id]: 1, [byMove.id]: 1, [survives.id]: 1 }, 'deleteSession');
    await repo.retireGame(T, round.id, drop.id, true);
    assert.deepEqual(await repo.deleteGame(T, round.id, drop.id), { image: null, photos: [] });
    assert.deepEqual(await counted(), { [byMove.id]: 1, [survives.id]: 1 }, 'a game delete that empties a session');
    assert.ok(await repo.moveGames(T, round.id, dst.id, null, [mover.id]));
    assert.deepEqual(await counted(), { [survives.id]: 1 },
      'a move that empties a session; the session that still exists keeps its comment');
    const all = (await repo.listRoundMessages(T, round.id)).messages.map((m) => m.id);
    assert.ok(all.includes(roundLevel.id), 'a round-level message is untouched');
    assert.equal(all.length, 2);
    await repo.deleteRound(T, round.id);
    await repo.deleteRound(T, dst.id);
  });

  test('round chat is tenant-scoped: another tenant reads, writes and deletes nothing', async () => {
    const round = await freshRound();
    const at = '2026-11-12T10:00:00.000Z';
    const m = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'geheim', at });
    assert.equal(await repo.listRoundMessages(OTHER, round.id), null);
    assert.equal(await repo.createRoundMessage(OTHER, round.id, { authorUserId: 'u-b', text: 'x', at }), null);
    assert.equal(await repo.getRoundMessage(OTHER, round.id, m.id), null);
    assert.equal(await repo.updateRoundMessage(OTHER, round.id, m.id, { text: 'x', editedAt: at }), null);
    assert.equal(await repo.deleteRoundMessage(OTHER, round.id, m.id), null);
    assert.deepEqual(await repo.roundMessageHeads(OTHER, [round.id], 'u-b'), {});
    assert.equal((await repo.getRoundMessage(T, round.id, m.id)).text, 'geheim', 'untouched');
    await repo.deleteRound(T, round.id);
  });

  test('round chat heads skip the reader\'s own messages, and markers only move forward', async () => {
    const round = await freshRound();
    const quiet = await freshRound();
    const at = '2026-11-12T10:00:00.000Z';
    const a = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'a', at });
    const b = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-b', text: 'b', at });
    await repo.createRoundMessage(T, quiet.id, { authorUserId: 'u-a', text: 'nur ich', at });
    assert.deepEqual(await repo.roundMessageHeads(T, [round.id, quiet.id], 'u-a'), { [round.id]: b.seq },
      "a round where only the reader wrote has no head for them");
    assert.deepEqual(await repo.roundMessageHeads(T, [round.id], 'u-b'), { [round.id]: a.seq });
    assert.deepEqual(await repo.roundMessageHeads(T, [], 'u-a'), {});

    assert.equal(await repo.markRoundMessagesRead('u-a', round.id, b.seq), b.seq);
    assert.equal(await repo.markRoundMessagesRead('u-a', round.id, a.seq), b.seq, 'a stale marker does not move it back');
    const reads = await repo.getRoundMessageReads('u-a');
    assert.equal(reads[round.id], b.seq);
    assert.equal(typeof reads[round.id], 'number');

    await repo.deleteRound(T, round.id);
    assert.equal((await repo.getRoundMessageReads('u-a'))[round.id], undefined, 'the round takes its markers with it');
    assert.equal(await repo.listRoundMessages(T, round.id), null);
    await repo.deleteRound(T, quiet.id);
  });

  test('round chat: the operator finds and removes a message across tenants', async () => {
    const round = await freshRound({ name: 'Moderiert' });
    const at = '2026-11-12T10:00:00.000Z';
    const m = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-a', text: 'böse', at });
    const found = await repo.findRoundMessage(m.id);
    assert.equal(found.tenantId, T);
    assert.equal(found.roundId, round.id);
    assert.equal(found.roundName, 'Moderiert');
    assert.equal(found.text, 'böse');
    const removed = await repo.removeRoundMessage(m.id);
    assert.equal(removed.id, m.id);
    assert.equal(await repo.getRoundMessage(T, round.id, m.id), null, 'the stored row is really gone');
    assert.equal(await repo.removeRoundMessage(m.id), null);
    assert.equal(await repo.findRoundMessage('nope'), null);
    await repo.deleteRound(T, round.id);
  });

  /* --------------------------- Chat inbox items (#1784) --------------------------- */

  test('chat inbox: unread counts skip the reader and the marker, per round and tenant', async () => {
    const round = await freshRound();
    const other = await freshRound();
    const at = '2026-11-12T10:00:00.000Z';
    const a = await repo.createRoundMessage(T, round.id, { authorUserId: 'u-x', text: 'a', at });
    await repo.createRoundMessage(T, round.id, { authorUserId: 'u-me', text: 'mine', at });
    await repo.createRoundMessage(T, round.id, { authorUserId: 'u-x', text: 'b', at });
    await repo.createRoundMessage(T, other.id, { authorUserId: 'u-x', text: 'elsewhere', at });
    const n = await repo.countUnreadRoundMessages(T, round.id, 'u-me', 0);
    assert.equal(n, 2, 'own messages and other rounds do not count');
    assert.equal(typeof n, 'number', 'a number on both backends (Postgres count() is a string)');
    assert.equal(await repo.countUnreadRoundMessages(T, round.id, 'u-me', a.seq), 1, 'only past the marker');
    assert.equal(await repo.countUnreadRoundMessages(OTHER, round.id, 'u-me', 0), 0, 'another tenant counts nothing');
    await repo.deleteRound(T, round.id);
    await repo.deleteRound(T, other.id);
  });

  test('chat inbox: one item per (account, thread), created on top or rewritten in place', async () => {
    const user = await repo.createUser(userFields({ tenantId: `t-chat-${uniq()}` }));
    assert.equal((await repo.getUserByTenant(user.tenantId)).id, user.id, 'a tenant resolves to its account');
    assert.equal(await repo.getUserByTenant('t-nobody'), null);

    const first = await repo.putChatInboxItem(user.id, 'round:r1', { roundId: 'r1', roundName: 'A', count: 1 });
    assert.deepEqual(first.payload, { roundId: 'r1', roundName: 'A', count: 1, thread: 'round:r1' });
    assert.equal(first.type, 'chat_unread');
    await repo.addInboxItem(user.id, { type: 'friend_request', payload: {} });
    await repo.putChatInboxItem(user.id, 'round:r2', { roundId: 'r2', roundName: 'B', count: 1 });

    // A post replaces the thread's item with a fresh one at the top.
    const again = await repo.putChatInboxItem(user.id, 'round:r1', { roundId: 'r1', roundName: 'A', count: 4 });
    let items = await repo.listInbox(user.id);
    assert.equal(items.filter((i) => i.type === 'chat_unread' && i.payload.thread === 'round:r1').length, 1, 'never two for one thread');
    assert.equal(items[0].id, again.id, 'a new message moves the thread to the top');
    assert.equal(items[0].payload.count, 4);

    // Without `create`: rewrite in place, keeping read state and position.
    await repo.markInboxRead(user.id, again.id);
    const lowered = await repo.putChatInboxItem(user.id, 'round:r1', { roundId: 'r1', roundName: 'A', count: 2 }, { create: false });
    assert.equal(lowered.id, again.id, 'in place');
    assert.equal(lowered.read, true, 'read state kept');
    items = await repo.listInbox(user.id);
    assert.equal(items[0].payload.count, 2);
    assert.equal(await repo.putChatInboxItem(user.id, 'round:r9', { roundId: 'r9', count: 1 }, { create: false }), null,
      'no item and no create: nothing is written');
    assert.equal((await repo.listInbox(user.id)).some((i) => i.payload && i.payload.thread === 'round:r9'), false);

    assert.equal(await repo.removeChatInboxItem(user.id, 'round:r1'), true);
    assert.equal(await repo.removeChatInboxItem(user.id, 'round:r1'), false, 'a second remove is a no-op');
    items = await repo.listInbox(user.id);
    assert.deepEqual(items.map((i) => i.type).sort(), ['chat_unread', 'friend_request'], 'only that thread\'s item went');
    assert.equal(await repo.removeChatInboxItem('someone-else', 'round:r2'), false, 'scoped to the account');

    assert.equal(await repo.putChatInboxItem('no-such-account', 'round:r1', { count: 1 }), null, 'an erased account gets nothing');
    await repo.eraseAccount(user.id);
  });

  test('erasing an account deletes its chat messages in every tenant and exports them first', async () => {
    const now = '2026-11-12T10:00:00.000Z';
    const { id: uid } = await repo.createUser({ tenantId: 't-chat-erase', createdAt: now, username: 'chaterase' });
    const own = await repo.createRound('t-chat-erase', { name: 'Eigen', members: ['A'], owner: null });
    const foreign = await freshRound();
    await repo.createRoundMessage('t-chat-erase', own.id, { authorUserId: 'u-x', text: 'in meiner Runde', at: now });
    const mine = await repo.createRoundMessage(T, foreign.id, { authorUserId: uid, text: 'von mir', at: now });
    const theirs = await repo.createRoundMessage(T, foreign.id, { authorUserId: 'u-x', text: 'von dir', at: now });
    await repo.markRoundMessagesRead(uid, foreign.id, theirs.seq);

    const out = await repo.exportAccountData(uid, 't-chat-erase');
    assert.deepEqual(out.roundMessages.map((m) => [m.roundId, m.text]), [[foreign.id, 'von mir']],
      'the export carries exactly what the account wrote, wherever it wrote it');
    assert.deepEqual(out.roundMessageReads, [{ roundId: foreign.id, lastSeq: theirs.seq }]);

    await repo.eraseAccount(uid);
    assert.equal(await repo.getRoundMessage(T, foreign.id, mine.id), null, 'its message in a foreign round is gone');
    assert.ok(await repo.getRoundMessage(T, foreign.id, theirs.id), 'the other author\'s survives');
    assert.deepEqual(await repo.getRoundMessageReads(uid), {});
    assert.equal(await repo.listRoundMessages('t-chat-erase', own.id), null, 'its own round and thread are gone');
    await repo.deleteRound(T, foreign.id);
  });

  // #1786: the queue behind „Spieleinstellungen". One row per (BGG id, round)
  // with a finished, scored session for a game linked to that id — the round's
  // OWN switch as `low`, its distinct titles sorted. Excluded: demo tenants, an
  // unlinked game, an unscored, unfinished or cancelled session, another
  // provider. A round with two sessions counts once.
  test('gameScoringRounds reports scored BGG games per round, own switch, demo and unlinked excluded', async () => {
    const bgg = String(900000000 + crypto.randomInt(1e8));
    const src = { provider: 'bgg', externalId: bgg, url: null };
    const scoredSession = (gid, over = {}) => ({
      createdAt: 't', gameIds: [gid], votes: {}, chosenGameId: gid, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      scores: { m1: 10 }, ...over,
    });
    const seed = async (tenant, { low = false, title = 'Golf', sessions = [{}] } = {}) => {
      const round = await repo.createRound(tenant, { name: 'R', members: ['A'], importFromRoundId: null });
      const g = await repo.createGame(tenant, round.id, gameFields({ title, source: src }));
      if (low) await repo.updateGame(tenant, round.id, g.id, { lowScoreWins: true });
      for (const over of sessions) await repo.createSession(tenant, round.id, scoredSession(g.id, over));
      return round;
    };
    const made = [];
    made.push([T, await seed(T, { low: true, sessions: [{}, {}] })]);
    made.push([OTHER, await seed(OTHER, { title: 'Golf!' })]);
    // Each of these must contribute nothing.
    made.push(['demo-gs', await seed('demo-gs', { low: true })]);
    made.push([T, await seed(T, { sessions: [{ scores: undefined }] })]);
    made.push([T, await seed(T, { sessions: [{ finished: false, done: false }] })]);
    made.push([T, await seed(T, { sessions: [{ cancelled: true, cancelledAt: 't' }] })]);
    const unlinked = await repo.createRound(T, { name: 'U', members: ['A'], importFromRoundId: null });
    const ug = await repo.createGame(T, unlinked.id, gameFields({ title: 'Golf' }));
    await repo.createSession(T, unlinked.id, scoredSession(ug.id));
    made.push([T, unlinked]);

    const mine = (await repo.gameScoringRounds()).filter((r) => r.bggId === bgg)
      .sort((a, b) => Number(b.low) - Number(a.low));
    assert.deepEqual(mine, [
      { bggId: bgg, low: true, titles: ['Golf'] },
      { bggId: bgg, low: false, titles: ['Golf!'] },
    ]);
    for (const [tenant, round] of made) await repo.deleteRound(tenant, round.id);
  });

  // The global settings table: upsert replaces the whole row, get/list read it
  // back, delete reports whether a row went.
  test('game scoring settings round-trip: put replaces, get/list read, delete reports', async () => {
    const bgg = String(800000000 + crypto.randomInt(1e8));
    assert.equal(await repo.getGameScoringSetting(bgg), null);
    await repo.putGameScoringSetting(bgg, { state: 'dismissed', dismissedAt: 'd', dismissedAtRounds: 2, title: 'X' });
    const stored = await repo.putGameScoringSetting(bgg, { state: 'confirmed', lowScoreWins: true, confirmedAt: 'c', title: 'X' });
    assert.deepEqual(stored, { bggId: bgg, state: 'confirmed', lowScoreWins: true, confirmedAt: 'c', title: 'X' });
    assert.deepEqual(await repo.getGameScoringSetting(bgg), stored, 'the dismissal fields are gone, not merged');
    assert.deepEqual((await repo.listGameScoringSettings()).find((x) => x.bggId === bgg), stored);
    assert.equal(await repo.deleteGameScoringSetting(bgg), true);
    assert.equal(await repo.deleteGameScoringSetting(bgg), false);
    assert.equal(await repo.getGameScoringSetting(bgg), null);
  });

  // #1788: the recompute's whole input. One entry per non-demo round with a
  // finished, uncancelled, scored session on a BGG-linked game: the round's
  // members, ONLY those sessions, and ONLY the games they played — as stored.
  test('gameRecordSources reads scored BGG sessions across tenants, with members and games; demo excluded', async () => {
    const bgg = String(700000000 + crypto.randomInt(1e8));
    const src = { provider: 'bgg', externalId: bgg, url: null };
    const session = (gid, members, over = {}) => ({
      createdAt: '2026-05-01T20:00:00.000Z', gameIds: [gid], votes: {}, chosenGameId: gid, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [], cancelled: false, cancelledAt: null, done: true,
      memberIds: members, scores: { [members[0]]: 12 }, ...over,
    });
    const round = await repo.createRound(T, { name: 'R', members: ['A', 'B'], importFromRoundId: null });
    const ids = round.members.map((m) => m.id);
    const g = await repo.createGame(T, round.id, gameFields({ title: 'Azul', source: src }));
    await repo.updateGame(T, round.id, g.id, { lowScoreWins: true });
    const other = await repo.createGame(T, round.id, gameFields({ title: 'Frei' }));
    const kept = await repo.createSession(T, round.id, session(g.id, ids));
    await repo.createSession(T, round.id, session(g.id, ids, { finished: false, done: false }));
    await repo.createSession(T, round.id, session(g.id, ids, { cancelled: true, cancelledAt: 't' }));
    await repo.createSession(T, round.id, session(g.id, ids, { scores: undefined }));
    await repo.createSession(T, round.id, session(other.id, ids));
    const demo = await repo.createRound('demo-gr', { name: 'D', members: ['A'], importFromRoundId: null });
    const dg = await repo.createGame('demo-gr', demo.id, gameFields({ title: 'Azul', source: src }));
    await repo.createSession('demo-gr', demo.id, session(dg.id, demo.members.map((m) => m.id)));

    const mine = (await repo.gameRecordSources()).filter((r) => r.id === round.id || r.id === demo.id);
    assert.equal(mine.length, 1, 'the demo round is not read');
    const [r] = mine;
    assert.deepEqual(r.members.map((m) => [m.id, m.name]), [[ids[0], 'A'], [ids[1], 'B']]);
    assert.deepEqual(r.games.map((x) => [x.id, x.lowScoreWins]), [[g.id, true]], 'only the played game, as stored');
    assert.deepEqual(r.sessions.map((x) => x.id), [kept.id]);
    assert.deepEqual(r.sessions[0].scores, { [ids[0]]: 12 });
    await repo.deleteRound(T, round.id);
    await repo.deleteRound('demo-gr', demo.id);
  });

  test('game records replace whole; score reviews upsert, and onlyUndecided never touches a decision', async () => {
    const id = String(600000000 + crypto.randomInt(1e8));
    await repo.replaceGameRecords([{ bggId: id, value: 5, held: ['a/b/c'], set: [{ key: 'a/b/c', at: null }], counted: ['a/b/c'] }]);
    await repo.replaceGameRecords([{ bggId: id, value: 9, held: [], set: [], counted: [] }]);
    const rows = (await repo.listGameRecords()).filter((r) => r.bggId === id);
    assert.deepEqual(rows, [{ bggId: id, value: 9, held: [], set: [], counted: [] }], 'replaced, not merged');
    await repo.replaceGameRecords([]);
    assert.equal((await repo.listGameRecords()).some((r) => r.bggId === id), false);

    const k1 = `k1-${id}`;
    const k2 = `k2-${id}`;
    assert.deepEqual(await repo.putScoreReview(k1, { state: 'flagged', points: 3 }), { key: k1, state: 'flagged', points: 3 });
    assert.deepEqual(await repo.putScoreReview(k1, { state: 'flagged', points: 4 }, { onlyUndecided: true }), { key: k1, state: 'flagged', points: 4 });
    await repo.putScoreReview(k2, { state: 'valid' });
    assert.equal(await repo.putScoreReview(k2, { state: 'flagged' }, { onlyUndecided: true }), null);
    assert.equal(await repo.deleteScoreReviews([k1, k2], { onlyUndecided: true }), 1, 'only the undecided one goes');
    const left = (await repo.listScoreReviews()).filter((r) => r.key === k1 || r.key === k2);
    assert.deepEqual(left, [{ key: k2, state: 'valid' }]);
    assert.equal(typeof await repo.deleteScoreReviews([k2]), 'number');
    assert.equal((await repo.listScoreReviews()).some((r) => r.key === k2), false);
    assert.equal(await repo.deleteScoreReviews([]), 0);
  });

  // #1787: the rows behind „Wertungskategorien". One row per (round, BGG id)
  // whose games with that id carry ACTIVE categories — every such game's list,
  // in order, no session needed. Excluded: demo tenants, unlinked games, a game
  // whose categories are all removed. No round id in the rows.
  test('gameCategoryRounds reports each round\'s active category lists per BGG id, demo and unlinked excluded', async () => {
    const bgg = String(700000000 + crypto.randomInt(1e8));
    const src = { provider: 'bgg', externalId: bgg, url: null };
    const seed = async (tenant, lists, { source = src, title = 'Wing' } = {}) => {
      const round = await repo.createRound(tenant, { name: 'R', members: ['A'], importFromRoundId: null });
      for (const cats of lists) {
        const g = await repo.createGame(tenant, round.id, gameFields({ title, source }));
        await repo.updateGame(tenant, round.id, g.id, { scoreCategories: cats });
      }
      return round;
    };
    const made = [];
    made.push([T, await seed(T, [[{ id: 'a', name: 'Vögel' }, { id: 'x', name: 'Alt', removed: true }, { id: 'b', name: 'Eier' }],
      [{ id: 'c', name: 'Boni' }]])]);
    made.push([OTHER, await seed(OTHER, [[{ id: 'd', name: 'Vögel' }]], { title: 'Wingspan' })]);
    made.push(['demo-gc', await seed('demo-gc', [[{ id: 'e', name: 'Demo' }]])]);
    made.push([T, await seed(T, [[{ id: 'f', name: 'Frei' }]], { source: null })]);
    made.push([T, await seed(T, [[{ id: 'g', name: 'Weg', removed: true }]])]);

    const mine = (await repo.gameCategoryRounds()).filter((r) => r.bggId === bgg)
      .sort((a, b) => b.sets.length - a.sets.length);
    assert.deepEqual(mine, [
      { bggId: bgg, sets: [['Vögel', 'Eier'], ['Boni']], titles: ['Wing'] },
      { bggId: bgg, sets: [['Vögel']], titles: ['Wingspan'] },
    ]);
    for (const [tenant, round] of made) await repo.deleteRound(tenant, round.id);
  });

  test('game category settings round-trip: put replaces, get/list read, delete reports', async () => {
    const bgg = String(600000000 + crypto.randomInt(1e8));
    assert.equal(await repo.getGameCategorySetting(bgg), null);
    await repo.putGameCategorySetting(bgg, { state: 'dismissed', dismissedAt: 'd', dismissedAtRounds: 2, dismissedAtSets: 1, title: 'X' });
    const categories = [{ id: 'gabc', name: 'Vögel', match: ['vögel', 'vogel'] }];
    const stored = await repo.putGameCategorySetting(bgg, { state: 'confirmed', categories, confirmedAt: 'c', title: 'X' });
    assert.deepEqual(stored, { bggId: bgg, state: 'confirmed', categories, confirmedAt: 'c', title: 'X' });
    assert.deepEqual(await repo.getGameCategorySetting(bgg), stored, 'the dismissal fields are gone, not merged');
    assert.deepEqual((await repo.listGameCategorySettings()).find((x) => x.bggId === bgg), stored);
    // Independent of the direction table: its row is untouched by this one.
    assert.equal(await repo.getGameScoringSetting(bgg), null);
    assert.equal(await repo.deleteGameCategorySetting(bgg), true);
    assert.equal(await repo.deleteGameCategorySetting(bgg), false);
    assert.equal(await repo.getGameCategorySetting(bgg), null);
  });
};
