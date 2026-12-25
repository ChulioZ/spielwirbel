'use strict';

/*
 * The OAuth endpoints an AI client talks to (#1898): metadata, registration,
 * authorize, token, revoke. Mounted at the root, ahead of every gate and of the
 * global body parser: a client reaches these with no account session, and
 * oidc-provider reads the token request's form body itself.
 *
 * AN ALLOWLIST IN FRONT OF THE LIBRARY. Only the routes named here are handed
 * on; the library's others (JWKS, OpenID discovery, session end) answer 404, so
 * an upgrade cannot publish a new endpoint by itself.
 *
 * REGISTRATION IS REBUILT, not passed through. The endpoint is open to anyone,
 * so what lands in the store is a fixed set of fields we chose: a name, the
 * redirect addresses, and constants. RFC 7591 lets the server replace what a
 * client asked for, and it is told the result.
 */

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const oauth = require('../oauth');

const CLIENT_NAME_MAX = 80;
const LOOPBACK = new Set(['localhost', '127.0.0.1']);

// https, or plain http to this very machine (a desktop client's own listener).
// Stored and compared exactly as sent, so only in a spelling that every parser
// reads alike: printable ASCII, no backslash.
function redirectUriOk(value) {
  if (!/^[\x21-\x5b\x5d-\x7e]+$/.test(value)) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.username || u.password || value.includes('#')) return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
}

// Control and direction-changing characters out: the name is shown on the
// consent screen, where it must not be able to rearrange the sentence around it.
const cleanName = (s) => String(s || '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, CLIENT_NAME_MAX);

// The only parameters handed to the library. `prompt` is moot (we always ask) and
// `response_mode` is not offered (the metadata says `query`).
const AUTHORIZE_PARAMS = new Set([
  'response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource',
]);
// Each request is stored for an hour; Node alone would let one be 16 KB.
const AUTHORIZE_MAX = 4096;

const registration = z.object({
  client_name: z.string().max(1000).optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
});

function authorizationServerMetadata() {
  const at = (p) => `${oauth.issuer()}${p}`;
  return {
    issuer: oauth.issuer(),
    authorization_endpoint: at('/oauth/authorize'),
    token_endpoint: at('/oauth/token'),
    registration_endpoint: at('/oauth/register'),
    revocation_endpoint: at('/oauth/revoke'),
    scopes_supported: oauth.SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  };
}

const resourceMetadata = () => ({
  resource: oauth.resourceUrl(),
  authorization_servers: [oauth.issuer()],
  scopes_supported: oauth.SCOPES,
  bearer_methods_supported: ['header'],
  resource_name: 'Spielwirbel',
});

// Built per app, so each createApp() reads the current env for its ceilings.
module.exports = function createOauthRouter({ windowMs }) {
  const router = express.Router();
  // Both ceilings are per IP and well above the login form's: a hosted client
  // (claude.ai) registers and refreshes for ALL its users from a few addresses.
  const limiter = (limit) => rateLimit({
    windowMs, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' },
  });
  const registerLimiter = limiter(Number(process.env.OAUTH_REGISTER_RATE_LIMIT_MAX) || 60);
  const tokenLimiter = limiter(Number(process.env.OAUTH_TOKEN_RATE_LIMIT_MAX) || 300);

  const only = (method) => (req, res, next) => (req.method === method ? next() : res.status(405).json({ error: 'method_not_allowed' }));
  const pass = async (req, res) => (await oauth.getProvider()).callback()(req, res);

  router.use(['/oauth', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource'], (req, res, next) => {
    if (!oauth.enabled()) return res.status(404).json({ error: 'accounts_disabled' });
    next();
  });

  router.get('/.well-known/oauth-authorization-server', (req, res) => res.json(authorizationServerMetadata()));
  // At the root and at the path-suffixed form (RFC 9728): clients try both.
  router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'],
    (req, res) => res.json(resourceMetadata()));

  router.all('/oauth/register', only('POST'), registerLimiter, express.json({ limit: '16kb' }), (req, res, next) => {
    const parsed = registration.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'invalid_client_metadata', error_description: 'redirect_uris is required' });
    }
    const uris = parsed.data.redirect_uris;
    if (!uris.every(redirectUriOk)) {
      return res.status(400).json({
        error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https, or http on localhost or 127.0.0.1',
      });
    }
    const name = cleanName(parsed.data.client_name);
    req.body = {
      ...(name ? { client_name: name } : {}),
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
    next();
  }, pass);

  router.all('/oauth/authorize', only('GET'), (req, res, next) => {
    if (req.originalUrl.length > AUTHORIZE_MAX) return res.redirect('/connect/expired');
    // Both scopes are always put up for decision, whatever the client sent: a
    // client that only follows our 401 challenge asks for `read`, and the
    // account holder must still be able to allow writing. What the client DID ask
    // for only decides whether the box starts ticked. Unknown scopes (`openid`,
    // `offline_access`) fall away here. A repeated parameter stays repeated, and
    // the library refuses it.
    const u = new URL(req.originalUrl, 'http://local');
    const asked = u.searchParams.getAll('scope').join(' ');
    const q = new URLSearchParams([...u.searchParams].filter(([k]) => AUTHORIZE_PARAMS.has(k)));
    q.set('scope', oauth.SCOPES.join(' '));
    q.set('asked_scope', oauth.pickScopes(asked).join(' '));
    // One spelling, whatever Express matched (case, trailing slash): lib/oauth
    // compares this path exactly.
    req.url = `/oauth/authorize?${q}`;
    next();
  }, pass);
  router.all('/oauth/authorize/:uid', only('GET'), pass);
  router.all(['/oauth/token', '/oauth/revoke'], only('POST'), tokenLimiter, pass);

  router.use('/oauth', (req, res) => res.status(404).json({ error: 'not_found' }));
  return router;
};

module.exports.redirectUriOk = redirectUriOk;
module.exports.cleanName = cleanName;
