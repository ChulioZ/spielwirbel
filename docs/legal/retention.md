# Aufbewahrungs- und Löschkonzept (Art. 5 Abs. 1 lit. e DSGVO)

Internal record (German). Konsolidiert die Löschfristen aus `vvt.md` und legt
den Prüf-Rhythmus fest; die veröffentlichte Datenschutzerklärung
(`lib/legal.js`) nennt dieselben Fristen. **Beide zusammen ändern** — eine
Frist, die hier steht, aber nicht gelebt oder nicht veröffentlicht wird, ist
schlimmer als keine.

**Stand:** 2026-12-24

## Grundsatz

Gespeichert wird nur, was eine aktive Funktion des Dienstes trägt oder einem
Nachweis dient; die Löschung ist der Normalfall (Konto-/Runden-Löschung wirkt
sofort und vollständig, `eraseAccount`/`deleteRound` räumen auch die
Bild-Objekte ab — `.claude/rules/deletion-paths-must-free-cover-objects.md`).

## Fristen

| Datenbestand | Frist | Mechanismus |
|---|---|---|
| Runden-/Spiel-/Mitgliedsdaten, Cover | bis Löschung durch Nutzer bzw. Kontolöschung | Nutzeraktion / `eraseAccount` (#273) |
| **Session-Foto (#1774)** — die gespeicherte Bilddatei, `vvt.md` Zeile 4 | bis es entfernt **oder ersetzt** wird (das ersetzte Objekt wird im selben Vorgang gelöscht), bis seine Session gelöscht wird, bis das gespielte Spiel der Session gelöscht oder in eine andere Runde verschoben wird (das Ergebnis der Session fällt dann weg, das Foto mit ihm), bis zur Löschung der Runde, bis zur betreiberseitigen Entfernung nach einer Meldung — und in jedem Fall bis Kontolöschung. Kein eigener Aufbewahrungslauf: das Foto hängt an der Session | Nutzeraktion / `deleteSession` / `deleteGame` / `deleteRound` / `takedownImage` / `eraseAccount` |
| **Profilbild eines Kontos (#841)** — die gespeicherte Bilddatei, `vvt.md` Zeile 4 | bis der Nutzer es entfernt **oder durch ein neues ersetzt** (das ersetzte Objekt wird im selben Vorgang gelöscht), bis zur betreiberseitigen Entfernung nach einer Meldung (Zeile Moderation) — und in jedem Fall bis Kontolöschung. Kein eigener Aufbewahrungslauf: das Bild hängt am Konto und geht mit ihm | Nutzeraktion / `takedownImage` / `eraseAccount` |
| Konten — **mit allen am Konto hängenden Feldern**: Anmeldedaten samt zuletzt bestätigter Fassung der Nutzungsbedingungen (`vvt.md` Zeile 2), verknüpfter BoardGameGeek-Nutzername (Zeile 15), eingerichtete Passkeys (#418 — einzeln in den Kontoeinstellungen entfernbar, sonst mit dem Konto), Benachrichtigungs-Schalter und Zeitpunkt der letzten Benachrichtigung (Zeile 18) | bis Kontolöschung — seit #419 vom Nutzer selbst in den Kontoeinstellungen auslösbar, alternativ betreiberseitig auf formlose Anfrage | `eraseAccount` (#273/#419) |
| **Nie bestätigte Konten** (#1544, `vvt.md` Zeile 2) — Konten, deren E-Mail-Adresse nie bestätigt wurde: Adresse, Nutzername, Passwort-Hash und der bei der Registrierung angelegte Mandant. Ein solches Konto kann sich nicht anmelden und daher keine Inhalte anlegen; es hielt aber Adresse und Nutzername dauerhaft belegt | **7 Tage** ab Registrierung (`createdAt`, `UNVERIFIED_ACCOUNT_TTL_MS`) — bewusst nicht ab dem Ablauf des aktuellen Bestätigungslinks, damit ein erneuter Versand die Frist nicht beliebig verlängert. Keine Vorab-Benachrichtigung: die Adresse ist unbestätigt, und sie anzuschreiben wäre genau der Versand, den die Begrenzung der Registrierungs-Mails vermeidet | **automatisch** (seit #1544): 15-Minuten-Sweep `purgeUnverifiedAccounts` in `lib/scheduler.js`, ruft `eraseAccount`; Demo-Konten sind ausgenommen (eigene Frist, Zeile unten) |
| **Ausstehende Änderung der E-Mail-Adresse** (#1076, `vvt.md` Zeile 2) — die neue, noch unbestätigte Adresse samt gehashtem Bestätigungs-Token. Die Adresse kann ein Tippfehler und damit die eines Dritten sein | bis zur Bestätigung, zum Abbrechen oder zu einer neuen Anfrage — **höchstens 24 Stunden** ab dem Versand des Bestätigungslinks (`VERIFY_TTL_MS`), wie es die Datenschutzerklärung zusagt. Der Link wird zum selben Zeitpunkt **unbrauchbar** (Prüfung in der Route), unabhängig davon, wann der Sweep die Angabe löscht | **automatisch** (seit 2026-10-04): 15-Minuten-Sweep `purgeExpiredPendingEmails` in `lib/scheduler.js`; davor wurde ein abgelaufener Eintrag nur ignoriert und blieb gespeichert / Nutzeraktion / `eraseAccount` |
| **Gast-Demo-Konten (#427)** samt Runden, hochgeladenen Bildern und der gehashten IP-Adresse des Demo-Starts (#502, `vvt.md` Zeile 17 — kein eigener Aufbewahrungslauf) | **24 h** ab Erstellung (`DEMO_TTL_HOURS`) | **automatisch**: Hintergrundjob `purgeExpiredDemos` (`lib/scheduler.js`), ruft `eraseAccount` — einer von mehreren Beständen mit vollautomatischer Löschfrist (ebenso: ausstehende E-Mail-Änderungen, Feed-Ereignisse, Abstimmungs-Links, Einladungslinks, zuletzt abgerufene Preise und das Moderations-Log, jeweils unten) |
| Einladungen (Runden-Freigaben, #207) | bis Annahme/Ablehnung bzw. Widerruf | Nutzeraktion / `eraseAccount` |
| Einladungslinks (#1515, `vvt.md` Zeile 13) — zufällige Kennung, Runde, vorgesehener Platz, Erstellungszeitpunkt; keine Daten über Empfänger | bis Widerruf, Ersetzung durch einen neuen Link für denselben Platz, Verbrauch (ein Link für einen bestimmten Platz gilt nur einmal) oder Löschung der Runde/des Kontos — **und in jedem Fall höchstens 7 Tage** ab Erstellung. Zum selben Stichtag **unbrauchbar** (Prüfung in der Route), unabhängig davon, wann der Sweep läuft | Nutzeraktion / automatisch: Scheduler-Job `purgeExpiredInviteLinks` alle 15 Min. / `deleteRound` / `eraseAccount` |
| Freigaben (`round_grants`, #207) | bis Widerruf/Verlassen bzw. Konto- oder Rundenlöschung | Nutzeraktion / `eraseAccount` |
| Freundschaften + Freundeskreis-Feed (#325) | Freundschaft bis Entfreunden bzw. Kontolöschung; einzelne Feed-Ereignisse **12 Monate** (#1357, `MAX_FEED_EVENT_AGE_DAYS`, Default 365), dazu eine Sicherheitsobergrenze von 5000 Ereignissen je Konto (`MAX_FEED_EVENTS`) | Nutzeraktion / automatisch: beim Schreiben (je Konto) und per Scheduler-Job `purgeExpiredFeedEvents` alle 15 Min. (alle Konten) / `eraseAccount` |
| **Runden-Chat** (#1781, `vvt.md` Zeile 26) — Nachrichtentext, verfassendes Konto, Zeitpunkte, bei einem Session-Kommentar (#1782) die Session; je Konto und Runde die zuletzt gelesene Nachricht | solange die Runde besteht; ein Session-Kommentar höchstens so lange wie seine Session; früher, wenn die Verfasser:in, Eigentümer:in/Mit-Eigentümer:in oder der Betreiber (nach Meldung) die Nachricht löscht. Bei der **Kontolöschung alle Nachrichten des Kontos in allen Runden**, auch in fremden | Nutzeraktion / `deleteRound` und `deleteSession` (Fremdschlüssel-Kaskade) / `eraseAccount` (die Nachrichten in fremden Runden werden je Mandant gelöscht) / Betreiber-Panel; ein vom Betreiber entfernter Text bleibt als `previous` im Moderations-Log nach dessen Frist |
| **Direktnachrichten** (#1783, `vvt.md` Zeile 28) — Nachrichtentext, verfassendes und empfangendes Konto, Zeitpunkte; je Konto und Unterhaltung die zuletzt gelesene Nachricht | bis die Verfasser:in die Nachricht löscht oder der Betreiber sie nach Meldung entfernt; das Ende der Freundschaft löscht **nicht** (die Unterhaltung bleibt lesbar). Bei der **Löschung eines der beiden Konten die ganze Unterhaltung**, auch die Nachrichten der anderen Seite | Nutzeraktion / `eraseAccount` / Betreiber-Panel; ein vom Betreiber entfernter Text bleibt als `previous` im Moderations-Log nach dessen Frist |
| **Push-Abonnements und Stummschaltungen** (#1785, `vvt.md` Zeile 29) — je Gerät Zustelladresse, Schlüssel, Sprache, Zeitpunkt; je Konto die stummgeschalteten Chats | ein Abonnement bis der Nutzer die Benachrichtigungen auf dem Gerät ausschaltet, sich dort abmeldet oder der Push-Dienst die Adresse als ungültig meldet (404/410 — sofort gelöscht); Stummschaltungen bis zum Aufheben; beides spätestens mit der Kontolöschung | Nutzeraktion / Sender (`lib/push.js`) / `eraseAccount` |
| **Verbundene KI-Apps** (#1898, `vvt.md` Zeile 31) — App-Name und Rücksprungadressen, Verbindung mit Umfang und Zeitpunkten, gehashte Codes und Zugangsschlüssel | Anfrage und Zugriffsschlüssel höchstens 1 Stunde, Erneuerungsschlüssel 30 Tage; eine Verbindung bis zum Trennen, zur Passwortänderung oder -zurücksetzung, zur Sperrung oder Kontolöschung, sonst bis ihr letzter Schlüssel abläuft; eine App ohne Verbindung höchstens 30 Tage nach Registrierung | Nutzeraktion / automatisch (Scheduler `purgeOauth`) / `eraseAccount` |
| Preisalarme (#680, `vvt.md` Zeile 24) — beobachtetes Spiel, Höchstpreis, Markt, zuletzt gesehener Preis | bis der Nutzer den Alarm beendet oder sein Konto löscht. Kein Ablauf: der Alarm ist eine Einstellung des Nutzers wie ein Abonnement, und er endet mit ihr. Die Benachrichtigungen dazu sind Postfach-Einträge (nächste Zeile); je Alarm liegt höchstens einer im Postfach, ein neuer ersetzt den alten | Nutzeraktion / `eraseAccount` |
| Wochenquiz-Antworten (#743, `vvt.md` Zeile 25) — gegebene Antworten und Ergebnis je Konto und Quizwoche; dazu die Quizrunden selbst mit ihren anonymen Wochensummen (keine Personendaten) | Antworten acht Wochen nach der Quizwoche (`QUIZ_RETENTION_WEEKS`, Vorgabe und Höchstwert 8); Runden samt anonymer Summen 52 Wochen (öffentliches Archiv `/quiz/archiv`); die Löschroutine läuft auch bei abgeschaltetem Quiz weiter, damit nichts liegen bleibt. Die Nachricht zu einer neuen Runde ist ein Postfach-Eintrag (nächste Zeile); je Konto liegt höchstens einer im Postfach | automatisch (Scheduler `purgeQuiz`) / `eraseAccount` |
| Postfach-Benachrichtigungen (Inbox, #207) | je Konto auf 100 Einträge begrenzt (älteste werden verdrängt); Kontolöschung räumt vollständig | automatisch / `eraseAccount` |
| Abstimmungs-Links ohne Konto (#652) | mit dem Ende der Abstimmung, beim Abbrechen/Löschen der Session oder der Runde, bei Kontolöschung — **und in jedem Fall spätestens 30 Tage nach dem Erzeugen** (`VOTE_LINK_TTL_DAYS`). Die Höchstfrist ist nicht nur Aufräumen: eine Session, die nie geschlossen wird, erreicht keinen der ereignisgesteuerten Pfade, und ohne sie bliebe der Link unbegrenzt gültig. Er wird zum selben Stichtag **unbrauchbar** (Prüfung in der Route), unabhängig davon, wann der Sweep die Zeile löscht | automatisch (Route + `deleteRound`/`eraseAccount` + 15-Minuten-Sweep in `lib/scheduler.js`) |
| Zuletzt abgerufene Preise (`last_prices`, #688 — **keine personenbezogenen Daten**, `vvt.md` Zeile 21: Spiel-Kennung + Preis, ohne Nutzer-/Konto-/Mandanten-Bezug) | **7 Tage** ab Abruf (`PRICES_FALLBACK_MAX_AGE_DAYS`). Die Frist ist keine Datenschutz-, sondern eine **Richtigkeits**-Frist: älter darf der Preis nicht angezeigt werden, weil er sonst irreführend wäre (§ 5a UWG). Die Anzeige endet zum selben Stichtag über die Alterprüfung in `lib/prices/index.js`, unabhängig davon, wann der Sweep die Zeile löscht | automatisch (15-Minuten-Sweep in `lib/scheduler.js`) |
| Server-Request-Logs, Produkt-Ereignisse | 30 Tage (Logvorhaltung des Railway-Tarifs, geprüft 2026-10-06) | automatisch |
| **Browser-seitige Fehlerberichte** (#1149, `vvt.md` Zeile 23) | **Keine dauerhafte Speicherung**: Ringpuffer im Arbeitsspeicher des Prozesses — begrenzte Zahl der jüngsten Einträge, ältere werden verdrängt, beim Neustart vollständig geleert. Die zusätzlich ausgegebene Log-Zeile unterliegt der Logrotation der Plattform wie die Zeile darüber | automatisch (Verdrängung + Prozess-Neustart) |
| In-App-Feedback | nach Bearbeitung löschen | Panel-Löschung im Admin-Panel (#389, seit 2026-07-24) |
| Kontakt-/Support-Korrespondenz (Postfach) | bis Abschluss der Bearbeitung, danach löschen — spätestens bei der Jahresprüfung | manuell (Postfach) |
| Transaktions-E-Mails (Versandprotokolle bei mailbox.org) | Aufbewahrungsfenster des Anbieters; keine eigene Speicherung | automatisch (mailbox.org) |
| Briefpost an die Empfangsanschrift (weitergeleitet) | nach Bearbeitung vernichten — spätestens bei der Jahresprüfung | manuell |
| Spenden (`vvt.md` Zeile 12) | Dashboard-Daten bei Ko-fi/Stripe/PayPal nach deren Regime — die App speichert selbst nichts; eigene Aufzeichnungen: solange steuerlich erforderlich | beim Anbieter / manuell |
| DSA-Meldungen + Bescheide (Postfach-Ordner `Meldungen`) | **3 Jahre** ab Jahresende der Entscheidung (wie Moderations-Log) | manuell, Jahresprüfung |
| Gespeicherte Kontakt-Meldungen (Datenbank `contact_notices`, #272) | wie Postfach: Allgemeine Anfragen nach Bearbeitung, DSA-Meldungen **3 Jahre** ab Jahresende der Entscheidung | manuell (DB), Jahresprüfung |
| **Moderations-Log-Einträge mit personenbezogenen Daten** (E-Mail-Adressen, redigierte Texte als `previous`-Nachweis) | **3 Jahre ab Ende des Jahres der Maßnahme** | **automatisch** (Scheduler-Job `purgeModerationLog`, #311); Jahresprüfung nur noch zur Kontrolle (unten) |
| Löschnachweise (`eraseAccount`-Einträge — ohne E-Mail-Adresse by design): Aktionen **`user_erased`** (betreiberseitig, #273) **und `account_deleted`** (Selbstbedienung, #419) | dauerhaft (Art. 17 Abs. 3 lit. b/e DSGVO) | — |
| **Backups** (Railway Managed Postgres, eingerichtet 2026-08-04) | **Point-in-Time-Recovery: bis zu ca. 4 Wochen** (rollierend die letzten 4 wöchentlichen Vollsicherungen; plattformseitig nicht konfigurierbar); **Volume-Sicherungen: 6 Tage** (täglicher Lauf). **Hochgeladene Bilder (Cover, Session-Fotos, Profilbilder) in Cloudflare R2 werden nicht gesichert** (Betreiber-Entscheidung 2026-11-12, `toms.md`). Eine gelöschte Bilddatei überdauert daher in keiner Sicherung | automatisch |

**Backups und Art. 17 (Löschung).** Eine Löschung wirkt im Live-Bestand sofort
und vollständig. In den Sicherungen bleiben die Daten dagegen bis zum Ablauf des
Aufbewahrungsfensters erhalten; maßgeblich ist das **längste** — das sind **bis
zu ca. 4 Wochen** über das PITR-WAL-Archiv, während die Volume-Sicherungen nach
6 Tagen und damit deutlich früher auslaufen. Das ist der anerkannte
**Backup-Vorbehalt**: Sicherungen werden nicht gezielt durchsucht, um einzelne
Datensätze zu entfernen — sie laufen aus. Das ist keine Annahme, sondern
Mechanik: pgBackRest führt nach jeder Sicherung `expire` aus und gibt alte
Vollsicherungen **samt der an sie gebundenen WAL-Segmente** frei, sodass das
Archiv nicht unbegrenzt wächst. Eine Wiederherstellung erfolgt nur als Ganzes
und nur im Katastrophenfall; wird eine Sicherung eingespielt, **sind
zwischenzeitlich ausgeführte Löschungen erneut auszuführen**.

Diese Fenster sind bewusst **interne Betriebsgrößen** und stehen nicht in der
veröffentlichten Datenschutzerklärung (Betreiber-Entscheidung 2026-08-04): die
Erklärung sagt zu, *dass* eine Löschung endgültig ist und vom Betreiber nicht
rückgängig gemacht wird — was zutrifft, denn PITR stellt in eine **neue**
Instanz wieder her und ist kein Werkzeug, um einzelne gelöschte Datensätze
zurückzuholen. Der Satz „beide zusammen ändern" oben bezieht sich auf die
veröffentlichten **Löschfristen je Datenbestand**, nicht auf die
Backup-Mechanik. Wird die Backup-Mechanik künftig doch veröffentlicht, gilt die
Kopplung wieder (dann mit `PRIVACY_REVISION`-Bump, siehe
`.claude/rules/keep-legal-docs-current.md`).

**Warum 3 Jahre:** die regelmäßige Verjährungsfrist (§ 195 BGB) beginnt mit
dem Schluss des Jahres, in dem der Anspruch entstand (§ 199 Abs. 1 BGB) —
solange kann der Betreiber eine Maßnahme belegen müssen (Entscheidung #140,
Betreiber-Interview 2026-07-21; die Entscheidung, auf die #275 §6 verwiesen
hat).

**Bewusst akzeptiertes Restrisiko:** § 199 Abs. 1 BGB knüpft den Fristbeginn
zusätzlich an die Kenntnis des Gläubigers; ohne Kenntnis gelten die längeren
Grenzen des § 199 Abs. 3 BGB (bis 10 Jahre). Die 3-Jahres-Löschung kann also
Nachweise vernichten, die für spät bekannt gewordene Ansprüche noch nützlich
wären. Das ist als datenschutzfreundlicher Kompromiss entschieden
(Speicherbegrenzung, Art. 5 Abs. 1 lit. e DSGVO) — bei der Jahresprüfung
nicht stillschweigend auf 10 Jahre „korrigieren".

## Jahresprüfung (jeweils Januar)

1. **Moderations-Log: nur noch KONTROLLIEREN, nicht mehr selbst löschen.** Seit
   #311 erledigt das der Scheduler-Job `purgeModerationLog` (`lib/retention.js`)
   bei jedem Tick: er löscht Einträge mit Maßnahme-Datum vor dem 1. Januar vor
   drei Jahren (Beispiel: ein Lauf im Jahr 2030 löscht alles vor dem
   01.01.2027). Zu prüfen ist daher nur:
   - Gibt es im Panel (`/admin.html`, #275) noch Einträge **vor** dem Stichtag?
     Dann läuft der Job nicht — nachsehen, nicht von Hand nachlöschen.
   - Läuft der Job überhaupt? Vor der ersten echten Löschung (frühestens
     Januar 2030) gibt es dazu **keinen** Log-Eintrag, weil ein Lauf ohne
     Löschung bewusst keinen schreibt — sonst stünde nach jedem Deploy einer
     im Protokoll. Der Nachweis ist die Zeile `retention_purge_ran` in den
     Anwendungs-Logs (Railway-Logsuche), die bei **jedem** Lauf erscheint und
     `cutoff` und `deleted` nennt. Ab der ersten Löschung erscheint zusätzlich
     eine `retention_purge`-Aktion im Panel (nur Zahlen und Daten, keine
     personenbezogenen Inhalte).
   - Besteht im Einzelfall ein Aufbewahrungsgrund fort (z. B. laufender
     Streit)? Dann den Eintrag **vor** dem Stichtag per CSV exportieren — der
     Job nimmt darauf keine Rücksicht.

   **Löschnachweise bleiben — und das sind ZWEI Aktionen:** `user_erased`
   (betreiberseitige Löschung, #273) und `account_deleted` (Selbstbedienung über
   die Kontoeinstellungen, #419). Beide sind Art.-17-Nachweise; die zweite
   Aktion ist seit #419 der Regelfall, weil die meisten Löschungen ohne den
   Betreiber ablaufen. **Der Vorschlag in #311 nahm nur `user_erased` aus und
   hätte damit genau die Nachweise gelöscht, um die es überwiegend geht** — die
   Umsetzung nimmt beide aus (`lib/erasure-actions.js`, eine Liste für beide
   Backends). Eine dritte Löschaktion muss dort ergänzt werden.
2. Postfach: Ordner `Meldungen` nach demselben Stichtag aufräumen; erledigte
   Support-Korrespondenz löschen. Ebenso die **gespeicherten Meldungen** der
   `contact_notices`-Tabelle (Panel-Karte „Meldungen“, #272) nach demselben
   Stichtag im Panel löschen (#389; eine **entschiedene** Meldung verlangt
   `?force=1` — genau der Fall der Jahresprüfung, siehe
   `.claude/rules/admin-moderation-surface.md`).
3. Bearbeitete Feedback-Einträge löschen (Panel-Löschung im Admin-Panel,
   #389).
4. Prüfung mit Datum in diesem Dokument unter „Durchgeführte Prüfungen"
   vermerken.

## Durchgeführte Prüfungen

- *(noch keine — erste Prüfung: Januar 2027)*
