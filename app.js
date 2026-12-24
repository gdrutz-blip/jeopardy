/* Class Review Game: a Jeopardy-style board for whole-class review.
 * Everything runs in the browser. Games and question sets are kept in
 * localStorage on this computer; nothing is sent anywhere.
 */
(function () {
  "use strict";

  // ---------- Constants ----------
  var KEYS = {
    sets: "crg.sets",
    game: "crg.game",
    prefs: "crg.prefs",
    draft: "crg.boardDraft",
  };
  var MAX_TEAMS = 12;
  var P = window.CRG_PARSER; // parser.js, loaded before this file
  var MAX_CATEGORIES = P.MAX_CATEGORIES;
  var MAX_ROWS = P.MAX_ROWS;
  var parseDelimited = P.parseDelimited, normalizeRows = P.normalizeRows, toCsv = P.toCsv, rowsToCsv = P.rowsToCsv,
    buildSet = P.buildSet, buildFromRows = P.buildFromRows, sheetCsvUrl = P.sheetCsvUrl, safeImgUrl = P.safeImgUrl,
    groupSets = P.groupSets, setCategory = P.setCategory;
  var WARN_MINUTES = 8;
  var FINAL_MIN_WAGER_CAP = 500;
  var SHEET_TIMEOUT_MS = 20000;
  var MAX_TOASTS = 3;
  var PALETTE = ["#e6194b", "#3cb44b", "#ff9f1c", "#4363d8", "#a24bd8", "#2ec4b6",
    "#f032e6", "#9a6324", "#bcf60c", "#ff6b6b", "#008080", "#fabebe"];
  var TEMPLATE_CSV =
    "Category,Value,Question,Answer,Image\n" +
    "Category A,100,An easy question,Its answer,\n" +
    "Category A,200,A slightly harder question,Its answer,\n" +
    "Category B,100,Another easy question,Its answer,\n" +
    "Category A,SPARE,A spare question (not used in the game),Its answer,\n" +
    "Final topic,FINAL,The Final question,Its answer,\n";

  // ---------- Storage helpers ----------
  function load(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* storage blocked or full: the game still works, it just won't resume */
    }
  }
  function remove(key) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  // ---------- Small utilities ----------
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function fmt(n) {
    var sign = n < 0 ? "-" : "";
    return sign + Math.abs(n).toLocaleString("en-CA");
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function $(sel) { return document.querySelector(sel); }

  function imgHtml(u) {
    if (!u) return "";
    var src = safeImgUrl(u);
    if (!src) return '<p class="muted small">This question\'s picture link isn\'t a web link (it should start with https://), so it isn\'t shown.</p>';
    return '<img class="qimg" src="' + esc(src) + '" alt="" onerror="this.outerHTML=\'<p class=&quot;muted small&quot;>The picture for this question did not load. Check that its link is shared publicly.</p>\'">';
  }
  function teamColor(i) { return (game && game.teams[i] && game.teams[i].color) || PALETTE[i % PALETTE.length]; }
  function dot(i) { return '<span class="dot" style="background:' + teamColor(i) + '"></span>'; }

  function download(filename, text, type) {
    var blob = new Blob([text], { type: type || "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function fetchSheet(link) {
    var url = sheetCsvUrl(link);
    if (!url) return Promise.reject(new Error("That doesn't look like a Google Sheets link."));
    // no-store: always get the sheet as it is now, not a copy saved before your last edit.
    var opts = { cache: "no-store" };
    var stopper = typeof AbortController === "function" ? new AbortController() : null;
    var giveUp = null;
    if (stopper) {
      opts.signal = stopper.signal;
      giveUp = setTimeout(function () { stopper.abort(); }, SHEET_TIMEOUT_MS);
    }
    return fetch(url, opts).then(function (res) {
      if (!res.ok) throw new Error("Google returned an error (" + res.status + "). Is the sheet shared as \"Anyone with the link can view\"?");
      return res.text();
    }).then(function (text) {
      clearTimeout(giveUp);
      if (/^\s*</.test(text)) throw new Error("Couldn't read the sheet. Share it as \"Anyone with the link can view\" and try again.");
      return text;
    }, function (err) {
      clearTimeout(giveUp);
      if (err && err.name === "AbortError") throw new Error("Google Sheets didn't answer in " + SHEET_TIMEOUT_MS / 1000 + " seconds. Check the internet connection and try again.");
      if (err instanceof TypeError) throw new Error("Couldn't reach Google Sheets. Check the internet connection and try again.");
      throw err;
    });
  }

  // ---------- Question sets ----------
  function builtinSets() {
    return (window.BUILTIN_SETS || []).map(function (s) {
      return { id: "builtin:" + s.id, name: s.name, category: s.category || P.OTHER, csv: s.csv, builtin: true };
    });
  }
  function savedSets() { return load(KEYS.sets, []); }
  function allSets() { return builtinSets().concat(savedSets()); }
  function findSet(id) {
    return allSets().filter(function (s) { return s.id === id; })[0] || null;
  }
  function storeSet(set) {
    var sets = savedSets().filter(function (s) { return s.id !== set.id; });
    sets.unshift(set);
    save(KEYS.sets, sets);
    // Unfold its category so the saved set shows.
    var at = prefs.closedCats.indexOf(setCategory(set).toLowerCase());
    if (at >= 0) { prefs.closedCats.splice(at, 1); savePrefs(); }
  }
  // A typed category, matched to an existing one whatever its capitals.
  function cleanCat(name) { return P.cleanCategory(name, P.categoryNames(allSets())); }
  // The category box: type a new name to start a new category, or pick one.
  function categoryField(id, attrs, value) {
    var opts = P.categoryNames(allSets().concat([{ category: "Science" }]));
    return '<div class="field cat-field"><label for="' + id + '">Category</label>' +
      '<input type="text" id="' + id + '" list="' + id + '-list" maxlength="40" ' + attrs + ' value="' + esc(value || P.OTHER) + '" placeholder="Other" autocomplete="off">' +
      '<datalist id="' + id + '-list">' + opts.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("") + "</datalist></div>";
  }
  function deleteSet(id) {
    save(KEYS.sets, savedSets().filter(function (s) { return s.id !== id; }));
  }

  // ---------- Preferences ----------
  var prefs = Object.assign({
    teamNames: ["Team 1", "Team 2", "Team 3", "Team 4", "Team 5", "Team 6"],
    timer: 30,
    finalTimer: 60,
    endTime: "",
    sound: true,
    comeback: false,
    boardsUp: true, // every team answers on a whiteboard; off = one team answers at a time
    teamColors: [],
    setId: null,
    closedCats: [], // library categories folded shut on the setup screen
  }, load(KEYS.prefs, {}));
  if (!Array.isArray(prefs.closedCats)) prefs.closedCats = [];
  function prefColor(i) { return prefs.teamColors[i] || PALETTE[i % PALETTE.length]; }
  function savePrefs() { save(KEYS.prefs, prefs); }

  // ---------- Game state ----------
  var game = load(KEYS.game, null);
  var ui = {
    view: game && game.phase !== "end" ? "setup" : "setup",
    importTab: "paste",
    importText: "",
    importName: "",
    importCat: "",
    importSheet: "",
    importMsg: null,
    preview: null,
    modal: null,
    deltas: null,
    boardsUp: null,
    warnedTime: false,
  };

  function saveGame() { if (game) save(KEYS.game, game); }

  function newGame(set, teamNames) {
    var built = buildSet(set.csv);
    return {
      id: uid(),
      setName: set.name,
      setId: set.id,
      started: Date.now(),
      teams: teamNames.map(function (n, i) { return { name: n, score: 0, color: prefColor(i) }; }),
      comebackUsed: false,
      categories: built.categories.map(function (c) {
        return {
          name: c.name,
          questions: c.questions.map(function (q) {
            return { value: q.value, q: q.q, a: q.a, img: q.img || "", row: q.row, played: false, results: null };
          }),
        };
      }),
      final: built.final ? Object.assign({ stage: "category", wagers: [], results: [] }, built.final) : null,
      picker: 0,
      history: [],
      phase: "board", // board | question | final | end
      current: null,  // {ci, qi, stage: 'ask'|'answer', marks: []}
      settings: { timer: prefs.timer, finalTimer: prefs.finalTimer, endTime: prefs.endTime, sound: prefs.sound, comeback: !!prefs.comeback, boardsUp: prefs.boardsUp !== false },
    };
  }

  // Boards up (on unless turned off): every team writes an answer. Off: one team answers at a time,
  // like the TV show. Games saved before this setting existed play boards up.
  function boardsMode() { return !game || !game.settings || game.settings.boardsUp !== false; }

  function remainingTiles() {
    var n = 0;
    game.categories.forEach(function (c) { c.questions.forEach(function (q) { if (!q.played) n++; }); });
    return n;
  }

  // ---------- Sound ----------
  var audioCtx = null;
  function beep(freq, ms, when) {
    if (!game || !game.settings.sound) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      var t = audioCtx.currentTime + (when || 0);
      var o = audioCtx.createOscillator();
      var g = audioCtx.createGain();
      o.type = "square";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t); o.stop(t + ms / 1000);
    } catch (e) { /* no audio available */ }
  }
  function timeUpSound() { beep(440, 250, 0); beep(440, 250, 0.3); beep(330, 600, 0.6); }

  // ---------- Timer ----------
  var timer = { seconds: 0, left: 0, running: false, handle: null };
  function timerReset(seconds) {
    timerStop();
    timer.seconds = seconds;
    timer.left = seconds;
  }
  function timerStart() {
    if (!timer.seconds) return;
    if (timer.left <= 0) timer.left = timer.seconds;
    timer.running = true;
    clearInterval(timer.handle);
    timer.handle = setInterval(function () {
      timer.left--;
      if (timer.left <= 3 && timer.left > 0) beep(880, 90);
      else if (timer.left <= 10 && timer.left > 0) beep(1200, 25);
      if (timer.left <= 0) {
        timer.left = 0;
        timerStop();
        paintTimer();
        // Pens down: go straight into "3, 2, 1, boards up". The teacher reveals the answer.
        var asking = (game.phase === "question" && game.current && game.current.stage === "ask") ||
          (game.phase === "final" && game.final.stage === "question");
        if (asking && (game.phase === "final" || boardsMode())) boardsUpCountdown(); else timeUpSound();
        return;
      }
      paintTimer();
    }, 1000);
    paintTimer();
  }
  function timerStop() {
    timer.running = false;
    clearInterval(timer.handle);
    timer.handle = null;
  }
  function timerHtml() {
    var more = '<button class="ghost" data-action="timer-add" title="Add 15 seconds (+ key)">+15 s</button>';
    if (!timer.seconds) return more;
    var cls = timer.left === 0 ? "timer done" : timer.left <= 5 && timer.running ? "timer low" : "timer";
    return '<span class="' + cls + '" id="timer">' + (timer.left === 0 ? "Time!" : timer.left) + "</span>" +
      '<button class="ghost" data-action="timer-toggle">' + (timer.running ? "Pause" : timer.left === timer.seconds ? "Start timer" : timer.left === 0 ? "Restart" : "Resume") + "</button>" + more;
  }
  // More writing time once a question has started. Stops a "3, 2, 1" countdown that's under way.
  // If time was already up (or boards were being called), it gives 15 seconds from now.
  function timerAdd(seconds) {
    var timeWasUp = ui.countingDown || ui.boardsReady || timer.left <= 0;
    var wasPaused = !timeWasUp && !timer.running && timer.left < timer.seconds;
    boardsUpCancel();
    ui.boardsReady = false;
    if (!timer.seconds) timer.seconds = seconds;
    timer.left = timeWasUp ? seconds : timer.left + seconds;
    render();
    if (!wasPaused) timerStart();
  }
  function paintTimer() {
    var el = $("#timer-slot");
    if (el) el.innerHTML = timerHtml();
  }

  // ---------- Class clock ----------
  function minutesLeft() {
    var end = game && game.settings.endTime;
    if (!end) return null;
    var parts = end.split(":");
    var now = new Date();
    var t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +parts[0], +parts[1]);
    return Math.ceil((t - now) / 60000);
  }
  function clockHtml() {
    var left = minutesLeft();
    var now = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (left == null) return '<span class="clock" id="clock">' + esc(now) + "</span>";
    var warn = left <= WARN_MINUTES && game.phase === "board";
    var label = left > 0 ? left + " min left" : "Class over";
    return '<span class="clock' + (warn ? " warn" : "") + '" id="clock" title="Class ends at ' + esc(game.settings.endTime) + '">' + label + "</span>";
  }
  setInterval(function () {
    var el = $("#clock");
    if (el && game) el.outerHTML = clockHtml();
    if (game && game.phase === "board" && !ui.warnedTime && game.final && game.final.stage === "category") {
      var left = minutesLeft();
      if (left != null && left <= WARN_MINUTES && left > 0 && remainingTiles() > 0) {
        ui.warnedTime = true;
        toast(left + " minutes left. Time to go to Final?");
      }
    }
  }, 15000);

  // A message at the bottom of the screen for 6 seconds. Messages stack, newest
  // at the bottom, and only the newest few stay so they don't fill the projector.
  function toast(text) {
    var box = document.getElementById("toasts");
    if (!box) {
      box = document.createElement("div");
      box.id = "toasts";
      box.className = "toasts";
      box.setAttribute("role", "status");
      document.body.appendChild(box);
    }
    while (box.children.length >= MAX_TOASTS) box.removeChild(box.firstChild);
    var t = document.createElement("div");
    t.className = "toast";
    t.textContent = text;
    box.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 6000);
  }

  // ---------- Rendering ----------
  var app = document.getElementById("app");

  function render() {
    // A new screen replaces the board's tiles, so a random-question scramble can't carry on.
    if (ui.scrambling) cancelScramble();
    var view = ui.view;
    if (view === "edit" && !ui.editor) view = ui.view = "setup";
    if (view === "make" && !ui.maker) view = ui.view = "setup";
    if (view === "game" && !game) view = ui.view = "setup";
    var html = "";
    if (view === "setup") html = renderSetup();
    else if (view === "edit") html = renderEditor();
    else if (view === "make") html = renderMaker();
    else if (game.phase === "board") html = renderBoard();
    else if (game.phase === "question") html = renderQuestion();
    else if (game.phase === "final") html = renderFinal();
    else if (game.phase === "end") html = renderEnd();
    if (ui.modal) html += renderModal();
    app.className = view !== "game" || game.phase === "end" ? "" : "game-view";
    app.innerHTML = html;
    var focusEl = app.querySelector("[data-autofocus]");
    if (focusEl) focusEl.focus();
  }

  function topbar(extra) {
    return '<div class="topbar">' +
      '<span class="title">' + esc(game.setName) + "</span>" +
      (extra || "") +
      '<span class="spacer"></span>' +
      clockHtml() +
      '<button class="ghost" data-action="sound" title="Sound on or off">' + (game.settings.sound ? "Mute" : "Unmute") + "</button>" +
      '<button class="ghost" data-action="fullscreen" title="Full screen (F)">Full screen</button>' +
      '<button class="ghost" data-action="menu">Menu</button>' +
      "</div>";
  }

  function scoresHtml(withPicker) {
    return '<div class="scores' + (game.teams.length > 6 ? " many" : "") + '">' + game.teams.map(function (t, i) {
      var d = ui.deltas && ui.deltas[i];
      var deltaHtml = d ? '<div class="delta ' + (d > 0 ? "up" : "down") + '">' + (d > 0 ? "+" : "") + fmt(d) + "</div>" : '<div class="delta"></div>';
      return '<div class="score' + (withPicker && game.picker === i ? " picking" : "") + '" style="--team:' + teamColor(i) + '" data-action="set-picker" data-team="' + i + '" title="Click to make this team pick next">' +
        '<div class="tname">' + esc(t.name) + "</div>" +
        '<div class="tpts' + (t.score < 0 ? " neg" : "") + '">' + fmt(t.score) + "</div>" +
        deltaHtml + "</div>";
    }).join("") + "</div>";
  }

  // ----- Setup -----
  function renderSetup() {
    var sets = allSets();
    if (!prefs.setId || !findSet(prefs.setId)) prefs.setId = sets.length ? groupSets(sets)[0].sets[0].id : null;
    var resume = game && game.phase !== "end";
    var h = '<div class="setup">';
    h += "<h1>Class Review Game</h1>";
    h += '<p class="muted">Teams answer on whiteboards at the same time. Right adds points, wrong takes them away, a blank board is a pass.</p>';

    if (resume) {
      var left = remainingTiles();
      h += '<div class="resume-banner row">' +
        "<div><strong>Game in progress:</strong> " + esc(game.setName) + ", " + game.teams.length + " teams, " + left + " questions left" +
        (game.phase === "final" ? " (in Final)" : "") + ".</div>" +
        '<span class="spacer"></span>' +
        '<button data-action="resume" data-autofocus>Resume game</button>' +
        "</div>";
    }

    // Sets
    h += '<section class="card"><h2>1. Question set</h2><div class="set-list">';
    if (!sets.length) h += '<p class="muted">No question sets yet. Add one below.</p>';
    groupSets(sets).forEach(function (g) {
      var hasSel = g.sets.some(function (s) { return s.id === prefs.setId; });
      var closed = prefs.closedCats.indexOf(g.category.toLowerCase()) >= 0;
      h += '<details class="set-group" data-cat="' + esc(g.category.toLowerCase()) + '"' + (closed ? "" : " open") + ">" +
        '<summary><span class="cat-name">' + esc(g.category) + '</span> <span class="muted small">' + g.sets.length + " set" + (g.sets.length === 1 ? "" : "s") +
        (hasSel ? ' <span class="cat-sel">· selected set is here</span>' : "") + "</span></summary>" +
        '<div class="set-group-list">';
    g.sets.forEach(function (s) {
      var info = buildSet(s.csv);
      var sel = s.id === prefs.setId;
      h += '<div class="set-item' + (sel ? " selected" : "") + '">' +
        '<input type="radio" name="set" id="set-' + esc(s.id) + '" data-action="pick-set" data-id="' + esc(s.id) + '"' + (sel ? " checked" : "") + ">" +
        '<label class="name" for="set-' + esc(s.id) + '">' + esc(s.name) + "</label>" +
        '<span class="muted small">' + info.categories.length + " categories, " + info.count + " questions" + (info.final ? " + Final" : "") + (s.builtin ? " · built in" : "") + "</span>" +
        '<button class="ghost" data-action="edit-set" data-id="' + esc(s.id) + '">' + (s.builtin ? "Copy and edit" : "Edit") + "</button>" +
        (s.sheetUrl ? '<button class="ghost" data-action="refresh-set" data-id="' + esc(s.id) + '">Reload from sheet</button>' : "") +
        '<button class="ghost" data-action="answer-sheet" data-id="' + esc(s.id) + '" title="Print every question and answer for yourself">Answer sheet</button>' +
        '<button class="ghost" data-action="export-set" data-id="' + esc(s.id) + '">Download CSV</button>' +
        (s.builtin ? "" : '<button class="ghost" data-action="delete-set" data-id="' + esc(s.id) + '">Delete</button>') +
        "</div>";
    });
      h += "</div></details>";
    });
    h += "</div>";
    h += '<div class="row make-row"><button data-action="make-board">Make a board</button>' +
      '<span class="muted small">' + (hasBoardDraft() ? "Your unfinished board is saved. Click Make a board to finish it."
        : "Type your own categories, questions and answers into a blank board.") + "</span></div>" +
      '<p class="muted small">Sets are grouped by category. Click a category name to fold it away. To move one of your own sets, click Edit and change its Category; type a new name to start a new category.</p>';
    h += "</section>";

    // Teams
    var names = prefs.teamNames;
    h += '<section class="card"><h2>2. Teams</h2>' +
      '<p class="muted small">6 to 8 teams works best in a 40-minute class. Up to ' + MAX_TEAMS + ' are allowed.</p>' +
      '<div class="row" style="margin-bottom:14px"><label for="team-count"><strong>Number of teams</strong></label>' +
      '<select id="team-count" data-action="team-count">';
    for (var n = 2; n <= MAX_TEAMS; n++) h += '<option value="' + n + '"' + (n === names.length ? " selected" : "") + ">" + n + "</option>";
    h += '</select></div><p class="muted small">Click a colour to change it.</p><div class="teams-grid">';
    names.forEach(function (name, i) {
      h += '<div class="team-input"><button class="swatch" style="background:' + prefColor(i) + '" data-action="team-color" data-team="' + i + '" aria-label="Change colour for team ' + (i + 1) + '" title="Change colour"></button>' +
        '<input type="text" maxlength="24" aria-label="Team ' + (i + 1) + ' name" data-action="team-name" data-team="' + i + '" value="' + esc(name) + '"></div>';
    });
    h += "</div></section>";

    // Options
    h += '<section class="card"><h2>3. Options</h2><div class="row">' +
      '<div class="field"><label for="opt-timer">Question timer</label><select id="opt-timer" data-action="opt" data-opt="timer">' +
      [0, 15, 20, 25, 30, 45, 60, 90].map(function (s) { return '<option value="' + s + '"' + (s === prefs.timer ? " selected" : "") + ">" + (s ? s + " seconds" : "No timer") + "</option>"; }).join("") +
      "</select></div>" +
      '<div class="field"><label for="opt-final">Final timer</label><select id="opt-final" data-action="opt" data-opt="finalTimer">' +
      [0, 30, 45, 60, 90, 120].map(function (s) { return '<option value="' + s + '"' + (s === prefs.finalTimer ? " selected" : "") + ">" + (s ? s + " seconds" : "No timer") + "</option>"; }).join("") +
      "</select></div>" +
      '<div class="field"><label for="opt-end">Class ends at (optional)</label><input type="time" id="opt-end" data-action="opt" data-opt="endTime" value="' + esc(prefs.endTime) + '"></div>' +
      '<div class="field"><label for="opt-sound">Sound</label><select id="opt-sound" data-action="opt" data-opt="sound"><option value="1"' + (prefs.sound ? " selected" : "") + '>On</option><option value="0"' + (prefs.sound ? "" : " selected") + ">Off</option></select></div>" +
      '<div class="field"><label for="opt-boards">Answering</label><select id="opt-boards" data-action="opt" data-opt="boardsUp"><option value="1"' + (prefs.boardsUp !== false ? " selected" : "") + '>Boards up (every team)</option><option value="0"' + (prefs.boardsUp !== false ? "" : " selected") + ">One team at a time</option></select></div>" +
      '<div class="field"><label for="opt-comeback">Comeback question</label><select id="opt-comeback" data-action="opt" data-opt="comeback"><option value="0"' + (prefs.comeback ? "" : " selected") + '>Off</option><option value="1"' + (prefs.comeback ? " selected" : "") + ">On</option></select></div>" +
      '</div><p class="muted small">' + (prefs.boardsUp !== false
        ? 'Boards up: every team writes an answer. The question timer is writing time: it ticks for the last 10 seconds, then runs "3, 2, 1, boards up". You reveal the answer once every board is up. '
        : "One team at a time: like the TV show. A team answers out loud and you mark it Right or Wrong. A wrong answer loses the points and another team can try. A right answer reveals the answer, and that team picks next. The timer just beeps when time is up. Final is still answered by every team. ") +
      "With an end time, the board shows minutes left and reminds you to go to Final " + WARN_MINUTES + " minutes before the bell. " +
      "Comeback question: once, about halfway through, the last-place team scores double if it gets the question right.</p></section>";

    h += '<div class="row" style="margin-top:18px"><button class="primary" data-action="start"' + (prefs.setId ? "" : " disabled") + ' style="font-size:1.3rem">' + (resume ? "Start a new game" : "Start game") + "</button>" +
      (resume ? '<span class="muted small">Starting a new game replaces the one in progress.</span>' : "") + "</div>";

    // Import
    h += '<section class="card"><h2>Add a question set</h2>' +
      '<p class="muted small">Columns: <strong>Category, Value, Question, Answer</strong>, and an optional <strong>Image</strong> link. Put <strong>FINAL</strong> in the Value column for the Final question and <strong>SPARE</strong> for spares you might swap in later. ' +
      '<a href="#" data-action="template">Download a template</a>.</p>' +
      '<div class="tabs" role="tablist">' +
      ["paste", "file", "sheet"].map(function (t) {
        var label = { paste: "Paste from a spreadsheet", file: "Upload a CSV file", sheet: "Google Sheet link" }[t];
        return '<button role="tab" aria-selected="' + (ui.importTab === t) + '" data-action="import-tab" data-tab="' + t + '">' + label + "</button>";
      }).join("") + "</div>";
    if (ui.importTab === "paste") {
      h += '<p class="small">In Google Sheets, select your rows (headers too), copy, and paste here.</p>' +
        '<textarea class="import-box" data-action="import-text" placeholder="Category&#9;Value&#9;Question&#9;Answer">' + esc(ui.importText) + "</textarea>";
    } else if (ui.importTab === "file") {
      h += '<p class="small">In Google Sheets: File, Download, Comma-separated values (.csv). Then choose that file.</p>' +
        '<input type="file" accept=".csv,.tsv,.txt,text/csv" data-action="import-file">';
    } else {
      h += '<p class="small">In Google Sheets, click Share and set General access to <strong>Anyone with the link: Viewer</strong>. Copy the link and paste it here. The game can reload the sheet whenever you edit it.</p>' +
        '<div class="row"><input type="url" style="flex:1;min-width:240px" placeholder="https://docs.google.com/spreadsheets/d/..." data-action="import-sheet" value="' + esc(ui.importSheet) + '">' +
        '<button data-action="load-sheet">Load sheet</button></div>';
    }
    if (ui.importMsg) h += '<p class="' + ui.importMsg.cls + '">' + esc(ui.importMsg.text) + "</p>";
    if (ui.preview) h += previewHtml(ui.preview);
    h += "</section>";

    // Backup
    var mine = savedSets().length;
    h += '<section class="card"><h2>Backup</h2>' +
      '<p class="muted small">Your own question sets and settings are kept only in this browser. Download a backup file to keep them safe, ' +
      "or to move them to another computer. Clearing the browser's data deletes them, but a backup brings them back.</p>" +
      '<div class="row"><button class="ghost" data-action="backup-download">Download backup</button>' +
      '<label class="ghost file-btn">Load a backup <input type="file" accept=".json,application/json" data-action="backup-load"></label>' +
      '<span class="muted small">' + mine + " question set" + (mine === 1 ? "" : "s") + " of your own on this computer.</span></div></section>";

    h += '<p class="muted small" style="margin-top:24px">Keys during a game: <strong>Space</strong> moves the game on (random question, reveal answer, then done once teams are marked) · <strong>1–9, 0</strong> mark a team (Right, Wrong, Pass) · <strong>A</strong> everyone right · <strong>Enter</strong> done · <strong>R</strong> random question · <strong>B</strong> boards up countdown (boards up only) · <strong>T</strong> timer · <strong>+</strong> add 15 seconds · <strong>Esc</strong> back to board · <strong>F</strong> full screen.</p>';
    h += "</div>";
    return h;
  }

  function previewHtml(p) {
    var h = '<div class="preview">';
    p.errors.forEach(function (e) { h += '<p class="msg-err">' + esc(e) + "</p>"; });
    p.warnings.forEach(function (w) { h += '<p class="msg-warn">' + esc(w) + "</p>"; });
    if (p.categories.length) {
      h += '<p class="msg-ok">Found ' + p.categories.length + " categories and " + p.count + " questions" + (p.final ? ", plus a Final" : "") + (p.spares ? ", and " + p.spares + " spares" : "") + ".</p>";
      var rows = Math.max.apply(null, p.categories.map(function (c) { return c.questions.length; }));
      h += "<table><thead><tr>" + p.categories.map(function (c) { return "<th>" + esc(c.name) + "</th>"; }).join("") + "</tr></thead><tbody>";
      for (var r = 0; r < rows; r++) {
        h += "<tr>" + p.categories.map(function (c) {
          var q = c.questions[r];
          return q ? "<td><strong>" + fmt(q.value) + "</strong> " + esc(q.q) + '<br><span class="muted">' + esc(q.a) + "</span></td>" : "<td></td>";
        }).join("") + "</tr>";
      }
      h += "</tbody></table>";
      if (p.final) h += '<p><strong>Final (' + esc(p.final.category) + "):</strong> " + esc(p.final.q) + ' <span class="muted">' + esc(p.final.a) + "</span></p>";
      if (!p.errors.length) {
        h += '<div class="row save-row"><input type="text" placeholder="Name this set, e.g. Cells review" aria-label="Set name" data-action="import-name" value="' + esc(ui.importName) + '" style="flex:1;min-width:220px">' +
          categoryField("import-cat", 'data-action="import-cat"', ui.importCat) +
          '<button class="ghost" data-action="edit-preview">Edit questions</button>' +
          '<button class="primary" data-action="save-set">Save set</button></div>';
      }
    }
    if (p.errors.length && normalizeRows(p.raw).rows.length) {
      h += '<div class="row"><span class="muted small">Fix these right here instead of in your spreadsheet:</span>' +
        '<button data-action="edit-preview">Edit questions</button></div>';
    }
    return h + "</div>";
  }

  // ----- Question editor -----
  // Opens a set's rows for editing. opts: {setId, builtin, fromPreview, name, csv, sheetUrl}.
  function openEditor(opts) {
    ui.editor = {
      setId: opts.setId || null,
      builtin: !!opts.builtin,
      fromPreview: !!opts.fromPreview,
      name: opts.name || "",
      category: opts.category || P.OTHER,
      sheetUrl: opts.sheetUrl || "",
      rows: normalizeRows(opts.csv).rows,
      find: "",
      dirty: false,
    };
    if (!ui.editor.rows.length) ui.editor.rows.push(["", "", "", "", ""]);
    ui.view = "edit";
    render();
    window.scrollTo(0, 0);
  }

  function closeEditor() {
    ui.editor = null;
    ui.view = "setup";
    render();
  }

  function editorSummaryHtml() {
    var b = buildFromRows(ui.editor.rows, 1);
    var h = "";
    b.errors.forEach(function (e) { h += '<p class="msg-err">' + esc(e) + "</p>"; });
    b.warnings.forEach(function (w) { h += '<p class="msg-warn">' + esc(w) + "</p>"; });
    if (b.categories.length) {
      h += '<p class="msg-ok">The board has ' + b.categories.length + " categories and " + b.count + " questions" +
        (b.final ? ", plus a Final" : "") + (b.spares ? ", and " + b.spares + " spares" : "") + ".</p>";
    }
    return h;
  }
  function paintEditorSummary() {
    var el = $("#edit-msgs");
    if (el && ui.editor) el.innerHTML = editorSummaryHtml();
  }

  function rowMatches(r, find) {
    if (!find) return true;
    return r.join(" ").toLowerCase().indexOf(find.toLowerCase()) >= 0;
  }
  function applyFind() {
    var find = ui.editor.find.trim();
    app.querySelectorAll(".edit-row[data-row]").forEach(function (el) {
      el.classList.toggle("hidden", !rowMatches(ui.editor.rows[+el.dataset.row], find));
    });
  }

  function renderEditor() {
    var ed = ui.editor;
    var note = ed.builtin ? "This is a built-in set, so your changes are saved as your own copy."
      : ed.fromPreview ? "Your changes are saved with the new set. The file you uploaded is not changed."
      : "Changes are saved in this browser. Use Download CSV to keep a copy of the fixed file.";
    var h = '<div class="setup editor">';
    h += "<h1>Edit questions</h1>";
    h += '<p class="muted">Click any box to fix a typo or change a question. Value is the points (100, 200, ...), or FINAL or SPARE. ' + esc(note) + "</p>";
    if (ed.sheetUrl) h += '<p class="msg-warn">This set comes from a Google Sheet. "Reload from sheet" replaces edits made here, so fix the sheet too if you reload it later.</p>';
    h += '<div class="row edit-top">' +
      '<div class="field"><label for="edit-name">Set name</label><input type="text" id="edit-name" data-action="edit-name" value="' + esc(ed.name) + '" placeholder="e.g. Cells review"></div>' +
      categoryField("edit-cat", 'data-action="edit-cat"', ed.category) +
      '<div class="field"><label for="edit-find">Find</label><input type="text" id="edit-find" data-action="edit-find" value="' + esc(ed.find) + '" placeholder="Type a word to find it"></div>' +
      "</div>";
    h += '<div id="edit-msgs">' + editorSummaryHtml() + "</div>";
    h += '<div class="edit-table"><div class="edit-row edit-head" aria-hidden="true"><span>#</span><span>Category</span><span>Value</span><span>Question</span><span>Answer</span><span>Image link</span><span></span></div>';
    var find = ed.find.trim();
    ed.rows.forEach(function (r, i) {
      var n = i + 1;
      h += '<div class="edit-row' + (rowMatches(r, find) ? "" : " hidden") + '" data-row="' + i + '">' +
        '<span class="edit-num">' + n + "</span>" +
        '<input type="text" data-edit-col="0" aria-label="Row ' + n + ' category" placeholder="Category" value="' + esc(r[0]) + '">' +
        '<input type="text" data-edit-col="1" aria-label="Row ' + n + ' value" placeholder="100" value="' + esc(r[1]) + '">' +
        '<textarea rows="2" data-edit-col="2" aria-label="Row ' + n + ' question" placeholder="Question">' + esc(r[2]) + "</textarea>" +
        '<textarea rows="2" data-edit-col="3" aria-label="Row ' + n + ' answer" placeholder="Answer">' + esc(r[3]) + "</textarea>" +
        '<input type="text" data-edit-col="4" aria-label="Row ' + n + ' image link" placeholder="Optional" value="' + esc(r[4]) + '">' +
        '<button class="ghost edit-del" data-action="edit-del" data-row="' + i + '" title="Delete this row" aria-label="Delete row ' + n + '">&times;</button>' +
        "</div>";
    });
    h += "</div>";
    h += '<div class="row" style="margin-top:12px"><button class="ghost" data-action="edit-add">Add a question</button></div>';
    h += '<div class="edit-bar row"><button class="ghost" data-action="edit-cancel">Cancel</button>' +
      '<button class="ghost" data-action="edit-download">Download CSV</button><span class="spacer"></span>' +
      '<button class="primary" data-action="edit-save" style="font-size:1.15rem">Save changes</button></div>';
    h += "</div>";
    return h;
  }

  // ----- Make a board -----
  // A blank grid to type a new board into. The unfinished board is kept in
  // localStorage as you type, so a refresh or the bell doesn't lose it.
  function blankBoard() {
    var cells = [];
    for (var c = 0; c < MAX_CATEGORIES; c++) {
      cells.push([]);
      for (var r = 0; r < MAX_ROWS; r++) cells[c].push({ q: "", a: "" });
    }
    var catNames = [], values = [];
    for (var i = 0; i < MAX_CATEGORIES; i++) catNames.push("");
    for (var j = 0; j < MAX_ROWS; j++) values.push(String((j + 1) * 100));
    return { name: "", category: P.OTHER, cats: 5, rows: 5, catNames: catNames, values: values, cells: cells, final: { category: "", q: "", a: "" } };
  }
  function hasBoardDraft() { return !!load(KEYS.draft, null); }
  function openMaker() {
    var d = load(KEYS.draft, null);
    ui.maker = d && d.cells ? Object.assign(blankBoard(), d) : blankBoard();
    ui.view = "make";
    render();
    window.scrollTo(0, 0);
  }
  function saveDraft() { if (ui.maker) save(KEYS.draft, ui.maker); }
  function closeMaker() {
    ui.maker = null;
    ui.view = "setup";
    render();
  }

  function cellFilled(cell) { return !!(cell && (cell.q.trim() || cell.a.trim())); }
  function colFilled(m, c) {
    for (var r = 0; r < m.rows; r++) if (cellFilled(m.cells[c][r])) return true;
    return false;
  }

  // The board as spreadsheet rows: Category, Value, Question, Answer, Image.
  function makerRows(m) {
    var rows = [];
    for (var c = 0; c < m.cats; c++) {
      for (var r = 0; r < m.rows; r++) {
        var cell = m.cells[c][r];
        if (cellFilled(cell)) rows.push([m.catNames[c].trim(), String(m.values[r]).trim(), cell.q.trim(), cell.a.trim(), ""]);
      }
    }
    var f = m.final;
    if (f.q.trim() || f.a.trim()) rows.push([f.category.trim() || "Final", "FINAL", f.q.trim(), f.a.trim(), ""]);
    return rows;
  }

  function makerCheck(m) {
    var out = { errors: [], warnings: [], cats: 0, count: 0, final: false };
    var seen = {};
    for (var c = 0; c < m.cats; c++) {
      var name = m.catNames[c].trim();
      var used = colFilled(m, c);
      if (!used) continue;
      out.cats++;
      if (!name) { out.errors.push("Column " + (c + 1) + " needs a category name."); continue; }
      var key = name.toLowerCase();
      if (seen[key]) out.errors.push('Two columns are called "' + name + '". Give each category its own name.');
      seen[key] = true;
      for (var r = 0; r < m.rows; r++) {
        var cell = m.cells[c][r];
        if (!cellFilled(cell)) continue;
        var where = '"' + name + '" for ' + (String(m.values[r]).trim() || "row " + (r + 1));
        if (!cell.q.trim()) out.errors.push(where + " has an answer but no question.");
        else {
          out.count++;
          if (!cell.a.trim()) out.warnings.push(where + " has no answer yet.");
        }
      }
    }
    for (var r2 = 0; r2 < m.rows; r2++) {
      var rowUsed = false;
      for (var c2 = 0; c2 < m.cats; c2++) if (cellFilled(m.cells[c2][r2])) rowUsed = true;
      if (rowUsed && isNaN(parseInt(String(m.values[r2]).replace(/[^0-9-]/g, ""), 10))) {
        out.errors.push("Row " + (r2 + 1) + " needs a points value, like " + (r2 + 1) * 100 + ".");
      }
    }
    var f = m.final;
    if (f.q.trim() || f.a.trim()) {
      out.final = true;
      if (!f.q.trim()) out.errors.push("The Final has an answer but no question.");
      else if (!f.a.trim()) out.warnings.push("The Final has no answer yet.");
    }
    var hidden = 0;
    for (var hc = 0; hc < MAX_CATEGORIES; hc++) {
      for (var hr = 0; hr < MAX_ROWS; hr++) if ((hc >= m.cats || hr >= m.rows) && cellFilled(m.cells[hc][hr])) hidden++;
    }
    if (hidden) out.warnings.push(hidden + " typed question" + (hidden === 1 ? " is" : "s are") + " hidden because the board is smaller now. Make the board bigger again to keep " + (hidden === 1 ? "it" : "them") + ".");
    if (!out.count && !out.errors.length) out.errors.push("Type at least one question to make a board.");
    return out;
  }

  function makerSummaryHtml() {
    var k = makerCheck(ui.maker);
    var h = "";
    if (!k.count && k.errors.length === 1 && !k.warnings.length && !k.final) {
      return '<p class="muted small">Start with the first category name, then its questions.</p>';
    }
    if (k.count) {
      h += '<p class="msg-ok">So far: ' + k.cats + " categor" + (k.cats === 1 ? "y" : "ies") + ", " + k.count + " question" + (k.count === 1 ? "" : "s") +
        (k.final ? ", plus a Final" : ", no Final yet (optional)") + ".</p>";
    }
    var list = k.errors.map(function (e) { return '<p class="msg-err">' + esc(e) + "</p>"; })
      .concat(k.warnings.map(function (w) { return '<p class="msg-warn">' + esc(w) + "</p>"; }));
    if (list.length > 6) list = list.slice(0, 6).concat(['<p class="muted small">and ' + (list.length - 6) + " more.</p>"]);
    return h + list.join("");
  }
  function paintMakerSummary() {
    var el = $("#make-msgs");
    if (el && ui.maker) el.innerHTML = makerSummaryHtml();
  }

  function renderMaker() {
    var m = ui.maker;
    var h = '<div class="setup editor maker">';
    h += "<h1>Make a board</h1>";
    h += '<p class="muted">Type a category at the top of each column, then a question and its answer in each box. Leave a box empty to leave that space blank on the board. ' +
      "Your board is kept on this computer as you type, so you can leave and come back to finish it.</p>";
    h += '<div class="row edit-top">' +
      '<div class="field"><label for="mk-name">Set name</label><input type="text" id="mk-name" data-mk="name" value="' + esc(m.name) + '" placeholder="e.g. Fractions review"></div>' +
      categoryField("mk-category", 'data-mk="category"', m.category) +
      '<div class="field mk-size"><label for="mk-cats">Categories</label><select id="mk-cats" data-mk-size="cats">' + sizeOptions(MAX_CATEGORIES, m.cats) + "</select></div>" +
      '<div class="field mk-size"><label for="mk-rows">Questions per category</label><select id="mk-rows" data-mk-size="rows">' + sizeOptions(MAX_ROWS, m.rows) + "</select></div>" +
      "</div>";
    h += '<div id="make-msgs">' + makerSummaryHtml() + "</div>";

    // Built in DOM order column by column, so Tab goes down a category; CSS grid places the boxes.
    h += '<div class="mk-scroll"><div class="mk-grid" style="grid-template-columns:5.5em repeat(' + m.cats + ', minmax(190px, 1fr))">';
    h += '<div class="mk-corner" style="grid-column:1;grid-row:1">Points</div>';
    for (var r = 0; r < m.rows; r++) {
      h += '<input type="text" class="mk-val" style="grid-column:1;grid-row:' + (r + 2) + '" data-mk="val" data-r="' + r + '" value="' + esc(m.values[r]) + '" aria-label="Points for row ' + (r + 1) + '">';
    }
    for (var c = 0; c < m.cats; c++) {
      h += '<input type="text" class="mk-cat" style="grid-column:' + (c + 2) + ';grid-row:1" data-mk="cat" data-c="' + c + '" value="' + esc(m.catNames[c]) + '" placeholder="Category ' + (c + 1) + '" aria-label="Category ' + (c + 1) + ' name"' + (c === 0 && !m.catNames[0] ? " data-autofocus" : "") + ">";
      for (var r2 = 0; r2 < m.rows; r2++) {
        var cell = m.cells[c][r2];
        var lbl = "Category " + (c + 1) + ", row " + (r2 + 1);
        h += '<div class="mk-cell" style="grid-column:' + (c + 2) + ";grid-row:" + (r2 + 2) + '">' +
          '<textarea rows="3" data-mk="q" data-c="' + c + '" data-r="' + r2 + '" placeholder="Question" aria-label="' + lbl + ' question">' + esc(cell.q) + "</textarea>" +
          '<input type="text" data-mk="a" data-c="' + c + '" data-r="' + r2 + '" placeholder="Answer" aria-label="' + lbl + ' answer" value="' + esc(cell.a) + '">' +
          "</div>";
      }
    }
    h += "</div></div>";

    h += '<section class="card"><h2>Final question <span class="muted small">(optional)</span></h2>' +
      '<p class="muted small">Teams see the Final category first and wager, then the question. Leave it blank and the game ends after the board.</p>' +
      '<div class="field"><label for="mk-fcat">Final category</label><input type="text" id="mk-fcat" data-mk="fcat" value="' + esc(m.final.category) + '" placeholder="e.g. Equivalent fractions"></div>' +
      '<div class="field"><label for="mk-fq">Final question</label><textarea id="mk-fq" rows="2" data-mk="fq" placeholder="Question">' + esc(m.final.q) + "</textarea></div>" +
      '<div class="field"><label for="mk-fa">Final answer</label><input type="text" id="mk-fa" data-mk="fa" value="' + esc(m.final.a) + '" placeholder="Answer"></div>' +
      "</section>";

    h += '<div class="edit-bar row"><button class="ghost" data-action="mk-back">Back</button>' +
      '<button class="ghost" data-action="mk-clear">Start over</button>' +
      '<button class="ghost" data-action="mk-download">Download CSV</button><span class="spacer"></span>' +
      '<button data-action="mk-save">Save set</button>' +
      '<button class="primary" data-action="mk-play" style="font-size:1.15rem">Save and play</button></div>';
    h += "</div>";
    return h;
  }
  function sizeOptions(max, cur) {
    var o = "";
    for (var n = 1; n <= max; n++) o += '<option value="' + n + '"' + (n === cur ? " selected" : "") + ">" + n + "</option>";
    return o;
  }

  // Saves the board as a question set. Returns the set, or null if it has problems.
  function saveMaker() {
    var m = ui.maker;
    var k = makerCheck(m);
    if (k.errors.length) {
      paintMakerSummary();
      toast("Fix this first: " + k.errors[0]);
      return null;
    }
    var set = { id: uid(), name: m.name.trim() || "My board " + new Date().toLocaleDateString(), category: cleanCat(m.category), csv: rowsToCsv(makerRows(m)), saved: Date.now() };
    storeSet(set);
    prefs.setId = set.id;
    savePrefs();
    remove(KEYS.draft);
    ui.maker = null;
    ui.view = "setup";
    return set;
  }

  // Copies fixed wording into the game in progress, as long as the board's shape is unchanged.
  function applyToGame(set) {
    var b = buildSet(set.csv);
    var same = b.categories.length === game.categories.length && !!b.final === !!game.final &&
      b.categories.every(function (c, ci) {
        var gqs = game.categories[ci].questions;
        return c.questions.length === gqs.length && c.questions.every(function (q, qi) { return q.value === gqs[qi].value; });
      });
    if (!same) return false;
    b.categories.forEach(function (c, ci) {
      var gc = game.categories[ci];
      gc.name = c.name;
      c.questions.forEach(function (q, qi) {
        var gq = gc.questions[qi];
        gq.q = q.q; gq.a = q.a; gq.img = q.img || ""; gq.row = q.row;
      });
    });
    if (b.final) {
      game.final.category = b.final.category;
      game.final.q = b.final.q; game.final.a = b.final.a; game.final.img = b.final.img || ""; game.final.row = b.final.row;
    }
    game.setName = set.name;
    saveGame();
    return true;
  }

  function saveEditor() {
    var ed = ui.editor;
    var b = buildFromRows(ed.rows, 1);
    if (b.errors.length) {
      paintEditorSummary();
      toast("Fix this first: " + b.errors[0]);
      return;
    }
    var csv = rowsToCsv(ed.rows);
    var name = ed.name.trim();
    var existing = ed.setId && !ed.builtin ? findSet(ed.setId) : null;
    var set;
    if (existing) {
      existing.csv = csv;
      if (name) existing.name = name;
      existing.category = cleanCat(ed.category);
      existing.saved = Date.now();
      set = existing;
    } else {
      set = { id: uid(), name: name || "Question set " + new Date().toLocaleDateString(), category: cleanCat(ed.category), csv: csv, sheetUrl: ed.fromPreview ? ed.sheetUrl : "", saved: Date.now() };
    }
    storeSet(set);
    prefs.setId = set.id;
    savePrefs();
    var applied = existing && game && game.phase !== "end" && game.setId === set.id && applyToGame(set);
    if (ed.fromPreview) {
      ui.preview = null; ui.importText = ""; ui.importName = ""; ui.importCat = ""; ui.importSheet = "";
      ui.importMsg = { cls: "msg-ok", text: 'Saved "' + set.name + '" in ' + setCategory(set) + '. It is selected above.' };
    }
    closeEditor();
    toast('Saved "' + set.name + '".' + (applied ? " The game in progress has the fixes too." : ""));
  }

  // The question on screen during a game (a board question or the Final).
  function editTarget() {
    if (!game) return null;
    if (game.phase === "question" && game.current) return game.categories[game.current.ci].questions[game.current.qi];
    if (game.phase === "final" && game.final) return game.final;
    return null;
  }

  // Saves an in-game fix into the stored question set too.
  // Returns {set} when saved, {set, missed: true} when the set no longer has this
  // question (it was edited or reloaded from the sheet during the game), or null
  // for a built-in or deleted set, which can't be changed.
  function saveFixToSet(tq, oldQ, oldA) {
    var set = findSet(game.setId);
    if (!set || set.builtin) return null;
    var rows = normalizeRows(set.csv).rows;
    var idx = P.findQuestionRow(rows, tq.row, oldQ, oldA);
    if (idx < 0) return { set: set, missed: true };
    rows[idx][2] = tq.q; rows[idx][3] = tq.a; rows[idx][4] = tq.img || "";
    set.csv = rowsToCsv(rows);
    set.saved = Date.now();
    storeSet(set);
    if (!applyToGame(set)) tq.row = idx; // applyToGame renumbers every question when the board's shape still matches
    return { set: set };
  }

  // ----- Board -----
  function renderBoard() {
    var cats = game.categories;
    var rows = Math.max.apply(null, cats.map(function (c) { return c.questions.length; }).concat([0]));
    var left = remainingTiles();
    var picker = game.teams[game.picker];
    var h = topbar(
      (picker ? '<span class="picker">Picking: <strong>' + esc(picker.name) + "</strong></span>" : "") +
      '<button class="ghost" data-action="undo"' + (game.history.length ? "" : " disabled") + ">Undo</button>" +
      (left ? '<button data-action="random-q" title="Pick a random question (Space or R)">Random question <span class="kbd">Space</span></button>' : "") +
      (game.final
        ? '<button class="primary" data-action="go-final">Go to Final' + (left ? " (" + left + " left)" : "") + "</button>"
        : '<button class="primary" data-action="end-game">End game</button>')
    );
    h += '<div class="board-wrap"><div class="board" style="grid-template-columns:repeat(' + cats.length + ',1fr);grid-template-rows:auto repeat(' + rows + ',1fr)">';
    cats.forEach(function (c) { h += '<div class="cat">' + esc(c.name) + "</div>"; });
    for (var r = 0; r < rows; r++) {
      cats.forEach(function (c, ci) {
        var q = c.questions[r];
        if (!q) h += '<div class="tile played" aria-hidden="true"></div>';
        else if (q.played) h += '<button class="tile played" disabled aria-label="' + esc(c.name) + " " + q.value + ' (played)"></button>';
        else h += '<button class="tile" data-action="open-q" data-ci="' + ci + '" data-qi="' + r + '" aria-label="' + esc(c.name) + " for " + q.value + '">' + fmt(q.value) + "</button>";
      });
    }
    h += "</div>" + scoresHtml(true) + "</div>";
    return h;
  }

  // ----- Question -----
  function renderQuestion() {
    var cur = game.current;
    var cat = game.categories[cur.ci];
    var q = cat.questions[cur.qi];
    var h = topbar();
    h += '<div class="qscreen">';
    h += '<div class="qhead"><span class="qcat">' + esc(cat.name) + '</span><span class="qval">' + fmt(q.value) + "</span>" +
      '<span class="spacer"></span>' +
      (cur.stage === "ask" ? '<span id="timer-slot" class="row">' + timerHtml() + "</span>" +
      (boardsMode() ? '<button class="ghost" data-action="boards-up" title="3, 2, 1 countdown (B)">3, 2, 1, boards up</button>' : "") : "") +
      '<button class="ghost" data-action="edit-q" title="Fix a typo in this question">Edit</button>' +
      '<button class="ghost" data-action="back-board">Back to board</button></div>';
    if (cur.comeback) {
      h += '<div class="comeback">Comeback question! ' + cur.comeback.map(function (i) { return dot(i) + esc(game.teams[i].name); }).join(", ") +
        " score" + (cur.comeback.length === 1 ? "s" : "") + " double if right.</div>";
    }
    h += '<div class="qbody">';
    if (ui.boardsUp) h += '<div class="boards-up">' + esc(ui.boardsUp) + "</div>";
    else {
      h += '<div class="qtext">' + esc(q.q) + "</div>";
      h += imgHtml(q.img);
      if (cur.stage === "answer") h += '<div class="answer"><span class="label">Answer</span>' + esc(q.a) + "</div>";
    }
    h += "</div>";
    if (cur.stage === "ask" && !boardsMode()) {
      // One team at a time: mark whoever answers. Right reveals the answer; Wrong lets another team try.
      h += '<div class="scoring"><div class="row"><h3>Who answered?</h3><span class="spacer"></span>' +
        '<button class="primary" data-action="show-answer" data-autofocus style="font-size:1.3rem">Nobody got it: reveal answer <span class="kbd">Space</span></button></div>' +
        '<p class="muted small" style="margin:4px 0 8px">Right reveals the answer and that team picks next. Wrong takes the points away, and another team can try. Number keys work too.</p><div class="team-rows">';
      game.teams.forEach(function (t, i) {
        var m = cur.marks[i] || "P";
        var dbl = cur.comeback && cur.comeback.indexOf(i) >= 0 ? ' <span class="x2">x2</span>' : "";
        h += '<div class="team-row' + (m === "W" ? " tried" : "") + '"><span class="key">' + (i < 10 ? (i + 1) % 10 : "") + "</span>" + dot(i) + '<span class="tn">' + esc(t.name) + dbl + "</span>" +
          '<button data-action="mark-ask" data-team="' + i + '" data-mark="R">Right</button>' +
          '<button data-action="mark-ask" data-team="' + i + '" data-mark="W" aria-pressed="' + (m === "W") + '">Wrong</button></div>';
      });
      h += "</div></div>";
    } else if (cur.stage === "ask") {
      h += '<div class="row">' + (ui.boardsReady ? '<span class="ready-note">Boards up! Check that every board is up.</span>' : "") + '<span class="spacer"></span><button class="primary" data-action="show-answer" data-autofocus style="font-size:1.3rem">Reveal answer <span class="kbd">Space</span></button></div>';
    } else {
      h += '<div class="scoring"><div class="row"><h3>' + (boardsMode() ? "Mark each team that held up a board" : "Check the marks") + '</h3><span class="spacer"></span>' +
        (boardsMode() ? '<button class="ghost" data-action="mark-all" data-mark="R" title="Key A">Everyone right</button>' +
        '<button class="ghost" data-action="mark-all" data-mark="W">Everyone wrong</button>' : "") +
        '<button class="ghost" data-action="mark-all" data-mark="P">Clear</button></div>' +
        '<p class="muted small" style="margin:4px 0 8px">' + (boardsMode() ? "Unmarked teams pass (no change)." : "Teams that didn't answer pass (no change). The team marked Right picks next.") + ' Number keys cycle a team: Right, Wrong, Pass.</p><div class="team-rows">';
      game.teams.forEach(function (t, i) {
        var m = cur.marks[i] || "P";
        var dbl = cur.comeback && cur.comeback.indexOf(i) >= 0 ? ' <span class="x2">x2</span>' : "";
        h += '<div class="team-row"><span class="key">' + (i < 10 ? (i + 1) % 10 : "") + "</span>" + dot(i) + '<span class="tn">' + esc(t.name) + dbl + "</span>" +
          '<button data-action="mark" data-team="' + i + '" data-mark="R" aria-pressed="' + (m === "R") + '">Right</button>' +
          '<button data-action="mark" data-team="' + i + '" data-mark="W" aria-pressed="' + (m === "W") + '">Wrong</button>' +
          '<button data-action="mark" data-team="' + i + '" data-mark="P" aria-pressed="' + (m === "P") + '">Pass</button></div>';
      });
      h += '</div><div class="row" style="margin-top:12px"><span class="spacer"></span>' +
        '<button class="primary" data-action="score-done" data-autofocus style="font-size:1.3rem">Done: update scores <span class="kbd">Space</span></button></div></div>';
    }
    h += "</div>";
    return h;
  }

  // ----- Final -----
  function maxWager(team) { return Math.max(team.score, FINAL_MIN_WAGER_CAP); }

  function renderFinal() {
    var f = game.final;
    var h = topbar('<span class="picker"><strong>Final</strong></span>');
    h += '<div class="qscreen">';
    h += '<div class="qhead"><span class="qcat">Final: ' + esc(f.category) + '</span><span class="spacer"></span>' +
      (f.stage === "question" ? '<span id="timer-slot" class="row">' + timerHtml() + "</span>" : "") +
      '<button class="ghost" data-action="edit-q" title="Fix a typo in the Final question">Edit</button></div>';

    if (f.stage === "category") {
      h += '<div class="qbody"><div class="qtext">The Final category is</div><div class="answer" style="font-size:clamp(2rem,6vw,5rem)">' + esc(f.category) + "</div>" +
        '<p class="muted" style="font-size:1.4rem">Each team writes a wager on its board: from 0 up to its score (or up to ' + FINAL_MIN_WAGER_CAP + " if its score is lower).</p></div>";
      h += '<div class="row"><span class="spacer"></span><button class="primary" data-action="final-wagers" data-autofocus style="font-size:1.3rem">Enter wagers</button></div>';
    } else if (f.stage === "wager") {
      h += '<div class="scoring"><h3>Type each team\'s wager</h3><div class="team-rows">';
      game.teams.forEach(function (t, i) {
        var w = f.wagers[i] == null ? "" : f.wagers[i];
        h += '<div class="team-row">' + dot(i) + '<span class="tn">' + esc(t.name) + ' <span class="muted small">(' + fmt(t.score) + ")</span></span>" +
          '<input type="number" min="0" max="' + maxWager(t) + '" step="1" inputmode="numeric" data-action="wager" data-team="' + i + '" value="' + esc(w) + '"' + (i === 0 ? " data-autofocus" : "") + ">" +
          '<span class="max">max ' + fmt(maxWager(t)) + "</span></div>";
      });
      h += '</div><p class="muted small">Blank counts as 0. Wagers above a team\'s max are lowered to the max.</p>' +
        '<div class="row"><button class="ghost" data-action="final-back-category">Back</button><span class="spacer"></span><button class="primary" data-action="final-question" style="font-size:1.3rem">Show the Final question</button></div></div>';
    } else {
      h += '<div class="qbody">';
      if (ui.boardsUp) h += '<div class="boards-up">' + esc(ui.boardsUp) + "</div>";
      else {
        h += '<div class="qtext">' + esc(f.q) + "</div>";
        h += imgHtml(f.img);
        if (f.stage === "answer") h += '<div class="answer"><span class="label">Answer</span>' + esc(f.a) + "</div>";
      }
      h += "</div>";
      if (f.stage === "question") {
        h += '<div class="row"><button class="ghost" data-action="boards-up">3, 2, 1, boards up</button>' + (ui.boardsReady ? '<span class="ready-note">Boards up! Check that every board is up.</span>' : "") + '<span class="spacer"></span><button class="primary" data-action="final-answer" data-autofocus style="font-size:1.3rem">Reveal answer</button></div>';
      } else {
        h += '<div class="scoring"><h3>Mark each team</h3><div class="team-rows">';
        game.teams.forEach(function (t, i) {
          var m = f.results[i] || "";
          var w = f.wagers[i] || 0;
          h += '<div class="team-row"><span class="key">' + (i < 10 ? (i + 1) % 10 : "") + "</span>" + dot(i) + '<span class="tn">' + esc(t.name) + ' <span class="muted small">wager ' + fmt(w) + "</span></span>" +
            '<button data-action="final-mark" data-team="' + i + '" data-mark="R" aria-pressed="' + (m === "R") + '">Right</button>' +
            '<button data-action="final-mark" data-team="' + i + '" data-mark="W" aria-pressed="' + (m === "W") + '">Wrong</button></div>';
        });
        h += '</div><div class="row" style="margin-top:12px"><span class="spacer"></span><button class="primary" data-action="final-done" style="font-size:1.3rem">Show final results</button></div></div>';
      }
    }
    h += "</div>";
    return h;
  }

  // ----- End -----
  function renderEnd() {
    var order = game.teams.map(function (t, i) { return { t: t, i: i }; })
      .sort(function (a, b) { return b.t.score - a.t.score; });
    var rank = 0, prev = null;
    order.forEach(function (o, idx) {
      if (o.t.score !== prev) { rank = idx + 1; prev = o.t.score; }
      o.rank = rank;
    });
    var h = '<div class="confetti" aria-hidden="true">';
    for (var c = 0; c < 70; c++) {
      h += '<i style="left:' + (Math.random() * 100).toFixed(1) + "%;background:" + teamColor(order[c % Math.min(3, order.length)].i) +
        ";animation-delay:" + (Math.random() * 2.5).toFixed(2) + "s;animation-duration:" + (2.8 + Math.random() * 2).toFixed(2) + 's"></i>';
    }
    h += '</div><div class="endscreen"><h1>Final scores</h1>';
    // Podium: 2nd, 1st, 3rd from left to right
    var top = order.slice(0, 3);
    var slots = top.length === 3 ? [top[1], top[0], top[2]] : top.length === 2 ? [top[1], top[0]] : top;
    var ords = { 1: "1st", 2: "2nd", 3: "3rd" };
    h += '<div class="podium-stage">' + slots.map(function (o) {
      return '<div class="step step-' + Math.min(o.rank, 3) + '">' +
        '<div class="pname" style="color:' + teamColor(o.i) + '">' + esc(o.t.name) + "</div>" +
        '<div class="ppts">' + fmt(o.t.score) + "</div>" +
        '<div class="block" style="background:' + teamColor(o.i) + '"><span>' + (ords[o.rank] || o.rank + "th") + "</span></div></div>";
    }).join("") + "</div>";
    if (order.length > 3) {
      h += '<div class="podium">';
      order.slice(3).forEach(function (o) {
        h += '<div class="place" style="border-left:10px solid ' + teamColor(o.i) + '"><span class="rank">' + o.rank + '.</span><span>' + esc(o.t.name) + '</span><span class="pts">' + fmt(o.t.score) + "</span></div>";
      });
      h += "</div>";
    }

    var review = reviewList();
    h += '<section class="card review"><div class="row"><h2>Questions to review</h2><span class="spacer"></span>' +
      '<button class="ghost" data-action="copy-review">Copy the list</button></div>' +
      '<p class="muted small">Sorted by how few teams got them right. Passing counts as not right.</p>';
    if (!review.length) h += "<p>No questions were played.</p>";
    else {
      h += "<table><thead><tr><th>Question</th><th>Answer</th><th>Right</th><th>Wrong</th><th>Pass</th></tr></thead><tbody>";
      review.forEach(function (r) {
        var pct = Math.round(100 * r.right / r.total);
        h += "<tr><td><span class=\"muted small\">" + esc(r.cat) + " " + (r.value === "Final" ? "Final" : fmt(r.value)) + "</span><br>" + esc(r.q) + "</td><td>" + esc(r.a) + "</td>" +
          '<td class="num"><span class="bar" style="width:' + Math.max(4, pct * 0.6) + 'px"></span> ' + r.right + "</td><td class=\"num\">" + r.wrong + "</td><td class=\"num\">" + r.pass + "</td></tr>";
      });
      h += "</tbody></table>";
    }
    h += "</section>";
    h += '<div class="row" style="margin-top:18px"><button class="primary" data-action="new-game">New game</button>' +
      (game.history.length ? '<button class="ghost" data-action="undo-end">Undo last step</button>' : "") + "</div></div>";
    return h;
  }

  function reviewList() {
    var list = [];
    var n = game.teams.length;
    game.categories.forEach(function (c) {
      c.questions.forEach(function (q) {
        if (!q.played || !q.results) return;
        var r = 0, w = 0;
        q.results.forEach(function (m) { if (m === "R") r++; else if (m === "W") w++; });
        list.push({ cat: c.name, value: q.value, q: q.q, a: q.a, right: r, wrong: w, pass: n - r - w, total: n });
      });
    });
    var f = game.final;
    if (f && f.stage === "done") {
      var fr = 0, fw = 0;
      game.teams.forEach(function (t, i) { if (f.results[i] === "R") fr++; else if (f.results[i] === "W") fw++; });
      list.push({ cat: f.category, value: "Final", q: f.q, a: f.a, right: fr, wrong: fw, pass: n - fr - fw, total: n });
    }
    return list.sort(function (a, b) { return a.right / a.total - b.right / b.total || b.wrong - a.wrong; });
  }

  // ----- Modals -----
  function renderModal() {
    var m = ui.modal;
    var h = '<div class="modal-back" data-action="modal-close-bg"><div class="modal" role="dialog" aria-modal="true">';
    if (m.type === "confirm") {
      h += "<h2>" + esc(m.title) + "</h2><p>" + esc(m.text) + "</p>" +
        '<div class="row"><span class="spacer"></span><button class="ghost" data-action="modal-close">Cancel</button>' +
        '<button class="primary" data-action="modal-ok" data-autofocus>' + esc(m.ok) + "</button></div>";
    } else if (m.type === "adjust") {
      h += "<h2>Adjust scores</h2><p class=\"muted small\">Type the correct score for any team. Click a team's score on the board to change who picks next.</p>";
      game.teams.forEach(function (t, i) {
        h += '<div class="adjust-row"><input type="text" maxlength="24" class="tn" aria-label="Team name" data-adjust-name="' + i + '" value="' + esc(t.name) + '">' +
          '<input type="number" step="100" aria-label="Score" data-adjust-score="' + i + '" value="' + t.score + '"></div>';
      });
      h += '<div class="row"><span class="spacer"></span><button class="ghost" data-action="modal-close">Cancel</button><button class="primary" data-action="adjust-save">Save</button></div>';
    } else if (m.type === "edit-q") {
      var eset = findSet(game.setId);
      var where = !eset ? "This fix applies to this game." : eset.builtin ? "Built-in sets can't be changed, so this fix applies to this game only." : 'The fix is also saved in "' + eset.name + '".';
      h += "<h2>Edit this question</h2>" +
        '<div class="field"><label for="eq-q">Question</label><textarea id="eq-q" rows="3" data-eq="q" data-autofocus>' + esc(m.q) + "</textarea></div>" +
        '<div class="field"><label for="eq-a">Answer</label><textarea id="eq-a" rows="2" data-eq="a">' + esc(m.a) + "</textarea></div>" +
        '<div class="field"><label for="eq-img">Image link (optional)</label><input type="text" id="eq-img" data-eq="img" value="' + esc(m.img) + '"></div>' +
        '<p class="muted small">' + esc(where) + "</p>" +
        '<div class="row"><span class="spacer"></span><button class="ghost" data-action="modal-close">Cancel</button><button class="primary" data-action="edit-q-save">Save</button></div>';
    } else if (m.type === "menu") {
      h += "<h2>Menu</h2><div class=\"set-list\">" +
        '<button class="ghost" data-action="to-setup">Back to setup (game is saved)</button>' +
        '<button class="ghost" data-action="adjust">Adjust scores or team names</button>' +
        (game.phase === "board" ? '<button class="ghost" data-action="end-game">End game now and show results</button>' : "") +
        '<button class="ghost" data-action="modal-close">Close</button></div>';
    }
    return h + "</div></div>";
  }

  // ---------- Actions ----------
  function startGame() {
    var set = findSet(prefs.setId);
    if (!set) return;
    var built = buildSet(set.csv);
    if (built.errors.length || !built.categories.length) {
      toast("That set has problems: " + (built.errors[0] || "no questions"));
      return;
    }
    var names = prefs.teamNames.map(function (n, i) { return n.trim() || "Team " + (i + 1); });
    game = newGame(set, names);
    ui.warnedTime = false;
    ui.deltas = null;
    ui.view = "game";
    saveGame();
    render();
  }

  function openQuestion(ci, qi) {
    game.phase = "question";
    game.current = { ci: ci, qi: qi, stage: "ask", marks: game.teams.map(function () { return "P"; }), comeback: comebackTeams() };
    ui.deltas = null;
    ui.boardsUp = null; ui.boardsReady = false;
    timerReset(game.settings.timer);
    saveGame();
    render();
    if (game.settings.timer) timerStart();
  }

  // Once per game, when about half the board is played, the last-place team(s) score double if right.
  function comebackTeams() {
    if (!game.settings.comeback || game.comebackUsed) return null;
    var total = 0;
    game.categories.forEach(function (c) { total += c.questions.length; });
    if (remainingTiles() > Math.ceil(total / 2)) return null;
    var scores = game.teams.map(function (t) { return t.score; });
    var low = Math.min.apply(null, scores);
    if (low === Math.max.apply(null, scores)) return null; // everyone tied: wait
    var last = [];
    scores.forEach(function (s, i) { if (s === low) last.push(i); });
    return last;
  }

  function showAnswer() {
    timerStop();
    boardsUpCancel(); ui.boardsReady = false;
    game.current.stage = "answer";
    saveGame();
    render();
  }

  // One team at a time, while the question is up. Right reveals the answer; pressing Wrong again takes it back.
  function markAsk(i, m) {
    var cur = game.current;
    if (!cur || cur.stage !== "ask") return;
    if (m === "W" && cur.marks[i] === "W") m = "P";
    cur.marks[i] = m;
    if (m === "R") { showAnswer(); return; }
    saveGame(); render();
  }

  function scoreDone() {
    var cur = game.current;
    var q = game.categories[cur.ci].questions[cur.qi];
    var deltas = cur.marks.map(function (m, i) {
      var dbl = m === "R" && cur.comeback && cur.comeback.indexOf(i) >= 0 ? 2 : 1;
      return m === "R" ? q.value * dbl : m === "W" ? -q.value : 0;
    });
    if (cur.comeback) game.comebackUsed = true;
    game.teams.forEach(function (t, i) { t.score += deltas[i]; });
    q.played = true;
    q.results = cur.marks.slice();
    game.history.push({ type: "q", ci: cur.ci, qi: cur.qi, deltas: deltas, picker: game.picker, comeback: !!cur.comeback });
    if (boardsMode()) game.picker = (game.picker + 1) % game.teams.length;
    else if (cur.marks.indexOf("R") >= 0) game.picker = cur.marks.indexOf("R"); // whoever got it right picks; else the picker stays
    game.current = null;
    game.phase = "board";
    ui.deltas = deltas;
    timerStop();
    saveGame();
    render();
    var nonzero = deltas.some(function (d) { return d; });
    if (nonzero) beep(660, 120);
    setTimeout(function () {
      if (ui.deltas === deltas) { ui.deltas = null; if (game && game.phase === "board" && !ui.modal && !ui.scrambling) render(); }
    }, 4000);
    if (remainingTiles() === 0) {
      if (game.final) confirmBox("Board finished", "Every question has been played. Go to Final?", "Go to Final", startFinal);
      else confirmBox("Board finished", "Every question has been played. Show the final scores?", "Show results", endGame);
    }
  }

  function undo() {
    var last = game.history.pop();
    if (!last) return;
    if (last.type === "q") {
      game.teams.forEach(function (t, i) { t.score -= last.deltas[i]; });
      var q = game.categories[last.ci].questions[last.qi];
      q.played = false;
      q.results = null;
      game.picker = last.picker;
      if (last.comeback) game.comebackUsed = false;
      game.phase = "board";
    } else if (last.type === "final") {
      game.teams.forEach(function (t, i) { t.score -= last.deltas[i]; });
      game.final.stage = "answer";
      game.phase = "final";
      timerReset(0);
    } else if (last.type === "end") {
      game.phase = "board";
    } else if (last.type === "to-final") {
      game.final.stage = "category";
      game.phase = "board";
    }
    ui.deltas = null;
    saveGame();
    render();
  }

  function startFinal() {
    if (!game.final) return endGame();
    game.history.push({ type: "to-final" });
    game.phase = "final";
    game.final.stage = "category";
    game.final.wagers = game.teams.map(function () { return null; });
    game.final.results = game.teams.map(function () { return ""; });
    ui.boardsUp = null; ui.boardsReady = false;
    timerReset(0);
    saveGame();
    render();
  }

  function readWagers() {
    app.querySelectorAll("[data-action=wager]").forEach(function (el) {
      var i = +el.dataset.team;
      game.final.wagers[i] = el.value === "" ? null : clampWager(el.value, game.teams[i]);
    });
  }

  // A wager as a whole number from 0 up to the team's max.
  function clampWager(w, team) {
    w = Math.round(Math.abs(+w || 0));
    return Math.min(w, maxWager(team));
  }

  function finalDone() {
    var f = game.final;
    // Clamp again here: scores can change after wagers are typed (Adjust scores).
    var deltas = game.teams.map(function (t, i) {
      var w = clampWager(f.wagers[i], t);
      f.wagers[i] = w;
      return f.results[i] === "R" ? w : f.results[i] === "W" ? -w : 0;
    });
    game.teams.forEach(function (t, i) { t.score += deltas[i]; });
    game.history.push({ type: "final", deltas: deltas });
    f.stage = "done";
    game.phase = "end";
    timerStop();
    saveGame();
    beep(523, 150, 0); beep(659, 150, 0.15); beep(784, 300, 0.3);
    render();
  }

  function endGame() {
    game.history.push({ type: "end" });
    game.phase = "end";
    ui.modal = null;
    saveGame();
    render();
  }

  function confirmBox(title, text, ok, fn) {
    ui.modal = { type: "confirm", title: title, text: text, ok: ok, fn: fn };
    render();
  }

  // One full second per number, like saying "3, 2, 1" out loud, then "Boards up!" stays for 1.5 seconds.
  var COUNT_STEP_MS = 1000;
  var BOARDS_UP_HOLD_MS = 1500;
  var countdownHandle = null;
  function boardsUpCountdown() {
    timerStop();
    var steps = ["3", "2", "1", "Boards up!"];
    var i = 0;
    function next() {
      ui.boardsUp = steps[i];
      beep(i < 3 ? 600 : 900, i < 3 ? 120 : 400);
      render();
      i++;
      if (i < steps.length) countdownHandle = setTimeout(next, COUNT_STEP_MS);
      else countdownHandle = setTimeout(revealAfterBoardsUp, BOARDS_UP_HOLD_MS);
    }
    if (ui.countingDown) return;
    ui.countingDown = true;
    next();
  }
  function boardsUpCancel() {
    clearTimeout(countdownHandle);
    countdownHandle = null;
    ui.countingDown = false;
    ui.boardsUp = null;
  }

  // Countdown finished: boards are up. Keep the question on screen until the teacher reveals the answer.
  function revealAfterBoardsUp() {
    countdownHandle = null;
    ui.countingDown = false;
    ui.boardsUp = null;
    // The answer waits for the teacher, so every board can be checked first.
    ui.boardsReady = (game.phase === "question" && game.current && game.current.stage === "ask") ||
      (game.phase === "final" && game.final.stage === "question");
    render();
  }

  // Random question: a short scramble across the open tiles, then it opens one.
  // Leaving the board (Menu, Go to Final, End game, Undo) cancels a scramble that's under way.
  var scrambleTimer = null;
  function cancelScramble() {
    clearTimeout(scrambleTimer);
    scrambleTimer = null;
    ui.scrambling = false;
  }
  function randomQuestion() {
    if (ui.scrambling) return;
    var tiles = Array.prototype.slice.call(app.querySelectorAll("button.tile[data-action=open-q]"));
    if (!tiles.length) return;
    ui.scrambling = true;
    var pick = tiles[Math.floor(Math.random() * tiles.length)];
    var steps = Math.min(16, tiles.length > 1 ? 16 : 1);
    var prev = null;
    var n = 0;
    function step() {
      if (prev) prev.classList.remove("scramble");
      var el = n === steps - 1 ? pick : tiles[Math.floor(Math.random() * tiles.length)];
      if (n < steps - 1 && el === prev && tiles.length > 1) el = tiles[(tiles.indexOf(el) + 1) % tiles.length];
      el.classList.add("scramble");
      beep(n === steps - 1 ? 880 : 500 + n * 20, n === steps - 1 ? 300 : 50);
      prev = el;
      n++;
      if (n < steps) scrambleTimer = setTimeout(step, 60 + n * n * 1.6);
      else {
        el.classList.add("chosen");
        scrambleTimer = setTimeout(function () {
          cancelScramble();
          var ci = +pick.dataset.ci, qi = +pick.dataset.qi;
          var q = game && game.categories[ci] && game.categories[ci].questions[qi];
          // Open it only if the board is still showing and the tile is still open.
          if (ui.view === "game" && !ui.modal && game.phase === "board" && q && !q.played) openQuestion(ci, qi);
        }, 900);
      }
    }
    step();
  }

  function setPreview(text, sheetUrl) {
    ui.importText = ui.importTab === "paste" ? text : ui.importText;
    ui.preview = text.trim() ? buildSet(text) : null;
    ui.preview && (ui.preview.raw = text);
    ui.preview && (ui.preview.sheetUrl = sheetUrl || "");
    ui.importMsg = null;
  }

  // Teacher answer sheet: every question and answer in the set, to print before class.
  function answerSheetHtml(set) {
    var b = buildSet(set.csv);
    var rows = normalizeRows(set.csv).rows;
    var spares = rows.filter(function (r) { return /^spare/i.test(String(r[1] || "").trim()) && (String(r[2] || "").trim() || String(r[3] || "").trim()); });
    var pic = function (img) { return img ? ' <span class="pic">(picture)</span>' : ""; };
    var h = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Answer sheet: ' + esc(set.name) + "</title><style>" +
      "body{font-family:Arial,Helvetica,sans-serif;color:#000;margin:24px;font-size:11pt}" +
      "h1{font-size:16pt;margin:0 0 2px}p.sub{margin:0 0 12px;color:#444;font-size:9.5pt}" +
      "h2{font-size:12pt;margin:14px 0 4px;padding:3px 6px;background:#e8ecf5;border-left:5px solid #102a6b}" +
      "table{width:100%;border-collapse:collapse;page-break-inside:auto}tr{page-break-inside:avoid}" +
      "td{border-bottom:1px solid #bbb;padding:4px 6px;vertical-align:top}" +
      "td.v{width:3.2em;font-weight:bold;white-space:nowrap}td.a{width:32%;font-weight:bold}" +
      ".pic{color:#555;font-weight:normal;font-size:9pt}.tick{width:1.6em}" +
      ".bar{margin-bottom:14px}.bar button{font-size:12pt;padding:6px 14px;margin-right:8px}" +
      "@media print{.bar{display:none}body{margin:0}}" +
      "</style></head><body>" +
      '<div class="bar"><button onclick="window.print()">Print</button><button onclick="window.close()">Close</button></div>' +
      "<h1>Answer sheet: " + esc(set.name) + "</h1>" +
      '<p class="sub">' + b.categories.length + " categories, " + b.count + " questions" + (b.final ? " + Final" : "") + (spares.length ? ", " + spares.length + " spares" : "") + ". For the teacher only.</p>";
    b.categories.forEach(function (c) {
      h += "<h2>" + esc(c.name) + "</h2><table>";
      c.questions.forEach(function (q) {
        h += '<tr><td class="tick">☐</td><td class="v">' + esc(fmt(q.value)) + "</td><td>" + esc(q.q) + pic(q.img) + '</td><td class="a">' + esc(q.a) + "</td></tr>";
      });
      h += "</table>";
    });
    if (b.final) {
      h += "<h2>Final: " + esc(b.final.category) + '</h2><table><tr><td class="tick">☐</td><td class="v">Final</td><td>' + esc(b.final.q) + pic(b.final.img) + '</td><td class="a">' + esc(b.final.a) + "</td></tr></table>";
    }
    if (spares.length) {
      h += "<h2>Spare questions (not on the board)</h2><table>";
      spares.forEach(function (r) {
        h += '<tr><td class="tick">☐</td><td class="v">' + esc(String(r[0] || "")) + "</td><td>" + esc(String(r[2] || "")) + pic(String(r[4] || "").trim()) + '</td><td class="a">' + esc(String(r[3] || "")) + "</td></tr>";
      });
      h += "</table>";
    }
    return h + "</body></html>";
  }
  function printAnswerSheet(set) {
    var w = window.open("", "_blank");
    if (!w) { toast("Your browser blocked the answer sheet window. Allow pop-ups for this site, then try again."); return; }
    // The sheet doesn't need to reach back to the game. ("noopener" in window.open
    // would also do this, but then the game couldn't write the sheet into the window.)
    try { w.opener = null; } catch (e) { /* some browsers don't allow it; the sheet has no links anyway */ }
    w.document.open();
    w.document.write(answerSheetHtml(set));
    w.document.close();
    w.focus();
    setTimeout(function () { try { w.print(); } catch (e) { /* the Print button is on the sheet */ } }, 300);
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      (document.documentElement.requestFullscreen || function () {}).call(document.documentElement);
    } else if (document.exitFullscreen) document.exitFullscreen();
  }

  // ----- Backup -----
  // One file with the teacher's own question sets, settings and unfinished board.
  // Built-in sets aren't included (they come with the site), nor the game in progress.
  var BACKUP_APP = "class-review-game";
  function backupJson() {
    return JSON.stringify({
      app: BACKUP_APP,
      kind: "backup",
      version: 1,
      saved: new Date().toISOString(),
      sets: savedSets(),
      prefs: prefs,
      boardDraft: load(KEYS.draft, null),
    }, null, 2);
  }
  function str(v) { return typeof v === "string" ? v : ""; }
  // Checks a backup file and keeps only what the game knows how to use.
  // Returns {sets, prefs, draft, saved} or throws an Error with a message for the teacher.
  function readBackup(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { throw new Error("That file isn't a backup from this game."); }
    if (!data || data.app !== BACKUP_APP || data.kind !== "backup" || !Array.isArray(data.sets)) {
      throw new Error("That file isn't a backup from this game.");
    }
    var sets = data.sets.filter(function (x) { return x && typeof x.csv === "string" && str(x.name).trim(); })
      .map(function (x) {
        return { id: str(x.id) && !/^builtin:/.test(x.id) ? x.id : uid(), name: x.name.trim(), category: P.cleanCategory(x.category), csv: x.csv, sheetUrl: str(x.sheetUrl), saved: +x.saved || Date.now() };
      });
    var p = data.prefs && typeof data.prefs === "object" ? data.prefs : {};
    var clean = {};
    if (Array.isArray(p.teamNames) && p.teamNames.length >= 2 && p.teamNames.length <= MAX_TEAMS) {
      clean.teamNames = p.teamNames.map(function (n, i) { return str(n).slice(0, 24) || "Team " + (i + 1); });
    }
    if ([0, 15, 20, 25, 30, 45, 60, 90].indexOf(p.timer) >= 0) clean.timer = p.timer;
    if ([0, 30, 45, 60, 90, 120].indexOf(p.finalTimer) >= 0) clean.finalTimer = p.finalTimer;
    if (p.endTime === "" || /^\d{2}:\d{2}$/.test(str(p.endTime))) clean.endTime = p.endTime;
    if (typeof p.sound === "boolean") clean.sound = p.sound;
    if (typeof p.comeback === "boolean") clean.comeback = p.comeback;
    if (typeof p.boardsUp === "boolean") clean.boardsUp = p.boardsUp;
    // Colours go into the page's styles, so only the game's own colours are accepted.
    if (Array.isArray(p.teamColors)) clean.teamColors = p.teamColors.map(function (c) { return PALETTE.indexOf(c) >= 0 ? c : null; });
    if (str(p.setId)) clean.setId = p.setId;
    if (Array.isArray(p.closedCats)) clean.closedCats = p.closedCats.filter(function (c) { return typeof c === "string"; }).slice(0, 50);
    var d = data.boardDraft;
    var draft = d && typeof d === "object" && Array.isArray(d.cells) ? d : null;
    return { sets: sets, prefs: clean, draft: draft, saved: str(data.saved) };
  }
  function applyBackup(b) {
    var have = savedSets();
    var ids = have.map(function (x) { return x.id; });
    var replaced = 0;
    b.sets.forEach(function (x) {
      var at = ids.indexOf(x.id);
      if (at >= 0) { have[at] = x; replaced++; } else { have.push(x); ids.push(x.id); }
    });
    save(KEYS.sets, have);
    Object.keys(b.prefs).forEach(function (k) { prefs[k] = b.prefs[k]; });
    savePrefs();
    if (b.draft && !hasBoardDraft()) save(KEYS.draft, b.draft);
    render();
    toast("Backup loaded: " + b.sets.length + " question set" + (b.sets.length === 1 ? "" : "s") +
      (replaced ? " (" + replaced + " replaced the same set on this computer)" : "") + ", plus your team names and options.");
  }

  // A set name as a safe file name, like "Cells-review".
  function fileName(name, fallback) {
    return String(name || "").trim().replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || fallback;
  }

  function setToCsvRows(set) {
    return parseDelimited(set.csv);
  }

  // ---------- Event handling ----------
  app.addEventListener("click", function (e) {
    var el = e.target.closest("[data-action]");
    if (!el) return;
    var a = el.dataset.action;
    if (a === "modal-close-bg") {
      // Clicking outside closes a dialog, but not one with typing in it.
      if (e.target === el && !(ui.modal && ui.modal.type === "edit-q")) { ui.modal = null; render(); }
      return;
    }
    switch (a) {
      case "pick-set": prefs.setId = el.dataset.id; savePrefs(); render(); break;
      case "start":
        if (game && game.phase !== "end") confirmBox("Start a new game?", "This replaces the game in progress.", "Start new game", startGame);
        else startGame();
        break;
      case "resume": ui.view = "game"; render(); break;
      case "import-tab": ui.importTab = el.dataset.tab; ui.importMsg = null; render(); break;
      case "template": e.preventDefault(); download("question-set-template.csv", TEMPLATE_CSV); break;
      case "load-sheet": {
        var input = app.querySelector("[data-action=import-sheet]");
        ui.importSheet = input ? input.value.trim() : ui.importSheet;
        ui.importMsg = { cls: "muted", text: "Loading the sheet..." };
        render();
        fetchSheet(ui.importSheet).then(function (text) {
          setPreview(text, ui.importSheet);
          render();
        }).catch(function (err) {
          ui.importMsg = { cls: "msg-err", text: err.message || "Couldn't load that sheet." };
          render();
        });
        break;
      }
      case "save-set": {
        var p = ui.preview;
        if (!p || p.errors.length) return;
        var nameEl = app.querySelector("[data-action=import-name]");
        var name = (nameEl && nameEl.value.trim()) || "Question set " + new Date().toLocaleDateString();
        var catEl = app.querySelector("[data-action=import-cat]");
        var set = { id: uid(), name: name, category: cleanCat(catEl ? catEl.value : ui.importCat), csv: p.raw, sheetUrl: p.sheetUrl || "", saved: Date.now() };
        storeSet(set);
        prefs.setId = set.id;
        savePrefs();
        ui.preview = null; ui.importText = ""; ui.importName = ""; ui.importCat = ""; ui.importSheet = "";
        ui.importMsg = { cls: "msg-ok", text: 'Saved "' + name + '" in ' + set.category + '. It is selected above.' };
        render();
        break;
      }
      case "refresh-set": {
        var s = findSet(el.dataset.id);
        if (!s || !s.sheetUrl) return;
        toast("Reloading from Google Sheets...");
        fetchSheet(s.sheetUrl).then(function (text) {
          var b = buildSet(text);
          if (b.errors.length) throw new Error(b.errors[0]);
          s.csv = text; s.saved = Date.now();
          storeSet(s);
          toast('Updated "' + s.name + '" from the sheet.');
          render();
        }).catch(function (err) { toast(err.message || "Couldn't reload the sheet."); });
        break;
      }
      case "export-set": {
        var es = findSet(el.dataset.id);
        if (es) download(fileName(es.name, "question-set") + ".csv", toCsv(setToCsvRows(es), true));
        break;
      }
      case "delete-set": {
        var ds = findSet(el.dataset.id);
        if (ds) confirmBox("Delete this set?", 'Delete "' + ds.name + '" from this computer? Download a CSV first if you want to keep it.', "Delete", function () {
          deleteSet(ds.id);
          if (prefs.setId === ds.id) prefs.setId = null;
          savePrefs();
          render();
        });
        break;
      }
      case "edit-set": {
        var xs = findSet(el.dataset.id);
        if (xs) openEditor({ setId: xs.id, builtin: xs.builtin, name: xs.builtin ? xs.name + " (my copy)" : xs.name, category: setCategory(xs), csv: xs.csv, sheetUrl: xs.sheetUrl });
        break;
      }
      case "edit-preview": {
        if (!ui.preview) return;
        var pn = app.querySelector("[data-action=import-name]");
        if (pn) ui.importName = pn.value;
        openEditor({ fromPreview: true, name: ui.importName, category: ui.importCat, csv: ui.preview.raw, sheetUrl: ui.preview.sheetUrl });
        break;
      }
      case "edit-add": {
        ui.editor.rows.push(["", "", "", "", ""]);
        ui.editor.find = "";
        ui.editor.dirty = true;
        render();
        var last = app.querySelector('.edit-row[data-row="' + (ui.editor.rows.length - 1) + '"] input');
        if (last) { last.focus(); last.scrollIntoView({ block: "center" }); }
        break;
      }
      case "edit-del": {
        var ri = +el.dataset.row;
        var dr = ui.editor.rows[ri];
        var drop = function () { ui.editor.rows.splice(ri, 1); ui.editor.dirty = true; render(); };
        if (dr && (dr[2] || dr[3])) confirmBox("Delete this row?", (dr[2] || dr[3]).slice(0, 120), "Delete", drop);
        else drop();
        break;
      }
      case "edit-cancel":
        if (ui.editor.dirty) confirmBox("Leave without saving?", "Your changes to these questions will be lost.", "Leave", closeEditor);
        else closeEditor();
        break;
      case "edit-download":
        download(fileName(ui.editor.name, "question-set") + ".csv", rowsToCsv(ui.editor.rows, true));
        break;
      case "edit-save": saveEditor(); break;
      case "make-board": openMaker(); break;
      case "mk-back":
        saveDraft();
        closeMaker();
        if (hasBoardDraft()) toast("Your board is kept. Click Make a board to finish it.");
        break;
      case "mk-clear":
        confirmBox("Start over?", "This clears every box on this board.", "Clear the board", function () {
          ui.maker = blankBoard();
          remove(KEYS.draft);
          render();
        });
        break;
      case "mk-download":
        download(fileName(ui.maker.name, "my-board") + ".csv", rowsToCsv(makerRows(ui.maker), true));
        break;
      case "mk-save": {
        var ms = saveMaker();
        if (ms) { render(); window.scrollTo(0, 0); toast('Saved "' + ms.name + '". It is selected, ready to play.'); }
        break;
      }
      case "mk-play": {
        var mp = saveMaker();
        if (!mp) break;
        if (game && game.phase !== "end") confirmBox("Start a new game?", 'Your board "' + mp.name + '" is saved. Starting it replaces the game in progress.', "Start new game", startGame);
        else startGame();
        break;
      }
      case "edit-q": {
        var et = editTarget();
        if (!et) return;
        timerStop(); boardsUpCancel(); paintTimer();
        ui.modal = { type: "edit-q", q: et.q, a: et.a, img: et.img || "" };
        render();
        break;
      }
      case "edit-q-save": {
        var tq = editTarget();
        var md = ui.modal;
        if (!tq || !md) return;
        var nq = md.q.trim();
        if (!nq) { toast("The question can't be blank."); return; }
        var oldQ = tq.q, oldA = tq.a;
        tq.q = nq; tq.a = md.a.trim(); tq.img = md.img.trim();
        var fix = saveFixToSet(tq, oldQ, oldA);
        ui.modal = null;
        saveGame();
        render();
        if (!fix) toast("Fixed for this game.");
        else if (fix.missed) toast('Fixed for this game only. This question has changed in "' + fix.set.name + '" since the game started, so the saved set wasn\'t changed. Use Edit on the setup screen to fix it there.');
        else toast(fix.set.sheetUrl ? "Fixed and saved. Fix your Google Sheet too, or Reload from sheet will undo it." : 'Fixed, and saved in "' + fix.set.name + '".');
        break;
      }
      case "open-q": if (!ui.scrambling) openQuestion(+el.dataset.ci, +el.dataset.qi); break;
      case "random-q": randomQuestion(); break;
      case "show-answer": showAnswer(); break;
      case "mark": game.current.marks[+el.dataset.team] = el.dataset.mark; saveGame(); render(); break;
      case "mark-ask": markAsk(+el.dataset.team, el.dataset.mark); break;
      case "mark-all": game.current.marks = game.teams.map(function () { return el.dataset.mark; }); saveGame(); render(); break;
      case "team-color": {
        var ti = +el.dataset.team;
        var used = prefs.teamNames.map(function (_, j) { return j === ti ? null : prefColor(j); });
        var start = PALETTE.indexOf(prefColor(ti));
        for (var step = 1; step <= PALETTE.length; step++) {
          var cand = PALETTE[(start + step) % PALETTE.length];
          if (used.indexOf(cand) < 0) { prefs.teamColors[ti] = cand; break; }
        }
        savePrefs(); render();
        break;
      }
      case "score-done": scoreDone(); break;
      case "back-board":
        timerStop(); boardsUpCancel(); ui.boardsReady = false;
        game.phase = "board"; game.current = null; saveGame(); render();
        break;
      case "timer-toggle":
        if (timer.running) timerStop(); else timerStart();
        paintTimer();
        break;
      case "boards-up": boardsUpCountdown(); break;
      case "timer-add": timerAdd(15); break;
      case "answer-sheet": { var ps = findSet(el.dataset.id); if (ps) printAnswerSheet(ps); break; }
      case "undo": case "undo-end": undo(); break;
      case "adjust": ui.modal = { type: "adjust" }; render(); break;
      case "adjust-save":
        game.teams.forEach(function (t, i) {
          var n = app.querySelector('[data-adjust-name="' + i + '"]');
          var s = app.querySelector('[data-adjust-score="' + i + '"]');
          if (n && n.value.trim()) t.name = n.value.trim();
          if (s && s.value !== "" && !isNaN(+s.value)) t.score = Math.round(+s.value);
        });
        ui.modal = null; saveGame(); render();
        break;
      case "set-picker": if (game.phase === "board") { game.picker = +el.dataset.team; saveGame(); render(); } break;
      case "go-final": {
        var left = remainingTiles();
        if (left) confirmBox("Go to Final?", "This skips the " + left + " question" + (left === 1 ? "" : "s") + " still on the board.", "Go to Final", startFinal);
        else startFinal();
        break;
      }
      case "end-game":
        confirmBox("End the game?", "Show the final scores now" + (game.final ? " and skip the Final" : "") + "?", "End game", endGame);
        break;
      case "final-wagers": game.final.stage = "wager"; saveGame(); render(); break;
      case "final-back-category": readWagers(); game.final.stage = "category"; saveGame(); render(); break;
      case "final-question":
        readWagers();
        game.final.stage = "question";
        ui.boardsUp = null; ui.boardsReady = false;
        timerReset(game.settings.finalTimer);
        saveGame(); render();
        if (game.settings.finalTimer) timerStart();
        break;
      case "final-answer": timerStop(); boardsUpCancel(); ui.boardsReady = false; game.final.stage = "answer"; saveGame(); render(); break;
      case "final-mark": game.final.results[+el.dataset.team] = el.dataset.mark; saveGame(); render(); break;
      case "final-done": finalDone(); break;
      case "backup-download":
        download("class-review-game-backup-" + new Date().toISOString().slice(0, 10) + ".json", backupJson(), "application/json");
        break;
      case "copy-review": {
        var text = reviewList().filter(function (r) { return r.right < r.total; }).map(function (r) {
          return r.cat + " (" + r.value + "): " + r.q + " | Answer: " + r.a + " | " + r.right + " of " + r.total + " right";
        }).join("\n");
        (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(
          function () { toast("Copied the missed questions."); },
          function () { toast("Couldn't copy. Select the table and copy it instead."); }
        );
        break;
      }
      case "new-game": ui.view = "setup"; render(); break;
      case "menu": ui.modal = { type: "menu" }; render(); break;
      case "to-setup": ui.modal = null; timerStop(); boardsUpCancel(); ui.view = "setup"; render(); break;
      case "sound": game.settings.sound = !game.settings.sound; saveGame(); render(); break;
      case "fullscreen": toggleFullscreen(); break;
      case "modal-close": ui.modal = null; render(); break;
      case "modal-ok": { var fn = ui.modal && ui.modal.fn; ui.modal = null; if (fn) fn(); else render(); break; }
    }
  });

  app.addEventListener("input", function (e) {
    var el = e.target;
    var a = el.dataset.action;
    if (el.dataset.editCol != null && ui.editor) {
      var er = el.closest("[data-row]");
      ui.editor.rows[+er.dataset.row][+el.dataset.editCol] = el.value;
      ui.editor.dirty = true;
      clearTimeout(ui.editTimer);
      ui.editTimer = setTimeout(paintEditorSummary, 400);
      return;
    }
    if (el.dataset.mk && ui.maker) {
      var m = ui.maker, mk = el.dataset.mk, c = +el.dataset.c, r = +el.dataset.r;
      if (mk === "name") m.name = el.value;
      else if (mk === "category") m.category = el.value;
      else if (mk === "cat") m.catNames[c] = el.value;
      else if (mk === "val") m.values[r] = el.value;
      else if (mk === "q") m.cells[c][r].q = el.value;
      else if (mk === "a") m.cells[c][r].a = el.value;
      else if (mk === "fcat") m.final.category = el.value;
      else if (mk === "fq") m.final.q = el.value;
      else if (mk === "fa") m.final.a = el.value;
      clearTimeout(ui.makeTimer);
      ui.makeTimer = setTimeout(function () { saveDraft(); paintMakerSummary(); }, 300);
      return;
    }
    if (el.dataset.eq && ui.modal && ui.modal.type === "edit-q") { ui.modal[el.dataset.eq] = el.value; return; }
    if (a === "edit-name" && ui.editor) { ui.editor.name = el.value; ui.editor.dirty = true; return; }
    if (a === "edit-cat" && ui.editor) { ui.editor.category = el.value; ui.editor.dirty = true; return; }
    if (a === "edit-find" && ui.editor) { ui.editor.find = el.value; applyFind(); return; }
    if (a === "team-name") { prefs.teamNames[+el.dataset.team] = el.value; savePrefs(); }
    else if (a === "import-text") {
      ui.importText = el.value;
      clearTimeout(ui.pasteTimer);
      ui.pasteTimer = setTimeout(function () {
        setPreview(ui.importText);
        // Re-render without losing the textarea's cursor
        var pos = el.selectionStart;
        render();
        var ta = app.querySelector("[data-action=import-text]");
        if (ta) { ta.focus(); ta.setSelectionRange(pos, pos); }
      }, 400);
    } else if (a === "import-sheet") ui.importSheet = el.value;
    else if (a === "import-name") ui.importName = el.value;
    else if (a === "import-cat") ui.importCat = el.value;
    else if (a === "wager") {
      var i = +el.dataset.team;
      game.final.wagers[i] = el.value === "" ? null : Math.abs(Math.round(+el.value || 0));
      saveGame();
    }
  });

  // Remember which library categories are folded shut. toggle doesn't bubble, so listen while capturing.
  app.addEventListener("toggle", function (e) {
    var d = e.target;
    if (!d.classList || !d.classList.contains("set-group")) return;
    var key = d.dataset.cat;
    var at = prefs.closedCats.indexOf(key);
    if (d.open && at >= 0) prefs.closedCats.splice(at, 1);
    else if (!d.open && at < 0) prefs.closedCats.push(key);
    savePrefs();
  }, true);

  app.addEventListener("change", function (e) {
    var el = e.target;
    var a = el.dataset.action;
    if (el.dataset.mkSize && ui.maker) {
      ui.maker[el.dataset.mkSize] = +el.value;
      saveDraft();
      render();
      return;
    }
    if (a === "team-count") {
      var n = +el.value;
      var names = prefs.teamNames.slice(0, n);
      while (names.length < n) names.push("Team " + (names.length + 1));
      prefs.teamNames = names;
      savePrefs();
      render();
    } else if (a === "opt") {
      var k = el.dataset.opt;
      prefs[k] = k === "endTime" ? el.value : (k === "sound" || k === "comeback" || k === "boardsUp") ? el.value === "1" : +el.value;
      savePrefs();
      if (k === "boardsUp") render(); // the help text under Options changes
    } else if (a === "backup-load") {
      var bfile = el.files && el.files[0];
      if (!bfile) return;
      var breader = new FileReader();
      breader.onload = function () {
        var b;
        try { b = readBackup(String(breader.result)); } catch (err) { toast(err.message); return; }
        var savedOn = new Date(b.saved);
        var when = b.saved && !isNaN(savedOn) ? " from " + savedOn.toLocaleDateString() : "";
        confirmBox("Load this backup?", "The backup" + when + " has " + b.sets.length + " question set" + (b.sets.length === 1 ? "" : "s") +
          ". They're added to the sets on this computer (a set that's already here is replaced by its backup copy), and your team names and options are set back to the backup's. Built-in sets and the game in progress don't change.",
          "Load backup", function () { applyBackup(b); });
      };
      breader.readAsText(bfile);
      el.value = "";
    } else if (a === "import-file") {
      var file = el.files && el.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        ui.importName = file.name.replace(/\.(csv|tsv|txt)$/i, "").replace(/[_-]+/g, " ");
        setPreview(String(reader.result));
        render();
      };
      reader.readAsText(file);
    }
  });

  document.addEventListener("keydown", function (e) {
    var tag = (e.target.tagName || "").toLowerCase();
    var typing = tag === "input" || tag === "textarea" || tag === "select";
    if (ui.modal) {
      if (e.key === "Escape") { ui.modal = null; render(); }
      return;
    }
    if (!game || ui.view !== "game") return;
    if (typing) {
      if (e.key === "Enter" && game.phase === "final" && game.final.stage === "wager") {
        e.preventDefault();
        app.querySelector("[data-action=final-question]").click();
      }
      return;
    }
    var k = e.key;
    var space = (k === " " || k === "Spacebar") && game.phase !== "end";
    // Space moves the game forward, so it never also presses whatever button has focus.
    if (space) e.preventDefault();
    if (space && e.repeat) return;
    if (k === "f" || k === "F") { toggleFullscreen(); return; }
    if (game.phase === "board" && (k === "r" || k === "R" || space)) { randomQuestion(); return; }
    if (game.phase === "question") {
      var cur = game.current;
      if (k === "Escape") { app.querySelector("[data-action=back-board]").click(); return; }
      if (k === "t" || k === "T") { app.querySelector("[data-action=timer-toggle]") && app.querySelector("[data-action=timer-toggle]").click(); return; }
      if (cur.stage === "ask" && (k === "+" || k === "=")) { timerAdd(15); return; }
      if ((k === "b" || k === "B") && boardsMode()) { boardsUpCountdown(); return; }
      if (cur.stage === "ask" && (space || k === "Enter")) { e.preventDefault(); showAnswer(); return; }
      // One team at a time: a number key marks that team Wrong, then Right (Right reveals the answer).
      if (cur.stage === "ask" && !boardsMode() && /^[0-9]$/.test(k)) {
        var ai = k === "0" ? 9 : +k - 1;
        if (ai < game.teams.length) markAsk(ai, cur.marks[ai] === "W" ? "R" : "W");
        return;
      }
      if (cur.stage === "answer") {
        if (/^[0-9]$/.test(k)) {
          var i = k === "0" ? 9 : +k - 1;
          if (i < game.teams.length) {
            var order = { P: "R", R: "W", W: "P" };
            cur.marks[i] = order[cur.marks[i] || "P"];
            saveGame(); render();
          }
          return;
        }
        if ((k === "a" || k === "A") && boardsMode()) { app.querySelector('[data-action=mark-all][data-mark="R"]').click(); return; }
        if (k === "Enter") { e.preventDefault(); scoreDone(); return; }
        // Space scores too, but only once a team is marked, so a double tap can't skip the marking.
        if (space) {
          if (cur.marks.some(function (m) { return m && m !== "P"; })) scoreDone();
          else toast("Mark the teams first, then press Space. (Enter scores it with no changes.)");
        }
      }
    } else if (game.phase === "final") {
      var f = game.final;
      if (k === "t" || k === "T") { var tb = app.querySelector("[data-action=timer-toggle]"); if (tb) tb.click(); return; }
      if (f.stage === "question" && (k === "+" || k === "=")) { timerAdd(15); return; }
      if (f.stage === "category" && space) { app.querySelector("[data-action=final-wagers]").click(); return; }
      if ((k === "b" || k === "B") && f.stage === "question") { boardsUpCountdown(); return; }
      if (f.stage === "question" && (space || k === "Enter")) { e.preventDefault(); app.querySelector("[data-action=final-answer]").click(); return; }
      if (f.stage === "answer" && /^[0-9]$/.test(k)) {
        var j = k === "0" ? 9 : +k - 1;
        if (j < game.teams.length) {
          f.results[j] = f.results[j] === "R" ? "W" : f.results[j] === "W" ? "" : "R";
          saveGame(); render();
        }
      }
    }
  });

  // Don't lose unsaved edits to a question set on refresh or close.
  window.addEventListener("beforeunload", function (e) {
    if (ui.view === "edit" && ui.editor && ui.editor.dirty) { e.preventDefault(); e.returnValue = ""; }
    if (ui.view === "make") saveDraft();
  });

  // If a saved game exists, the setup screen offers to resume it.
  render();
})();
