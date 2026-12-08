'use strict';

/* The brand mark clicked before the router exists (#1888).

   core.js wires `#homeBtn` the moment it loads, but `confirmLeave` lives in
   router.js, ~150 <script> tags later. The brand mark is visible from first
   paint, so on a slow connection a click can land in between: navLink has
   already called preventDefault(), and the handler then threw
   `ReferenceError: confirmLeave is not defined` — the page looked frozen.
   Production's client-error card recorded exactly that.

   The pre-boot case needs a shell loaded only PART of the way, which
   `loadApp()` cannot give (it runs every script), so this spec has its own
   small loader. Like the harness it runs the files through `vm`, never
   `require`, so core.js stays out of the coverage report
   (test/support/dom.js header). */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const { loadApp } = require('./support/dom');

const ROOT = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const SCRIPTS = [...INDEX_HTML.matchAll(/<script src="\/js\/([^"]+)"><\/script>/g)].map((m) => m[1]);

/* Every script up to and including core.js — the state of a page whose later
   scripts are still downloading. */
function loadUntilCore(t) {
  const upto = SCRIPTS.indexOf('core.js');
  assert.ok(upto > 0, 'core.js not found among index.html\'s <script> tags');
  assert.ok(SCRIPTS.indexOf('router.js') > upto, 'precondition: router.js loads after core.js');

  // jsdom reports an exception thrown by a listener, and a navigation it does
  // not implement, through the virtual console — the only observable for both.
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(String(e && e.message)));

  const dom = new JSDOM(INDEX_HTML, {
    url: 'https://spielwirbel.app/r/abc',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });
  t.after(() => dom.window.close());
  const ctx = dom.getInternalVMContext();
  for (const name of SCRIPTS.slice(0, upto + 1)) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'js', name), 'utf8'), ctx, {
      filename: `public/js/${name}`,
    });
  }
  return { dom, ctx, errors };
}

function plainClick(win, el) {
  const e = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(e);
  return e;
}

test('a plain click on the brand mark before router.js has loaded throws nothing and loads /', (t) => {
  const { dom, ctx, errors } = loadUntilCore(t);
  assert.equal(vm.runInContext('typeof confirmLeave', ctx), 'undefined', 'precondition: the router is not there yet');

  plainClick(dom.window, dom.window.document.getElementById('homeBtn'));

  const thrown = errors.filter((m) => /not defined|Uncaught/.test(m));
  assert.deepEqual(thrown, [], 'the click threw before the router had booted');
  // A full page load is a navigation jsdom does not implement — its
  // "Not implemented: navigation" report is the proof one was attempted.
  assert.ok(
    errors.some((m) => /Not implemented: navigation/.test(m)),
    `no full-page load was attempted; virtual console saw: ${JSON.stringify(errors)}`,
  );
});

test('once booted, the brand mark still goes through confirmLeave()', (t) => {
  const dom = loadApp({ locale: 'de' });
  t.after(() => dom.close());
  const calls = [];
  dom.set('showHome', () => calls.push('home'));

  // A flow holding unsaved state declines to leave: nothing navigates.
  dom.set('confirmLeave', () => { calls.push('ask'); return false; });
  const declined = plainClick(dom.window, dom.document.getElementById('homeBtn'));
  assert.deepEqual(calls, ['ask'], 'the leave guard was skipped, or showHome ran despite it');
  assert.equal(declined.defaultPrevented, true, 'the SPA must still own a plain click once booted');

  calls.length = 0;
  dom.set('confirmLeave', () => { calls.push('ask'); return true; });
  plainClick(dom.window, dom.document.getElementById('homeBtn'));
  assert.deepEqual(calls, ['ask', 'home']);
});
