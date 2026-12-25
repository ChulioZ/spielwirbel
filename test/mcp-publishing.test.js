'use strict';

/* What we publish about the MCP server (#1898): server.json for the MCP Registry
   and docs/mcp.md. Both are read by strangers and by nothing in the app, so a
   tool added later would leave them wrong with everything green. */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { QUESTIONS, activeQuestions } = require('../lib/faq');
const { NEWS } = require('../public/js/news');
const { SUPPORTED_LOCALES } = require('../public/js/locales');
const { READ_TOOLS, WRITE_TOOLS, TOOLS } = require('../lib/mcp/tool-names');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const server = JSON.parse(read('server.json'));
const doc = read('docs/mcp.md');

test('server.json names the live endpoint under a name on the same domain', () => {
  assert.deepEqual(server.remotes, [{ type: 'streamable-http', url: 'https://spielwirbel.app/mcp' }]);
  assert.match(server.name, /^app\.spielwirbel\/[a-zA-Z0-9._-]+$/);
  assert.ok(doc.includes(server.remotes[0].url));
});

test('server.json keeps the registry\'s length limits and the announced version', () => {
  assert.ok(server.description.length >= 1 && server.description.length <= 100, `${server.description.length} characters`);
  assert.ok(server.title.length <= 100);
  assert.equal(server.version, require('../package.json').version);
});

test('the icon server.json points at exists', () => {
  const { pathname } = new URL(server.icons[0].src);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', pathname)), pathname);
});

test('docs/mcp.md lists exactly the tools the server has, under the right permission', () => {
  const rows = [...doc.matchAll(/^\| `([a-z_]+)` \| `(read|write)` \|/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(rows.map((r) => r[0]).sort(), [...TOOLS].sort());
  for (const [name, scope] of rows) {
    assert.ok((scope === 'write' ? WRITE_TOOLS : READ_TOOLS).includes(name), `${name} is not a ${scope} tool`);
  }
});

test('README and features.md link the page', () => {
  assert.ok(read('README.md').includes('](docs/mcp.md)'));
  assert.ok(read('docs/features.md').includes('](mcp.md)'));
});

test('the FAQ and the news send people to the account section by its real name', () => {
  const answer = QUESTIONS.find((q) => q.id === 'ai-apps');
  const entry = NEWS.find((n) => n.en.body.includes('/mcp'));
  for (const code of SUPPORTED_LOCALES) {
    const context = { I18N: {} };
    vm.runInNewContext(read(`public/js/lang/${code}.js`), context);
    const label = context.I18N[code]['konto.apps.title'];
    assert.ok(answer[code].a.includes(label), `${code} FAQ does not name "${label}"`);
    assert.ok(entry[code].body.includes(label), `${code} news does not name "${label}"`);
  }
});

test('the FAQ answers it only where accounts are on and there is a privacy policy to link', (t) => {
  const keys = ['ACCOUNTS_ENABLED', 'SESSION_SECRET', 'IMPRESSUM_ADDRESS', 'IMPRESSUM_EMAIL'];
  const before = keys.map((k) => process.env[k]);
  t.after(() => keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }));
  const shown = (accounts, policy) => {
    keys.forEach((k) => delete process.env[k]);
    if (accounts) Object.assign(process.env, { ACCOUNTS_ENABLED: 'true', SESSION_SECRET: 'test-only-not-a-secret' });
    if (policy) Object.assign(process.env, { IMPRESSUM_ADDRESS: 'Musterweg 1', IMPRESSUM_EMAIL: 'kontakt@example.test' });
    return activeQuestions('en').some((q) => q.id === 'ai-apps');
  };
  assert.deepEqual([shown(true, true), shown(true, false), shown(false, true)], [true, false, false]);
});
