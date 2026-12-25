'use strict';

/* Der Tisch's motion ritual 2 (#1200, T10.2): „Loswirbeln" turns the pot once on
 * the press. It fires only on a press that got past the draw's own guards: an
 * empty seat list or an empty pot refuses the draw, and a pot that turns for a
 * refusal lies. (The ritual's other half dealt a box per drawn game out onto each
 * person's row; it went with the boxes, #1916.)
 *
 * The motion itself is judged from a recording; the CSS half pins the shared
 * contract (Tisch only, inside the motion gate, ≤ 900ms, no `infinite`, no end
 * frame).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadApp, flush } = require('./support/dom');
const { mediaBlocks, rulesOf } = require('./support/css');

const ME = 'user-me';
const MEMBERS = [{ id: 'm1', name: 'Anna', userId: ME }, { id: 'm2', name: 'Ben' }];
const GAMES = [
  { id: 'g1', title: 'Azul', minPlayers: 1, maxPlayers: 8 },
  { id: 'g2', title: 'Catan', minPlayers: 1, maxPlayers: 8 },
];
const roundFixture = (games = GAMES) => ({
  id: 'r1', name: 'Freitagsrunde', background: null, tags: [], sessions: [],
  members: MEMBERS.map((m) => ({ ...m })), games: games.map((g) => ({ ...g })),
});
const sessionFixture = () => ({
  id: 's1', createdAt: '2026-09-24T18:00:00.000Z', gameIds: ['g1', 'g2'], memberIds: ['m1', 'm2'],
  guests: [], votes: {}, votedIds: [], done: false, cancelled: false, finished: false,
  winnerIds: [], chosenGameId: null,
});

async function setup(t, design, games) {
  const dom = loadApp({ locale: 'de' });
  t.after(() => dom.close());
  const lobbyCalls = [];
  dom.set('isLoggedIn', () => false);
  dom.set('toast', () => {});
  dom.set('api', async () => ({ session: sessionFixture() }));
  dom.set('showSessionLobby', (...args) => { lobbyCalls.push(args); });
  dom.call('applyDesign', design);
  await dom.call('showStartSession', roundFixture(games));
  await flush();
  return { dom, lobbyCalls, go: dom.app.querySelector('#go') };
}

test('a draw turns the pot and opens the lobby — under Der Tisch only', async (t) => {
  const { go, lobbyCalls } = await setup(t, 'tisch');
  assert.equal(go.classList.contains('is-whirling'), false, 'nothing turns before the press');
  go.click();
  assert.equal(go.classList.contains('is-whirling'), true, 'the press turns the pot');
  await flush();
  assert.equal(lobbyCalls.length, 1, 'the lobby opens as soon as the draw returns — never held for the turn');
});

test('a refused draw does not turn', async (t) => {
  // Every box is Ben's: unseat him and the pot is empty, which the draw refuses
  // before it starts — a pot that turned for a refusal would be lying.
  const { dom, go, lobbyCalls } = await setup(t, 'tisch', GAMES.map((g) => ({ ...g, ownerIds: ['m2'] })));
  [...dom.app.querySelectorAll('.nr-seat')].find((s) => s.textContent.includes('Ben')).click();
  assert.equal(dom.app.querySelectorAll('.pool-tile').length, 0, 'the pot is empty');
  go.click();
  await flush();
  assert.equal(go.classList.contains('is-whirling'), false);
  assert.equal(lobbyCalls.length, 0);
});

test('Klassisch does not turn', async (t) => {
  const { go, lobbyCalls } = await setup(t, 'klassisch');
  go.click();
  await flush();
  assert.equal(go.classList.contains('is-whirling'), false);
  assert.equal(lobbyCalls.length, 1);
});

/* ---------------------------------------------------------- the CSS contract */

const TISCH_CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'designs', 'tisch.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const motionRules = mediaBlocks(TISCH_CSS)
  .filter(([q]) => /prefers-reduced-motion:\s*no-preference/.test(q))
  .flatMap(([, css]) => rulesOf(css));

function keyframes(name) {
  const m = new RegExp(`@keyframes\\s+${name}\\s*\\{`).exec(TISCH_CSS);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  for (; depth > 0; i++) {
    if (TISCH_CSS[i] === '{') depth++;
    else if (TISCH_CSS[i] === '}') depth--;
  }
  return TISCH_CSS.slice(m.index + m[0].length, i - 1);
}

for (const [name, selector, timing] of [
  ['tisch-pot-turn', ':root[data-design="tisch"] .setup-bar .btn.is-whirling .ti-tornado', /tisch-pot-turn 900ms /],
]) {
  test(`${name}: Tisch only, inside the motion gate, ≤ 900ms, no end frame`, () => {
    const users = rulesOf(TISCH_CSS).filter(([, b]) => new RegExp(`animation[-a-z]*:[^;]*${name}`).test(b));
    assert.deepEqual(users.map(([s]) => s), [selector], 'exactly one rule runs it, under Der Tisch');
    const gated = motionRules.filter(([s, b]) => s === selector && b.includes(name));
    assert.equal(gated.length, 1, 'and it sits inside prefers-reduced-motion: no-preference');
    const body = gated[0][1];
    assert.match(body, timing);
    assert.doesNotMatch(body, /infinite|pointer-events/);
    // A forwards fill (`both`/`forwards`) holds an identity transform on every
    // element for good once the ritual is over; `backwards` covers the stagger
    // delay without that (aligned with Ocean's O10.1 at the #1351 interview).
    assert.doesNotMatch(body, /\b(both|forwards)\b/, 'no forwards fill: nothing is held after the ritual');
    const frames = keyframes(name);
    assert.ok(frames, 'the keyframes exist');
    assert.doesNotMatch(frames, /(^|[\s}])(to|100%)\s*\{/, 'no end frame: it ends on the rest state');
  });
}
