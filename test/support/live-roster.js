'use strict';

/* The lobby roster's reflow at the detail width (#1719): rows of two once two
   fit, beside a panel that spans the actions' row too. Asserted the same way for
   every design that flows its roster (Der Tisch, Ocean), derived from the sheet's
   own numbers so retuning one without the others goes red. `sel` names the
   design's selectors. What a ROW does inside that is test/lobby-person-rows.test.js. */

const assert = require('node:assert/strict');
const css = require('./css');

const px = (body, re, what) => {
  const m = body && body.match(re);
  assert.ok(m, `could not read ${what}`);
  return Number(m[1]);
};

function assertRosterReflow(sheet, { sel }) {
  const wide = css.rulesOf(css.mediaBlocks(sheet).filter(([q]) => /min-width:\s*1280px/.test(q)).map(([, b]) => b).join('\n'));
  const all = css.rulesOf(sheet);
  const top = css.rulesOf(css.topLevel(sheet));

  const roster = css.bodyOf(sel.roster, wide);
  assert.ok(roster, 'the roster stays one column at the detail width');
  const { floor } = css.gridSpec(roster);
  const { gap } = css.gridSpec(css.bodyOf(sel.people, top));

  // Two columns at 1440: the lobby at --w-detail minus the panel track and gap.
  const split = css.bodyOf(sel.split, all);
  const panel = px(split, /minmax\(0,\s*1fr\)\s+(\d+)px/, 'the panel track');
  const colGap = px(split, /gap:\s*(?:\d+px\s+)?(\d+)px/, 'the split\'s column gap');
  assert.ok(css.columnsIn(css.rootPx('--w-detail') - panel - colGap, { floor, gap }) >= 2,
    'the roster holds one column at 1440');

  // The panel spans the actions' row too, so „Jetzt abstimmen" follows the roster.
  assert.equal(css.declaredValue(css.bodyOf(sel.panel, wide), 'grid-row'), '2 / span 2');
}

module.exports = { assertRosterReflow };
