"""Regenerate sets/builtin.js from the CSV files in sets/.

Each CSV becomes a built-in question set in the game's dropdown. The set name
is taken from the file name, or from the NAMES table below.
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

out = []
for path in sorted(SETS.glob("*.csv")):
    out.append({
        "id": path.stem,
        "name": NAMES.get(path.stem, path.stem.replace("-", " ").title()),
        "csv": path.read_text(encoding="utf-8"),
    })

js = "// Built from sets/*.csv by tools/build_sets.py. Edit the CSV files, then rerun it.\n"
js += "window.BUILTIN_SETS = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n"
(SETS / "builtin.js").write_text(js, encoding="utf-8")
print(f"Wrote {len(out)} set(s) to sets/builtin.js")
