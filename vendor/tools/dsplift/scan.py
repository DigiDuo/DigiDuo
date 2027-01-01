"""Find the relocation sites of a lift manifest in the image's sharcdb and check that the ranges are closed.

    uv run python -m tools.dsplift.scan fm-tone [--write]

Reads `insn`, `literals` and `edges` of `out/sharcdb/<image>.sqlite` (tools/sharc_dev/sharcdb) and, with the image, the data words. It
fails when the ranges are not a closed set: a call or absolute jump out of them, a pc-relative branch or loop end that leaves its own range
(the lift moves ranges apart), a 32-bit immediate that names DM or code outside them, a data word that names a lifted pc outside the
declared `tables`, a word of a `"to": "data"` table that names no lifted data, or a directory word of an `external` outside its range. It lists the indirect jumps for review. `--write` replaces the manifest's `abs24`, `abs32` and `rel24` lists.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from dataclasses import dataclass, field
from pathlib import Path

from tools.dsplift import lift as lf
from tools.dsplift import manifest as mf
from tools.dsplift import source

ABS_FORMS = ("25a_direct", "8a_abs")  # 24-bit absolute targets (calls and jumps)
# DM byte windows and code windows a 32-bit immediate could name (L1 and L2): outside the lift it is an external reference
DM_WINDOWS = ((0x240000, 0x2C0000), (0x20000000, 0x20100000))
PM_WINDOWS = ((0x1C0000, 0x200000), (0xB80000, 0xC00000))
# Instructions at a function boundary may have a decoded target even
# when the control flow database omitted the corresponding edge.
DIRECT_TARGET = re.compile(r"\btarget=(0x[0-9a-f]+)")
DO_END = re.compile(r"^DO (0x[0-9a-f]+) ")


@dataclass
class Scan:
    abs24: list[int] = field(default_factory=list)
    abs32: list[int] = field(default_factory=list)
    rel24: list[int] = field(default_factory=list)
    indirect: list[int] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


def _in(v: int, windows) -> bool:
    return any(a <= v < b for a, b in windows)


def scan(m: mf.Manifest, rows, literals, edges, data_words) -> Scan:
    """`rows`: (sw, width, form, mnemonic, raw bytes) of the aligned instructions in the text ranges; `literals`: (sw, value);
    `edges`: (from_sw, to_sw | None, kind); `data_words`: (DM byte address, value) of every word of the data ranges."""
    out = Scan()
    insn = {sw: (width, form, mnem, raw) for sw, width, form, mnem, raw in rows}
    for sw, (_width, form, mnem, raw) in sorted(insn.items()):
        if form in ABS_FORMS:
            v = lf.field24(raw)
            if m.text_span(v) is None:
                out.problems.append(
                    f"{sw:#x} {mnem}: absolute target {v:#x} is outside the lift"
                )
            out.abs24.append(sw)
        target = DIRECT_TARGET.search(mnem or "")
        if target and not any(span.holds(int(target.group(1), 16)) for span in m.text):
            out.problems.append(f"{sw:#x} {mnem}: decoded branch leaves the lift")
        d = DO_END.match(mnem or "")
        if d and m.text_span(int(d.group(1), 16)) is not m.text_span(sw):
            out.problems.append(f"{sw:#x} {mnem}: loop end leaves its range")
    for frm, to, kind in edges:
        if kind in ("return", "fallthrough"):
            continue
        if to is None:
            out.indirect.append(frm)
        elif insn.get(frm, (0, ""))[1] not in ABS_FORMS and m.text_span(
            to
        ) is not m.text_span(frm):
            width, form, mnem, raw = insn.get(frm, (0, "?", "?", b""))
            if m.text_span(to) is None:
                out.problems.append(
                    f"{frm:#x}: pc-relative {kind} to {to:#x} is outside the lift"
                )
            elif width != 6 or lf.field24(raw) != (to - frm) & 0xFFFFFF:
                out.problems.append(
                    f"{frm:#x} {form}: pc-relative {kind} to {to:#x} is not a 24-bit field the lift can move"
                )
            else:
                out.rel24.append(
                    frm
                )  # another range: the lift rewrites the offset for its layout
    for sw, value in literals:
        named = m.text_span(value) or m.data_span(value)
        if named is None:
            if (
                _in(value, DM_WINDOWS)
                or _in(value, PM_WINDOWS)
                or (m.sharcdb == "dn2-1.12" and 0x804ABE88 <= value < 0x804ACE88)
            ):
                out.problems.append(
                    f"{sw:#x}: immediate {value:#x} names memory outside the lift"
                )
            continue
        width, form, mnem, raw = insn[sw]
        if width != 6 or lf.field32(raw) != value:
            out.problems.append(
                f"{sw:#x} {form}: immediate {value:#x} is not the 32-bit field of a 48-bit instruction"
            )
            continue
        out.abs32.append(sw)
    in_table = {at + 4 * k for at, n in m.tables for k in range(n)}
    in_data_table = {at + 4 * k for at, n in m.data_tables for k in range(n)}
    pointers = {a: e for e in m.external for a in e.pointers()}
    for a, v in data_words:
        if a in pointers:
            e = pointers[a]
            if not e.start <= v < e.end:
                out.problems.append(
                    f"data word {a:#x} = {v:#x}: a directory word of {e.name} outside {e.start:#x}..{e.end:#x}"
                )
        elif a in in_data_table:
            if m.data_span(v) is None:
                out.problems.append(
                    f"data word {a:#x} = {v:#x}: not a lifted data address"
                )
        elif (m.text_span(v) is not None) != (a in in_table):
            out.problems.append(
                f"data word {a:#x} = {v:#x}: "
                + (
                    "a lifted pc outside the tables"
                    if a not in in_table
                    else "not a lifted pc"
                )
            )
    out.abs32.sort()
    out.rel24.sort()
    out.indirect.sort()
    return out


def from_sharcdb(m: mf.Manifest, db: Path, rd: source.Reader) -> Scan:
    con = sqlite3.connect(db)
    ranges = " OR ".join(f"(sw >= {s.start} AND sw < {s.end})" for s in m.text)
    rows = [
        (sw, w, form, mnem, bytes.fromhex(raw.rjust(2 * w, "0")))
        for sw, w, form, mnem, raw in con.execute(
            f"SELECT sw, width, form, mnemonic, raw FROM insn WHERE image = ? AND aligned = 1 AND ({ranges})",
            (m.sharcdb,),
        )
    ]
    # sharcdb keeps raw as 16-bit words, most significant first; the boot stream has each parcel little endian
    rows = [
        (sw, w, f, mn, b"".join(r[i : i + 2][::-1] for i in range(0, len(r), 2)))
        for sw, w, f, mn, r in rows
    ]
    literals = list(
        con.execute(
            f"SELECT sw, value & 0xffffffff FROM literals WHERE image = ? AND ({ranges})",
            (m.sharcdb,),
        )
    )
    edges = list(
        con.execute(
            f"SELECT from_sw, to_sw, kind FROM edges WHERE image = ? AND ({ranges.replace('sw', 'from_sw')})",
            (m.sharcdb,),
        )
    )
    words = []
    for s in m.data:
        b = rd.dm(s.start, s.end - s.start)
        words += [
            (s.start + i, int.from_bytes(b[i : i + 4], "little"))
            for i in range(0, len(b) - 3, 4)
        ]
    return scan(m, rows, literals, edges, words)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("manifest")
    ap.add_argument("--syx", type=Path)
    ap.add_argument(
        "--write", action="store_true", help="replace abs24 and abs32 in the manifest"
    )
    a = ap.parse_args(argv)
    path = mf.path_of(a.manifest) if not Path(a.manifest).suffix else Path(a.manifest)
    m = mf.load(path)
    db = lf.ROOT / "out/sharcdb" / f"{m.sharcdb}.sqlite"
    s = from_sharcdb(m, db, source.open_image(m, a.syx))
    print(
        f"{m.name}: abs24 {len(s.abs24)}, abs32 {len(s.abs32)}, rel24 {len(s.rel24)}, table words {sum(n for _, n in m.tables)}"
    )
    print("indirect jumps: " + " ".join(f"{x:#x}" for x in s.indirect))
    for p in s.problems:
        print(f"problem: {p}")
    if s.problems:
        return 1
    if a.write:
        doc = json.loads(path.read_text())
        doc["abs24"] = [f"{x:#x}" for x in s.abs24]
        doc["abs32"] = [f"{x:#x}" for x in s.abs32]
        doc["rel24"] = [f"{x:#x}" for x in s.rel24]
        path.write_text(json.dumps(doc, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
