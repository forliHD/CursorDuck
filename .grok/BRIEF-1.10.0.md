# CursorDuck 1.10.0 – Auftrag (von Lucas freigegeben am 13.11.2026 00:22 MEZ)

Baue CursorDuck v1.10.0 mit genau diesen drei Wunsch-Ideen von cursorduck.com (Wunschteich, siehe https://cursorduck.com/api/ideas):

1. **Vogelzug im Herbst** (6 Stimmen): Ab und zu überquert ein kleines V aus Vögeln den oberen Rand der Seite. Die Ente schaut hoch und quakt ihnen nach. Saisonal von September bis November (nicht nur Oktober), damit es jetzt im November schon sichtbar ist. Selten genug, dass es nicht nervt; respektiert reduced motion, Leistungsmodus ("Sanfter auf langsamen Computern") und bestehende Einstellungen.
2. **Entenbabys, die heranwachsen** (4 Stimmen): Die Küken wachsen langsam mit den Tagen, die man zusammen verbringt (mehrere sichtbare Wachstumsstufen). Irgendwann sind sie ausgewachsene Enten und ein neues flauschiges Küken schlüpft. Zustand lokal/synchron in storage wie die übrigen Daten, migrationssicher für bestehende Nutzer.
3. **Tagzähler** (Teil der Idee "Tagzähler und eine Heimseite", 1 Stimme): Zähler, wie viele Tage in Folge man mit den Enten verbracht hat, sichtbar im Popup. Die Heimseite mit Möbeln ist NICHT Teil dieses Releases. Tagzähler und Küken-Wachstum sollen sich dieselbe Tageslogik teilen (passt zum täglichen Geschenk aus 1.9.0; Zeitzone/Mitternacht, Lücken, Uhrumstellung sauber behandeln).

## Vorgehen
- Branch `feature/v1.10.0` von aktuellem `origin/main`. Folge Stil, Architektur und Konventionen von 1.9.0 (PR #15), inkl. i18n Deutsch/Englisch, Website-Texte (Changelog/Update-Seite vorbereiten, aber NICHT deployen), Versionsnummern, `site/releases.json` nur vorbereiten.
- **Gründlich testen (Lucas' ausdrücklicher Wunsch):** Unit-Tests für Tageslogik (Streak, Lücken, Zeitzonen, Monatsgrenzen, Saisonfenster), Wachstum und Migration; Linter; die komplette Browser-Testmatrix (Chrome und Firefox) wie bei 1.9.0, zweimal hintereinander grün; Performance-/Lastmessung wie bei 1.9.0, keine Regression. Eigenes Code-Review vor dem PR und Findings beheben.
- PR gegen main öffnen, ZIPs für Chrome und Firefox nach `dist/` bauen, Kurzanleitung zum manuellen Testen (inkl. wie man Vogelzug, Wachstum und Zähler schnell auslöst, z. B. Debug-Schalter) und Store-Update-Kit `dist/STORE-UPDATE-1.10.0.md` vorbereiten.

## Strikt verboten ohne Lucas' ausdrückliche Freigabe
- KEIN Merge nach main, KEIN Tag, KEIN GitHub-Release, KEIN Deploy von cursorduck.com, KEINE Store-Einreichung (Chrome, Edge, AMO), KEINE Änderung der Ideen-Status im Admin.
- Wenn alles fertig ist: anhalten und auf Freigabe warten.

Nur Abo, nie API-Billing. Bei "API Usage Billing" sofort stoppen.
