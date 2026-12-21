/* Class Review Game: reading and writing question sets.
 * Plain functions with no page or storage access, so the game (app.js) and the
 * Node tests (tests/run.js) share them. Loaded by index.html before app.js; it
 * works from a web server or straight from a file (file://).
 */
(function (root) {
  "use strict";

  var MAX_CATEGORIES = 6;
  var MAX_ROWS = 6;
  var EDIT_COLS = ["Category", "Value", "Question", "Answer", "Image"];

  // ---------- Pictures ----------
  // Google Drive share links don't display as images; turn them into a direct image link.
  function imgUrl(u) {
    u = String(u || "").trim();
    var m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([a-zA-Z0-9_-]+)/);
    return m ? "https://drive.google.com/thumbnail?id=" + m[1] + "&sz=w1600" : u;
  }
  // The picture link to use, or "" if it isn't a web link. Only http and https
  // links (or a plain file path like images/cell.png) are allowed, so a link
  // such as javascript: or data: never reaches the page.
  function safeImgUrl(u) {
    u = imgUrl(u);
    if (!u) return "";
    var scheme = u.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (scheme) return /^https?$/i.test(scheme[1]) ? u : "";
    if (/[\u0000-\u001f]/.test(u)) return ""; // browsers drop these, which could hide a scheme
    return u;
  }

  // ---------- CSV / TSV parsing ----------
  function parseDelimited(text) {
    text = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    var firstLine = text.split("\n")[0] || "";
    var delim = firstLine.indexOf("\t") >= 0 ? "\t" : ",";
    var rows = [];
    var row = [];
    var field = "";
    var inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else if (c === '"' && field === "") {
        inQuotes = true;
      } else if (c === delim) {
        row.push(field); field = "";
      } else if (c === "\n") {
        row.push(field); rows.push(row); row = []; field = "";
      } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows
      .map(function (r) { return r.map(function (f) { return f.trim(); }); })
      .filter(function (r) { return r.some(function (f) { return f !== ""; }); });
  }

  // ---------- Spreadsheet formula guard ----------
  // A downloaded CSV cell that starts with =, @, + or - can run as a formula when
  // the file is opened in Excel or Sheets. Such cells get a leading ' in
  // downloads (plain numbers like -3 are left alone), and the ' comes off again
  // when the file is loaded back into the game.
  var NUMBER = /^[+-]?\d[\d\s.,]*$/;
  function needsGuard(f) {
    return /^[=@\t\r]/.test(f) || (/^[+-]/.test(f) && !NUMBER.test(f));
  }
  function guardCell(f) {
    f = String(f == null ? "" : f);
    return needsGuard(f) ? "'" + f : f;
  }
  function unguardCell(f) {
    return f.charAt(0) === "'" && f.length > 1 && needsGuard(f.slice(1)) ? f.slice(1) : f;
  }

  // Spreadsheet text as rows of exactly [Category, Value, Question, Answer, Image],
  // whatever order the columns were in. The header row is left out.
  function normalizeRows(text) {
    var rows = parseDelimited(text).map(function (r) { return r.map(unguardCell); });
    if (!rows.length) return { rows: [], hasHeader: false };
    var col = { category: 0, value: 1, question: 2, answer: 3, image: 4 };
    var head = rows[0].map(function (h) { return h.toLowerCase(); });
    var hasHeader = head.some(function (h) { return /categor/.test(h); }) &&
      head.some(function (h) { return /question|clue/.test(h); });
    if (hasHeader) {
      var find = function (re, dflt) {
        for (var i = 0; i < head.length; i++) if (re.test(head[i])) return i;
        return dflt;
      };
      col = {
        category: find(/categor/, 0),
        value: find(/value|points|pts|score/, -1),
        question: find(/question|clue/, 2),
        answer: find(/answer|response/, 3),
        image: find(/image|picture|img|photo/, -1),
      };
      rows = rows.slice(1);
    }
    return {
      hasHeader: hasHeader,
      rows: rows.map(function (r) {
        var cell = function (i) { return i >= 0 && i < r.length ? r[i] : ""; };
        return [cell(col.category), cell(col.value), cell(col.question), cell(col.answer), cell(col.image)];
      }),
    };
  }

  // Rows as CSV text. guard: true for files people download (see guardCell).
  function toCsv(rows, guard) {
    return rows.map(function (r) {
      return r.map(function (f) {
        f = guard ? guardCell(f) : String(f == null ? "" : f);
        return /[",\n\r]/.test(f) ? '"' + f.replace(/"/g, '""') + '"' : f;
      }).join(",");
    }).join("\n") + "\n";
  }

  // Rows from normalizeRows (or the editor) back to a CSV with the standard header.
  function rowsToCsv(rows, guard) {
    return toCsv([EDIT_COLS].concat(rows.filter(function (r) {
      return r.some(function (f) { return String(f).trim() !== ""; });
    })), guard);
  }

  // Turns spreadsheet rows into a board. Columns: Category, Value, Question, Answer, Image.
  // Each question keeps "row", its place in normalizeRows(text).rows, so edits can find it.
  function buildSet(text) {
    var norm = normalizeRows(text);
    return buildFromRows(norm.rows, norm.hasHeader ? 2 : 1);
  }
  // firstLine: the row number to show in messages for rows[0].
  function buildFromRows(rows, firstLine) {
    var result = { categories: [], final: null, errors: [], warnings: [], spares: 0, count: 0 };
    if (!rows.length) {
      result.errors.push("Nothing to import yet. Paste rows from your spreadsheet.");
      return result;
    }
    var byName = {};
    rows.forEach(function (r, idx) {
      var cell = function (i) { return String(r[i] == null ? "" : r[i]).trim(); };
      var cat = cell(0);
      var rawVal = cell(1);
      var q = cell(2);
      var a = cell(3);
      var img = cell(4);
      var line = idx + firstLine;
      if (!q && !a) return;
      if (/^spare/i.test(rawVal)) { result.spares++; return; }
      if (!q) { result.errors.push("Row " + line + " has an answer but no question."); return; }
      if (!a) result.warnings.push("Row " + line + " has no answer.");
      if (/^final/i.test(rawVal)) {
        if (result.final) result.warnings.push("More than one FINAL row. Using the first one.");
        else result.final = { category: cat || "Final", q: q, a: a, img: img, row: idx };
        return;
      }
      if (!cat) { result.errors.push("Row " + line + " has no category."); return; }
      var key = cat.toLowerCase();
      if (!byName[key]) {
        byName[key] = { name: cat, questions: [] };
        result.categories.push(byName[key]);
      }
      var num = parseInt(String(rawVal).replace(/[^0-9-]/g, ""), 10);
      byName[key].questions.push({ value: isNaN(num) ? null : num, q: q, a: a, img: img, row: idx });
    });
    if (result.categories.length > MAX_CATEGORIES) {
      result.warnings.push("Only the first " + MAX_CATEGORIES + " categories fit on the board. Extra categories were left out.");
      result.categories = result.categories.slice(0, MAX_CATEGORIES);
    }
    result.categories.forEach(function (c) {
      c.questions.forEach(function (q, i) { if (q.value == null) q.value = (i + 1) * 100; });
      c.questions.sort(function (x, y) { return x.value - y.value; });
      if (c.questions.length > MAX_ROWS) {
        result.warnings.push('"' + c.name + '" has ' + c.questions.length + " questions. Only the first " + MAX_ROWS + " are used. Mark extras as SPARE.");
        c.questions = c.questions.slice(0, MAX_ROWS);
      }
      result.count += c.questions.length;
    });
    var sizes = result.categories.map(function (c) { return c.questions.length; });
    if (sizes.length && Math.min.apply(null, sizes) !== Math.max.apply(null, sizes)) {
      result.warnings.push("Categories have different numbers of questions, so some board spaces will be blank.");
    }
    if (!result.categories.length) result.errors.push("No board questions found. Check the columns: Category, Value, Question, Answer.");
    if (!result.final) result.warnings.push("No Final question (a row with FINAL in the Value column). The game will end after the board.");
    return result;
  }

  // Finds a question's row in a set's rows. Tries the remembered row number first,
  // then the same question and answer, then the same question if only one row has it.
  // Returns -1 if it can't tell which row it is.
  function findQuestionRow(rows, rowHint, oldQ, oldA) {
    if (rowHint != null && rows[rowHint] && rows[rowHint][2] === oldQ) return rowHint;
    var i, hits = [];
    for (i = 0; i < rows.length; i++) if (rows[i][2] === oldQ && rows[i][3] === oldA) return i;
    for (i = 0; i < rows.length; i++) if (rows[i][2] === oldQ) hits.push(i);
    return hits.length === 1 ? hits[0] : -1;
  }

  // ---------- Google Sheets ----------
  function sheetCsvUrl(link) {
    var m = String(link).match(/\/spreadsheets\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
    if (!m) return null;
    if (/\/d\/e\//.test(link)) {
      // "Publish to web" link
      var base = link.split("?")[0].replace(/\/pubhtml.*$|\/pub.*$/, "");
      var gidP = (link.match(/[#&?]gid=(\d+)/) || [])[1];
      return base + "/pub?output=csv" + (gidP ? "&gid=" + gidP : "");
    }
    var gid = (link.match(/[#&?]gid=(\d+)/) || [])[1];
    return "https://docs.google.com/spreadsheets/d/" + m[1] + "/gviz/tq?tqx=out:csv" + (gid ? "&gid=" + gid : "");
  }


  // ---------- Library categories ----------
  // Every set belongs to one category ("Science", "Other", ...). Sets with no
  // category go under Other. Other is always listed last, the rest A to Z.
  var OTHER = "Other";
  // Tidies a typed category and matches an existing one whatever its capitals,
  // so "science " joins "Science" instead of starting a new group.
  function cleanCategory(name, existing) {
    var c = String(name || "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!c) return OTHER;
    var hit = (existing || []).concat([OTHER]).filter(function (e) { return e.toLowerCase() === c.toLowerCase(); })[0];
    return hit || c.charAt(0).toUpperCase() + c.slice(1);
  }
  function setCategory(set) { return cleanCategory(set && set.category); }
  function compareCategories(a, b) {
    if (a === b) return 0;
    if (a === OTHER) return 1;
    if (b === OTHER) return -1;
    return a.toLowerCase() < b.toLowerCase() ? -1 : 1;
  }
  // [{category, sets}] in display order. Sets keep their order within a category.
  function groupSets(sets) {
    var groups = {};
    var names = [];
    sets.forEach(function (s) {
      var c = setCategory(s);
      var key = c.toLowerCase();
      if (!groups[key]) { groups[key] = { category: c, sets: [] }; names.push(key); }
      groups[key].sets.push(s);
    });
    return names.map(function (k) { return groups[k]; })
      .sort(function (a, b) { return compareCategories(a.category, b.category); });
  }
  function categoryNames(sets) { return groupSets(sets).map(function (g) { return g.category; }); }

  var api = {
    MAX_CATEGORIES: MAX_CATEGORIES,
    MAX_ROWS: MAX_ROWS,
    EDIT_COLS: EDIT_COLS,
    imgUrl: imgUrl,
    safeImgUrl: safeImgUrl,
    parseDelimited: parseDelimited,
    guardCell: guardCell,
    unguardCell: unguardCell,
    normalizeRows: normalizeRows,
    toCsv: toCsv,
    rowsToCsv: rowsToCsv,
    buildSet: buildSet,
    buildFromRows: buildFromRows,
    findQuestionRow: findQuestionRow,
    sheetCsvUrl: sheetCsvUrl,
    OTHER: OTHER,
    cleanCategory: cleanCategory,
    setCategory: setCategory,
    groupSets: groupSets,
    categoryNames: categoryNames,
  };
  root.CRG_PARSER = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
