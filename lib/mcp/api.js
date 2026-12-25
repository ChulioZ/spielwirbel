'use strict';

/*
 * How a write tool changes anything (#1898): by calling the app's OWN route, in
 * this process, as the account the token stands for. No tool writes through the
 * repo, so the role check, the quotas, the validation, the badges and the feed are
 * the UI's by construction and cannot drift from it.
 *
 * It is a second small Express app rather than the real one: `createApp()` would
 * bring the /api gate, which wants a web session's token, and minting one here
 * would hand the MCP side the very credential it must never hold. The identity
 * comes from `ctx`, never from a header. The mounts below repeat lib/app.js's
 * order: grant, role, router.
 */

const http = require('http');
const { Socket } = require('net');
const express = require('express');
const { resolveRoundGrant } = require('../tenant');
const { requireRoundRole } = require('../round-access');

const internal = express();
// The per-account upload limit protects the image decoder, and no image bytes can
// arrive here: a body is a plain object. /mcp has its own per-account limit.
internal.locals.routeLimiters = { imageUpload: (req, res, next) => next() };
internal.use('/rounds/:rid', resolveRoundGrant, requireRoundRole);
internal.use('/rounds/:rid/games', require('../routes/games'));
internal.use('/rounds/:rid/sessions', require('../routes/sessions'));

// `segments` are encoded one by one, so an id can never reach another route.
// Resolves to { status, body }; rejects on a fault inside the route.
function callApi(ctx, method, segments, body) {
  return new Promise((resolve, reject) => {
    // Never connected: the routes only read from `req`, and `res` ends in json().
    const req = new http.IncomingMessage(new Socket());
    Object.assign(req, {
      method,
      url: `/rounds/${segments.map(encodeURIComponent).join('/')}`,
      body,
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      repo: ctx.repo,
    });
    const res = new http.ServerResponse(req);
    res.json = (answer) => { resolve({ status: res.statusCode, body: answer }); return res; };
    internal(req, res, (err) => reject(err || new Error('mcp: no such internal route')));
  });
}

module.exports = { callApi };
