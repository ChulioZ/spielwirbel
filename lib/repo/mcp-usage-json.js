'use strict';

/*
 * How often each MCP tool is called (#1898): the JSON backend's store, spread
 * into lib/repo/json.js. Its twin is lib/repo/mcp-usage-postgres.js;
 * test/support/mcp-usage-contract.js holds the two to one answer.
 *
 * SUMS ONLY: one row per day and tool with how many calls and how many failed.
 * No account, tenant, app or argument, so there is nothing in it to erase or
 * export, and nothing an operator could read back about a person.
 */

const { data, saveData } = require('../store');
const { READ_TOOLS, WRITE_TOOLS, TOOLS } = require('../mcp/tool-names');
const { lastWeekWindow } = require('../last-week');

const ensure = () => { if (!Array.isArray(data.mcpUsage)) data.mcpUsage = []; };

async function countMcpCall({ day, tool, ok }) {
  if (!TOOLS.includes(tool)) return;
  ensure();
  let row = data.mcpUsage.find((r) => r.day === day && r.tool === tool);
  if (!row) data.mcpUsage.push(row = { day, tool, calls: 0, failed: 0 });
  row.calls += 1;
  if (!ok) row.failed += 1;
  saveData();
}

/* The panel's figures out of the rows. Both backends reduce through here, and
   every key comes from the tool list, never from a stored row. Days, not hours:
   "7 days" is today and the six before it, in UTC. */
function tallyMcpUsage(rows, now = Date.now()) {
  const from = (days) => new Date(now - (days - 1) * 86400000).toISOString().slice(0, 10);
  const [week, month] = [from(7), from(30)];
  const sum = (tools, since, key = 'calls') => rows
    .filter((r) => tools.includes(r.tool) && r.day >= since)
    .reduce((n, r) => n + r[key], 0);
  return {
    callsWeek: sum(TOOLS, week),
    callsMonth: sum(TOOLS, month),
    callsTotal: sum(TOOLS, ''),
    readsMonth: sum(READ_TOOLS, month),
    writesMonth: sum(WRITE_TOOLS, month),
    failedMonth: sum(TOOLS, month, 'failed'),
    byToolMonth: Object.fromEntries(TOOLS.map((t) => [t, sum([t], month)])),
  };
}

/* Connections, over the accounts the caller hands in (demo and excluded tenants
   already gone). `grants` is [{ userId, scopes, lastUsedAt }]. */
function tallyMcpGrants(grants) {
  const { since } = lastWeekWindow();
  const accounts = (match) => new Set(grants.filter(match).map((g) => g.userId)).size;
  return {
    connections: grants.length,
    accounts: accounts(() => true),
    accountsWrite: accounts((g) => (g.scopes || []).includes('write')),
    accountsActiveWeek: accounts((g) => typeof g.lastUsedAt === 'string' && g.lastUsedAt >= since),
  };
}

function mcpFigures(userIds) {
  ensure();
  const grants = (data.oauthRecords || []).filter((r) => r.kind === 'Grant' && userIds.has(r.userId))
    .map((r) => ({ userId: r.userId, scopes: r.data.scopes, lastUsedAt: r.data.lastUsedAt }));
  return { ...tallyMcpGrants(grants), ...tallyMcpUsage(data.mcpUsage) };
}

module.exports = { api: { countMcpCall }, mcpFigures, tallyMcpUsage, tallyMcpGrants };
