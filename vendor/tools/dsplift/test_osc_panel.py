"""Check the C code used by the modules, including independent control changes."""

import json
import tempfile

import numpy as np

from .osc_panel import SOURCE, screen
from .test_panel import build


def value(r, key, p):
    lo, hi = r["min"], r["max"]
    if key == "mid":
        return (lo + (hi - lo) * 5 // 8) & ~63
    if key.startswith("mix"):
        i = int(key[3:])
        k = r["slot"]
        return lo + ((i * 37 + k * 61 + i * k * 3) % (1 + ((hi - lo) >> 8))) * 256
    if key.isdigit() or key.startswith("harm"):
        if key.startswith("harm") and r["slot"] in (27, 33):
            return 256
        return (
            max(lo, min(hi, int(key.removeprefix("harm")) * 256))
            if r.get("page") == p
            else r["def"]
        )
    if key.startswith("level"):
        return {26: 32512, 29: int(key[5:]) * 256}.get(r["slot"], r["def"])
    return r[key]


def evaluate(name, p, panel):
    rows = json.loads((SOURCE / (name + ".json")).read_text())
    keys = (
        ["min", "max", "mid", "def"]
        + ["mix" + str(i) for i in range(32)]
        + list(map(str, range(128)))
    )
    if name == "swarmer":
        keys += ["level" + str(i) for i in range(128)]
    if name == "wavetone" and p == 0:
        keys += ["harm" + str(i) for i in range(121)]
    errors = []
    for key in keys:
        values = [0] * 16
        for r in rows:
            if r.get("page") in (p, p + 1):
                values[(r["page"] - p) * 8 + r["knob"]] = value(r, key, p)
        expected = screen(f"{name}{p}-{key}")[11:, 17:124]
        actual = panel(p, values)
        y, x = np.nonzero(expected != actual)
        if len(x):
            errors.append(
                (
                    key,
                    len(x),
                    list(zip((x + 17).tolist(), (y + 11).tolist(), strict=True)),
                )
            )
    active = 0
    for f in sorted(SOURCE.glob(f"{name}{p}-edit?-?.json")):
        cfg = json.loads(f.read_text())
        if not cfg["active"]:
            continue
        knob = int(f.stem[-3])
        values = [0] * 16
        for row in rows:
            if row.get("page") in (p, p + 1):
                values[(row["page"] - p) * 8 + row["knob"]] = row["def"]
        values[knob] = cfg["v"]
        expected = screen(f.stem)[11:, 17:124]
        actual = panel(p, values, active=knob)
        y, x = np.nonzero(expected != actual)
        active += 1
        if len(x):
            errors.append(
                (
                    f.stem,
                    len(x),
                    list(zip((x + 17).tolist(), (y + 11).tolist(), strict=True)),
                )
            )
    # Some controls keep their mode in the display instead of a value label.
    # Require all the labels that the reference firmware actually displayed.
    minimum = (24, 9, 23)[p] if name == "wavetone" else 23
    if active < minimum:
        raise ValueError(f"{name} page {p}: only {active}/{minimum} active edits")
    print(
        name,
        p,
        len(keys) + active,
        len(errors),
        "failed",
        sum(e[1] for e in errors),
        "pixels",
        [(k, n, v[:4]) for k, n, v in errors[:4]],
    )
    return errors


if __name__ == "__main__":
    errors = []
    with tempfile.TemporaryDirectory() as folder:
        for name in ["wavetone", "swarmer"]:
            panel = build(name, folder)
            for p in range(3 if name == "wavetone" else 1):
                errors += evaluate(name, p, panel)
    if errors:
        raise SystemExit(1)
