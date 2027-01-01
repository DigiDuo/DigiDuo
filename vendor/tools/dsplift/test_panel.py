"""Compare the actual C renderer with the Digitone emulator's OLED bytes."""

import ctypes
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from .panel import ROOT, SOURCE, page, screen


def build(name, folder):
    code = f"""#include "modules/machine/tkt/{name if name in ("swarmer", "wavetone") else "fm-" + name}/src/panel.h"
static uint32_t blocks;
uint32_t dk_time_blocks(void){{return blocks;}}
unsigned observe(unsigned t,unsigned p,unsigned k,unsigned b){{
    blocks=b;
    return focus(t,p,k);
}}
void render(uint32_t *c,unsigned p,const uint16_t *v,unsigned a,unsigned active){{
dk_fm_render(c,p,v,a);
if(active<8)dk_fm_edit(c,p,v,a,active);
}}
"""
    dst = Path(folder) / f"{name}.so"
    subprocess.run(
        [
            "cc",
            "-std=c11",
            "-shared",
            "-fPIC",
            "-I.",
            "-Isdk/include",
            "-xc",
            "-",
            "-o",
            str(dst),
        ],
        input=code,
        text=True,
        check=True,
        cwd=ROOT,
    )
    library = ctypes.CDLL(str(dst))
    observe = library.observe
    observe.argtypes = [ctypes.c_uint32] * 4
    # Re-entering a screen with changed parameters is not a turn. A real
    # native turn keeps the box selected for 1500 ticks, including wrap.
    assert observe(0, 0, 0, 1) == 8
    assert observe(0, 0, 0, 2) == 8
    assert observe(0, 0, 7, 0xFFFFFFF0) == 6
    assert observe(0, 0, 0, 1483) == 6
    assert observe(0, 0, 0, 1484) == 8
    assert observe(0, 0, 3, 1500) == 2
    assert observe(1, 0, 0, 1501) == 8
    assert observe(1, 0, 1, 1502) == 0
    assert observe(1, 2, 0, 1503) == 8
    render = library.render
    render.restype = None

    def panel(p, values, algorithm=0, active=8):
        data = (ctypes.c_uint32 * 214)()
        if len(values) == 8:
            values = [*values, 0, 256, 256, 256, 0, 256, 256, 0]
        render(data, p, (ctypes.c_uint16 * 16)(*values), algorithm, active)
        y = np.arange(11, 64)
        return (
            (
                np.ctypeslib.as_array(data).reshape(-1, 2)[:, (y < 32).astype(int)]
                >> (y % 32)
            )
            & 1
        ).T

    return panel


def evaluate(name, panel, p):
    rows = [
        r for r in json.loads((SOURCE / f"{name}.json").read_text()) if r["page"] == p
    ]

    def values(key, axis=False):
        v = [0] * 8
        for r in rows:
            if isinstance(key, int):
                i, k = key, r["knob"]
                raw = i if r["short"] == "RTOB" else i * 256
                if axis:
                    raw = i * 256 + 128
                    if p == 1 and name == "tone":
                        raw = [i, 0, 0, i, 0, i, 0, i][k] * 256
                    if name == "drum" and (
                        (p == 1 and k in (1, 6)) or (p == 3 and k == 4)
                    ):
                        raw = 0
                    if name == "tone" and p == 0 and k == 3:
                        raw = 38 * (i % 19)
                raw = max(r["min"], min(r["max"], raw))
            elif key == "mid":
                raw = (r["min"] + (r["max"] - r["min"]) * 5 // 8) & ~63
            else:
                raw = r[key]
            v[r["knob"]] = raw
        return v

    dif = {}

    def compare(key, ref, got):
        delta = got != ref[11:64, 17:124]
        dif[key] = delta

    for k in [*range(128), "def", "min", "max", "mid"]:
        ref = page(name, p)[k] if isinstance(k, int) else screen(f"{name}{p}-{k}")
        compare(str(k), ref, panel(p, values(k)))
    if (name, p) != ("tone", 2):
        for i, ref in enumerate(page(name, p, True)):
            compare(f"axis{i}", ref, panel(p, values(i, True)))
    for a in range(8 if name == "tone" else 1):
        for r in rows:
            k = r["knob"]
            file = f"{name}{p}-edit{a}-{k}"
            v = values("def")
            if name == "tone" and p == 0:
                v[0] = a << 8
            v[k] = json.loads((SOURCE / f"{file}.json").read_text())
            compare(file, screen(file), panel(p, v, a << 8, k))
    # These combinations never feed the compiler in panel.py.
    for i in range(12):
        file = f"{name}{p}-mixed{i}"
        raw = json.loads((SOURCE / f"{file}.json").read_text())
        compare(file, screen(file), panel(p, raw))
    # All pages set simultaneously. These frames stay independent from
    # the artwork and the one-axis lookups used by the compiler.
    for state in ("min", "max", "mid", "def"):
        raw = [0] * 16
        algorithm = 0
        for r in json.loads((SOURCE / f"{name}.json").read_text()):
            v = (
                r[state]
                if state != "mid"
                else (r["min"] + (r["max"] - r["min"]) * 5 // 8) & ~63
            )
            if r["short"] == "ALGO":
                algorithm = v
            if r["page"] in (p, p + 1):
                raw[(r["page"] - p) * 8 + r["knob"]] = v
        file = f"{name}{p}-all-{state}"
        compare(file, screen(file), panel(p, raw, algorithm))
    if name == "tone" and p == 1:
        for i in range(128):
            file = f"tone1-contour{i}"
            raw = json.loads((SOURCE / f"{file}.json").read_text())
            compare(file, screen(file), panel(p, raw))
    return dif


def verify():
    failures = 0
    with tempfile.TemporaryDirectory() as temp:
        for name in ["tone", "drum"]:
            fn = build(name, temp)
            for p in range(4):
                dif = evaluate(name, fn, p)
                bad = [key for key, d in dif.items() if d.any()]
                failures += len(bad)
                print(f"{name} page {p + 1}: {len(dif) - len(bad)}/{len(dif)} exact")
                for key in bad[:10]:
                    y, x = np.where(dif[key])
                    print(
                        f"  {key}: {len(x)} differing pixels at x={x.min() + 17}..{x.max() + 17}, y={y.min() + 11}..{y.max() + 11}"
                    )
    if failures:
        raise AssertionError(f"{failures} mismatched OLED frames")


if __name__ == "__main__":
    verify()
