'use strict';

/*
 * The OAuth 2.1 authorization server in front of the MCP endpoint (#1898).
 *
 * `oidc-provider` issues and checks everything that is security-critical (codes,
 * PKCE, token rotation, redirect matching). This file configures it down to the
 * one thing this app needs: authorization code + PKCE for public clients, opaque
 * tokens, one resource (`/mcp`), two scopes. There is no OpenID Connect here: no
 * id_token, no userinfo, no discovery of either.
 *
 * NOTHING NEW TO CONFIGURE. The cookie key and the signing key the library
 * insists on (it signs nothing we issue) are derived from SESSION_SECRET, so
 * every process of one instance agrees on them.
 *
 * LOADED LAZILY through import(): the library is ESM-only, this codebase is
 * CommonJS, and an instance with accounts off never pays for it.
 */

const crypto = require('node:crypto');
const accounts = require('../accounts');
const demo = require('../demo');
const repo = require('../repo');
const { appBaseUrl } = require('../canonical');
const { logger, trackEvent } = require('../observability');
const makeAdapter = require('./adapter');

const SCOPES = ['read', 'write'];
const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const ACCESS_TTL = HOUR;
const REFRESH_TTL = 30 * DAY;
const INTERACTION_TTL = HOUR;
// Grants have no lifetime of their own: one lives as long as a token under it
// does, and purgeOauth removes it after. The library wants a number.
const GRANT_TTL = 3650 * DAY;
const UNUSED_CLIENT_DAYS = 30;
// Registration is open to anyone, so a flood of it must not fill the database.
// The oldest never-connected apps go first: a real one connects within minutes.
const UNUSED_CLIENT_MAX = 10000;

const issuer = () => appBaseUrl();
const resourceUrl = () => `${issuer()}/mcp`;
const resourceMetadataUrl = () => `${issuer()}/.well-known/oauth-protected-resource/mcp`;

const derive = (label) => crypto.createHmac('sha256', process.env.SESSION_SECRET).update(`oauth:${label}`).digest();

// An Ed25519 key from 32 derived bytes: PKCS#8 is a fixed prefix plus the seed.
function signingJwk() {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), derive('jwk')]);
  return { ...crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }).export({ format: 'jwk' }), alg: 'Ed25519', use: 'sig' };
}

function configuration({ errors, interactionPolicy: { Prompt, Check } }) {
  const resource = resourceUrl();
  const undecided = (name) => (ctx) => !(ctx.oidc.result && ctx.oidc.result[name]);
  const prompt = (name) => new Prompt(
    { name, requestable: true },
    new Check('undecided', 'the account holder has not decided yet', undecided(name)),
  );
  return {
    adapter: makeAdapter({ resource, lostRace: () => new errors.InvalidGrant('already used') }),
    clients: [],
    jwks: { keys: [signingJwk()] },
    clientAuthMethods: ['none'],
    // No id_token is ever issued; the library still wants the field to match a key.
    clientDefaults: { id_token_signed_response_alg: 'Ed25519' },
    responseTypes: ['code'],
    // What the app itself asked for (lib/routes/oauth.js), kept with the request.
    extraParams: ['asked_scope'],
    scopes: [],
    cookies: {
      keys: [derive('cookie').toString('base64url')],
      // `path: '/'` so the consent API under /api/account can read the
      // interaction cookie: it is what ties a decision to the browser that
      // started the request.
      short: { path: '/', httpOnly: true, sameSite: 'lax', signed: true },
      long: { httpOnly: true, sameSite: 'lax', signed: true },
    },
    routes: {
      authorization: '/oauth/authorize',
      registration: '/oauth/register',
      token: '/oauth/token',
      revocation: '/oauth/revoke',
    },
    ttl: {
      AccessToken: ACCESS_TTL,
      AuthorizationCode: 60,
      RefreshToken: REFRESH_TTL,
      Interaction: INTERACTION_TTL,
      Grant: GRANT_TTL,
      Session: INTERACTION_TTL,
    },
    // Both prompts are open on EVERY authorization request, so no request is
    // ever answered without the account holder deciding on our screen.
    interactions: {
      policy: [prompt('login'), prompt('consent')],
      url: (ctx, interaction) => `/connect/${interaction.uid}`,
    },
    findAccount: async (ctx, sub) => {
      const user = await repo.getUserById(sub);
      if (!user || user.disabled) return undefined;
      return { accountId: sub, claims: async () => ({ sub }) };
    },
    rotateRefreshToken: true,
    issueRefreshToken: async () => true,
    expiresWithSession: async () => false,
    // A broken request (unknown app, foreign redirect address, expired) must not
    // go back to the address it names. The SPA screen explains it instead, in
    // the reader's language; no such interaction exists, so it says "expired".
    renderError: async (ctx, out) => {
      logger.warn({ event: 'oauth_request_refused', error: String(out.error) });
      ctx.redirect('/connect/expired');
    },
    features: {
      devInteractions: { enabled: false },
      // /mcp takes plain Bearer tokens: a key-bound one would lose its binding.
      dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      registration: { enabled: true, issueRegistrationAccessToken: false },
      revocation: { enabled: true, allowedPolicy: async (ctx, client, token) => token.clientId === client.clientId },
      resourceIndicators: {
        enabled: true,
        defaultResource: async () => resource,
        useGrantedResource: async () => true,
        getResourceServerInfo: async (ctx, indicator) => {
          if (indicator !== resource) throw new errors.InvalidTarget();
          return { scope: SCOPES.join(' '), audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: ACCESS_TTL };
        },
      },
    },
  };
}

async function build() {
  const lib = await import('oidc-provider');
  const provider = new lib.Provider(issuer(), configuration(lib));
  // Behind a TLS proxy, so the library may mark its cookies `secure`.
  provider.proxy = !!process.env.TRUST_PROXY;
  // The library still sets its session cookie although no session is kept.
  provider.use(async (ctx, next) => {
    await next();
    const set = [].concat(ctx.response.get('set-cookie') || []);
    const name = provider.cookieName('session');
    const keep = set.filter((c) => !c.startsWith(`${name}=`) && !c.startsWith(`${name}.sig=`));
    if (keep.length === set.length) return;
    if (keep.length) ctx.set('set-cookie', keep);
    else ctx.remove('set-cookie');
  });
  // NOTHING LEAVES THIS SITE BEFORE A DECISION. The library reports most request
  // errors to the redirect address, and anyone may register one, so such a link
  // to us would silently open any website. The consent screen names the address
  // first; without it the reader stays here.
  provider.use(async (ctx, next) => {
    await next();
    if (ctx.path !== '/oauth/authorize' || /^\/connect\//.test(ctx.response.get('location'))) return;
    logger.warn({ event: 'oauth_request_refused', error: 'redirect_withheld' });
    ctx.redirect('/connect/expired');
  });
  provider.on('server_error', (ctx, err) => logger.error({ event: 'oauth_server_error', name: err && err.name }));
  provider.on('grant.revoked', () => trackEvent('oauth_grant_revoked'));
  return provider;
}

// One provider per configuration. Keyed because a test process changes the env.
let cached = { key: null, promise: null };
function getProvider() {
  const key = `${issuer()}|${process.env.SESSION_SECRET}|${process.env.TRUST_PROXY || ''}`;
  if (cached.key !== key) {
    const promise = build();
    cached = { key, promise };
    promise.catch(() => { if (cached.promise === promise) cached = { key: null, promise: null }; });
  }
  return cached.promise;
}

const pickScopes = (raw) => {
  const asked = String(raw || '').split(' ');
  return SCOPES.filter((s) => s === 'read' || asked.includes(s));
};

/* ------------------------------ the consent API ----------------------------- */

// The pending request this browser started, or null. The library reads the
// interaction cookie; the uid from the page's address must name the same one, so
// a link sent to somebody else shows them nothing they could approve.
async function pendingRequest(req, res, uid) {
  const provider = await getProvider();
  let interaction;
  try {
    interaction = await provider.interactionDetails(req, res);
  } catch (err) {
    if (err && err.name === 'SessionNotFound') return null;
    throw err;
  }
  if (interaction.uid !== uid) return null;
  const client = await provider.Client.find(interaction.params.client_id);
  if (!client) return null;
  return { provider, interaction, client };
}

const describe = ({ interaction, client }) => ({
  clientName: client.clientName || null,
  redirectHost: new URL(interaction.params.redirect_uri).host,
  writeAsked: pickScopes(interaction.params.asked_scope).includes('write'),
});

// Both answer the address the browser must open next; the library then sends it
// back to the app with a code, or with `access_denied`.
async function approve(req, res, { provider, client }, { userId, write }) {
  const scopes = SCOPES.filter((s) => s === 'read' || write === true);
  const grant = new provider.Grant({ accountId: userId, clientId: client.clientId });
  grant.addResourceScope(resourceUrl(), scopes.join(' '));
  const grantId = await grant.save(GRANT_TTL);
  return provider.interactionResult(req, res, { login: { accountId: userId, remember: false }, consent: { grantId } });
}

function deny(req, res, { provider }) {
  return provider.interactionResult(req, res, { error: 'access_denied', error_description: 'the account holder declined' });
}

/* ------------------------------- the /mcp side ------------------------------ */

// What a presented access token stands for, or null. The grant is looked up
// every time, so revoking takes effect on the next request.
async function verifyMcpToken(raw) {
  if (!raw) return null;
  const provider = await getProvider();
  const token = await provider.AccessToken.find(raw);
  if (!token || token.isExpired || token.aud !== resourceUrl()) return null;
  const grant = await repo.getOauthRecord('Grant', token.grantId);
  if (!grant || grant.userId !== token.accountId) return null;
  return {
    userId: token.accountId,
    clientId: token.clientId,
    grantId: token.grantId,
    scopes: String(token.scope || '').split(' ').filter(Boolean),
    expiresAt: token.exp,
    lastUsedAt: grant.data.lastUsedAt || null,
  };
}

// Password reset or change, suspension: every connected app goes with the
// sessions. Erasure does it inside eraseAccount.
async function revokeAllFor(userId) {
  const n = await repo.revokeOauthGrantsOf(userId);
  for (let i = 0; i < n; i += 1) trackEvent('oauth_grant_revoked');
  return n;
}

// The scheduler's sweep; what each rule removes is in lib/repo/oauth-json.js.
function purgeOauth(now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString();
  return repo.purgeOauthRecords({
    now: iso(now),
    idleBefore: iso(now - HOUR * 1000),
    clientsBefore: iso(now - UNUSED_CLIENT_DAYS * DAY * 1000),
    keepUnused: UNUSED_CLIENT_MAX,
  });
}

module.exports = {
  SCOPES,
  issuer,
  resourceUrl,
  resourceMetadataUrl,
  getProvider,
  pickScopes,
  pendingRequest,
  describe,
  approve,
  deny,
  verifyMcpToken,
  revokeAllFor,
  purgeOauth,
  enabled: () => accounts.accountsEnabled(),
  mayConnect: (user) => !demo.isDemoUser(user),
};
