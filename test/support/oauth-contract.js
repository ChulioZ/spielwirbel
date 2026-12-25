'use strict';

/*
 * The OAuth record store (#1898) as a backend-parameterized contract, beside
 * push-contract.js for the same reason: a global, account-keyed store that
 * touches no round. test/repo.test.js runs it on the JSON backend,
 * test/repo.postgres.test.js on PostgreSQL.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

module.exports = function oauthContract(repo) {
  const uniq = () => crypto.randomBytes(6).toString('hex');
  const at = '2026-12-24T10:00:00.000Z';
  const later = '2026-12-25T10:00:00.000Z';

  async function account() {
    const u = uniq();
    const user = await repo.createUser({
      email: `${u}@example.com`, username: `oa${u}`, createdAt: at, tenantId: `t-${u}`,
      emailVerified: true, identities: [], verification: null, reset: null, refreshTokens: [],
    });
    return user.id;
  }

  async function grant(userId, over = {}) {
    const id = `g-${uniq()}`;
    await repo.putOauthRecord({
      kind: 'Grant', id, grantId: id, userId, clientId: `c-${uniq()}`, createdAt: at, expiresAt: null,
      data: { clientName: 'Claude', scopes: ['read'], payload: { x: 1 } }, ...over,
    });
    return id;
  }
  async function token(kind, userId, grantId, over = {}) {
    const id = `k-${uniq()}`;
    await repo.putOauthRecord({ kind, id, userId, grantId, clientId: 'c', data: { payload: {} }, createdAt: at, expiresAt: later, ...over });
    return id;
  }

  test('oauth: a record round-trips whole, and re-putting keeps createdAt', async () => {
    const id = uniq();
    const rec = { kind: 'AccessToken', id, userId: 'u', grantId: 'g', clientId: 'c', data: { payload: { a: [1, { b: null }] } }, createdAt: at, expiresAt: later };
    await repo.putOauthRecord(rec);
    assert.deepEqual(await repo.getOauthRecord('AccessToken', id), { ...rec, consumedAt: null });
    await repo.putOauthRecord({ ...rec, userId: undefined, grantId: undefined, clientId: undefined, expiresAt: undefined, createdAt: later, data: { payload: {} } });
    assert.deepEqual(await repo.getOauthRecord('AccessToken', id), {
      kind: 'AccessToken', id, userId: null, grantId: null, clientId: null, data: { payload: {} }, createdAt: at, expiresAt: null, consumedAt: null,
    });
    assert.equal(await repo.getOauthRecord('RefreshToken', id), null, 'the kind is part of the key');
    assert.equal(await repo.deleteOauthRecord('AccessToken', id), true);
    assert.equal(await repo.deleteOauthRecord('AccessToken', id), false);
  });

  test('oauth: of two racing consumes exactly one wins', async () => {
    const id = await token('RefreshToken', 'u', 'g');
    const won = await Promise.all([repo.consumeOauthRecord('RefreshToken', id, later), repo.consumeOauthRecord('RefreshToken', id, later)]);
    assert.deepEqual(won.sort(), [false, true]);
    assert.equal((await repo.getOauthRecord('RefreshToken', id)).consumedAt, later);
    assert.equal(await repo.consumeOauthRecord('RefreshToken', 'nope', later), false);
  });

  test('oauth: grants list newest first, without the stored payload, and record their last use', async () => {
    const a = await account();
    const first = await grant(a);
    const second = await grant(a, { createdAt: later, data: { clientName: 'Other', scopes: ['read', 'write'], payload: {} } });
    await grant(await account());
    await repo.touchOauthGrant(first, later);
    const list = await repo.listOauthGrants(a);
    assert.deepEqual(list.map((g) => g.id), [second, first]);
    assert.deepEqual({ ...list[1], clientId: 'x' }, { id: first, clientId: 'x', clientName: 'Claude', scopes: ['read'], createdAt: at, lastUsedAt: later });
    assert.equal(list[0].lastUsedAt, null);
    assert.deepEqual((await repo.getOauthRecord('Grant', first)).data.payload, { x: 1 }, 'touching keeps the rest');
  });

  test('oauth: revoking takes the grant and everything under it, and only the owner may', async () => {
    const a = await account();
    const b = await account();
    const g = await grant(a);
    const kept = await grant(a);
    const at1 = await token('AccessToken', a, g);
    const rt1 = await token('RefreshToken', a, g);
    const other = await token('AccessToken', a, kept);
    assert.equal(await repo.revokeOauthGrant(b, g), false);
    assert.ok(await repo.getOauthRecord('AccessToken', at1), 'another account must not be able to revoke');
    assert.equal(await repo.revokeOauthGrant(a, g), true);
    for (const [k, id] of [['Grant', g], ['AccessToken', at1], ['RefreshToken', rt1]]) {
      assert.equal(await repo.getOauthRecord(k, id), null, `${k} survived the revoke`);
    }
    assert.ok(await repo.getOauthRecord('AccessToken', other));
    assert.equal(await repo.revokeOauthGrant(a, g), false);
  });

  test('oauth: revoking all grants of an account leaves other accounts alone', async () => {
    const a = await account();
    const b = await account();
    const g1 = await grant(a);
    await grant(a);
    const t = await token('RefreshToken', a, g1);
    const theirs = await grant(b);
    assert.equal(await repo.revokeOauthGrantsOf(a), 2);
    assert.deepEqual(await repo.listOauthGrants(a), []);
    assert.equal(await repo.getOauthRecord('RefreshToken', t), null);
    assert.deepEqual((await repo.listOauthGrants(b)).map((x) => x.id), [theirs]);
    assert.equal(await repo.revokeOauthGrantsOf(a), 0);
  });

  test('oauth: the purge drops expired records, dead grants and unused clients, and nothing else', async () => {
    const a = await account();
    const client = async (createdAt) => {
      const id = `c-${uniq()}`;
      await repo.putOauthRecord({ kind: 'Client', id, clientId: id, data: { payload: {} }, createdAt });
      return id;
    };
    const old = '2026-01-01T00:00:00.000Z';
    const usedClient = await client(old);
    const unusedClient = await client(old);
    const freshClient = await client(at);
    const live = await grant(a, { createdAt: old, clientId: usedClient });
    const liveToken = await token('RefreshToken', a, live);
    const dead = await grant(a, { createdAt: old });
    const gone = await token('AccessToken', a, dead, { expiresAt: '2026-01-02T00:00:00.000Z' });
    const young = await grant(a, { createdAt: at });
    await repo.purgeOauthRecords({ now: at, idleBefore: '2026-12-24T09:00:00.000Z', clientsBefore: '2026-06-01T00:00:00.000Z' });
    const there = async (k, id) => (await repo.getOauthRecord(k, id)) !== null;
    assert.equal(await there('AccessToken', gone), false, 'expired');
    assert.equal(await there('Grant', dead), false, 'nothing usable left under it');
    assert.equal(await there('Client', unusedClient), false);
    assert.equal(await there('Grant', live), true);
    assert.equal(await there('RefreshToken', liveToken), true);
    assert.equal(await there('Client', usedClient), true);
    assert.equal(await there('Client', freshClient), true);
    assert.equal(await there('Grant', young), true, 'a grant whose code is not issued yet');
  });

  test('oauth: the purge keeps only the newest never-connected clients, and every connected one', async () => {
    const a = await account();
    const ids = [];
    for (const day of ['01', '02', '03', '04']) {
      const id = `c-${uniq()}`;
      await repo.putOauthRecord({ kind: 'Client', id, clientId: id, data: { payload: {} }, createdAt: `2027-01-${day}T00:00:00.000Z` });
      ids.push(id);
    }
    await grant(a, { createdAt: at, clientId: ids[0] });
    await repo.purgeOauthRecords({
      now: at, idleBefore: '2026-01-01T00:00:00.000Z', clientsBefore: '2026-01-01T00:00:00.000Z', keepUnused: 2,
    });
    const left = [];
    for (const id of ids) left.push((await repo.getOauthRecord('Client', id)) !== null);
    assert.deepEqual(left, [true, false, true, true], 'the connected one and the two newest');
  });

  test('oauth: export names the apps without ids or hashes, and erasure removes everything', async () => {
    const a = await account();
    const g = await grant(a);
    const t = await token('AccessToken', a, g);
    const out = await repo.exportAccountData(a, 'nobody');
    assert.deepEqual(out.connectedApps, [{ clientName: 'Claude', scopes: ['read'], createdAt: at, lastUsedAt: null }]);
    await repo.eraseAccount(a);
    assert.equal(await repo.getOauthRecord('Grant', g), null);
    assert.equal(await repo.getOauthRecord('AccessToken', t), null);
  });
};
