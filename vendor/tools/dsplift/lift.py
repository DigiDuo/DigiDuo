"""Lift the ranges of a manifest out of a stock DSP image into a relocatable SHARC+ object (`.dko.json`, packages/dksharc/src/dko.rs).

    uv run python -m tools.dsplift.lift fm-tone [--syx FILE] [-o out/dsplift/fm-tone.dko.json] [--skip-missing]

The object has one text section (`lift.text`, the text ranges one after the other, layout inside each range kept, so pc-relative branches and
loop ends need nothing; a pc-relative branch into another range, `rel24`, gets the offset of the new layout) and one data section (`lift.data`, the data ranges, each at its original address modulo 64). Every absolute address
the manifest lists becomes a relocation against the section that now holds its target: `sharc.abs24` and `sharc.abs32` fields of 48-bit
instructions, and `sharc.data32` for table words in data (a 32-bit little-endian word: lifted pcs or lifted data addresses). Entries
become global text symbols `_<name>`, data ranges global data symbols `_<name>`. An `external` range (bulk read-only data, finding 178)
goes to `out/dsplift/<manifest>.<name>.bin` (and `.wav` for PCM16) with its directory words turned into offsets, or into a section
`lift.<name>` of its own; its directory is the global data symbol `_<name>_dir`. The output holds vendor bytes: it goes under out/ only and is never committed.

Exit status: 0 written (or skipped with `--skip-missing` when the image is absent), 1 a wrong image or a manifest that does not fit it,
2 the image is absent.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from tools.dsplift import manifest as mf
from tools.dsplift import source

TEXT, DATA = "lift.text", "lift.data"
DATA_PHASE = 64  # a data range keeps its address modulo this (the largest DSP section alignment, `GRANULE`)
ROOT = Path(__file__).resolve().parents[2]


class LiftError(ValueError):
    pass


def _le16(b: bytes, at: int) -> int:
    return b[at] | b[at + 1] << 8


def field24(insn: bytes) -> int:
    """The 24-bit address field of a 48-bit instruction in boot-stream order (as `dkmdsp` relocates it)."""
    return insn[2] << 16 | _le16(insn, 4)


def field32(insn: bytes) -> int:
    """The 32-bit immediate of a 48-bit instruction in boot-stream order."""
    return _le16(insn, 2) << 16 | _le16(insn, 4)


def layout(m: mf.Manifest) -> tuple[dict[str, int], dict[str, int]]:
    """Where each range starts in the object: text ranges in parcels of `lift.text`, data ranges in bytes of `lift.data`."""
    text_at, at = {}, 0
    for s in m.text:
        text_at[s.name], at = at, at + s.end - s.start
    data_at, at = {}, 0
    for s in m.data:
        at += (s.start - at) % DATA_PHASE
        data_at[s.name], at = at, at + s.end - s.start
    return text_at, data_at


def lift(m: mf.Manifest, rd: source.Reader) -> dict:
    """The `.dko.json` document of the manifest's ranges read through `rd`."""
    text_at, data_at = layout(m)
    text = bytearray(b"".join(rd.pm(s.start, s.end - s.start) for s in m.text))
    if len(text) % 4:
        text += b"\0\0"  # one unreached parcel: the DSP image is whole words
    data = bytearray()
    for s in m.data:
        data += bytes(data_at[s.name] - len(data))
        data += bytes(4) if s.pool_base else rd.dm(s.start, s.end - s.start)

    def text_off(pc: int) -> int | None:
        s = m.text_span(pc)
        return None if s is None else text_at[s.name] + pc - s.start

    def data_off(a: int) -> int | None:
        s = m.data_span(a)
        return None if s is None else data_at[s.name] + a - s.start

    relocs: list[tuple[str, int, str, str, int | None]] = []

    def site_off(site: int) -> int:
        off = text_off(site)
        assert off is not None  # parse() checked it
        return off

    def insn(site: int) -> bytes:
        off = site_off(site)
        return bytes(text[2 * off : 2 * off + 6])

    for site in m.abs24:
        v = field24(insn(site))
        t = text_off(v)
        if t is None:
            raise LiftError(
                f"abs24 at {site:#x}: target {v:#x} is outside the text ranges"
            )
        relocs.append((TEXT, site_off(site), "sharc.abs24", TEXT, t))
    for site in m.rel24:
        at, v = site_off(site), (site + field24(insn(site))) & 0xFFFFFF
        t = text_off(v)
        if t is None:
            raise LiftError(
                f"rel24 at {site:#x}: target {v:#x} is outside the text ranges"
            )
        d = (t - at) & 0xFFFFFF
        text[2 * at + 2] = d >> 16
        text[2 * at + 4 : 2 * at + 6] = (d & 0xFFFF).to_bytes(2, "little")
    for site in m.abs32:
        v = field32(insn(site))
        t, dd = text_off(v), data_off(v)
        # A pitch bank is initialized at DN2 boot, outside the code image.
        # Load the pool address through the adapter's word. Both instructions
        # are three parcels and use the same absolute-32 relocation field.
        span = m.data_span(v)
        if span is not None and span.pool_base:
            code = insn(site)
            if v != span.start or code[1] != 0x0F or code[0] not in (0, 1):
                raise LiftError(
                    f"pool base at {site:#x}: expected a literal move to R0 or R1"
                )
            text[2 * site_off(site) + 1] = 0x10  # Rn = DM(address)
        if t is None and dd is None:
            raise LiftError(
                f"abs32 at {site:#x}: {v:#x} is outside the text and data ranges"
            )
        relocs.append(
            (
                TEXT,
                site_off(site),
                "sharc.abs32",
                TEXT if t is not None else DATA,
                t if t is not None else dd,
            )
        )
    # tables may share words (the 28-word table at 0x2662d0 of FM TONE reads the first word of the next as its last): one relocation each
    for a in sorted({at + 4 * k for at, words in m.tables for k in range(words)}):
        off = data_off(a)
        assert off is not None
        v = int.from_bytes(data[off : off + 4], "little")
        tw = text_off(v)
        if tw is None:
            raise LiftError(f"table word at {a:#x}: {v:#x} is outside the text ranges")
        relocs.append((DATA, off, "sharc.data32", TEXT, tw))
    for a in sorted({at + 4 * k for at, words in m.data_tables for k in range(words)}):
        off = data_off(a)
        assert off is not None
        v = int.from_bytes(data[off : off + 4], "little")
        dw = data_off(v)
        if dw is None:
            raise LiftError(
                f"data table word at {a:#x}: {v:#x} is outside the data ranges"
            )
        relocs.append((DATA, off, "sharc.data32", DATA, dw))
    # external data: the directory words become offsets into it (place "file": the module adds the base) or relocations against its section
    ext_sections: list[dict] = []
    ext_symbols: list[dict] = []
    for e in m.external:
        for a in e.pointers():
            off = data_off(a)
            assert off is not None
            v = int.from_bytes(data[off : off + 4], "little")
            if not e.start <= v < e.end:
                raise LiftError(
                    f"external {e.name}: directory word at {a:#x} = {v:#x} is outside {e.start:#x}..{e.end:#x}"
                )
            if e.place == "file":
                data[off : off + 4] = (v - e.start).to_bytes(4, "little")
            else:
                relocs.append(
                    (DATA, off, "sharc.data32", f"lift.{e.name}", v - e.start)
                )
        doff = data_off(e.directory)
        ext_symbols.append(
            {"name": f"_{e.name}_dir", "section": DATA, "value": doff, "global": True}
        )
        if e.place == "section":
            blob = rd.dm(e.start, e.end - e.start)
            sec = f"lift.{e.name}"
            ext_sections.append(
                {
                    "name": sec,
                    "kind": "data",
                    "align": DATA_PHASE,
                    "size": len(blob),
                    "hex": blob.hex(),
                }
            )
            ext_symbols += [
                {"name": sec, "section": sec, "value": 0, "global": False},
                {"name": f"_{e.name}", "section": sec, "value": 0, "global": True},
            ]

    symbols = [
        {"name": TEXT, "section": TEXT, "value": 0, "global": False},
        *(
            {"name": f"_{n}", "section": TEXT, "value": text_off(pc), "global": True}
            for n, pc in m.entries.items()
        ),
    ]
    sections = [
        {"name": TEXT, "kind": "text", "align": 8, "size": len(text), "hex": text.hex()}
    ]
    if data:
        symbols.append({"name": DATA, "section": DATA, "value": 0, "global": False})
        symbols += [
            {
                "name": f"_{s.name}",
                "section": DATA,
                "value": data_at[s.name],
                "global": True,
            }
            for s in m.data
        ]
        sections.append(
            {
                "name": DATA,
                "kind": "data",
                "align": DATA_PHASE,
                "size": len(data),
                "hex": data.hex(),
            }
        )
    symbols += ext_symbols
    sections += ext_sections
    digest = hashlib.sha256(
        bytes(text)
        + bytes(data)
        + b"".join(bytes.fromhex(x["hex"]) for x in ext_sections)
        + repr(sorted(relocs)).encode()
    ).hexdigest()
    return {
        "format": 1,
        "arch": "sharc",
        "source_sha256": digest,
        "toolchain": {"dsplift": m.name, "image_sha256": m.image_sha256},
        "sections": sections,
        "symbols": symbols,
        "relocs": [
            {"section": s, "offset": o, "type": t, "symbol": sym, "addend": a}
            for s, o, t, sym, a in sorted(relocs)
        ],
    }


def external_files(m: mf.Manifest, rd: source.Reader) -> dict[str, bytes]:
    """The outputs of the externals placed in a file, by file suffix: `<name>.bin` the bytes, `<name>.wav` the same as a mono PCM16 WAV
    when the manifest gives `pcm16_rate` (the form a sample store takes)."""
    out: dict[str, bytes] = {}
    for e in m.external:
        if e.place != "file":
            continue
        blob = rd.dm(e.start, e.end - e.start)
        out[f"{e.name}.bin"] = blob
        if e.pcm16_rate:
            out[f"{e.name}.wav"] = wav16(blob, e.pcm16_rate)
    return out


def wav16(pcm: bytes, rate: int) -> bytes:
    """A RIFF WAVE file around little-endian mono s16 samples."""
    fmt = (
        (1).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + rate.to_bytes(4, "little")
    )
    fmt += (
        (2 * rate).to_bytes(4, "little")
        + (2).to_bytes(2, "little")
        + (16).to_bytes(2, "little")
    )
    body = (
        b"WAVE"
        + b"fmt "
        + len(fmt).to_bytes(4, "little")
        + fmt
        + b"data"
        + len(pcm).to_bytes(4, "little")
        + pcm
    )
    return b"RIFF" + len(body).to_bytes(4, "little") + body


def write(doc: dict, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, sort_keys=True, separators=(",", ":")) + "\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("manifest", help="a name in tools/dsplift/manifests or a path")
    ap.add_argument(
        "--syx",
        type=Path,
        help="the stock image (default: firmware/<manifest image file>)",
    )
    ap.add_argument(
        "-o", "--out", type=Path, help="default out/dsplift/<name>.dko.json"
    )
    ap.add_argument(
        "--skip-missing",
        action="store_true",
        help="exit 0 with a note when the image is absent",
    )
    a = ap.parse_args(argv)
    m = mf.load(a.manifest)
    out = a.out or ROOT / "out/dsplift" / f"{m.name}.dko.json"
    try:
        rd = source.open_image(m, a.syx)
        doc = lift(m, rd)
        files = external_files(m, rd)
    except source.ImageMissing as e:
        print(f"{'skip' if a.skip_missing else 'error'}: {e}", file=sys.stderr)
        return 0 if a.skip_missing else 2
    except (source.ImageMismatch, LiftError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    write(doc, out)
    for suffix, blob in files.items():
        # beside the object: out/dsplift/<manifest>.<external>.<bin|wav>
        (out.parent / f"{m.name}.{suffix}").write_bytes(blob)
        print(f"{out.parent / f'{m.name}.{suffix}'}: {len(blob)} bytes")
    kinds: dict[str, int] = {}
    for r in doc["relocs"]:
        kinds[r["type"]] = kinds.get(r["type"], 0) + 1
    sizes = ", ".join(f"{s['name']} {s['size']} bytes" for s in doc["sections"])
    print(f"{out}: {sizes}; relocations {dict(sorted(kinds.items()))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
