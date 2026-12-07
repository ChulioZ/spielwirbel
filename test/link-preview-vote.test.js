'use strict';

// A shared vote link's own preview card (#1886). `/vote/<token>` used to get the
// landing card — „Spielwirbel – Was spielen wir heute?" — so a link shared for a
// session next Friday previewed as "today". The vote card is still GENERIC (no
// round name, nothing from the token: .claude/rules/link-preview-card.md §3), just
// time-neutral and about voting. Looped over the imported locale set.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('./helpers');
const { SUPPORTED_LOCALES } = require('../public/js/locales');
const { loadTable, ogImagePath } = require('../lib/link-preview');

// Plain words, not token-shaped: a high-entropy fake trips gitleaks' generic-api-key rule.
const LINK_ID = 'shared-link-id-marker';

function meta(html, attr, key) {
  const m = html.match(new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`));
  return m && m[1];
}
const plain = (v) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const titleOf = (html) => html.match(/<title>([^<]*)<\/title>/)[1];

// The words that pin a day. One entry per shipped locale is REQUIRED below, so a
// new language cannot ship its vote card unchecked.
const TIME_WORDS = {
  de: /heute|heut abend|morgen/i,
  en: /today|tonight|tomorrow/i,
  es: /\bhoy\b|esta noche|mañana/i,
  fr: /aujourd|ce soir|demain/i,
  it: /\boggi\b|stasera|domani/i,
  nl: /vandaag|vanavond|morgen/i,
  pt: /\bhoje\b|esta noite|amanhã/i,
  fi: /tänään|tänä iltana|huomenna/i,
  ko: /오늘|저녁|내일/,
};

test('every shipped locale has a time-word list, or the check below is vacuous for it', () => {
  for (const code of SUPPORTED_LOCALES) assert.ok(TIME_WORDS[code], `add a TIME_WORDS entry for ${code}`);
  // …and each list does catch its own landing pitch, which is the string this fixes.
  for (const code of SUPPORTED_LOCALES) {
    assert.match(loadTable(code)['landing.hero.title'], TIME_WORDS[code], `${code}: list misses the pitch`);
  }
});

test('the vote card names no day, in any locale', () => {
  for (const code of SUPPORTED_LOCALES) {
    const t = loadTable(code);
    for (const key of ['linkPreview.vote.title', 'linkPreview.vote.description', 'voteLink.title']) {
      assert.ok(t[key], `${code} ${key}`);
      assert.doesNotMatch(t[key], TIME_WORDS[code], `${code} ${key}`);
    }
  }
});

test('/vote/<token> serves the vote card in every locale — German by default', async () => {
  for (const code of SUPPORTED_LOCALES) {
    const t = loadTable(code);
    const res = await request(app).get(`/vote/${LINK_ID}${code === 'de' ? '' : `?lang=${code}`}`);
    assert.equal(res.status, 200, code);
    const html = res.text;
    const expected = `Spielwirbel – ${t['linkPreview.vote.title']}`;
    for (const [attr, key] of [['property', 'og:title'], ['name', 'twitter:title']]) {
      assert.equal(plain(meta(html, attr, key)), expected, `${code} ${key}`);
    }
    for (const [attr, key] of [['property', 'og:description'], ['name', 'twitter:description'], ['name', 'description']]) {
      assert.equal(plain(meta(html, attr, key)), t['linkPreview.vote.description'], `${code} ${key}`);
    }
    // A scraper that runs no script and finds no og:title falls back to <title>.
    assert.equal(plain(titleOf(html)), expected, `${code} <title>`);
    assert.ok(meta(html, 'property', 'og:locale').startsWith(`${code}_`), code);
    assert.equal(meta(html, 'property', 'og:image'), `https://spielwirbel.app${ogImagePath(code)}`, code);
    // No og:url and no canonical: both point at `/`, and a scraper that follows
    // them (Facebook does) would draw the landing card — „heute" — after all.
    assert.equal(meta(html, 'property', 'og:url'), null, `${code} og:url`);
    assert.doesNotMatch(html, /rel="canonical"/, `${code} canonical`);
    assert.doesNotMatch(html, new RegExp(LINK_ID), `${code}: the token must not be echoed`);
  }
});

test('an unknown ?lang on a vote link gets the German vote card, not the landing one', async () => {
  const de = loadTable('de');
  const html = (await request(app).get(`/vote/${LINK_ID}?lang=xx`)).text;
  assert.equal(plain(meta(html, 'property', 'og:title')), `Spielwirbel – ${de['linkPreview.vote.title']}`);
});

test('only the vote path gets it — the landing and other deep links keep the landing card', async () => {
  const de = loadTable('de');
  for (const url of ['/', '/round/r1/regal', '/voters', '/vote']) {
    const html = (await request(app).get(url)).text;
    assert.equal(plain(meta(html, 'property', 'og:title')), `Spielwirbel – ${de['landing.hero.title']}`, url);
  }
});
