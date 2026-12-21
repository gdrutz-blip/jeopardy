"""Regenerate sets/builtin.js from the CSV files in sets/.

Each CSV becomes a built-in question set in the game's library.

Categories are folders: sets/science/*.csv shows under "Science",
sets/other/*.csv under "Other". To add a category, make a new folder
(for example sets/math/ or sets/social-studies/) and put CSV files in it.
A CSV left directly in sets/ goes under "Other".

The set name is taken from the file name, or from the NAMES table below.
File names must be unique across all folders.
Run:  python3 tools/build_sets.py
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SETS = ROOT / "sets"
NAMES = {
    "grade8-cells-review": "Grade 8 Cells: Unit Review",
    "grade8-water-systems-review": "Grade 8 Water Systems: Unit Review",
    "grade8-systems-in-action-review": "Grade 8 Systems in Action: Unit Review",
    "grade8-fluids-review": "Grade 8 Fluids: Unit Review",
    "holiday-figurative-language": "Holiday Figurative Language",
    "harry-potter-kids": "Harry Potter Trivia: Books 1-5 (ages 7-8)",
}


def category_name(path):
    """sets/social-studies/x.csv -> "Social Studies"; sets/x.csv -> "Other"."""
    folder = path.parent
    if folder == SETS:
        return "Other"
    return " ".join(w.capitalize() for w in folder.name.replace("_", "-").split("-") if w)


out = []
seen = {}
for path in sorted(SETS.rglob("*.csv"), key=lambda p: p.relative_to(SETS).as_posix()):
    if path.stem in seen:
        raise SystemExit(f"Two sets are called {path.stem}.csv ({seen[path.stem]} and {path.relative_to(SETS)}). Rename one.")
    seen[path.stem] = path.relative_to(SETS)
    out.append({
        "id": path.stem,
        "name": NAMES.get(path.stem, path.stem.replace("-", " ").title()),
        "category": category_name(path),
        "file": path.relative_to(SETS).as_posix(),
        "csv": path.read_text(encoding="utf-8"),
    })

js = "// Built from sets/**/*.csv by tools/build_sets.py. Edit the CSV files, then rerun it.\n"
js += "window.BUILTIN_SETS = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n"
(SETS / "builtin.js").write_text(js, encoding="utf-8")
cats = sorted({s["category"] for s in out})
print(f"Wrote {len(out)} set(s) in {len(cats)} categories ({', '.join(cats)}) to sets/builtin.js")
