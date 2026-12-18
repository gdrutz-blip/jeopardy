# Class Review Game: project notes for a second opinion

These notes describe a small website so another reviewer (human or AI) can give feedback without needing any earlier conversation. Repository: `gdrutz-blip/jeopardy`. Live site: https://gdrutz-blip.github.io/jeopardy/

## 1. What it is and who it's for

A free, Jeopardy-style review game for a Grade 8 science teacher in Ontario. It replaced a paid Factile subscription. Typical use: the class before a unit test, two classes of about 30 students, 40-minute periods, one laptop driving a projector.

How a game runs:

- One board of up to 6 categories by up to 6 questions (normally 5 by 5), plus an optional Final question.
- Students sit in teams (6 to 8 teams of about 4 recommended; the game allows up to 12).
- **Every team answers every question.** The teacher opens a tile, teams write on mini whiteboards, a writing timer runs (default 30 s), then a "3, 2, 1, boards up" countdown. The answer stays hidden until the teacher reveals it, so they can check every board first. It never auto-reveals.
- The teacher marks each team Right, Wrong or Pass. Right adds the tile value, Wrong subtracts the full value (scores can go negative), Pass is 0.
- The teacher can go to Final at any time. Teams wager 0 up to max(score, 500).
- No Daily Doubles (a deliberate choice).
- Ends with a podium, confetti, and a "Questions to review" list (questions the fewest teams got right).

Other features: random question with a scramble animation, Everyone right/wrong buttons, team colours, optional Comeback question (once, roughly halfway, last-place team(s) score double if right), +15 s button, optional class-end clock that warns 8 minutes before the bell, score adjustments, Undo, auto-save after every step, printable answer sheet, images (including Google Drive share links), an in-site question editor, and a "Make a board" grid for typing a new board without a spreadsheet.

Privacy: nothing is sent to a server. Games, prefs and imported sets live in `localStorage` on the computer running the game. The only network calls are loading the site itself, fetching a public Google Sheet as CSV when the teacher pastes a Sheet link, and loading image URLs.

## 2. How to run and deploy

- **Run locally:** open `index.html` in a browser. No build step, no dependencies, no server needed (the built-in sets are a JS file, not fetched CSVs, so it works from `file://`).
- **Deploy:** GitHub Pages, deploying from the `main` branch root. `.nojekyll` is present so Pages serves files as-is.
- **Cache busting:** `index.html` loads `style.css?v=9`, `sets/builtin.js?v=9` and `app.js?v=9`. Bump the number on every change so classroom laptops pick up the new version.
- **Adding a built-in question set:** put a CSV in `sets/`, add a display name to `NAMES` in `tools/build_sets.py`, run `python3 tools/build_sets.py` to regenerate `sets/builtin.js`, bump `?v=`, commit.
- Changes ship by merging pull requests to `main`.

## 3. File structure

| File | What it does |
| --- | --- |
| `index.html` | Bare shell: one `<main id="app">`, loads the stylesheet, `sets/builtin.js`, then `app.js`. |
| `app.js` (~1,900 lines) | The whole app in one IIFE, plain ES5-style JavaScript, no framework (the printable answer sheet opens in a new window with its own inline styles). See section 4. |
| `style.css` (~520 lines) | All styling: projector-friendly board, large type, team colours, timer states, podium, small-screen and reduced-motion media queries. |
| `sets/*.csv` | Source of truth for built-in question sets (Cells, Water Systems, Systems in Action, Fluids, Holiday Figurative Language). |
| `sets/builtin.js` | Generated. `window.BUILTIN_SETS = [{id, name, csv}, ...]`. Don't edit by hand. |
| `tools/build_sets.py` | Regenerates `sets/builtin.js` from the CSVs. Holds the display-name table. |
| `README.md` | Teacher-facing feature list, CSV format, keyboard shortcuts. |
| `.nojekyll` | Tells GitHub Pages not to run Jekyll. |

## 4. How `app.js` is organised

Sections in order (marked with `// ---------- ... ----------` comments):

1. **Constants:** localStorage keys (`crg.sets`, `crg.game`, `crg.prefs`, `crg.boardDraft`), limits (`MAX_TEAMS = 12`, `MAX_CATEGORIES = 6`, `MAX_ROWS = 6`, `WARN_MINUTES = 8`, `FINAL_MIN_WAGER_CAP = 500`), team colour palette, CSV template.
2. **Storage helpers:** `load`/`save`/`remove` wrap `localStorage` with JSON and try/catch.
3. **Utilities:** HTML escaping (`esc`), number formatting, ids, Google Drive link to thumbnail URL conversion (`imgUrl`).
4. **CSV parsing:** a hand-written parser (`parseDelimited`) that handles quotes and auto-detects tab vs comma (tab means pasted from Google Sheets). `normalizeRows` finds columns by header name if there's a header. `buildFromRows` turns rows into `{categories, final, errors, warnings}`.
5. **Google Sheets import:** `sheetCsvUrl` turns a Sheet link into a `gviz/tq?tqx=out:csv` URL (keeps the `gid` tab), `fetchSheet` fetches it and gives friendly errors if the sheet isn't shared publicly.
6. **Question sets:** built-in sets (read-only, ids prefixed `builtin:`) plus saved sets in localStorage. Editing a built-in set saves a personal copy.
7. **Prefs:** team names, colours, timers, class-end time, sound, comeback, last selected set.
8. **Game state:** one `game` object, saved to localStorage after every change. Shape:
   `{ id, setName, setId, started, teams:[{name, score, color}], categories:[{name, questions:[{value, q, a, img, row, played, results}]}], final:{category, q, a, img, stage, wagers, results}, picker, history:[...], phase: board|question|final|end, current:{ci, qi, stage: ask|answer, marks, comeback}, settings:{...}, comebackUsed }`
9. **Sound:** Web Audio beeps (no audio files).
10. **Timer and class clock.**
11. **Rendering:** `render()` picks a view (setup, edit, make, or the game phase) and rebuilds `#app.innerHTML` from template strings. Every view is a `renderX()` function returning HTML.
12. **Editor and Make a board:** spreadsheet-like grids with validation messages; the Make a board draft auto-saves.
13. **Actions:** `startGame`, `openQuestion`, `showAnswer`, `scoreDone`, `undo`, `startFinal`, `finalDone`, `endGame`, `boardsUpCountdown`, `randomQuestion`, answer sheet printing, etc. Each scored step pushes a `history` entry with per-team deltas so Undo can reverse it.
14. **Event handling:** delegated `click`, `input`, `change` listeners on `#app` dispatching on `data-action`, plus a global `keydown` for shortcuts.

Keyboard: Space advances (random question, reveal, Done) · 1 to 9, 0 cycle a team's mark · A everyone right · Enter done · R random · B boards up · T timer · + add 15 s · Esc back to board · F full screen.

## 5. Question set format

CSV or tab-separated, columns in this order (header row optional but recommended):

```
Category,Value,Question,Answer,Image
Cell Basics,100,Which organelle controls the cell and holds its DNA?,Nucleus,
Cell Basics,200,Name the TWO structures found only in plant cells.,Cell wall and chloroplasts,
Cell Basics,SPARE,A backup question the game ignores,Its answer,
Osmosis in Action,FINAL,The Final question,Its answer,
```

Rules the parser applies:

- `Value` is a number for board tiles, `FINAL` for the Final (first one wins), `SPARE` for backup questions (counted, not played; printed on the answer sheet).
- Categories are grouped by name (case-insensitive) in first-seen order; tiles sort by value. A blank value becomes 100, 200, ... by position.
- More than 6 categories or 6 questions per category: extras are dropped with a warning.
- A row with an answer but no question, or no category, is an error. No answer is a warning.
- `Image` is optional: any image URL, or a Google Drive share link (file shared "Anyone with the link"), which is rewritten to a Drive thumbnail URL.

Ways to load a set: built-in dropdown, paste rows from Google Sheets, upload a CSV, paste a public Google Sheet link (with "Reload from sheet"), or type one in Make a board.

Authoring convention used so far: 5 categories by 5 questions, plus a Final and 2 spares per category, with short answers that fit on a whiteboard. Example: `sets/grade8-cells-review.csv`.

## 6. Key design decisions (and why)

- **Static site, no framework, no build step.** The teacher maintains it with AI help and hosts it free on GitHub Pages. Opening `index.html` directly works.
- **Single `app.js` with string templates and full re-render.** Simple to reason about; the DOM is small so re-rendering is cheap. Delegated events avoid rebinding.
- **localStorage only, no accounts or backend.** Student privacy and zero cost. Trade-off: data is per-browser, per-computer.
- **Everyone answers every question** instead of buzz-in. Keeps all ~30 students engaged and suits whiteboards.
- **Teacher-controlled reveal.** The teacher wants to check every board before the answer appears.
- **Full-value penalty for wrong answers, negative scores allowed, Final wager capped at max(score, 500)** so trailing teams can still come back.
- **Comeback question instead of Daily Doubles:** one controlled catch-up moment.
- **Built-in sets compiled into JS** so they load from `file://` and from Pages without a fetch.
- **Auto-save on every step** so a refresh, crash or bell doesn't lose the game.
- **Ideas considered and declined by the teacher:** exporting missed questions, a per-class board randomizer.

## 7. Known limitations

- No automated tests. Parsing, scoring, undo and Final logic are only tested by hand.
- One ~1,900-line file with shared mutable state (`game`, `ui`, `prefs`, `timer`) in closure scope.
- Full `innerHTML` re-renders can drop focus or input state; there's code to re-focus `[data-autofocus]`, but it's a known source of small UI glitches.
- localStorage is per browser and can be cleared; there's no export or backup of saved sets beyond "Download CSV". Quota errors are silently ignored.
- Google Sheet import depends on the undocumented `gviz` CSV endpoint and the sheet being public.
- Drive image links depend on the `drive.google.com/thumbnail` endpoint and public sharing; these can break or be blocked by school networks.
- Cache busting is a manual `?v=` bump; forgetting it means laptops may run stale code.
- The game assumes one screen. There's no separate presenter view (answer visible to the teacher only).
- Accessibility hasn't been audited (colour contrast on team colours, screen reader flow).
- Tested mainly in Chrome on a classroom laptop.

## 8. Open questions worth a second opinion

1. **Code structure:** is the single-file vanilla JS approach still the right call at ~1,900 lines, or should it be split into modules (ES modules work on Pages, but not from `file://`)? Any low-risk refactors with the biggest payoff?
2. **Bugs:** please look for edge cases in `buildFromRows` (CSV parsing), `scoreDone`/`undo` (history and deltas, especially with the Comeback question), `finalDone` and wager handling, and the timer/boards-up state machine (`timerStart`, `timerAdd`, `boardsUpCountdown`, `revealAfterBoardsUp`).
3. **Scoring and game design:** are full-value penalties too harsh for Grade 8? Is the Final cap of max(score, 500) and the Comeback rule fair and simple enough for students to understand?
4. **Classroom flow:** anything that would make a 40-minute period run smoother (fewer clicks, better use of keyboard, pacing)?
5. **Robustness:** better ways to handle Google Sheets and Drive images on locked-down school networks? Should there be an "export all my data" backup?
6. **Testing:** what's the lightest way to add tests to a no-build static site (for example, plain HTML test page, or Node running the parser)?
7. **Accessibility and readability on a projector:** font sizes, contrast, colour-blind-safe team colours.
8. **Security:** content is inserted with `innerHTML` after `esc()`; is escaping applied everywhere it needs to be, including image URLs and imported CSV text?
