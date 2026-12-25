'use strict';

/*
 * The OAuth dance as an AI app and a browser perform it (#1898), for the specs
 * that need a real connection: test/oauth.test.js and test/mcp.test.js.
 *
 * The caller sets the environment BEFORE requiring this: it loads the app.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const { app } = require('../helpers');
const repo = require('../../lib/repo');
const accounts = require('../../lib/accounts');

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

module.exports = {
  BASE, RESOURCE, CALLBACK, PASSWORD, makeUser,
  register, makeClient, pkce, local, begin, decide, finish, tokenCall, connect,
};
