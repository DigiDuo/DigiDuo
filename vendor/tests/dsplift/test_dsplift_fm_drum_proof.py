"""FM DRUM lift proof (finding 177): the lifted, relocated FM DRUM voice on the SHARC-only rig against the DN2 1.12 image in place on
the Python SHARC core, bit for bit.

Skipped without the user's DN2 image, `dist/bin/sharc-rig` (`nx run sharc-rig:build`) or `dist/patchkit/patchkit`
(`nx run patchkit:cli`). The lift goes to the test's temporary directory, never into the tree.

Per case: optionally voice init (`0x1c7069`), `p[]` and the note written as the driver writes them, then per block setup
(`0x1c731a`), trigger (`0x1c71c5`) on the trigger blocks, engine (`0x1c778b`, 32 samples). After every call: the output block, the voice
record (0x2e8 bytes), `p[]` and the shared scratch (operator, noise and fold buffers); after every case the whole lifted data (tables,
wave bank, jump tables, transient directory, the LCG state). The 331,200 bytes of transient PCM are placed elsewhere on the rig and the
directory rewritten to point there (what a data-to-data relocation would do, finding 177 §5): words that hold a relocated address are
compared after mapping it back.
"""

from __future__ import annotations

import random
import struct
from pathlib import Path

import pytest

from tools.dsplift import lift as lf
from tools.dsplift import manifest as mf
from tools.dsplift import proof as pf
from tools.dsplift import source
from tools.sharc_dev.sharc_core.addressing import byte_to_normal_word

# voice 0's FM DRUM record and p[] on the DN2 (they are arguments, not lifted)
REC, P = 0x246760, 0x2555C4
REC_WORDS = 0x2E8 // 4
DIR, DIR_N = 0x266D08, 32  # transient directory {u32 address, u32 samples} x 32
PCM_OLD, PCM_BYTES = 0x8045B0C8, 331_200
PCM_NEW = 0x80600000  # where the rig holds the PCM: any address works once the directory is relocated
# the four 32-float operator and noise buffers, the fold buffer
SCRATCH = ((0x266AC0, 128), (0x2673A8, 32))
TABLE_PCS = (0x266CC4, 0x266CE0)  # setup and body dispatch, 7 words each
# transient stream A, B passes its length (reached only then)
STREAM_ENDS = {0x1C78DD, 0x1C7916}
# p[] divisors (finding 166 §8.1); 30 and 31 are float(raw) flags; 3 and 21 unused
DIV = {0: 32768, 1: 32512, 2: 32512, 4: 1536, 5: 32512, 6: 32512, 7: 32768, 8: 32768, 9: 32512, 10: 32512, 11: 32768, 12: 32512,
       13: 32512, 14: 32512, 15: 32768, 16: 32512, 17: 32512, 18: 32512, 19: 32512, 20: 32768, 22: 32512, 23: 31744, 24: 32512,
       25: 32512, 26: 32512, 27: 32512, 28: 32768, 29: 32512}  # fmt: skip
TOP = {4: 0x600, 23: 0x7C00}  # ALGO and TRAN; every other row ends at 0x7f00
CASES = 70  # ten per algorithm
LONG = 3  # cases that run a transient to its end (up to 230 blocks)


def f32(x: float) -> float:
    return struct.unpack("<f", struct.pack("<f", x))[0]


def _need() -> tuple[mf.Manifest, source.Reader]:
    m = mf.load("fm-drum")
    try:
        rd = source.open_image(m)
    except source.ImageMissing as e:
        pytest.skip(str(e))
    for tool in ("dist/bin/sharc-rig", "dist/patchkit/patchkit"):
        if not (lf.ROOT / tool).is_file():
            pytest.skip(f"{tool} is not built")
    return m, rd


class DrumProof(pf.Proof):
    def __init__(self, m: mf.Manifest, rd: source.Reader, dko: Path) -> None:
        super().__init__(m, rd, dko)
        pcm = rd.memory.read(PCM_OLD, PCM_BYTES)
        assert pcm is not None
        # the PCM at its new place (pokes are normal-word addresses)
        for k in range(0, PCM_BYTES, 4):
            self.rig.poke(
                byte_to_normal_word(PCM_NEW + k) or 0,
                int.from_bytes(pcm[k : k + 4], "little"),
            )
        # the lift leaves byte offsets into the PCM in the directory (place "file"): add the base, as the module does at load
        dir_new = self.sym["_transients_dir"]
        for k in range(DIR_N):
            old = int.from_bytes(rd.dm(DIR + 8 * k, 4), "little")
            self.rig.poke(dir_new // 4 + 2 * k, PCM_NEW + old - PCM_OLD)
        self.blocks_run = 0
        self.case_cost: list[int] = []

    def back(self, v: int | None) -> int | None:
        if v is not None and PCM_NEW <= v <= PCM_NEW + PCM_BYTES:
            return PCM_OLD + v - PCM_NEW
        return super().back(v)

    def mapped(self, rows: tuple[tuple[int, int], ...]) -> list[tuple[int, int]]:
        out = []
        for a, n in rows:
            s = self.m.data_span(a)
            assert s is not None
            out.append(((self.data_new[s.name] + a - s.start) // 4, n))
        return out

    def routines(self, rng: random.Random, n: int) -> None:
        """The shared maths FM DRUM lifts (FM TONE's proof adds routines this lift does not hold)."""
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
            float("nan"),
            440.0,
            1 / 12,
        ]
        for k in range(n):
            x = edge[k] if k < len(edge) else rng.uniform(-40, 40)
            y = edge[-1 - k] if k < len(edge) else rng.uniform(-10, 10)
            self.both_call(
                "powf", {"R4": pf.f2u(abs(x)), "R8": pf.f2u(y)}, [], f"powf({x}, {y})"
            )
            self.both_call(
                "fdiv", {"R4": pf.f2u(x), "R8": pf.f2u(y)}, [], f"fdiv({x}, {y})"
            )
            self.both_call("truncf", {"R4": pf.f2u(x * 1e3)}, [], f"truncf({x})")

    def p_words(self, rng: random.Random, case: int) -> list[int]:
        p = [0.0] * 32
        for k, d in DIV.items():
            top = TOP.get(k, 0x7F00)
            raw = rng.choice(
                [0, top, rng.randrange(top + 1), rng.randrange(top // 256 + 1) << 8]
            )
            if k == 4:
                raw = (case % 7) << 8  # every algorithm in turn
            if k in (22, 29) and case % 4:
                raw = max(raw, 0x2000)  # transient and noise audible in most cases
            p[k] = f32(raw * f32(1.0 / d))
        p[30], p[31] = rng.choice([0.0, 256.0]), rng.choice([0.0, 256.0])
        return [pf.f2u(x) for x in p]

    def case(
        self,
        rng: random.Random,
        c: int,
        blocks: int,
        init: bool,
        tran: int | None = None,
    ) -> None:
        rec, pw = (REC // 4, REC_WORDS), (P // 4, 32)
        if init:
            for a, n in (rec, pw):
                for k in range(n):
                    self.both_poke(a + k, 0)
            self.both_call(
                "fmd_init", {"R4": REC, "R8": P}, [rec, pw], f"case {c} init"
            )
        words = self.p_words(rng, c)
        if tran is not None:
            words[23] = pf.f2u(f32((tran << 10) * f32(1.0 / 31744)))
            words[22] = pf.f2u(f32(0x6000 * f32(1.0 / 32512)))
        for k, w in enumerate(words):
            self.both_poke(P // 4 + k, w)
        # the note in 8.8, as the driver writes it
        self.both_poke(REC // 4 + 0xB6, rng.randrange(128 * 256))
        retrig = {0} | (
            {rng.randrange(1, blocks)} if blocks > 2 and rng.random() < 0.4 else set()
        )
        scratch = [(a // 4, n) for a, n in SCRATCH]
        reads = [(pf.OUT // 4, 32), rec, pw, *scratch]
        rig_reads = [(pf.OUT // 4, 32), rec, pw, *self.mapped(SCRATCH)]
        for b in range(blocks):
            for k in range(32):
                self.both_poke(pf.OUT // 4 + k, pf.NAN)
            self.both_call(
                "fmd_setup",
                {"R4": REC, "R8": P},
                reads,
                f"case {c} block {b} setup",
                rig_reads,
            )
            if b in retrig:
                self.both_call(
                    "fmd_trigger",
                    {"R4": REC, "R8": P},
                    reads,
                    f"case {c} block {b} trigger",
                    rig_reads,
                )
            # the sample count, the caller's stack argument
            self.both_poke(pf.STACK // 4 + 1, 32)
            a, _ = self.both_call(
                "fmd_engine",
                {"R4": REC, "R8": P, "R12": pf.OUT},
                reads,
                f"case {c} block {b}",
                rig_reads,
            )
            out = a["reads"][0]
            self.samples += sum(1 for w in out if w not in (None, pf.NAN))
            self.nonzero += sum(
                1 for w in out if w not in (None, pf.NAN, 0, 0x80000000)
            )
            self.blocks_run += 1
        data = tuple((s.start, (s.end - s.start) // 4) for s in self.m.data)
        self.both_call(
            "truncf",
            {"R4": 0},
            [(a // 4, n) for a, n in data],
            f"case {c} data",
            self.mapped(data),
        )


def test_the_transient_directory_is_contiguous_whole_blocks():
    """The port relies on it: streams back to back, each a whole number of 32-sample blocks (the engine reads no sample past a stream)."""
    _, rd = _need()
    ent = [struct.unpack("<II", rd.dm(DIR + 8 * k, 8)) for k in range(DIR_N)]
    assert ent[0][0] == PCM_OLD
    for (a, n), (b, _) in zip(ent, ent[1:], strict=False):
        assert b == a + 2 * n
    assert all(n % 32 == 0 for _, n in ent)
    assert sum(2 * n for _, n in ent) == PCM_BYTES


def test_the_lifted_fm_drum_voice_is_bit_exact_on_the_rig(tmp_path, capsys):
    m, rd = _need()
    dko = tmp_path / "fm-drum.dko.json"
    lf.write(lf.lift(m, rd), dko)
    p = DrumProof(m, rd, dko)
    rng = random.Random(177)
    try:
        p.routines(rng, 30)
        for c in range(CASES):
            p.case(rng, c, rng.choice([6, 8, 12]), init=c % 3 == 0)
        # a transient pair played past its end: 7200-sample streams take 225 blocks
        for j in range(LONG):
            p.case(rng, CASES + j, 230, init=False, tran=(30, 10, 31)[j % 3])
    finally:
        p.rig.close()
    seen = {p.back(pc) for pc in p.rig.seen}
    targets = {
        int.from_bytes(rd.dm(t + 4 * k, 4), "little")
        for t in TABLE_PCS
        for k in range(7)
    } | STREAM_ENDS
    assert targets <= seen, sorted(hex(t) for t in targets - seen)
    cost = {k: (min(v), sum(v) / len(v), max(v)) for k, v in p.cost.items()}
    with capsys.disabled():
        print(
            f"\nfm-drum: {p.blocks_run} blocks, {p.compared} words compared, output {p.samples} ({p.nonzero} not zero)"
        )
        for k, (lo, mean, hi) in sorted(cost.items()):
            print(
                f"  {k}: {len(p.cost[k])} calls, instructions {lo} / {mean:.0f} / {hi}"
            )
    assert p.nonzero > p.samples // 2
