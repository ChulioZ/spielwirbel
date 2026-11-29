'use strict';

/*
 * The round's „Spieldauer aus euren Sessions" setting (issue #1876): a nullable
 * `measured_playtime boolean` on rounds, the draw boost's shape (#1777). NULL
 * for every existing round reads as OFF, so there is no data-rewriting step to
 * run under FORCE RLS (.claude/rules/rls-blocks-data-migrations.md). assemble()
 * emits `measuredPlaytime: true` only for a TRUE column, matching the JSON
 * backend, which deletes the key when it is switched off.
 */

exports.up = (knex) => knex.schema.alterTable('rounds', (t) => t.boolean('measured_playtime'));

exports.down = (knex) => knex.schema.alterTable('rounds', (t) => t.dropColumn('measured_playtime'));
