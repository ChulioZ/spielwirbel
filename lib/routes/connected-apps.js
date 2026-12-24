'use strict';

/*
 * The account holder's side of connecting an AI app (#1898): the consent
 * decision, and the list of connected apps with its revoke.
 *
 * CSRF. A decision needs the Bearer header, which another site cannot attach —
 * so the approval cannot be forged by a form, and needs no token of its own. It
 * ALSO needs the interaction cookie of the browser that started the request
 * (lib/oauth pendingRequest), so a consent link sent to somebody else is dead.
 */

const express = require('express');
const { z } = require('zod');
const repo = require('../repo');
const accounts = require('../accounts');
const oauth = require('../oauth');
const { trackEvent } = require('../observability');
const { validateBody } = require('../validate');

const router = express.Router();

router.use((req, res, next) => {
  if (!accounts.accountsEnabled()) return res.status(404).json({ error: 'accounts_disabled' });
  next();
});
router.use(accounts.requireUser);

// This mount sits before withTenant, so the account checks are spelled out here
// (the join route's reason).
router.use(async (req, res, next) => {
  const user = await repo.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: 'auth_required' });
  if (user.disabled) return res.status(403).json({ error: 'account_disabled' });
  if (!oauth.mayConnect(user)) return res.status(403).json({ error: 'demo_forbidden' });
  req.account = user;
  next();
});

const expired = (res) => res.status(404).json({ error: 'request_expired' });

router.get('/requests/:uid', async (req, res) => {
  const pending = await oauth.pendingRequest(req, res, req.params.uid);
  if (!pending) return expired(res);
  res.json({ ...oauth.describe(pending), username: req.account.username || null });
});

const decision = z.object({ approve: z.boolean(), write: z.boolean().optional() });

router.post('/requests/:uid', async (req, res) => {
  const body = validateBody(decision, req, res);
  if (!body) return;
  const pending = await oauth.pendingRequest(req, res, req.params.uid);
  if (!pending) return expired(res);
  if (!body.approve) return res.json({ redirectTo: await oauth.deny(req, res, pending) });
  const redirectTo = await oauth.approve(req, res, pending, { userId: req.userId, write: body.write });
  trackEvent('oauth_grant_created', { tenantId: req.account.tenantId });
  res.json({ redirectTo });
});

router.get('/', async (req, res) => {
  const grants = await repo.listOauthGrants(req.userId);
  res.json(grants.map(({ id, clientName, scopes, createdAt, lastUsedAt }) => ({ id, clientName, scopes, createdAt, lastUsedAt })));
});

router.delete('/:gid', async (req, res) => {
  if (!(await repo.revokeOauthGrant(req.userId, req.params.gid))) return res.status(404).json({ error: 'not_found' });
  trackEvent('oauth_grant_revoked', { tenantId: req.account.tenantId });
  res.json({ ok: true });
});

module.exports = router;
