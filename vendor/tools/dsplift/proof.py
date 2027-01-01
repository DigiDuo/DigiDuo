"""Rig proof of a lift: the lifted FM TONE object, relocated into L2 by patchkit's packer and reference loader, runs on the SHARC-only rig
(generated native core) and gives the same bits as the same functions run in place in the DN2 image on the Python SHARC core.

    uv run python -m tools.dsplift.proof [--cases 40] [--blocks 8] [--seed 1]

Needs the DN2 1.12 image, `dist/patchkit/patchkit` (`nx run patchkit:cli`) and `dist/bin/sharc-rig` (`nx run sharc-rig:build`). Two parts:

1. The shared routines alone: powf (F4, F8), the float divide (R4, R8), truncf (F4) and the unsigned divide (R4 / 19, the unpack's
   RTOB split) on random and edge arguments: R0, R1 and every register the call reads back.
2. The FM TONE voice: voice init (`0x1c4e78`), then per block the setup (`0x1c4f04`, R12 = BPM), the engine (`0x1c54c7`, R12 = out)
   and the 2x decimator (`0xb82728`, R4 = state, R8 = the engine's 64 samples, R12 = 32 out), with a trigger on block 0, on random parameter structs (every algorithm, HARM on both sides, envelopes, delays, phase reset). After every
   block: the engine's output, the voice record and the parameter struct; after every case the whole lifted data (tables, the operators'
   scratch buffers, powf's status words). Words that hold a lifted address are compared after mapping the relocated address back.

The record and struct sit at the DN2 addresses in both runs (they are arguments, not lifted data); the out buffer and the stack in L2.
Prints the number of compared words, the first mismatch if any, and the instructions per call of the relocated code.
"""

from __future__ import annotations

import argparse
import json
import random
import struct
import subprocess
import sys
from pathlib import Path

from tools.dsplift import lift as lf
from tools.dsplift import manifest as mf
from tools.dsplift import source

BASE = 0x200A0000  # L2 byte address of the placement (free L2 of the rig, as sharc-rig-kit's DATA_BASE)
L2_BYTE, L2_SW = 0x20000000, 0xB80000
RETURN_SW = 0xB9F100
STACK = 0x2009C000
OUT = 0x20090000
DECIM_OUT = 0x20090200  # the decimator's 32 output floats
DECIM_STATE = 0x20090300  # its 18-word state (the DN2 keeps one per voice)
REC, STRUCT = 0x2412A0, 0x2554B8  # voice 0 of the DN2 engine
CONTEXT = {"M5": 0, "M6": 1, "M7": 0xFFFFFFFF, "M13": 0, "M14": 1, "M15": 0xFFFFFFFF}
NAN = 0x7FC00000


def f2u(x: float) -> int:
    return struct.unpack("<I", struct.pack("<f", x))[0]


class Rig:
    """`sharc-rig --serve` on the relocated object."""

    def __init__(self, code: list[tuple[int, bytes]]) -> None:
        self.p = subprocess.Popen(
            [str(lf.ROOT / "dist/bin/sharc-rig"), "--serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        self._send(
            {
                "return_sw": RETURN_SW,
                "breaks": [],
                "code": [{"address": a, "hex": b.hex()} for a, b in code],
            }
        )
        self.ops: list[dict] = []
        self.seen: set[int] = set()  # relocated pcs executed

    def _send(self, req: dict) -> list[dict]:
        assert self.p.stdin and self.p.stdout
        self.p.stdin.write(json.dumps(req) + "\n")
        self.p.stdin.flush()
        ans = json.loads(self.p.stdout.readline())
        if "error" in ans:
            raise RuntimeError(f"sharc-rig: {ans['error']}")
        return ans.get("results", [])

    def poke(self, nw: int, word: int) -> None:
        self.ops.append({"poke": [[nw, word & 0xFFFFFFFF]]})

    def call(
        self, pc: int, regs: dict[str, int], reads: list[tuple[int, int]]
    ) -> tuple[dict, list[list[int | None]]]:
        self.ops.append(
            {
                "call": {
                    "pc": pc,
                    "regs": regs,
                    "max_steps": 2_000_000,
                    "reads": reads,
                    "read_regs": ["R0", "R1", "I6", "I7"],
                    "profile": True,
                }
            }
        )
        ops, self.ops = self.ops, []
        r = self._send({"ops": ops})[-1]
        self.seen.update(pc for pc, _ in r["profile"])
        return r, r["reads"]

    def close(self) -> None:
        assert self.p.stdin
        self.p.stdin.close()
        self.p.wait()


class InPlace:
    """The Python SHARC core on the DN2 image (CallSession, tools/patchkit/pk_sharc.py)."""

    def __init__(self, reader: source.Reader, entries: dict[str, int]) -> None:
        from tools.patchkit.pk_sharc import CallSession, Linked

        stub = Linked(
            base_sw=RETURN_SW,
            code_selache=b"",
            code_boot=bytes(8),
            symbols={f"_{k}": v for k, v in entries.items()},
        )
        self.s = CallSession([stub], RETURN_SW, base_memory=reader.memory)

    def poke(self, nw: int, word: int) -> None:
        self.s.poke(nw, word)

    def call(
        self, name: str, regs: dict[str, int], reads: list[tuple[int, int]]
    ) -> tuple[dict, list[list[int | None]]]:
        r = self.s.call(name, regs, max_steps=2_000_000)
        return r, [[self.s.peek(a + k) for k in range(n)] for a, n in reads]


class Proof:
    def __init__(self, m: mf.Manifest, reader: source.Reader, dko: Path) -> None:
        out = subprocess.run(
            [
                str(lf.ROOT / "dist/patchkit/patchkit"),
                "--root",
                str(lf.ROOT),
                "dko-dsp-image",
                str(dko),
                f"{BASE:x}",
            ],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        placed = json.loads(out)
        image, self.sym = bytes.fromhex(placed["image"]), placed["symbols"]
        text_len = json.loads(dko.read_text())["sections"][0]["size"]
        # the image at its L2 byte address (data), the text again at the loader alias of its pcs (how the rigs load code)
        pc0 = self.sym["lift.text"]
        self.rig = Rig([(BASE, image), (0x28000000 + 2 * pc0, image[:text_len])])
        self.py = InPlace(reader, m.entries)
        self.m = m
        # old -> new for every lifted address (text pcs and data bytes), to compare words that hold one
        self.text_new = {s.name: pc0 + (lf.layout(m)[0][s.name]) for s in m.text}
        self.data_new = {
            s.name: self.sym["lift.data"] + lf.layout(m)[1][s.name] for s in m.data
        }
        self.compared = 0
        self.samples = self.nonzero = (
            0  # decimated output words written, and of them not zero
        )
        self.cost: dict[str, list[int]] = {}

    def back(self, v: int | None) -> int | None:
        """A relocated address as the in-place run holds it."""
        if v is None:
            return None
        for s in self.m.data:
            n = self.data_new[s.name]
            if n <= v <= n + s.end - s.start:
                return s.start + v - n
        for s in self.m.text:
            n = self.text_new[s.name]
            if n <= v < n + s.end - s.start:
                return s.start + v - n
        return v

    def both_poke(self, nw: int, word: int) -> None:
        self.rig.poke(nw, word)
        self.py.poke(nw, word)

    def both_call(
        self,
        name: str,
        regs: dict[str, int],
        reads: list[tuple[int, int]],
        what: str,
        rig_reads=None,
    ) -> tuple:
        for side in (self.rig, self.py):
            side.poke(STACK // 4 - 1, RETURN_SW - 1)
            side.poke(STACK // 4, 0x20000FF0)
        regs = {
            **CONTEXT,
            **regs,
            "I6": STACK,
            "I7": STACK - 8,
        }  # as a linked call leaves them: old I6 and the return - 1 pushed
        a, ra = self.rig.call(self.sym[f"_{name}"], regs, rig_reads or reads)
        b, rb = self.py.call(f"_{name}", regs, reads)
        if a["halt"] != "breakpoint" or a["final_pc"] != RETURN_SW:
            raise AssertionError(
                f"{what}: relocated call ended {a['halt']} at {a['final_pc']:#x}"
            )
        if b["halt"]["reason"] != "breakpoint":
            raise AssertionError(f"{what}: in-place call ended {b['halt']}")
        self.cost.setdefault(name, []).append(a["instructions"])
        if a["instructions"] != b["instructions"]:
            raise AssertionError(
                f"{what}: {a['instructions']} instructions relocated, {b['instructions']} in place"
            )
        for i, (x, y) in enumerate(zip(ra, rb, strict=True)):
            for k, (u, v) in enumerate(zip(x, y, strict=True)):
                self.compared += 1
                if (
                    u != v and self.back(u) != v
                ):  # a 24-bit phase may equal a relocated pc: equal bits pass first
                    raise AssertionError(
                        f"{what}: read {i} word {k}: relocated {u!r:} in place {v!r}"
                    )
        for r in ("R0", "R1"):
            if a["regs"].get(r) != b["regs"].get(r) and self.back(
                a["regs"].get(r)
            ) != b["regs"].get(r):
                raise AssertionError(
                    f"{what}: {r} relocated {a['regs'].get(r)} in place {b['regs'].get(r)}"
                )
        self.compared += 1
        return a, b

    def routines(self, rng: random.Random, n: int) -> None:
        edge = [
            0.0,
            -0.0,
            1.0,
            -1.0,
            2.0,
            0.5,
            1e-30,
            1e30,
            float("inf"),
            -float("inf"),
            float("nan"),
            440.0,
            1 / 12,
        ]
        for k in range(n):
            x = edge[k] if k < len(edge) else rng.uniform(-40, 40)
            y = edge[-1 - k] if k < len(edge) else rng.uniform(-10, 10)
            self.both_call(
                "powf",
                {"R4": f2u(abs(x) if k % 3 else x), "R8": f2u(y)},
                [],
                f"powf({x}, {y})",
            )
            self.both_call("fdiv", {"R4": f2u(x), "R8": f2u(y)}, [], f"fdiv({x}, {y})")
            self.both_call("truncf", {"R4": f2u(x * 1e3)}, [], f"truncf({x})")
            n = k * 4099 % 0x10000 if k < 16 else rng.randrange(0x10000)
            self.both_call("udiv", {"R4": n, "R8": 19}, [], f"udiv({n}, 19)")

    def struct_words(self, rng: random.Random) -> list[int]:
        q = lambda: f2u(rng.randrange(128) / 128)  # noqa: E731
        w = [
            f2u(rng.randrange(8) / 7),
            rng.randrange(19),
            rng.randrange(36),
            rng.randrange(19),
            rng.randrange(19),
        ]
        w += [
            f2u(rng.choice([rng.randrange(128), 63, 30, 100]) / 128)
        ]  # HARM on both sides and at centre
        w += [q() for _ in range(6, 25)]
        w += [
            f2u(rng.choice([0.0, 256.0])),
            f2u(rng.choice([0.0, 256.0])),
            f2u(rng.randrange(5) / 4),
            q(),
        ]
        w += [f2u(rng.choice([0.0, 256.0])), f2u(rng.choice([0.0, 256.0]))]
        w += [q() for _ in range(31, 39)]
        return w

    def voice(self, rng: random.Random, case: int, blocks: int) -> None:
        rw, sw = (REC // 4, 0x240 // 4), (STRUCT // 4, 0x234 // 4)
        dw = (DECIM_STATE // 4, 18)
        for a, n in (
            rw,
            sw,
            dw,
        ):  # the DN2 image loads these as zeros; the rig has nothing there
            for k in range(n):
                self.both_poke(a + k, 0)
        self.both_call(
            "fmt_voice_init", {"R4": REC, "R8": STRUCT}, [rw, sw], f"case {case} init"
        )
        for i, word in enumerate(self.struct_words(rng)):
            self.both_poke(STRUCT // 4 + i, word)
        self.both_poke(
            REC // 4 + 0x8A, rng.randrange(24 * 256, 108 * 256) << 8
        )  # note 8.8 (the record keeps it << 8)
        bpm = f2u(rng.choice([120.0, 90.0, 174.5]))
        for b in range(blocks):
            if b == 0:
                self.both_poke(REC // 4 + 0x89, 0x100)  # trig byte +0x225
            if b == blocks - 2:
                self.both_poke(REC // 4 + 0x89, 0x10000)  # release byte +0x226
            for k in range(128):
                self.both_poke(OUT // 4 + k, NAN)
            self.both_call(
                "fmt_setup",
                {"R4": REC, "R8": STRUCT, "R12": bpm},
                [rw, sw],
                f"case {case} block {b} setup",
            )
            a, _ = self.both_call(
                "fmt_engine",
                {"R4": REC, "R8": STRUCT, "R12": OUT},
                [(OUT // 4, 128), rw, sw],
                f"case {case} block {b}",
            )
            for k in range(32):
                self.both_poke(DECIM_OUT // 4 + k, NAN)
            d, _ = self.both_call(
                "fmt_decim",
                {"R4": DECIM_STATE, "R8": OUT, "R12": DECIM_OUT},
                [(DECIM_OUT // 4, 32), dw],
                f"case {case} block {b} decimator",
            )
            self.samples += sum(1 for w in d["reads"][0] if w not in (None, NAN))
            self.nonzero += sum(
                1 for w in d["reads"][0] if w not in (None, NAN, 0, 0x80000000)
            )
        reads = [(s.start // 4, (s.end - s.start) // 4) for s in self.m.data]
        rig = [
            (self.data_new[s.name] // 4, (s.end - s.start) // 4) for s in self.m.data
        ]
        self.both_call(
            "fmt_trig_clear", {"R4": REC}, reads, f"case {case} data", rig_reads=rig
        )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--cases", type=int, default=40)
    ap.add_argument("--blocks", type=int, default=8)
    ap.add_argument("--routines", type=int, default=60)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args(argv)
    m = mf.load("fm-tone")
    reader = source.open_image(m)
    dko = lf.ROOT / "out/dsplift/fm-tone.dko.json"
    lf.write(lf.lift(m, reader), dko)
    p = Proof(m, reader, dko)
    rng = random.Random(a.seed)
    try:
        p.routines(rng, a.routines)
        print(f"routines: {a.routines} x powf, fdiv, truncf, udiv bit-exact")
        for c in range(a.cases):
            p.voice(rng, c, a.blocks)
        print(
            f"voice: {a.cases} cases x {a.blocks} blocks bit-exact; {p.compared} words compared"
        )
        print(f"decimated output words written {p.samples}, not zero {p.nonzero}")
    finally:
        p.rig.close()
    seen = {p.back(pc) for pc in p.rig.seen}
    sites = {
        **{f"_{k}": v for k, v in m.entries.items()},
        **{f"jump {pc:#x}": pc for pc in (0x1C50D9, 0x1C50F3, 0x1C51B9, 0x1C5286)},
    }
    print("reached: " + ", ".join(n for n, pc in sites.items() if pc in seen))
    print("not reached: " + ", ".join(n for n, pc in sites.items() if pc not in seen))
    for name, n in sorted(p.cost.items()):
        print(
            f"  {name}: {len(n)} calls, instructions min {min(n)} mean {sum(n) / len(n):.0f} max {max(n)}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
