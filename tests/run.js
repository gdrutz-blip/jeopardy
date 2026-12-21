/* Tests for the question-set helpers in parser.js, plus checks that the
 * site's files are in step. Needs only Node (no installs):
 *   node tests/run.js
 */
"use strict";
var fs = require("fs");
var path = require("path");
var vm = require("vm");
var assert = require("assert");
var P = require("../parser.js");

var ROOT = path.join(__dirname, "..");
var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok   " + name); }
  catch (e) { failed++; console.log("  FAIL " + name + "\n       " + (e && e.message)); }
}
var eq = assert.deepStrictEqual;

console.log("parser.js");

test("reads commas, quotes and line breaks inside quotes", function () {
  eq(P.parseDelimited('a,"b, c","say ""hi""\nthere"\n'), [["a", "b, c", 'say "hi"\nthere']]);
});
test("reads tab-separated rows pasted from Google Sheets", function () {
  eq(P.parseDelimited("Category\tValue\nCells\t100"), [["Category", "Value"], ["Cells", "100"]]);
});
test("drops blank rows, a byte-order mark and Windows line endings", function () {
  eq(P.parseDelimited("\uFEFFa,b\r\n,\r\n\r\nc,d\r\n"), [["a", "b"], ["c", "d"]]);
});
test("finds columns by header name in any order", function () {
  var n = P.normalizeRows("Answer,Question,Points,Category\nNucleus,Controls the cell?,100,Cells");
  eq(n.hasHeader, true);
  eq(n.rows, [["Cells", "100", "Controls the cell?", "Nucleus", ""]]);
});
test("reads rows with no header in the standard order", function () {
  eq(P.normalizeRows("Cells,100,Q,A").rows, [["Cells", "100", "Q", "A", ""]]);
});
test("builds the board, Final and spares, and remembers each row", function () {
  var b = P.buildSet("Category,Value,Question,Answer\nA,200,Q2,A2\nA,100,Q1,A1\nA,SPARE,S,S\nF,FINAL,FQ,FA\n");
  eq(b.errors, []);
  eq(b.categories.length, 1);
  eq(b.categories[0].questions.map(function (q) { return [q.value, q.q, q.row]; }), [[100, "Q1", 1], [200, "Q2", 0]]);
  eq(b.spares, 1);
  eq([b.final.q, b.final.row], ["FQ", 3]);
});
test("reports a row with an answer but no question", function () {
  var b = P.buildSet("Category,Value,Question,Answer\nA,100,,Lonely answer\n");
  assert.ok(b.errors.some(function (e) { return /Row 2 has an answer but no question/.test(e); }));
});

console.log("CSV downloads");
test("guards cells that a spreadsheet would run as a formula", function () {
  eq(P.toCsv([["=1+1", "@SUM(A1)", "+cmd", "-cmd|x"]], true), "'=1+1,'@SUM(A1),'+cmd,'-cmd|x\n");
});
test("leaves plain numbers and normal text alone", function () {
  eq(P.toCsv([["-3", "+5", "1 000", "100", "Nucleus"]], true), "-3,+5,1 000,100,Nucleus\n");
});
test("stores sets in the browser without guards", function () {
  eq(P.toCsv([["=x"]]), "=x\n");
});
test("a guarded download loads back exactly as it was", function () {
  var rows = [["Math", "100", "=2+2 is a formula?", "-x means negative", ""], ["Math", "200", "Q", "-3", ""]];
  eq(P.normalizeRows(P.rowsToCsv(rows, true)).rows, rows);
});

console.log("Pictures");
test("keeps https and http links", function () {
  eq(P.safeImgUrl("https://example.com/a.png"), "https://example.com/a.png");
  eq(P.safeImgUrl("HTTP://example.com/a.png"), "HTTP://example.com/a.png");
});
test("turns a Google Drive share link into a picture link", function () {
  eq(P.safeImgUrl("https://drive.google.com/file/d/abc_123/view?usp=sharing"), "https://drive.google.com/thumbnail?id=abc_123&sz=w1600");
});
test("blocks javascript:, data: and other kinds of links", function () {
  ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "data:image/png;base64,AAAA", "file:///C:/x.png", "vbscript:x"]
    .forEach(function (u) { eq(P.safeImgUrl(u), "", u); });
});
test("allows a plain file path next to the game", function () {
  eq(P.safeImgUrl("images/cell.png"), "images/cell.png");
});

console.log("Fixing a question during a game");
var rows = [["A", "100", "Q1", "A1", ""], ["A", "200", "Q2", "A2", ""], ["B", "100", "Same", "X", ""], ["B", "200", "Same", "Y", ""]];
test("uses the remembered row when it still matches", function () { eq(P.findQuestionRow(rows, 1, "Q2", "A2"), 1); });
test("finds the question if rows moved", function () { eq(P.findQuestionRow(rows, 0, "Q2", "A2"), 1); });
test("finds the question if only the answer changed", function () { eq(P.findQuestionRow(rows, 9, "Q1", "new answer"), 0); });
test("won't guess between two rows with the same question", function () { eq(P.findQuestionRow(rows, 9, "Same", "Z"), -1); });
test("says so when the question is gone", function () { eq(P.findQuestionRow(rows, 0, "Deleted", "A"), -1); });

console.log("Google Sheets links");
test("turns a share link into a CSV link for that tab", function () {
  eq(P.sheetCsvUrl("https://docs.google.com/spreadsheets/d/AbC-1/edit#gid=42"),
    "https://docs.google.com/spreadsheets/d/AbC-1/gviz/tq?tqx=out:csv&gid=42");
});
test("turns a Publish to web link into a CSV link", function () {
  eq(P.sheetCsvUrl("https://docs.google.com/spreadsheets/d/e/2PACX-x/pubhtml?gid=7"),
    "https://docs.google.com/spreadsheets/d/e/2PACX-x/pub?output=csv&gid=7");
});

console.log("Library categories");
test("groups sets by category, A to Z with Other last", function () {
  var g = P.groupSets([{ name: "a", category: "Science" }, { name: "b" }, { name: "c", category: "Math" }, { name: "d", category: "science" }, { name: "e", category: "Other" }]);
  eq(g.map(function (x) { return x.category; }), ["Math", "Science", "Other"]);
  eq(g[1].sets.map(function (s) { return s.name; }), ["a", "d"]);
  eq(g[2].sets.map(function (s) { return s.name; }), ["b", "e"]);
});
test("a typed category joins an existing one whatever its capitals", function () {
  eq(P.cleanCategory("  science  ", ["Science", "Math"]), "Science");
  eq(P.cleanCategory("OTHER", ["Science"]), "Other");
  eq(P.cleanCategory("Social   Studies", ["Science"]), "Social Studies");
  eq(P.cleanCategory("", ["Science"]), "Other");
  eq(P.cleanCategory("math", ["Science"]), "Math");
});

console.log("Site files");
test("index.html loads every file with the same ?v= number", function () {
  var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  var refs = html.match(/(?:src|href)="[^"]+\.(?:js|css)(?:\?v=[^"]*)?"/g) || [];
  assert.ok(refs.length >= 4, "expected style.css, sets/builtin.js, parser.js and app.js");
  var versions = refs.map(function (r) { var m = r.match(/\?v=([^"]+)"/); return m ? m[1] : "(none)"; });
  versions.forEach(function (v, i) { eq(v, versions[0], refs[i] + " has a different ?v="); });
  assert.ok(html.indexOf("parser.js") < html.indexOf("app.js"), "parser.js must load before app.js");
});
test("sets/builtin.js matches the CSV files (run python3 tools/build_sets.py after editing a set)", function () {
  var sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "sets", "builtin.js"), "utf8"), sandbox);
  var built = JSON.parse(JSON.stringify(sandbox.window.BUILTIN_SETS)); // plain arrays, so assert can compare them
  var csvs = [];
  (function walk(dir, rel) {
    fs.readdirSync(dir).forEach(function (f) {
      var full = path.join(dir, f);
      if (fs.statSync(full).isDirectory()) walk(full, rel + f + "/");
      else if (/\.csv$/.test(f)) csvs.push(rel + f);
    });
  })(path.join(ROOT, "sets"), "");
  eq(built.map(function (s) { return s.file; }).sort(), csvs.sort());
  built.forEach(function (s) {
    eq(s.csv, fs.readFileSync(path.join(ROOT, "sets", s.file), "utf8"), s.id);
    eq(path.basename(s.file, ".csv"), s.id, s.file);
    assert.ok(s.category, s.id + " has a category");
  });
});
test("every built-in set makes a board with no errors", function () {
  var sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "sets", "builtin.js"), "utf8"), sandbox);
  sandbox.window.BUILTIN_SETS.forEach(function (s) {
    var b = P.buildSet(s.csv);
    eq(b.errors, [], s.name);
    assert.ok(b.final, s.name + " has a Final");
  });
});

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
