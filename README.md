# Class Review Game

A free, Jeopardy-style review game for whole-class review on a projector. One board of 5 categories by 5 questions, plus a Final question.

- **Every team plays every question.** Teams write answers on whiteboards and hold them up together. Right adds the tile's points, wrong subtracts them, a blank board is a pass.
- **Fast scoring.** After the answer shows, tap Right, Wrong or Pass for each team (or press number keys), then Done.
- **Go to Final at any time**, skipping questions still on the board. Teams wager from 0 up to their score, or up to 500 if their score is lower.
- **Auto-saves** after every question, so a refresh or the bell doesn't lose the game.
- **Questions to review** at the end: the questions the fewest teams got right.
- **Random question** button: a quick scramble across the open tiles lands on one.
- **"3, 2, 1, boards up"** countdown, one second per number. The answer stays hidden until you reveal it, so you can check every board is up.
- **One team at a time** (Options > Answering): turns boards up off for a game more like the TV show. A team answers out loud; Wrong takes the points away and another team can try, Right reveals the answer and that team picks next. Final is still answered by every team. Boards up stays the default.
- **Writing timer** (default 30 seconds, real seconds, starting as soon as the question opens) ticks for the last 10 seconds, then runs "3, 2, 1, boards up". **+15 s** (or the + key) gives more writing time, even after time is up.
- **Answer sheet**: print every question, answer and spare in a set before class (Answer sheet button next to the set).
- **Everyone right / Everyone wrong** buttons (A key for everyone right) alongside per-team number keys.
- **Team colours** chosen at setup, and a **podium** with confetti at the end.
- Optional **Comeback question**: once, about halfway through, the last-place team scores double if right.
- **Make a board**: type your own categories, questions and answers into a blank board, then save it and play, or download it as a CSV to reuse. An unfinished board is kept on the computer until you save it.
- **Edit questions in the game**: fix a typo or change any question, answer, value or category right on the site, then download the corrected CSV. Built-in sets are saved as your own copy. During a game, the Edit button on a question fixes it on the spot.
- **Pictures**: put an image link in the Image column. Google Drive share links work if the file is shared as "Anyone with the link".
- Optional class-end clock with a reminder to go to Final, score adjustments and Undo.

Nothing is sent anywhere: games and question sets are stored in the browser on the computer running the game. Use **Backup, Download backup** on the setup screen to keep a copy of your own sets and settings, and **Load a backup** to bring them back on another computer or after clearing the browser.

## Question sets

Use a spreadsheet with these columns:

| Category | Value | Question | Answer | Image (optional) |
| --- | --- | --- | --- | --- |
| Cell Basics | 100 | Which organelle controls the cell? | Nucleus | |
| Cell Basics | SPARE | A spare question, ignored by the game | ... | |
| Osmosis in Action | FINAL | The Final question | ... | |

Load it on the setup screen by pasting rows from Google Sheets, uploading a CSV file, or giving a Google Sheet link (shared as "Anyone with the link can view").

No spreadsheet? Click **Make a board** on the setup screen. Pick how many categories and questions, type them into the grid (plus an optional Final), then click **Save and play**. **Download CSV** gives you the same file format to keep or share.

To change a set after loading it, click **Edit** next to it on the setup screen (or **Edit questions** under the preview before saving). Click **Download CSV** to get the fixed file back.

## Library categories

The setup screen groups question sets by category (Science, Other, ...). Click a category name to fold it away; the game remembers which ones are folded.

- **Built-in sets:** the folder is the category. `sets/science/*.csv` shows under Science and `sets/other/*.csv` under Other. To add a category, make a new folder such as `sets/math/` or `sets/social-studies/` (shown as "Social Studies") and put CSV files in it. A CSV directly in `sets/` goes under Other, and Other is always listed last. File names must be unique across folders.
- **Your own sets:** pick or type a Category when you save a set, make a board or edit a set. Typing a new name starts a new category. To move a set, click Edit and change its Category. Sets saved before categories existed are under Other.

Built-in sets live in `sets/<category>/*.csv`. After adding or editing one, run `python3 tools/build_sets.py` to rebuild `sets/builtin.js`.

## Files

- `index.html` loads `style.css`, `sets/builtin.js`, `parser.js` and `app.js`, each with the same `?v=` number. Raise that number on every change so browsers load the new files.
- `parser.js`: reading and writing question sets (CSV parsing, building the board, picture links, CSV downloads). No page code, so the tests can load it.
- `app.js`: the game itself.
- `sets/builtin.js` is made by `tools/build_sets.py` from `sets/<category>/*.csv`. Don't edit it by hand.

## Tests

Run `node tests/run.js` (Node only, nothing to install). It tests `parser.js` and checks that the `?v=` numbers match and that `sets/builtin.js` is up to date with the CSV files.

## Running it

Open `index.html` in a browser, or publish the repository with GitHub Pages (Settings, Pages, deploy from the `main` branch).

## Keyboard

Space moves the game on: random question from the board, reveal the answer, then Done once at least one team is marked · 1–9, 0: mark a team (Right, Wrong, Pass) · A: everyone right · Enter: done · R: random question · B: boards up countdown · T: timer · +: add 15 seconds · Esc: back to board · F: full screen.
