'use strict';

/*
 * The one way an MCP tool reaches a round (#1898), for the read and the write
 * tools alike: it resolves a shared round the way /api does (lib/tenant.js) and
 * hides the votes of a session still collecting them, so no tool can forget either.
 */

const { z } = require('zod');
const repo = require('../repo');
const { roundGrantOf } = require('../tenant');
const { redactRoundVotes } = require('../session-votes');
const { normalizeRole } = require('../../public/js/round-roles');

// A refusal the model should read. Everything else thrown is our fault and
// reaches the client as "internal error" (lib/mcp/index.js).
class ToolError extends Error {}

const id = (what) => z.string().min(1).max(100).describe(what);
const roundId = id('Round id, from list_rounds');

const fold = (s) => String(s || '').trim().toLowerCase();

async function openRound(ctx, rid) {
  const grant = await roundGrantOf(ctx.userId, rid);
  const scoped = grant ? repo.forTenant(grant.ownerTenantId) : ctx.repo;
  const round = await scoped.getRound(rid);
  if (!round) throw new ToolError('No such round. Call list_rounds for the ids this account can use.');
  return { round: redactRoundVotes(round), role: grant ? normalizeRole(grant.role) : 'owner', repo: scoped };
}

const findSession = (round, sid) => {
  const session = round.sessions.find((s) => s.id === sid);
  if (!session) throw new ToolError('No such session in this round. Call list_sessions for the ids.');
  return session;
};

module.exports = { ToolError, openRound, findSession, id, roundId, fold };
