"""The DN2 FM TONE voice in place: the reference of the FM TONE machine module's rig test (its tests/voice.rig.test.ts, finding 176).

    uv run python -m tools.dsplift.voice_ref IN.json OUT.json

Runs the Digitone II 1.12 image's own functions on the Python SHARC core (tools/patchkit/pk_sharc.py `CallSession`), at their DN2
addresses, one session per voice, in the order the DN2 runs them for a voice in a block (findings 168, 176):

- the unpack: the DN2's block entry `0x1c2712` on a frame that holds the case's 41 slot halfwords as voice 0's (frame halfword 0x6d + k)
  gives struct words 0..38, which go into the voice's struct (the block entry also writes the voice's other words 109..140 of the same
  block, the filter and amp values, which setup and engine do not read: finding 176);
- the note into record word 0x8a; at a trigger record bytes +0x224 = 0, +0x225 = 1 (what the DN2 setter `0x1c4e3c` leaves on the device);
  at a release record byte +0x226 = 1;
- setup `0x1c4f04` (R12 = BPM); the MIX reset `0x1c4e5c` in a trigger block (finding 181 section 4); engine `0x1c54c7` (64 samples), the decimator `0xb82728` (32 samples, its 18-word state);
- the output gain: each sample x 0.47974 (0x3ef59fe5), in float32 as the SHARC rounds it (to nearest, denormal results 0): the DN2 voice gain x 1.5849
  (0x3fcade01, `0x1c949b`) less the 10.38 dB by which the DT2 chain is louder (finding 185 section 3; the modules' constant, finding 190).

IN: {"voices": {"NAME": [BLOCK, ...]}, "mix_reset": true (false leaves the reset out)}, BLOCK = {"params": [41 halfwords] or null (the voice keeps the voice init's struct), "bpm": float,
"note": record word 0x8a, "trig": bool, "release": bool}. OUT: {"NAME": [[32 output words], ...]}, plus "instructions": the in-place
instructions per block (setup + engine + decimator) of every voice. Exit 2 when the image is absent (the test skips).
"""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path
from typing import cast

import numpy as np

from tools.dsplift import manifest as mf
from tools.dsplift import source

RET = 0xB9F100
STACK = 0x2009C000
FRAME = 0x25C48C  # the DSP's frame copy (byte address)
ARGS = 0x20090000
EOUT = 0x20090400  # the engine's 64 samples
DOUT = 0x20090600  # the decimator's 32
DSTATE = 0x20090700  # the decimator's 18 words
REC, STRUCT = 0x2412A0, 0x2554B8  # voice 0 of the DN2 engine
GAIN = 0x3EF59FE5  # the DN2's 0x3FCADE01 (x 1.5849) less 10.38 dB: the modules' output gain (finding 190)
CONTEXT = {"M5": 0, "M6": 1, "M7": 0xFFFFFFFF, "M13": 0, "M14": 1, "M15": 0xFFFFFFFF}
FUNCS = {
    "unpack": 0x1C2712,
    "voice_init": 0x1C4E78,
    "trig_set": 0x1C4E3C,
    "setup": 0x1C4F04,
    "mix_reset": 0x1C4E5C,
    "engine": 0x1C54C7,
    "decim": 0xB82728,
}


def f2u(x: float) -> int:
    return struct.unpack("<I", struct.pack("<f", x))[0]


def gain(word: int) -> int:
    """word x GAIN as the SHARC multiplies (round to nearest even; a denormal result is a signed 0)."""
    x = np.frombuffer(struct.pack("<I", word), dtype=np.float32)[0]
    g = np.frombuffer(struct.pack("<I", GAIN), dtype=np.float32)[0]
    y = np.float32(x * g)
    if y != 0 and abs(y) < np.float32(2.0**-126):
        y = np.float32(-0.0) if y < 0 else np.float32(0.0)
    return int(np.frombuffer(y.tobytes(), dtype=np.uint32)[0])


class Session:
    """The DN2 image in place on the Python SHARC core."""

    def __init__(self, reader: source.Reader) -> None:
        from tools.patchkit.pk_sharc import CallSession, Linked

        stub = Linked(
            base_sw=RET,
            code_selache=b"",
            code_boot=bytes(8),
            symbols={f"_{k}": v for k, v in FUNCS.items()},
        )
        self.s = CallSession([stub], RET, base_memory=reader.memory)

    def poke(self, byte: int, word: int) -> None:
        self.s.poke(byte // 4, word)

    def peek(self, byte: int) -> int:
        v = self.s.peek(byte // 4)
        assert v is not None, f"{byte:#x} is unknown"
        return v

    def call(self, name: str, regs: dict[str, int], fork_ok: bool = False) -> int:
        self.poke(STACK - 4, RET - 1)
        self.poke(STACK, 0x20000FF0)
        r = self.s.call(
            f"_{name}",
            {**CONTEXT, **regs, "I6": STACK, "I7": STACK - 8},
            max_steps=3_000_000,
        )
        halt = cast(dict, r["halt"])
        if halt["reason"] != "breakpoint" and not fork_ok:
            raise RuntimeError(f"{name}: {halt}")
        return cast(int, r["instructions"])


class Unpack:
    """Struct words 0..38 of the DN2 unpack for 41 slot halfwords (the block entry runs on until it reads an unset trigger word: the
    struct is written by then)."""

    def __init__(self, reader: source.Reader) -> None:
        self.ses = Session(reader)
        self.cache: dict[tuple[int, ...], list[int]] = {}

    def __call__(self, hw: list[int]) -> list[int]:
        key = tuple(h & 0xFFFF for h in hw)
        if key not in self.cache:
            s = self.ses
            for k in range(10):
                s.poke(ARGS + 4 * k, 0)
            for k in range(39):
                s.poke(STRUCT + 4 * k, 0xDEADBEEF)
            for k, v in enumerate(key):
                a = FRAME + 2 * (0x6D + k)
                w = s.s.peek(a // 4) or 0
                w = (w & 0xFFFF) | v << 16 if a % 4 else (w & 0xFFFF0000) | v
                s.poke(a & ~3, w)
            s.call(
                "unpack",
                {"R4": 0x268438, "R8": ARGS, "R12": 0x20091000},
                fork_ok=True,
            )
            self.cache[key] = [s.peek(STRUCT + 4 * k) for k in range(39)]
        return self.cache[key]


def voice(
    reader: source.Reader, unpack: Unpack, blocks: list[dict], mix_reset: bool = True
) -> tuple[list[list[int]], list[int], list[list[int]]]:
    s = Session(reader)
    for a, n in ((REC, 0x240), (STRUCT, 0x234), (DSTATE, 72)):
        for k in range(n // 4):
            s.poke(a + 4 * k, 0)  # the DN2 image loads these as zeros
    s.call("voice_init", {"R4": REC, "R8": STRUCT})
    out, cost, phases = [], [], []
    for b in blocks:
        if b.get("params") is not None:
            for k, w in enumerate(unpack(b["params"])):
                s.poke(STRUCT + 4 * k, w)
        s.poke(REC + 4 * 0x8A, b["note"])
        if b.get("trig"):
            # the trigger as the DN2 leaves it (record byte +0x224 = 0, +0x225 = 1; finding 185 section 4.1): `trig_set` run here in
            # place puts its 1 at +0x226 (the release byte), the DN2 device's envelope starts as from +0x225
            s.poke(REC + 4 * 0x89, (s.peek(REC + 4 * 0x89) & 0xFFFF0000) | 0x100)
        if b.get("release"):
            s.poke(REC + 4 * 0x89, s.peek(REC + 4 * 0x89) | 0x10000)
        bpm = f2u(b.get("bpm") or 120.0)
        n = s.call("setup", {"R4": REC, "R8": STRUCT, "R12": bpm})
        # the MIX reset, once per note, in its first block (finding 181 section 4)
        if mix_reset and b.get("trig"):
            n += s.call("mix_reset", {"R4": REC, "R8": STRUCT})
        n += s.call("engine", {"R4": REC, "R8": STRUCT, "R12": EOUT})
        n += s.call("decim", {"R4": DSTATE, "R8": EOUT, "R12": DOUT})
        out.append([gain(s.peek(DOUT + 4 * k)) for k in range(32)])
        cost.append(n)
        # the four operators' u24 phases after the block (record words 3 + 0x21 k + 2, finding 168 section 3)
        phases.append([s.peek(REC + 4 * (5 + 0x21 * k)) for k in range(4)])
    return out, cost, phases


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print(__doc__, file=sys.stderr)
        return 1
    m = mf.load("fm-tone")
    try:
        reader = source.open_image(m)
    except source.ImageMissing as e:
        print(f"skip: {e}", file=sys.stderr)
        return 2
    spec = json.loads(Path(args[0]).read_text())
    unpack = Unpack(reader)
    res: dict = {"instructions": {}, "phases": {}}
    for name, blocks in spec["voices"].items():
        res[name], res["instructions"][name], res["phases"][name] = voice(
            reader, unpack, blocks, spec.get("mix_reset", True)
        )
    Path(args[1]).write_text(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
