'use strict';

/*
 * `/mcp` — the endpoint an AI client drives Spielwirbel through (#1898).
 *
 * THE GUARD. Only a token our own authorization server issued FOR THIS ENDPOINT
 * is accepted (lib/oauth verifyMcpToken): a web session's JWT is not in that
 * store, and an MCP token is not a JWT, so neither opens the other's door. The
 * account is then checked exactly as lib/tenant.js checks it for /api — a
 * suspended or erased account is refused here too — and the request gets the
 * same `req.repo`, `req.tenantId` and `req.userId` a route would.
 *
 * STATELESS. Nothing about a client is kept in this process: a deploy runs two
 * of them side by side for a few seconds.
 *
 * The tools arrive with the next slice of #1898; until then an authorized
 * request is told so.
 */

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const repo = require('../repo');
const accounts = require('../accounts');
const oauth = require('../oauth');
const { userOrIpKey } = require('../route-limits');

// `lastUsedAt` is shown by the day and the minute; writing it on every call
// would add a write to each read.
const TOUCH_EVERY_MS = 60 * 1000;

function challenge(res, error) {
  const parts = [`resource_metadata="${oauth.resourceMetadataUrl()}"`, 'scope="read"'];
  if (error) parts.unshift(`error="${error}"`);
  res.set('WWW-Authenticate', `Bearer ${parts.join(', ')}`);
  return res.status(401).json({ error: error || 'auth_required' });
}

async function requireMcpToken(req, res, next) {
  if (!oauth.enabled()) return res.status(404).json({ error: 'accounts_disabled' });
  const raw = accounts.bearerToken(req);
  if (!raw) return challenge(res);
  const auth = await oauth.verifyMcpToken(raw);
  if (!auth) return challenge(res, 'invalid_token');
  const user = await repo.getUserById(auth.userId);
  if (!user) return challenge(res, 'invalid_token');
  if (user.disabled) return res.status(403).json({ error: 'account_disabled' });
  req.userId = user.id;
  req.tenantId = user.tenantId || 'default';
  req.repo = repo.forTenant(req.tenantId);
  req.oauth = auth;
  if (!auth.lastUsedAt || Date.now() - Date.parse(auth.lastUsedAt) > TOUCH_EVERY_MS) {
    await repo.touchOauthGrant(auth.grantId, new Date().toISOString());
  }
  next();
}

module.exports = function createMcpRouter({ windowMs }) {
  const router = express.Router();
  const limiter = rateLimit({
    windowMs,
    limit: Number(process.env.MCP_RATE_LIMIT_MAX) || 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
    keyGenerator: userOrIpKey,
  });
  router.all('/', requireMcpToken, limiter, (req, res) => res.status(501).json({ error: 'not_available_yet' }));
  return router;
};

module.exports.requireMcpToken = requireMcpToken;
