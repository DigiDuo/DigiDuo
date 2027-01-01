"""A lift manifest: which ranges of a stock DSP image a module carries and where their absolute addresses sit.

The manifest is committed and holds addresses only, never image bytes (docs/findings/173-dn2-fm-lift-mechanism.md). Text ranges are
short-word pcs, data ranges DM byte addresses, both `[start, end)`. `abs24` lists the 48-bit instructions whose 24-bit address field
names a lifted pc (calls, absolute jumps); `abs32` those whose 32-bit immediate names a lifted pc or data byte (return addresses pushed
as immediates, table pointers); `rel24` the pc-relative calls and jumps from one text range into another (the lift rewrites their
offset for its own layout: no relocation is left for the loader); `tables` the runs of 32-bit data words that hold lifted addresses:
`"to": "text"` (the default) lifted pcs (jump tables), `"to": "data"` lifted DM byte addresses (pointer tables). `external` declares bulk
read-only data outside the DSP area's lift (finding 177 section 5): its bytes `[start, end)` (DM byte addresses, L1, L2 or DDR) and a
directory of `entries` 32-bit pointers into it, `stride` bytes apart, inside a lifted data range. `place` says where the bytes go:
`"file"` (default) a separate output beside the object, the directory words rewritten to byte offsets from `start` (the module adds the
base at load); `"section"` a section of its own in the object (`lift.<name>`), the directory words data32 relocations against it.
`tools.dsplift.scan` writes `abs24`, `abs32` and `rel24` from the image's sharcdb; `tables` and `external` are declared by hand and
checked by the scan.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

MANIFESTS = Path(__file__).parent / "manifests"


class ManifestError(ValueError):
    pass


@dataclass(frozen=True)
class Span:
    name: str
    start: int
    end: int
    pool_base: bool = False

    def holds(self, v: int, *, end_ok: bool = False) -> bool:
        return self.start <= v < self.end or (end_ok and v == self.end)


@dataclass(frozen=True)
class External:
    name: str
    start: int
    end: int
    directory: int  # DM byte address of the first pointer
    entries: int
    stride: int
    place: str = "file"  # "file" or "section"
    pcm16_rate: int = 0  # the bytes are mono s16 at this rate: the lift also writes them as a WAV file

    def pointers(self) -> list[int]:
        return [self.directory + self.stride * k for k in range(self.entries)]


@dataclass(frozen=True)
class Manifest:
    name: str
    image_file: str
    image_sha256: str
    sharcdb: str
    text: tuple[Span, ...]
    data: tuple[Span, ...]
    entries: dict[str, int]
    tables: tuple[tuple[int, int], ...]  # (DM byte address, words) of pc tables
    abs24: tuple[int, ...]
    abs32: tuple[int, ...]
    rel24: tuple[int, ...] = ()
    data_tables: tuple[
        tuple[int, int], ...
    ] = ()  # (DM byte address, words) of tables of lifted data addresses
    external: tuple[External, ...] = ()

    def span_of(self, v: int, spans: tuple[Span, ...]) -> Span | None:
        """The span that holds `v`; one past a span's end counts when no span starts there (an end pointer)."""
        return next((s for s in spans if s.holds(v)), None) or next(
            (s for s in spans if s.holds(v, end_ok=True)), None
        )

    def text_span(self, pc: int) -> Span | None:
        return self.span_of(pc, self.text)

    def data_span(self, a: int) -> Span | None:
        return self.span_of(a, self.data)


def _int(v: object, what: str) -> int:
    if isinstance(v, str):
        return int(v, 0)
    if isinstance(v, int) and not isinstance(v, bool):
        return v
    raise ManifestError(f"{what}: {v!r} is not an address")


def _spans(rows: list, what: str) -> tuple[Span, ...]:
    spans = tuple(
        Span(
            r["name"],
            _int(r["start"], what),
            _int(r["end"], what),
            r.get("pool_base", False),
        )
        for r in rows
    )
    for s in spans:
        if type(s.pool_base) is not bool or (
            s.pool_base and (what != "data" or s.end - s.start != 4 or s.start % 4)
        ):
            raise ManifestError(
                f"{what} {s.name}: pool base requires one aligned data word"
            )
        if s.end <= s.start:
            raise ManifestError(f"{what} {s.name}: empty range")
    ordered = sorted(spans, key=lambda s: s.start)
    for a, b in zip(ordered, ordered[1:], strict=False):
        if b.start < a.end:
            raise ManifestError(f"{what} {a.name} and {b.name} overlap")
    if len({s.name for s in spans}) != len(spans):
        raise ManifestError(f"{what}: duplicate names")
    return spans


def _tables(rows: list, to: str) -> tuple[tuple[int, int], ...]:
    for t in rows:
        if t.get("to", "text") not in ("text", "data"):
            raise ManifestError(f"table {t['at']}: `to` is text or data")
    return tuple(
        (_int(t["at"], "table"), int(t["words"]))
        for t in rows
        if t.get("to", "text") == to
    )


def _external(r: dict) -> External:
    e = External(
        name=r["name"],
        start=_int(r["start"], "external"),
        end=_int(r["end"], "external"),
        directory=_int(r["directory"], "external"),
        entries=int(r["entries"]),
        stride=int(r.get("stride", 4)),
        place=r.get("place", "file"),
        pcm16_rate=int(r.get("pcm16_rate", 0)),
    )
    if e.end <= e.start or e.entries < 1 or e.stride < 4 or e.stride % 4:
        raise ManifestError(f"external {e.name}: empty range or a bad directory shape")
    if e.place not in ("file", "section"):
        raise ManifestError(f"external {e.name}: place is file or section")
    return e


def parse(doc: dict) -> Manifest:
    img = doc["image"]
    m = Manifest(
        name=doc["name"],
        image_file=img["file"],
        image_sha256=img["sha256"].lower(),
        sharcdb=img.get("sharcdb", ""),
        text=_spans(doc["text"], "text"),
        data=_spans(doc.get("data", []), "data"),
        entries={k: _int(v, k) for k, v in doc.get("entries", {}).items()},
        tables=_tables(doc.get("tables", []), "text"),
        data_tables=_tables(doc.get("tables", []), "data"),
        external=tuple(_external(r) for r in doc.get("external", [])),
        abs24=tuple(_int(v, "abs24") for v in doc.get("abs24", [])),
        abs32=tuple(_int(v, "abs32") for v in doc.get("abs32", [])),
        rel24=tuple(_int(v, "rel24") for v in doc.get("rel24", [])),
    )
    for name, pc in m.entries.items():
        span = m.text_span(pc)
        if span is None or span.end == pc:
            raise ManifestError(f"entry {name} {pc:#x} is outside the text ranges")
    for at, words in (*m.tables, *m.data_tables):
        span = m.data_span(at)
        if span is None or at % 4 or at + 4 * words > span.end:
            raise ManifestError(
                f"table {at:#x}: not inside one data range or not word aligned"
            )
    for e in m.external:
        span = m.data_span(e.directory)
        last = e.pointers()[-1]
        if span is None or e.directory % 4 or last + 4 > span.end:
            raise ManifestError(
                f"external {e.name}: the directory is not inside one data range or not word aligned"
            )
        if m.data_span(e.start) is not None or m.data_span(e.end - 1) is not None:
            raise ManifestError(f"external {e.name}: overlaps a lifted data range")
    if len({e.name for e in m.external}) != len(m.external):
        raise ManifestError("external: duplicate names")
    for site in (*m.abs24, *m.abs32, *m.rel24):
        span = m.text_span(site)
        if span is None or site + 3 > span.end:
            raise ManifestError(
                f"site {site:#x} is not a 48-bit instruction inside the text ranges"
            )
    sites = (*m.abs24, *m.abs32, *m.rel24)
    if len(set(sites)) != len(sites):
        raise ManifestError("a site is listed twice")
    return m


def path_of(name: str) -> Path:
    return MANIFESTS / f"{name}.json"


def load(name_or_path: str | Path) -> Manifest:
    p = Path(name_or_path)
    if not p.suffix:
        p = path_of(str(name_or_path))
    return parse(json.loads(p.read_text()))
