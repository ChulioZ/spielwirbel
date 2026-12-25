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
 * TWO LIMITS, because AI services call from their own shared addresses: a per-IP
 * one that counts only calls with no valid token (each costs a lookup), and a
 * per-account one for the rest. /mcp is therefore outside the global limiter
 * (lib/app.js), under which one service's users would share a single budget.
 *
 * No Origin check: it guards servers that trust ambient credentials, and this one
 * reads nothing but the Authorization header.
 */

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const repo = require('../repo');
const accounts = require('../accounts');
const oauth = require('../oauth');
const { userOrIpKey } = require('../route-limits');
const mcp = require('../mcp');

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

// One request, one message. A batch would spend one unit of the account's limit on
// hundreds of tool calls; current protocol versions have no batches.
function refuseBatch(req, res, next) {
  if (!Array.isArray(req.body)) return next();
  res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batches are not supported' } });
}

module.exports = function createMcpRouter({ windowMs }) {
  const router = express.Router();
  const limiter = (limit, over) => rateLimit({
    windowMs, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' }, ...over,
  });
  const failures = limiter(Number(process.env.MCP_AUTH_RATE_LIMIT_MAX) || 300, {
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req) => !!req.oauth,
  });
  const calls = limiter(Number(process.env.MCP_RATE_LIMIT_MAX) || 300, { keyGenerator: userOrIpKey });
  router.all('/', failures, requireMcpToken, calls, refuseBatch, mcp.handle);
  return router;
};

module.exports.requireMcpToken = requireMcpToken;
