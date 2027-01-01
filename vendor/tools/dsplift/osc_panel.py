"""Compile the user's DN2 oscillator bank and OLED sweeps into local-only assets."""

import hashlib
import json

import numpy as np
from PIL import Image

from .lift import wav16
from .panel import DEST, ROOT, array, words

SOURCE = ROOT / "out/dn2-synth"
DIGEST = "f952e655e91ecbf18c1f320fb8ea6659c4a0e819b0a08a1d37727fab74889383"


def screen(stem):
    with Image.open(SOURCE / (stem + ".png")) as image:
        assert image.size == (512, 256)
        return np.asarray(image.convert("L"))[::4, ::4] > 127


def compile_page(machine, p, rows):
    wave = machine == "wavetone"
    stem = f"{machine}{p}-"
    bank = np.stack([screen(stem + str(i)) for i in range(128)])
    fixed = bank[0].copy()
    arrays, calls = [], []
    if wave and p == 0:
        harm = np.stack([screen(stem + "harm" + str(i)) for i in range(121)])
    if wave and p == 2:
        fixed[11:32, 17:103] = False
        fixed[41:56, 22:71] = False
        calls += ["noise_env(c, v);", "noise_band(c, v[4], v[5]);"]
    if not wave:
        fixed[11:29, 74:96] = False
        fixed[11:29, 101:123] = False
        positions = []
        for a in bank:
            xs = np.flatnonzero(a[11:29, 74:96].any(axis=0)) + 74
            assert len(xs) == 3
            positions.extend(xs)
        arrays.append(array("uint8_t", "spread", positions))
        calls.append("swarm(c, spread + 3 * limit(v[2] >> 8, 127), v[3]);")
    for row in rows:
        if row.get("page") != p:
            continue
        k = row["knob"]
        if (wave and p == 2 and k in [0, 1, 2, 4, 5]) or (not wave and k in [2, 3]):
            continue
        lo, hi = [17, 47, 73, 99, 124][k % 4 : k % 4 + 2]
        if wave and p == 2 and k == 3:
            lo = 103
        y = 11 if k < 4 else 39
        top = 0 if k < 4 else 32
        maximum = row["max"] >> 8
        key = f"limit(v[{k}] >> 8, {maximum})"
        if row["short"] in ("MOD", "PD1", "PD2"):
            key = f"limit((v[{k}] + 128) >> 8, {maximum})"
        frames = bank[: maximum + 1]
        if wave and p == 0 and k in (1, 5):
            frames = np.concatenate([frames, harm])
            key += f" + (v[{k + 8}] >= 128 ? 121 : 0)"
        delta = frames[:, top : top + 32, lo:hi] ^ fixed[top : top + 32, lo:hi]
        delta[:, : y - top] = False
        delta[:, y - top + 20 :] = False
        cols = words(delta)
        xs = np.flatnonzero(cols.any(axis=0))
        if not len(xs):
            raise ValueError(row)
        a, b = int(xs[0]), int(xs[-1]) + 1
        palette, ids = np.unique(cols[:, a:b], return_inverse=True)
        name = f"p{p}k{k}"
        assert len(palette) <= 256, (name, len(palette))
        arrays += [
            array("uint32_t", name + "b", palette),
            array("uint8_t", name + "i", ids),
        ]
        calls.append(
            f"tile(c, {lo + a}, {int(not top)}, {b - a}, {name}b, {name}i, {key});"
        )
    bg = np.stack(
        [words(fixed[None, 32:, 17:124]), words(fixed[None, :32, 17:124])], axis=2
    )
    arrays.append(array("uint32_t", f"background{p}", bg))
    calls.insert(0, f"background(c, background{p});")
    return (
        "".join(arrays)
        + f"static void panel{p}(uint32_t *c, const uint16_t *v) {{\n"
        + "\n".join(calls)
        + "\n}\n"
    )


def generate():
    raw = (SOURCE / "shapes.raw").read_bytes()
    if len(raw) != 364912 or hashlib.sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Expected the DN2 1.12 boot-time oscillator bank")
    DEST.mkdir(parents=True, exist_ok=True)
    (DEST / "dn2-oscillators.wav").write_bytes(wav16(raw, 48000))
    for machine, count in [("wavetone", 3), ("swarmer", 1)]:
        rows = json.loads((SOURCE / f"{machine}.json").read_text())
        from .panel import screen as fm_screen

        face = np.stack([fm_screen(f"digit{i}")[59:64, 83:87] for i in range(10)])
        code = array("uint8_t", "wide", words(face)) + "".join(
            compile_page(machine, p, rows) for p in range(count)
        )
        (DEST / f"{machine}.inc").write_text(code)
        for p in range(count):
            for state in ["def", "min", "max", "mid"]:
                stem = f"{machine}{p}-{state}"
                (SOURCE / f"{stem}.bits").write_bytes(
                    screen(stem)[11:, 17:124].astype("uint8").tobytes()
                )


if __name__ == "__main__":
    generate()
