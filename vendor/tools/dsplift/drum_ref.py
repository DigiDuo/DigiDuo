"""The DN2 FM DRUM voice in place: the reference of the FM DRUM machine module's rig test (its tests/voice.rig.test.ts, finding 178).

    uv run python -m tools.dsplift.drum_ref IN.json OUT.json

Runs the Digitone II 1.12 image's own functions on the Python SHARC core (tools/patchkit/pk_sharc.py `CallSession`), at their DN2
addresses, in the order the DN2 runs them for a voice slot of type FM DRUM in a block (findings 166, 177, 178):

- the unpack: the FM DRUM fragment `0x1c3381..0x1c34ee` of the block entry `0x1c2712`, on a frame that holds the case's 30 slot
  halfwords as voice 0's (frame halfword 0x6d + k = slot 25 + k, type halfword 0x4a = 2). The block entry runs once to the fragment's
  first instruction; every later unpack restarts the fragment with the registers of that moment and stops where it jumps back
  (`0x1c2ad3`), so a full-range sweep costs about 135 instructions a set;
- the voice record (0x2e8 bytes) as the DN2 boot leaves it for voice slot v: init `0x1c7069` (R8 = a p[] that is all zero, as the
  image loads it: the init writes its defaults there, the p[] of a voice whose parameters were never sent), with the noise seeds the
  boot loop `0x1c8e67` gives slot v (`seeds`);
- per block: the note into record word 0xb6 (8.8), setup `0x1c731a`, trigger `0x1c71c5` on a trigger block, engine `0x1c778b`
  (32 samples, the count as the caller's stack word), the transients read from the image's own PCM in DDR;
- the output gain: each sample x 0.47974 (`tools.dsplift.voice_ref.gain`: the DN2's x 1.5849 less 10.38 dB), where the voice leaves the machine for its chain.

IN: {"voices": {"NAME": {"track": v, "blocks": [BLOCK, ...]}}, "unpack": {"mul": [30], "add": [30], "count": n}}, both optional.
BLOCK = {"params": [30 halfwords] or null (the init's default p[]), "note": record word 0xb6, "trig": bool}.
OUT: {"voices": {"NAME": [[32 output words], ...]}, "unpack": [[32 p[] words], ...] for set i = ((i * mul[k] + add[k]) & 0xffff)_k,
"seeds": [[s0, s1] x 16], "instructions": {"NAME": [per block]}}. Exit 2 when the image is absent (the test skips).
"""

from __future__ import annotations

import dataclasses
import json
import sys
from pathlib import Path
from typing import cast

from tools.dsplift import manifest as mf
from tools.dsplift import source
from tools.dsplift import voice_ref as vr

REC, P = 0x246760, 0x2555C4  # voice 0's record and p[] on the DN2
REC_WORDS, P_WORDS = 0x2E8 // 4, 32
OUT = 0x20090400
SCRATCH = 0x20092000  # the seed routine's 3-word struct
FRAG, BACK = (
    0x1C3381,
    0x1C2AD3,
)  # the FM DRUM unpack fragment and where it jumps back into the block entry
FUNCS = {
    "unpack": 0x1C2712,
    "frag": FRAG,
    "init": 0x1C7069,
    "setup": 0x1C731A,
    "trigger": 0x1C71C5,
    "engine": 0x1C778B,
    "seed": 0x1C4BB6,
}
W_NOTE, W_SEED = 0xB6, 0x9B
SLOTS = 30  # slots 25..54


class Core:
    def __init__(self, reader: source.Reader) -> None:
        from tools.patchkit.pk_sharc import CallSession, Linked

        stub = Linked(
            base_sw=vr.RET,
            code_selache=b"",
            code_boot=bytes(8),
            symbols={f"_{k}": v for k, v in FUNCS.items()},
        )
        self.s = CallSession([stub], vr.RET, base_memory=reader.memory)

    def poke(self, byte: int, word: int) -> None:
        self.s.poke(byte // 4, word & 0xFFFFFFFF)

    def peek(self, byte: int) -> int:
        v = self.s.peek(byte // 4)
        assert v is not None, f"{byte:#x} is unknown"
        return v

    def half(self, byte: int, value: int) -> None:
        w = self.s.peek(byte // 4) or 0
        v = value & 0xFFFF
        self.poke(
            byte & ~3, (w & 0xFFFF) | v << 16 if byte % 4 else (w & 0xFFFF0000) | v
        )

    def call(self, name: str, regs: dict[str, int], stop: str = "breakpoint") -> int:
        self.poke(vr.STACK - 4, vr.RET - 1)
        self.poke(vr.STACK, 0x20000FF0)
        self.poke(
            vr.STACK + 4, 32
        )  # the engine's sample count: the caller's word above the frame
        r = self.s.call(
            f"_{name}",
            {**vr.CONTEXT, **regs, "I6": vr.STACK, "I7": vr.STACK - 8},
            max_steps=3_000_000,
        )
        halt = cast(dict, r["halt"])
        if halt["reason"] != stop:
            raise RuntimeError(f"{name}: {halt}")
        return cast(int, r["instructions"])


class Unpack:
    """p[0..31] of the DN2 unpack for 30 slot halfwords (the words it does not write keep 0xdeadbeef: p[3])."""

    def __init__(self, reader: source.Reader) -> None:
        c = self.c = Core(reader)
        for k in range(10):
            c.poke(vr.ARGS + 4 * k, 0)
        c.half(vr.FRAME + 2 * 0x4A, 2)  # voice 0 plays FM DRUM
        c.s.runner.breakpoints = frozenset({vr.RET, FRAG})
        c.call("unpack", {"R4": 0x268438, "R8": vr.ARGS, "R12": 0x20091000})
        if c.s.runner.state.pc_sw != FRAG:
            raise RuntimeError("the block entry did not reach the FM DRUM unpack")
        self.at = c.s.runner.state
        c.s.runner.breakpoints = frozenset({vr.RET, BACK})

    def __call__(self, hw: list[int]) -> list[int]:
        c = self.c
        for k in range(SLOTS):
            c.half(vr.FRAME + 2 * (0x6D + k), hw[k])
        for k in range(P_WORDS):
            c.poke(P + 4 * k, 0xDEADBEEF)
        # the registers of the fragment's entry, the memory as it is now
        c.s.runner.state = dataclasses.replace(
            self.at, overlay=c.s.runner.state.overlay
        )
        r = c.s.call("_frag", {}, max_steps=10_000)
        halt = cast(dict, r["halt"])
        if halt["reason"] != "breakpoint" or c.s.runner.state.pc_sw != BACK:
            raise RuntimeError(f"unpack fragment: {halt}")
        return [c.peek(P + 4 * k) for k in range(P_WORDS)]


def seeds(reader: source.Reader) -> list[tuple[int, int]]:
    """The noise seeds the DN2 boot loop `0x1c8e67` gives the FM DRUM record of each voice slot: per slot it inits WAVETONE (`0x1c6909`
    -> `0x1c4bb6`, two draws of the global LCG), FM DRUM (two) and SWARMER (`0x1c8246` -> `0x1c4bb6`, two), so slot v gets draws
    6v + 2 and 6v + 3 (finding 177 section 3, checked against an in-place run of the loop: finding 178)."""
    c = Core(reader)
    out = []

    def seed() -> tuple[int, int]:
        for k in range(4):
            c.poke(SCRATCH + 4 * k, 0)
        c.call("seed", {"R4": SCRATCH})
        return c.peek(SCRATCH), c.peek(SCRATCH + 4)

    for _ in range(16):
        seed()
        out.append(seed())
        seed()
    return out


def voice(
    reader: source.Reader, unpack: Unpack, seed: tuple[int, int], blocks: list[dict]
) -> tuple[list[list[int]], list[int]]:
    c = Core(reader)
    for k in range(REC_WORDS):
        c.poke(REC + 4 * k, 0)
    for k in range(P_WORDS):
        c.poke(P + 4 * k, 0)
    c.call("init", {"R4": REC, "R8": P})
    default = [c.peek(P + 4 * k) for k in range(P_WORDS)]
    c.poke(REC + 4 * W_SEED, seed[0])
    c.poke(REC + 4 * (W_SEED + 1), seed[1])
    out, cost = [], []
    for b in blocks:
        p = unpack(b["params"]) if b.get("params") is not None else default
        for k, w in enumerate(p):
            c.poke(P + 4 * k, w)
        c.poke(REC + 4 * W_NOTE, b["note"])
        n = c.call("setup", {"R4": REC, "R8": P})
        if b.get("trig"):
            n += c.call("trigger", {"R4": REC, "R8": P})
        n += c.call("engine", {"R4": REC, "R8": P, "R12": OUT})
        out.append([vr.gain(c.peek(OUT + 4 * k)) for k in range(32)])
        cost.append(n)
    return out, cost


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print(__doc__, file=sys.stderr)
        return 1
    m = mf.load("fm-drum")
    try:
        reader = source.open_image(m)
    except source.ImageMissing as e:
        print(f"skip: {e}", file=sys.stderr)
        return 2
    spec = json.loads(Path(args[0]).read_text())
    unpack = Unpack(reader)
    boot = seeds(reader)
    res: dict = {"voices": {}, "instructions": {}, "seeds": boot}
    for name, v in spec.get("voices", {}).items():
        res["voices"][name], res["instructions"][name] = voice(
            reader, unpack, boot[v["track"] & 15], v["blocks"]
        )
    if "unpack" in spec:
        u = spec["unpack"]
        res["unpack"] = [
            unpack([(i * u["mul"][k] + u["add"][k]) & 0xFFFF for k in range(SLOTS)])
            for i in range(u["count"])
        ]
    Path(args[1]).write_text(json.dumps(res, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
