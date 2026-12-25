'use strict';

/*
 * The OAuth authorization server and the /mcp guard (#1898), driven the way an
 * AI client and a browser drive them: real HTTP through supertest, a cookie jar
 * for the browser half, nothing reached around the routes.
 */

process.env.ACCOUNTS_ENABLED = 'true';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.APP_BASE_URL = 'https://play.example.test';
process.env.ADMIN_PASSWORD = 'operator-test-password';
process.env.LOG_LEVEL = 'silent';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const { app, adminSessionCookie } = require('./helpers');
const { createApp } = require('../lib/app');
const repo = require('../lib/repo');
const accounts = require('../lib/accounts');
const oauth = require('../lib/oauth');
const { runJob } = require('../lib/scheduler');
const { cleanName, redirectUriOk } = require('../lib/routes/oauth');

const BASE = 'https://play.example.test';
const RESOURCE = `${BASE}/mcp`;
const CALLBACK = 'http://localhost:43117/callback';
const PASSWORD = 'correct horse battery';

let n = 0;
async function makeUser(over = {}) {
  n += 1;
  const user = await repo.createUser({
    email: `oauth${n}@example.com`, username: `oauth${n}`, createdAt: new Date().toISOString(),
    tenantId: `t-oauth-${n}`, emailVerified: true, disabled: false,
    identities: [{ type: 'password', hash: await accounts.hashPassword(PASSWORD) }],
    verification: null, reset: null, refreshTokens: [], ...over,
  });
  return { ...user, bearer: `Bearer ${accounts.mintAccessToken(user.id)}` };
}

const register = (over = {}, on = app) => request(on).post('/oauth/register')
  .send({ client_name: 'Test Client', redirect_uris: [CALLBACK], ...over });
async function makeClient(over) {
  const res = await register(over);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

const local = (url) => { const u = new URL(url, BASE); return u.pathname + u.search; };

// The browser half up to the consent screen: { agent, uid } or the raw answer.
async function begin(client, { scope = 'read write', params = {}, challenge = pkce().challenge, agent = request.agent(app) } = {}) {
  const query = {
    response_type: 'code', client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'st4te', resource: RESOURCE, ...(scope === null ? {} : { scope }), ...params,
  };
  for (const k of Object.keys(query)) if (query[k] === undefined) delete query[k];
  const res = await agent.get('/oauth/authorize').query(query);
  const m = /^\/connect\/(.+)$/.exec(res.headers.location || '');
  return { agent, res, uid: m && m[1] };
}

const decide = (agent, uid, user, body) => agent.post(`/api/account/connected-apps/requests/${uid}`)
  .set('Authorization', user.bearer).send(body);

// …through the decision to the address the app is called back on.
async function finish(agent, uid, user, body) {
  const res = await decide(agent, uid, user, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const back = await agent.get(local(res.body.redirectTo));
  // The library sets its session cookie on THIS answer; the privacy policy's
  // cookie list does not name it, because we strip it.
  assert.ok(!String(back.headers['set-cookie']).includes('_session'), 'no session cookie of the library is set');
  return new URL(back.headers.location);
}

const tokenCall = (body) => request(app).post('/oauth/token').type('form').send(body);

async function connect(user, { write = true, scope, params, client } = {}) {
  const c = client || await makeClient();
  const { verifier, challenge } = pkce();
  const { agent, uid } = await begin(c, { scope, params, challenge });
  const cb = await finish(agent, uid, user, { approve: true, write });
  const code = cb.searchParams.get('code');
  const res = await tokenCall({
    grant_type: 'authorization_code', code, code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK, resource: RESOURCE,
  });
  return { client: c, code, verifier, cb, res, tokens: res.body };
}
const refresh = (c, refresh_token) => tokenCall({ grant_type: 'refresh_token', refresh_token, client_id: c.client_id });
const mcp = (token) => request(app).post('/mcp').set('Authorization', `Bearer ${token}`).send({});
const opens = async (token) => (await mcp(token)).status !== 401;

test('metadata names our endpoints, S256 only, on the configured origin', async () => {
  const as = await request(app).get('/.well-known/oauth-authorization-server');
  assert.equal(as.status, 200);
  assert.equal(as.body.issuer, BASE);
  for (const k of ['authorization', 'token', 'registration', 'revocation']) {
    assert.ok(as.body[`${k}_endpoint`].startsWith(`${BASE}/oauth/`), k);
  }
  assert.deepEqual(as.body.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(as.body.scopes_supported, ['read', 'write']);
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const r = await request(app).get(p);
    assert.equal(r.body.resource, RESOURCE);
    assert.deepEqual(r.body.authorization_servers, [BASE]);
  }
});

test('an unauthenticated /mcp call is pointed at the metadata', async () => {
  for (const method of ['post', 'get']) {
    const res = await request(app)[method]('/mcp');
    assert.equal(res.status, 401);
    assert.match(res.headers['www-authenticate'], new RegExp(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`));
  }
  assert.match((await mcp('nonsense')).headers['www-authenticate'], /error="invalid_token"/);
});

test('the whole dance: register, authorize, consent, code, token, /mcp, refresh', async () => {
  const user = await makeUser();
  const c = await makeClient({ scope: 'openid read', token_endpoint_auth_method: 'client_secret_post' });
  assert.equal(c.token_endpoint_auth_method, 'none');
  assert.equal(c.client_secret, undefined);
  const { verifier, challenge } = pkce();
  const { agent, uid, res: start } = await begin(c, { challenge });
  assert.equal(start.status, 303);
  assert.ok(!String(start.headers['set-cookie']).includes('_session'), 'no session cookie of the library is set');

  const details = await agent.get(`/api/account/connected-apps/requests/${uid}`).set('Authorization', user.bearer);
  assert.deepEqual(details.body, { clientName: 'Test Client', redirectHost: 'localhost:43117', writeAsked: true, username: user.username });

  const cb = await finish(agent, uid, user, { approve: true, write: true });
  assert.equal(cb.origin + cb.pathname, CALLBACK);
  assert.equal(cb.searchParams.get('state'), 'st4te');
  assert.equal(cb.searchParams.get('iss'), BASE);
  const res = await tokenCall({
    grant_type: 'authorization_code', code: cb.searchParams.get('code'), code_verifier: verifier,
    client_id: c.client_id, redirect_uri: CALLBACK,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.scope, 'read write');
  assert.equal(res.body.expires_in, 3600);
  assert.equal(res.body.id_token, undefined);
  assert.equal(await opens(res.body.access_token), true);

  const again = await refresh(c, res.body.refresh_token);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.notEqual(again.body.refresh_token, res.body.refresh_token, 'refresh tokens rotate');
  assert.equal(await opens(again.body.access_token), true);
});

test('no raw credential reaches the store', async () => {
  const user = await makeUser();
  const { tokens, code } = await connect(user);
  const { data } = require('../lib/store');
  const stored = JSON.stringify(data.oauthRecords);
  for (const secret of [tokens.access_token, tokens.refresh_token, code]) {
    assert.ok(secret && !stored.includes(secret));
  }
  assert.ok(stored.includes(accounts.hashToken(tokens.access_token)), 'the hash is what is stored');
});

test('a wrong or missing PKCE verifier gets no token', async () => {
  const user = await makeUser();
  const c = await makeClient();
  for (const bad of [{ code_verifier: pkce().verifier }, {}]) {
    const { agent, uid } = await begin(c);
    const cb = await finish(agent, uid, user, { approve: true });
    const res = await tokenCall({ grant_type: 'authorization_code', code: cb.searchParams.get('code'), client_id: c.client_id, redirect_uri: CALLBACK, ...bad });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_grant');
  }
});

test('authorize insists on PKCE with S256', async () => {
  const c = await makeClient();
  for (const params of [{ code_challenge: undefined, code_challenge_method: undefined }, { code_challenge_method: 'plain' }]) {
    const { res } = await begin(c, { params });
    assert.equal(res.headers.location, '/connect/expired', JSON.stringify(params));
  }
});

test('a code works once; reusing it also ends the tokens it bought', async () => {
  const user = await makeUser();
  const { client, code, verifier, tokens } = await connect(user);
  const res = await tokenCall({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK });
  assert.equal(res.body.error, 'invalid_grant');
  assert.equal(await opens(tokens.access_token), false);
});

test('two simultaneous uses of one code or refresh token yield one set of tokens', async () => {
  const user = await makeUser();
  const c = await makeClient();
  const { verifier, challenge } = pkce();
  const { agent, uid } = await begin(c, { challenge });
  const cb = await finish(agent, uid, user, { approve: true });
  const call = () => tokenCall({ grant_type: 'authorization_code', code: cb.searchParams.get('code'), code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK });
  assert.equal((await Promise.all([call(), call()])).filter((r) => r.status === 200).length, 1);
  const second = await connect(user, { client: c });
  const both = await Promise.all([refresh(c, second.tokens.refresh_token), refresh(c, second.tokens.refresh_token)]);
  assert.equal(both.filter((r) => r.status === 200).length, 1);
});

test('the loser of a race for one code gets an error, not tokens', async () => {
  // The library checks and marks in two steps; this is the moment both callers
  // have passed the check. HTTP cannot hold that window open, so ask the adapter.
  const makeAdapter = require('../lib/oauth/adapter');
  const Adapter = makeAdapter({ resource: RESOURCE, lostRace: () => new Error('already used') });
  const codes = new Adapter('AuthorizationCode');
  await codes.upsert('raced-code', { accountId: 'u', grantId: 'g', clientId: 'c' }, 60);
  const both = await Promise.allSettled([codes.consume('raced-code'), codes.consume('raced-code')]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
});

test('replaying a rotated refresh token ends the whole grant', async () => {
  const user = await makeUser();
  const { client, tokens } = await connect(user);
  const next = (await refresh(client, tokens.refresh_token)).body;
  assert.equal((await refresh(client, tokens.refresh_token)).body.error, 'invalid_grant');
  assert.equal(await opens(next.access_token), false);
  assert.deepEqual(await repo.listOauthGrants(user.id), []);
});

test('expired access and refresh tokens are refused, and the sweep clears them', async (t) => {
  const user = await makeUser();
  const { client, tokens } = await connect(user);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(59 * 60 * 1000);
  assert.equal(await opens(tokens.access_token), true, 'still inside the hour');
  t.mock.timers.tick(2 * 60 * 1000);
  assert.equal(await opens(tokens.access_token), false);
  t.mock.timers.tick(30 * 24 * 60 * 60 * 1000);
  assert.equal((await refresh(client, tokens.refresh_token)).body.error, 'invalid_grant');
  await runJob('purgeOauth');
  assert.deepEqual(await repo.listOauthGrants(user.id), [], 'an app nothing can use any more is not listed');
});

test('an MCP token never opens /api, and a web session never opens /mcp', async () => {
  const user = await makeUser();
  const { tokens } = await connect(user);
  for (const path of ['/api/rounds', '/api/account/me', '/api/account/connected-apps']) {
    assert.equal((await request(app).get(path).set('Authorization', `Bearer ${tokens.access_token}`)).status, 401, path);
  }
  assert.equal((await request(app).get('/api/rounds').set('Authorization', user.bearer)).status, 200, 'the control');
  assert.equal((await request(app).post('/mcp').set('Authorization', user.bearer)).status, 401);
  assert.equal(await opens(tokens.refresh_token), false, 'a refresh token is not an access token');
});

test('a token stored for another resource is refused', async () => {
  const user = await makeUser();
  const { tokens } = await connect(user);
  const row = await repo.getOauthRecord('AccessToken', accounts.hashToken(tokens.access_token));
  await repo.putOauthRecord({ ...row, data: { payload: { ...row.data.payload, aud: 'https://other.example/mcp' } } });
  assert.equal(await opens(tokens.access_token), false);
});

test('a token that outlived its grant opens nothing', async () => {
  // A refresh still running while the user disconnects the app can write its
  // new token just after the grant and the old tokens were deleted.
  const user = await makeUser();
  const { tokens } = await connect(user);
  const row = await repo.getOauthRecord('AccessToken', accounts.hashToken(tokens.access_token));
  await repo.deleteOauthGrant(row.grantId);
  await repo.putOauthRecord(row);
  assert.equal(await opens(tokens.access_token), false);
});

test('a request for another resource is refused at authorize and at token', async () => {
  const c = await makeClient();
  const { res } = await begin(c, { params: { resource: 'https://other.example/mcp' } });
  assert.equal(res.headers.location, '/connect/expired');
  const { client, tokens } = await connect(await makeUser(), { client: c });
  const other = await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, resource: 'https://other.example/mcp' });
  assert.equal(other.body.error, 'invalid_target');
});

test('write is granted exactly when the box is ticked, whatever the app asked for; read always', async () => {
  const user = await makeUser();
  assert.equal((await connect(user, { write: false })).tokens.scope, 'read');
  assert.equal((await connect(user, { scope: 'read', write: true })).tokens.scope, 'read write');
  assert.equal((await connect(user, { scope: null, write: false })).tokens.scope, 'read');
  for (const [scope, asked] of [['read', false], [null, false], ['read write', true]]) {
    const { agent, uid } = await begin(await makeClient(), { scope });
    const d = await agent.get(`/api/account/connected-apps/requests/${uid}`).set('Authorization', user.bearer);
    assert.equal(d.body.writeAsked, asked, String(scope));
  }
  assert.equal((await connect(user, { scope: 'openid offline_access write' })).tokens.scope, 'read write');
  const { client, tokens } = await connect(user, { write: false });
  const widened = await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, scope: 'read write' });
  assert.equal(widened.body.error, 'invalid_scope', 'a refresh cannot widen the grant');
});

test('clients that send prompt=consent, prompt=login or no resource still connect', async () => {
  const user = await makeUser();
  for (const params of [{ prompt: 'consent' }, { prompt: 'login' }, { prompt: 'login consent' }, { resource: undefined }]) {
    assert.equal((await connect(user, { params })).res.status, 200, JSON.stringify(params));
  }
});

test('denying sends access_denied back and grants nothing', async () => {
  const user = await makeUser();
  const { agent, uid } = await begin(await makeClient());
  const cb = await finish(agent, uid, user, { approve: false });
  assert.equal(cb.searchParams.get('error'), 'access_denied');
  assert.equal(cb.searchParams.get('code'), null);
  assert.deepEqual(await repo.listOauthGrants(user.id), []);
});

test('a decision needs the Bearer header AND the browser that started the request', async () => {
  const user = await makeUser();
  const { agent, uid } = await begin(await makeClient());
  const url = `/api/account/connected-apps/requests/${uid}`;
  assert.equal((await agent.post(url).send({ approve: true })).status, 401, 'cookies alone decide nothing');
  // The consent link opened in someone else's browser.
  const elsewhere = request.agent(app);
  assert.equal((await decide(elsewhere, uid, user, { approve: true })).status, 404);
  // …even when that browser has a request of its own going.
  const own = await begin(await makeClient());
  assert.equal((await decide(own.agent, uid, user, { approve: true })).status, 404);
  assert.deepEqual(await repo.listOauthGrants(user.id), []);
});

test('the same browser is asked again, for whoever is signed in then', async () => {
  const [ada, bo] = [await makeUser(), await makeUser()];
  const c = await makeClient();
  const { agent, uid } = await begin(c);
  await finish(agent, uid, ada, { approve: true });
  const second = await begin(c, { agent });
  assert.ok(second.uid, 'a finished request must not answer the next one');
  await finish(agent, second.uid, bo, { approve: true });
  assert.equal((await repo.listOauthGrants(ada.id)).length, 1);
  assert.equal((await repo.listOauthGrants(bo.id)).length, 1);
});

test('redirect addresses: https or this machine only, and matched exactly', async () => {
  for (const ok of ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:1/cb', 'http://127.0.0.1/cb']) assert.equal(redirectUriOk(ok), true, ok);
  for (const bad of ['http://evil.example/cb', 'http://localhost.evil.example/cb', 'javascript:alert(1)', 'myapp://cb', 'https://a.example/#x', 'https://u:p@a.example/', 'nope', 'http://0.0.0.0/cb',
    ' https://a.example/', 'https://a.example/\n', 'https://a.example/cb\r\nX: 1', 'https://claude.ai\\@evil.example/', 'https://\u0430pple.com/']) {
    assert.equal(redirectUriOk(bad), false, bad);
    assert.equal((await register({ redirect_uris: [CALLBACK, bad] })).status, 400, bad);
  }
  assert.equal((await register({ redirect_uris: [] })).status, 400);
  const c = await makeClient();
  for (const redirect_uri of ['http://localhost:43118/callback', `${CALLBACK}/x`, 'https://evil.example/']) {
    const { res } = await begin(c, { params: { redirect_uri } });
    assert.equal(res.headers.location, '/connect/expired', 'never sent to the address it named');
  }
});

// Registration is open to anyone, so an automatic redirect to a registered
// address would make a link to this site a link to any site.
test('no authorization link leaves this site before the account holder decided', async () => {
  const evil = 'https://evil.example/phish';
  const c = await makeClient({ redirect_uris: [evil] });
  for (const params of [
    { response_type: 'token' }, { code_challenge: undefined }, { resource: 'https://other.example/' },
    { prompt: 'none' }, { prompt: 'nonsense' }, { response_mode: 'form_post', response_type: 'token' },
    { response_mode: 'fragment', prompt: 'none' }, { request: 'a.b.c' }, { request_uri: evil }, { registration: '{}' },
    { max_age: 0 }, { id_token_hint: 'x' },
  ]) {
    const { res } = await begin(c, { params: { redirect_uri: evil, ...params } });
    const what = JSON.stringify(params);
    assert.match(res.headers.location || '', /^\/connect\//, what);
    assert.ok(!res.text.includes('evil.example'), what);
  }
});

test('no other spelling of the authorize path escapes that', async () => {
  const evil = 'https://evil.example/phish';
  const c = await makeClient({ redirect_uris: [evil] });
  const query = `?response_type=token&client_id=${c.client_id}&redirect_uri=${encodeURIComponent(evil)}`;
  for (const path of ['/OAUTH/authorize', '/oauth/Authorize', '/oauth/authorize/', '/oauth/%61uthorize', '//oauth/authorize', '/oauth//authorize']) {
    const res = await request(app).get(path + query);
    assert.ok(!String(res.headers.location).startsWith('https://evil'), `${path} -> ${res.headers.location}`);
  }
});

test('an answer always goes back in the query, whatever mode was asked for', async () => {
  const user = await makeUser();
  const { cb, res } = await connect(user, { params: { response_mode: 'form_post' } });
  assert.ok(cb.searchParams.get('code'));
  assert.equal(res.status, 200);
});

test('an oversized authorization request is not stored', async () => {
  const c = await makeClient();
  assert.equal((await begin(c, { params: { state: 'x'.repeat(5000) } })).res.headers.location, '/connect/expired');
  assert.ok((await begin(c, { params: { state: 'x'.repeat(2000) } })).uid);
});

// /mcp takes plain Bearer tokens, so a token bound to a key would lose its
// binding there; and nothing may arrive by a pushed request.
test('DPoP and pushed requests are off', async () => {
  const user = await makeUser();
  const c = await makeClient();
  const { verifier, challenge } = pkce();
  const { agent, uid } = await begin(c, { challenge });
  const code = (await finish(agent, uid, user, { approve: true })).searchParams.get('code');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${b64({ typ: 'dpop+jwt', alg: 'ES256', jwk: publicKey.export({ format: 'jwk' }) })}.${b64({
    jti: 'proof', htm: 'POST', htu: `${BASE}/oauth/token`, iat: Math.floor(Date.now() / 1000),
  })}`;
  const proof = `${input}.${crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  const res = await request(app).post('/oauth/token').set('Host', 'play.example.test').set('DPoP', proof).type('form').send({
    grant_type: 'authorization_code', code, code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK,
  });
  assert.equal(res.body.token_type, 'Bearer', JSON.stringify(res.body));
});

test('an unknown client or a dead request lands on our own page', async () => {
  assert.equal((await begin({ client_id: 'nope' })).res.headers.location, '/connect/expired');
  assert.equal((await request(app).get('/oauth/authorize/nope')).headers.location, '/connect/expired');
});

test('a client name cannot carry control or bidi characters, and is capped', () => {
  assert.equal(cleanName(' Cla\u202Eude\n\u0007 '), 'Claude');
  assert.equal(cleanName('x'.repeat(500)).length, 80);
});

test('the connected-apps list: own grants only, last use, revoke bites at once', async () => {
  const [me, other] = [await makeUser(), await makeUser()];
  const { tokens, client } = await connect(me);
  await mcp(tokens.access_token);
  const list = () => request(app).get('/api/account/connected-apps').set('Authorization', me.bearer);
  const [entry] = (await list()).body;
  assert.equal(entry.clientName, 'Test Client');
  assert.deepEqual(entry.scopes, ['read', 'write']);
  assert.ok(entry.createdAt && entry.lastUsedAt);
  const del = (u) => request(app).delete(`/api/account/connected-apps/${entry.id}`).set('Authorization', u.bearer);
  assert.equal((await del(other)).status, 404);
  assert.equal(await opens(tokens.access_token), true);
  assert.equal((await del(me)).status, 200);
  assert.equal(await opens(tokens.access_token), false);
  assert.equal((await refresh(client, tokens.refresh_token)).body.error, 'invalid_grant');
  assert.deepEqual((await list()).body, []);
});

test('an app that revokes its own token disappears from the list', async () => {
  const user = await makeUser();
  const { client, tokens } = await connect(user);
  const stranger = await makeClient();
  await request(app).post('/oauth/revoke').type('form').send({ token: tokens.refresh_token, client_id: stranger.client_id });
  assert.equal(await opens(tokens.access_token), true, 'another app cannot revoke it');
  const res = await request(app).post('/oauth/revoke').type('form').send({ token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(res.status, 200);
  assert.equal(await opens(tokens.access_token), false);
  assert.deepEqual(await repo.listOauthGrants(user.id), []);
});

test('password reset, password change, suspension and erasure each end every connection', async () => {
  const cases = {
    change: async (u) => request(app).post('/api/account/change-password').set('Authorization', u.bearer)
      .send({ currentPassword: PASSWORD, newPassword: 'another long password' }),
    reset: async (u) => {
      const secret = 'resetsecret';
      await repo.updateUser(u.id, { reset: { tokenHash: accounts.hashToken(secret), expiresAt: new Date(Date.now() + 60000).toISOString() } });
      return request(app).post('/api/account/reset-password')
        .send({ token: accounts.mintLinkToken(accounts.RESET_TOKEN_VERSION, u.id, secret), password: 'another long password' });
    },
    suspend: async (u) => {
      const res = await request(app).post(`/api/admin/users/${u.id}/disabled`)
        .set('Cookie', await adminSessionCookie()).send({ disabled: true, reason: 'test' });
      await repo.updateUser(u.id, { disabled: false }); // lifted again: the connection must stay gone
      return res;
    },
    erase: async (u) => { await repo.eraseAccount(u.id); return { status: 200 }; },
  };
  for (const [name, act] of Object.entries(cases)) {
    const user = await makeUser();
    const { tokens } = await connect(user);
    assert.equal(await opens(tokens.access_token), true, name);
    const res = await act(user);
    assert.equal(res.status, 200, `${name}: ${JSON.stringify(res.body)}`);
    assert.equal(await opens(tokens.access_token), false, `${name} left the connection open`);
  }
});

test('a suspended account is refused at /mcp and at consent', async () => {
  const user = await makeUser();
  const { tokens } = await connect(user);
  const { agent, uid } = await begin(await makeClient());
  await repo.updateUser(user.id, { disabled: true });
  assert.equal((await mcp(tokens.access_token)).status, 403);
  assert.equal((await decide(agent, uid, user, { approve: true })).status, 403);
});

test('a guest demo account can neither see nor approve a request', async () => {
  const demo = await makeUser({ demo: true, demoExpiresAt: new Date(Date.now() + 3600e3).toISOString() });
  const { agent, uid } = await begin(await makeClient());
  const res = await decide(agent, uid, demo, { approve: true });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'demo_forbidden');
  assert.deepEqual(await repo.listOauthGrants(demo.id), []);
});

test('only the listed endpoints exist', async () => {
  for (const p of ['/jwks', '/oauth/jwks', '/.well-known/openid-configuration', '/session/end', '/oauth/me']) {
    const res = await request(app).get(p).set('Accept', 'application/json');
    assert.ok(!(res.body && (res.body.keys || res.body.issuer)), p);
  }
  assert.equal((await request(app).get('/oauth/nothing')).status, 404);
  assert.equal((await request(app).get('/oauth/token')).status, 405);
  assert.equal((await request(app).post('/oauth/authorize')).status, 405);
});

test('with accounts off every endpoint is a 404', async () => {
  process.env.ACCOUNTS_ENABLED = 'false';
  try {
    for (const [m, p] of [['get', '/.well-known/oauth-authorization-server'], ['get', '/.well-known/oauth-protected-resource'],
      ['get', '/.well-known/oauth-protected-resource/mcp'], ['post', '/oauth/register'], ['get', '/oauth/authorize'],
      ['post', '/oauth/token'], ['post', '/oauth/revoke'], ['post', '/mcp'], ['get', '/mcp'], ['get', '/api/account/connected-apps']]) {
      assert.equal((await request(app)[m](p)).status, 404, `${m} ${p}`);
    }
  } finally {
    process.env.ACCOUNTS_ENABLED = 'true';
  }
});

test('each ceiling is its own env var', async () => {
  const limited = async (name, call) => {
    process.env[name] = '2';
    let tiny;
    try { tiny = createApp(); } finally { delete process.env[name]; }
    const seen = [];
    for (let i = 0; i < 3; i += 1) seen.push((await call(tiny)).status);
    assert.notEqual(seen[1], 429, name);
    assert.equal(seen[2], 429, name);
  };
  await limited('OAUTH_REGISTER_RATE_LIMIT_MAX', (a) => register({}, a));
  await limited('OAUTH_TOKEN_RATE_LIMIT_MAX', (a) => request(a).post('/oauth/token').type('form').send({}));
  const { tokens } = await connect(await makeUser());
  await limited('MCP_RATE_LIMIT_MAX', (a) => request(a).post('/mcp').set('Authorization', `Bearer ${tokens.access_token}`));
});

test('codes and tokens stay out of the request log', async () => {
  const lines = [];
  const write = process.stdout.write;
  const user = await makeUser();
  process.env.LOG_LEVEL = 'info';
  process.stdout.write = (s) => { lines.push(String(s)); return true; };
  let out;
  try {
    out = await connect(user);
    await mcp(out.tokens.access_token);
  } finally {
    process.stdout.write = write;
    process.env.LOG_LEVEL = 'silent';
  }
  const log = lines.join('');
  assert.match(log, /\/oauth\/token/, 'the control: these requests are logged');
  assert.match(log, /oauth_grant_created/);
  for (const s of [out.code, out.tokens.access_token, out.tokens.refresh_token]) assert.ok(!log.includes(s));
});

test('the provider is built once per configuration', async () => {
  assert.equal(await oauth.getProvider(), await oauth.getProvider());
});
