'use strict';

/* Connecting an AI app (#1898), rendered for real under jsdom
   (.claude/rules/testing-views-under-jsdom.md): the /connect/<request> consent
   screen and the „Verbundene Apps" section of Konto. */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, flush, translator } = require('./support/dom');

const T = translator('de');
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const REQUEST = { clientName: 'Claude <b>', redirectHost: 'claude.ai', writeAsked: false, username: 'ada' };

function app(t, { loggedIn = true, accounts = true, answer } = {}) {
  const dom = loadApp({ locale: 'de' });
  t.after(() => dom.close());
  dom.set('accountsActive', () => accounts);
  dom.set('isLoggedIn', () => loggedIn);
  const seen = { calls: [], routed: [], left: [], toasts: [] };
  dom.set('toast', (m) => { seen.toasts.push(m); });
  dom.set('routeTo', (p) => { seen.routed.push(p); });
  dom.set('leaveTo', (u) => { seen.left.push(u); });
  dom.set('accountApi', async (method, path, body) => {
    seen.calls.push([method, path, body && { ...body }]);
    return answer(method, path);
  });
  return { dom, ...seen };
}
const consent = (over) => (method) => (method === 'GET' ? { ...REQUEST, ...over } : { redirectTo: '/oauth/authorize/u1' });

test('logged out: the screen says why and comes back after sign-in', async (t) => {
  const { dom, routed, calls } = app(t, { loggedIn: false });
  await dom.call('showConnect', 'u1');
  assert.equal(calls.length, 0);
  assert.equal(text(dom.app.querySelector('h1')), T('connect.signInTitle'));
  dom.app.querySelector('#connectLogin').click();
  assert.deepEqual(routed, ['/login']);
  assert.equal(dom.run('pendingPath'), '/connect/u1');
});

test('the consent screen names app, account and destination; writing starts unticked', async (t) => {
  const { dom, calls, left } = app(t, { answer: consent() });
  await dom.call('showConnect', 'u1');
  assert.equal(text(dom.app.querySelector('h1')), T('connect.title', { app: 'Claude <b>' }), 'the name is text, never markup');
  assert.match(text(dom.app), /claude\.ai/);
  assert.match(text(dom.app), /ada/);
  assert.equal(dom.app.querySelector('#connectWrite').checked, false);
  dom.app.querySelector('#connectAllow').click();
  await flush();
  assert.deepEqual(calls[1], ['POST', '/connected-apps/requests/u1', { approve: true, write: false }]);
  assert.deepEqual(left, ['/oauth/authorize/u1']);
});

test('an app that asked to write starts ticked, and the box decides', async (t) => {
  for (const untick of [false, true]) {
    const { dom, calls } = app(t, { answer: consent({ writeAsked: true }) });
    await dom.call('showConnect', 'u1');
    const box = dom.app.querySelector('#connectWrite');
    assert.equal(box.checked, true);
    if (untick) box.checked = false;
    dom.app.querySelector('#connectAllow').click();
    await flush();
    assert.equal(calls[1][2].write, !untick);
  }
});

test('declining never carries a permission', async (t) => {
  const { dom, calls, left } = app(t, { answer: consent({ writeAsked: true }) });
  await dom.call('showConnect', 'u1');
  dom.app.querySelector('#connectDeny').click();
  await flush();
  assert.deepEqual(calls[1][2], { approve: false, write: false });
  assert.equal(left.length, 1);
});

test('a program on this machine is described as one; a look-alike host is not', async (t) => {
  for (const [host, key] of [['localhost:43117', 'connect.local'], ['127.0.0.1', 'connect.local'], ['localhost.evil.example', 'connect.host']]) {
    const { dom } = app(t, { answer: consent({ redirectHost: host }) });
    await dom.call('showConnect', 'u1');
    assert.ok(text(dom.app).includes(T(key, { host })), host);
  }
});

test('every refusal gets its own words', async (t) => {
  for (const [code, key] of [['request_expired', 'connect.deadTitle'], ['demo_forbidden', 'join.demoTitle'],
    ['account_disabled', 'join.disabledTitle'], ['weird', 'join.failedTitle']]) {
    const { dom } = app(t, { answer: () => { throw new Error(code); } });
    await dom.call('showConnect', 'u1');
    assert.equal(text(dom.app.querySelector('h1')), T(key), code);
  }
  const { dom, calls } = app(t, { accounts: false });
  await dom.call('showConnect', 'u1');
  assert.equal(calls.length, 0);
  assert.equal(text(dom.app.querySelector('h1')), T('connect.deadTitle'));
});

test('Konto lists the connected apps and disconnects one after asking', async (t) => {
  const apps = [
    { id: 'g1', clientName: 'Claude', scopes: ['read', 'write'], createdAt: '2026-12-01T10:00:00.000Z', lastUsedAt: null },
    { id: 'g2', clientName: '', scopes: ['read'], createdAt: '2026-12-02T10:00:00.000Z', lastUsedAt: '2026-12-03T10:00:00.000Z' },
  ];
  const { dom, calls, toasts } = app(t, { answer: (m) => (m === 'GET' ? apps : { ok: true }) });
  let ok = false;
  dom.set('confirmDialog', async () => ok);
  const section = dom.call('buildConnectedAppsSection');
  await flush();
  const rows = () => [...section.querySelectorAll('.ds-row')];
  assert.equal(rows().length, 2);
  assert.match(text(rows()[0]), new RegExp(`Claude.*${T('konto.apps.write')}.*${T('konto.apps.neverUsed')}`));
  assert.match(text(rows()[1]), new RegExp(`${T('connect.unnamed')}.*${T('konto.apps.read')}`));
  rows()[0].querySelector('button').click();
  await flush();
  assert.equal(calls.length, 1, 'cancelling the question disconnects nothing');
  ok = true;
  rows()[0].querySelector('button').click();
  await flush(); await flush();
  assert.deepEqual(calls[1].slice(0, 2), ['DELETE', '/connected-apps/g1']);
  assert.equal(rows().length, 1);
  assert.deepEqual(toasts, [T('konto.apps.removed')]);
});

test('with nothing connected the section says so', async (t) => {
  const { dom } = app(t, { answer: () => [] });
  const section = dom.call('buildConnectedAppsSection');
  await flush();
  assert.ok(text(section).includes(T('konto.apps.empty')));
});
