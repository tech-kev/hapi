# HAPI-Fork tech-kev/hapi: Arbeitsstand

Schlanker, selbst gehosteter HAPI **nur für Claude Code**. Prod und Dev sind getrennt, der Login läuft über Benutzername und Passwort, dazu kommt eine eigene Android-App mit FCM-Push.
Upstream: `tiann/hapi`. Basis ist Commit `310bc538` (lokaler Tag `base-upstream`, Version 0.37.1).

> Neue Session oder nach einem Context-Compacting: zuerst `CLAUDE.md`, dann diese Datei lesen und beim ersten offenen `[ ]` weitermachen.

## Checkliste

### Stufe 0: Grundlage
- [x] 0.1 Baseline (Dienste, Tag `base-upstream`, Typecheck/Tests, Versionen, Zeilenzahlen)
- [x] 0.2 Claude Code gepinnt (`DISABLE_AUTOUPDATER=1`)
- [x] 0.3 Versionierung `0.37.1-kev.N` plus `--version` mit Hash und dirty-Status, dazu `build-info.json`
- [x] 0.4 `scripts/deploy-dev.sh` und die Dev-User-Units
- [x] 0.5 Analyse der Zugriffe des Hubs außerhalb von HAPI_HOME
- [x] 0.6 Prod-Betrieb als Dateien (`ops/`)
- [x] 0.7 `CLAUDE.md`
- [x] 0.8 Eigene Workflows (ci, android, release)
- [x] Gate Stufe 0, Tag `stage-0`

### Stufe 1: Fixes
- [x] 1.1 Co-Authored-By/hapi.run-Auftrag aus dem System-Prompt entfernen
- [x] 1.2 Ausgehende Verbindungen standardmäßig aus
- [x] 1.3 Absicherung gegen Kontextverlust beim Resume (#1933), E2E mit 3 Resumes im Gate 1
- [x] 1.4 `hapi doctor` maskiert Secrets generisch (Settings und Runner-State, rekursiv, Muster token|secret|key|password|privatekey ohne Groß-/Kleinschreibung)
- [x] Gate Stufe 1, Tag `stage-1`

### Stufe 2: Randmodule entfernen
- [x] iOS · Relay/Tunnel · Benachrichtigungskanäle · iOS-Push/Push-Relay · Passkeys (Android-UI erst in 5.6) · website/Docs-Site · Promo
- [x] Gate Stufe 2, Tag `stage-2`

### Stufe 3: Nur noch Claude Code
- [x] Andere Agenten entfernen (cli, hub, web, shared, android)
- [x] Alte Sessions entfernter Flavors bleiben lesbar
- [x] Gate Stufe 3 (mit G6), Tag `stage-3`

### Stufe 4: Flotten-Funktionen entfernen
- [x] 4.1 Kartierung
- [x] 4.2 Entfernen
- [x] Gate Stufe 4 (mit G6), Tag `stage-4`

### Stufe 5: Login mit Benutzername und Passwort
- [x] 5.1 Admin-Konto im Hub · 5.2 `hapi setup` · 5.3 Login-Endpunkt · 5.4 Token-Login raus · 5.5 Web-UI · 5.6 Android · 5.7 Dev-Konto · 5.8 Tests
- [x] Gate Stufe 5 (mit G6), Tag `stage-5`

### Stufe 6: Eigene Android-App
- [x] 6.1 applicationId und Dev-Variante · 6.2 Firebase-Secret · 6.3 Push direkt über FCM · 6.4 Signierung · 6.6 UI-Reste
- [x] 6.5 Testlauf release.yml
- [x] Gate Stufe 6 (mit G6), Tag `stage-6`

### Stufe 7: Aufräumen und Release
- [x] 7.1 Toter Code und Abhängigkeiten · 7.2 README/Doku
- [x] 7.3 Release v0.37.1-kev.1 (https://github.com/tech-kev/hapi/releases/tag/v0.37.1-kev.1) · 7.4 Endzustand

### Jira SOF-14, Runde 1 (2026-12-05)
- [x] SOF-15 bis SOF-26 umgesetzt, auf Dev, Gate grün (siehe Gate-Protokoll und Abschnitt „Jira SOF-14“)
- [x] Nach dem Promote (Kevin): Prod-Schritte 1 (`prod.env`: Proxy-IP) und 2 (Backup auf `//192.168.0.204/Backup_Hapi_Server`) aus Abschnitt „Jira SOF-14“ erledigt, 2026-12-05
- [ ] Optional (Kevin): Inhalt von `~/.claude/CLAUDE.md` in die Prod-Anweisungen übernehmen, erst danach die Datei leeren
- [x] Runde 2: SOF-27, 28, 32, 33, 34 umgesetzt, auf Dev
- [x] Runde 3: Nacharbeiten aus „Fehlerhaft“ (SOF-15, 20, 23, 25, 28) und SOF-35, 36, 38, 39; Vorab-Release `v0.37.1-kev.3-rc1` für die APK
- [x] SOF-49 (Hintergrund-Tasks anzeigen und beenden), dazu SOF-47/48 aus dem Security-Review
- [x] Release `v0.37.1-kev.3` (`2b28e7b7`, Run `release` grün), am 2026-12-05 von Kevin nach Prod promotet; SOF-15 bis 28, 32 bis 36, 38, 39, 47 bis 49 auf „Done“
- [x] Runde 4 (2026-12-05/06): SOF-56 bis 68, 70 bis 82, 92, 95, 98, 99 (Teil 1), 101 bis 103 auf Dev, „Bereit zum Testen“ (siehe Abschnitt „Runde 4“)
- [x] SOF-99 Teil 2 (App: Fork/Rewind/Branch, Datei-Upload, Ordner stummschalten, Hub-Einstellung)
- [x] GitHub Actions: GitHub hatte die Workflows auf dem Fork automatisch abgeschaltet („Workflows on this fork have been disabled“, nur in der Web-UI sichtbar). Kevin hat sie am 2026-12-06 wieder eingeschaltet. Robolectric-Tests scheitern in CI gelegentlich am Maven-Download (`MavenArtifactFetcher`); Rerun genügt
- [x] SOF-107 (App: Streaming, Force-Stop, Aufgaben, Stopp planen, Suche, Zitieren, Antwort-Navigation, Datei-Download, Markdown-Bilder, Teilen als Bild) und SOF-92-Nachbesserung (`session-alive` nicht mehr `volatile`): Vorab-Release `v0.37.1-kev.5-rc2` (`89449e8f`)
- [x] Nacharbeiten SOF-92 (Kontextanzeige nach `/clear`), SOF-112 (keine Fertig-Benachrichtigung bei gelesener Antwort, 2 s Wartezeit), SOF-113 (Usage-Limit-Warnung ist kein Antworttext), SOF-114 (Ordner ohne Git-Repo: Hinweis statt Fehler, App und Web); Release `v0.37.1-kev.5` (`1dda687c`, Run `release` grün), am 2026-12-07 von Kevin nach Prod promotet; SOF-56 bis 68, 70 bis 82, 92, 95, 98, 99, 101 bis 103, 107, 112 bis 114 auf „Done“
- [x] SOF-119 (Senden planen: bei vollem Weekly-Limit dessen Reset als Reset-Zeitpunkt, App und Web); Release `v0.37.1-kev.6` (`a3b9a39c`, Run `release` grün), von Kevin nach Prod promotet (gemeldet 2026-12-10); SOF-119 auf „Done“
- [x] Upstream-Sichtung 2026-12-10 (tiann/hapi bis `f19bab0f`, 0.37.3, offene Issues/PRs): SOF-128 bis 135 ohne 134-Ersatz-URLs auf Dev, „Bereit zum Testen“ (siehe Abschnitt „Upstream-Sichtung 2026-12-10“)
- [x] Release `v0.37.1-kev.7` (`e15615e7`, Run `release` 48645298528 grün, Binary + beide APKs) mit SOF-128 bis 135; von Kevin am 2026-12-12 nach Prod promotet, SOF-128 bis 135 auf „Fertig“
- [x] Runde 2026-12-14: SOF-144 bis 150, 152, 154, 156 auf Dev, „Bereit zum Testen“; SOF-143 „Declined“ (schon mit SOF-57 drin); Claude Code 2.1.347 auf Dev (siehe Abschnitt „Runde 2026-12-14“)
- [x] Release `v0.37.1-kev.8` (`364dd705`, Run `release` 49424077114 grün, Binary + beide APKs) mit SOF-144 bis 150, 152, 154, 156; auf Dev gebaut, `hapi-promote --dry-run` ok; SOF-152/156 per Playwright gegen Dev geprüft (Drop erzeugt den Chip, Filter im Menü); ersetzt durch kev.9 (nicht promotet)
- [x] SOF-160 (Chat scrollt nicht zuverlässig mit, Web und App) auf Dev, „Bereit zum Testen“ (siehe Abschnitt „SOF-160“)
- [x] Release `v0.37.1-kev.9` (`cfe85400`, Run `release` 50118217219 grün, Binary + beide APKs) mit kev.8-Inhalt plus SOF-160; von Kevin am 2026-12-17 nach Prod promotet und getestet; SOF-144 bis 150, 152, 154, 156, 160 auf „Fertig“
- [x] Release `v0.37.1-kev.10` (`7123b172`, Run `release` 51340114253 grün, Binary + beide APKs) mit SOF-165 bis 167; auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin am 2026-12-23 nach Prod promotet; SOF-165, 166, 167 auf „Fertig“
- [x] Release `v0.37.1-kev.11` (`04af81b8`, Run `release` 51472706958 grün) mit SOF-191; von Kevin am 2026-12-24 nach Prod promotet; SOF-191 auf „Fertig“
- [x] Release `v0.37.1-kev.12` (`78bc8265`, Run `release` 51651624677 grün, Binary + beide APKs) mit SOF-210 (Hub, Web, App); auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin am 2026-12-24 nach Prod promotet; SOF-210 auf „Fertig“
- [x] Release `v1.5.2` (`b56c047f`, Run `release` 53176232890 grün, Binary + beide APKs) mit allem aus `v1.5.1` und SOF-241 Nachtrag 3 (wartende Nachricht bearbeiten und löschen); auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin nach Prod promotet (festgestellt am 2027-01-02); SOF-241 auf „Fertig“
- [x] Release `v1.5.1` (`7fb47b3d`, Run `release` 52746893807 grün, Binary + beide APKs) mit allem aus `v1.5.0` und SOF-241 Nachtrag 2 (eingespeiste Nachricht gilt mit dem Start ihres Turns als bestätigt); auf Dev gebaut, `hapi-promote --dry-run` ok; nicht promotet, durch `v1.5.2` ersetzt
- [x] Release `v1.5.0` (`43999b30`, Run `release` 52736396480 grün, Binary + beide APKs) mit Laufzeit und Ausgabe von Hintergrund-Agents (Web und App, ohne Ticket); auf Dev gebaut, `hapi-promote --dry-run` ok; nicht promotet, durch `v1.5.1` ersetzt
- [x] Release `v1.4.1` (`94c39b1e`, Run `release` 52563975895 grün, Binary + beide APKs) mit SOF-241 Nachtrag („Sofort“ wirkt auch beim Nachdenken); auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin nach Prod promotet (festgestellt am 2026-12-30); SOF-241 auf „Fertig“
- [x] Release `v1.4.0` (`6ac2a34e`, Run `release` 52257525126 grün, Binary + beide APKs) mit SOF-242 (Uhrzeit an Claudes Zwischennachrichten, Web und App); auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin am 2026-12-28 nach Prod promotet; SOF-242 auf „Fertig“
- [x] Release `v1.3.0` (`fbd10382`, Run `release` 52156656292 grün, Binary + beide APKs) mit SOF-241 („Sofort“ an wartenden Nachrichten, Web und App); auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin am 2026-12-27 nach Prod promotet; SOF-241 auf „Fertig“
- [x] Release `v1.2.0` (`be16f459`, Run `release` 51966177696 grün, Binary + beide APKs) mit SOF-179 und allem aus v1.0.0 und v1.1.0; auf Dev gebaut, `hapi-promote --dry-run` ok; von Kevin am 2026-12-26 nach Prod promotet; SOF-153, 157, 158, 169 bis 176, 179, 180, 182, 186 bis 188, 230, 231 auf „Fertig“
- [x] Release `v1.1.0` (`79dfa9d8`, Run `release` 51962237441 grün, Binary + beide APKs) mit SOF-176, 180, 182, 186 bis 188 und allem aus v1.0.0; auf Dev gebaut, `hapi-promote --dry-run` ok; mit v1.2.0 in Prod
- [x] Release `v1.0.0` (`195a53a6`, Run `release` 51955199862 grün, Binary + beide APKs; erstes Release mit normaler Versionsnummer) mit SOF-153, 157, 158, 169 bis 175, 230, 231; auf Dev gebaut, `hapi-promote --dry-run` ok; mit v1.2.0 in Prod. Ab hier braucht Prod das neue `hapi-promote`, das alte nahm nur `v*-kev.*`
- [x] Claude Code 2.1.347 nach Prod: `scripts/claude-version.sh promote 2.1.347` (Kevin; am 2026-12-23 als erledigt festgestellt)
- [x] Claude Code 2.1.357 auf Dev seit 2026-12-23 (E2E 7/7), nach Prod: `scripts/claude-version.sh promote 2.1.357` (Kevin; am 2026-12-26 als erledigt festgestellt)
- [x] Live-Streaming der Claude-Antworten (SOF-58/SOF-107) wieder ausgebaut, auf Dev (2026-12-23, `428d635f`; Gate grün: typecheck, hub/cli/shared 0, web 8 Baseline, parity 49/49, E2E 7/7, `android` 51403955101 + `ci` 51403954969 grün; siehe Abschnitt „Live-Streaming ausgebaut“)

## Baseline (Stufe 0.1, 2026-12-04)

**Versionen:** Bun 1.4.4 · Claude Code 2.1.283 (npm-global, `~/.npm-global/bin/claude`) · HAPI 0.37.1 (Upstream, `/usr/local/bin/hapi`) · JDK Temurin 17.0.21 (`~/.local/share/jdk17`) · kein Android SDK lokal. Android-Builds laufen deshalb nur in GitHub Actions.

**Alte User-Dienste (Referenz für G7)**, erfasst mit `systemctl --user` und `XDG_RUNTIME_DIR=/run/user/1000`:

| Unit | ActiveState/SubState | UnitFileState |
|---|---|---|
| hapi-hub.service | active/running (MainPID 3183, seit 03:57:08) | enabled |
| hapi-runner.service | activating/auto-restart (Neustartschleife, über 300 Neustarts, Result=success) | enabled |

G7 vergleicht ActiveState/SubState-Klasse und UnitFileState. Der Runner war schon vor dem Umbau in einer Neustartschleife. Dieser Zustand ist die Referenz.

**Seit 2026-12-04 entfällt G7:** Kevin hat die alte Testinstallation nach der Prod-Einrichtung entfernen lassen (Units `hapi-hub`/`hapi-runner`, `~/.hapi`, `~/.local/share/hapi`, ohne Sicherung). Dabei lief noch ein verwaister Runner (`~/.local/share/hapi/hapi runner start-sync`, außerhalb der Unit gestartet) samt einem Session-Prozess; beide wurden beendet.

**Typecheck:** `bun run typecheck` grün (cli, web, hub, relay).

**Tests**, nacheinander ausgeführt:

| Paket | Ergebnis |
|---|---|
| cli (vitest) | 375 Dateien ok, 10 übersprungen · 6166 ok / 44 übersprungen / 0 rot |
| hub (bun test) | 2373 ok / 3 übersprungen / **1 rot**: `AcpVerifyProbe … joins augmented PATH with path.delimiter` (Cursor, vorher schon rot) |
| web (vitest) | 422 Dateien ok, **3 rot** · 5065 ok / **8 rot** / 1 expected-fail |
| shared (bun test) | 640 ok / 0 rot |
| relay (bun test) | 118 ok / 0 rot |

Die 8 roten Web-Tests waren schon vorher rot. Ursache ist die Locale `LANG=de_DE.UTF-8` dieser VM (Zahlenformat `437.396` statt `437,396`):
- `SystemMessage.test.tsx`: 2 Tests (common compaction information presentation)
- `SystemMessage.compact-summary-card.test.tsx`: 4 Tests (labels only available valid facts)
- `SessionExportDialog.test.tsx`: 2 Tests (large export confirmation)

Baseline-Fehlschläge insgesamt: **hub 1, web 8**. Für G2 zählen nur Fehlschläge außerhalb dieser Liste.

**Zeilenzahl ohne Tests** (`scripts/loc.sh`; nur getrackte Quelltexte ts/tsx/js/kt/swift/css/sql/sh/gradle/xml, ohne `*.test.*`, `*.spec.*`, `test/`, `tests/`, `androidTest/`, `fixtures/`, `corpus/`, `e2e/`):

| Verzeichnis | Zeilen vorher | Zeilen nachher (Stufe 7) |
|---|---|---|
| cli | 112 189 | 43 782 |
| hub | 51 111 | 36 109 |
| web | 115 094 | 97 460 |
| shared | 10 714 | 7 602 |
| android | 63 555 | 60 843 |
| ios | 64 995 | 0 |
| relay | 1 254 | 0 |
| website | 3 373 | 0 |
| **Summe** | **422 285** | **245 796** (−42 %) |

## Gate-Protokoll

| Stufe | G1 | G2 | G3/G4 | G5 | G6 | G7 |
|---|---|---|---|---|---|---|
| Release 1.5.2 (SOF-241 Nachtrag 3) | grün | seit SOF-241 Nachtrag 3 nur Versionssprung, Suiten lokal nicht erneut gelaufen, in `ci` grün | `1.5.2 (b56c047f05a0, clean, tag v1.5.2)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7; live: Zurückziehen bei laufendem Befehl und beim Textschreiben | `android` (Run 53176229506) + `ci` (Run 53176229529) + `release` (Run 53176232890) grün | unverändert |
| SOF-241 Nachtrag 3 (wartende Nachricht bearbeiten und löschen) | grün | hub 0 (1905 ok), cli 0 (2150 ok), shared 0 (427 ok), web 8 Baseline + `shiki-loader` und `SessionHeader.archive-delete` unter Fremdlast (einzeln grün); `gen:fixtures` ohne Drift | `1.5.1 (2b97c00821c2, clean)` auf Dev, Health ok | 7/7; live: Zurückziehen bei laufendem Befehl und beim Textschreiben (rund 25 ms, nie gelesen), Bearbeiten und Löschen im Browser geklickt; App nicht von Hand getestet | `android` (Run 53169772044) + `ci` (Run 53169772199) grün | unverändert |
| Release 1.5.1 (SOF-241 Nachtrag 2) | grün | cli 0 (2145 ok); hub/shared/web seit 1.5.0 bis auf die Versionsnummer unverändert, in `ci` grün | `1.5.1 (7fb47b3dcb57, clean, tag v1.5.1)` auf Dev, Health ok, `hapi-promote --dry-run` ok; live: mit „Sofort“ 0,2 s, ohne Klick beim Start des Turns bestätigt | 7/7 | `android` (Run 52746889004) + `ci` (Run 52746889056) + `release` (Run 52746893807) grün | unverändert |
| Release 1.5.0 (Hintergrund-Agents) | grün | seit dem Feature nur Versionssprung, Suiten lokal nicht erneut gelaufen, in `ci` grün | `1.5.0 (43999b304719, clean, tag v1.5.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `android` (Run 52736391771) + `ci` (Run 52736391809) + `release` (Run 52736396480) grün | unverändert |
| Hintergrund-Agents: Laufzeit und Ausgabe (ohne Ticket) | grün | hub 0 (1902 ok), cli 0 (2144 ok), shared 0 (427 ok), web 8 Baseline (4998 ok); `gen:fixtures` ohne Drift (vor dem Ausgabe-Teil gelaufen, danach in `ci` geprüft) | `1.4.1 (be65c1c368f7, clean)` auf Dev, Health ok | 7/7; live im Browser mit echtem Hintergrund-Agent (Laufzeit, Klick, Mitwachsen, Ende; Desktop und Handybreite) | `ci` (Run 52666324905) grün; `android` (Run 52666324751) erst rot, weil Robolectric seine Dateien nicht von Maven laden konnte, im zweiten Anlauf grün; App nicht am Gerät angesehen | unverändert |
| Release 1.4.1 (SOF-241 Nachtrag) | grün | seit SOF-241 Nachtrag nur Versionssprung, Suiten lokal nicht erneut gelaufen, in `ci` grün | `1.4.1 (94c39b1ef856, clean, tag v1.4.1)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `android` (Run 52563970982) + `ci` (Run 52563970928) + `release` (Run 52563975895) grün | unverändert |
| SOF-241 Nachtrag („Sofort“ beim Nachdenken) | grün | cli 0 (2143 ok); web nur Texte, betroffene Tests 67 ok; hub/shared unverändert, in `ci` grün | `1.4.0 (60e9287e4e00, clean)` auf Dev, Health ok | 7/7; live im Browser: Klick beim Nachdenken (Zeile weg nach 0,4 s, Antwort nach 1,6 s) und bei laufendem Befehl (0,8 s / 2,0 s, Befehl lief zu Ende) | `ci` (Run 52542015365) grün, kein Android-Code | unverändert |
| Release 1.4.0 (SOF-242) | grün | seit SOF-242 nur Versionssprung, Suiten lokal nicht erneut gelaufen, in `ci` grün | `1.4.0 (6ac2a34e417c, clean, tag v1.4.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `ci` (Run 52257520376) + `release` (Run 52257525126) grün; `android` (Run 52257520245) erst rot, weil Robolectric seine Dateien nicht von Maven laden konnte, im zweiten Anlauf grün | unverändert |
| SOF-242 (Uhrzeit an Zwischennachrichten) | grün | web 8 Baseline (4991 ok, `chat-rerender` danach angepasst und einzeln grün); `gen:fixtures` ohne Drift; hub/cli/shared unverändert, lokal nicht gelaufen, in `ci` grün | `1.3.0 (a25e744fcb16, clean)` auf Dev, Health ok | 7/7; live zusätzlich SOF-242 im Browser (Desktop und mobil) | `android` (Run 52229397938) + `ci` (Run 52229398038) grün; App nicht am Gerät angesehen | unverändert |
| Release 1.3.0 (SOF-241) | grün | shared 0 (427 ok), hub 15, cli 9 und web 2 Timeouts unter Fremdlast (Load um 20), alle betroffenen Dateien einzeln mit höherem Zeitlimit grün und in `ci` grün; web 8 Baseline; `gen:fixtures` ohne Drift; Versionssprung danach lokal nicht erneut getestet | `1.3.0 (fbd103820bf4, clean, tag v1.3.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7; live zusätzlich SOF-241 (wartende und eingereihte Nachricht, Klick im Browser) | `android` (Run 52156652727) + `ci` (Run 52156652759) + `release` (Run 52156656292) grün | unverändert |
| Release 1.2.0 (SOF-179, nur Web) | grün (web) | web 8 Baseline (4984 ok); übrige Pakete seit 1.1.0 bis auf die Versionsnummer unverändert, lokal nicht erneut gelaufen, in `ci` grün | `1.2.0 (be16f459261c, clean, tag v1.2.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7; live zusätzlich SOF-179 | `android` (Run 51965313281) + `ci` (Run 51965313260) + `release` (Run 51966177696) grün | unverändert |
| Release 1.1.0 (SOF-176, 180, 182, 186 bis 188) | grün | hub 0, cli 0 (2135 ok), shared 0, parity 49/49, web 8 Baseline (4958 ok); `gen:fixtures` ohne Drift; Playwright `chat-markdown-images` 9/9 (braucht Vite auf Port 5173) | `1.1.0 (79dfa9d8c0b3, clean, tag v1.1.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7; live zusätzlich SOF-176, 180, 182, 188 | `android` (Run 51962237267) + `ci` (Run 51962237316) + `release` (Run 51962237441) grün | unverändert |
| Release 1.0.0 (Runde 2026-12-26) | grün | hub 0 (1892 ok), cli 0 (2104 ok), shared 0 (427 ok), parity 49/49, web 8 Baseline + `shiki-loader` (auf dieser VM auch auf altem Stand einzeln rot, in `ci` grün); `gen:fixtures` ohne Drift. Nach dem letzten SOF-173-Fix lokal nur cli und parity erneut | `1.0.0 (195a53a6303d, clean, tag v1.0.0)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7; live zusätzlich SOF-171, 172, 173, 230, 231 | `android` (Run 51955199660) + `ci` (Run 51955199603) + `release` (Run 51955199862) grün; Instrumented-Tests laufen in CI nicht mit | unverändert |
| Release kev.10 (SOF-165 bis 167) | grün | unverändert seit SOF-166/167, nicht neu gelaufen | `0.37.1-kev.10 (7123b172cdc8, clean, tag v0.37.1-kev.10)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `android` (Run 51340110975) + `ci` (Run 51340110917) grün, `release` (Run 51340114253) grün | unverändert |
| SOF-167 (App: Datums-/Uhrzeit-Auswahl beim Planen) | n/a (nur Android) | n/a (nur Android) | n/a (nur Android) | n/a | `android` (Run 51147313616, mit neuem `DateTimePickerValuesTest`) + `ci` (Run 51147313804) grün; Instrumented-Test `ScheduleComposerTest` angepasst, läuft in CI nicht mit | unverändert |
| SOF-210 App-Teil (Subagent-Budget, Nachladen in der Prozess-Ansicht) | n/a (nur Android) | lokal `:core:protocol:test` 483 ok (neu `SubagentWindowTest`) | n/a (nur Android) | n/a | `android` (Run 51649587102, Unit-Tests, Lint, beide APKs) + `ci` (Run 51649587115) grün auf `faaac240` | unverändert |
| SOF-210 (Verlauf bei vielen parallelen Subagents) | grün | hub 0 (1865 ok), shared 0 (421 ok), web Baseline wie auf `main` (die übrigen Roten einzeln grün, Last-Timeouts), `gen:fixtures` ohne Drift; Skalentest mit der echten Session (34.627 Zeilen): `thread=all` 174 Seiten, erste 6 Seiten 12/0/0/0/0/0 Hauptzeilen, `thread=main` 8 Seiten à 200 | `0.37.1-kev.11 (6a0561c7115d, clean)` auf Dev, Health ok, Nachtrag im Hintergrund (9 ms) | 7/7 | n/a (kein Android-Code) | unverändert |
| SOF-191 (Limits nach dem Reset sofort neu abfragen) | grün | web 8 Baseline wie auf `main`; dazu unter Load 14–18 Timeouts in `SessionChat.fork-mode`, `SessionList.order`, `SessionList.directory-action`, `SessionList.needs-you` (5 s, erreichen die Quota-Komponente nicht); `AgentQuotaStatus` 20/20; hub/cli/shared unverändert, nicht neu gelaufen | `0.37.1-kev.10 (7903bb9f635a, clean)` auf Dev, Health ok | 7/7 | n/a (kein Android-Code) | unverändert |
| SOF-166 (Verlauf langer Sessions) | grün | web 8 Baseline (4824 ok); hub/cli/shared unverändert, nicht neu gelaufen. Playwright `history-load` 16/16 (lokal, Chromium 1259) | `0.37.1-kev.9 (b929a796f46a, clean)` auf Dev, Health ok | 7/7 | n/a (kein Android-Code) | unverändert |
| SOF-165 (`hapi task`, MCP `session_task`) | grün | hub 0 (1853 ok), cli 0 (2083 ok), parity 50/50 (Goldens: `--allowedTools` um `session_task` ergänzt); shared/web unverändert, nicht neu gelaufen | `0.37.1-kev.9 (3b1567bb71f9, clean)` auf Dev, Health ok | 7/7, dazu Erinnerungs-Test auf Dev (MCP-Add, CLI add/list/rm, archivierte Session wird geweckt) | n/a (kein Android-Code) | unverändert |
| SOF-160 (Mitscrollen Web + App), Release kev.9 | grün | web 8 Baseline (4824 ok); hub/cli/shared unverändert, nicht neu gelaufen | `0.37.1-kev.9 (cfe8540052bd, clean, tag v0.37.1-kev.9)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `android` (Run 50116753168) + `ci` (Run 50116753150) grün, `release` (Run 50118217219) grün | unverändert |
| Runde 2026-12-14 (SOF-144 bis 156), Claude Code 2.1.347 | grün | hub 0 (1851 ok), cli 0 (2064 ok), shared 0 (423 ok), web 8 Baseline | `0.37.1-kev.7 (3f6860e9029e, clean)` auf Dev, Health ok | 7/7 (vor und nach dem Deploy, beide mit 2.1.347) | n/a (kein Android-Code) | unverändert |
| Upstream-Sichtung (SOF-128 bis 135) | grün | hub 0 (1846 ok), cli 0 (2060 ok), shared 0 (423 ok), web 8 Baseline | `0.37.1-kev.6 (47be6b982083, clean)` auf Dev, Health ok | 7/7 | `android` (Run 48640258143, nach Fix `47789ac6`: fehlendes `cachedDetailIds`) + `ci` (Run 48640258236) grün | unverändert |
| Release kev.6 (SOF-119) | grün | web 8 Baseline + 1 Flake (`shiki-loader`); hub/cli/shared unverändert, nicht neu gelaufen | `0.37.1-kev.6 (a3b9a39cc231, clean, tag v0.37.1-kev.6)` auf Dev, Health ok, `hapi-promote --dry-run` ok | 7/7 | `android` (Run 48141623618, 2. Versuch nach Maven-Download-Fehler) + `ci` (Run 48141623578) grün | unverändert |
| Release kev.5 (SOF-92, 112 bis 114) | grün | hub 0 (1846 ok), cli 0 (2055 ok), shared 0 (423 ok), web 8 Baseline | `0.37.1-kev.5 (5a578226d46c, clean)` auf Dev, Health ok | 7/7 | `android` (Run 47893963301) + `ci` (Run 47896385070) grün | unverändert |
| SOF-47/48 (Security-Review) | grün | hub 0 (1630 ok), cli 0 (1916 ok), shared 0 (411 ok), web 8 Baseline + 1 Flake (`shiki-loader`) | `0.37.1-kev.3 (5a62b24cac97, clean)` auf Dev, Health ok | 7/7 (neu: JWT nach Logout tot); live: 413 bei 1 MB, Namespace `/` abgelehnt, Log geschwärzt, TOTP-Durchlauf 9/9, per Playwright mit virtuellem Authenticator Passkey anlegen und damit anmelden | `android` (Run 47517466798) + `ci` (Run 47517466796) grün | unverändert |
| SOF-14 (Runde 3) | grün | hub 0 (1609 ok), cli 0 (1914 ok), shared 0 (411 ok), web 8 Baseline + 1 Flake (`shiki-loader`) | `0.37.1-kev.3 (f433a3c2825e, clean, tag v0.37.1-kev.3-rc1)` auf Dev, Health ok | 6/6; per Playwright: Archiv-Menü mit Stummschalten, Planen-Dialog mit eigener Dauer und Reset-Knopf | `release` (Run 47485344797), `android` + `ci` grün; Vorab-Release mit beiden APKs | unverändert |
| SOF-14 (Runde 1) | grün | hub 0 (1602 ok), cli 0 (1914 ok), shared 0 (411 ok), web 8 Baseline | `0.37.1-kev.2 (e20d996de6c4, clean)` auf Dev, Health ok | 6/6; dazu per API: Ordner-Anweisung kommt bei Claude an, Standardaufwand im Katalog, laufende Session löschen; per Playwright: Terminal, Einstellungen, Formular, ⋯-Menü, Archiv, Ordner löschen, Tool-Dialog | `android` + `ci` grün (Runs 47451087952, 47451087894) | unverändert |
| 7 / Release | grün | hub 0 (1589 ok), cli 0 (1907 ok), shared 0 (410 ok), web 8 Baseline, parity 49/49 | `0.37.1-kev.1 (e3f39d9598ff, clean, tag v0.37.1-kev.1)` vom sauberen Tag-Stand, Health ok | 6/6 | `release` grün (Run 47394792896), `android` + `ci` grün; `hapi-promote --dry-run v0.37.1-kev.1` gegen das Dev-Release ok (Pfade per Umgebung im Scratch, Health gegen 3007) | unverändert; Dev-Hub und -Runner laufen |
| 6 | grün (nur Android/Workflow geändert, übrige Suites wie Stufe 5) | wie Stufe 5 | `47db22406ab1, clean`, Health ok | 6/6 | `android` grün (Run 47389655964, beide Flavors + Lint), `ci` grün; Release-Testlauf `v0.37.1-kev.0-rc1` grün (Run 47390675290): Binary + sha256 ok, `de.techkev.hapi`/`.dev` signiert mit dem Fork-Keystore (Zertifikat geprüft), Release und Tag danach gelöscht | unverändert |
| 5 | grün | hub 0 (1589 ok), cli 0 (1910 ok), shared 0, web 8 Baseline + 1 Flake (`shiki-loader`), parity 49/49 | `de5b1dccc76e, clean`, Health ok | 6/6 mit Dev-Konto; `POST /api/auth` mit CLI-Token abgelehnt | `android` grün (Run 47388071951), `ci` grün | unverändert |
| 4 | grün | hub 0 (1579 ok), cli 0 (1908 ok), shared 0, web 8 Baseline, parity 49/49 (Goldens neu: kürzerer Prompt, weniger Tools) | `3f443a26f386, clean`, Health ok | 6/6 | `android` grün (Run 47381387732), `ci` grün | unverändert |
| 3 | grün | hub 0 (1721 ok), cli 0 (2198 ok), shared 0 (498 ok), web 8 Baseline + 1 Flake (`shiki-loader`, einzeln grün), parity 49/49 (Goldens neu erzeugt) | `3212e8266590, clean`, Health ok | 6/6 | `android` grün (Run 47372007395) | unverändert |
| 2 | grün | hub 0 (2248 ok), cli 0 (6172 ok), shared 0, web 8 Baseline + 1 Flake (`shiki-loader` nur im Volllauf, einzeln grün, Ursache: Lockfile-Neuauflösung von `@shikijs/*` nach Entfernen der Workspaces), parity 49/49 | `4dd65d5df320, clean`, Health ok (Units ohne `--no-relay`) | 6/6 | n/a | unverändert |
| 1 | grün | cli 0, hub 0, web 8 (Baseline), shared/relay 0, parity 49/49 | `0.37.1-kev.0 (6cab1bbda962, clean)`, Health ok | 8/8 inkl. **3 Resumes hintereinander** (APFELBAUM jedes Mal), Fork, `/clear` | n/a | unverändert |
| 0 | grün | keine neuen Fehlschläge: cli 1 Timing-Flake (`sessionScanner` 3,5-s-Fenster unter IO-Last, einzeln grün), hub 0 (Cursor-Flake diesmal grün), web 8 (Baseline), shared/relay 0, parity 49/49 | Build sauber (`0.37.1-kev.0`, `91ae5354` und Folgecommits), Health ok (erster Start brauchte 180 s wegen IO) | a–c ok (Lauf 1), e (Fork nach dem ersten Turn) und d (`/clear` → UNBEKANNT) ok (Lauf 2 mit `--session`) | n/a | unverändert |

**`ci`-Workflow:** war seit Stufe 0 rot (fehlendes PowerShell-Image für `windowsProcessTree.pwsh.test.ts`, ab `stage-2` zusätzlich der Tag-Fehler unten). Seit `66941cb3` zieht `ci.yml` das Image vor den Tests, `ci` ist damit grün (Run 47373027999).

**Hinweis zum Tag `stage-2`:** Er zeigt auf `6c11a164` („record gate 2“). Dieser Commit enthält versehentlich 474 schon gestagte Löschungen aus der begonnenen Stufe 3 (ohne die zugehörigen Code-Änderungen). Aus Git gebaut ist `stage-2` deshalb nicht konsistent (`ci` dort rot: fehlende Shared-Module). Gate 2 lief gegen `4dd65d5d` (Build `4dd65d5df320`, clean), das ist der Bezugspunkt für Stufe 2. Ein Umschreiben des Tags ist ein Force-Push und daher ausgeschlossen. Ab `stage-3` ist der Stand wieder konsistent. Vor Doku-Commits prüfe ich jetzt `git diff --cached --stat`.

**Umgebung:** Die Root-Platte der VM hängt zeitweise (IO-Pressure ca. 95 %, `jbd2`/Flush-Worker blockiert). Builds, Tests und Commits dauern dann ein Vielfaches. Zeitkritische Tests (feste Timeouts) können deshalb flaky sein. Kevin hat das am Nachmittag des 2026-12-04 auf Host-Seite angegangen, seitdem sollte es deutlich seltener auftreten.

**Claude-Kontingent:** Die E2E-Läufe verbrauchen das 5-Stunden-Kontingent des Kontos (Stand 98 %, Reset 07:20). Das Skript hat deshalb `--session <id>`, um einzelne Schritte nachzuholen.

## Entscheidungen

- **Versionsschema (seit 2026-12-26, Kevin):** normales Semver ab `1.0.0`: Patch für Fixes, Minor für neue Funktionen, Major für Änderungen, bei denen Kevin von Hand etwas umstellen muss. `-rcN` ist ein Vorab-Release. Die Nummer gehört dem Fork und sagt nichts über den Upstream-Stand. Vorher `0.37.1-kev.N` (kev.0 bis kev.12); diese Tags bleiben für `hapi-promote` gültig. Im Klon liegen auch Upstream-Tags `v0.x`: Tags nur einzeln pushen, nie `--tags`. `remote.upstream.tagOpt=--no-tags` verhindert, dass ein künftiges Upstream-`v1.0.0` mit unserem kollidiert. Die Version steht in `cli/package.json`, `shared/src/buildInfo.ts` und `android/app/build.gradle.kts`.
- **`hapi --version`** gibt `hapi version: <v> (<hash12>, clean|dirty[, tag <t>])` aus, bei Läufen aus dem Quelltext `(source)`. Die Werte setzt `bun build --define` in `cli/scripts/build-executable.ts`. Der Git-Zustand wird vor allen Build-Schritten gelesen, generierte Dateien sind gitignored. Als Tag zählt nur ein Tag, der genau auf HEAD zeigt, `v<version aus cli/package.json>` hat Vorrang.
- **`build-info.json`** liegt neben der Binärdatei: `version, gitHash, dirty, tag, target, file, sha256, builtAt`.
- **Dev-Release-Verzeichnis:** `<version>-<hash>`. Dirty-Builds bekommen zusätzlich `-dirty-<zeitstempel>`, damit sie saubere Releases nie überschreiben. Promoten lassen sie sich ohnehin nicht.
- **Runner unter systemd:** zusätzlich `HAPI_DISABLE_VERSION_HANDOFF=1`, weil `deploy-dev.sh` bzw. `hapi-promote` den Runner explizit neu startet. Ein mtime-basierter Selbst-Handoff unter systemd würde mit dem Supervisor konkurrieren.
- **`hapi-promote <release>`** akzeptiert den Verzeichnisnamen (`1.0.0-<hash>`) oder einen Tag (`v1.0.0`). Ein Tag wird zum neuesten sauberen Dev-Build mit diesem Tag aufgelöst. Der Prod-Release-Name ist der Dev-Verzeichnisname. `previous` ist ein Symlink für `--rollback`.
- **`--rollback`** stellt das Backup wieder her, das beim Verlassen der vorherigen Version entstanden ist, weil dieses Schema zur alten Binärdatei passt. Vorher sichert es den aktuellen Stand als `*-pre-rollback.tar.gz`.
- **Erster Promote ohne Konto:** Der Hub startet und `/health` antwortet auch ohne Admin-Konto (Stufe 5 sorgt dafür). Das Konto wird danach mit `hapi setup` angelegt.
- **Prod-Hub-Härtung:** siehe `ops/systemd/hapi-prod-hub.service`, `systemd-analyze security` ergibt 1.3. `MemoryDenyWriteExecute` bleibt aus (Bun-JIT). Die Prod-Runner-Unit ist bewusst nicht gesandboxt, Begründung in `ops/README.md`.
- **Workflows:** Die Actions sind auf Commit-SHAs gepinnt (checkout v7.0.1, setup-bun v2.2.0, setup-java v6.3.0, setup-gradle v6.4.1, upload-artifact v7.0.2, download-artifact v8.0.2). Das GitHub-Release legt `gh release create` an, ohne Fremd-Action. `android.yml` baut bis Stufe 6 `assembleDebug`, ab Stufe 6 (Flavors) `assembleDevDebug`.
- **Asset-Namen** (stabil, für Obtainium): `hapi-linux-x64`, `hapi-linux-x64.sha256`, `hapi-linux-x64.build-info.json`, `hapi-android.apk`, `hapi-android-dev.apk`.
- **shellcheck** v0.10.0 liegt portabel unter `~/.local/bin/shellcheck` (ohne sudo).
- **E2E (G5):** `scripts/e2e/dev-e2e.ts` läuft gegen `http://127.0.0.1:3007`. Die Sessions arbeiten in `~/projekte-dev/e2e/<lauf>`. Ein bestandener Lauf löscht seine Sessions, das Lauf-Verzeichnis und Claudes Transkripte (`~/.claude/projects/-home-kevin-projekte-dev-e2e-*`) wieder, `--keep` behält sie. Ein fehlgeschlagener Lauf bleibt zum Debuggen liegen. `--cleanup` entfernt alle Reste unter `~/projekte-dev/e2e`.
- **Dev im LAN (2026-12-04, auf Kevins Wunsch):** `/etc/hapi/dev.env` hat `HAPI_LISTEN_HOST=0.0.0.0` und `HAPI_PUBLIC_URL=http://192.168.0.221:3007`, damit die Dev-UI vom PC ohne SSH-Tunnel erreichbar ist. Das ist Klartext-HTTP im LAN, Web-Push/PWA brauchen weiterhin `localhost` oder HTTPS. Sicherung der vorherigen Datei: `~/hapi-secrets/dev.env.bak-20261204`.

- **Deutsche Übersetzung (2026-12-04):** Web `web/src/lib/locales/de.ts` und Android `values-de/strings.xml`. Im Web fehlen bewusst die Keys entfernter Features (Codex-/Pi-/OpenCode-/Cursor-Import, Voice), dort greift der englische Fallback. Android ist vollständig, weil Lint `MissingTranslation` prüft. Neue Web-Keys gehören in `en.ts` und `de.ts`. Ansprache: „du“, „Rechner“ für machine, „Entwürfe“ für Scratchlist.

## 1.1 Texte, die HAPI an Claude anhängt

Der Auftrag „Co-Authored-By: HAPI / via [HAPI](https://hapi.run)“ und `shouldIncludeCoAuthoredBy` sind entfernt. Für Attributionen gilt damit allein Claudes eigene Einstellung `includeCoAuthoredBy`. Die Parity-Goldens sind angepasst (15 Dateien, 17 Vorkommen).

Was HAPI weiterhin anhängt (`--append-system-prompt`, `cli/src/claude/utils/systemPrompt.ts`):
1. **Titel** (`modules/common/titleInstruction.ts`): Den Chat-Titel einmal mit `mcp__hapi__change_title` setzen und nur umbenennen, wenn sich das Ziel wesentlich ändert.
2. ~~Session-Zitate/Peers~~: in Stufe 4 entfernt.
3. **Session-Jobs** (`modules/common/sessionJobInstruction.ts`): `hapi job run` standardmäßig nicht nutzen, nur für Prozesse, die den Turn überleben müssen.
4. **Session-Zusammenfassung** (`modules/common/sessionSummaryInstruction.ts`): nur bei aktivem Opt-in (`HAPI_SESSION_SUMMARY_CONTRACT` bzw. Hub-Einstellung), Default aus. Verlangt eine `AGENT_NOTIFY_SUMMARY`-Schlusszeile für Push-Texte.
5. Pro Nachricht kann `meta.appendSystemPrompt` den Text ersetzen (`runClaude.ts`). Das ist ein Mechanismus, kein fester Text.

Zusätzlich gibt es die Tool-Beschreibungen der HAPI-MCP-Tools (`startHappyServer.ts`), zum Beispiel `change_title`, `session_job`, `session_waiting`, `display_*` und `link_pr` (nur mit GitHub-PR-Awareness).

## 1.2 Ausgehende Verbindungen

Gefundene externe Ziele, Stand nach 1.2. Ohne ausdrückliche Konfiguration geht nichts davon nach außen:

| Ziel | Wo | Default vorher | Default jetzt |
|---|---|---|---|
| `relay.hapi.run` (tunwg), `app.hapi.run` (CORS/QR/Redirect) | hub `startHub.ts`, `tunnel/` | nur mit `--relay` | unverändert nur mit `--relay`, Stufe 2 entfernt es |
| `push.hapi.run` (Android) | hub `fcm/androidPushConfig.ts` | **Relay, wenn keine FCM-Datei gesetzt war** | `off`, wenn keine FCM-Datei gesetzt ist; Relay nur explizit, Stufe 2 entfernt es |
| `push.hapi.run` (iOS) / `api.push.apple.com` | hub `push-ios/iosPushConfig.ts` | **Relay** | `off`, Stufe 2 entfernt es |
| `fcm.googleapis.com`, `oauth2.googleapis.com` | hub `fcm/` | nur mit Service-Account | unverändert (gewollt: direktes FCM) |
| Web-Push-Endpunkte der Browser | hub `push/pushService.ts` | nur für abonnierte Browser | unverändert (gewollt) |
| `api.telegram.org`, `telegram.org/js/...` | hub `telegram/`, web `useTelegram.ts` | nur mit Bot-Token bzw. in Telegram | Stufe 2 entfernt es |
| `sctapi.ftqq.com` (ServerChan) | hub `serverchan/` | nur mit SendKey | Stufe 2 entfernt es |
| OpenAI, Deepgram, Groq, ElevenLabs, Gemini Live, DashScope | hub `web/routes/voice.ts`, `server.ts` | nur mit API-Keys | Stufe 4 entfernt es |
| Title/Translation-Provider | hub `sync/titleSuggestion.ts`, `inputTranslation.ts` | nur mit `HAPI_*_PROVIDER_*` | unverändert (opt-in) |
| `cdn.jsdmirror.com`, `cdn.jsdelivr.net` (Nerd Font für das Terminal) | web `lib/terminalFont.ts` | **automatisch beim Öffnen des Terminals** | entfernt: lokale Nerd Fonts oder System-Monospace |
| Links `hapi.run`, `hapi.run/docs`, `hapi.run/#apps`, App-Store/Play | web About/Login/Promo, Android Privacy-Link | nur Links (kein Abruf) | Stufe 2 (Promo) und Stufe 6 (Android) entfernen sie |
| `auth.hapi.run` (Passkey-RP) | shared/web/android | nur bei Passkey-Nutzung | Stufe 2 entfernt es |

Die CLI spricht nur mit dem eigenen Hub (`HAPI_API_URL`). Telemetrie, Analytics oder Update-Checks gibt es nicht.

## 1.3 Resume-Guard (Upstream #1933)

PR #1934 diente nur als Referenz (lokaler Branch `pr-1934`), es gab keinen Cherry-Pick. Eigene, schmalere Umsetzung:
- `AgentSessionBase.onSessionFound` ruft das überschreibbare `handleSessionFound` auf. Standard ist `adoptSessionId` wie bisher, `notifySessionFound` informiert die Listener.
- `claude/Session` setzt beim Prozessstart einen Guard auf die angeforderte Resume-ID (`sessionId` oder `--resume <id>`). Bei `--fork-session` oder einer Rewind-Grenze beim Start wird nicht geschärft.
- Meldet Claude eine andere ID B, prüft `claudeResumeGuard.decideResumeGuard`, ob B Nachrichten-UUIDs aus Transkript A übernimmt (eine legitime Rotation mit Verlauf):
  - **Ja:** B wird normal übernommen, A landet in der History.
  - **Nein:** `metadata.claudeSessionId` bleibt A, B kommt in `claudeSessionIdHistory` (der Hub ordnet B weiter dieser Session zu). Der laufende Prozess folgt B, und es gibt ein sichtbares Session-Event (`type: message`). Wird dieselbe B erneut gemeldet, passiert nichts weiter.
- Fork (`forkedFrom` bzw. `--fork-session`), Rewind (`metadata.claudeRewind`) und `/clear` (remote über `clearSessionId`, lokal im Hook `source=clear`) entschärfen den Guard. Danach werden neue IDs normal übernommen.
- **Grenze:** Der Guard gilt nur für den ersten Resume eines Prozesses, also den Pfad Reopen/Resume vom Hub. Turns, die nach einem Mismatch in B laufen, sind beim nächsten Resume nicht dabei, weil dann A fortgesetzt wird. Das Event weist darauf hin.
- Tests: `cli/src/claude/session.resumeGuard.test.ts` (10 Fälle).

## Stufe 2: Randmodule entfernt

Die Kartierung lief per Subagent, siehe Abschnitt „Kartierung“ unten. Was entfernt wurde:
- **iOS:** `ios/`, `hub/src/push-ios` (APNs), iOS-Plattform in `/api/devices/register` (nur noch `phone`/`wear`), pbxproj in den Release-Skripten. Alte `fcm_devices`-Zeilen mit `platform='ios'` bleiben in der DB und werden nie ausgewählt.
- **Relay/Tunnel:** `relay/`, `hub/src/tunnel`, tunwg (Download-Skript, `shared/tools/tunwg`, eingebettete Assets in der CLI), `--relay`/`--no-relay`, die Relay-Startseite und die QR-Codes im Hub, `HAPI_RELAY_*`, `HAPI_OFFICIAL_WEB_URL`. Unbekannte Flags ignoriert `hapi hub` weiterhin, `--no-relay` in den Units schadet also nicht. Ab Stufe 2 steht es nicht mehr in den Units.
- **Benachrichtigungen:** Telegram (Bot, initData-Login, `/api/bind`, Web-Mini-App-Code) und ServerChan sind raus. WxPusher, WeCom und QQ gab es im Code nicht. Die `users`-Tabelle bleibt, ihr Code ist entfernt. Alte Keys in `settings.json` werden ignoriert und bleiben in der Datei stehen.
- **Push-Relay:** `hub/src/push-native`, `androidRelayService`. `HAPI_ANDROID_PUSH` kennt nur noch `auto|fcm|off`, wobei `auto` FCM bedeutet, wenn ein Service-Account gesetzt ist, sonst off.
- **Passkeys:** `shared/src/passkey.ts`, Hub-Routen, Web-UI, Passkey-Site, `@simplewebauthn/*`. Die Tabelle `passkey_credentials` bleibt; `PASSKEY_CREDENTIALS_TABLE_SQL` braucht die Migration v35→v36 weiterhin. **Ausnahme Android:** Die Passkey-UI der App wird erst in 5.6 entfernt, zusammen mit dem Umbau von Login und Pairing. Es sind dieselben Screens; die Hub-Seite ist schon weg.
- **website/ und Docs-Site:** `website/`, `docs/.vitepress`, `docs/package.json`, `docs/public`, `build:site`. `docs/` ist reines Markdown. Gelöscht wurden außerdem `native-apps.md`, `why-hapi.md`, `faq.md`, `privacy.md`, `index.md`, die Scroll-Profile und die Performance-JSON. `notifications.md` ist für den Fork neu geschrieben. Den Rest der Doku überarbeitet 7.2.
- **Promo:** `nativeAppPromo` samt Button, Sheet und Store-Links. Der About-Link zeigt jetzt auf das Fork-Repo.
- **Web-Login** bis Stufe 5: nur Token-Login (`accessToken`). Telegram-, Bind- und Passkey-Modi sind raus.

## Stufe 3: Nur noch Claude Code

**Entfernt:** Codex, Cursor, OpenCode, Grok, Kimi, Copilot, Antigravity (agy), Pi, DSH und die Gemini-Reste.
- **CLI:** `src/{codex,cursor,opencode,grok,kimi,copilot,agy,pi,dsh}`, das ACP-Backend, die Agent-Auswahl (`selectAgent`, `AgentPicker`), `agentCommandOptions`, die Importe lokaler Transkripte (bleibt nur `claude`), die Quota-Probes (nur noch Claude) und der Cursor-Prewarm bzw. die Codex-Startup-Recovery im Runner. `hapi` ohne Argumente startet Claude. Der Runner baut Startargumente nur noch für Claude (`buildCliArgs` wirft für andere Agenten). Die alten Befehle (`hapi codex`, `hapi cursor` usw.) sind Grabsteine: Sie brechen mit „… is not supported by this HAPI build (Claude Code only)“ ab, statt still als Claude zu laufen.
- **Hub:** `codexExtras`, `cursor/` (ACP-Probe, Legacy-Migrator), Auto-Bridge für Modellfehler, die agentenspezifischen Modell-Routen der Maschinen, die Import-/Sync-Routen für Codex, Pi und Cursor. `spawnSession` hat kein `collaborationMode`/`copilotAgentMode` mehr. Es gibt nur noch die lokale Claude-Session-Quelle. Die Routen für Modell und Effort nehmen Änderungen nur noch für Claude (oder Sessions ohne Flavor) an; `model-reasoning-effort` (Codex-Konzept) antwortet immer mit 400, Web-Client-Rest räumt 7.1 ab. Steering ist nur noch für Claude erlaubt. Die OpenCode-Drain-Route `/cli/sessions/:id/prepare-stop` und ihr Aufruf im Runner sind raus, der Runner beendet Sessions direkt.
- **Shared:** `Flavors = { claude }`. Codex-Transkript, Cursor-SKU, AGY-Modelle und Pi-Thinking-Level sind raus, ebenso die Gemini/AGY-Presets und `autoBridgeTransientModelErrors`. `copilotModes` bleibt, weil alte Metadaten damit noch geparst werden.
- **Web:** Die Modell- und Effort-Auswahl in `SessionChat`/`HappyComposer` gibt es nur noch für Claude, die Codex/Pi-Abschnitte im Sheet, Sync-Aktionen, Codex-Plan-Footer, Cursor-Reopen-Sperre und die Auto-Bridge-Einstellung sind raus.
- **Android:** `AgentFlavor.CREATABLE = [Claude]`. Die New-Session-UI bietet damit nur noch Claude an, Entwürfe mit anderen Agenten werden beim Laden auf Claude umgestellt. Die Tests für das Anlegen anderer Agenten sind entfernt. Die übrigen Android-Reste (Codex-Plan-Aktionen, Codex/Grok/Copilot-Felder im New-Session-Formular, Pi/Codex-Import) räumt 6.6 mit dem UI-Umbau ab, weil sie ohne Hub-Routen ohnehin tot sind.

**Alte Sessions (Grenze 4):** `isRunnableFlavor`/`isRemovedFlavor` in `shared/src/flavors.ts`. Als startbar gilt `claude` oder ein fehlender Flavor (sehr alte Sessions). Im Hub prüft `hub/src/sync/flavorGate.ts` vor Resume, Reopen, lokalem Resume, Fork, Fork-Vorschau, Rewind und Branch und liefert `flavor_removed` (HTTP 409). Liste, Nachrichten und Export funktionieren unverändert. `getFlavorLabel` kennt die alten Namen weiterhin für die Anzeige. Im Web zeigt eine inaktive Session mit entferntem Flavor den Hinweis `session.inactive.flavorRemoved`; Fortsetzen, Reopen und Fork sind ausgeblendet. Tests: `hub/src/sync/legacyFlavorGate.test.ts`, `web/src/lib/sessionResume.test.ts`.

**Tests:** Tests, die nur entfernte Agenten prüften, sind mit entfernt. Tests mit gemischten Fixtures laufen jetzt mit `claude` (z. B. SessionList-Fork, Steering, Archiv). Die Peer-Tests (`pingPeer`, `spawnPeer`) sind nur so weit angepasst, dass sie grün sind; die Module selbst entfernt Stufe 4. Die Parity-Goldens (`cli/src/parity/corpus/*/golden.ts.json`) und `shared/fixtures/catalogs/modes.json` sind neu erzeugt, weil sich die Liste der RPC-Methoden bzw. der Flavors geändert hat.

**Toter Rest (räumt 7.1 bzw. 6.6 ab):** Web: Listen-Fork in `SessionList` (nur Codex meldete `forkCurrent`), `setModelReasoningEffort`/`collaborationMode` in `useSessionActions`, `codexStatusLabels`/`codexSlashCommands`-Zweige für andere Flavors. Hub: `prepareOnly`/`preparationLease` in `rpcGateway.killSession` (nur für die OpenCode-Drain-Route). CLI: `prepareSessionStop` im Runner ist ein No-op, `utils/isLinkedGitWorktree`. Android: Codex-Plan-Aktionen und agentenspezifische Felder im New-Session-Formular.

**Datenbank:** keine Migration. Spalten und Tabellen der entfernten Agenten (z. B. Codex-Thread-IDs in den Metadaten) bleiben unangetastet.

## 4.1 Kartierung der Flotten-Funktionen (Stand `stage-3`)

| Funktion | Dateien | Abhängigkeiten / Verflechtung | Datenbank |
|---|---|---|---|
| **Peers** (`list_peers`, `inspect_peer`, `ping_peer`, `spawn_peer`; `archive_peer` und `search_peers` gibt es im Code nicht) | CLI: MCP-Tools in `claude/utils/startHappyServer.ts`, `modules/common/peerTools.ts`, `modules/pingPeer/*`, `modules/spawnPeer/*`, Befehle `pingPeer`, `inspectPeer`, `spawnPeer`, `setMode` (+ Registry); Hub: `config/peerSpawnDefaults.ts`, Peer-Defaults in `routes/machines.ts` und `routes/hubSettings`; Shared: `peerSpawnDefaults.ts`, `peerParentStamp`; Web: Peer-Defaults in `routes/settings/general.tsx`, `NewSession/preferences.ts`; Android: keine Peer-UI außer Mentions | `modules/activity/activity.ts` nutzt die HTTP-Helfer aus `pingPeer` (Token, JWT, Header) → werden nach `modules/common/hubHttp.ts` verschoben. Jeder Maschinen-Spawn liest `peerSpawnDefaults` (Agent, Permission, Modell) → wird auf feste Claude-Defaults reduziert | keine Tabelle; Key `peerSpawnDefaults` in `settings.json` bleibt stehen |
| **Citation-Steer** | `shared/src/sessionCitation.ts` (Steer-Text), `cli/src/claude/utils/systemPrompt.ts`, Web `lib/sessionReference.ts` (Steer-Suffix), Composer-@Mentions (Web `HappyComposer`, Android `Mentions.kt`) | Steer verweist auf `inspect_peer`. `extractSessionCitationIds`/`normalizeSessionIdPrefix` nutzt auch die Session-Suche → bleiben | keine |
| **Session-Gruppen** | Hub: `groupLeaderId` in `routes/machines.ts`, `syncEngine` (Spawn-Arg `groupLeaderId`), `sessionCache.transferGroupMembership`; Web: `lib/sessionGroups.ts`, `DissolveGroupDialog`, Gruppen-Code in `SessionList` | nur über `spawn_peer` entstanden | Feld `groupLeaderId` in `sessions.metadata` (JSON) bleibt |
| **Boards** | nicht vorhanden (nur der AGY-`/swarm`-Befehl, Rest in `shared/src/slashCommands.ts`) | – | – |
| **Work-Graph / Work-Ads / A2A** (dasselbe: A2A-RFC Layer 1) | Hub: `routes/workGraph.ts`, `store/workGraph.ts`, `store/workGraphStore.ts`, `sync/workGraphNotifyIngest.ts`, Aufrufe in `syncEngine`, `sessionCache`, `startHub.ts` (Principal), Capability `workGraph` in `server.ts`; Shared: `workGraph.ts`; Web: Typen in `types/api.ts`; Android: Typen in `ApiResponses.kt` | `AGENT_NOTIFY_SUMMARY` bleibt (Push nutzt es), nur die Work-Ad-Ableitung fällt weg | `events`, `event_links` bleiben (Migration v22→v23) |
| **Voice-Assistent** | Hub: `routes/voice.ts`, `qwenProxyHandler.ts`, Gemini-Proxy + WS-Upgrade in `server.ts`, `voiceSystemPromptParam.ts`, `config/providerCredentials.ts`, Voice-Keys in `settings.ts`; Shared: `voice.ts`, `voicePersonality.ts`, `voicePickerCatalog.ts`, `voicePromptLayers.ts`; Web: `realtime/**`, `api/voice.ts`, `routes/settings/voice.tsx`, Voice-Hooks und -Libs, Verflechtung in `App.tsx`, `router.tsx`, `SessionChat`, `HappyComposer`, `ComposerButtons` | npm: `@elevenlabs/client`, `@elevenlabs/react` | keine; Provider-Keys in `settings.json` bleiben stehen |
| **Diktat-Provider** | Web: `hooks/useDictation.ts`, `useRealtimeDictation.ts`, `useVoiceInputPreferences.ts`, `lib/dictationSend.ts`, `lib/composerDictateShortcut.ts`, `components/settings/transcriptionProviders.ts`, `TranscriptionProviderOnboard.tsx`; Hub: `/voice/transcription*`; Android: `Dictation.kt`, `MediaRecorderDictation.kt`, `RECORD_AUDIO` im Manifest, Composer-Button | hängt an denselben Hub-Routen und Provider-Keys wie Voice | keine |

**Plan 4.2:** Peers samt Citation-Steer, Gruppen, Work-Graph, Voice und Diktat komplett aus CLI, Hub, Web, Shared und Android entfernen. Datenbank-Tabellen und alte `settings.json`-Keys bleiben. Der Hub ignoriert unbekannte Settings-Keys bereits. Toter Rest wird nach dem Entfernen hier ergänzt.

## 4.2 Flotten-Funktionen entfernt

- **Peers:** MCP-Tools `list_peers`, `inspect_peer`, `ping_peer`, `spawn_peer`, die Befehle `hapi ping-peer`, `inspect-peer`, `spawn-peer`, `set-mode`, die Module `pingPeer`/`spawnPeer`/`peerTools`, `HAPI_DISABLE_PEER_TOOLS`, die Peer-Namen in den Auto-Approve-Listen. Die HTTP-Helfer, die `hapi usage` brauchte, liegen jetzt in `cli/src/modules/common/hubHttp.ts`. Der CLI-Hilfetext listet nur noch vorhandene Befehle.
- **Citation-Steer:** Der Absatz im System-Prompt und der Steer-Zusatz am „Copy reference“-Text sind raus (Web, Android, `shared/src/sessionCitation.ts`, `peerParentStamp.ts`). Der System-Prompt besteht damit nur noch aus dem Titel-Hinweis plus den Opt-in-Teilen (Session-Jobs, Summary). **Entscheidung:** @-Mentions anderer Sessions und „Copy reference“ bleiben als Links für Menschen erhalten; der Text verweist nicht mehr auf ein Tool.
- **Neue-Session-Standardwerte:** `peerSpawnDefaults` sind zugleich die Standardwerte für neue Sessions (Einstellungen → Allgemein, New-Session-Formular, Maschinen-Spawn). Sie bleiben, nur der Name ist historisch.
- **Session-Gruppen:** Der Hub schreibt kein `groupLeaderId` mehr (Spawn-Route, `parentSessionId` im Schema, Übertrag beim Merge). „Gruppe auflösen“ ist aus Web entfernt. **Entscheidung:** Alte Gruppen werden weiter verschachtelt angezeigt (nur lesend, Grenze 4); das Feld bleibt in `SessionSummary`, der Schutz gegen CLI-Überschreiben bleibt.
- **Work-Graph / Work-Ads / A2A:** Routen `/api/work-graph/*`, Store, Notify-Ingest, Capability `workGraph`, `shared/src/workGraph.ts`. Die Tabellen `events` und `event_links` bleiben samt Migration.
- **Voice und Diktat:** Hub-Routen `/api/voice/*`, Gemini- und Qwen-WebSocket-Proxys, `providerCredentials` (inkl. Laden aus `settings.json`), `voiceSystemPromptParam`; Shared `voice*.ts`; Web `realtime/**`, Voice-Einstellungsseiten, Diktat-Hooks, Voice-Provider, Composer-Mikrofon, Diktat-Shortcut, Toolbar-Eintrag `voiceMic`, `@elevenlabs/*`; Android `Dictation.kt`, `MediaRecorderDictation.kt`, Mikrofon-Button, `RECORD_AUDIO`, Transkriptions-API. Alte Keys (`providerCredentials`, `elevenLabsMaxDurationSeconds`) in `settings.json` werden ignoriert und bleiben stehen.
- **Toter Rest (7.1):** Gruppen-Layout in `SessionList` (zeigt nur noch Altbestand), unbenutzte Locale-Keys für Voice/Peers in Web und Android, `connect`/`notify`-Stub-Befehle, `isLinkedGitWorktree`, Parameter `appContext` in `ChatViewModelHolder`.

## Stufe 5: Login mit Benutzername und Passwort

- **Konto (5.1):** genau ein Admin-Konto in der Hub-Datenbank, additive Migration v38→v39 mit den Tabellen `admin_account` (Benutzername, Argon2id-Hash über `Bun.password`) und `auth_refresh_tokens` (nur SHA-256-Hashes der Tokens, gleitende Laufzeit 90 Tage). Ohne Konto antworten Login und Refresh mit 503 `setup_required` und dem Hinweis auf `hapi setup`; `GET /api/auth/status` meldet das vorab (Web und App zeigen den Hinweis). `/health` funktioniert auch ohne Konto, der erste Promote startet also.
- **`hapi setup` (5.2):** interaktiv (Benutzername, Passwort verdeckt und doppelt, mindestens 12 Zeichen), `--reset-password`, `--username <name> --password-stdin` (erste Zeile von stdin). Arbeitet direkt auf der Datenbank in `HAPI_HOME`/`DB_PATH` (Modul `hapi-hub/adminSetup`), auch bei gestopptem Hub. Jede Konto- oder Passwortänderung widerruft alle Refresh-Tokens.
- **Endpunkte (5.3):** `POST /api/auth/login` (JWT 4 h wie bisher + Refresh-Token), `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/password` (JWT nötig, altes Passwort nötig, widerruft alle Refresh-Tokens und gibt dem Aufrufer ein neues). Rate-Limit pro Client-IP (30 Versuche/15 min, ab dem 4. Fehlversuch in Folge Sperre 2 s, verdoppelt bis 15 min) plus ein globales, lockereres Limit. Benutzername-Vergleich in konstanter Zeit, bei falschem Benutzernamen wird trotzdem ein Argon2-Hash geprüft; Fehlermeldung immer „Invalid username or password“. Die Client-IP kommt aus dem Socket; hinter einem Reverse-Proxy `HAPI_TRUST_PROXY=1` setzen, dann gilt `X-Forwarded-For`.
- **Token-Login entfernt (5.4):** `POST /api/auth` mit `accessToken` gibt es nicht mehr; `/api/*` nimmt nur noch JWTs. `CLI_API_TOKEN` gilt nur für `/cli` und den Socket-Namespace `/cli`. Namespace-Suffixe (`CLI_API_TOKEN:<ns>`) werden abgelehnt, es gibt nur `default`. `hapi job`/MCP `session_job`, `hapi usage` und `hapi doctor` nutzen eigene `/cli`-Routen (`/cli/sessions`, `/cli/sessions/:id/jobs…`, `/cli/activity`) statt des JWT-Tauschs. Web: `?token=`-Links, Token-Eingabe und Companion-QR/Pairing entfernt; ein alter gespeicherter Access-Token wird beim Laden gelöscht.
- **Web (5.5):** Login-Maske mit Benutzername/Passwort (Refresh-Token in `localStorage`, nie das Passwort), Einstellungen → Allgemein → Konto: Passwort ändern (altes nötig, min. 12 Zeichen), Abmelden (widerruft den Refresh-Token). `qrcode` ist als Abhängigkeit raus; `@types/node` ist jetzt explizit Dev-Abhängigkeit (kam vorher nur indirekt über `@types/qrcode`).
- **Android (5.6):** Login-Bildschirm mit Hub-URL, Benutzername, Passwort. Gespeichert wird nur Refresh-Token + JWT im verschlüsselten `EncryptedPrefsCredentialStore` (Android Keystore), nie das Passwort. Abmelden widerruft den Refresh-Token auf dem Hub. Entfernt: QR-Pairing (zxing, Kamera-Berechtigung), `hapicompanion://bind`-Deep-Links, Passkey-Anmeldung und -Verwaltung (Credential Manager), Token-Eingabe. Alte gespeicherte Einträge (Access-Token) führen zum Login-Bildschirm.
- **Dev-Konto (5.7):** `dev`, Passwort zufällig, liegt in `/var/lib/hapi/dev/dev-credentials` (600). G5 meldet sich damit an und prüft zusätzlich, dass `CLI_API_TOKEN` auf `/api/auth` abgelehnt wird.
- **Tests (5.8):** Hub `web/routes/auth.test.ts` (Login, Setup-Hinweis, generische Fehler, Sperre, Refresh/Logout, CLI-Token abgelehnt, Passwortwechsel), `store/migration-v39.test.ts`; Web `AccountSettings.test.tsx`, angepasste Login-/Auth-Tests; CLI `setup.test.ts`; Android `PairingViewModelTest` (Login-Fehlerbilder), `TokenAuthenticatorTest` (Refresh).

## Stufe 6: Eigene Android-App

- **6.1 IDs und Varianten:** `applicationId de.techkev.hapi`, Flavor-Dimension `channel`: `prod` („HAPI“) und `dev` (Suffix `.dev`, „HAPI Dev“, Versionssuffix `-dev`, Hub-Vorbelegung `http://127.0.0.1:3007`, änderbar). Beide sind parallel zueinander und zur offiziellen App (`run.hapi.companion`) installierbar. Der App-Name kommt per `resValue` aus dem Flavor. HTTP erlaubt `HubUrls` nur für Loopback (`127.0.0.1`, `localhost`, `10.0.2.2`). Die Netzwerk-Sicherheitskonfiguration verbietet Klartext in `prod` ganz, in `dev` außer für diese Hosts. Auf einem Gerät erreicht man den Dev-Hub per `adb reverse tcp:3007 tcp:3007` oder trägt eine HTTPS-URL ein.
- **6.2 Firebase:** Der Release-Workflow schreibt `app/google-services.json` aus dem Secret `ANDROID_GOOGLE_SERVICES_JSON` (Projekt mit `de.techkev.hapi` und `de.techkev.hapi.dev`). Ohne Datei baut die App Firebase-frei (Push meldet „nicht verfügbar“). Die „Official build“-Prüfungen auf das Upstream-Relay-Projekt sind entfernt.
- **6.3 Push:** direkt über FCM, Hub mit `HAPI_ANDROID_PUSH=fcm` und `FCM_SERVICE_ACCOUNT_PATH`, Gerät registriert sich über `POST /api/devices/register` beim eigenen Hub. Kein Relay, kein `push.hapi.run`. Datenschutz-Link auf `hapi.run` entfernt; Upstream-Bundle-IDs in Beispiel- und Profiling-Dateien umgestellt.
- **6.4 Signierung:** PKCS12-Keystore `~/hapi-secrets/hapi-release.p12` (RSA 4096, Alias `hapi`, 10000 Tage), Passwort zufällig in `~/hapi-secrets/keystore.env`, beide 600, erzeugt mit dem portablen Temurin-`keytool`. GitHub-Secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_GOOGLE_SERVICES_JSON` per `gh secret set` aus Dateien/stdin. Gradle liest `HAPI_UPLOAD_KEYSTORE*` aus der Umgebung; ohne Keystore bleibt Release unsigniert.
- **6.6 UI-Reste:** Cursor-Einstellung (Auto-Retry) entfernt, Passkeys/QR/Token-Pairing/Diktat schon in Stufe 4/5. `android.yml` baut und lintet beide Flavors (`ProdDebug`, `DevDebug`). **Toter Rest (7.1):** agentenspezifische Felder im New-Session-Formular (Codex-Modelle, Grok-Auto, Copilot-Modus, Cursor-Varianten, Pi) und Modell-/Effort-Weichen im Chat für andere Flavors. Sie sind über `CREATABLE = [Claude]` bzw. nur bei inaktiven Legacy-Sessions erreichbar. Die Codex-Review-Blöcke bleiben bewusst, damit alte Verläufe lesbar bleiben.

## Stufe 7: Aufräumen und Abschluss

- **7.1 Toter Code** (knip über `bunx`, Kandidaten einzeln geprüft): entfernt `hub/src/config/ownerId.ts`, `cli/src/modules/common/hapiMcpBridgePrompt.ts`, `skillLookupInstruction.ts`, `cli/src/utils/jsonLineParser.ts`, `isLinkedGitWorktree.ts`, `web/src/lib/languages.ts`, die Stub-Befehle `hapi connect`/`hapi notify`, Web-Client-Methoden für Cursor-Migration und Modellfehler-Bridge. Abhängigkeiten raus: `vscode-jsonrpc`, `ws`, `@types/ws` (cli), `reflect-metadata` (hub), `mdast-util-to-string` (shared); früher schon `@elevenlabs/*`, `qrcode`, Credential Manager, zxing. Bewusst behalten trotz knip-Meldung: `katex` (CSS/rehype), `workbox-window` (PWA), `react-devtools-core` (Ink), Parity-/Fixture-Dateien (eigene Vitest-Konfiguration).
- **7.2 Doku:** README neu (Fork-Hinweis, AGPL, Verweis auf `ops/README.md`, Obtainium), `android/README.md` neu, `docs/guide/authentication.md` und `agents.md` neu, überholte Leitfäden (Peers, Codex-Sessions, Voice, Namespaces) gelöscht, tote Links entfernt, Fork-Hinweis im Auth-Vertrag. Screenshot der Login-Seite in `screenshots/login.png`.

## Jira SOF-14 (Runde 1, 2026-12-05)

Umsetzung der ersten zwölf Einträge unter SOF-14 (Workflow siehe `CLAUDE.md`):

- **SOF-15/21 Modelle und Aufwand:** Die Modellabfrage der CLI liest pro Modell den Standardaufwand (`get_settings` nach `set_model`, kein Turn). Web und App zeigen „Default (Medium)“, die App nutzt den Katalog des Rechners mit „Weitere Modelle“.
- **SOF-16 Einstellungs-Sync:** `GET/PUT /api/web-settings` in `settings.json`. Das Web spiegelt alle Einstellungs-Keys außer Schriftgrößen und Composer-Leiste; die App übernimmt Theme, Farbschema und Sprache.
- **SOF-17 Terminal:** Socket.IO lehnte Origins außerhalb von `corsOrigins` (aus `publicUrl`) ab. Gleiche Origin wie der `Host`-Header ist jetzt erlaubt.
- **SOF-18:** Geplante Nachrichten setzen `thinking` erst beim Ausliefern.
- **SOF-19 Standardverzeichnis:** Hub-Einstellung `defaultSessionBaseDir`, Formular in Web und App mit Basis + Ordnername.
- **SOF-20 Archiv/Löschen:** `archivedFolders` in den Hub-Einstellungen, Archiv-Bereich unten in der Seitenleiste, `DELETE /api/sessions/:id?archive=1`, Runner-RPC `delete-directory` (nur innerhalb der Arbeitsverzeichnisse, nie Wurzel, nie Symlink) plus Hub-Route, die die Sessions des Ordners mit löscht. Beendete Sessions ohne Nachrichten blendet die Liste weiterhin aus (bestehendes Verhalten).
- **SOF-22 Anweisungen:** `systemPrompt` und `folderPrompts` in den Hub-Einstellungen; der Hub liefert sie im Session-Bootstrap als `userInstructions`, die CLI hängt sie an den Systemprompt. Wirkt ab dem nächsten Start/Resume einer Session. Der globale `systemPrompt` ist seit SOF-52 wieder raus (siehe unten).
- **SOF-23 Backup:** `ops/hapi-backup` + Timer + SMB-Mount, Einrichtung über `ops/install-backup.sh` (siehe `ops/README.md`).
- **SOF-24/25:** Tool-Dialog bis 1200 px breit; Rechner-Zeile der Seitenleiste zweizeilig.
- **SOF-26 Login-Sperre:** `HAPI_CLIENT_IP_HEADER` (hinter Cloudflare `cf-connecting-ip`) hat Vorrang vor `X-Forwarded-For`.

**Runde 2 (2026-12-05):**
- **SOF-27 Kosten:** `GET /api/sessions/:id/cost` summiert Claude Codes `total_cost_usd` pro Runde (Claude Code rechnet mit seinen aktuellen Preisen; HAPI hat keine Preistabelle und keine ausgehende Verbindung dafür). Header „Kosten: ≈ $x“, abschaltbar.
- **SOF-28 Scrollposition:** Anker (Nachricht + Versatz) je Session in `sessionStorage`, Wiederherstellung beim Öffnen statt Sprung ans Ende; Schalter „Scrollposition merken“. Knopf nach unten mittig.
- **SOF-32:** Ordnerköpfe `text-sm` fett, Session-Titel 13 px.
- **SOF-33 Arbeitsdauer:** `activeTurnStartedAt` jetzt im Session-Summary und im SSE-Listenpatch; Timer neben dem Spinner und in der Statuszeile. Der Detail-Patch bleibt bewusst unverändert (Fixture `active-turn-started-at-not-applied`, Android-Parität), die Chatseite nimmt den Wert aus der Liste.
- **SOF-34:** Mit Standardverzeichnis füllt das Formular den letzten Pfad nicht mehr vor.

**Runde 3 (2026-12-05), Nacharbeiten aus „Fehlerhaft“ und neue Einträge:**
- **SOF-20:** Eine neue Session in einem archivierten Ordner holt ihn aus dem Archiv (nach erfolgreichem Spawn). Session löschen immer im Menü, zusätzlich als Mülleimer-Schnellaktion.
- **SOF-25:** Die ⋯-Menüs von Ordnern und Sessions werden per Portal in `body` gerendert und nicht mehr von der Seitenleiste abgeschnitten.
- **SOF-28:** Scrollposition nur noch im Speicher: Chatwechsel stellt sie wieder her, Neuladen landet unten. Der Schalter in den Einstellungen bleibt.
- **SOF-15:** Signierte APK nur über den `release`-Workflow, daher Vorab-Release `v0.37.1-kev.3-rc1`.
- **SOF-23:** `install-backup.sh` prüft vorher Port 445 und kürzt einen Schrägstrich am Ende der Freigabe. Der erste Versuch scheiterte an `192.168.0.201` (`cifs_mount` -111, dort nimmt kein Port SMB an).
- **SOF-35:** Planen-Dialog mit eigener relativer Dauer (`{type:'relative', delayMs}`) und „Nach Reset des Session-Limits“ (Reset + 1 min).
- **SOF-36:** Abzweig-Dialog ohne Harness-Auswahl, „Standardmodell“.
- **SOF-38:** Die „fertig“-Meldung wartet, bis die Hintergrund-Tasks durch sind, und danach 15 s (`deferredReadySettleMs`); ein neuer Turn in der Zeit verwirft sie.
- **SOF-39:** `mutedSessions`/`mutedFolders` in den Hub-Einstellungen (`mute: {target, key, until}`, `until` = Zeitpunkt, `null` = dauerhaft, `'off'`), abgelaufene Einträge werden aufgeräumt. Der NotificationHub prüft `isMuted` für fertig, Rückfrage, Abschluss und Modellfehler. Menü in Web (Ordner, Session, Session-Kopf); die App hat noch kein eigenes Menü, die Stummschaltung wirkt aber auch für FCM.

**SOF-55 Arbeitsdauer in der App:** `SessionSummary.activeTurnStartedAt` (aus dem vollen Session-Payload und per Listen-Patch, wie `useSSE` im Web; seit SOF-128 übernimmt auch der Detail-Patch das Feld). Die Listenzeile zeigt statt des Alters die laufende Dauer, die Chat-Kopfzeile „Arbeitet seit …“; Format wie `formatWorkingDuration` im Web.

**Runde 4 (2026-12-05/06):** parallel mit Subagents in Worktrees umgesetzt, zentral nach `main` gemergt (ein Commit pro Ticket), Gate und Dev-Deploy gesammelt. Wichtige Entscheidungen:
- **Security (SOF-78/79):** CSP scharf (`script-src 'self'`, Inline-Skripte in `web/public/boot.js`), `img-src` erlaubt `https:` für Markdown-Bilder. HTML-Dateivorschau über `web/public/html-preview.html` mit eigener Sandbox-Policy, nimmt nur Nachrichten der eigenen Origin an. 500er generisch, Details im Log; `path` in `/api/storage/sqlite` bleibt (Web und App zeigen ihn).
- **SOF-57:** Metadaten-Abfrage mit `--no-session-persistence`. Hub-Einstellung `continueQueueAfterStop` (Standard an). Fällige geplante Nachricht weckt die Session nur bis 15 min Verspätung.
- **SOF-58 Streaming:** `--include-partial-messages`, Socket-Event `assistant-stream`, Hub hält nur den letzten Stand pro Session im Speicher, SSE ohne `id`, nie gespeichert. Android ignoriert es (noch keine Darstellung). **Am 2026-12-23 wieder ausgebaut** (siehe „Live-Streaming ausgebaut“).
- **SOF-60/98:** Abbruch wartet höchstens 8 s, klare 503-Codes, `POST /api/sessions/:id/force-stop`. Endet der Claude-Prozess, meldet die CLI eine leere Hintergrund-Task-Liste.
- **SOF-65:** Migration v40→v41 (`session_tasks`, `session_task_runs`), `SessionTaskRunner` im 5-s-Tick; beschäftigte Session: Lauf wartet, verpasster Takt wird übersprungen.
- **SOF-68:** Kein neuer Index nötig (v27–v31 existierte), nur `order=relevance` und Oberfläche.
- **SOF-80:** `POST /api/sessions/:id/viewed`, stilles FCM `dismiss` nur nach tatsächlich gesendeter Benachrichtigung. Hub und App müssen zusammen ausgerollt werden.
- **SOF-95/101/102:** Hub cacht die letzten Kontingente (`agent-quotas-last.json`), CLI rundet Reset-Zeiten auf die volle Minute. Planen-Vorschläge: Reset + 2 min, + 5 h 5 min, + 10 h 10 min.
- **SOF-103:** geplanter Stopp (Zeit oder Limit-Prozent) in `scheduled-stops.json`, hält immer die Warteschlange an und pausiert die SOF-65-Aufgaben (Kevin bestätigt).
- **Android (SOF-71 bis 75, 80, 99):** lokal mit dem freigegebenen SDK (`~/.local/share/android-sdk`) geprüft, gleiche Gradle-Tasks wie `android.yml`; CI-Lauf steht wegen der Actions-Störung aus.
- **Tests:** Unter Last (Load > 10) laufen `SessionChat.fork-*`, `ToolGroupCard`, `SessionList.order`, `inlineDetailFocus` und der TOTP-Test in Timeouts; einzeln grün. Baseline sonst unverändert (web 8 Locale + `shiki-loader`).

**Upstream-Sichtung 2026-12-10:** Stand bis 0.37.2 war schon mit SOF-56/57 übernommen. Aus 0.37.3, den Commits danach und offenen PRs übernommen:
- **SOF-128:** `activeTurnStartedAt` wird aus Detail-Patches übernommen (Web und App, `ead5aae1`); Fork/Branch nach eingereihtem Prompt setzt an der richtigen Nachricht an. `workStartedAt` bleibt nur im Listen-Cache. Fixtures neu erzeugt.
- **SOF-129:** `debugLargeJson` schreibt ohne `DEBUG` nur noch die Nachrichtenzeile (aus PR #2809, Rest des PR nicht übernommen).
- **SOF-130:** Ordner-„+“ in der Session-Liste auf Touch-Geräten sichtbar (PR #2819).
- **SOF-131:** HTML-Fehlerseiten eines Proxys erscheinen nicht mehr in Fehlermeldungen (`9d99e33c`).
- **SOF-132:** PR-Nummer in der Session-Suche (#2843), keine Links für nackte Dateinamen (#2856), eingeklapptes „Angepinnt“ bleibt bei Suche zu (#2855).
- **SOF-133:** `cleanupPeriodDays: 365` in `~/.claude/settings.json` (siehe `ops/README.md`), statt des großen Upstream-PR #2850 für Resume aus Hub-Daten.
- **SOF-134:** Android-Härtung für schwaches Netz aus `286fc66d` von Hand portiert: HTTP/2-Ping, abgestufte Call-Timeouts (an den Web-Client angelehnt), Pool-Eviction bei Netzwechsel/Hintergrund, VisibilityReporter ohne Leck, gedrosseltes `/read-state`, GapResyncQueue, entprellte Snapshots, Offline-Banner, Upload-Fortschritt, Auto-Retry beim Kaltstart, IPv4 zuerst im DNS. Bewusst weggelassen: Ersatz-URLs pro Hub (`HubEndpointRouter`) und der gemeinsame Terminal-Client. Die Web-/Hub-Gegenstücke (#2758, #2759, #2760, #2804, #2805) sind upstream noch offen.
- **SOF-135:** CLI-Tests nutzen pro Lauf eine eigene `/tmp/hapi-test-config-<zufall>.json` (`c7a28cc6`).
- Bewusst nicht übernommen: `agentTitlePolicy` name-once (`f19bab0f`, widerspricht der Titel-Regel), Android-Features für andere Agenten, Peers/Bots/Gruppen, iOS. Kandidaten für später, sobald upstream gemerged: PR #2806 (beantwortete Anfragen nicht bei jedem State-Update mitschicken) und #2782 (weniger Re-Renders im Chat).

**Runde 2026-12-14 (Upstream-Ports, parallel in drei Worktrees):**
- **Claude Code 2.1.347** auf Dev (Prod bleibt 2.1.283 bis zum Promote). Modellkatalog: neue Zeilen `fable` (Fable 5.2), Sonnet 5.5, Haiku 5.5; ältere Versionen markiert die CLI jetzt mit `overflow: true`. Unsere Familien-Heuristik (Web `getClaudeModelChoices`, App `claudeCatalogModelOptions`) teilt genauso auf, daher keine Code-Änderung. Live über `/api/machines/:id/claude-models` geprüft (der Runner cacht den Katalog 5 Minuten). Changelog 2.1.283→2.1.347 durchgesehen: stream-json schickt zusätzlich `keep_alive`-Zeilen (der SDK-Parser ignoriert unbekannte Typen), `--allowedTools` übergeben wir schon als eine Komma-Liste, Bash-Befehle mit `$`/Klammern fragen im SDK jetzt nach Berechtigung (nur bei nicht-YOLO-Sessions spürbar).
- **SOF-143:** schon mit SOF-57 (`78e9720f`) drin, „Declined“.
- **SOF-144:** `childStarted: false` wird bei Spawn-Fehlern weitergereicht; der Hub löscht dann den vorab angelegten Session-Stub (#2781).
- **SOF-145:** Importliste aus dem Claude-Verlauf liest Transkripte gestreamt, ohne Zod pro Zeile (#2899).
- **SOF-146:** Teilindex `idx_messages_uninvoked_local` bei jedem Start per `CREATE INDEX IF NOT EXISTS`, ohne neue Schema-Version (#2342).
- **SOF-147/154:** Scroll-Anker wird innerhalb einer Nachricht wiederverwendet (#2884); Sub-Pixel-Hochscrollen springt nicht mehr ans Ende (PR #2940, upstream noch offen).
- **SOF-149/150:** FUE-Punkte pulsieren dreimal (#2904); „Als gelesen markieren“-Icon 18 px (#2790).
- **SOF-148:** Projektvorschau behält die neuesten Sessions, „Einklappen“ bleibt nach teilweisem Aufklappen (#2894).
- **SOF-156:** Filter „Wartet auf mich“ mit Anzahl (PR #2787 ohne Gruppen-Teil, upstream noch offen). Wie „Gerade aktiv“ nur für die laufende Ansicht, nicht im Einstellungs-Sync. Nur Web.
- **SOF-152:** Sessions aus der Seitenleiste in den Composer ziehen (Desktop, #1418).
- Weiter „Warten auf Upstream“ (PRs am 2026-12-14 alle noch offen): SOF-153 (#2913), 155 (#2882), 157 (#2780), 158 (#2782), 159 (#2758, #2759, #2760, #2804, #2805).

**SOF-160 Mitscrollen (2026-12-17):** Web und App parallel in zwei Worktrees.
- **Web (`HappyThread.tsx`):** Ursachen: (1) Tipp/Rad auf ein fertiges, scrollbares Reasoning-Panel pausierte das Mitscrollen dauerhaft (`onNestedScrollFollowChange(false)`); (2) am Ende jeder Antwort verschwand die Live-Zeile (SOF-58), bevor die fertige Nachricht gerendert war, der Chat schrumpfte für ca. 470 ms um die ganze Antwort; (3) jedes Scroll-Ereignis nach oben galt als Hochscrollen des Nutzers, auch Layout-Sprünge; (4) kürzer werdender Chat-Bereich (Composer, Tastatur) blieb über dem Ende stehen. Fix: Mitscrollen endet nur mit Nutzereingabe (Rad, Touch, Zeiger/Scrollbalken, Tastatur), sonst wird neu ans Ende gepinnt; wer beim Wachsen ganz unten stand, folgt wieder; ResizeObserver auch auf dem Chat-Bereich; Live-Zeile bleibt bis zum Rendern der fertigen Nachricht (max. 2 s); Zitat-Sprung meldet sich per `hapi:chat-take-viewport` an. Im Browser gegen Dev nachgemessen (Haiku-Testsession, gelöscht). „Mittig landen beim Öffnen“ war im Web nicht reproduzierbar; vermutlich Folge der abgebrochenen Mitscroll-Phase plus SOF-28-Merken. Bekannte Grenze: Strg+F und Mittelklick-Autoscroll liefern kein Eingabesignal, wer mitscrollt, wird dabei wieder ans Ende gezogen.
- **App (`ChatTranscript.kt`, neu `TranscriptFollow.kt`):** Ursachen: jede Berührung mit Drag beendete das Mitscrollen, es kam nur bei exakt unten zurück (wuchs die Live-Zeile unter dem Finger, blieb es aus); `pauseReading()` in `ChatHost.kt` setzte `followsTail = false` beim Öffnen von Tool-/Gruppen-/Nachrichtenansicht, Dateien, Notizliste, Terminal, daher Rückkehr mitten im Chat. Fix: Nested-Scroll-Beobachter sieht nur echte Wisch-/Fling-Bewegungen; nur Scrollen Richtung ältere Nachrichten beendet das Mitscrollen, eine eigene Geste am Ende (2 dp Toleranz) nimmt es wieder auf; `pauseReading()` lässt den Mitscroll-Zustand. JVM-Tests `TranscriptFollowTest` (in CI), zwei Instrumented-Tests (laufen in CI nicht mit).

**Runde 2026-12-26 (SOF-153, 157, 158, 169 bis 175, 230, 231):**

- **SOF-153 (#2913):** Beantwortete `AskUserQuestion`-Anfragen verlieren in `completedRequests` ihre `arguments`, sobald derselbe `tool_use` ungekürzt im gespeicherten Verlauf liegt und die CLI sie als `inputInTranscript` markiert hat (nur Remote-Sessions). Plan-Freigaben, abgelehnte Tools und alte Einträge bleiben. Web und App nehmen den Fragetext aus der Nachricht; Fixture `permission-ask-user-question-compacted` sichert das ab.
- **SOF-170 (#2981):** `usageService` liest in Seiten zu 64 Nachrichten und ersetzt den eigenen Hintergrund-Scan aus SOF-57. Keine Migration, nur eine TEMP-Tabelle je Verbindung. `sessionCost.ts` (SOF-27) lädt beim ersten Aufruf weiter den ganzen Verlauf einer Session.
- **SOF-172 (#1702):** Dateisuche mit 300 ms Entprellung; Abbruch per `rpc-cancel` bis zu ripgrep. Alte CLIs oder Hubs ignorieren den Abbruch. Ein Hub-Timeout beendet ripgrep nicht (wie Upstream).
- **SOF-173 (#2942):** Das Ende eines Hintergrundbefehls steht an seiner Bash-Karte (Status, im Web mit Exit-Code) statt als eigenes Ereignis im Chat. Der Merker für laufende Tasks (SOF-98) bleibt. Subagent-, Monitor- und Agent-Meldungen laufen wie bisher. Die App aktualisiert die Karte, zeigt den Exit-Code aber nicht eigens an. #3016 nicht nötig (Fixture-Version im Fork ist 1). **Fork-Ergänzung:** Claude Code 2.1.357 meldet das Ende auf dem SDK-Strom nur als `system`-Nachricht mit `subtype: task_notification`, nicht als User-Nachricht. Der Upstream-Code kennt nur die zweite Form und blieb auf Dev wirkungslos. `backgroundWork.ts` (`completeFromSystemMessage`) wertet beide aus und verwirft die Wiederholung.
- **SOF-158 (#2782):** Der Großteil war mit SOF-77 schon drin, nachgezogen sind geteilte Tool-Gruppen mit gleicher ID und stabile Quell-ID-Listen.
- **SOF-157 (#2780), SOF-169 (#2987), SOF-171 (#2956, #3012, #2952), SOF-174 (#1695, #1793), SOF-175 (#2927):** portiert. SOF-169 mit schlanker Fork-Fassung von `reconcileDelayedListSession` ohne `thinkingRevision`; beim ersten Laden entscheidet `activeAt`. SOF-171: Das Pfad-Menü verhält sich bei Ordnern wie der Plus-Knopf aus SOF-64 (`src/`), der Workspace-Ordner lässt sich nur kopieren. SOF-174: Das Datum folgt der App-Sprache statt der Browser-Sprache.
- **SOF-230 Eingeklappte Ordner Web → App:** Von Hand eingeklappte Ordner laufen als `hapi.closed-projects.v1` über den Einstellungs-Sync (SOF-16), gebündelt 2 s nach dem letzten Klappen. Lokal bleibt der Schlüssel je Hub und Konto getrennt, Export/Import lassen ihn aus, andere Namespaces bekommen ihn nicht. Die App (`FolderFoldPrefs`) merkt sich eigenen und zuletzt übernommenen Web-Stand und ersetzt den eigenen nur, wenn sich der Web-Stand ändert; Abgleich beim Start und bei Rückkehr in den Vordergrund. Annahme: Ordner, die das Web mangels aktiver Session von selbst einklappt, werden nicht übertragen.
- **SOF-231:** `/settings` zeigt am Desktop „Allgemein“.

**Hintergrund-Agents: Laufzeit und Ausgabe (2026-12-30, ohne Ticket):** Der Session-Status zeigte bei Agents keine Laufzeit, weil nur Shell-Befehle mit ihrer Karte verknüpft wurden. Der Hub übernimmt jetzt Claudes `start_time` aus `background_tasks_changed` als `startedAt` (wirkt ohne Neustart der Sessions). Ein Klick auf einen Agent im Session-Status (Web auch „Ausgabe“ in der Hintergrund-Task-Liste der Statuszeile) öffnet seine Ausgabe: Zwischentexte, Nachdenken und Werkzeugaufrufe, solange er läuft alle 3 s aktualisiert, ältere Schritte per Knopf. Gelesen wird direkt über `parentToolUseId`, nicht aus dem Chat-Fenster, deshalb geht es auch, wenn die Agent-Karte nicht geladen ist. Die nötige Aufruf-ID (`callId`) nennt Claude erst in `task_started`, nach der Aufgabenliste; die CLI schickt die Liste dann verknüpft noch einmal. Sessions, die vor dem Update gestartet sind, finden die ID nur über die geladene Agent-Karte. Per `SendMessage` fortgesetzte Agents behalten Startzeit und Aufruf-ID des ersten Laufs (mit Claude Code 2.1.357 gemessen). Shell-Befehle bleiben ohne Ausgabe-Ansicht.

**SOF-242 Uhrzeit an Zwischennachrichten (2026-12-28):** Jeder Claude-Text vor dem Ende einer Antwort zeigt klein darunter, wann er kam (Web `MessagePartTimestamp`, App `intermediateTextTimes`). Der letzte Block behält seine Fußzeile und bekommt keine zweite Zeit. Im Web ist die Zeit der Fußzeile bei Claude-Antworten am Desktop jetzt dauerhaft sichtbar, nur die Knöpfe erscheinen weiter erst beim Überfahren. Beim Teilen als Bild bleiben die Zwischenzeiten draußen.

**SOF-241 „Sofort“ an wartenden Nachrichten (2026-12-27):** Claude liest eine eingespeiste Nachricht erst an der nächsten Tool-Grenze, bei langen Befehlen also nach Minuten. „Sofort“ (Web und App, auch solange die Zeile auf Bestätigung wartet) schickt `POST …/steer` mit `{immediate: true}`. Der Runner speist die Nachricht ein, falls noch nicht geschehen, und schickt Claude die Control-Anfrage `background_tasks` (wie Strg+B): Shells und Subagents laufen im Hintergrund weiter, der Turn liest die Nachricht nach rund 1 s. Fähigkeit `capabilities.immediateSteer`; laufende Sessions brauchen nach dem Update einen Neustart. **Bei laufenden Befehlen nicht nehmen** (mit Claude Code 2.1.357 gemessen): `interrupt` mit `send_now` bricht den laufenden Shell-Befehl ab, Priorität `now` wartet trotzdem auf ihn. Die App kennt dafür jetzt `deliveryPending` und zeigt „Warte auf Bestätigung des Agents“ statt „Delivery outcome unknown“.

**SOF-241 Nachtrag: „Sofort“ beim Nachdenken (2026-12-29):** Lief kein Tool, tat `background_tasks` nichts und meldete trotzdem Erfolg; der Klick verpuffte ohne Hinweis. Der Runner merkt sich jetzt die offenen Tool-Aufrufe des Haupt-Threads. Ist einer offen, bleibt es bei `background_tasks`. Sonst schickt er `interrupt` mit `send_now` und der UUID der Nachricht (nur bei `interrupt_send_now_v1` in `system/init`): Das Nachdenken bricht ab, Hintergrundbefehle laufen weiter. Gemessen: gelesen nach 1,9 s statt 15,6 s. Claude bestätigt so eine Nachricht erst mit der ersten Ausgabe, deshalb zählt hier `command_lifecycle` `started`. Die Zeile „[Request interrupted by user]“ kommt nicht in den Chat. Jeder Klick steht als `deliver now uuid=…` im Session-Log. Laufende Sessions brauchen nach dem Update einen Neustart.

**SOF-241 Nachtrag 2: Bestätigung beim Start (2026-12-30):** Übernahm Claude eine eingespeiste Nachricht von selbst (Antwort war gerade fertig), stand die Zeile bis zur ersten Ausgabe weiter auf „Warte auf Bestätigung“, gemessen 9 s. `command_lifecycle` `started` zählt jetzt für jede eingespeiste Nachricht, nicht nur nach „Sofort“. Ein später Klick bricht damit auch nicht mehr den Turn ab, der die Nachricht schon bearbeitet. Der Anlass (Klick ohne Wirkung) lief außerdem noch auf der CLI 1.4.0: Laufende Sessions behalten ihre CLI bis zum Neustart der Session, auch nach einem Promote.

**SOF-241 Nachtrag 3: wartende Nachricht bearbeiten und löschen (2027-01-01):** Nachrichten während eines Turns gehen sofort an Claude (`followUpDefault` `steer`). Ab da waren „Bearbeiten“ und „Löschen“ gesperrt, im Web schon länger, in der App seit 1.3.0 (davor klickbar, aber ohne Wirkung: Der Runner konnte die Nachricht nicht zurückholen). Der Runner schickt Claude jetzt `cancel_async_message` mit der UUID der Nachricht. Nur bei `cancelled: true` verschwindet die Zeile, und der Text kommt beim Bearbeiten zurück ins Eingabefeld. Hat Claude sie schon übernommen, bleibt sie stehen und wird normal zugestellt (`busy`). Antwortet Claude erst nach 1,5 s, kommt die Nachricht zurück in die Warteschlange, damit sie nicht verloren geht. War der Turn nur noch wegen dieser Nachricht offen, beendet der Runner ihn. Fähigkeit `capabilities.withdrawSteer`; laufende Sessions brauchen nach dem Update einen Neustart.

**SOF-179 Marke der offenen Session (2026-12-26, 1.2.0, #3049):** Liegt die Zeile der offenen Session außerhalb des sichtbaren Bereichs, zeigt `.session-list-open-tick` an der linken Scrollleiste ihre Position. Keine Marke bei zugeklapptem Ordner oder ausgefilterter Session. Die Tests zum Blockiert-Sprung (#1717) aus demselben Upstream-Umfeld entfallen, die Funktion gibt es im Fork nicht. `SessionRowSummary` hat dafür `data-testid="session-row-title"`.

**Runde 1.1.0 (2026-12-26, SOF-176, 180, 182, 186, 187, 188):**

- **SOF-176 (#2411):** Bilder in Nachrichten nennen den Fehlergrund, behebbare Fehler haben „Erneut versuchen“. `readFile`-RPC und `GET /api/sessions/:id/file` liefern dafür `reason`. Deutsche Texte ergänzt. Die App wertet `reason` noch nicht aus.
- **SOF-180 (eigene Lösung, Upstream-Issues #2976/#3054 noch ohne PR):** `cli/src/ui/logRetention.ts`. Der Runner löscht beim Start und danach täglich HAPI-Logs in `$HAPI_HOME/logs`, in die 14 Tage nichts geschrieben wurde und deren Prozess nicht mehr lebt. `HAPI_LOG_RETENTION_DAYS` ändert die Dauer, `0` schaltet ab. Annahme: 14 Tage wie im Ticket vorgeschlagen. Das eigene `HAPI_HOME` des Prod-Hubs räumt niemand auf (dort läuft kein Runner).
- **SOF-182 (#3073):** Die Zustellbestätigung der CLI setzt `activeTurnStartedAt`, wenn ein Prompt den vorigen Turn abgewartet hat. `recordMessagesConsumed` gibt dafür zusätzlich die Zahl der wirklich zugestellten Zeilen zurück, wiederholte Bestätigungen zählen nicht. Die `lastNotify`-Teile aus Upstream (#1717) gibt es im Fork nicht.
- **SOF-186 (#3058):** ohne die Codex- und Cursor-Teile. Über Upstream hinaus nutzen auch Git-Status/Diff und das Anlegen von Worktrees `gitEnv()`.
- **SOF-187 (#3034), SOF-188 (#3050):** unverändert übernommen.

**Live-Streaming ausgebaut (2026-12-23):** Kevin: die Live-Anzeige der Claude-Antworten (SOF-58 Web/Hub/CLI, SOF-107 App) macht Probleme und kommt raus. Entfernt: `--include-partial-messages` und `ClaudeAssistantStreamer` in der CLI, Socket-Event und SSE-Event `assistant-stream` (Schema, `AssistantStreamRegistry`, `sendEphemeral`, Snapshot nach dem Handshake), Web-Store und `AssistantStreamRow`, in der App Tracker, Zeile, Wire-Typ und Strings. Antworten erscheinen wieder erst als fertige Nachricht. Bleibt: Force-Stop und Stopp-Hinweis aus SOF-107, die allgemeinen Mitscroll-Fixes aus SOF-160. Parity-Szenario `streaming` gelöscht, Goldens ohne das Flag. Ein altes Web/App gegen einen neuen Hub bekommt einfach keine Snapshots mehr; ein neuer Client ignoriert unbekannte Events.

**SOF-210 Verlauf bei vielen parallelen Subagents (2026-12-24):** Eine Session mit bis zu 19 parallelen Subagents hatte rund 34.600 Nachrichten, davon 96 % Subagent-Zeilen (Claude Code 2.x schreibt sie nach `<session>/subagents/`, die CLI schickt sie mit `isSidechain`/`parentToolUseId`). Die Web-UI blätterte nach rohen Zeilen (200 pro Seite) und hielt 400 im Fenster: Hauptnachrichten fielen nach Minuten heraus (Text ploppte auf und verschwand), und ältere Seiten bestanden fast nur aus Subagent-Zeilen, deren Agent-Karte nicht im Fenster war, also unsichtbar. Hub: Spalte `messages.sidechain_parent` (NULL = Hauptverlauf, sonst Tool-Use-ID des Agent-Aufrufs, `''` ohne ID), beim Schreiben gesetzt. Keine generierte Spalte, weil `content` ab 256 Zeichen zstd-komprimiert ist und SQLites JSON-Funktionen nicht hineinsehen. Alte Zeilen ordnet ein Hintergrund-Nachtrag nach dem Start in 1000er-Blöcken ein; Cursor in der neuen Tabelle `fork_meta`, damit der Hub-Start (`/health`, `hapi-promote`) nicht blockiert. Beides ohne Schemaversion, wie `ensureUninvokedLocalMessageIndex`. `GET …/messages` kennt `thread=main|all` und `parentToolUseId`, `…/context` kennt `thread=main`. Ohne Parameter wie bisher. Web: blättert nur den Hauptverlauf. Subagent-Zeilen haben ein eigenes Budget (100 pro Agent, höchstens 3000, nur solange der Agent-Aufruf im Fenster ist) und verschieben weder Cursor noch `hasMore`. Sie landen nicht im sessionStorage. Der Agent-Dialog lädt fehlende Schritte über `parentToolUseId` nach. Ein Import der echten Session auf Dev scheiterte am 120-s-RPC-Timeout des Runners bei 334 MB Transkript (bestehende Grenze); stattdessen Skalentest gegen einen In-Memory-Store mit denselben Zeilen. Android-App (Nachtrag, gleicher Tag): dieselbe Logik in `MessageWindowLogic`/`MessageWindowStore` (Hauptverlauf-Paging mit `thread=main`, eigenes Subagent-Budget, keine Subagent-Zeilen in Snapshots); die Prozess-Ansicht einer Agent-Karte ohne Schritte lädt sie über `MessagesQuery.Subagent` nach, mit Lade-, Fehler- und Wiederholen-Zustand.

**SOF-191 Limits nach dem Reset (2026-12-24):** Die Web-UI fragte die Limits nur alle 2 min ab. Ein gerade zurückgesetztes 5h-Fenster stand so bis zu 2 min als „100 %“ ohne Countdown in der Statuszeile, und „Senden planen“ hatte in der Zeit keine Reset-Vorschläge (die blenden einen vergangenen Reset bewusst aus, SOF-95). Fix: Gemeinsamer Hook `useAgentQuotasQuery` für Statuszeile und `QuotaResetProbe` stellt einen Timer auf den nächsten bekannten Reset + 5 s und liest dann mit `?refresh=1` am Runner-Cache vorbei. Der „nächste Reset“ wird relativ zum Abrufzeitpunkt der Daten bestimmt, nicht zu jetzt. Sonst löscht ein Re-Render genau am Reset (30-s-Countdown-Tick) den eigenen Timer. Bis die neuen Werte da sind, zeigt die Statuszeile ein abgelaufenes Fenster als 0 %.

**SOF-167 Datums- und Uhrzeit-Auswahl in der App (2026-12-22):** `DateTimePickerFields` ersetzt die getippten Felder `YYYY-MM-DD`/`HH:mm` bei „Später senden → Zeitpunkt“, „Wiederholen → Erster Lauf“ und dem Stopp-Zeitpunkt durch M3 `DatePickerDialog` und `TimePicker` (im `AlertDialog`, Material3 1.3 hat noch keinen `TimePickerDialog`). Datum öffnet auf heute, wählbar heute bis 7 Tage (erster Lauf: 366 Tage, `SessionTaskLimits.MAX_START_OFFSET_MS`); nach dem Datum öffnet die Uhrzeit, vorbelegt mit der nächsten vollen Viertelstunde, 12/24 h nach Systemeinstellung. Der optionale erste Lauf hat einen Zurücksetzen-Knopf. Die Werte bleiben intern im Maschinenformat, Parsing und Prüfung unverändert; die Eingabemasken (`maskDateInput`/`maskTimeInput`) sind entfernt.

**SOF-166 Verlauf langer Sessions (2026-12-22):** Bei vielen parallelen Hintergrund-Agents bestehen die neuesten Seiten fast nur aus Subagent-Nachrichten, deren Agent-Karte älter ist. Der Tracer verwirft sie, sichtbar bleibt höchstens eine eingeklappte Werkzeug-Karte. `HappyThread` pausierte nach jeder automatisch geladenen Seite (`autoPaused: true`, Upstream-Schutz gegen Ketten), auch wenn der Inhalt den Chat noch nicht füllte. Ohne Scrollbereich kam kein Signal mehr, der Chat blieb leer. Fix: Füllt der Inhalt nach einer Seite den Chat nicht (`scrollHeight <= clientHeight + 1`), lädt er weiter, bis er gefüllt ist oder der Verlauf endet. Ist der Chat scrollbar, bleibt der Upstream-Schutz unverändert. E2E: Fixture-Szenario `?sparseTail=1`. Die `history-load`-Specs waren seit SOF-160 zu 10/16 rot (programmatisches Hochscrollen ohne Eingabe wird jetzt als Layout-Sprung neu gepinnt) und scrollen jetzt mit Touch-Eingabe. Die Playwright-Specs laufen in keiner CI.

**SOF-165 Erinnerungen aus der Session (2026-12-20):** Sessions legen SOF-65-Aufgaben für sich selbst an, als dauerhafte Alternative zu Claude Codes `CronCreate` (nur im Arbeitsspeicher der Session). CLI `hapi task add|list|rm <session>` und MCP-Tool `session_task` (`add`/`list`/`remove`, nur die eigene Session, steht auf der Auto-Approve-Liste). Eine einmalige Erinnerung ist eine `repeat`-Aufgabe mit `maxRuns: 1` und 1 Tag Intervall (nur Anzeige); der Hub löscht sie nach dem Lauf. Der Hub hängt die Aufgaben-Routen zusätzlich unter `/cli/sessions/:id/tasks` ein (CLI-Token, wie die Job-Routen), sonst unverändert. `--at` versteht `+3d`/`2h`/`90m`, lokale ISO-Zeit oder Epoch-ms; ein Datum ohne Uhrzeit wird abgelehnt. Regel für Sessions steht in `~/.claude/CLAUDE.md` („Erinnerungen und zeitgesteuerte Aufgaben“). Auf Dev durchgespielt: Erinnerung per MCP in 2 min, Session archiviert, Hub weckt sie, Antwort kommt, Aufgabe ist danach weg.

**SOF-52 Globale Anweisungen (2026-12-05):** Test auf Dev: Hub-Anweisungen über den Systemprompt erreichen Subagents nicht (die bekommen nur `CLAUDE.md`), und eine geleerte `CLAUDE.md` fehlt laufenden Sessions ab dem nächsten `/compact` oder `/clear`. Entscheidung (Kevin): `~/.claude/CLAUDE.md` bleibt die einzige Quelle der globalen Anweisungen und wird per Chat oder Terminal bearbeitet. Der Hub hängt keinen globalen `systemPrompt` mehr an (ein gespeicherter Wert bleibt in `settings.json`, wird aber ignoriert); Einstellungen → Allgemein → Anweisungen zeigt die Datei nur an, gelesen vom Runner per RPC `read-claude-instructions` (der Prod-Hub läuft als `hapi` und kommt nicht an `/home/kevin`). Anweisungen pro Ordner bleiben.

**Security-Review der Login-Seite (2026-12-05):**
- **SOF-47 Härtung:** `/api/auth/*` mit 16-KB-Body-Limit, jeder Login-Request zählt vor dem Parsen fürs Rate-Limit. Web-JWTs tragen `sid` (Id des Refresh-Tokens); Middleware und `/terminal` lehnen JWTs ohne gültige Anmeldung ab, damit wirken Abmelden, Geräte-Widerruf und Passwortwechsel sofort. Ältere JWTs ohne `sid` lösen einmal einen Refresh aus. Refresh-Tokens enden spätestens 365 Tage nach der Anmeldung. Geräteliste unter Einstellungen → Konto (`GET/DELETE /api/auth/sessions`), das Web schickt „Web · Browser · System“ als Client-Namen. Nachtrag: „Alle abmelden“ (`DELETE /api/auth/sessions`, mit Rückfrage, meldet auch den eigenen Browser ab). Request-Log schwärzt `?token=`. Socket.IO-Namespace `/` lehnt jede Verbindung ab. Bewusst nicht: Security-Header außer HSTS (macht NPM), `/health` bleibt öffentlich fürs Monitoring.

- **SOF-48 Passkeys und TOTP:** Migration v39→v40 (`admin_totp`, `admin_recovery_codes`). TOTP nach RFC 6238 ohne Fremdbibliothek, ±1 Schritt, jeder Schritt und jeder der zehn Wiederherstellungscodes einmal nutzbar. Login mit Passwort verlangt bei aktivem TOTP `totpCode` (401 `totp_required`/`invalid_totp`). Passkeys über `@simplewebauthn/server` 14, RP ID = Hostname aus `Origin` (Browser) bzw. `Host` (App), nur Domain mit HTTPS oder `localhost`. Gespeichert in der alten Tabelle `passkey_credentials` mit Markierung `admin-account`; Upstream-Altzeilen bleiben unberührt und gelten nicht. Passkey-Login braucht kein TOTP. Einschalten, Ausschalten, neue Codes und Passkey hinzufügen verlangen das Passwort. Notfall: `hapi setup --disable-2fa` / `--remove-passkeys`. Web: Code-Schritt und Passkey-Knopf im Login, Abschnitte in Einstellungen → Konto (QR über `qrcode`). Android: Code-Schritt, Passkey-Anmeldung über Credential Manager (wieder `androidx.credentials` 1.6.0), Hub liefert `/.well-known/assetlinks.json` für beide App-IDs mit dem Release-Zertifikat (`8E:B3:95:…:61:34`), überschreibbar per `HAPI_ANDROID_CERT_SHA256`/`HAPI_ANDROID_PACKAGES`. Passkeys anlegen nur im Web.

**Prod-Schritte nach dem Promote (Kevin, root):**
1. In `prod.env`: `HAPI_TRUST_PROXY=1` und `HAPI_CLIENT_IP_HEADER=cf-connecting-ip`, danach Hub neu starten.
2. Backup einrichten: `apt install cifs-utils`, `bash ops/install-backup.sh //<nas>/<freigabe>`, Zugangsdaten in `/etc/hapi/backup-smb.cred`.
3. Inhalt von `~/.claude/CLAUDE.md` in der Prod-Web-UI unter Einstellungen → Allgemein → Anweisungen eintragen, erst danach `~/.claude/CLAUDE.md` leeren (vorher würden Prod-Sessions die Anweisungen verlieren).

## Restrisiken

- Die übrigen Leitfäden unter `docs/guide/` und der Native-Vertrag unter `docs/api/` beschreiben an einigen Stellen noch Upstream-Funktionen (andere Agenten, Relay). Die Hinweise oben und `authentication.md`/`agents.md` haben Vorrang.
- Android wird nur in CI gebaut (kein lokales SDK). Die Unit-Tests und Lint laufen dort, ein Test auf echter Hardware (Login, Push, Dev-Variante mit `adb reverse`) steht aus.
- Toter Rest, der sich nicht ohne größeren Umbau herauslösen ließ (siehe Stufen 3, 4, 6): Gruppen-Layout in der Session-Liste (zeigt nur Altbestand), `prepareSessionStop`-No-op und `killSession`-Prepare-Pfad, agentenspezifische Felder der Android-New-Session-Maske, ungenutzte Locale-Keys.
- Login-Rate-Limit liegt im Speicher und startet mit dem Hub neu. Hinter einem Proxy muss `HAPI_TRUST_PROXY=1` gesetzt sein, sonst teilen sich alle Clients die Proxy-IP. Hinter Cloudflare zusätzlich `HAPI_CLIENT_IP_HEADER=cf-connecting-ip`, weil der erste Eintrag von `X-Forwarded-For` vom Client gefälscht werden kann (SOF-26).
- Der Tag `stage-2` ist aus Git nicht baubar (siehe Gate-Protokoll); Bezugspunkt ist `4dd65d5d`.

## Analyse 0.5: Zugriffe des Hubs außerhalb von HAPI_HOME

Quelle: Code-Analyse von `hub/src`. Der Hub importiert zur Laufzeit nichts aus `cli/src`, aus `shared` nur reinen Code (plus Lock-Verzeichnis neben `settings.json`).

**HAPI_HOME-Auflösung:** `hub/src/configuration.ts` (`HAPI_HOME`, `~` wird expandiert, Fallback `~/.hapi`, `DB_PATH` optional). Daneben gibt es abweichende Resolver:
- `scratchlistAttachments/storage.ts` expandiert `~` nicht → **wird repariert**.
- `cursor/*` mit Fallback `tmpdir()/hapi` → entfällt in Stufe 3.
- `tunnel/tunnelManager.ts` → entfällt in Stufe 2.

| Bereich | Art | Ziel | Schicksal |
|---|---|---|---|
| core `configuration.ts` | fs | `~/.hapi`-Fallback, `DB_PATH` | bleibt (Prod setzt `HAPI_HOME`) |
| core `web/server.ts` | fs | `web/dist` relativ zu cwd, nur in Dev ohne eingebettete Assets | bleibt (Binärdatei nutzt eingebettete Assets) |
| scratchlist | fs | eigene HAPI_HOME-Auflösung ohne `~` | Fix auf `configuration.dataDir` |
| fcm (direkt) | fs/net | Service-Account-JSON (Pfad konfigurierbar), `oauth2.googleapis.com`, `fcm.googleapis.com` | bleibt |
| fcm `androidPushConfig.ts` | net-cfg | Default `auto` → Relay `push.hapi.run` | Stufe 1.2/2: Default aus, nur `fcm` |
| push-native relay | net | `push.hapi.run` | Stufe 2 raus |
| push-ios / APNs | fs/net | `.p8`, `api.push.apple.com` | Stufe 2 raus |
| Web-Push | net | Push-Endpunkte der Browser | bleibt |
| telegram / serverchan | net | `api.telegram.org`, `sctapi.ftqq.com` | Stufe 2 raus (WxPusher/WeCom/QQ gibt es im Hub nicht) |
| tunnel / relay | spawn/net/fs | `tunwg`, `relay.hapi.run`, `app.hapi.run` | Stufe 2 raus |
| voice | net | OpenAI, Deepgram, Groq, ElevenLabs, Gemini Live, Qwen | Stufe 4 raus |
| titleSuggestion / inputTranslation | net | nur bei gesetzten Provider-Variablen | bleibt (opt-in, Default aus) |
| cursor | fs/spawn | `~/.cursor/**`, `tmpdir`, `agent acp`, `taskkill` | Stufe 3 raus |
| codexExtras | fs/spawn | `Codex.app`, `pwsh`, `osascript`, `pgrep`, `open` | Stufe 3 raus |

**Ergebnis nach Stufe 2–4:** Der Hub startet keine Prozesse mehr. Dateisystemzugriffe gibt es nur noch in HAPI_HOME und auf die FCM-Service-Account-Datei (nur lesend). Git- und Dateiansicht sowie das Terminal laufen per RPC über die CLI, der Hub braucht also keinen Zugriff auf Arbeitsverzeichnisse. Ausgehend bleibt nur HTTPS zu Web-Push-Endpunkten und FCM. Daraus folgt die Härtung in `ops/systemd/hapi-prod-hub.service` (`ProtectSystem=strict`, `ProtectHome=yes`, `ReadWritePaths=/var/lib/hapi/prod`, keine Capabilities, Syscall-Filter).

## Offen

- Doku unter `docs/guide/` und `docs/api/` weiter auf den Fork zuschneiden (siehe Restrisiken).
- Android: agentenspezifische New-Session-Felder und Chat-Weichen für entfernte Flavors entfernen; Test auf echter Hardware.
- Toter Rest aus Stufe 3/4 (Gruppen-Layout, Stop-Prepare-Pfad, Locale-Keys) bei Gelegenheit entfernen.
- Playwright: `code-wrap-scroll.spec.ts` „does not resume tail-follow … inside a reasoning pane“ (2 Fälle) ist seit SOF-160 rot (vermutlich wie bei `history-load` programmatisches Scrollen ohne Eingabe); `scrollbar-auto-hide.spec.ts` startet einen eigenen Browser (Build 1228, lokal nicht installiert). Die Playwright-Specs laufen in keiner CI.

### Server-Nacharbeiten (Review vom 2026-12-04)

Erledigt: globale Regeln und Guard-Hook (`~/.claude/CLAUDE.md`, `~/.claude/settings.json`, `~/.claude/hooks/guard-bash.sh`), Git-Identität global, `AGENTS.md` gekürzt, Test-Leck `claudeRemote.test.ts` behoben, Claude-Update-Ablauf (`scripts/claude-version.sh`).

- **Happy endgültig entfernen:** Der Dienst ist abgeschaltet, aber noch installiert. Später `npm rm -g happy`, `~/.happy` (2,4 GB Logs) löschen und die Unit `/etc/systemd/system/happy-daemon.service` entfernen (Kevin, root).
- **Backups (B5):** täglicher Timer für `/var/lib/hapi/prod` (sqlite `.backup`) und `~/.claude/projects` (Transkripte, nötig für Resume) auf den NAS.
- **Monitoring (B11):** z. B. Uptime Kuma auf `/health` von Prod mit Push-Benachrichtigung.
- **Aufräumen:** E2E-Cleanup lässt Einträge `projects["/home/kevin/projekte-dev/e2e/…"]` in `~/.claude.json` zurück (aktuell 10).

Ebenfalls erledigt (2026-12-04): Dev-Runner-Unit mit `HAPI_CLAUDE_PATH` ist installiert (Dev-Release `0.37.1-kev.2-fd8df200d714`). `deploy-dev.sh` ignoriert ein aus Prod-Sessions geerbtes `HAPI_API_URL=…:3006`, statt abzubrechen. Sprache für Artefakte: Deutsch (Regel in `~/.claude/CLAUDE.md`); bestehende englische Dateien dieses Forks bleiben englisch.
