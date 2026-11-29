'use strict';

/* „Spieldauer aus euren Sessions" (#1876) on screen, through the jsdom harness
 * (.claude/rules/testing-views-under-jsdom.md).
 *
 * What only a rendered page can show: the Einstellungen checkbox and the PATCH
 * it sends; with the setting on, the Spielepass pill IS the median — for a game
 * with a hand-set time too — and says where it comes from; with it off, „Bei
 * euch" still informs beside the box figure; #1874's „Übernehmen" is gone; the
 * editor says when a typed time is shadowed; and the other readers (the Regal
 * card, the vote card) print the same number. The resolver, the routes and the
 * server readers are test/measured-playtime.test.js.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, waitFor, flush } = require('./support/dom');

const RID = 'r1';
const COVER = 'https://cf.geekdo-images.com/x.jpg';

let n = 0;
const evening = (gid, durationMinutes) => ({
  id: `s${++n}`, gameIds: [gid], votes: {}, finished: true, chosenGameId: gid, durationMinutes,
  createdAt: `2026-10-${String(n).padStart(2, '0')}T19:00:00.000Z`,
});

function roundFixture(on) {
  const base = { image: COVER, minPlayers: 2, maxPlayers: 4, tagIds: [], minPlaytime: 60, maxPlaytime: 90 };
  const round = {
    id: RID, name: 'Freitagsrunde', background: null, tags: [], providers: [],
    members: [{ id: 'm1', name: 'Anna' }],
    games: [
      { id: 'g1', title: 'Länger als die Schachtel', ...base },                               // median 150
      { id: 'g4', title: 'Noch ungemessen', ...base },                                        // one evening
      { id: 'g5', title: 'Eigene Angabe', ...base, playtimeOverride: { min: 120, max: 150 } }, // median 220
    ],
    sessions: [
      evening('g1', 140), evening('g1', 160),
      evening('g4', 200),
      evening('g5', 210), evening('g5', 230),
    ],
  };
  if (on) round.measuredPlaytime = true;
  return round;
}

function bootApp(t_, { on = true } = {}) {
  const dom = loadApp({ locale: 'de' });
  t_.after(() => dom.close());
  const round = roundFixture(on);
  const calls = [];
  dom.set('api', async (method, url, body) => {
    calls.push({ method, url, body });
    if (/\/activities$/.test(url)) return [];
    if (/^\/api\/rounds\/[^/]+$/.test(url) && method === 'GET') return round;
    if (/measured-playtime$/.test(url)) return { measuredPlaytime: body.on };
    return {};
  });
  dom.set('toast', () => {});
  dom.run('window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });');
  return { dom, calls, round };
}

const pill = (dom) => [...dom.app.querySelectorAll('.gd-facts .fact')]
  .find((p) => (p.querySelector('.fact__label') || {}).textContent === 'Spieldauer');
const patches = (calls) => calls.filter((c) => c.method === 'PATCH');
const editorInputs = (dom) => [...dom.document.querySelectorAll('.editor--playtime input, .popover--playtime input')];
const editorText = (dom) => [...dom.document.querySelectorAll('.editor--playtime, .popover--playtime')].map((e) => e.textContent).join(' ');

/* ------------------------------ Einstellungen ----------------------------- */

test('Einstellungen carries the checkbox, off by default, and a tick PATCHes the round', async (t_) => {
  const { dom, calls, round } = bootApp(t_, { on: false });
  await dom.call('showRoundSettings', RID);
  await flush();
  const heading = dom.app.querySelector('#measuredPlaytimeHeading');
  assert.ok(heading, 'the section is on the screen');
  assert.equal(heading.textContent, 'Spieldauer');
  const box = dom.app.querySelector('.measured-playtime__row input[type=checkbox]');
  assert.equal(box.checked, false);
  assert.match(dom.app.querySelector('.measured-playtime__row').textContent, /Spieldauer aus euren Sessions/);

  box.checked = true;
  box.dispatchEvent(new dom.window.Event('change'));
  await waitFor(() => patches(calls).length);
  const call = patches(calls)[0];
  assert.equal(call.url, `/api/rounds/${RID}/measured-playtime`);
  assert.deepEqual({ ...call.body }, { on: true });
  await waitFor(() => round.measuredPlaytime === true);
});

test('a round with the setting on renders the checkbox ticked', async (t_) => {
  const { dom } = bootApp(t_, { on: true });
  await dom.call('showRoundSettings', RID);
  await flush();
  assert.equal(dom.app.querySelector('.measured-playtime__row input').checked, true);
});

/* ------------------------------- Spielepass ------------------------------- */

test('setting on: the pill IS the median and says where it comes from', async (t_) => {
  const { dom } = bootApp(t_);
  await dom.call('showGameDetail', RID, 'g1');
  const p = pill(dom);
  assert.equal(p.querySelector('.fact__value').textContent, '150 Min.');
  assert.equal(p.querySelector('.fact__note').textContent, 'aus euren Sessions · BGG: 60–90 Min.');
  assert.equal(p.querySelector('.fact__note--own'), null, '„Bei euch" is not repeated');
});

test('setting on: the median beats a hand-set time too', async (t_) => {
  const { dom } = bootApp(t_);
  await dom.call('showGameDetail', RID, 'g5');
  const p = pill(dom);
  assert.equal(p.querySelector('.fact__value').textContent, '220 Min.');
  assert.equal(p.querySelector('.fact__note').textContent, 'aus euren Sessions · BGG: 60–90 Min.');
});

test('setting on, measured once: BGG\'s figure, with no note claiming otherwise', async (t_) => {
  const { dom } = bootApp(t_);
  await dom.call('showGameDetail', RID, 'g4');
  const p = pill(dom);
  assert.equal(p.querySelector('.fact__value').textContent, '60–90 Min.');
  assert.equal(p.querySelector('.fact__note'), null);
});

test('setting off: the box figure stays the value and „Bei euch" informs — no „Übernehmen" anywhere', async (t_) => {
  const { dom } = bootApp(t_, { on: false });
  await dom.call('showGameDetail', RID, 'g1');
  const p = pill(dom);
  assert.equal(p.querySelector('.fact__value').textContent, '60–90 Min.');
  assert.equal(p.querySelector('.fact__note--own').textContent, 'Bei euch: ~150 Min.');
  assert.equal(dom.app.querySelector('.fact-adopt, .fact-group'), null);
  assert.doesNotMatch(dom.app.querySelector('.gd-facts').textContent, /Übernehmen/);
});

/* --------------------------------- Editor --------------------------------- */

test('setting on: the editor opens on the round\'s own figure and says a typed time waits', async (t_) => {
  const { dom, calls } = bootApp(t_);
  await dom.call('showGameDetail', RID, 'g5');
  pill(dom).click();
  assert.deepEqual(editorInputs(dom).map((i) => i.value), ['120', '150'], 'the override, never the median');
  assert.match(editorText(dom), /Eure Runde nutzt die gemessene Spieldauer/);
  const reset = [...dom.document.querySelectorAll('.editor--playtime button, .popover--playtime button')]
    .find((b) => b.textContent.includes('BGG-Wert verwenden'));
  assert.ok(reset, 'a stored override can still be cleared');
  reset.click();
  await waitFor(() => patches(calls).length);
  assert.deepEqual({ ...patches(calls)[0].body }, { playtimeOverride: null });
});

test('the editor\'s hint and reset appear only when they apply', async (t_) => {
  const on = bootApp(t_);
  await on.dom.call('showGameDetail', RID, 'g4');
  pill(on.dom).click();
  assert.doesNotMatch(editorText(on.dom), /gemessene Spieldauer/, 'no median, nothing shadows a typed time');
  assert.doesNotMatch(editorText(on.dom), /BGG-Wert verwenden/, 'no override to clear');

  const off = bootApp(t_, { on: false });
  await off.dom.call('showGameDetail', RID, 'g1');
  pill(off.dom).click();
  assert.deepEqual(editorInputs(off.dom).map((i) => i.value), ['60', '90']);
  assert.doesNotMatch(editorText(off.dom), /gemessene Spieldauer/);
});

/* ------------------------------ Other readers ----------------------------- */

test('the Regal card and the vote card print the same median, and only with the setting on', (t_) => {
  const { dom, round } = bootApp(t_);
  dom.set('__round', round);
  dom.set('__p', dom.run('roundPlaytimeIndex(__round)'));
  const meta = dom.run("cardMeta(__round.games.find((g) => g.id === 'g1'), __p)");
  assert.match(meta, /150 Min\./);
  assert.doesNotMatch(meta, /60–90/);
  assert.match(dom.run("voteMetaLine(__round.games.find((g) => g.id === 'g1'), __round)"), /150 Min\./);
  assert.match(dom.run("cardMeta(__round.games.find((g) => g.id === 'g1'), null)"), /60–90 Min\./);
  // A reader handed no index throws instead of printing BGG.
  assert.throws(() => dom.run("cardMeta(__round.games.find((g) => g.id === 'g1'))"), /roundPlaytimeIndex/);
});
