# Task: feature/site-mobile-focus (approved by Lucas 25.11.2026 10:47 CET)

Work in this repo. Read CLAUDE.md first and follow all its conventions. Merge, release, store submission and deploy are NOT approved: only create the branch, commit, push it, and open ONE PR against main with `gh pr create`. Never merge. No "Deploy" commits, do not touch the deploy process.

Setup: `git checkout main && git pull --ff-only && git checkout -b feature/site-mobile-focus`.
BEFORE changing anything: build the site (`python3 tools/site_build.py`) and take "before" mobile screenshots with Puppeteer (tests/ has puppeteer) at 390x844 (deviceScaleFactor 2, full page AND first viewport) for `/` and `/de/`, saved to ~/Documents/GitHub/CursorDuck-shots/before/ (outside the repo, do not commit). Also record the full-page height in px.

## Content (one PR, several commits are fine)
1. **Mobile decluttering of the website (main wish)**: On phones cursorduck.com is one extremely long scroll (feature cards, try-it cards, tricks, models, etc.). Group it into collapsible sections / sub-page-like groups (e.g. <details>/<summary> accordions by category, a compact tab/chip navigation, tricks and models collapsed by default), so everything is still there but much less scrolling. Desktop may stay similar. Requirements: keyboard accessible, correct aria-expanded where you use custom toggles (prefer native <details>), WCAG AA contrast, works in /de/ (all new strings in site/de.json), SEO content stays in the DOM (no lazy injection of text), absolute paths, plain HTML/CSS/JS. Opening a section via an anchor link / hash should auto-open it. Goal: mobile full-page height drastically reduced (report before/after px).
2. **Focus mode on the website**: wire the host logic from src/content.js (focusHoldNow, ~lines 71-108: password field focused or fullscreen video -> the duck steps away and returns with "!") into site/site.js, plus a try-it card with a password field (the FAQ already promises this). Esc must never be intercepted.
3. **Badges and gift collection as a non-persistent preview** (like passDay() / the day counter in site/site.js): a compact view analogous to the popup (popup/popup.js), collapsed by default.
4. **GitHub Action** `.github/workflows/unit-tests.yml` running `node tests/unit.mjs` on push and pull_request (check whether unit.mjs needs npm install in tests/; keep it minimal). GitHub-hosted Actions may be blocked by billing - create it anyway and mention that in the PR body.
5. Optional, only if time: a mini settings panel (size, speed, duckling count) without storage. Skip it if it hurts the mobile structure.

## Rules
- Project language English (code, commits, PR). German is the product language: new strings in the same commit into site/de.json (and _locales/de if extension strings change).
- Extension stays ES5 with no dependencies. Esc is never intercepted. Duck never steals page input.
- NEVER touch, read or print ../CursorDuck.pem or ../CursorDuck.crx. Never commit `.grok/` (don't add it to .gitignore either unless trivial - leave it).
- The Mac is the owner's work machine: run builds/tests one after another, gently.

## Tests (all must pass, report results)
- `node tests/unit.mjs`
- `python3 tools/site_build.py`, then `node tests/e2e.mjs chrome` (incl. site: tests). Add new site: tests for focus mode and the accordion/sections (and badges preview).
- `node tests/perf.mjs` must not get worse than main.
- "After" screenshots, same setup, into ~/Documents/GitHub/CursorDuck-shots/after/ (also one with a section opened, and the focus-mode card).

## Finish
Push the branch, open the PR (English body: summary, screenshots description with before/after heights, test results, note about Actions billing, note "not deployed, needs Lucas' approval"). Then write a short final summary to ~/Documents/GitHub/CursorDuck-shots/REPORT.md including the PR URL, what was done/skipped, test results, and screenshot file list. Answer your own permission questions yourself (auto mode); only stop and ask if something involves secrets or production.
