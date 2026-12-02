# Redbull Watcher
Offline-first PWA (reines HTML/CSS/JS, kein Build, keine CDN). Dateien: index.html, style.css, core.js (Logik), app.js (UI), sw.js, manifest.webmanifest, icons/.
- Tests Logik: `node test.js`
- UI-Test (headless Chrome): `/workspace/rbw-tools/ui-test.js` (playwright-core)
- Lokal testen: `python3 -m http.server 8000` -> http://localhost:8000 (localhost zählt als sicher)
- Hosting: Ordner auf einen HTTPS-Host (z. B. GitHub Pages) legen, einmal in Chrome/Android öffnen -> Menü "Zur Startseite hinzufügen / App installieren". Danach läuft alles offline.
- Bei Änderungen an Dateien in sw.js `CACHE` hochzählen.
