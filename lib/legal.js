'use strict';

/*
 * Legal pages (issue #134 + #140): the DDG Impressum, the DSGVO privacy policy
 * and the Nutzungsbedingungen (terms of use / DSA content rules),
 * server-rendered so the operator's postal address and contact e-mail come from
 * env at REQUEST time (IMPRESSUM_ADDRESS / IMPRESSUM_EMAIL — see the runtime
 * gate in /api/config, lib/app.js). No placeholder identity ever lives in the
 * repo: while either var is unset the routes 404 and the footer links stay
 * hidden, so a half-configured instance publishes nothing.
 *
 * Content rules (issue #134's completion bar — keep them when editing):
 *  - Every processing purpose described here must be traceable to a real data
 *    flow in this repo. Nothing described that the app does not do; when a
 *    data flow changes, this text changes in the same PR. The 2026-07-21
 *    adversarial pass caught real drift (feedback tenant-id, product events,
 *    provider search, SWR cache) — that bar is what keeps this text honest.
 *  - German is the authoritative text; the English section is a courtesy
 *    translation and says so.
 *  - NO link to the EU ODR platform — it was shut down 2025-07-20 (Reg. (EU)
 *    2024/3228); linking it today is itself misleading (§ 5 UWG risk).
 *  - Cite § 5 DDG (in force 2024-05-14, replacing § 5 TMG) and § 25 TDDDG —
 *    never the old TMG/TTDSG names.
 *
 * The operator's NAME is hardcoded (it is public in LICENSE, #171); only the
 * address and e-mail are env-driven, because they don't exist until the rented
 * service address / mailbox (#307) are in place.
 */

// The face design (#1198), stamped onto <html> by layout() so the page picks its
// presentation on the server. Presentation only — no document text depends on it.
const { FACE_DESIGN, designMarks } = require('../public/js/designs');
// The face's favicon + apple-touch icon, read from its registry row so the next
// flip moves this head with FACE_DESIGN (#1703).
const FACE_MARKS = designMarks(FACE_DESIGN);

const OPERATOR_NAME = 'Julian Zenker';

// The date shown as "Stand" on each document. One constant PER document, not one
// shared one (#521): the terms revision is what the in-app change notice keys
// off, so a typo fix in the Impressum under a shared constant would re-notify
// every user about terms that did not change — and a banner people learn to
// dismiss unread destroys the only channel Nutzungsbedingungen §11 has.
//
// Bump the one whose content you changed (.claude/rules/keep-legal-docs-current.md).
const IMPRESSUM_REVISION = '2026-07-29';
const PRIVACY_REVISION = '2026-12-24';
const TERMS_REVISION = '2026-07-29';

// The terms revision that was live when `acceptedTermsRevision` was introduced
// (#521). An account without that key registered under this text, so it is up to
// date today and will correctly fall behind on the next terms change.
//
// NEVER replace this with TERMS_REVISION. The fallback would then track the
// current value forever, so accounts predating #521 would be permanently silent
// — the notice would never fire for exactly the users who have been here longest.
// Same footgun family as the `Date.parse(x || 0)` default in
// .claude/rules/mail-sending-endpoints-need-a-per-account-cooldown.md: the wrong
// default gives a plausible answer today and the wrong one later.
const LEGACY_TERMS_REVISION = '2026-07-29';

// The two values the terms-change notice (#521) compares, resolved together so
// no caller re-implements the fallback. A user with no `acceptedTermsRevision`
// registered under the text live at rollout, so they read as up to date today
// and fall behind on the next bump — see LEGACY_TERMS_REVISION above.
//
// It lives here rather than in the route because that keeps the whole decision
// in the one module that owns the constants: a test can load a patched copy of
// this file with TERMS_REVISION moved on and assert the notice actually fires,
// which is impossible while all three revisions hold the same date.
function termsAcceptanceOf(user) {
  return {
    acceptedTermsRevision: (user && user.acceptedTermsRevision) || LEGACY_TERMS_REVISION,
    termsRevision: TERMS_REVISION,
  };
}

// There is deliberately no `termsChangedFor(user)` helper here. The comparison
// belongs to the CLIENT (setupTermsBanner, public/js/account.js) — the server
// never needs the answer, it only supplies the two values — so a server-side
// predicate would be production code with no production caller.

// What changed in each revision of the Nutzungsbedingungen, newest FIRST (#521).
// Rendered as the „Änderungshistorie" section, which is what the change notice
// links to — telling somebody "the terms changed" and handing them 1000 lines of
// unchanged text is not informing them.
//
// It is INFORMATIONAL, never part of the contract: the body is the binding text,
// and the rendered section says so. An ambiguity between a summary and the
// clause it describes would be construed against us (§ 305c Abs. 2 BGB), so a
// summary must never state a rule the body does not.
//
// Empty today because the terms have not changed since the notice mechanism
// shipped — deliberately NOT seeded with a fake "initial version" entry.
// `test/legal.test.js` enforces the invariant that keeps it honest: once
// TERMS_REVISION moves off LEGACY_TERMS_REVISION, this must be non-empty and its
// newest entry must name the current revision. So bumping the constant without
// saying what changed fails the suite.
//
// Keep it trimmed to roughly the last five entries — it sits inside the document
// and must not come to dwarf the terms themselves.
const TERMS_CHANGELOG = [
  // { revision: '2026-08-15',
  //   de: 'Kurz, was sich geändert hat.',
  //   en: 'Briefly what changed.' },
];

// One localized „Änderungshistorie" block, or '' when there is nothing to show.
// Rendering nothing is the right empty state: a heading over an empty list reads
// as a broken page, and the notice cannot fire before the first entry exists.
function renderTermsChangelog(lang) {
  if (!TERMS_CHANGELOG.length) return '';
  const t = lang === 'en'
    ? { head: 'Change history', note: 'This overview is provided for information only and is not part of the contract. The binding text is the version published above.' }
    : { head: 'Änderungshistorie', note: 'Diese Übersicht dient ausschließlich der Information und ist nicht Vertragsbestandteil. Verbindlich ist die jeweils oben veröffentlichte Fassung.' };
  const items = TERMS_CHANGELOG
    .map((e) => `<li><strong>${esc(e.revision)}</strong> — ${esc(lang === 'en' ? e.en : e.de)}</li>`)
    .join('\n');
  // The id is the notice's link target (/nutzungsbedingungen#aenderungen), so it
  // is the same in both languages on purpose — one anchor, whatever the reader's
  // locale, because the client builds that href without knowing the language.
  return `
<h2 id="${lang === 'en' ? 'changes-en' : 'aenderungen'}">${t.head}</h2>
<p class="meta">${t.note}</p>
<ul>
${items}
</ul>`;
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Both vars must be non-blank for the pages (and the site footer, which also
// requires working mail — lib/app.js) to exist at all.
function impressumAddress() { return (process.env.IMPRESSUM_ADDRESS || '').trim(); }
function impressumEmail() { return (process.env.IMPRESSUM_EMAIL || '').trim(); }
function legalConfigured() { return impressumAddress() !== '' && impressumEmail() !== ''; }

// The address env var may carry real newlines (Railway supports multi-line
// values) or literal "\n" sequences (a plain .env line) — render both as line
// breaks, after escaping.
function renderAddress(raw) {
  return esc(raw).replace(/\\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).join('<br>');
}

// Combine the operator name with the postal address as one `name<br>addr`
// block, WITHOUT doubling the name. A *ladungsfähige Anschrift* served through
// a receiving service (the ZERODOX / anschrift.net "c/o" format, #388) must
// carry the addressee's name, so IMPRESSUM_ADDRESS already leads with it —
// prepending OPERATOR_NAME on top then prints it twice. So: when the address'
// first line already equals OPERATOR_NAME (trimmed, case-insensitive), render
// the address alone; otherwise (a plain street/city value a self-hoster sets)
// prepend the name. Both cases show the name exactly once. Reused by all four
// identity blocks in the Impressum and privacy policy.
function nameAndAddress(raw) {
  const addr = renderAddress(raw);
  const firstLine = String(raw).replace(/\\n/g, '\n').split('\n')
    .map((l) => l.trim()).filter(Boolean)[0] || '';
  const leadsWithName = firstLine.toLowerCase() === OPERATOR_NAME.trim().toLowerCase();
  return leadsWithName ? addr : `${esc(OPERATOR_NAME)}<br>${addr}`;
}

// Shared document shell: a plain, readable, script-free page. Inline styles are
// allowed by the CSP (style-src 'unsafe-inline'); scripts are deliberately
// absent — a legal page must render with nothing but HTML. The English half is
// wrapped in lang="en" so assistive tech switches pronunciation.
function layout(title, deHtml, enHtml) {
  return `<!DOCTYPE html>
<html lang="de" data-design="${FACE_DESIGN}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)} · Spielwirbel</title>
  <link rel="icon" href="${FACE_MARKS.favicon.href}" sizes="${FACE_MARKS.favicon.sizes}" type="image/png" />
  <link rel="apple-touch-icon" href="${FACE_MARKS.appleTouch}" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0 auto;
      max-width: 760px;
      padding: 2.5rem 1.5rem 4rem;
      background: #faf8f5;
      color: #26221c;
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
      line-height: 1.6;
    }
    h1 { font-size: 1.7rem; margin: 0 0 0.3rem; }
    h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; }
    p, li { font-size: 0.97rem; }
    a { color: #c2410c; }
    .meta { color: #6b6257; font-size: 0.88rem; margin-bottom: 2rem; }
    .lang-note { background: #f1ede6; border-radius: 10px; padding: 0.7rem 1rem; font-size: 0.9rem; }
    .highlight { border: 1px solid #d9d1c3; border-left: 4px solid #c2410c; border-radius: 8px; padding: 0.7rem 1rem; }
    hr.split { margin: 3rem 0; border: 0; border-top: 2px solid #e4ded4; }
    .foot { margin-top: 3rem; font-size: 0.9rem; color: #6b6257; }
    /* DER TISCH AS THE FACE (#1198). These pages predate the app's tokens and
       their Klassisch look above is frozen as it is — so unlike /faq there is no
       Klassisch token copy here, only Der Tisch's, applied when layout() stamps
       <html data-design="tisch"> from FACE_DESIGN (public/js/designs.js) — the
       face since the flip (#1202). Every value is pinned against
       Der Tisch's own resolved token by test/standalone-page-brand.test.js.
       PRESENTATION ONLY: not one sentence of any legal text is touched, so no
       revision constant moves (.claude/rules/keep-legal-docs-current.md). */
    :root[data-design="tisch"] {
      --page-bg: #3b2a12;
      --radius-sm: 3px;
      --radius-md: 4px;
      --on-accent: #2a1a08;
      --paper: #f8f3e7;
      --paper-raised: #efe7d5;
      --paper-ink: #2f2620;
      --paper-ink-soft: #4a4038;
      --paper-edge: #8d6436;
      --gold-deep: #d9a951;
      --gold-edge: #9a6d2b;
      --brass-hi: #f6d795;
      --accent-deep: #ab3c22;
      --font: "Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-display: "Bricolage Grotesque", "Manrope", -apple-system, BlinkMacSystemFont, sans-serif;
      --cast-deep: rgba(0, 0, 0, 0.45);
    }
    /* Der Tisch's two faces (#1198), for the face block above. Declared always,
       fetched only when a rule actually uses them — so under Klassisch not one
       of these five files is downloaded. */
    @font-face { font-family: 'Manrope'; font-style: normal; font-weight: 500; font-display: swap; src: url('/fonts/manrope-latin-500-normal.woff2') format('woff2'); }
    @font-face { font-family: 'Manrope'; font-style: normal; font-weight: 600; font-display: swap; src: url('/fonts/manrope-latin-600-normal.woff2') format('woff2'); }
    @font-face { font-family: 'Manrope'; font-style: normal; font-weight: 700; font-display: swap; src: url('/fonts/manrope-latin-700-normal.woff2') format('woff2'); }
    @font-face { font-family: 'Bricolage Grotesque'; font-style: normal; font-weight: 700; font-display: swap; src: url('/fonts/bricolage-grotesque-latin-700-normal.woff2') format('woff2'); }
    @font-face { font-family: 'Bricolage Grotesque'; font-style: normal; font-weight: 800; font-display: swap; src: url('/fonts/bricolage-grotesque-latin-800-normal.woff2') format('woff2'); }
    /* „Eine Spalte Papier" (T12.2): the page is the walnut table, the body the
       printed column laid on it. html carries the wood because body is now the
       paper. Brass is not a colour on paper, so links take --accent-deep. */
    html[data-design="tisch"] { background: var(--page-bg); }
    :root[data-design="tisch"] body {
      margin: 1.5rem auto 3rem;
      width: calc(100% - 1.5rem);
      border: 1px solid var(--gold-edge);
      border-radius: var(--radius-md);
      background: linear-gradient(180deg, var(--paper), var(--paper-raised));
      color: var(--paper-ink);
      font-family: var(--font);
      font-weight: 500;
      box-shadow: 0 14px 30px var(--cast-deep);
    }
    :root[data-design="tisch"] h1,
    :root[data-design="tisch"] h2,
    :root[data-design="tisch"] h3 { font-family: var(--font-display); font-weight: 800; }
    :root[data-design="tisch"] a { color: var(--accent-deep); }
    :root[data-design="tisch"] .meta,
    :root[data-design="tisch"] .foot { color: var(--paper-ink-soft); }
    :root[data-design="tisch"] .lang-note { background: var(--paper-raised); border: 1px solid var(--paper-edge); border-radius: var(--radius-sm); }
    :root[data-design="tisch"] .highlight { border-color: var(--paper-edge); border-left-color: var(--accent-deep); border-radius: var(--radius-sm); }
    :root[data-design="tisch"] hr.split { border-top-color: var(--paper-edge); }
    /* Review finding A7 on the footer links: a 24px target, through the box
       rather than the type, so nothing moves on the line. */
    :root[data-design="tisch"] .foot a { display: inline-block; min-height: 24px; line-height: 24px; }
  </style>
</head>
<body>
${deHtml}
<hr class="split" id="en">
<div lang="en">
${enHtml}
</div>
<p class="foot"><a href="/">← Spielwirbel</a> · <a href="/impressum">Impressum</a> · <a href="/datenschutz">Datenschutz</a> · <a href="/nutzungsbedingungen">Nutzungsbedingungen</a> · <a href="/kontakt.html">Kontakt</a></p>
</body>
</html>`;
}

/* ------------------------------------------------------------------------- *
 * Impressum (§ 5 DDG)
 * ------------------------------------------------------------------------- */

function renderImpressum() {
  const nameAddr = nameAndAddress(impressumAddress());
  const mail = esc(impressumEmail());
  const de = `
<h1>Impressum</h1>
<p class="meta">Stand: ${IMPRESSUM_REVISION} · <a href="#en">English version below</a></p>

<h2>Angaben gemäß § 5 DDG</h2>
<p>${nameAddr}</p>

<h2>Kontakt</h2>
<p>E-Mail: <a href="mailto:${mail}">${mail}</a><br>
Für eine schnelle elektronische Kontaktaufnahme steht außerdem das
<a href="/kontakt.html">Kontaktformular</a> zur Verfügung.</p>

<h2>Hinweise</h2>
<p>Spielwirbel ist ein privat betriebener, unentgeltlicher Dienst. Eine
Umsatzsteuer-Identifikationsnummer besteht nicht; ein Handelsregistereintrag
besteht nicht.</p>
<p>Meldungen zu rechtswidrigen Inhalten (Notice-and-Action) können über das
<a href="/kontakt.html">Kontaktformular</a> oder per E-Mail an die oben genannte
Adresse gerichtet werden.</p>`;

  const en = `
<h1>Legal notice (Impressum)</h1>
<p class="lang-note">Courtesy translation — the German version above is
authoritative.</p>

<h2>Information pursuant to § 5 DDG (German Digital Services Act)</h2>
<p>${nameAddr}</p>

<h2>Contact</h2>
<p>E-mail: <a href="mailto:${mail}">${mail}</a><br>
For fast electronic contact you can also use the
<a href="/kontakt.html">contact form</a>.</p>

<h2>Notes</h2>
<p>Spielwirbel is a privately operated, free service. There is no VAT
identification number and no commercial-register entry.</p>
<p>Reports of allegedly illegal content (notice and action) can be submitted via
the <a href="/kontakt.html">contact form</a> or by e-mail to the address
above.</p>`;

  return layout('Impressum', de, en);
}

/* ------------------------------------------------------------------------- *
 * Datenschutzerklärung (DSGVO) — derived from the app's actual data flows.
 * ------------------------------------------------------------------------- */

function renderDatenschutz() {
  const nameAddr = nameAndAddress(impressumAddress());
  const mail = esc(impressumEmail());
  const de = `
<h1>Datenschutzerklärung</h1>
<p class="meta">Stand: ${PRIVACY_REVISION} · <a href="#en">English version below</a></p>

<h2>1. Verantwortlicher</h2>
<p>${nameAddr}<br>
E-Mail: <a href="mailto:${mail}">${mail}</a></p>
<p>Post an die genannte Anschrift wird durch einen Empfangsdienstleister
entgegengenommen und an den Verantwortlichen weitergeleitet. Ein
Datenschutzbeauftragter ist nicht benannt (keine gesetzliche Pflicht).</p>

<h2>2. Das Wichtigste in Kürze</h2>
<ul>
  <li>Spielwirbel setzt <strong>kein Tracking, keine Analyse-Tools und keine
  Werbung</strong> ein.</li>
  <li>Es werden nur Cookies und lokale Speicherung verwendet, die für den
  Betrieb <strong>unbedingt erforderlich</strong> sind (Anmeldung,
  Spracheinstellung, lokaler Daten-Cache) — deshalb gibt es keinen
  Cookie-Banner (§ 25 Abs. 2 TDDDG).</li>
  <li>Schriftarten und alle Skripte werden <strong>selbst gehostet</strong>;
  beim normalen Aufruf der Seite werden keine Inhalte von Dritten geladen. Die
  eine Ausnahme sind von dir verknüpfte Spiele-Cover externer Anbieter
  (Abschnitt 7).</li>
  <li>Alle Daten werden über <strong>TLS (HTTPS)</strong> übertragen; Anwendung
  und Datenbank laufen in einem <strong>EU-Rechenzentrum</strong>, hochgeladene
  Bilder liegen bei Cloudflare (Abschnitt 6).</li>
</ul>

<h2>3. Hosting, Server-Logs und Datenbank</h2>
<p>Die Anwendung läuft bei <strong>Railway Corp.</strong> (USA) in einer
Rechenzentrums-Region in der EU; dort werden auch die Datenbank (PostgreSQL)
und die Anwendungs-Logs betrieben. Mit Railway besteht ein
Auftragsverarbeitungsvertrag (Art. 28 DSGVO) einschließlich
EU-Standardvertragsklauseln für den Fall eines Zugriffs aus einem Drittland
(Art. 46 Abs. 2 lit. c DSGVO).</p>
<p>Beim Aufruf des Dienstes verarbeitet der Server pro Anfrage technisch:
<strong>IP-Adresse, HTTP-Methode, Pfad, Statuscode und Bearbeitungsdauer</strong>.
Anfrageinhalte (Formulardaten, Suchbegriffe, Cookies) werden bewusst
<strong>nicht</strong> protokolliert. Zusätzlich protokollieren wir
<strong>pseudonyme Nutzungsereignisse</strong> — die Art einer Aktion (z. B.
„Runde angelegt“) zusammen mit der Konto-/Mandanten-Kennung, nie Inhalte — um
die Nutzung des Dienstes in Grundzügen zu verstehen. Bei schweren Fehlern kann,
sofern konfiguriert, eine Benachrichtigung (Zeitpunkt, Pfad, Fehlermeldung —
keine Inhalte, keine IP-Adresse) an einen Messaging-Dienst des Betreibers
gesendet werden. Zweck ist der sichere und stabile Betrieb (Fehlersuche,
Missbrauchs- und Angriffserkennung, Ratenbegrenzung); Rechtsgrundlage ist unser
berechtigtes Interesse an einem sicheren Betrieb (Art. 6 Abs. 1 lit. f DSGVO).
Die Logs unterliegen der automatischen Aufbewahrungsgrenze der
Hosting-Plattform (derzeit 30 Tage) und werden nicht mit anderen Daten
zusammengeführt.</p>
<p>Geht in deinem <strong>Browser</strong> etwas schief, sendet die Anwendung
einen knappen technischen <strong>Fehlerbericht</strong> an den Server — sonst
bliebe ein Fehler, der nur auf bestimmten Geräten oder in bestimmten Browsern
auftritt, dem Betreiber vollständig verborgen. Übertragen wird ausschließlich
ein fest vorgegebener Satz technischer Felder: <strong>die Art des Fehlers</strong>
aus einer festen Liste, <strong>die Fehlermeldung</strong> des Browsers (auf 200
Zeichen gekürzt), <strong>Name und Zeile der betroffenen Skriptdatei</strong>,
<strong>die Art des Bildschirms in anonymisierter Form</strong> (z. B.
„/round/:rid/chronik“ — Kennungen von Runden, Spielen, Mitgliedern und
Abstimmungs-Links werden ersetzt und gar nicht erst übertragen) sowie
<strong>die eingestellte Sprache</strong>. Serverseitig ergänzt wird
<strong>Browser-Engine und Hauptversion</strong> (z. B. „WebKit/605“) — nie die
vollständige Browser-Kennung. <strong>Nicht</strong> übertragen werden der
vollständige Aufrufstapel, Seiteninhalte, Formulareingaben sowie Runden-,
Session-, Mitglieds- oder Kontodaten. Die Berichte liegen im
<strong>Arbeitsspeicher</strong> des Prozesses (begrenzte Zahl der jüngsten
Einträge, beim Neustart geleert) und gehen zusätzlich in die oben beschriebenen
Anwendungs-Logs ein, für die dieselbe Aufbewahrungsgrenze der Plattform gilt.
Zweck ist der stabile Betrieb (Fehlersuche); Rechtsgrundlage ist unser
berechtigtes Interesse an einem funktionierenden Dienst (Art. 6 Abs. 1 lit. f
DSGVO). Eine zusätzliche Speicherung auf deinem Gerät findet dafür nicht statt.</p>

<h2>4. Konto und Registrierung</h2>
<p>Wenn du ein Konto anlegst, verarbeiten wir deine
<strong>E-Mail-Adresse</strong>, einen von dir frei gewählten
<strong>Nutzernamen</strong> und ein <strong>Passwort</strong>, das
ausschließlich als moderner Hash (Argon2id) gespeichert wird — im Klartext wird
es zu keinem Zeitpunkt gespeichert. Zur Bestätigung der E-Mail-Adresse, für das
Zurücksetzen des Passworts und für die Bestätigung einer von dir gewünschten
Änderung deiner E-Mail-Adresse werden kurzlebige Token erzeugt (ebenfalls nur
gehasht gespeichert) und dir per E-Mail zugesandt. Änderst du deine Adresse,
speichern wir die neue Adresse bis zur Bestätigung — längstens 24 Stunden — und
benachrichtigen anschließend die bisherige Adresse über die Änderung. Rechtsgrundlage ist die
Durchführung des Nutzungsverhältnisses (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Du kannst deinem Konto freiwillig ein <strong>Profilbild</strong> geben. Es
ist optional — ohne Bild zeigt der Dienst weiterhin nur ein farbiges Feld mit
deinen Initialen, und du kannst ein hochgeladenes Bild jederzeit im Kontobereich
wieder entfernen. Ein Profilbild ist häufig ein Bild einer Person und damit eine
eigene Kategorie personenbezogener Daten; lade deshalb nur Bilder hoch, an denen
du die Rechte hast, und keine Bilder anderer Personen ohne deren Einverständnis
(Abschnitt 5 der Nutzungsbedingungen). Sichtbar ist es für angemeldete Konten
dort, wo dein Konto ohnehin erscheint: auf deiner Profilseite, im Freundeskreis
und dessen Neuigkeiten sowie auf einem Sitzplatz in einer Runde, den du mit
deinem Konto verknüpft hast. Wir wandeln jedes hochgeladene Bild serverseitig in
ein einheitliches quadratisches Format um und <strong>entfernen dabei die
Metadaten der Bilddatei</strong> — insbesondere <strong>GPS-Koordinaten</strong>
und den Aufnahmezeitpunkt, die Handyfotos üblicherweise enthalten. Diese Angaben
werden also gar nicht erst gespeichert. Rechtsgrundlage ist die Durchführung des
Nutzungsverhältnisses (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Der <strong>Nutzername</strong> ist das Kennzeichen deines Kontos innerhalb
des Dienstes. Er existiert, damit dein Konto ansprechbar und in einer Meldung
benennbar ist, <em>ohne</em> dass dafür deine E-Mail-Adresse offengelegt werden
muss. Er ist dienstweit eindeutig, wird so gespeichert, wie du ihn schreibst,
und ist derzeit nach der Registrierung nicht selbst änderbar. Du wählst ihn
frei — wenn dir daran liegt, nicht identifizierbar zu sein, wähle einen Namen,
der keine Rückschlüsse auf dich zulässt; deinen echten Namen verlangen wir
nicht. Ist ein Nutzername selbst rechtswidrig (etwa eine Beleidigung oder eine
Identitätsanmaßung), ersetzen wir ihn durch eine neutrale Bezeichnung und
halten den vorherigen Namen als Nachweis im Aktionsprotokoll fest
(Abschnitt 13).</p>
<p>Optional kannst du für dein Konto einen oder mehrere <strong>Passkeys</strong>
einrichten und dich damit statt mit deinem Passwort anmelden. Wir speichern dazu
je Passkey eine <strong>Anmeldedaten-Kennung</strong>, einen
<strong>öffentlichen Schlüssel</strong>, einen Zähler, die vom Gerät gemeldeten
Übertragungswege sowie eine von dir vergebene <strong>Bezeichnung</strong> und
die Zeitpunkte des Anlegens und der letzten Nutzung.
<strong>Biometrische Daten erreichen unseren Server zu keinem Zeitpunkt</strong>:
Fingerabdruck oder Gesicht verlassen dein Gerät nicht, und der private Schlüssel
verbleibt im Schlüsselspeicher deines Geräts oder deines Passwortmanagers. Der
öffentliche Schlüssel dient ausschließlich der Prüfung deiner Anmeldung; mit ihm
lässt sich nichts entsperren. Passkeys sind eine <em>zusätzliche</em>
Anmeldemöglichkeit — dein Passwort bleibt bestehen. Du kannst jeden Passkey
jederzeit in deinen Kontoeinstellungen umbenennen oder entfernen; danach ist er
gelöscht. Rechtsgrundlage ist die Durchführung des Nutzungsverhältnisses
(Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Optional kannst du deinen <strong>BoardGameGeek-Nutzernamen</strong> in
deinem Konto hinterlegen. Er ist freiwillig, wird genau so gespeichert, wie du
ihn einträgst, und dient ausschließlich einem Zweck: auf deine Anforderung hin
deine Listen bei BoardGameGeek abzurufen — deine dort als „im Besitz“ markierte
Spielesammlung, damit du sie in ein Regal übernehmen kannst, bzw. deine dortige
Wunschliste, damit du sie in die Wunschliste einer Runde übernehmen kannst, bzw.
deine dort eingetragenen Partien, damit du sie als gespielte Sessions in eine
Runde übernehmen kannst. Der
Abruf erfolgt serverseitig durch uns; dein
Browser nimmt dabei keine Verbindung zu BoardGameGeek auf. Wir übermitteln
dabei ausschließlich diesen Nutzernamen. Du kannst die Verknüpfung jederzeit in
deinen Kontoeinstellungen entfernen; danach ist der Name gelöscht.
Rechtsgrundlage ist die Durchführung des Nutzungsverhältnisses (Art. 6 Abs. 1
lit. b DSGVO).</p>
<p>Du kannst <strong>Partien importieren</strong> — aus deinen BoardGameGeek-Partien
(siehe oben) oder aus einer Exportdatei der App BG Stats. Die BG Stats-Datei wird
<strong>nur in deinem Browser gelesen und nie hochgeladen</strong>. In beiden
Fällen speichern wir nur die Partien, die du auswählst, als Sessions der Runde;
die Mitspielenden darin legst du dabei selbst als Mitglieder oder Gäste an oder
ordnest sie vorhandenen zu — wie bei einer von Hand eingetragenen Session.
BoardGameGeek-Nutzernamen von Mitspielenden speichern wir nicht. Rechtsgrundlage
ist die Durchführung des Nutzungsverhältnisses (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Lädt dich jemand <strong>zu einer Runde ein</strong> oder schickt dir eine
<strong>Freundschaftsanfrage</strong>, benachrichtigen wir dich zusätzlich zum
Postfach in der App per <strong>E-Mail an die Adresse deines Kontos</strong>.
Diese Nachrichten betreffen ausschließlich Anfragen, die eine Entscheidung von
dir verlangen — es gibt weder Werbung noch Newsletter, und über die Aktivität
deiner Freunde schreiben wir dir nicht. Pro Empfänger versenden wir höchstens
eine solche Nachricht je Stunde; treffen in dieser Zeit mehrere Anfragen ein,
fassen wir sie zu einer einzigen Nachricht zusammen, die nur ihre Anzahl nennt.
Beide Arten kannst du in deinen Kontoeinstellungen einzeln abschalten; der Link
dorthin steht in jeder dieser E-Mails. Rechtsgrundlage ist die Durchführung des
Nutzungsverhältnisses (Art. 6 Abs. 1 lit. b DSGVO). Ein zusätzlicher Empfänger
entsteht dadurch nicht — der Versand läuft über denselben Anbieter wie die
Bestätigungs- und Passwort-E-Mails (Abschnitt 9).</p>
<p>Kontodaten werden gespeichert, bis das Konto gelöscht wird. Ein Konto,
dessen E-Mail-Adresse <strong>7 Tage</strong> nach der Registrierung noch nicht
bestätigt ist, löschen wir automatisch samt allen zugehörigen Daten; Adresse und
Nutzername sind danach wieder frei. Die Löschung deines Kontos
kannst du <strong>jederzeit selbst in deinen Kontoeinstellungen vornehmen</strong>
(„Konto löschen“) — dafür bestätigst du deinen Nutzernamen und dein Passwort,
und wir zeigen dir vorher an, was genau gelöscht wird. Sie wirkt sofort und
umfasst sämtliche Daten des Kontos einschließlich aller Runden und hochgeladenen
Bilder; eine Wiederherstellung ist danach nicht möglich. Alternativ kannst du
die Löschung weiterhin formlos über die oben genannten Kontaktwege verlangen.
Bestehen bleibt in beiden Fällen nur ein minimaler Nachweis des Löschvorgangs
ohne E-Mail-Adresse (Abschnitt 13).</p>

<p>Der Dienst bietet eine <strong>Demo ohne Registrierung</strong> an. Startest
du sie, legen wir automatisch ein <strong>Wegwerf-Konto</strong> mit
Beispielinhalten an. Dieses Konto hat <strong>keine E-Mail-Adresse und kein
Passwort</strong>: Wir fragen bei der Demo keine personenbezogenen Daten von dir
ab und können dich darüber auch nicht identifizieren. Gespeichert werden nur ein
zufällig erzeugter Kontoname und die Inhalte, die du während der Demo selbst
eingibst. Das Konto wird <strong>nach spätestens 24 Stunden automatisch
vollständig gelöscht</strong>, samt aller darin angelegten Runden und
hochgeladenen Bilder; ein Wiederherstellen ist nicht möglich. Du kannst die Demo
auch jederzeit selbst über „Demo beenden" im Kontomenü sofort löschen.
Registrierst du dich anschließend, entsteht ein neues, leeres Konto — die
Demo-Inhalte werden nicht übernommen. Rechtsgrundlage ist die Durchführung des
vorvertraglichen Nutzungsverhältnisses auf deine Anfrage hin (Art. 6 Abs. 1
lit. b DSGVO).</p>

<p>Damit nicht einzelne Besucher beliebig viele Demo-Konten gleichzeitig
belegen und die Demo dadurch für alle anderen blockieren, speichern wir zu einem
Demo-Konto zusätzlich einen <strong>kryptographischen Hashwert deiner
IP-Adresse</strong> (HMAC-SHA-256 mit einem geheimen Schlüssel). Die IP-Adresse
selbst wird dabei <strong>nicht</strong> gespeichert, und der Hashwert dient
ausschließlich dazu, die Anzahl gleichzeitig offener Demos pro Anschluss zu
begrenzen — er wird nicht zur Wiedererkennung, zur Profilbildung oder zur
Zuordnung mehrerer Besuche verwendet. Er wird mit dem Demo-Konto zusammen
gelöscht, also spätestens nach 24 Stunden. Rechtsgrundlage ist unser
berechtigtes Interesse an einem missbrauchssicheren Betrieb des Angebots
(Art. 6 Abs. 1 lit. f DSGVO).</p>

<p>Zum Fortsetzen einer laufenden Demo legt der Browser zusätzlich eine Kennung
im lokalen Speicher (<em>localStorage</em>) deines Geräts ab — technisch
erforderlich für die von dir angeforderte Funktion und daher ohne Einwilligung
zulässig (§ 25 Abs. 2 Nr. 2 TDDDG); Näheres in Abschnitt 14.</p>

<p>Spielst du das <strong>Wochenquiz</strong> mit, speichern wir für dein Konto,
welche Antwort du auf welche Frage der Woche gegeben hast, ob sie richtig war,
und dein Ergebnis. Dein Ergebnis der laufenden Woche sehen <strong>nur du und
die Personen in deinem Freundeskreis</strong> (bestätigte Freundschaften) in der
Rangliste, zusammen mit deinem Kontonamen — hast du deine Zahlen für den
Freundeskreis ausgeblendet, siehst nur du selbst dein Ergebnis. Mit einem
Demo-Konto lässt sich das Quiz nicht spielen.
Hast du schon einmal mitgespielt, legen wir zu jeder neuen Quizrunde eine
Nachricht in dein Postfach in der App — eine E-Mail senden wir dafür nicht. Die
Fragen selbst entstehen aus öffentlichen Spieldaten von BoardGameGeek und
enthalten keine Angaben über dich. Aus allen Antworten einer Woche bilden wir
<strong>anonyme Summen</strong> — wie viele eine Frage richtig hatten und wie oft
jede Auswahl gewählt wurde — und veröffentlichen daraus unter
<code>/quiz/archiv</code> nur <strong>Anteile in Prozent</strong>, ohne Namen und
ohne Zahl der Mitspielenden; diese Summen bewahren wir mit der Quizrunde ein Jahr
lang auf. Deine Antworten selbst löschen wir <strong>nach acht
Wochen</strong> automatisch, spätestens zusammen mit deinem Konto. Rechtsgrundlage
ist die Erbringung der von dir genutzten Funktion (Art. 6 Abs. 1 lit. b
DSGVO).</p>

<h2>5. Runden- und Spieldaten</h2>
<p>Der Zweck des Dienstes ist die Verwaltung von Spielrunden. Dazu speichern
wir die eingegebenen Inhalte: <strong>Rundennamen, Spieltitel, Namen der zu
einem Spiel eingetragenen Erweiterungen, Mitgliedsnamen,
Gästenamen, die Zuordnung, welchem Mitglied ein Spiel gehört, an wen und seit
wann ein Spiel verliehen ist (ein Mitglied oder ein frei eingegebener Name),
auf Wunsch eingetragene Kaufpreise eines Spiels, ein auf Wunsch von der Runde
zu einem Spiel geschriebener Satz (eine Kurzbeschreibung),
Bewertungen/Stimmen, auf Wunsch eingetragene Punktzahlen einer Session, Schlagworte (Tags), eine Aktivitäten-Chronik
sowie hochgeladene Cover-Bilder und Fotos einer gespielten Session</strong>. Mitglieds-, Gäste- und
Entleihernamen sind frei wählbar — wer echte Namen dritter Personen einträgt, sollte deren Einverständnis
haben. Ein <strong>Gast</strong> ist eine Person, die nur zu einer einzelnen
Session eingetragen wird: der Name gehört dauerhaft zum Protokoll dieser
Session, die Person wird aber kein Mitglied der Runde.
Dieselben Inhalte speichern wir, wenn du eine Runde <strong>aus einem
Datenexport importierst</strong> (aus diesem oder einem anderen Konto oder
einer anderen Spielwirbel-Instanz): Die Datei wird nur in deinem Browser
entpackt, gespeichert wird die Runde als neue Runde deines Kontos — ohne
Verknüpfungen zu Konten, ohne hochgeladene Bilder.
Rechtsgrundlage ist die Bereitstellung des Dienstes (Art. 6 Abs. 1 lit. b
DSGVO). Diese Daten sind grundsätzlich nur innerhalb deines eigenen Kontos
(Mandanten) sichtbar und bleiben gespeichert, bis sie von dir oder mit dem Konto
gelöscht werden. <strong>Teilst du eine Runde</strong> durch Einladung eines
anderen Kontos (siehe nächster Absatz), kann das eingeladene Konto die Inhalte
genau dieser Runde sehen und bearbeiten.</p>
<p>Wenn du ein anderes Konto zu einer Runde einlädst, speichern wir die
<strong>Einladung</strong> (einladendes und eingeladenes Konto, die betroffene
Runde und der vorgesehene Mitglieds-Platz) sowie – nach Annahme – die
<strong>Zugriffsberechtigung</strong> für diese Runde. Angesprochen wird
ausschließlich über den öffentlichen Nutzernamen; eine E-Mail-Adresse wird dabei
nicht offengelegt. Die Einladung erscheint im Postfach des eingeladenen Kontos
innerhalb des Dienstes. Statt ein bestimmtes Konto einzuladen, kannst du auch
einen <strong>Einladungslink</strong> erzeugen und selbst weitergeben. Dafür
speichern wir nur eine zufällige, nicht erratbare Kennung zusammen mit der
Runde, dem vorgesehenen Platz und dem Erstellungszeitpunkt – keine Angaben
darüber, an wen du den Link schickst. Wer ihn öffnet, muss angemeldet sein und
den Beitritt bestätigen; erst dann entsteht dieselbe Zugriffsberechtigung wie
nach einer angenommenen Einladung. Der Link gilt höchstens 7 Tage, du kannst ihn
jederzeit widerrufen oder durch einen neuen ersetzen, und ein Link für einen
bestimmten Platz gilt nur einmal. Eine Runde wird dadurch nur den ausdrücklich
eingeladenen Konten bzw. den Konten zugänglich, die über einen von dir geteilten
Link beitreten – es findet keine Veröffentlichung gegenüber der Allgemeinheit
statt. Rechtsgrundlage ist die Bereitstellung des Dienstes (Art. 6 Abs. 1
lit. b DSGVO).</p>
<p>Jede Runde hat einen <strong>Chat</strong>. Schreibst du dort eine Nachricht,
speichern wir ihren <strong>Text</strong>, dein Konto als Verfasser*in, den
Zeitpunkt und gegebenenfalls den Zeitpunkt einer Bearbeitung; außerdem merken wir
uns je Konto und Runde, <strong>bis zu welcher Nachricht du gelesen hast</strong>,
um ungelesene Nachrichten zu markieren. Schreibt jemand anderes eine Nachricht,
legen wir dafür außerdem einen Eintrag in dein Postfach in der App – mit dem
Namen der Runde und der Anzahl ungelesener Nachrichten, nie mit ihrem Text; eine
E-Mail senden wir dafür nicht, und in deinem Konto kannst du das abschalten.
Lesen können die Nachrichten
ausschließlich die Konten, die Zugriff auf genau diese Runde haben (die
Eigentümer*in und eingeladene Konten); sie sehen dazu deinen Nutzernamen und dein
Profilbild. Wer den Zugriff verliert, sieht den Chat nicht mehr. Eine
Veröffentlichung gegenüber der Allgemeinheit findet nicht statt. Du kannst eigene
Nachrichten bearbeiten und löschen; die Eigentümer*in und Mit-Eigentümer*innen
der Runde können Nachrichten in ihr löschen. Nachrichten bleiben gespeichert,
solange die Runde besteht, und werden mit der Runde gelöscht; löschst du dein
Konto, werden <strong>alle deine Nachrichten in allen Runden</strong> gelöscht.
Auch ein <strong>Kommentar zu einer einzelnen Session</strong> ist eine solche
Nachricht: Wir speichern dazu, zu welcher Session er gehört, er erscheint auch im
Chat der Runde, und er wird zusätzlich mit seiner Session gelöscht.
Den Text einer Nachricht schreiben wir in kein Protokoll. Rechtsgrundlage ist die
Bereitstellung des Dienstes (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Mit Konten, mit denen du <strong>befreundet</strong> bist, kannst du dir
<strong>Direktnachrichten</strong> schreiben. Wir speichern dazu den
<strong>Text</strong>, dein Konto als Verfasser*in, das Konto, an das sie geht,
den Zeitpunkt und gegebenenfalls den Zeitpunkt einer Bearbeitung; außerdem merken
wir uns je Unterhaltung, <strong>bis zu welcher Nachricht du gelesen hast</strong>.
Für eine neue Nachricht legen wir der Empfänger*in einen Eintrag ins Postfach in
der App – mit deinem Nutzernamen und der Anzahl ungelesener Nachrichten, nie mit
ihrem Text; eine E-Mail senden wir dafür nicht. Lesen können eine Unterhaltung
<strong>ausschließlich ihr beide</strong>. Endet die Freundschaft, kann keine
Seite mehr Neues schreiben; die bisherigen Nachrichten bleiben für euch beide
lesbar, und jede Seite kann ihre eigenen weiterhin löschen. Löscht eine von euch
beiden ihr Konto, löschen wir <strong>die ganze Unterhaltung</strong>, also auch
die Nachrichten der anderen Seite. Wird eine Nachricht gemeldet, kann der
Betreiber sie lesen und entfernen. Den Text einer Nachricht schreiben wir in kein
Protokoll. Rechtsgrundlage ist die Bereitstellung des Dienstes (Art. 6 Abs. 1
lit. b DSGVO).</p>
<p>Auf Wunsch benachrichtigen wir dich auf einem Gerät über neue Nachrichten in
Chats, Session-Kommentaren und Direktnachrichten (<strong>Push-Benachrichtigungen</strong>).
Die Funktion ist <strong>aus, bis du sie in deinem Konto für dieses Gerät
einschaltest</strong>; erst dann fragt dein Browser um Erlaubnis. Wir speichern
dazu je Gerät die vom Browser erzeugte <strong>Zustelladresse</strong> und die
zugehörigen Schlüssel, die Sprache des Geräts und den Zeitpunkt, außerdem, welche
Chats du <strong>stummgeschaltet</strong> hast. Eine Benachrichtigung enthält nur
den Namen der Runde bzw. den Nutzernamen und den Hinweis „Neue Nachricht“,
<strong>nie den Text der Nachricht</strong>. Zugestellt wird sie über den
<strong>Push-Dienst deines Browsers</strong> – je nach Browser Google (Chrome,
Android), Apple (Safari, iPhone, iPad), Mozilla (Firefox) oder Microsoft (Edge);
welcher das ist, bestimmt dein Browser, nicht wir. Der Inhalt ist für diesen
Dienst verschlüsselt; er erfährt die Zustelladresse, den Zeitpunkt und dass eine
Benachrichtigung an dein Gerät geht, und kann diese Daten auch außerhalb der EU,
insbesondere in den USA, verarbeiten. Die Zustelladresse wird gelöscht, wenn du
die Benachrichtigungen ausschaltest, dich auf dem Gerät abmeldest, der Push-Dienst
sie als nicht mehr gültig meldet oder du dein Konto löschst. Rechtsgrundlage ist
die Bereitstellung der von dir gewünschten Funktion (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Du kannst eine <strong>KI-App</strong>, die du selbst nutzt, mit deinem Konto
<strong>verbinden</strong> (zum Beispiel einen KI-Assistenten auf deinem Gerät oder
im Web). Das geschieht nur, wenn du die Verbindung in der App startest und sie hier
<strong>ausdrücklich erlaubst</strong>. Erlaubst du das Lesen, kann die App die
Inhalte der Runden abrufen, auf die dein Konto Zugriff hat, darunter Spiele,
Sessions, Bewertungen und die <strong>Namen der Mitglieder und Gäste</strong>;
erlaubst du zusätzlich das Ändern, kann sie in deinem Namen Inhalte hinzufügen und
bearbeiten. Die abgerufenen Daten gehen an den <strong>Anbieter der App</strong>.
Welcher das ist, bestimmst du; er verarbeitet sie als eigenständiger
Verantwortlicher nach seiner eigenen Datenschutzerklärung, möglicherweise auch
außerhalb der EU. Wir selbst setzen dafür keine KI ein und haben mit dem Anbieter
keine Vereinbarung. Da du dabei auch Namen anderer Personen weitergibst,
entscheide bitte bewusst, ob das für deine Runde in Ordnung ist. Wir speichern je
Verbindung den Namen der App, den Umfang der Erlaubnis, den Zeitpunkt der
Verbindung und der letzten Nutzung sowie die Zugangsschlüssel (nur als Prüfwert).
Du kannst die Verbindung jederzeit in deinem Konto unter „Verbundene Apps“
trennen; sie endet außerdem, wenn du dein Passwort änderst oder zurücksetzt, wenn
die App sie 30 Tage nicht nutzt oder wenn du dein Konto löschst. Was der Anbieter
bereits abgerufen hat, können wir nicht zurückholen. Rechtsgrundlage ist die
Bereitstellung der von dir gewünschten Funktion (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Läuft in einer Runde eine <strong>Abstimmung über mehrere Geräte</strong>,
kann dafür ein <strong>Abstimmungs-Link</strong> erzeugt und von euch selbst
weitergegeben werden (etwa im Gruppenchat), damit auch Personen
<strong>ohne Konto</strong> vom eigenen Gerät abstimmen können. Gespeichert wird
dazu nur eine zufällige, nicht erratbare Kennung und die Zuordnung zu genau
dieser einen Session. Wer den Link hat, sieht ausschließlich den
<strong>Rundennamen</strong>, die <strong>ausgelosten Spiele</strong> (mit dem Satz, den die Runde
zu einem Spiel eingetragen hat, falls vorhanden) und die
<strong>Namen der Teilnehmenden dieser Session</strong> (jeweils mit der
Angabe, ob diese Person bereits abgestimmt hat) und kann eine Stimme
abgeben — <strong>keine bereits abgegebenen Bewertungen</strong>, kein Ergebnis
und keine weiteren Runden-, Mitglieds- oder Kontodaten. Wer den Link bekommt,
entscheidet ihr: er wird von uns nirgends veröffentlicht, verlinkt oder für
Suchmaschinen zugänglich gemacht. Mit dem Ende der Abstimmung — ebenso beim
Abbrechen oder Löschen der Session oder der Runde — verliert er seine Gültigkeit
und wird gelöscht, in jedem Fall aber <strong>spätestens 30 Tage</strong> nach
dem Erzeugen: eine Abstimmung, die niemand beendet, soll den Link nicht
unbegrenzt gültig lassen. Rechtsgrundlage ist die Bereitstellung des Dienstes
(Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Konten können sich außerdem <strong>befreunden</strong> (Freundeskreis). Du
sendest dazu eine Anfrage an einen öffentlichen Nutzernamen; wir speichern die
<strong>Freundschaftsbeziehung</strong> (anfragendes und angefragtes Konto sowie
den Status). Nach Annahme sehen befreundete Konten in ihrem
<strong>Freundeskreis-Feed</strong> kurze Hinweise auf Aktivitäten des jeweils
anderen – ausschließlich den <strong>Spieltitel</strong> (und, falls vorhanden,
dessen Cover-Bild), wenn du ein Spiel ins Regal stellst oder eine Session
abschließt, sowie das Erreichen einer neuen Stufe eines
<strong>Konto-Abzeichens</strong> (nur dessen Name und Stufe, z. B. „Sessions
100“; nicht, solange du deine Spielbilanz für Freundschaften ausgeschaltet hast —
das Ausschalten blendet auch bereits angezeigte Abzeichen-Hinweise aus).
Dabei werden <strong>keine</strong> Mitgliedsnamen, Bewertungen,
Stimmen oder Rundennamen offengelegt, und nur Ereignisse, die nach Beginn der
Freundschaft entstehen. Eine Freundschaft gewährt <strong>keinen</strong>
Zugriff auf Runden. Das Beenden einer Freundschaft ist einseitig und wirkt
sofort in beide Richtungen. Diese Sichtbarkeit besteht nur gegenüber deinen
ausdrücklich bestätigten Freunden – es findet keine Veröffentlichung gegenüber
der Allgemeinheit statt. Einzelne Feed-Hinweise werden <strong>nach 12
Monaten</strong> automatisch gelöscht; die Freundschaftsbeziehung selbst bleibt
bis zum Beenden der Freundschaft bzw. zur Löschung des Kontos gespeichert.
Rechtsgrundlage ist die Bereitstellung des Dienstes
(Art. 6 Abs. 1 lit. b DSGVO).</p>
<p>Jedes Konto hat innerhalb des Dienstes ein <strong>Profil</strong>, das unter
seinem Nutzernamen erreichbar ist. Angemeldete Konten sehen dort den
<strong>Nutzernamen</strong>, dein <strong>Profilbild</strong> – falls du keines
hochgeladen hast, ein aus dem Nutzernamen automatisch erzeugtes Farbsymbol – und
den <strong>Monat der Registrierung</strong> („Mitglied seit“) sowie den Stand einer
etwaigen Freundschaftsanfrage zwischen euch. Der Freundeskreis-Feed des Kontos
ist dort nur sichtbar, wenn ihr befreundet seid, und unterliegt denselben
Einschränkungen wie im vorigen Absatz.</p>
<p>Zusätzlich zeigt das Profil eine <strong>zusammengefasste Spielbilanz</strong>
über alle Runden hinweg, an denen dein Konto einen Mitglieds-Platz hat – eigene
wie mit dir geteilte Runden. Sie besteht ausschließlich aus Kennzahlen und
Spieltiteln: Zahl der gespielten Sessions, Zahl der Siege, Siegquote,
dein Durchschnitt der von dir vergebenen Bewertungen, die Zahl der
Runden und der gespielten Spiele sowie der <strong>Titel</strong> deines
bestbewerteten und deines stärksten Spiels, und – falls in deinen Runden Punkte
eingetragen werden – je Spiel der <strong>Titel</strong> und deine beste Punktzahl
sowie die Zahl der von dir gehaltenen Gruppenrekorde und verbesserten Bestleistungen
(ohne Datum); dazu fünf daraus und aus dem Monat
der Registrierung abgeleitete <strong>Konto-Abzeichen</strong> (Sessions, Siege,
Runden, Jahre, Spiele), die nicht gespeichert, sondern bei jedem Aufruf neu berechnet
werden. <strong>Rundennamen, andere
Mitglieder, einzelne Sessions und einzelne Bewertungen werden nicht
übermittelt.</strong> Diese Bilanz sehen nur du selbst und Konten, mit denen du
befreundet bist; für Freundschaften lässt sie sich in den Kontoeinstellungen
abschalten („Bilanz für Freundschaften sichtbar“, Voreinstellung: an). Nicht
befreundete Konten und offene Freundschaftsanfragen sehen sie nie. Deine
E-Mail-Adresse wird auf dem Profil <strong>nicht</strong> angezeigt.
Ein Profilbild ist freiwillig; du kannst es
jederzeit in den Kontoeinstellungen ändern oder entfernen. Das Profil setzt eine Anmeldung voraus; es ist
für nicht angemeldete Besucher und für Suchmaschinen nicht zugänglich.
Rechtsgrundlage ist die Bereitstellung des Dienstes (Art. 6 Abs. 1 lit. b
DSGVO).</p>
<p>Wir veröffentlichen <strong>instanzweite Gesamtzahlen</strong> auf der
öffentlichen Startseite und unter <code>/entdecken</code>: die Zahl der Runden,
der Spieler*innen (Mitglieds-Plätze in allen Runden), der Spiele im Regal und der
gespielten Sessions sowie einige Spiele, die besonders oft im Regal stehen,
besonders oft gespielt oder besonders gut bewertet wurden, und die
Spieleautor*innen, Kategorien und Spielmechaniken, deren Spiele im Schnitt am
besten bewertet werden — mit den Namen, die BoardGameGeek als öffentliche
Angabe zu den Spielen führt.
Diese Werte sind <strong>Aggregate über alle Runden hinweg</strong> und lassen
keinen Rückschluss auf eine Person, ein Konto, eine Runde oder eine einzelne
Bewertung zu. <strong>Selbst eingegebene Spieltitel werden dabei nie
veröffentlicht</strong> — angezeigt wird ausschließlich der Name, den der
Anbieter (BoardGameGeek) zu einem verknüpften Spiel führt; Spiele ohne
Anbieter-Verknüpfung erscheinen in diesen Ranglisten gar nicht. Runden von
Test-Zugängen (Demo) zählen nicht mit. Jede Kennzahl erscheint zudem erst
oberhalb eines Mindestwerts, unterhalb dessen sie gar nicht veröffentlicht wird.
Rechtsgrundlage ist unser berechtigtes Interesse, den Dienst nachvollziehbar
darzustellen (Art. 6 Abs. 1 lit. f DSGVO).</p>
<p>Für mit BoardGameGeek verknüpfte Spiele sieht der Betreiber zusätzlich eine
<strong>interne Auszählung der Runden-Einstellung</strong> „Niedrigere Punktzahl
gewinnt": je Spiel nur, wie viele Runden dafür Punkte eingetragen haben und wie
viele davon die niedrigste Punktzahl gewinnen lassen — keine Runde, kein Konto
und keine Person. Die Auszählung dient allein dazu, diese Einstellung einmal für
alle Runden richtig festzulegen; sie wird nicht veröffentlicht. Runden von
Test-Zugängen (Demo) zählen nicht mit. Rechtsgrundlage ist unser berechtigtes
Interesse an richtigen Bestwerten und Ergebnissen in jeder Runde (Art. 6 Abs. 1
lit. f DSGVO).</p>
<p>Ebenso sieht der Betreiber für solche Spiele die <strong>Namen der
Wertungskategorien</strong>, die Runden angelegt haben (etwa „Vögel · Eier ·
Boni"), mit der Zahl der Runden je Satz — ohne Runde, Konto oder Person und ohne
Punkte. Er kann einen Satz, gegebenenfalls in korrigierter Schreibweise, als
gemeinsamen Grundsatz für alle Runden festlegen; gespeichert werden dann nur
diese Kategorienamen zum Spiel. Kategorienamen sind Text, den Mitglieder selbst
eingeben — trage dort daher keine personenbezogenen Angaben ein. Runden von
Test-Zugängen (Demo) zählen nicht mit. Rechtsgrundlage wie oben (Art. 6 Abs. 1
lit. f DSGVO).</p>
<p><strong>Spielwirbel-Rekorde</strong>: Für jedes mit BoardGameGeek
verknüpfte Spiel ermitteln wir regelmäßig die beste persönlich eingetragene
Punktzahl aus <strong>allen</strong> Runden des Dienstes. Gezeigt wird nur
dieser <strong>Wert</strong> — allen Konten auf der Spielseite, am Ergebnis
einer Session und im Profil. Öffentlich (unter „Entdecken") erscheint er nicht.
Wer den Rekord hält,
wird anderen <strong>nie</strong> angezeigt, keine Runde, kein Name und kein
Datum. Einzig das Profil der Person, die ihn hält, zeigt dort eine Medaille und
ein Abzeichen „Spielwirbel-Rekord" — sichtbar für alle, die dieses Profil sehen
dürfen (dich selbst und bestätigte Freund:innen, sofern du die Zahlen nicht
ausgeblendet hast). Ungewöhnliche Punktzahlen prüft der Betreiber vor oder nach
der Wertung; er sieht dabei nur Punkte, Spieleranzahl und Datum der Session,
ohne Runde, Konto oder Person, und kann einen Wert für den Spielwirbel-Rekord
ausschließen. Die Punkte und Rekorde deiner Runde selbst bleiben davon
unberührt. Punkte von Teams, Gästen und Automa-Gegnern sowie Runden von
Test-Zugängen (Demo) zählen nicht mit. Die Berechnung speichert keine Konto-
oder Mandantenkennung; eine gelöschte Session fällt bei der nächsten
Berechnung heraus. Rechtsgrundlage ist die Bereitstellung dieser Funktion des
Dienstes (Art. 6 Abs. 1 lit. b DSGVO) und, für die Prüfung auffälliger Werte,
unser berechtigtes Interesse an glaubwürdigen Rekorden (Art. 6 Abs. 1 lit. f
DSGVO).</p>

<h2>6. Hochgeladene Bilder</h2>
<p>Selbst hochgeladene Bilder — <strong>Cover-Bilder</strong> von Spielen,
<strong>Fotos einer gespielten Session</strong> und
das optionale <strong>Profilbild</strong> eines Kontos (Abschnitt 4) — werden in
einem S3-kompatiblen
Objektspeicher bei <strong>Cloudflare, Inc.</strong> (USA) abgelegt und
ausschließlich über unseren Server ausgeliefert (kein öffentlicher
Bucket-Zugriff). Rechtsgrundlage ist die Bereitstellung des Dienstes
(Art. 6 Abs. 1 lit. b DSGVO). Mit Cloudflare besteht ein
Auftragsverarbeitungsvertrag; Cloudflare ist unter dem <strong>EU-US Data
Privacy Framework</strong> zertifiziert (Art. 45 DSGVO), ergänzend gelten
Standardvertragsklauseln.</p>
<p>Zu jeder gespielten Session kann <strong>ein Foto</strong> gespeichert werden
(etwa der Tisch oder das Spielbrett am Ende). Ein solches Foto kann Personen
zeigen und ist dann ein Bild dieser Personen; lade es nur mit dem Einverständnis
aller hoch, die darauf zu sehen sind. Es ist <strong>nur innerhalb der Runde
sichtbar</strong> — für das Konto, dem die Runde gehört, und für die Konten, mit
denen sie geteilt ist — und erscheint weder im Freundeskreis noch auf
öffentlichen Seiten oder über einen geteilten Abstimmungslink. Bevor wir ein
Foto speichern, wandeln wir es serverseitig in ein neues Bild um; dabei werden
alle eingebetteten Metadaten entfernt, insbesondere <strong>Standortangaben
(GPS)</strong> und Kameradaten. Rechtsgrundlage ist die Bereitstellung des
Dienstes (Art. 6 Abs. 1 lit. b DSGVO); für abgebildete Personen, die selbst kein
Konto haben, ist es unser berechtigtes Interesse und das der Runde, ihre
gemeinsamen Abende festzuhalten (Art. 6 Abs. 1 lit. f DSGVO) — wer auf einem
Foto zu sehen ist und das nicht möchte, kann sich über das Kontaktformular an uns
wenden.</p>
<p>Ein Bild wird gelöscht, sobald es nicht mehr gebraucht wird: wenn du ein
Cover entfernst oder das Spiel löschst, wenn du ein Session-Foto entfernst oder
ersetzt oder die Session, ihr gespieltes Spiel oder die Runde löschst, wenn du dein Profilbild entfernst oder
durch ein neues ersetzt, wenn wir es nach einer Meldung entfernen
(Abschnitt 13) und in jedem Fall mit der Löschung des Kontos (Abschnitt 4).</p>

<h2>7. Spiele-Cover externer Anbieter (Hotlinking)</h2>
<p>Beim Anlegen eines Spiels kannst du ein offizielles Cover eines
Spiele-Anbieters verknüpfen. Solche Cover werden <strong>nicht von uns
kopiert</strong>, sondern von deinem Browser direkt beim jeweiligen Anbieter
geladen. Dabei erhält der Anbieter deine <strong>IP-Adresse</strong> und die
üblichen Browser-Angaben — so, als hättest du dessen Website selbst
aufgerufen. Mögliche Anbieter (abhängig davon, welche Cover in deiner Runde
verknüpft sind):</p>
<ul>
  <li>BoardGameGeek — <code>geekdo-images.com</code></li>
</ul>
<p>Solche Cover werden auch in den instanzweiten Statistiken (Abschnitt 5)
angezeigt, also auf der <strong>öffentlichen Startseite</strong> und
unter <code>/entdecken</code>, auf der Abstimmungsseite, die ein geteilter
Abstimmungslink (Abschnitt 5) öffnet, sowie in der Vorschau des Wochenquiz auf
der öffentlichen Startseite (Abschnitt 4). Damit nimmt der Browser
<strong>auch ohne Anmeldung</strong> Verbindung zu <strong>BoardGameGeek</strong>
(<code>geekdo-images.com</code>) auf — bis dahin geschah das nur innerhalb der
angemeldeten App. Andere Anbieter sind davon nicht betroffen: in diesen
Ranglisten erscheinen ausschließlich Spiele mit BoardGameGeek-Verknüpfung.</p>
<p>Dieser Anbieter sitzt in einem Drittland (USA); auf dessen Verarbeitung
haben wir keinen Einfluss. Rechtsgrundlage ist
unser berechtigtes Interesse, verknüpfte Cover anzuzeigen, ohne urheberrechtlich
geschützte Bilder selbst zu vervielfältigen (Art. 6 Abs. 1 lit. f DSGVO). Wer
das nicht möchte, kann Spiele ohne Anbieter-Cover anlegen oder eigene Bilder
hochladen.</p>

<h2>8. Suchanfragen an Spiele-Anbieter (Titel-Suche und Preise)</h2>
<p>Die Titel-Suche beim Anlegen eines Spiels fragt den Katalog von
<strong>BoardGameGeek</strong> ab. Diese Anfragen stellt <strong>unser
Server</strong> — übermittelt werden nur der eingegebene Suchbegriff und die im
Dienst gewählte Sprache, nie deine IP-Adresse oder andere Daten über dich.</p>
<p>Öffnest du ein Spiel auf deiner <strong>Wunschliste</strong>, das mit einem
Anbieter verknüpft ist, rufen wir dafür den aktuellen Preis bei
<strong>Brettspielpreise.de / BoardGamePrices</strong> ab. Auch diese Anfrage
stellt unser Server; dein Browser nimmt keine
Verbindung dorthin auf. Übermittelt werden ausschließlich die
<strong>Kennung des Spiels</strong> beim jeweiligen Anbieter sowie Zielland,
Währung und die im Dienst gewählte Sprache — keine Daten über dich, auch nicht
deine IP-Adresse. Ein Empfänger personenbezogener Daten entsteht dadurch nicht.
Den zuletzt abgerufenen Preis speichern wir — je Spiel, Zielland, Währung und
Ausgabe genau einen Wert, der bei jedem erfolgreichen Abruf überschrieben wird.
Er wird nur angezeigt, wenn der Anbieter gerade nicht erreichbar ist, und dann
immer mit Angabe seines Alters; nach spätestens sieben Tagen wird er gelöscht
und nicht mehr angezeigt. Gespeichert wird dabei ausschließlich die Kennung des
Spiels und der Preis — nichts über dich, und keine Preisverläufe. Neben dem
Preis zeigen wir einen gewöhnlichen Link zur Angebotsübersicht beziehungsweise
zur Store-Seite; erst wenn <em>du</em> ihn öffnest, erreicht deine IP-Adresse den
dortigen Anbieter — genau wie bei jedem anderen Link auch. Wir verdienen an
diesen Links nichts: es gibt keine Affiliate- oder Provisionsverknüpfung
irgendeiner Art.</p>
<p>Setzt du einen <strong>Preisalarm</strong>, speichern wir für dein Konto das
beobachtete Spiel (Kennung und Titel), deinen Höchstpreis, Zielland, Währung und
Ausgabe sowie den zuletzt gesehenen Preis und wann du zuletzt benachrichtigt
wurdest. Einmal täglich fragt unser Server die Preise der beobachteten Spiele ab
— wie oben ausschließlich mit Spiel-Kennung, Zielland und Währung, ohne Angaben
über dich. Fällt ein Preis auf deinen Betrag oder darunter, legen wir eine
Nachricht in dein Postfach im Dienst; eine E-Mail senden wir dafür nicht. Der
Alarm bleibt bestehen, bis du ihn beendest oder dein Konto löschst.
Rechtsgrundlage ist die Bereitstellung des Dienstes (Art. 6 Abs. 1 lit. b
DSGVO).</p>

<h2>9. E-Mail-Versand</h2>
<p>System-E-Mails (Bestätigung der E-Mail-Adresse, Passwort-Zurücksetzen,
Benachrichtigung über eine Passwort-Änderung, Bestätigung und Benachrichtigung
bei einer Änderung der E-Mail-Adresse, Bestätigung einer Kontolöschung, Hinweis
an die Adresse, wenn sich jemand mit einer bereits registrierten Adresse erneut
registrieren will, Kontaktformular-Zustellung,
Hinweise auf Einladungen und Freundschaftsanfragen (Abschnitt 4) sowie
Eingangsbestätigungen und Entscheidungen zu
Meldungen) versenden wir über das Postfach des Betreibers bei der
<strong>Heinlein Hosting GmbH (mailbox.org), Berlin</strong> — also über
denselben deutschen Anbieter, der auch die eingehende Post entgegennimmt
(Abschnitt 10) und mit dem ein Auftragsverarbeitungsvertrag besteht.
Verarbeitet werden dabei Empfänger-Adresse, Betreff und Inhalt der jeweiligen
E-Mail (Art. 6 Abs. 1 lit. b DSGVO). Ein gesonderter Versanddienstleister ist
nicht eingeschaltet.</p>
<p>Diese E-Mails enthalten <strong>keine Zählpixel, keine Öffnungs- oder
Klickmessung und keine umgeschriebenen Links</strong>. Ob und wann du eine
System-E-Mail öffnest, erfahren wir nicht; die Links darin führen direkt zu
dieser Anwendung und nicht über einen Dritten.</p>

<h2>10. Kontaktformular, E-Mail und Post</h2>
<p>Nutzt du das <a href="/kontakt.html">Kontaktformular</a>, verarbeiten wir
deine Angaben (Nachricht sowie – jeweils freiwillig – E-Mail-Adresse, Name und
Betreff), um die Anfrage zu beantworten (Art. 6 Abs. 1 lit. b bzw. f DSGVO). Die
E-Mail-Adresse ist bei jeder Kategorie freiwillig; ohne sie können wir dir
allerdings nicht antworten. Bei einer Meldung
rechtswidriger Inhalte kommen die dafür erforderlichen Angaben hinzu:
Kategorie, gemeldete Adresse (URL), gegebenenfalls der <strong>Nutzername des
gemeldeten Kontos</strong> und deine Richtigkeitserklärung (Art. 16 Abs. 2
DSA). Der gemeldete Nutzername betrifft eine dritte Person; wir verarbeiten ihn
ausschließlich, um die Meldung prüfen und bearbeiten zu können. Die Nachricht wird
uns per E-Mail über mailbox.org zugestellt und im Postfach des Betreibers gespeichert,
solange es für die Bearbeitung erforderlich ist. Dasselbe gilt für direkte
E-Mails an die oben genannte Adresse. Über das Formular eingereichte
Nachrichten und Meldungen speichern wir zusätzlich in unserer Datenbank
(Abschnitt 3), damit Eingang und Bearbeitung von Meldungen nachweisbar bleiben
— es gelten dieselben Fristen wie für das Postfach. Meldungen rechtswidriger
Inhalte (Abschnitt 13) und unsere Antworten darauf bewahren wir zum Nachweis
drei Jahre ab Ende des Jahres der Entscheidung auf. Das Betreiber-Postfach liegt bei
<strong>Heinlein Hosting GmbH (mailbox.org), Berlin</strong> — einem deutschen
Anbieter, mit dem ein Auftragsverarbeitungsvertrag besteht und dessen
Verarbeitung vertraglich ausschließlich in der EU / im EWR erfolgt.</p>
<p>Postalisch erreichst du uns über die im <a href="/impressum">Impressum</a>
genannte ladungsfähige Anschrift. Sie wird von unserem Anschriften-Dienstleister
<strong>ZERODOX (Christian Jahnke), Koblenz</strong> bereitgestellt, der dort
eingehende Post — insbesondere behördliche, gerichtliche und anwaltliche
Schreiben — entgegennimmt, öffnet und für uns digitalisiert. Die in einem
Schreiben enthaltenen Daten (Absender, Inhalt) verarbeitet er dabei als
<strong>eigenständiger Verantwortlicher</strong> nach seiner eigenen
Datenschutzerklärung
(<a href="https://zerodox.de/datenschutz">zerodox.de/datenschutz</a>), nicht
als unser Auftragsverarbeiter. Rechtsgrundlage der Nutzung ist unser
berechtigtes Interesse an einer zustellfähigen Anschrift unter Schutz der
Privatadresse (Art. 6 Abs. 1 lit. f DSGVO). Digitalisierte Schreiben bewahren
wir auf, solange die Bearbeitung es erfordert. Gewöhnliche private Briefpost
nimmt die Anschrift nicht an; sie geht an den Absender zurück — nutze dafür
bitte E-Mail oder das Kontaktformular.</p>

<h2>11. Feedback in der App</h2>
<p>Über den Feedback-Knopf in der App gelangst du zum
<a href="/kontakt.html">Kontaktformular</a> mit vorausgewählter Kategorie
„Feedback“. Gespeichert werden die Nachricht, der App-Bereich, aus dem du sie
gesendet hast, und die Sprache; eine E-Mail-Adresse nur, wenn du sie einträgst,
damit wir dir antworten können. Da das Formular ohne Anmeldung erreichbar ist,
wird deinem Feedback keine Konto- oder Mandanten-Kennung zugeordnet.
Rechtsgrundlage ist unser berechtigtes Interesse, den Dienst zu verbessern
(Art. 6 Abs. 1 lit. f DSGVO). Feedback wird gelöscht, sobald es nicht mehr
benötigt wird.</p>

<h2>12. Unterstützungs-Link (Spenden)</h2>
<p>Sofern ein Unterstützungs-Knopf (Herz-Symbol) angezeigt wird, führt er auf
unsere Spendenseite bei <strong>Ko-fi</strong> (Ko-fi Labs Ltd., London,
Vereinigtes Königreich). Beim bloßen Nutzen der App werden keine Daten an
Ko-fi übertragen — es sind keine Ko-fi-Inhalte eingebettet; erst wenn du den
Link selbst öffnest, verarbeiten Ko-fi und der von dir gewählte
Zahlungsdienstleister (<strong>Stripe</strong> Payments Europe Ltd., Irland,
oder <strong>PayPal</strong> (Europe) S.à r.l. et Cie, S.C.A., Luxemburg)
deine Daten als <strong>eigenständige Verantwortliche</strong> nach ihren
eigenen Datenschutzerklärungen (für das Vereinigte Königreich besteht ein
Angemessenheitsbeschluss der EU-Kommission). Zahlungsdaten erreichen uns nie.
Wenn du spendest, sehen wir in unserem Ko-fi-Konto die Angaben, die du dort
machst (Name bzw. Anzeigename, optional Nachricht und E-Mail-Adresse), und
nutzen sie ausschließlich, um Spenden nachzuvollziehen und uns ggf. zu
bedanken (Art. 6 Abs. 1 lit. f DSGVO). Spenden sind freiwillig und schalten
keine Funktionen frei.</p>

<h2>13. Moderation und Missbrauchsbekämpfung</h2>
<p>Zur Bearbeitung von Meldungen (Notice-and-Action), zur Durchsetzung
rechtlicher Pflichten und zur Missbrauchsbekämpfung kann der Betreiber
gemeldete Inhalte einsehen, entfernen, rechtswidrige Nutzernamen durch eine
neutrale Bezeichnung ersetzen, Konten sperren oder auf Verlangen
löschen. Diese Maßnahmen werden in einem <strong>Aktionsprotokoll</strong>
festgehalten (Zeitpunkt, Maßnahme, betroffenes Konto, bei Text-Entfernungen und
ersetzten Nutzernamen der vorherige Text als Nachweis). Rechtsgrundlagen sind rechtliche Verpflichtungen
(Art. 6 Abs. 1 lit. c DSGVO) und unser berechtigtes Interesse an einem
missbrauchsfreien Dienst (lit. f). Protokoll-Einträge, die personenbezogene
Daten enthalten (z. B. E-Mail-Adressen oder entfernte Texte), werden
<strong>drei Jahre</strong> nach Ende des Jahres, in dem die Maßnahme erfolgte,
gelöscht oder anonymisiert (angelehnt an die regelmäßige Verjährungsfrist,
§§ 195, 199 BGB). Der Nachweis einer Kontolöschung wird ohne E-Mail-Adresse
geführt und bleibt zur Dokumentation der Löschpflicht bestehen
(Art. 17 Abs. 3 lit. b und e DSGVO).</p>

<h2>14. Cookies und lokale Speicherung (§ 25 TDDDG)</h2>
<p>Der Dienst verwendet nur unbedingt erforderliche Speicherung auf deinem
Gerät (§ 25 Abs. 2 Nr. 2 TDDDG), daher ist keine Einwilligung (Cookie-Banner)
erforderlich. Im Einzelnen:</p>
<ul>
  <li><strong>Anmelde-Cookies</strong>: ein Cookie („sa“, httpOnly,
  15 Minuten), damit hochgeladene Cover- und Profilbilder nur für angemeldete
  Nutzer abrufbar sind; selbst gehostete Instanzen mit Gruppen-Passwort verwenden
  stattdessen ein Sitzungs-Cookie („sid“, 30 Tage) — diese Instanz nutzt seit
  Öffnung der Registrierung kein Gruppen-Passwort mehr. Sind beide Verfahren
  zugleich aktiv (Konten hinter dem Gruppen-Passwort), werden beide Cookies
  gesetzt.</li>
  <li><strong>Verbindungs-Cookies</strong>: verbindest du eine KI-App mit deinem
  Konto (Abschnitt 5), merken sich kurzlebige Cookies („_interaction“ und
  „_interaction_resume“ samt Prüfsumme, httpOnly, höchstens 1 Stunde), dass die Anfrage in
  diesem Browser gestartet wurde.</li>
  <li><strong>Admin-Cookie</strong>: auf dem Gerät des Betreibers setzt die
  Moderations-Oberfläche nach Anmeldung ein eigenes Cookie („aid“, httpOnly,
  12 Stunden).</li>
  <li><strong>localStorage</strong>: deine Spracheinstellung, deine
  Anmelde-Token (damit du angemeldet bleibst) sowie ein lokaler
  Zwischenspeicher deiner Rundendaten für schnellere Anzeigen — er wird beim
  Ab- und Anmelden geleert. Hast du die Demo gestartet, kommt eine Kennung
  hinzu, mit der du dieselbe Demo später fortsetzen kannst; sie wird beim
  Beenden der Demo gelöscht. Hast du über einen <strong>Abstimmungs-Link</strong>
  abgestimmt (Abschnitt 5), merkt sich dein Gerät zusätzlich, welchen Namen du
  dort ausgewählt hast — damit du deine Stimme bis zum Ende der Abstimmung ändern
  kannst, ohne erneut gefragt zu werden. Hast du den einmaligen Hinweis „App
  installieren“ weggeklickt, wird auch das vermerkt, damit er nicht erneut
  erscheint. Ebenso wird vermerkt, wenn dir am Ende einer Abstimmung per Link
  einmalig angezeigt wurde, um welchen Dienst es sich handelt — damit dieser
  Hinweis auf diesem Gerät kein zweites Mal erscheint. Wählst du
  <strong>ohne Anmeldung</strong> ein <strong>Design</strong> der Oberfläche,
  wird es auf dem Gerät vermerkt; angemeldet gehört diese Einstellung zum Konto
  und wird nicht auf dem Gerät abgelegt.</li>
  <li><strong>Push-Abonnement</strong>: schaltest du Benachrichtigungen ein
  (Abschnitt 5), legt dein Browser auf deinen ausdrücklichen Wunsch ein
  Push-Abonnement an; es wird beim Ausschalten und beim Abmelden entfernt.</li>
  <li><strong>sessionStorage</strong>: ein kurzlebiger technischer Marker, der
  bei abgelaufener Anmeldung eine Weiterleitungsschleife verhindert; er gilt
  nur für den offenen Browser-Tab und wird beim Schließen automatisch
  entfernt.</li>
  <li><strong>Offline-Cache</strong>: die App ist als PWA installierbar; der
  Browser legt dafür die App-Dateien (Code, Schriften, Icons — nie deine Runden-
  oder Bilddaten) im Cache ab.</li>
</ul>
<p>Analyse-, Tracking- oder Werbe-Speicherung findet nicht statt.</p>

<h2>15. Übergabe einer Partie an BG Stats</h2>
<p>Wenn du es in deinem Konto aktivierst, zeigen wir auf der Ergebnisseite einer
beendeten Session einen Link zu <strong>BG Stats</strong>
(bgstatsapp.com) an — einer App, in der viele Gruppen ihre gespielten Partien
führen. Die Funktion ist <strong>standardmäßig ausgeschaltet</strong>; ohne diese
Einstellung erscheint der Link nicht.</p>
<p>Der Link enthält die Daten der Partie: das gespielte Spiel, Datum und Uhrzeit
des Abschlusses, eine Kennung der Session sowie die <strong>Namen aller
Teilnehmenden</strong> (auch der Gäste), die Angabe, wer gewonnen hat, und — nur wenn
ihr für die Session Punkte eingetragen habt — die Punktzahl jeder Person bzw.
ihres Teams. Bewertungen werden nicht übergeben. Von uns aus wird dabei nichts
gesendet: Es sind keine BG-Stats-Inhalte eingebettet, und die Übermittlung
findet erst statt, wenn du den Link selbst antippst — dann direkt von deinem
Gerät aus. Der Anbieter von BG Stats verarbeitet diese Daten als
<strong>eigenständiger Verantwortlicher</strong> nach seiner eigenen
Datenschutzerklärung; hat er dort eine Verbindung zu deinem
BoardGameGeek-Konto eingerichtet, kann er die Partie zusätzlich dorthin
übertragen. Rechtsgrundlage für das Bereitstellen des Links ist unser
berechtigtes Interesse, den Dienst mit anderen Werkzeugen zusammenarbeiten zu
lassen (Art. 6 Abs. 1 lit. f DSGVO). Da du dabei auch Namen anderer Personen
weitergibst, entscheide bitte bewusst, ob das für deine Runde in Ordnung ist.</p>

<h2>16. Weitergabe von Daten</h2>
<p>Eine Weitergabe personenbezogener Daten erfolgt nur an die in dieser
Erklärung genannten Empfänger (Railway, Cloudflare, Heinlein Hosting,
ZERODOX — jeweils
in dem beschriebenen Umfang) und im Fall der Anbieter-Cover direkt durch deinen
Browser (Abschnitt 7). Hast du Push-Benachrichtigungen eingeschaltet, stellt
der Push-Dienst deines Browsers sie zu (Abschnitt 5). Ko-fi, Stripe und PayPal erreichen Daten nur, wenn du
den Spenden-Link selbst öffnest (Abschnitt 12), BG Stats nur, wenn du eine
Partie selbst dorthin übergibst (Abschnitt 15), und der Anbieter einer KI-App nur,
wenn du sie selbst mit deinem Konto verbindest (Abschnitt 5). Die Katalog- und Preis-Anbieter
aus Abschnitt 8 erhalten überhaupt keine Daten über dich — dorthin gehen nur
dein Suchbegriff beziehungsweise die Kennung eines Spiels. Innerhalb des Dienstes werden
Inhalte anderen Konten nur wie in Abschnitt 5 beschrieben zugänglich (geteilte
Runden und ihr Chat, der Freundeskreis-Feed, Direktnachrichten an die
Empfänger*in, dein Profil und von dir geteilte
Abstimmungslinks) – teils nur den von dir ausdrücklich bestätigten Konten, teils,
wie dort jeweils beschrieben, allen angemeldeten Konten oder den Empfängern eines
von dir geteilten Links. Ein Verkauf oder eine werbliche Nutzung der Daten findet
nicht statt.</p>

<h2>17. Deine Rechte</h2>
<p>Du hast nach der DSGVO das Recht auf <strong>Auskunft</strong> (Art. 15),
<strong>Berichtigung</strong> (Art. 16), <strong>Löschung</strong> (Art. 17),
<strong>Einschränkung der Verarbeitung</strong> (Art. 18) und
<strong>Datenübertragbarkeit</strong> (Art. 20). Wende dich dazu formlos an die
oben genannte E-Mail-Adresse oder das <a href="/kontakt.html">Kontaktformular</a>.</p>
<p class="highlight"><strong>Widerspruchsrecht (Art. 21 DSGVO):</strong> Du
hast das Recht, aus Gründen, die sich aus deiner besonderen Situation ergeben,
jederzeit gegen Verarbeitungen zu widersprechen, die auf Art. 6 Abs. 1 lit. f
DSGVO (berechtigtes Interesse) beruhen.</p>
<p>Außerdem kannst du dich bei einer <strong>Datenschutz-Aufsichtsbehörde
beschweren</strong> (Art. 77 DSGVO), etwa bei der Behörde deines Wohnorts
(eine Übersicht führt der Bundesbeauftragte für den Datenschutz und die
Informationsfreiheit). Die Bereitstellung deiner Daten ist weder gesetzlich
noch vertraglich vorgeschrieben; ohne E-Mail-Adresse kann allerdings kein Konto
angelegt werden. Eine <strong>automatisierte Entscheidungsfindung
einschließlich Profiling</strong> (Art. 22 DSGVO) findet nicht statt.</p>

<h2>18. Änderungen</h2>
<p>Wir passen diese Erklärung an, wenn sich der Dienst oder die Rechtslage
ändert; es gilt die jeweils hier veröffentlichte Fassung.</p>`;

  const en = `
<h1>Privacy policy</h1>
<p class="lang-note">Courtesy translation — the German version above is
authoritative.</p>

<h2>1. Controller</h2>
<p>${nameAddr}<br>
E-mail: <a href="mailto:${mail}">${mail}</a></p>
<p>Mail sent to this address is received by a receiving-service provider and
forwarded to the controller. No data protection officer is designated (not
legally required).</p>

<h2>2. The short version</h2>
<ul>
  <li>Spielwirbel uses <strong>no tracking, no analytics and no ads</strong>.</li>
  <li>Only strictly necessary cookies and local storage are used (login,
  language, a local data cache) — hence no cookie banner (§ 25(2) TDDDG).</li>
  <li>Fonts and scripts are <strong>self-hosted</strong>; a normal visit loads
  nothing from third parties. The one exception are game covers you link from
  external providers (section 7).</li>
  <li>All traffic is encrypted (TLS/HTTPS); the application and database run in
  an <strong>EU data centre</strong>, uploaded images are stored with
  Cloudflare (section 6).</li>
</ul>

<h2>3. Hosting, server logs and database</h2>
<p>The application runs at <strong>Railway Corp.</strong> (USA) in an EU data
region, which also hosts the PostgreSQL database and the application logs. A
data-processing agreement (Art. 28 GDPR) including EU standard contractual
clauses (Art. 46(2)(c) GDPR) is in place.</p>
<p>Each request is technically logged with <strong>IP address, HTTP method,
path, status code and duration</strong> — request contents (form data, search
terms, cookies) are deliberately <strong>not</strong> logged. In addition we
log <strong>pseudonymous usage events</strong> — the kind of action (e.g.
"round created") together with the account/tenant identifier, never content —
to understand how the service is used in broad strokes. On severe errors a
notification (time, path, error message — no content, no IP address) may, if
configured, be sent to a messaging service used by the operator. Purpose:
secure, stable operation (debugging, abuse and attack detection, rate
limiting); legal basis: legitimate interest (Art. 6(1)(f) GDPR). Logs are
subject to the hosting platform's automatic retention limit (currently 30
days) and are not combined with other data.</p>
<p>When something goes wrong in your <strong>browser</strong>, the application
sends a brief technical <strong>fault report</strong> to the server — otherwise
a fault that only occurs on certain devices or in certain browsers would stay
entirely invisible to the operator. Only a fixed set of technical fields is
transmitted: <strong>the kind of fault</strong> from a fixed list, <strong>the
browser's error message</strong> (truncated to 200 characters), <strong>the name
and line of the script file concerned</strong>, <strong>the kind of screen in
anonymised form</strong> (e.g. "/round/:rid/chronik" — identifiers of rounds,
games, members and voting links are replaced and never transmitted at all), and
<strong>your selected language</strong>. The server adds <strong>the browser
engine and its major version</strong> (e.g. "WebKit/605") — never the full
browser identification. <strong>Not</strong> transmitted: the full stack trace,
page contents, form input, or any round, session, member or account data. The
reports are held in the process's <strong>memory</strong> (a limited number of
the most recent entries, cleared on restart) and additionally form part of the
application logs described above, to which the same platform retention limit
applies. Purpose: stable operation (debugging); legal basis: legitimate interest
in a working service (Art. 6(1)(f) GDPR). No additional storage on your device
is used for this.</p>

<h2>4. Account and registration</h2>
<p>When you create an account we process your <strong>e-mail address</strong>, a
<strong>username</strong> of your choosing and a <strong>password</strong>,
stored exclusively as a modern hash (Argon2id) — never in plain text.
Short-lived tokens for e-mail verification, password reset and confirming an
address change you have asked for are stored hashed and sent to you by e-mail.
If you change your address, we store the new one until it is confirmed — at most
24 hours — and then notify the previous address about the change. Legal basis: performance of the user relationship
(Art. 6(1)(b) GDPR). Account data is kept until the account is deleted. An
account whose e-mail address is still unconfirmed <strong>7 days</strong> after
sign-up is deleted automatically with all of its data; the address and the
username become free again. You can
<strong>delete your account yourself at any time in your account settings</strong>
("Delete account") — you confirm your username and password, and we show you
beforehand exactly what will be deleted. It takes effect immediately and removes
all of the account's data including all rounds and uploaded images; it cannot be
restored afterwards. Alternatively you can still request deletion informally via
the contact channels above. In either case only a minimal record of the deletion
itself, without your e-mail address, is retained (section 13).</p>
<p>You may optionally give your account a <strong>profile picture</strong>. It
is optional — without one the service keeps showing a coloured tile with your
initials, and you can remove an uploaded picture at any time in the account area.
A profile picture is often a picture of a person and therefore its own category
of personal data, so upload only pictures you hold the rights to, and no pictures
of other people without their consent (section 5 of the Terms of Use). It is
visible to logged-in accounts wherever your account already appears: on your
profile page, in your friends list and its updates, and on a seat in a round you
have linked to your account. Every uploaded picture is re-encoded server-side
into one uniform square format, and <strong>the image file's metadata is
stripped</strong> in the process — in particular the <strong>GPS
coordinates</strong> and capture time that phone photos normally carry. Those
details are therefore never stored in the first place. Legal basis: performance
of the user relationship (Art. 6(1)(b) GDPR).</p>
<p>The <strong>username</strong> identifies your account within the service. It
exists so that your account can be addressed, and named in a report,
<em>without</em> disclosing your e-mail address. It is unique across the
service, stored with the capitalisation you chose, and currently cannot be
changed by you after registration. You pick it freely — if being unidentifiable
matters to you, choose one that does not point back to you; we never ask for
your real name. If a username is itself unlawful (an insult, an impersonation),
we replace it with a neutral one and keep the previous name as evidence in the
action log (section 13).</p>
<p>You may optionally set up one or more <strong>passkeys</strong> for your
account and sign in with them instead of your password. For each passkey we
store a <strong>credential ID</strong>, a <strong>public key</strong>, a
counter, the transports your device reports, a <strong>label</strong> you choose
and the times it was created and last used.
<strong>No biometric data ever reaches our server</strong>: your fingerprint or
face never leaves your device, and the private key stays in your device's or
password manager's keystore. The public key serves only to verify your sign-in;
it cannot unlock anything. Passkeys are an <em>additional</em> way to sign in —
your password remains in place. You can rename or remove any passkey at any time
in your account settings, after which it is deleted. Legal basis: performance of
the user relationship (Art. 6(1)(b) GDPR).</p>
<p>You may optionally store your <strong>BoardGameGeek username</strong> in your
account. It is voluntary, stored exactly as you enter it, and serves a single
purpose: fetching your lists from BoardGameGeek on your request — the game
collection you have marked as owned there, so that you can import it into a
shelf, or your wishlist there, so that you can import it into a round's
wishlist, or the plays you logged there, so that you can import them into a
round as played sessions. We perform that fetch
server-side — your browser makes no connection to BoardGameGeek — and we
transmit nothing but that username. You can remove the link at any time in your
account settings, which deletes the name. Legal basis: performance of the user
relationship (Art. 6(1)(b) GDPR).</p>
<p>You can <strong>import plays</strong> — from your BoardGameGeek plays (see
above) or from an export file of the BG Stats app. The BG Stats file is
<strong>read only in your browser and never uploaded</strong>. Either way we
store only the plays you select, as sessions of the round; the people in them
are added by you as members or guests, or matched to existing ones — just as
with a session entered by hand. We do not store co-players' BoardGameGeek
usernames. Legal basis: performance of the user relationship (Art. 6(1)(b)
GDPR).</p>
<p>When someone <strong>invites you to a round</strong> or sends you a
<strong>friend request</strong>, we notify you by <strong>e-mail to your
account's address</strong> in addition to the in-app inbox. These messages only
ever concern requests that need a decision from you — there is no advertising, no
newsletter, and we do not write to you about your friends' activity. We send at
most one such message per recipient per hour; if several requests arrive within
that time we combine them into a single message that names only how many there
are. You can switch both kinds off individually in your account settings, and
every one of these e-mails links there. Legal basis: performance of the user
relationship (Art. 6(1)(b) GDPR). No additional recipient is involved — delivery
uses the same provider as the confirmation and password e-mails (section 9).</p>

<p>The service offers a <strong>demo without registration</strong>. Starting it
automatically creates a <strong>throwaway account</strong> with sample content.
That account has <strong>no e-mail address and no password</strong>: the demo
asks you for no personal data and cannot identify you. We store only a randomly
generated account name and whatever you enter yourself during the demo. The
account is <strong>deleted automatically and in full after at most 24
hours</strong>, together with every round created in it and any uploaded images;
it cannot be restored. You can also delete it yourself at any time via "End demo"
in the account menu. If you register afterwards, you get a new, empty account —
demo content is not carried over. Legal basis: performance of pre-contractual
steps taken at your request (Art. 6(1)(b) GDPR).</p>

<p>So that no single visitor can occupy an unlimited number of demo accounts at
once and thereby block the demo for everyone else, a demo account additionally
stores a <strong>cryptographic hash of your IP address</strong> (HMAC-SHA-256
with a secret key). The IP address itself is <strong>not</strong> stored, and the
hash serves only to limit how many demos one connection may hold at the same
time — it is not used to recognise you, to build a profile, or to link several
visits. It is deleted together with the demo account, i.e. after at most 24
hours. Legal basis: our legitimate interest in operating the service free of
abuse (Art. 6(1)(f) GDPR).</p>

<p>To let you resume a running demo, your browser additionally stores an
identifier in your device's local storage (<em>localStorage</em>) — strictly
necessary for the function you requested and therefore permitted without consent
(§ 25(2) no. 2 TDDDG); see section 14 for details.</p>

<p>If you play the <strong>weekly quiz</strong>, we store for your account which
answer you gave to which of the week's questions, whether it was right, and your
score. Your score for the current week is visible <strong>only to you and the
people in your friends list</strong> (confirmed friendships) on the leaderboard,
together with your account name — if you have hidden your numbers from friends,
only you see your score. The quiz cannot be played with a demo account. Once you have
played, we put a message into your in-app inbox whenever a new quiz round opens —
we send no e-mail for it. The questions themselves are built from public
BoardGameGeek game data and contain nothing about you. From all of a week's
answers we form <strong>anonymous totals</strong> — how many got each question
right and how often each choice was picked — and publish only
<strong>percentages</strong> of them at <code>/quiz/archiv</code>, with no names
and no player count; those totals are kept with the quiz round for one year. Your answers themselves are deleted automatically
<strong>after eight weeks</strong>, at the latest together with your account. Legal basis: providing the function you use (Art. 6(1)(b)
GDPR).</p>

<h2>5. Round and game data</h2>
<p>The service exists to manage game rounds, so we store what is entered:
<strong>round names, game titles, the names of any expansions recorded for a
game, member names, guest names, which member owns which game, who a game is
lent to and since when (a member or a freely typed name), any purchase price entered for a game, a one-sentence description the round may write for a game, ratings/votes,
any points entered for a session, tags, an activity feed, uploaded cover images and photos of a played session</strong>. Member, guest and borrower names
are free-form — if you enter real names of other people, make sure they are fine
with it. A <strong>guest</strong> is someone entered for a single session only:
the name stays part of that session's record permanently, but the person does not
become a member of the round.
We store the same content when you <strong>import a round from a data
export</strong> (from this or another account, or another Spielwirbel
instance): the file is unpacked in your browser only, and the round is stored as
a new round of your account — without links to accounts and without uploaded
images.
Legal basis: providing the service (Art. 6(1)(b) GDPR). This data is, as a rule,
visible only within your own account (tenant) and is kept until you delete it or
the account. <strong>If you share a round</strong> by inviting another account
(see next paragraph), the invited account can see and edit the contents of that
one round.</p>
<p>When you invite another account to a round, we store the
<strong>invitation</strong> (the inviting and invited account, the round
concerned and the intended member seat) and — once accepted — the
<strong>access grant</strong> for that round. Accounts are addressed only by
their public username; no e-mail address is disclosed. The invitation appears in
the invited account's in-app inbox. Instead of inviting a particular account,
you can also create an <strong>invite link</strong> and pass it on yourself. For
that we store only a random, unguessable identifier together with the round, the
intended seat and the time it was created — nothing about whom you send the link
to. Whoever opens it must be signed in and confirm joining; only then is the
same access grant created as for an accepted invitation. The link is valid for
at most 7 days, you can revoke it or replace it with a new one at any time, and
a link for a particular seat works only once. A round is thereby made accessible
only to the accounts you explicitly invite or that join through a link you
shared — there is no dissemination to the public. Legal basis: providing the
service (Art. 6(1)(b) GDPR).</p>
<p>Every round has a <strong>chat</strong>. When you write a message there, we
store its <strong>text</strong>, your account as its author, the time, and the
time of any edit; we also remember, per account and round, <strong>up to which
message you have read</strong>, so that unread messages can be marked. When
someone else writes a message, we also put an entry into your in-app inbox – with
the round's name and the number of unread messages, never their text; we send no
e-mail for it, and you can switch it off in your account. The messages can be
read only by the accounts with access to that one round (its
owner and invited accounts), who see your username and profile picture with
them. Whoever loses access no longer sees the chat. There is no dissemination to
the public. You can edit and delete your own messages; the round's owner and
co-owners can delete messages in it. Messages are kept as long as the round
exists and are deleted with it; if you delete your account, <strong>all your
messages in every round</strong> are deleted. A <strong>comment on a single
session</strong> is such a message too: we also store which session it belongs
to, it appears in the round's chat as well, and it is also deleted with its
session. We write the text of a message
into no log. Legal basis: providing the service (Art. 6(1)(b) GDPR).</p>
<p>With accounts you are <strong>friends</strong> with, you can exchange
<strong>direct messages</strong>. We store the <strong>text</strong>, your
account as its author, the account it is sent to, the time, and the time of any
edit; we also remember, per conversation, <strong>up to which message you have
read</strong>. For a new message we put an entry into the recipient's in-app
inbox – with your username and the number of unread messages, never their text;
we send no e-mail for it. A conversation can be read <strong>only by the two of
you</strong>. When the friendship ends, neither side can write anything new; the
earlier messages stay readable for both of you, and each side can still delete
its own. If one of you deletes their account, we delete <strong>the whole
conversation</strong>, including the other side's messages. If a message is
reported, the operator can read and remove it. We write the text of a message
into no log. Legal basis: providing the service (Art. 6(1)(b) GDPR).</p>
<p>If you wish, we notify you on a device about new messages in chats, session
comments and direct messages (<strong>push notifications</strong>). The feature
is <strong>off until you turn it on in your account for that device</strong>;
only then does your browser ask for permission. For this we store, per device,
the <strong>delivery address</strong> your browser creates and its keys, the
device's language and the time, and also which chats you have
<strong>muted</strong>. A notification contains only the round's name or the
username and the words "New message", <strong>never the message text</strong>.
It is delivered through <strong>your browser's push service</strong> — Google
(Chrome, Android), Apple (Safari, iPhone, iPad), Mozilla (Firefox) or Microsoft
(Edge), depending on the browser; your browser decides which, not us. The
content is encrypted for that service; it learns the delivery address, the time
and that a notification is going to your device, and may process this outside
the EU, in particular in the USA. The delivery address is deleted when you turn
notifications off, sign out on the device, the push service reports it as no
longer valid, or you delete your account. Legal basis: providing the feature
you asked for (Art. 6(1)(b) GDPR).</p>
<p>You can <strong>connect</strong> an <strong>AI app</strong> you use yourself to
your account (an AI assistant on your device or on the web, for example). This
happens only if you start the connection in the app and <strong>explicitly allow
it</strong> here. If you allow reading, the app can retrieve the content of the
rounds your account has access to, including games, sessions, ratings and the
<strong>names of members and guests</strong>; if you also allow changes, it can add
and edit content on your behalf. The retrieved data goes to the <strong>provider of
the app</strong>. You choose who that is; they process it as an independent
controller under their own privacy policy, possibly outside the EU as well. We use
no AI ourselves for this and have no agreement with the provider. Since you also
pass on other people's names, please decide deliberately whether that is
appropriate for your round. For each connection we store the name of the app, what
you allowed, when it was connected and last used, and the access keys (only as a
check value). You can end the connection at any time in your account under
"Connected apps"; it also ends when you change or reset your password, when the app
has not used it for 30 days, or when you delete your account. We cannot retrieve
what the provider has already fetched. Legal basis: providing the feature you asked
for (Art. 6(1)(b) GDPR).</p>
<p>When a round is <strong>voting across several devices</strong>, a
<strong>voting link</strong> can be created and passed on by you (in a group
chat, say) so that people <strong>without an account</strong> can vote from their
own device. All that is stored for this is a random, unguessable identifier and
which single session it belongs to. Whoever holds the link sees only the
<strong>round name</strong>, the <strong>drawn games</strong> (with the sentence the round has
written about a game, if any) and the
<strong>names of that session's participants</strong> (each with whether that
person has already voted), and can cast one vote —
<strong>no ratings anyone has already given</strong>, no result, and no other
round, member or account data. You decide who receives the link: we never
publish, link to or expose it to search engines. It stops working and is deleted
when voting ends — and likewise if the session or the round is cancelled or
deleted — but in any case <strong>after 30 days at the latest</strong>: a vote
nobody ever ends must not leave the link valid indefinitely. Legal basis:
providing the service (Art. 6(1)(b) GDPR).</p>
<p>Accounts can also <strong>become friends</strong> (Freundeskreis). You send a
request to a public username; we store the <strong>friendship</strong> (the
requesting and addressed account, and its status). Once accepted, friends see
short activity notes about each other in their <strong>Freundeskreis feed</strong>
— only the <strong>game title</strong> (and its cover image, if any) when you add
a game to a shelf or finish a session, and reaching a new tier of an
<strong>account badge</strong> (only its name and tier, e.g. “Sessions 100”; not
while you have switched your play record off for friends — switching it off also
hides badge notes already shown). <strong>No</strong> member names, ratings,
votes or round names are disclosed, and only events created after the friendship
was accepted are shown. A friendship grants <strong>no</strong> access to any
round. Ending a friendship is unilateral and takes effect immediately in both
directions. This visibility is limited to your explicitly confirmed friends —
there is no dissemination to the public. Individual feed notes are deleted
automatically <strong>after 12 months</strong>; the friendship itself is kept
until it is ended or the account is deleted. Legal basis: providing the service
(Art. 6(1)(b) GDPR).</p>
<p>Every account has a <strong>profile</strong> within the service, reachable
under its username. Signed-in accounts see the <strong>username</strong> there,
your <strong>profile picture</strong> — or, if you have not uploaded one, a
colour symbol derived from the username automatically — the <strong>month of
registration</strong> ("Member since"), and the state of any friend request
between you. That account's Freundeskreis feed is shown there only if you are
friends, under the same restrictions as the previous paragraph.</p>
<p>The profile additionally shows an <strong>aggregated play record</strong>
across every round in which your account holds a member seat — your own rounds
and rounds shared with you alike. It consists solely of figures and game titles:
the number of sessions played, the number of wins, the win rate,
the average of the ratings you have given, the number of rounds and of games
played, and the <strong>titles</strong> of your highest-rated and your strongest
game, and — where points are recorded in your rounds — the <strong>title</strong>
and your best score for each game, with the number of group records you hold and
personal bests you have beaten (no dates), plus five <strong>account badges</strong> derived from those figures and your
month of registration (Sessions, Wins, Rounds, Years, Games), which are not stored but
recomputed on every view. <strong>Round names, other members, individual sessions and individual
ratings are never transmitted.</strong> This record is visible only to you and to
accounts you are friends with; it can be switched off for friends in your account
settings ("Show my record to friends", default: on). Accounts you are not friends
with, and pending friend requests, never see it. Your e-mail address is
<strong>not</strong> shown on the profile.
A profile picture is optional; you can change or remove it at any
time in your account settings. The profile requires a sign-in; it is not accessible to
signed-out visitors or to search engines. Legal basis: providing the service
(Art. 6(1)(b) GDPR).</p>
<p>We publish <strong>instance-wide totals</strong> on the public landing page
and at <code>/entdecken</code>: the number of rounds, of players (member seats
across all rounds), of games on shelves and of sessions played, plus a few games
that sit on especially many shelves, were played especially often, or are rated
especially well, and the game designers, categories and mechanics whose games
are rated best on average — named as BoardGameGeek publicly credits them for
those games. These are
<strong>aggregates across all rounds</strong> and permit no conclusion about any
person, account, round or individual rating. <strong>Game titles you typed are
never published</strong> — only the name the provider (BoardGameGeek) holds for a
linked game is shown, and games with no provider link do not appear in these
rankings at all. Rounds belonging to trial (demo) accounts are excluded. Each
figure additionally appears only above a minimum, below which it is not
published at all. Legal basis: our legitimate interest in describing the service
transparently (Art. 6(1)(f) GDPR).</p>
<p>For games linked to BoardGameGeek, the operator additionally sees an
<strong>internal tally of the per-round setting</strong> „Lower score wins":
per game only how many rounds have recorded points for it and how many of them
set lowest-wins — no round, no account and no person. This tally is used only
to fix that setting correctly once for all rounds; it is not published.
Rounds belonging to trial (demo) accounts are excluded. Legal basis: our
legitimate interest in correct records and results for every round (Art. 6(1)(f)
GDPR).</p>
<p>For such games the operator likewise sees the <strong>names of the scoring
categories</strong> rounds have created (such as "Birds · Eggs · Bonus"), with
how many rounds use each set — no round, no account, no person and no points.
The operator can fix one set, with its spelling corrected if needed, as a shared
base for all rounds; only those category names are then stored for the game.
Category names are text members type themselves, so please don't put personal
details in them. Rounds belonging to trial (demo) accounts are excluded. Legal
basis as above (Art. 6(1)(f) GDPR).</p>
<p><strong>Spielwirbel records</strong>: for every game linked to
BoardGameGeek we regularly work out the best personally recorded score across
<strong>all</strong> rounds on the service. Only that <strong>value</strong> is
shown — to every account on the game page, on a session's result and on the
profile. It is not shown publicly (under "Discover"). Who holds the record is <strong>never</strong> shown to anyone
else: no round, no name and no date. Only the profile of the person holding it
shows a medal and a "Spielwirbel record" badge there — visible to everyone who
may see that profile (you and confirmed friends, unless you have hidden your
figures). The operator reviews unusual scores before or after they count,
seeing only the points, the number of players and the session's date — no
round, account or person — and can exclude a value from the Spielwirbel record.
Your round's own points and records are not affected. Team, guest and automa
scores, and rounds belonging to trial (demo) accounts, are excluded. The
calculation stores no account or tenant identifier; a deleted session drops out
on the next calculation. Legal basis: providing this feature of the service
(Art. 6(1)(b) GDPR) and, for reviewing unusual scores, our legitimate interest
in credible records (Art. 6(1)(f) GDPR).</p>

<h2>6. Uploaded images</h2>
<p>Images you upload — game <strong>cover images</strong>,
<strong>photos of a played session</strong> and an account's
optional <strong>profile picture</strong> (section 4) — are stored in
S3-compatible object storage at
<strong>Cloudflare, Inc.</strong> (USA) and served exclusively through our
server (no public bucket access). Legal basis: providing the service
(Art. 6(1)(b) GDPR). A data-processing agreement is in place; Cloudflare is
certified under the <strong>EU-US Data Privacy Framework</strong> (Art. 45
GDPR), with standard contractual clauses as a fallback.</p>
<p>Each played session can hold <strong>one photo</strong> (the table, say, or
the board at the end). Such a photo may show people, and is then a picture of
them; upload it only with the consent of everyone in it. It is <strong>visible
only within the round</strong> — to the account that owns the round and to the
accounts it is shared with — and never appears in the friend circle, on public
pages or through a shared voting link. Before we store a photo we re-encode it
server-side into a new image, which removes all embedded metadata, in
particular <strong>location data (GPS)</strong> and camera details. Legal basis:
providing the service (Art. 6(1)(b) GDPR); for people shown who have no account
themselves, our and the round's legitimate interest in recording its evenings
together (Art. 6(1)(f) GDPR) — anyone shown in a photo who does not want to be
can reach us through the contact form.</p>
<p>An image is deleted as soon as it is no longer needed: when you remove a
cover or delete the game, when you remove or replace a session photo or delete
the session, its played game or the round, when you remove your profile picture or replace it
with a new one, when we remove it following a report (section 13), and in every
case when the account is deleted (section 4).</p>

<h2>7. Game covers from external providers (hotlinking)</h2>
<p>When adding a game you can link an official provider cover. Such covers are
<strong>not copied by us</strong> — your browser loads them directly from the
provider, which therefore receives your <strong>IP address</strong> and the
usual browser headers, as if you had visited their site. Possible providers
(depending on which covers your round links):</p>
<ul>
  <li>BoardGameGeek — <code>geekdo-images.com</code></li>
</ul>
<p>Such covers are also shown in the instance-wide statistics (section 5), i.e.
on the <strong>public landing page</strong> and at
<code>/entdecken</code>, on the voting page a shared voting link (section 5)
opens, and in the weekly quiz's preview on the public landing page
(section 4). Your browser therefore contacts
<strong>BoardGameGeek</strong> (<code>geekdo-images.com</code>) <strong>even
without signing in</strong> — until then this only happened inside the
signed-in app. No other provider is affected: only games linked to BoardGameGeek
can appear in those rankings.</p>
<p>This provider is located in a third country (the USA); we have no
influence on its processing. Legal basis: our legitimate
interest in displaying linked covers without reproducing copyrighted images
ourselves (Art. 6(1)(f) GDPR). If you prefer not to, add games without a
provider cover or upload your own image.</p>

<h2>8. Requests to game providers (title search and prices)</h2>
<p>The title search when adding a game queries the <strong>BoardGameGeek</strong>
catalogue. These requests are made by <strong>our server</strong> — only the
typed search term and the language selected in the app are transmitted, never
your IP address or any data about you.</p>
<p>When you open a game on your <strong>wish list</strong> that is linked to a
provider, we look up its current price at
<strong>Brettspielpreise.de / BoardGamePrices</strong>. That request is likewise
made by our server; your browser makes no
connection there. Only the <strong>game's id</strong> at that provider, plus the
destination country, the currency and the language selected in the app, are
transmitted — no data about you, and not your IP address. No recipient of
personal data arises from this. We do store the last price retrieved — exactly
one value per game, destination country, currency and edition, overwritten on
every successful lookup. It is shown only while the provider cannot be reached,
and then always with its age stated; after seven days at the latest it is deleted
and no longer shown. Only the game's id and the price are stored — nothing about
you, and no price history. Beside the price we
show an ordinary link to the offer overview or the store page; only when
<em>you</em> open it does your IP address reach that provider — exactly as with
any other link. We earn nothing from these links: there is no affiliate or
commission arrangement of any kind.</p>
<p>When you set a <strong>price alert</strong>, we store for your account the
watched game (its id and title), your maximum price, destination country,
currency and edition, the price last seen and when you were last notified. Once
a day our server looks up the prices of the watched games — as above, with only
the game's id, destination country and currency, nothing about you. When a price
drops to your amount or below, we put a message in your in-app inbox; we send no
e-mail for it. The alert stays until you end it or delete your account. Legal
basis: providing the service (Art. 6(1)(b) GDPR).</p>

<h2>9. E-mail delivery</h2>
<p>System e-mails (address verification, password reset, notification of a
password change, confirmation and notification of an e-mail address change,
confirmation of an account deletion, a notice to the address when someone tries
to register again with an already-registered address, contact-form
delivery, notices about invitations and friend requests (section 4), and
acknowledgements of and decisions on reports) are sent through the
operator's mailbox at <strong>Heinlein Hosting GmbH (mailbox.org),
Berlin</strong> — the same German provider that receives incoming mail
(section 10), under a data-processing agreement. Recipient address, subject and
message content are processed for delivery (Art. 6(1)(b) GDPR). No separate
e-mail delivery provider is involved.</p>
<p>These e-mails contain <strong>no tracking pixels, no open or click
tracking and no rewritten links</strong>. We do not learn whether or when you
open a system e-mail, and the links inside lead directly to this application
rather than through a third party.</p>

<h2>10. Contact form, e-mail and postal mail</h2>
<p>If you use the <a href="/kontakt.html">contact form</a> we process what you
submit (the message and — each optional — e-mail address, name and subject) to
answer your request (Art. 6(1)(b)/(f) GDPR). The e-mail address is optional for
every category; without it, however, we cannot reply. A report of illegal content additionally
carries what such a report requires: the category, the reported address (URL),
where known the <strong>username of the reported account</strong>, and your
statement of accuracy (Art. 16(2) DSA). The reported username concerns a third
person; we process it solely to assess and handle the report. The message is delivered to us by e-mail via
mailbox.org and kept in the operator's mailbox as long as handling requires. The same
applies to direct e-mails. Messages and reports submitted through the form are
additionally stored in our database (section 3) so that the receipt and
handling of reports remain verifiable — the mailbox retention periods apply.
Reports of illegal content (section 13) and our
replies to them are retained as evidence for three years from the end of the
year of the decision. The operator's mailbox is hosted by
<strong>Heinlein Hosting GmbH (mailbox.org), Berlin, Germany</strong> — a German
provider under a data-processing agreement, with processing contractually
confined to the EU/EEA.</p>
<p>By post you can reach us at the serviceable address given in the
<a href="/impressum">legal notice</a>. It is provided by our address service
<strong>ZERODOX (Christian Jahnke), Koblenz, Germany</strong>, which receives,
opens and digitizes mail arriving there for us — in particular letters from
authorities, courts and lawyers. In doing so it processes the data contained in
a letter (sender, content) as an <strong>independent controller</strong> under
its own privacy policy
(<a href="https://zerodox.de/datenschutz">zerodox.de/datenschutz</a>), not as
our processor. Legal basis for using the service is our legitimate interest in
a serviceable address that protects the operator's private address
(Art. 6(1)(f) GDPR). Digitized letters are kept by us as long as handling
requires. Ordinary private letter post is not accepted at that address and is
returned to the sender — please use e-mail or the contact form instead.</p>

<h2>11. In-app feedback</h2>
<p>The feedback button takes you to the <a href="/kontakt.html">contact form</a>
with the “Feedback” category preselected. We store the message, the app area you
sent it from and your language; an e-mail address only if you enter one, so we
can reply. Because the form is reachable without signing in, no account or tenant
identifier is attached to your feedback. Legal basis: legitimate interest in
improving the service (Art. 6(1)(f) GDPR). Feedback is deleted once it is no
longer needed.</p>

<h2>12. Support link (donations)</h2>
<p>Where a support button (heart icon) is shown, it links to our donation page
at <strong>Ko-fi</strong> (Ko-fi Labs Ltd., London, United Kingdom). Merely
using the app transmits nothing to Ko-fi — no Ko-fi content is embedded; only
when you open the link yourself do Ko-fi and the payment provider you choose
there (<strong>Stripe</strong> Payments Europe Ltd., Ireland, or
<strong>PayPal</strong> (Europe) S.à r.l. et Cie, S.C.A., Luxembourg) process
your data as <strong>independent controllers</strong> under their own privacy
policies (the United Kingdom is covered by an EU adequacy decision). Payment
data never reaches us. If you donate, we see in our Ko-fi account the details
you provide there (name or display name, an optional message and e-mail
address) and use them solely to keep track of donations and, where
appropriate, to say thanks (Art. 6(1)(f) GDPR). Donations are voluntary and
unlock nothing.</p>

<h2>13. Moderation and abuse prevention</h2>
<p>To handle reports (notice and action), meet legal obligations and prevent
abuse, the operator can review reported content, remove it, replace an unlawful
username with a neutral one, suspend accounts or
delete them on request. These actions are recorded in an <strong>action
log</strong> (time, action, affected account, and for text removals and replaced
usernames the previous text as evidence). Legal bases: legal obligations (Art. 6(1)(c) GDPR) and our
legitimate interest in an abuse-free service (point (f)). Log entries containing
personal data (e.g. e-mail addresses or removed text) are deleted or anonymized
<strong>three years</strong> after the end of the year in which the action was
taken (aligned with the regular German limitation period, §§ 195, 199 BGB). The
record of an account deletion is kept without the e-mail address and is
retained as evidence of the erasure obligation (Art. 17(3)(b) and (e)
GDPR).</p>

<h2>14. Cookies and local storage (§ 25 TDDDG)</h2>
<p>Only strictly necessary storage on your device is used (§ 25(2) no. 2
TDDDG), so no consent banner is required. In detail:</p>
<ul>
  <li><strong>Login cookies</strong>: a cookie ("sa", httpOnly, 15 minutes) so
  uploaded cover images and profile pictures are only served to logged-in
  users; self-hosted
  instances using a shared group password use a session cookie ("sid",
  30 days) instead — this instance no longer uses a group password since
  registration opened. When both mechanisms are active at once (accounts
  behind the group password), both cookies are set.</li>
  <li><strong>Connection cookies</strong>: when you connect an AI app to your
  account (section 5), short-lived cookies ("_interaction" and "_interaction_resume" with
  their checksums, httpOnly, 1 hour at most) remember that the request was started
  in this browser.</li>
  <li><strong>Admin cookie</strong>: on the operator's device the moderation
  panel sets its own cookie ("aid", httpOnly, 12 hours) after login.</li>
  <li><strong>localStorage</strong>: your language preference, your login
  tokens (so you stay signed in) and a local cache of your round data for
  faster rendering — cleared on login and logout. If you started the demo, an
  additional identifier lets you resume that same demo later; it is deleted when
  you end the demo. If you voted through a <strong>voting link</strong>
  (section 5), your device additionally remembers which name you picked there —
  so you can change your vote until voting ends without being asked again. If you
  dismissed the one-off "install the app" prompt, that is recorded too, so it
  does not appear again. The same applies once you have been shown the one-off
  note naming this service at the end of a link vote — it is recorded so that
  note does not appear a second time on this device. If you pick an interface
  <strong>design</strong> while <strong>not signed in</strong>, it is stored on
  the device as well; signed in, that preference belongs to the account and is
  not kept on the device.</li>
  <li><strong>Push subscription</strong>: if you turn notifications on
  (section 5), your browser creates a push subscription at your explicit
  request; it is removed when you turn them off and when you sign out.</li>
  <li><strong>sessionStorage</strong>: a short-lived technical marker that
  prevents a redirect loop when your login has expired; it only applies to the
  open browser tab and is removed automatically when the tab closes.</li>
  <li><strong>Offline cache</strong>: the app is installable as a PWA; the
  browser caches the app files for that (code, fonts, icons — never your round
  data or images).</li>
</ul>
<p>No analytics, tracking or advertising storage takes place.</p>

<h2>15. Sending a play to BG Stats</h2>
<p>If you enable it in your account, a finished session's results screen shows a
link to <strong>BG Stats</strong> (bgstatsapp.com), an app many groups keep their
play log in. The feature is <strong>off by default</strong>; without that setting
the link does not appear.</p>
<p>The link carries the play: the game, the date and time it was finished, an
identifier for the session, the <strong>names of everyone who took part</strong>
(guests included), who won and — only if points were entered for the session —
each person's or their team's score. Ratings are not sent. Nothing is sent
by us: no BG Stats content is embedded, and the transfer happens only once you
tap the link yourself — directly from your device. The provider of BG Stats
processes that data as an <strong>independent controller</strong> under their own
privacy policy, and if you have connected it to your BoardGameGeek account there,
they may post the play on to it as well. The legal basis for offering the link is
our legitimate interest in letting the service work together with other tools
(Art. 6(1)(f) GDPR). Since you also pass on other people's names, please decide
deliberately whether that is appropriate for your round.</p>

<h2>16. Data sharing</h2>
<p>Personal data is shared only with the recipients named in this policy
(Railway, Cloudflare, Heinlein Hosting, ZERODOX — each to the
extent described) and, for
provider covers, directly by your browser (section 7). If you have turned on
push notifications, your browser's push service delivers them (section 5).
Ko-fi, Stripe and
PayPal receive data only when you open the donation link yourself
(section 12), BG Stats only when you send a play there yourself
(section 15), and the provider of an AI app only when you connect it to your
account yourself (section 5). The catalogue and price providers in section 8 receive no data
about you at all — only your search term, or a game's id, goes there.
Within the service, content is made visible to other accounts only
as described in section 5 (shared rounds and their chat, the Freundeskreis feed,
direct messages to their recipient,
your profile and the voting links you share) — partly only to the accounts
you have explicitly confirmed, partly, as described there, to all logged-in
accounts or to the recipients of a link you shared. Data is never sold or used
for advertising.</p>

<h2>17. Your rights</h2>
<p>Under the GDPR you have the right of <strong>access</strong> (Art. 15),
<strong>rectification</strong> (Art. 16), <strong>erasure</strong> (Art. 17),
<strong>restriction</strong> (Art. 18) and <strong>data portability</strong>
(Art. 20). Just write to the e-mail address above or use the
<a href="/kontakt.html">contact form</a>.</p>
<p class="highlight"><strong>Right to object (Art. 21 GDPR):</strong> you have
the right to object at any time, on grounds relating to your particular
situation, to processing based on Art. 6(1)(f) GDPR (legitimate interest).</p>
<p>You also have the right to <strong>lodge a complaint with a data-protection
supervisory authority</strong> (Art. 77 GDPR), for instance the authority of
your place of residence (the German Federal Commissioner for Data Protection,
BfDI, maintains an overview). Providing your data is neither legally nor
contractually required; without an e-mail address, however, no account can be
created. <strong>No automated decision-making including profiling</strong>
(Art. 22 GDPR) takes place.</p>

<h2>18. Changes</h2>
<p>We update this policy when the service or the legal situation changes; the
version published here applies.</p>`;

  return layout('Datenschutz', de, en);
}

/* ------------------------------------------------------------------------- *
 * Nutzungsbedingungen (issue #140) — the DSA Art. 14 content-rules document.
 *
 * Deliberately "Nutzungsbedingungen", NOT consumer-contract AGB: #173 decided
 * free + unconditional donations, so there is no consideration, no consumer
 * contract, no AGB obligation and no Widerrufsbelehrung (recorded conclusion
 * on #140). What DOES apply to any hosting service regardless of size are the
 * DSA base duties — contact points (Arts. 11/12), content restrictions stated
 * publicly in clear language (Art. 14), notice-and-action (Art. 16) and
 * statements of reasons (Art. 17) — and this document is where they live.
 * The prohibited-content list is explicit on purpose: each removal's Art. 17
 * statement of reasons points back at a named clause here (see
 * docs/legal/notice-and-action.md), so generic wording would fail exactly
 * when it matters. There is deliberately NO minimum-age clause: the app has
 * no consent-based processing (Art. 8 DSGVO not triggered) and is a hosting
 * service, not a platform (no DSA Art. 28 duty) — see
 * .claude/rules/keep-legal-docs-current.md for the triggers that would
 * change that.
 * ------------------------------------------------------------------------- */

function renderNutzungsbedingungen() {
  const mail = esc(impressumEmail());
  const de = `
<h1>Nutzungsbedingungen</h1>
<p class="meta">Stand: ${TERMS_REVISION} · <a href="#en">English version below</a></p>

<h2>1. Geltungsbereich und Anbieter</h2>
<p>Diese Nutzungsbedingungen gelten für die Nutzung von
<strong>Spielwirbel</strong> (der „Dienst“), betrieben von
${esc(OPERATOR_NAME)} (Anschrift und Kontaktwege im
<a href="/impressum">Impressum</a>). Mit der Registrierung eines Kontos
oder dem Start eines Demo-Kontos akzeptierst du diese Bedingungen. Ein
Demo-Konto entsteht ohne Registrierung und wird automatisch wieder gelöscht;
für seine Nutzung gelten diese Bedingungen ebenso.</p>

<h2>2. Der Dienst</h2>
<p>Spielwirbel hilft Gruppen, ihre Spiele zu verwalten,
„Was-spielen-wir?“-Abstimmungen durchzuführen und Bewertungen festzuhalten.
Der Dienst ist <strong>unentgeltlich</strong>. Freiwillige Spenden sind
möglich, schalten aber keine Funktionen frei und begründen keinen Anspruch auf
Leistungen.</p>

<h2>3. Konto</h2>
<p>Für die Nutzung ist ein Konto erforderlich; für ein reguläres Konto
benötigst du eine gültige E-Mail-Adresse. Ein Demo-Konto (§ 1) entsteht ohne
Registrierung, ohne E-Mail-Adresse und ohne Passwort und wird nach kurzer Zeit
automatisch gelöscht. Halte deine Zugangsdaten geheim; für Aktivitäten über
dein Konto bist du verantwortlich, soweit du sie zu vertreten hast. Du kannst
dein Konto jederzeit selbst in der App löschen oder formlos über die im
Impressum genannten Kontaktwege löschen lassen; ein Demo-Konto kannst du
jederzeit direkt in der App beenden und damit sofort löschen. Dabei werden
sämtliche Daten des Kontos gelöscht (Einzelheiten in der
<a href="/datenschutz">Datenschutzerklärung</a>). Wir können das
Nutzungsverhältnis ordentlich mit einer Frist von mindestens vier Wochen in
Textform kündigen; bis zum Wirksamwerden kannst du einen Export deiner Daten
anfordern.</p>

<h2>4. Deine Inhalte und Rechte</h2>
<p>Inhalte, die du einstellst (Rundennamen, Spieltitel, Mitgliedsnamen,
Bewertungen, Schlagworte, hochgeladene Bilder), bleiben deine. Du räumst uns
das einfache, auf die Dauer der Speicherung beschränkte Recht ein, sie zu
speichern und innerhalb des Dienstes anzuzeigen — nur soweit für den Betrieb
technisch erforderlich. Du darfst nur Inhalte einstellen, an denen du die
erforderlichen Rechte hast, und personenbezogene Daten anderer Personen nur
mit deren Einverständnis.</p>

<h2>5. Verbotene Inhalte und verbotene Nutzung</h2>
<p>Folgende Inhalte dürfen nicht eingestellt werden — auch nicht als Bild,
Name, Schlagwort oder sonstiger Text:</p>
<ul>
  <li>Inhalte, die gegen deutsches Recht oder EU-Recht verstoßen
  (rechtswidrige Inhalte);</li>
  <li>Darstellungen sexuellen Missbrauchs von Kindern sowie jede
  sexualisierende Darstellung Minderjähriger;</li>
  <li>pornografische oder sexuell explizite Inhalte;</li>
  <li>volksverhetzende oder extremistische Inhalte, insbesondere Kennzeichen
  verfassungswidriger Organisationen (§§ 86, 86a StGB) und Volksverhetzung
  (§ 130 StGB);</li>
  <li>gewaltverherrlichende, grausame oder Schock-Inhalte (Gore);</li>
  <li>Beleidigungen, Verleumdungen, Drohungen oder Belästigungen gegenüber
  Personen;</li>
  <li>personenbezogene Daten Dritter ohne deren Einverständnis;</li>
  <li>urheberrechtlich geschützte Werke Dritter ohne Berechtigung —
  insbesondere fremde Cover-Bilder, an denen du keine Rechte hast;</li>
  <li>Schadsoftware, Spam oder Werbung.</li>
</ul>
<p>Untersagt ist außerdem der technische Missbrauch des Dienstes: der Versuch,
Zugriffskontrollen oder die Trennung der Konten (Mandanten) zu umgehen, den
Dienst zu überlasten oder ihn automatisiert massenhaft abzufragen.</p>

<h2>6. Meldung rechtswidriger Inhalte (Notice-and-Action)</h2>
<p>Wer der Ansicht ist, dass im Dienst rechtswidrige Inhalte gespeichert sind,
kann uns das über das <a href="/kontakt.html">Kontaktformular</a> oder per
E-Mail an <a href="mailto:${mail}">${mail}</a> melden. Damit wir eine Meldung
zügig prüfen können, sollte sie enthalten (Art. 16 Abs. 2 der Verordnung (EU)
2022/2065, „DSA“):</p>
<ul>
  <li>eine hinreichend begründete Erläuterung, warum der Inhalt rechtswidrig
  sein soll;</li>
  <li>die genaue Adresse (URL) des Inhalts oder — wo es keine öffentliche URL
  gibt — eine andere eindeutige Bezeichnung (z. B. Konto, Runde,
  Spieltitel);</li>
  <li>nach Möglichkeit Name und E-Mail-Adresse der meldenden Person — die Angabe
  ist freiwillig; ohne sie können wir allerdings weder den Eingang bestätigen
  noch dir unsere Entscheidung mitteilen (bei Inhalten im Zusammenhang mit
  Straftaten des sexuellen Missbrauchs von Kindern verlangen wir ohnehin keine
  Kontaktdaten);</li>
  <li>eine Erklärung, dass die Angaben nach bestem Wissen richtig und
  vollständig sind.</li>
</ul>
<p>Wir bestätigen den Eingang der Meldung (sofern sie Kontaktdaten enthält),
prüfen sie zeitnah, sorgfältig, objektiv und frei von Willkür und teilen der
meldenden Person unsere Entscheidung samt Hinweisen auf mögliche Rechtsbehelfe
mit (Art. 16 Abs. 4–6 DSA). Automatisierte Entscheidungsverfahren setzen wir
dabei nicht ein.</p>

<h2>7. Maßnahmen bei Verstößen</h2>
<p>Bei rechtswidrigen Inhalten oder Verstößen gegen Abschnitt 5 können wir —
verhältnismäßig und unter Berücksichtigung der Umstände des Einzelfalls —
einzelne Inhalte entfernen oder sperren, einen rechtswidrigen Nutzernamen durch
eine neutrale Bezeichnung ersetzen, Funktionen einschränken oder das
Konto vorübergehend sperren oder dauerhaft schließen. Betroffene erhalten eine
<strong>Begründung</strong> (Art. 17 DSA): die getroffene Maßnahme, die
zugrunde gelegten Tatsachen, die Rechtsgrundlage bzw. die verletzte Regel
dieser Bedingungen sowie Hinweise auf Rechtsbehelfe. Gegen eine Maßnahme
kannst du dich formlos über die im Impressum genannten Kontaktwege wenden; der
Rechtsweg bleibt unberührt.</p>

<h2>8. Verfügbarkeit, Änderung und Einstellung des Dienstes</h2>
<p>Der Dienst wird unentgeltlich und ohne Zusicherung einer bestimmten
Verfügbarkeit bereitgestellt; Wartungen und Störungen können zu
Unterbrechungen führen. Wir entwickeln den Dienst fortlaufend weiter und
können Funktionen ändern oder einstellen. Eine Einstellung des Dienstes oder
wesentlicher Teile kündigen wir mit angemessenem Vorlauf an, damit du deine
Daten sichern kannst; einen Export deiner Daten kannst du jederzeit formlos
anfordern.</p>

<h2>9. Haftung</h2>
<p>Wir haften unbeschränkt für Vorsatz und grobe Fahrlässigkeit sowie für
Schäden aus der Verletzung von Leben, Körper oder Gesundheit und nach dem
Produkthaftungsgesetz. Bei einfacher Fahrlässigkeit haften wir nur für die
Verletzung wesentlicher Pflichten, deren Erfüllung die ordnungsgemäße Nutzung
des Dienstes überhaupt erst ermöglicht und auf deren Einhaltung du regelmäßig
vertrauen darfst (Kardinalpflichten), begrenzt auf den vorhersehbaren,
typischerweise eintretenden Schaden. Im Übrigen ist die Haftung
ausgeschlossen.</p>

<h2>10. Kontaktstellen (Art. 11, 12 DSA)</h2>
<p>Zentrale Kontaktstelle für die Behörden der Mitgliedstaaten, die Kommission
und das Gremium für digitale Dienste (Art. 11 DSA) sowie für die Nutzerinnen
und Nutzer des Dienstes (Art. 12 DSA) ist die E-Mail-Adresse
<a href="mailto:${mail}">${mail}</a>; ergänzend steht das
<a href="/kontakt.html">Kontaktformular</a> zur Verfügung. Kommunikation ist
auf Deutsch und Englisch möglich.</p>

<h2>11. Änderungen dieser Bedingungen</h2>
<p>Wir können diese Bedingungen mit Wirkung für die Zukunft anpassen, wenn
rechtliche Änderungen, Änderungen des Dienstes (neue oder eingestellte
Funktionen) oder die Missbrauchsabwehr das erfordern. Über wesentliche
Änderungen informieren wir im Dienst oder per E-Mail (Art. 14 Abs. 2 DSA);
es gilt die jeweils hier veröffentlichte Fassung. Bist du mit einer Änderung
nicht einverstanden, kannst du die Nutzung jederzeit beenden und dein Konto
löschen lassen.</p>

<h2>12. Schlussbestimmungen</h2>
<p>Es gilt deutsches Recht. Zwingende Verbraucherschutzvorschriften des
Staates, in dem du deinen gewöhnlichen Aufenthalt hast, bleiben unberührt.
Sollten einzelne Bestimmungen unwirksam sein, bleibt die Wirksamkeit der
übrigen Bestimmungen unberührt.</p>
${renderTermsChangelog('de')}`;

  const en = `
<h1>Terms of use</h1>
<p class="lang-note">Courtesy translation — the German version above is
authoritative.</p>

<h2>1. Scope and provider</h2>
<p>These terms of use govern the use of <strong>Spielwirbel</strong> (the
"service"), operated by ${esc(OPERATOR_NAME)} (address and contact channels in
the <a href="/impressum">legal notice</a>). By registering an account or
starting a demo account you accept these terms. A demo account is created
without registration and is deleted automatically; these terms apply to its
use just the same.</p>

<h2>2. The service</h2>
<p>Spielwirbel helps groups manage their games, run "what should we play?"
votes and keep track of ratings. The service is <strong>free of
charge</strong>. Voluntary donations are possible but unlock nothing and
create no entitlement to any service.</p>

<h2>3. Account</h2>
<p>Using the service requires an account; a regular account requires a valid
e-mail address. A demo account (§ 1) is created without registration, without
an e-mail address and without a password, and is deleted automatically after a
short time. Keep your credentials secret; you are responsible for activity
under your account to the extent it is attributable to you. You can delete your
account yourself in the app at any time, or have it deleted informally via the
contact channels in the legal notice; a demo account can be ended, and thereby
deleted immediately, at any time. This
deletes all of the account's data (details in the
<a href="/datenschutz">privacy policy</a>). We may terminate the user
relationship ordinarily with at least four weeks' notice in text form; until
the termination takes effect you can request an export of your data.</p>

<h2>4. Your content and rights</h2>
<p>Content you enter (round names, game titles, member names, ratings, tags,
uploaded images) remains yours. You grant us the non-exclusive right, limited
to the duration of storage, to store it and display it within the service —
only as technically required for operation. You may only post content you hold the
necessary rights to, and personal data of other people only with their
consent.</p>

<h2>5. Prohibited content and prohibited use</h2>
<p>The following content must not be posted — including as an image, name,
tag or any other text:</p>
<ul>
  <li>content that violates German or EU law (illegal content);</li>
  <li>depictions of child sexual abuse and any sexualized depiction of
  minors;</li>
  <li>pornographic or sexually explicit content;</li>
  <li>content inciting hatred or extremist content, in particular symbols of
  unconstitutional organizations (§§ 86, 86a German Criminal Code) and
  incitement to hatred (§ 130 German Criminal Code);</li>
  <li>content glorifying violence, cruel or shock content (gore);</li>
  <li>insults, defamation, threats or harassment directed at persons;</li>
  <li>personal data of third parties without their consent;</li>
  <li>copyrighted works of third parties without authorization — in
  particular cover images you hold no rights to;</li>
  <li>malware, spam or advertising.</li>
</ul>
<p>Technical abuse of the service is also prohibited: attempting to
circumvent access controls or the separation of accounts (tenants),
overloading the service, or automated bulk querying.</p>

<h2>6. Reporting illegal content (notice and action)</h2>
<p>Anyone who believes the service stores illegal content can report it via
the <a href="/kontakt.html">contact form</a> or by e-mail to
<a href="mailto:${mail}">${mail}</a>. So we can review a notice quickly, it
should contain (Art. 16(2) of Regulation (EU) 2022/2065, the "DSA"):</p>
<ul>
  <li>a sufficiently substantiated explanation of why the content is
  allegedly illegal;</li>
  <li>the exact address (URL) of the content — or, where there is no public
  URL, another unambiguous identification (e.g. account, round, game
  title);</li>
  <li>where possible the name and e-mail address of the person submitting the
  notice — this is optional; without it we can neither confirm receipt nor notify
  you of our decision (for content connected to child sexual abuse offences we do
  not ask for contact details anyway);</li>
  <li>a statement that the information provided is accurate and complete to
  the best of their knowledge.</li>
</ul>
<p>We confirm receipt of the notice (where it contains contact details),
review it in a timely, diligent, objective and non-arbitrary manner and
notify the submitter of our decision, including information on available
redress (Art. 16(4)–(6) DSA). We do not use automated decision-making for
this.</p>

<h2>7. Measures in case of violations</h2>
<p>For illegal content or violations of section 5 we may — proportionately
and considering the circumstances of the individual case — remove or block
individual content, restrict features, or temporarily suspend or permanently
close the account. Affected users receive a <strong>statement of
reasons</strong> (Art. 17 DSA): the measure taken, the facts relied on, the
legal ground or the clause of these terms that was breached, and information
on redress. You can object to a measure informally via the contact channels
in the legal notice; recourse to the courts remains unaffected.</p>

<h2>8. Availability, changes and discontinuation of the service</h2>
<p>The service is provided free of charge and without any guaranteed
availability; maintenance and outages can cause interruptions. We continually
develop the service and may change or discontinue features. We will announce
a discontinuation of the service or of essential parts with reasonable
advance notice so you can back up your data; you can informally request an
export of your data at any time.</p>

<h2>9. Liability</h2>
<p>We are liable without limitation for intent and gross negligence, for
damage resulting from injury to life, body or health, and under the German
Product Liability Act. For simple negligence we are liable only for the
breach of essential obligations whose fulfilment makes the proper use of the
service possible in the first place and on whose observance you may
regularly rely (cardinal obligations), limited to the foreseeable damage
typical for this type of contract. Any further liability is excluded.</p>

<h2>10. Points of contact (Arts. 11, 12 DSA)</h2>
<p>The single point of contact for Member State authorities, the Commission
and the European Board for Digital Services (Art. 11 DSA) and for recipients
of the service (Art. 12 DSA) is the e-mail address
<a href="mailto:${mail}">${mail}</a>; the
<a href="/kontakt.html">contact form</a> is available in addition.
Communication is possible in German and English.</p>

<h2>11. Changes to these terms</h2>
<p>We may amend these terms with effect for the future where legal changes,
changes to the service (new or discontinued features) or abuse prevention
require it. We will announce significant changes in the service or by e-mail
(Art. 14(2) DSA); the version published here applies. If you do not agree
with a change, you can stop using the service at any time and have your
account deleted.</p>

<h2>12. Final provisions</h2>
<p>German law applies. Mandatory consumer-protection provisions of the state
of your habitual residence remain unaffected. Should individual provisions be
invalid, the validity of the remaining provisions remains unaffected.</p>
${renderTermsChangelog('en')}`;

  return layout('Nutzungsbedingungen', de, en);
}

module.exports = {
  renderImpressum, renderDatenschutz, renderNutzungsbedingungen,
  legalConfigured, renderAddress, nameAndAddress,
  OPERATOR_NAME,
  IMPRESSUM_REVISION, PRIVACY_REVISION, TERMS_REVISION, LEGACY_TERMS_REVISION,
  termsAcceptanceOf, TERMS_CHANGELOG,
};
