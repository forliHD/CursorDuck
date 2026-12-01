# Release 1.10.0 – Freigabe von Lucas (13.11.2026, 08:21 MEZ)

Lucas hat 1.10.0 getestet: "sieht gut aus, release in allen Stores und Webseite updaten. Auch bitte die Ente, die dort schwimmt, mit den neuen Features aus den letzten Versionen ausstatten."

Freigegeben sind: Merge, Tag, GitHub-Release, Website-Deploy, Store-Einreichungen und die Admin-Markierung der Ideen. Gemacht wird es wie bei 1.9.0.

## A. Release 1.10.0
1. PR #16 squash-mergen. Den Titel mit `[CF-Pages-Skip]` lassen, damit die Website erst mit Teil B live geht.
2. Tag v1.10.0 setzen und ein GitHub-Release mit den beiden ZIPs aus dist/ anlegen. Die ZIPs nicht neu bauen, außer main weicht vom PR ab.
3. Bei Chrome Web Store, Microsoft Edge Add-ons und Firefox AMO einreichen, mit den Texten, Zahlen (76 Abzeichen, 21 Trick-Knöpfe) und Prüfer-Hinweisen aus dist/STORE-UPDATE-1.10.0.md. Die korrigierte Formulierung zu Klicks und Ziehen in den Store-Beschreibungen ist mit freigegeben. Für Chrome tools/cws-submit.mjs nehmen. Bei jedem Store prüfen, dass die Einreichung wirklich abgeschickt wurde und den Status notieren (in Prüfung oder öffentlich).
4. Admin-Modus des Wunschteichs: "Bird migration in autumn" und "Ducklings that grow up" auf "Built in 1.10.0" setzen. "Day counter and a home webpage" nicht als gebaut markieren, weil nur halb gebaut.

## B. Website-Ente mit den neuen Features
Die Ente, die auf cursorduck.com schwimmt, soll die Features der letzten Versionen bekommen (mindestens 1.8–1.10, gerne auch ältere, die ihr fehlen):
- 1.9: ziehen, Abtauchen mit Esc, treibende Blätter, auf der Website sinnvoll umgesetzt.
- 1.10: Vogelzug im Herbst, gerne mit einem Knopf zum Auslösen. Heranwachsende Küken in einer kurzen Vorschau. Den Tagzähler nur, wenn er auf der Website sinnvoll ist.
Bitte vorher prüfen, was die Website-Ente heute kann und was ihr fehlt. Den Engine-Code wenn möglich wiederverwenden statt doppelt pflegen. Die Leistung darf nicht spürbar schlechter werden, reduced motion wird beachtet, Mobil und Touch funktionieren. Kein Tracking, kein neuer Speicher ohne Datenschutz-Hinweis.
Eigener Branch und PR. Testen: Chrome und Firefox, Desktop und Mobil-Viewport, die bestehenden Website-Tests grün, keine Konsolenfehler, Screenshots. Danach selbst mergen, OHNE `[CF-Pages-Skip]`, damit cursorduck.com mit releases.json 1.10.0 live geht. Nach dem Deploy prüfen, dass die Live-Seite 1.10.0 zeigt und die Ente die neuen Features hat.

## Regeln
- Nur Abo, keine API-Abrechnung. Nichts kaufen.
- Fragt ein Store nach Login oder 2FA, die nicht da sind: anhalten und in einer Zeile genau melden, was fehlt.
- Am Ende eine kurze Zusammenfassung auf Deutsch: Merge-Commit, Release-Link, Status je Store, Website-PR und Deploy, Admin-Markierung, Offenes.
