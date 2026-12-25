'use strict';

/*
 * oidc-provider's storage adapter over the repo's OAuth records (#1898).
 *
 * WHAT IS HASHED. The library uses a code's or a token's raw value as its id AND
 * repeats it inside the payload as `jti`. Both halves are handled here, or a
 * hashed key would sit beside the plain token it hides: the id is stored as its
 * SHA-256, and `jti` is dropped on the way in and put back from the lookup value
 * on the way out. A Client id and a Grant id are not credentials and stay as
 * they are, because the connected-apps list addresses grants by id.
 *
 * SESSIONS ARE NOT STORED. The library would otherwise keep its own signed-in
 * session per browser and answer the next authorization request from it — so a
 * second person at the same browser would connect an app to the first one's
 * account without being asked. Every request starts with no session, and only a
 * decision made on our own consent screen (which requires our own sign-in) can
 * finish one.
 */

const repo = require('../repo');
const { hashToken } = require('../accounts');

const PLAIN_ID = new Set(['Client', 'Grant']);
const nowIso = () => new Date().toISOString();
const epoch = (iso) => Math.floor(Date.parse(iso) / 1000);

// `lostRace` builds the error thrown at the loser of two simultaneous uses of
// one code or refresh token: the library checks `consumed` and marks it in two
// steps, so without this both could be answered with tokens.
module.exports = function makeAdapter({ resource, lostRace }) {
  return class OauthAdapter {
    constructor(kind) {
      this.kind = kind;
      this.key = (id) => (PLAIN_ID.has(kind) ? id : hashToken(id));
    }

    async upsert(id, payload, expiresIn) {
      if (this.kind === 'Session') return;
      const stored = { ...payload };
      if (!PLAIN_ID.has(this.kind)) delete stored.jti; // the raw credential
      const data = { payload: stored };
      if (this.kind === 'Grant') {
        // Copied onto the grant so the connected-apps list and the export name
        // the app without a second lookup, and still do if its client row goes.
        const client = await repo.getOauthRecord('Client', payload.clientId);
        data.clientName = (client && client.data.payload.client_name) || null;
        data.scopes = String((payload.resources && payload.resources[resource]) || '').split(' ').filter(Boolean);
      }
      await repo.putOauthRecord({
        kind: this.kind,
        id: this.key(id),
        userId: payload.accountId || null,
        grantId: this.kind === 'Grant' ? id : payload.grantId || null,
        clientId: this.kind === 'Client' ? id : payload.clientId || null,
        data,
        createdAt: nowIso(),
        expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
      });
    }

    async find(id) {
      if (this.kind === 'Session') return undefined;
      const row = await repo.getOauthRecord(this.kind, this.key(id));
      if (!row) return undefined;
      return {
        ...row.data.payload,
        ...(PLAIN_ID.has(this.kind) ? {} : { jti: id }),
        ...(row.consumedAt ? { consumed: epoch(row.consumedAt) } : {}),
      };
    }

    async consume(id) {
      if (!(await repo.consumeOauthRecord(this.kind, this.key(id), nowIso()))) throw lostRace();
    }

    async destroy(id) {
      if (this.kind === 'Session') return;
      if (this.kind === 'Grant') await repo.deleteOauthGrant(id);
      else await repo.deleteOauthRecord(this.kind, this.key(id));
    }

    // Asked once per kind; the answer is always the whole grant, so an app that
    // disconnects itself also leaves the user's list.
    async revokeByGrantId(grantId) {
      await repo.deleteOauthGrant(grantId);
    }

    // Sessions and device codes only, and this server has neither.
    async findByUid() { return undefined; }
    async findByUserCode() { return undefined; }
  };
};
