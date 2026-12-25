'use strict';

/*
 * The data-access-layer contract against the PostgreSQL backend (issue #127).
 *
 * Runs only when DATABASE_URL is set (CI's Postgres service container, or a local
 * container) — otherwise every case is skipped, so plain `npm test` stays green
 * without a database. Selects the Postgres backend via the same DATABASE_URL the
 * app uses, ensures the schema, and starts from truncated tables so the shared
 * contract (test/support/repo-contract.js) sees a clean store.
 *
 * Run locally, e.g.:
 *   docker run -d -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:18
 *   DATABASE_URL=postgres://postgres:postgres@localhost:5433/postgres \
 *     node --test test/repo.postgres.test.js
 */

const { test, before, after } = require('node:test');

if (!process.env.DATABASE_URL) {
  test('postgres backend contract (skipped: set DATABASE_URL to run)', { skip: true }, () => {});
} else {
  const { Client } = require('pg');
  const { execFileSync } = require('node:child_process');
  const repo = require('../lib/repo'); // DATABASE_URL is set -> Postgres backend

  before(async () => {
    await repo.init(); // ensure schema (idempotent)
    const c = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await c.connect();
    // EVERY table the contract suite writes, not just the round ones. The JSON
    // backend gets a fresh temp DATA_DIR per run, so the shared contract assumes
    // an empty store — but a Postgres database persists between runs, and
    // several contract tests assert ABSOLUTE counts.
    //
    // This is DISCOVERED, not a hand-maintained list, because the hand-written
    // one silently rotted twice: omitting `users`/`moderation_log` broke
    // "logModeration appends…" (expected 2, saw 4), and `feedback` (added later
    // by #260) was never added at all, breaking "createFeedback appends…"
    // (expected 2, saw 6). Both passed on a fresh database and failed only on a
    // re-run against the same one — and CI never noticed either, since it gets a
    // clean service container every time, so this only ever bit someone
    // iterating against a local container. A new global table would have been
    // the third repeat; now it is covered the moment its migration runs.
    //
    // knex's own bookkeeping is excluded: truncating it would make the next
    // init() re-run every migration. TRUNCATE is table-level and exempt from
    // RLS, which is why it works here at all (.claude/rules/tenancy-rls.md).
    await c.query(`
      DO $$
      DECLARE tables text;
      BEGIN
        SELECT string_agg(quote_ident(tablename), ', ') INTO tables
          FROM pg_tables
         WHERE schemaname = 'public' AND tablename NOT LIKE 'knex\\_%';
        IF tables IS NOT NULL THEN
          EXECUTE 'TRUNCATE ' || tables || ' CASCADE';
        END IF;
      END $$;`);
    await c.end();
  });

  // Release the pool so the test process can exit.
  after(async () => {
    await repo.end();
  });

  require('./support/repo-contract')(repo);
  // #1783: the direct-message store, a contract of its own.
  require('./support/direct-messages-contract')(repo);
  require('./support/push-contract')(repo);
  require('./support/oauth-contract')(repo);
  require('./support/mcp-usage-contract')(repo);

  // Row-Level Security is fail-closed (#136): a NON-SUPERUSER connection that
  // has NOT set the app.tenant_id transaction setting must see ZERO rows in the
  // round tables even though rows exist — the defense-in-depth backstop behind
  // the repo's explicit tenant filters. Note superusers BYPASS RLS entirely
  // (FORCE only binds non-superuser owners), which is why this probe creates a
  // dedicated plain role instead of reusing the test connection's superuser —
  // and why production should run the app as a non-superuser
  // (docs/deploy-railway.md).
  /* A game row that predates #560 carries NO `wish` key at all, and every repo
     creation path writes one — so this case cannot be built through the repo
     API, which is why the shared contract deliberately does not try. It matters
     because the exclusion is SQL here, not JS: `(data->>'wish')::boolean IS NOT
     TRUE` has to answer TRUE for a missing key, or every game added before this
     release vanishes from its round's shelf, its home-screen count and its draw
     pool the moment the migration-free deploy lands.
     `data->>'wish'` is NULL for an absent key and `NULL::boolean IS NOT TRUE` is
     true — which reads as obviously fine and is exactly the shape that is wrong
     if someone "tidies" it to `= false` or `IS FALSE`. So it is pinned against a
     real row, inserted through knex to get the key genuinely absent. */
  test('a game row with NO wish key still counts as an active game', async () => {
    const assert = require('node:assert/strict');
    const T = 'legacy-wish-probe';
    const round = await repo.createRound(T, { name: 'Legacy', members: ['M'] });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      // The pre-#560 shape, verbatim: retired/completed present, wish absent.
      await admin.query(
        `INSERT INTO games (id, round_id, tenant_id, data)
         VALUES ($1, $2, $3, $4::jsonb)`,
        ['legacywish1', round.id, T, JSON.stringify({
          title: 'Ancient', minPlayers: 2, maxPlayers: 4, image: null,
          retired: false, retiredAt: null, completed: false, completedAt: null,
        })]
      );
      // The insert really is key-less — otherwise everything below is vacuous.
      const stored = await admin.query("SELECT data ? 'wish' AS has FROM games WHERE id = 'legacywish1'");
      assert.equal(stored.rows[0].has, false, 'the probe row must carry no wish key');
    } finally {
      await admin.end();
    }

    assert.equal((await repo.getRoundSummary(T, round.id)).gameCount, 1,
      'a key-less game must still count toward the home screen');
    const row = (await repo.tenantSummary(T)).rounds.find((r) => r.id === round.id);
    assert.equal(row.activeGames, 1, 'a key-less game must still count as active');

    // And it must still be copyable into a new round, which filters the same way.
    const copy = await repo.createRound(T, { name: 'Copy', members: ['M'], importFromRoundId: round.id });
    assert.deepEqual(copy.games.map((g) => g.title), ['Ancient']);
  });

  test('RLS is enforced (fail-closed) for a non-superuser without a tenant setting', async () => {
    const assert = require('node:assert/strict');
    const round = await repo.createRound('rls-probe', { name: 'Hidden', members: ['M'] });
    assert.ok(await repo.getRound('rls-probe', round.id)); // visible through the repo

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      // RLS is enabled AND forced on every round table (catalog-level check —
      // holds regardless of which role the app connects as).
      const flags = await admin.query(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname = ANY($1)`,
        [['rounds', 'members', 'games', 'sessions', 'activities']]
      );
      assert.equal(flags.rows.length, 5);
      for (const row of flags.rows) {
        assert.equal(row.relrowsecurity, true, `${row.relname} has RLS enabled`);
        assert.equal(row.relforcerowsecurity, true, `${row.relname} has RLS forced`);
      }

      // Behavior probe through a plain role (dropped again below).
      await admin.query("DROP ROLE IF EXISTS gs_rls_probe");
      await admin.query("CREATE ROLE gs_rls_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_rls_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_rls_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_rls_probe';
      url.password = 'probe';
      const probe = new Client({
        connectionString: url.toString(),
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await probe.connect();
      try {
        for (const table of ['rounds', 'members', 'games', 'sessions', 'activities']) {
          const r = await probe.query(`SELECT count(*)::int AS n FROM ${table}`);
          assert.equal(r.rows[0].n, 0, `${table} must be invisible without app.tenant_id`);
        }
        // An un-scoped INSERT is refused outright (WITH CHECK)…
        await assert.rejects(
          () => probe.query("INSERT INTO rounds(id, tenant_id, name) VALUES ('rls_x', 'rls-probe', 'X')"),
          /row-level security/
        );
        // …while a transaction that sets the tenant sees exactly that tenant.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.tenant_id', 'rls-probe', true)");
        const scoped = await probe.query('SELECT id FROM rounds');
        await probe.query('COMMIT');
        assert.deepEqual(scoped.rows.map((r) => r.id), [round.id]);

        // The single-round-trip reads (#203) embed set_config in the statement
        // itself (READ_SQL): the materialized CTE runs it and every subquery
        // correlates on its return value, so the RLS scans must see the tenant.
        // Prove that ordering under FORCE RLS as a non-superuser, with NO prior
        // setting on the connection — the exact texts the repo executes.
        const { READ_SQL } = require('../lib/repo/postgres');
        const native = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
        const list = await probe.query(native(READ_SQL.list), ['rls-probe']);
        assert.deepEqual(list.rows[0].rounds.map((r) => r.id), [round.id]);
        assert.equal(list.rows[0].members.length, 1);
        const one = await probe.query(native(READ_SQL.round), ['rls-probe', round.id, round.id, round.id, round.id]);
        assert.equal(one.rows[0].round.id, round.id);
        assert.equal(one.rows[0].members[0].data.name, 'M');
        const feed = await probe.query(native(READ_SQL.activities), ['rls-probe', round.id, round.id]);
        assert.equal(feed.rows[0].round.id, round.id);
        assert.deepEqual(feed.rows[0].acts, []);
        // The summary read joins across all five patterns (lateral + scalar
        // subqueries + nested aggregation) — same embedded set_config contract.
        const sums = await probe.query(native(READ_SQL.summaries), ['rls-probe']);
        assert.deepEqual(sums.rows[0].summaries.map((s) => s.id), [round.id]);
        assert.equal(sums.rows[0].summaries[0].memberCount, 1);
        // The single-round summary (#207 home-merge) shares the SUMMARY_OBJ body,
        // so it carries the same embedded-set_config-before-scan contract.
        const oneSum = await probe.query(native(READ_SQL.summary), ['rls-probe', round.id]);
        assert.equal(oneSum.rows[0].s.id, round.id);
        assert.equal(oneSum.rows[0].s.memberCount, 1);
        // The light validation reads follow the same embedded-set_config
        // contract as the assembled reads.
        const meta = await probe.query(native(READ_SQL.meta), ['rls-probe', round.id, round.id]);
        assert.equal(meta.rows[0].round.id, round.id);
        assert.equal(meta.rows[0].members.length, 1);
        const noSession = await probe.query(native(READ_SQL.session), ['rls-probe', 'nope', round.id]);
        assert.equal(noSession.rows[0].entity, null);
        // The statement-embedded setting must die WITH the statement: a plain
        // follow-up on the same connection is back to fail-closed zero rows.
        const after = await probe.query('SELECT count(*)::int AS n FROM rounds');
        assert.equal(after.rows[0].n, 0);
      } finally {
        await probe.end();
      }
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_rls_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_rls_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_rls_probe').catch(() => {});
      await admin.end();
    }
  });

  // The moderation admin escape (#268) must be probed through a PLAIN ROLE for
  // the same reason as above: this test file's own connection is a superuser and
  // bypasses RLS entirely, so the cross-tenant assertions in the shared contract
  // suite would pass even if the policy change were completely broken. Only this
  // probe can catch that — and a break would surface as "operator lookup finds
  // nothing" on a hardened deploy while CI stayed green.
  //
  // Two halves, and the second is the security-critical one:
  //   1. app.admin='on' WIDENS READS across tenants.
  //   2. It does NOT widen writes — INSERT, UPDATE *and* DELETE stay
  //      tenant-matched.
  //
  // DELETE is the one that matters most here and is easy to get wrong: Postgres
  // governs DELETE by USING **alone** (there is no WITH CHECK for DELETE), so
  // the tempting implementation — `OR app.admin` bolted onto the existing FOR
  // ALL policy's USING — would leave a cross-tenant DELETE wide open while
  // looking read-only. The migration instead adds a separate FOR SELECT policy;
  // the DELETE assertion below is what pins that down.
  // Erasure (#273) DELETEs round rows, and this file's own connection is a
  // superuser that bypasses RLS — so the shared contract suite would report a
  // green cascade even if the policy forbade it. Only a plain role proves the
  // delete actually lands on a hardened deploy.
  //
  // The specific trap: erasure must NOT be attempted under the app.admin escape,
  // which is FOR SELECT only. A DELETE there matches zero rows (DELETE is
  // governed by USING alone, and the admin policy contributes none for it), so
  // eraseAccount would silently report `rounds: 0` and erase nothing while
  // claiming success — the worst possible outcome for a legal duty. It therefore
  // runs through the ordinary tx(tenant, ...) path, which this asserts.
  test('erasure deletes tenant rows as a non-superuser under FORCE RLS', async () => {
    const assert = require('node:assert/strict');
    const tenant = `pg-erase-${Math.random().toString(16).slice(2)}`;
    const user = await repo.createUser({
      email: `${tenant}@example.com`,
      createdAt: '2026-07-20T00:00:00.000Z',
      tenantId: tenant,
      emailVerified: true,
      identities: [],
      verification: null,
      reset: null,
      refreshTokens: [],
    });
    const round = await repo.createRound(tenant, { name: 'To erase', members: ['Ann'] });
    await repo.createGame(tenant, round.id, {
      title: 'Covered', minPlayers: 1, maxPlayers: 4, image: '/uploads/pg-erase.jpg', source: null,
    });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      await admin.query('DROP ROLE IF EXISTS gs_erase_probe');
      await admin.query("CREATE ROLE gs_erase_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_erase_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_erase_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_erase_probe';
      url.password = 'probe';
      const probe = new Client({
        connectionString: url.toString(),
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await probe.connect();
      try {
        // A DELETE under the ADMIN escape matches nothing — the shape erasure
        // must not use, asserted so a later "simplification" onto atx() fails
        // loudly here instead of silently erasing nothing in production.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.admin', 'on', true)");
        const viaAdmin = await probe.query('DELETE FROM rounds WHERE id = $1', [round.id]);
        assert.equal(viaAdmin.rowCount, 0, 'the FOR SELECT admin escape must not delete');
        await probe.query('ROLLBACK');

        // …while the tenant-scoped path erasure actually uses does delete, and
        // the children cascade with the round.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
        const viaTenant = await probe.query('DELETE FROM rounds WHERE id = $1', [round.id]);
        assert.equal(viaTenant.rowCount, 1, 'the tenant-scoped path must delete');
        const games = await probe.query('SELECT count(*)::int AS n FROM games WHERE round_id = $1', [round.id]);
        assert.equal(games.rows[0].n, 0, 'children cascade with the round');
        await probe.query('ROLLBACK'); // leave the row for the repo call below
      } finally {
        await probe.end();
      }
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_erase_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_erase_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_erase_probe').catch(() => {});
      await admin.end();
    }

    // End to end through the repo itself.
    const out = await repo.eraseAccount(user.id);
    assert.equal(out.rounds, 1);
    assert.deepEqual(out.images, ['/uploads/pg-erase.jpg']);
    assert.equal(await repo.getUserById(user.id), null);
    assert.deepEqual(await repo.listRounds(tenant), []);
  });

  test('the moderation admin escape widens reads only, never writes', async () => {
    const assert = require('node:assert/strict');
    const a = await repo.createRound('esc-a', { name: 'A round', members: ['M'] });
    await repo.createGame('esc-a', a.id, {
      title: 'A game', minPlayers: 1, maxPlayers: 2, image: '/uploads/esc-a.jpg', source: null,
    });
    const b = await repo.createRound('esc-b', { name: 'B round', members: ['N'] });
    await repo.createGame('esc-b', b.id, {
      title: 'B game', minPlayers: 1, maxPlayers: 2, image: '/uploads/esc-b.jpg', source: null,
    });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      await admin.query('DROP ROLE IF EXISTS gs_esc_probe');
      await admin.query("CREATE ROLE gs_esc_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_esc_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_esc_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_esc_probe';
      url.password = 'probe';
      const probe = new Client({
        connectionString: url.toString(),
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await probe.connect();
      try {
        // Baseline: still fail-closed without either setting.
        const closed = await probe.query('SELECT count(*)::int AS n FROM games');
        assert.equal(closed.rows[0].n, 0);

        // 1. With the admin flag, a cross-tenant read sees BOTH tenants' rows —
        //    this is what makes findImageOwner work on a hardened deploy.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.admin', 'on', true)");
        const seen = await probe.query(
          "SELECT tenant_id FROM games WHERE data->>'image' IN ('/uploads/esc-a.jpg', '/uploads/esc-b.jpg') ORDER BY tenant_id"
        );
        assert.deepEqual(seen.rows.map((r) => r.tenant_id), ['esc-a', 'esc-b']);

        // 2a. …but the SAME transaction may not INSERT across tenants: the
        //     tenant policy's WITH CHECK has no admin escape.
        await assert.rejects(
          () => probe.query("INSERT INTO rounds(id, tenant_id, name) VALUES ('esc_x', 'esc-a', 'X')"),
          /row-level security/,
          'the admin flag must NOT permit a cross-tenant insert'
        );
        await probe.query('ROLLBACK');

        // 2b. …and it may not DELETE across tenants either. This is the
        //     assertion that catches the USING-only mistake: a DELETE is
        //     filtered by the tenant policy alone, so with the flag set (and no
        //     app.tenant_id) it must match ZERO rows rather than every tenant's.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.admin', 'on', true)");
        const del = await probe.query("DELETE FROM games WHERE data->>'image' = '/uploads/esc-a.jpg'");
        assert.equal(del.rowCount, 0, 'the admin flag must NOT permit a cross-tenant delete');
        // Same for a cross-tenant UPDATE.
        const upd = await probe.query("UPDATE games SET data = data || '{\"image\":null}'::jsonb WHERE data->>'image' = '/uploads/esc-a.jpg'");
        assert.equal(upd.rowCount, 0, 'the admin flag must NOT permit a cross-tenant update');
        await probe.query('ROLLBACK');

        // 3. The flag is transaction-local: the next statement on the same
        //    pooled connection is back to fail-closed.
        const after = await probe.query('SELECT count(*)::int AS n FROM games');
        assert.equal(after.rows[0].n, 0);

        // 4. The other half of 2b: the tenant-scoped path takedownImage
        //    actually uses DOES update. Without this, 2b alone would still pass
        //    if the policies refused the write to everyone — so the pair is what
        //    proves the escape is narrow rather than the table being read-only.
        //    Only a plain role can show it: the contract suite's connection is a
        //    superuser and bypasses RLS entirely.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.tenant_id', 'esc-a', true)");
        const scoped = await probe.query(
          "UPDATE games SET data = data || '{\"image\":null}'::jsonb WHERE data->>'image' = '/uploads/esc-a.jpg'"
        );
        assert.equal(scoped.rowCount, 1, 'the tenant-scoped write path must update');
        await probe.query('ROLLBACK');
      } finally {
        await probe.end();
      }
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_esc_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_esc_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_esc_probe').catch(() => {});
      await admin.end();
    }
  });

  // The re-tenant WRITE escape (#266) has been REMOVED (#405): the one-time
  // claim-'default'-tenant action ran during the #219 go-live and is gone, so the
  // standing cross-tenant SELECT+UPDATE escape pair (dropped by migration
  // 20260724140000_drop_retenant.js) has no remaining caller. This probes, through
  // a PLAIN ROLE, that the escape is genuinely gone — with app.retenant='on' set
  // (what rtx() used to do), a cross-tenant UPDATE now moves ZERO rows and a
  // cross-tenant SELECT sees nothing (RLS fails closed with no app.tenant_id). Only
  // a non-superuser proves it: the contract suite's connection bypasses RLS.
  test('the re-tenant escape is gone: app.retenant no longer widens SELECT or UPDATE', async () => {
    const assert = require('node:assert/strict');
    // A 'default' round the (now non-existent) escape would once have moved.
    const src = await repo.createRound('default', { name: 'Legacy', members: ['Z'] });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      await admin.query('DROP ROLE IF EXISTS gs_rt_probe');
      await admin.query("CREATE ROLE gs_rt_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_rt_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_rt_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_rt_probe';
      url.password = 'probe';
      const probe = new Client({
        connectionString: url.toString(),
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await probe.connect();
      // Set the flag exactly as the removed rtx() did. With the escape policies
      // dropped, the flag is now inert.
      const beginFlag = async () => {
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.retenant', 'on', true)");
      };
      try {
        // The escape no longer widens SELECT: without a tenant scope, RLS fails
        // closed, so the 'default' row is invisible even with the flag set.
        await beginFlag();
        const seen = await probe.query(
          "SELECT count(*)::int AS n FROM rounds WHERE tenant_id = 'default'",
        );
        assert.equal(seen.rows[0].n, 0, 'the retenant flag must no longer widen reads');
        await probe.query('ROLLBACK');

        // And it no longer permits the cross-tenant re-label: the WHERE scan sees
        // no rows (no SELECT escape) and there is no FOR UPDATE escape either, so
        // the UPDATE matches zero rows — the move is impossible now.
        await beginFlag();
        const moved = await probe.query("UPDATE rounds SET tenant_id = 'rt-target' WHERE tenant_id = 'default'");
        assert.equal(moved.rowCount, 0, 'the retenant flag must no longer permit a cross-tenant re-label');
        await probe.query('ROLLBACK');
      } finally {
        await probe.end();
      }
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_rt_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_rt_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_rt_probe').catch(() => {});
      await admin.end();
    }

    // The source round is untouched — it still lives under 'default'.
    assert.equal((await repo.getRound('default', src.id)).name, 'Legacy');
  });

  // Redaction (#275) is the third operator WRITE, after takedown (#268) and
  // erasure (#273), and it walks into the same trap as both — with a nastier
  // failure mode than either.
  //
  // The reads it needs (findRoundOwner / tenantSummary / roundContent) are
  // genuinely cross-tenant, so the tempting shape is to do the whole thing
  // inside atx(). Under that shape, on a hardened (non-superuser) deploy:
  //   - the SELECT succeeds     (the admin policy is FOR SELECT)
  //   - the UPDATE matches ZERO rows (it consults only the tenant policy, which
  //     contributes nothing when app.tenant_id is unset)
  // and because redactText derives its return value from the row it READ, it
  // would answer with a perfectly plausible { previous: 'the illegal title' },
  // the route would write a moderation-log entry, and the panel would report
  // success — while the reported content is still live for every user. A
  // takedown that did not take anything down, on the record as done.
  //
  // The contract suite cannot catch it (superuser connection, RLS bypassed), so
  // this pins the shape down through a plain role: admin-escape UPDATE = 0 rows,
  // tenant-scoped UPDATE = 1 row, and the repo method actually changes the value.
  test('redaction writes tenant-scoped, never under the read-only admin escape', async () => {
    const assert = require('node:assert/strict');
    const tenant = `pg-redact-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Illegal round name', members: ['Ann'] });
    const game = await repo.createGame(tenant, round.id, {
      title: 'Illegal title', minPlayers: 1, maxPlayers: 4, image: null, source: null,
    });
    // #1822's two kinds ride the same child: a loan (whose name also sits on an
    // ACTIVITIES row — a second RLS-scoped table) and a scoring category.
    await repo.setGameLoan(tenant, round.id, game.id, { to: 'Illegal borrower', since: '2026-11-03' });
    await repo.updateGame(tenant, round.id, game.id, { scoreCategories: [{ id: 'c1', name: 'Illegal category' }] });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      await admin.query('DROP ROLE IF EXISTS gs_redact_probe');
      await admin.query("CREATE ROLE gs_redact_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_redact_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_redact_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_redact_probe';
      url.password = 'probe';
      const probe = new Client({
        connectionString: url.toString(),
        ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      });
      await probe.connect();
      try {
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.admin', 'on', true)");
        // The read the escape exists for still works — that is what makes the
        // wrong shape look correct in review.
        const seen = await probe.query('SELECT name FROM rounds WHERE id = $1', [round.id]);
        assert.equal(seen.rows[0].name, 'Illegal round name', 'the escape must still read');
        // …and the write silently does nothing.
        const viaAdmin = await probe.query(
          'UPDATE rounds SET name = $2 WHERE id = $1', [round.id, '[entfernt]'],
        );
        assert.equal(viaAdmin.rowCount, 0, 'the FOR SELECT admin escape must not update');
        const viaAdminGame = await probe.query(
          'UPDATE games SET data = data || \'{"title":"[entfernt]"}\'::jsonb WHERE id = $1', [game.id],
        );
        assert.equal(viaAdminGame.rowCount, 0, 'the FOR SELECT admin escape must not update games');
        await probe.query('ROLLBACK');

        // The path redactText actually uses does write.
        await probe.query('BEGIN');
        await probe.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
        const viaTenant = await probe.query(
          'UPDATE rounds SET name = $2 WHERE id = $1', [round.id, '[entfernt]'],
        );
        assert.equal(viaTenant.rowCount, 1, 'the tenant-scoped path must update');
        await probe.query('ROLLBACK'); // leave the row for the repo call below
      } finally {
        await probe.end();
      }

      // The decisive step — and the reason this probe is not just the erasure
      // one again. Everything above proves the POLICY shape; none of it proves
      // redactText USES the right path, because this file's own repo connection
      // is a superuser that bypasses RLS entirely: a redactText rewritten onto
      // atx() passes every assertion above and every case in the contract suite.
      //
      // So run the method itself as the plain role, in a child process, where
      // lib/repo/postgres.js builds its knex against the probe connection. Under
      // the wrong shape the SELECT still succeeds (FOR SELECT escape) so the
      // child still prints a plausible `previous`, and the UPDATE silently
      // matches nothing — which the stored-value assertion after this block is
      // what catches. Verified by deliberately breaking redactText: this is the
      // only assertion in the file that goes red.
      const url2 = new URL(process.env.DATABASE_URL);
      url2.username = 'gs_redact_probe';
      url2.password = 'probe';
      const child = execFileSync(process.execPath, ['-e', `
        const repo = require(${JSON.stringify(require.resolve('../lib/repo/postgres'))});
        repo.redactText(${JSON.stringify({ kind: 'game', roundId: round.id, id: game.id })}, '[entfernt]')
          .then(async (out) => {
            console.log('RESULT:' + JSON.stringify(out));
            await repo.redactText(${JSON.stringify({ kind: 'loan', roundId: round.id, id: game.id })}, '[entfernt]');
            await repo.redactText(${JSON.stringify({ kind: 'scoreCategory', roundId: round.id, id: 'c1' })}, '[entfernt]');
            return repo.end();
          })
          .catch((err) => { console.error(err.stack); process.exit(1); });
      `], { env: { ...process.env, DATABASE_URL: url2.toString() }, encoding: 'utf8' });

      const line = child.split('\n').find((l) => l.startsWith('RESULT:'));
      assert.ok(line, `the probe child produced no result: ${child}`);
      assert.equal(JSON.parse(line.slice('RESULT:'.length)).previous, 'Illegal title');
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_redact_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_redact_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_redact_probe').catch(() => {});
      await admin.end();
    }

    // The value must actually have CHANGED, not merely been reported as changed.
    const after = await repo.getRound(tenant, round.id);
    assert.equal(after.games[0].title, '[entfernt]', 'the redaction did not land as a non-superuser');
    assert.equal(after.games[0].loan.to, '[entfernt]', 'the loan redaction did not land as a non-superuser');
    assert.equal(after.games[0].scoreCategories[0].name, '[entfernt]', 'the category redaction did not land');
    const lentLine = (await repo.listActivities(tenant, round.id)).find((a) => a.type === 'game_lent');
    assert.equal(lentLine.to, '[entfernt]', 'the Chronik copy of the borrower did not change as a non-superuser');
    // #1825: the game's title is copied onto its Chronik lines too (game_added
    // here, and the game_lent line above), a second RLS-scoped table.
    const titleLines = (await repo.listActivities(tenant, round.id)).filter((a) => a.gameId === game.id);
    assert.ok(titleLines.length >= 2);
    assert.deepEqual([...new Set(titleLines.map((a) => a.title))], ['[entfernt]'],
      'the Chronik copy of the title did not change as a non-superuser');

    // The cross-tenant reads resolve without any tenant scope in hand — that is
    // the half the admin escape legitimately provides.
    assert.equal((await repo.findRoundOwner(round.id)).tenantId, tenant);
    assert.equal((await repo.tenantSummary(tenant)).totals.games, 1);
    assert.equal((await repo.roundContent(round.id)).games[0].title, '[entfernt]');
  });

  // The round chat (#1781) adds two operator-side WRITES that cross tenants —
  // removing a reported message, and erasing an account's messages in rounds
  // it does not own. Both must resolve the tenant under atx() and delete under
  // tx(tenant): a DELETE inside the FOR SELECT escape matches zero rows while
  // the call still reports success. This file's own connection is a superuser,
  // so only the methods run AS A PLAIN ROLE can see that (admin-cross-tenant-
  // escape.md §4); the stored rows are checked afterwards, never the return.
  test('chat removal and erasure delete as a non-superuser under FORCE RLS', async () => {
    const assert = require('node:assert/strict');
    const owner = `pg-chat-${Math.random().toString(16).slice(2)}`;
    const now = new Date().toISOString();
    const round = await repo.createRound(owner, { name: 'Chat', members: ['Ann'] });
    const author = await repo.createUser({ tenantId: `${owner}-author`, createdAt: now, username: `chat${owner.slice(-6)}` });
    const reported = await repo.createRoundMessage(owner, round.id, { authorUserId: 'someone', text: 'gemeldet', at: now });
    const authored = await repo.createRoundMessage(owner, round.id, { authorUserId: author.id, text: 'von mir', at: now });
    const kept = await repo.createRoundMessage(owner, round.id, { authorUserId: 'someone', text: 'bleibt', at: now });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    try {
      await admin.query('DROP ROLE IF EXISTS gs_chat_probe');
      await admin.query("CREATE ROLE gs_chat_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_chat_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_chat_probe');
      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_chat_probe';
      url.password = 'probe';
      const child = execFileSync(process.execPath, ['-e', `
        const repo = require(${JSON.stringify(require.resolve('../lib/repo/postgres'))});
        (async () => {
          const page = await repo.listRoundMessages(${JSON.stringify(owner)}, ${JSON.stringify(round.id)});
          const removed = await repo.removeRoundMessage(${JSON.stringify(reported.id)});
          await repo.eraseAccount(${JSON.stringify(author.id)});
          console.log('RESULT:' + JSON.stringify({ seen: page.messages.length, removed: !!removed }));
          await repo.end();
        })().catch((err) => { console.error(err.stack); process.exit(1); });
      `], { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8' });
      const line = child.split('\n').find((l) => l.startsWith('RESULT:'));
      assert.ok(line, `the probe child produced no result: ${child}`);
      assert.deepEqual(JSON.parse(line.slice('RESULT:'.length)), { seen: 3, removed: true },
        'the plain role reads the thread under its tenant');
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_chat_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_chat_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_chat_probe').catch(() => {});
      await admin.end();
    }

    assert.equal(await repo.getRoundMessage(owner, round.id, reported.id), null, 'the operator removal did not land');
    assert.equal(await repo.getRoundMessage(owner, round.id, authored.id), null,
      "erasure left the account's message in another tenant's round");
    assert.ok(await repo.getRoundMessage(owner, round.id, kept.id), 'an unrelated message survives both');
    await repo.deleteRound(owner, round.id);
  });

  // instanceMetrics (#404) is the fourth cross-tenant operator READ, and it
  // fails in the quietest way of all of them: rounds/games/sessions are
  // RLS-scoped, so without atx() a non-superuser connection sees ZERO rows —
  // no error, no exception, just a Kennzahlen card reporting a perfectly
  // plausible 0 rounds / 0 games on a production instance full of data.
  //
  // The contract suite cannot catch it (superuser connection, RLS bypassed), so
  // this runs the method itself as a plain role in a child process, where
  // lib/repo/postgres.js builds its knex against the probe connection.
  test('instanceMetrics reads the round tables under the admin escape', async () => {
    const assert = require('node:assert/strict');
    const tenant = `pg-metrics-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Gezählt', members: ['Ann'] });
    const counted = await repo.createGame(tenant, round.id, {
      title: 'Gezähltes Spiel', minPlayers: 1, maxPlayers: 4, image: null, source: null,
    });
    // A purchase price, so the Spiele adoption figures (#1803) read from the
    // RLS-scoped `games` table have something to find.
    await repo.updateGame(tenant, round.id, counted.id, { purchasePrice: { amount: 999, currency: 'EUR' } });
    // A verdict on the session and a challenge on the round (#1823), so the
    // adoption figures read from the RLS-scoped tables have something to find:
    // a zero there is exactly what a read outside atx() would report.
    const played = await repo.createSession(tenant, round.id, {
      gameIds: [counted.id], votes: {}, createdAt: new Date().toISOString(), finished: true,
      chosenGameId: counted.id,
    });
    await repo.setSessionVerdict(tenant, round.id, played.id, round.members[0].id, counted.id, 4);
    await repo.setChallenge(tenant, round.id, {
      challenge: { kind: 'sessions', n: 3, startedAt: '2026-11-01T10:00:00.000Z', deadline: '2026-12-31T22:59:59.999Z' },
      history: [],
    });
    // #1781/#1782: the chat peak and the chat/comment figures read
    // round_messages, RLS-scoped like the rest.
    await repo.createRoundMessage(tenant, round.id, { authorUserId: 'u', text: 'hi', at: new Date().toISOString() });
    await repo.createRoundMessage(tenant, round.id, {
      authorUserId: 'u', text: 'gut', at: new Date().toISOString(), sessionId: played.id,
    });
    /* An account whose OWN tenant holds that round (#1174). „Konten ohne Runde"
       joins `users` (no RLS) to `rounds` (RLS-scoped), so outside atx() the
       rounds side matches nothing and EVERY account reads as roundless — a
       number that is not merely zero but confidently wrong in the flattering
       direction. This account is what makes the two answers differ. */
    await repo.createUser({
      email: `${tenant}@example.test`,
      username: tenant,
      tenantId: tenant,
      createdAt: new Date().toISOString(),
      emailVerified: true,
      identities: [],
      verification: null,
      reset: null,
      refreshTokens: [],
      // Answered, so the design tile counts it (#1362): its lines count only
      // accounts that answered the chooser, and the plain-role probe below
      // asserts they are non-empty.
      design: 'tisch',
      designChooserSeen: '2026-09-22',
    });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    let out;
    try {
      await admin.query('DROP ROLE IF EXISTS gs_metrics_probe');
      await admin.query("CREATE ROLE gs_metrics_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_metrics_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_metrics_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_metrics_probe';
      url.password = 'probe';
      const child = execFileSync(process.execPath, ['-e', `
        const repo = require(${JSON.stringify(require.resolve('../lib/repo/postgres'))});
        repo.instanceMetrics()
          .then((m) => { console.log('RESULT:' + JSON.stringify(m)); return repo.end(); })
          .catch((err) => { console.error(err.stack); process.exit(1); });
      `], { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8' });

      const line = child.split('\n').find((l) => l.startsWith('RESULT:'));
      assert.ok(line, `the probe child produced no result: ${child}`);
      out = JSON.parse(line.slice('RESULT:'.length));
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_metrics_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_metrics_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_metrics_probe').catch(() => {});
      await admin.end();
    }

    // The rows belong to a tenant the probe never scoped itself to, so a
    // non-zero count is only reachable through the FOR SELECT admin escape.
    assert.ok(out.rounds.total >= 1, 'rounds were invisible without the admin escape');
    assert.ok(out.content.games >= 1, 'games were invisible without the admin escape');
    assert.ok(out.content.sessions >= 1, 'sessions were invisible without the admin escape');
    assert.ok(out.peaks.gamesPerRound >= 1, 'the games peak was invisible without the admin escape');
    assert.ok(out.peaks.messagesPerTenant >= 1, 'the chat peak was invisible without the admin escape');

    /* The #1124 adoption figures, and the reason this probe exists at all: they
       are computed from `games`, `sessions` and `rounds`, all RLS-scoped, so a
       read outside atx() returns ZERO ROWS RATHER THAN AN ERROR — the panel
       would report „nobody uses anything" on a production instance full of data
       while every superuser-run test stayed green. A zero is a plausible reading
       for an adoption figure, which is what makes it dangerous.

       (This replaces the same assertion on the weekly session series, which
       #1124 removed along with both charts.) */
    assert.ok(out.adoption.sessionsWithVerdicts >= 1,
      'the session adoption figures were empty without the admin escape — not reading under atx()');
    assert.ok(out.adoption.roundsWithChallenge >= 1,
      'the round adoption figures were empty without the admin escape');
    /* #1823: chat and comments read round_messages, RLS-scoped with an
       admin-read policy — outside atx() both read a plausible „nobody chats". */
    assert.ok(out.adoption.roundsWithChat >= 1, 'the chat figure was empty without the admin escape');
    assert.ok(out.adoption.sessionsWithComment >= 1, 'the comment figure was empty without the admin escape');
    assert.ok(out.adoption.lastWeek.messages >= 2, 'the weekly message count was empty without the admin escape');
    assert.ok(out.adoption.gamesWithPurchasePrice >= 1,
      'the Spiele adoption figures were empty without the admin escape');
    /* The design tile (#1201) reads `users`, which carries no RLS — so it is
       plain knex, not atx(), and must still come back under a plain role. The
       seeded account above answered the chooser, so it counts on a line and a
       zero would be a dropped read. */
    assert.ok(Object.values(out.designAdoption.byDesign).reduce((a, b) => a + b, 0) >= 1,
      'the design tile saw no account under a plain role');
    // The switch-back share is gone from the payload (#1480).
    assert.deepEqual(Object.keys(out.designAdoption), ['byDesign']);
    /* The Konten twins (#1480) read `users` on plain knex like the account
       figures beside them. The seeded account is verified, so a zero would be
       a dropped read rather than an empty instance. */
    assert.ok(out.adoption.accountsVerified >= 1, 'accountsVerified saw no account under a plain role');
    assert.equal(typeof out.adoption.roundsWithRetired, 'number');
    assert.equal(typeof out.accounts.withAvatar, 'number');
    // round_invite_links and price_watches are deliberately NOT RLS-scoped, so
    // they are read on plain knex — they must still come back under a plain role.
    assert.equal(typeof out.adoption.roundsWithInviteLink, 'number');
    assert.equal(typeof out.adoption.accountsWithPriceWatch, 'number');
    /* The funnel and the habit bands (#1174) read `sessions`, RLS-scoped like
       the rest — and an all-zero funnel is the most plausible-looking wrong
       answer on the card, because „nobody finishes a session" is exactly the
       problem it was built to detect. */
    assert.ok(out.adoption.funnel.started >= 1,
      'the funnel was empty without the admin escape — not reading under atx()');
    assert.ok(out.adoption.funnel.played >= 1, 'the played stage was invisible without the escape');
    assert.ok(out.adoption.roundsByFinished.one >= 1,
      'the habit bands were invisible without the admin escape');
    /* The sharpest of the lot: without the escape the `rounds` side of the
       anti-join matches nothing, so every account reads as roundless and the
       two figures become EQUAL. The seeded account above holds a round, so a
       correct read must leave at least one account out of the count. */
    assert.ok(out.adoption.accountsWithoutRound < out.adoption.accountsTotal,
      'every account read as roundless — the rounds anti-join ran outside atx()');
    // pg returns count() as a bigint STRING; a missing ::int would make this
    // backend answer '1' where the JSON one answers 1.
    for (const n of [out.rounds.total, out.content.games, out.social.friendships,
      out.peaks.tagsPerRound, out.adoption.funnel.rated, out.adoption.accountsWithoutRound]) {
      assert.equal(typeof n, 'number');
    }
  });

  // publicGameAggregates (#564) is the fifth cross-tenant read, and the highest
  // stakes of them so far: it feeds a PUBLIC page. Without atx() a non-superuser
  // connection sees zero rows — no error — so production's landing page would
  // publish a confident "nothing here yet" while every superuser test stayed
  // green. Same child-process shape as the two probes above, for the same
  // reason: this file's own connection is a superuser and bypasses RLS.
  test('publicGameAggregates reads the round tables under the admin escape', async () => {
    const assert = require('node:assert/strict');
    const tenant = `pg-pubstats-${Math.random().toString(16).slice(2)}`;
    const externalId = `probe-${Math.random().toString(16).slice(2)}`;
    const round = await repo.createRound(tenant, { name: 'Öffentlich', members: ['Ann'] });
    const game = await repo.createGame(tenant, round.id, {
      title: 'Getippter Titel', minPlayers: 1, maxPlayers: 4, image: null,
      source: { provider: 'bgg', externalId, url: null },
    });
    const [ann] = (await repo.getRound(tenant, round.id)).members;
    const at = new Date().toISOString();
    await repo.createSession(tenant, round.id, {
      gameIds: [game.id], createdAt: at, finished: true, finishedAt: at, chosenGameId: game.id,
      votes: { [ann.id]: { [game.id]: { rating: 4 } } },
    });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    let rows;
    let history;
    try {
      await admin.query('DROP ROLE IF EXISTS gs_pubstats_probe');
      await admin.query("CREATE ROLE gs_pubstats_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_pubstats_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_pubstats_probe');

      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_pubstats_probe';
      url.password = 'probe';
      const child = execFileSync(process.execPath, ['-e', `
        const repo = require(${JSON.stringify(require.resolve('../lib/repo/postgres'))});
        Promise.all([repo.publicGameAggregates(), repo.publicPlayHistory('9999-12-31T00:00:00.000Z')])
          .then(([r, h]) => { console.log('RESULT:' + JSON.stringify(r)); console.log('HISTORY:' + JSON.stringify(h)); return repo.end(); })
          .catch((err) => { console.error(err.stack); process.exit(1); });
      `], { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8' });

      const line = child.split('\n').find((l) => l.startsWith('RESULT:'));
      assert.ok(line, `the probe child produced no result: ${child}`);
      rows = JSON.parse(line.slice('RESULT:'.length));
      const hist = child.split('\n').find((l) => l.startsWith('HISTORY:'));
      history = JSON.parse(hist.slice('HISTORY:'.length));
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_pubstats_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_pubstats_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_pubstats_probe').catch(() => {});
      await admin.end();
    }

    // The row belongs to a tenant the probe never scoped itself to, so reaching
    // it at all is only possible through the FOR SELECT admin escape. Asserted
    // per aggregate, because the three reads are three separate statements and a
    // missed atx() on any one of them would zero only that column.
    const row = rows.find((r) => r.externalId === externalId);
    assert.ok(row, 'the games read was invisible without the admin escape');
    // The past-winners read (#1732) is a fourth statement under the same escape.
    assert.equal(history.filter((h) => h.externalId === externalId).length, 1,
      'the play-history read was invisible without the admin escape');
    assert.equal(row.owners, 1, 'the owner read was invisible without the admin escape');
    assert.equal(row.plays.week.count, 1, 'the plays read was invisible without the admin escape');
    assert.equal(row.ratings.count, 1, 'the ratings read was invisible without the admin escape');
    assert.deepEqual(row.ratings.tiles, [0, 0, 0, 0, 1, 0]);
    // pg hands an uncast aggregate back as a STRING; a missing ::int would
    // answer '1' here while the JSON backend answers 1.
    row.ratings.tiles.forEach((n, i) => assert.equal(typeof n, 'number', `tiles[${i}]`));
    // And nothing user-authored crossed the boundary, even under the escape.
    assert.ok(!JSON.stringify(rows).includes('Getippter Titel'));
  });

  /* „Spieleinstellungen" (#1786), as a NON-superuser. gameScoringRounds reads
     games and sessions, both RLS-scoped: outside atx() a plain role sees ZERO
     rows with no error, and the operator's queue would read as "no game has
     ever been scored" on production only. The settings writes run on the same
     role, because the table is global and must need no tenant setting at all.
     #1787's category list reads `games` the same way and is checked alongside. */
  test('the scoring queue reads under the admin escape and the settings table needs no tenant, as a plain role', async () => {
    const assert = require('node:assert/strict');
    const tenant = `t-scoring-${Date.now()}`;
    const bggId = String(700000000 + Math.floor(Math.random() * 1e8));
    const round = await repo.createRound(tenant, { name: 'Probe', members: ['A'], importFromRoundId: null });
    const game = await repo.createGame(tenant, round.id, {
      title: 'Golf', minPlayers: 1, maxPlayers: 4, image: null, source: { provider: 'bgg', externalId: bggId, url: null },
    });
    await repo.updateGame(tenant, round.id, game.id, { lowScoreWins: true, scoreCategories: [{ id: 'c1', name: 'Löcher' }] });
    await repo.createSession(tenant, round.id, {
      createdAt: 't', gameIds: [game.id], votes: {}, chosenGameId: game.id, chosenAt: 't',
      finished: true, finishedAt: 't', winnerIds: [], cancelled: false, cancelledAt: null, done: true, scores: { m1: 3 },
    });

    const admin = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();
    let out;
    try {
      await admin.query('DROP ROLE IF EXISTS gs_scoring_probe');
      await admin.query("CREATE ROLE gs_scoring_probe LOGIN PASSWORD 'probe'");
      await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gs_scoring_probe');
      await admin.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO gs_scoring_probe');
      const url = new URL(process.env.DATABASE_URL);
      url.username = 'gs_scoring_probe';
      url.password = 'probe';
      const child = execFileSync(process.execPath, ['-e', `
        const repo = require(${JSON.stringify(require.resolve('../lib/repo/postgres'))});
        (async () => {
          const rows = (await repo.gameScoringRounds()).filter((r) => r.bggId === ${JSON.stringify(bggId)});
          await repo.putGameScoringSetting(${JSON.stringify(bggId)}, { state: 'confirmed', lowScoreWins: false });
          const stored = await repo.getGameScoringSetting(${JSON.stringify(bggId)});
          const removed = await repo.deleteGameScoringSetting(${JSON.stringify(bggId)});
          const catRows = (await repo.gameCategoryRounds()).filter((r) => r.bggId === ${JSON.stringify(bggId)});
          await repo.putGameCategorySetting(${JSON.stringify(bggId)}, { state: 'dismissed', dismissedAtRounds: 1, dismissedAtSets: 1 });
          const catStored = await repo.getGameCategorySetting(${JSON.stringify(bggId)});
          const catRemoved = await repo.deleteGameCategorySetting(${JSON.stringify(bggId)});
          // #1788: the records recompute reads the same RLS tables, and its two
          // global tables must need no tenant setting either.
          const recSources = (await repo.gameRecordSources()).filter((r) => r.id === ${JSON.stringify(round.id)});
          const reviewKey = 'probe/' + ${JSON.stringify(bggId)};
          await repo.putScoreReview(reviewKey, { state: 'flagged' });
          const reviewSeen = (await repo.listScoreReviews()).some((r) => r.key === reviewKey);
          const reviewDropped = await repo.deleteScoreReviews([reviewKey]);
          const recordsListed = Array.isArray(await repo.listGameRecords());
          console.log('RESULT:' + JSON.stringify({ rows, stored, removed, catRows, catStored, catRemoved,
            recSources, reviewSeen, reviewDropped, recordsListed }));
          await repo.end();
        })().catch((err) => { console.error(err.stack); process.exit(1); });
      `], { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8' });
      const line = child.split('\n').find((l) => l.startsWith('RESULT:'));
      assert.ok(line, `the probe child produced no result: ${child}`);
      out = JSON.parse(line.slice('RESULT:'.length));
    } finally {
      await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gs_scoring_probe').catch(() => {});
      await admin.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM gs_scoring_probe').catch(() => {});
      await admin.query('DROP ROLE IF EXISTS gs_scoring_probe').catch(() => {});
      await admin.end();
    }
    assert.deepEqual(out.rows, [{ bggId, low: true, titles: ['Golf'] }],
      'the scored round was invisible without the admin escape — not reading under atx()');
    assert.deepEqual(out.stored, { bggId, state: 'confirmed', lowScoreWins: false });
    assert.equal(out.removed, true);
    assert.deepEqual(out.catRows, [{ bggId, sets: [['Löcher']], titles: ['Golf'] }],
      'the category set was invisible without the admin escape — not reading under atx()');
    assert.deepEqual(out.catStored, { bggId, state: 'dismissed', dismissedAtRounds: 1, dismissedAtSets: 1 });
    assert.equal(out.recSources.length, 1,
      'the scored round was invisible to the records recompute — not reading under atx()');
    assert.deepEqual([out.recSources[0].sessions.length, out.recSources[0].games.length, out.recSources[0].members.length], [1, 1, 1]);
    assert.deepEqual([out.reviewSeen, out.reviewDropped, out.recordsListed], [true, 1, true]);
    assert.equal(out.catRemoved, true);
    await repo.deleteRound(tenant, round.id);
  });
}
