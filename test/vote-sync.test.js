'use strict';

// The per-tap sender (#1891): one request in flight, and only the newest column
// goes next — so the server never sees a voter's columns out of order.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVoteSync, unratedGames } = require('../public/js/vote-sync');

function deferredSend() {
  const calls = [];
  const send = (column) => new Promise((resolve, reject) => calls.push({ column, resolve, reject }));
  return { calls, send };
}
const tick = () => new Promise((r) => setImmediate(r));

test('a tap while one is in flight waits, and only the newest column goes next', async () => {
  const { calls, send } = deferredSend();
  const sync = createVoteSync(send);
  sync.push({ a: 1 });
  await tick();
  sync.push({ a: 1, b: 2 });
  sync.push({ a: 1, b: 2, c: 3 });
  await tick();
  assert.equal(calls.length, 1, 'never two requests at once');
  calls[0].resolve();
  await tick(); await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].column, { a: 1, b: 2, c: 3 }, 'the intermediate column is skipped');
  calls[1].resolve();
  await sync.flush();
  assert.equal(calls.length, 2);
});

test('the pushed column is copied, so a later mutation cannot change what is sent', async () => {
  const { calls, send } = deferredSend();
  const sync = createVoteSync(send);
  const col = { a: 1 };
  sync.push(col);
  col.b = 2;
  await tick();
  assert.deepEqual(calls[0].column, { a: 1 });
  calls[0].resolve();
  await sync.flush();
});

test('flush rejects when the last send failed, and a later success clears it', async () => {
  let fail = true;
  const sync = createVoteSync(async () => { if (fail) throw new Error('offline'); });
  sync.push({ a: 1 });
  await assert.rejects(sync.flush(), /offline/);
  fail = false;
  sync.push({ a: 1 });
  await sync.flush();
});

test('flush on an idle sender resolves at once', async () => {
  const sync = createVoteSync(async () => assert.fail('nothing to send'));
  await sync.flush();
});

test('resuming keeps only the unrated games, in order — or all of them once every one is rated', () => {
  const games = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(unratedGames(games, ['b']).map((g) => g.id), ['a', 'c']);
  assert.deepEqual(unratedGames(games, []).map((g) => g.id), ['a', 'b', 'c']);
  assert.deepEqual(unratedGames(games, undefined).map((g) => g.id), ['a', 'b', 'c']);
  assert.deepEqual(unratedGames(games, ['a', 'b', 'c']).map((g) => g.id), ['a', 'b', 'c']);
});

test('flush answers with what the last send returned', async () => {
  let n = 0;
  const sync = createVoteSync(async () => ({ call: ++n }));
  sync.push({ a: 1 });
  sync.push({ a: 2 });
  assert.deepEqual(await sync.flush(), { call: 2 });
});
