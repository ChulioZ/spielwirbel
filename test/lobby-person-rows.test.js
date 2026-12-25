'use strict';

/* The voting lobby's person rows, in EVERY design (#1916).
 *
 * Five designs each laid the row out as a grid with the name in a
 * `minmax(0, 1fr)` track beside an `auto` one. A `minmax(0, …)` track may shrink
 * to 0 and an `auto` one never yields, so the state word, the key or a row of
 * per-game symbols pushed the name out of its own row — at different widths in
 * each design, which is why each was found on its own.
 *
 * No spec can measure the pixels (jsdom applies no stylesheet; they were
 * measured in WebKit and Chromium at 320–1920px in de, fr and fi). What it can
 * hold is the property that made the squeeze impossible: the name and its state
 * are ONE block, and that block either has a real basis in a row that may wrap,
 * or has the row's only flexible column to itself.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadApp } = require('./support/dom');
const { DESIGN_REGISTRY } = require('../public/js/designs');
const { rulesOf, topLevel, declaredValue, bodyOf } = require('./support/css');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const SHEETED = DESIGN_REGISTRY.filter((d) => d.stylesheet);

const MEMBERS = [{ id: 'm1', name: 'Anna' }, { id: 'm2', name: 'Ben' }, { id: 'm3', name: 'Clara' }];
const GAMES = ['g1', 'g2', 'g3'].map((id) => ({ id, title: id, minPlayers: 1, maxPlayers: 8 }));
const round = () => ({ id: 'r1', name: 'Runde', members: MEMBERS, games: GAMES, sessions: [] });
const session = () => ({
  id: 's1', createdAt: '2026-12-25T18:00:00.000Z', gameIds: ['g1', 'g2', 'g3'],
  memberIds: ['m1', 'm2', 'm3'], guests: [], votes: {}, votedIds: ['m2'], voteProgress: { m2: 3, m3: 1 },
  done: false, cancelled: false, finished: false, winnerIds: [], chosenGameId: null,
});

test('the row is avatar, one name-and-state block, key — and no per-game symbols, in every design', async (t) => {
  assert.ok(SHEETED.length >= 5, 'the registry lists the designs under test');
  for (const { id } of DESIGN_REGISTRY) {
    const dom = loadApp({ locale: 'de' });
    t.after(() => dom.close());
    dom.set('api', async () => round());
    dom.call('applyDesign', id);
    await dom.call('showSessionLobby', round(), session(), false);
    const rows = [...dom.app.querySelectorAll('.live-person')];
    assert.equal(rows.length, 3, id);
    const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
    assert.deepEqual(rows.map((r) => [...r.children].map((c) => c.classList[c.classList.length - 1])), [
      ['live-person__avatar', 'live-person__who', 'live-vote__hotseat-btn'],
      ['live-person__avatar', 'live-person__who'],
      ['live-person__avatar', 'live-person__who', 'live-vote__hotseat-btn'],
    ], `${id}: a row holds something else`);
    assert.deepEqual(rows.map((r) => [...r.querySelector('.live-person__who').children].map(text)), [
      ['Anna', 'offen'], ['Ben', 'abgestimmt'], ['Clara', 'wertet gerade, 1 von 3'],
    ], id);
    assert.deepEqual(rows.map((r) => r.classList.contains('is-voted')), [false, true, false],
      `${id}: only a COMPLETE column counts as voted`);
  }
});

// Every rule in a sheet whose subject is exactly this class — `.live-person`
// must not also answer for `.live-person__name` or `.live-person.is-voted`.
const ruled = (rules, cls) => rules.filter(([sel]) => new RegExp(`(^|[\\s>])\\.${cls}$`).test(sel.trim()));
const value = (rules, cls, prop) => {
  const hits = ruled(rules, cls).map(([, b]) => declaredValue(b, prop)).filter(Boolean);
  return hits[hits.length - 1] || null;
};

for (const { id, stylesheet } of SHEETED) {
  test(`${id}: nothing in the row can squeeze the name`, () => {
    const sheet = read('public', stylesheet.replace(/^\//, '')).replace(/\/\*[\s\S]*?\*\//g, '');
    const top = rulesOf(topLevel(sheet));
    const all = rulesOf(sheet);
    assert.ok(ruled(top, 'live-person').length, 'the sheet composes the row');
    assert.equal(value(top, 'live-person__who', 'min-width'), '0', 'the block may shrink below a long name');

    if (value(top, 'live-person', 'display') === 'grid') {
      // A line each: the block has the last track alone, the key goes under it.
      const tracks = ruled(all, 'live-person').map(([, b]) => declaredValue(b, 'grid-template-columns')).filter(Boolean);
      assert.ok(tracks.length);
      for (const cols of tracks) assert.match(cols, /^\d+px \d+px minmax\(0, 1fr\)$/, 'a track beside the name takes its width');
      assert.equal(value(top, 'live-vote__hotseat-btn', 'grid-row'), '2', 'the key stands beside the name');
    } else {
      assert.equal(value(top, 'live-person', 'flex-wrap'), 'wrap', 'the row cannot wrap');
      const bases = ruled(all, 'live-person__who').map(([, b]) => declaredValue(b, 'flex')).filter(Boolean);
      assert.ok(bases.length, 'the block states no basis');
      for (const flex of bases) {
        assert.match(flex, /^1 1 (\d+(\.\d+)?)rem$/, `flex: ${flex} — a 0 basis always fits, so the row never wraps`);
        assert.ok(parseFloat(flex.split(' ')[2]) >= 9, `${flex} is too little for a name`);
      }
      for (const [, b] of ruled(all, 'live-person')) {
        assert.equal(declaredValue(b, 'grid-template-columns'), null, 'the row went back to fixed tracks');
        assert.notEqual(declaredValue(b, 'flex-wrap'), 'nowrap');
      }
      assert.equal(value(top, 'live-vote__hotseat-btn', 'margin-left'), 'auto', 'a wrapped key leaves the right edge');
    }
    // A label wider than the row wraps in its pill instead of leaving the row.
    assert.equal(value(top, 'live-vote__hotseat-btn', 'max-width'), '100%');
  });
}

test('Klassisch lays the name and the state out as items of the row, as it always did', () => {
  assert.equal(declaredValue(bodyOf('.live-person__who', rulesOf(topLevel())), 'display'), 'contents');
});

/* Die Brücke, 1100–1279px: with a third column the share panel was the one that
   gave way, and its buttons stood up to 146px outside it. */
test('Die Brücke has three lobby columns only from 1280px', () => {
  const { mediaBlocks } = require('./support/css');
  const sheet = read('public/css/designs/bruecke.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const LOBBY = ':root[data-design="bruecke"][data-scheme="dark"] .live-vote.live-vote--bruecke:has(> .live-vote__panel)';
  const narrow = mediaBlocks(sheet).filter(([q]) => /min-width:\s*1100px\)\s*and\s*\(max-width:\s*1279\.98px/.test(q))
    .flatMap(([, b]) => rulesOf(b));
  const body = bodyOf(LOBBY, narrow);
  assert.ok(body, 'nothing answers 1100–1279px');
  assert.equal(declaredValue(body, 'grid-template-columns'), 'minmax(300px, 380px) minmax(0, 1fr)');
  assert.equal(declaredValue(bodyOf(`${LOBBY} > .live-vote__people`, narrow), 'grid-row'), '2 / span 2',
    'the people run beside both the share panel and the actions');
});
