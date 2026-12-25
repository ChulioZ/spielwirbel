'use strict';

/*
 * How often each MCP tool is called (issue #1898): one row per UTC day and tool.
 * Sums with no account, tenant or argument in them, so the table is global, NOT
 * under RLS, and outside erasure and export (test/erasure-completeness.test.js).
 */

exports.up = async (knex) => {
  await knex.raw(`
CREATE TABLE IF NOT EXISTS mcp_usage (
  day text NOT NULL,
  tool text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, tool)
);
`);
};

exports.down = async (knex) => {
  await knex.raw('DROP TABLE IF EXISTS mcp_usage');
};
