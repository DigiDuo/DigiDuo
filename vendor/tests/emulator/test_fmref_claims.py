"""The fidelity claims of the DN2 FM port (findings 185, 187, 190) asserted on capture runs: the machine tap, the golden-tier A/B and the velocity levels.

The references are the DN2 captures of `fmref.test.ts` (`out/refs-dn2-fm/tap-a`, `matrix-a`, `velocity-dn2.json`); the port's side is a run of
`fmref-dt2.test.ts` under `FMREF_CLAIMS_DT2` (default `out/refs-dt2-fm/claims`) with three subdirectories, made by (tests/regression):

    FMREF_STATE=186 FMREF_STATE_FRAMES=40 FMREF_OUT=out/refs-dt2-fm/claims/tap pnpm exec vitest run --project fmref-dt2
    FMREF_SET=tier FMREF_MATCH='^tone/' FMREF_OUT=out/refs-dt2-fm/claims/tier-tone pnpm exec vitest run --project fmref-dt2
    FMREF_SET=tier FMREF_MATCH='^drum/' FMREF_OUT=out/refs-dt2-fm/claims/tier-drum pnpm exec vitest run --project fmref-dt2

The tier runs keep their WAVs (no `fmref_ab reduce`): the null needs the PCM. Every test skips without its runs (no DN2 image or captures on the
machine): the captures are derived material and never committed.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

import numpy as np
import pytest

from tools.emulator import fmref_ab

ROOT = Path(__file__).resolve().parents[2]
DN2 = ROOT / "out/refs-dn2-fm"
DT2 = Path(os.environ.get("FMREF_CLAIMS_DT2", ROOT / "out/refs-dt2-fm/claims"))

# The four cases whose voice records differ, each understood (finding 185 section 2): FM DRUM TUNE folded into the note word, FM TONE ARST OFF's
# first block (envelope start level), FM TONE PHRT OFF's operator phases (the DN2 renders an idle voice).
TAP_EXCEPTIONS = {
    "drum/TUNE=max/algo0",
    "drum/TUNE=min/algo0",
    "tone/modes/ATRG1-ARST0-BTRG1-BRST0/PHRT1",
    "tone/modes/ATRG1-ARST1-BTRG1-BRST1/PHRT0",
}
TAP_BLOCKS = 36
# Golden tier at the DT2's default AMP VOL 0x6e00 with the modules' output gain (finding 190; finding 187 section 9 measured the same at VOL 0x3c00 before it):
# the median fractional held null, the median level and spectral error, with 0.2 dB of margin.
AB = {
    "tone": {"null": -34.21, "spectral": 0.52},
    "drum": {"null": -35.50, "spectral": 0.21},
}
MARGIN_DB = 0.2
LEVEL_DB = 0.0
# Velocity 1 and 64 against 127, per algorithm x note: the DN2's levels, rounded to 0.01 dB on both sides.
VELOCITY_DB = 0.02


def need(*paths: Path) -> None:
    for p in paths:
        if not p.exists():
            pytest.skip(f"no capture run {p} (derived material, made on request)")
        # a DT2 run writes errors.json when it ends: a run still going (or cut off) proves nothing yet
        if p.is_dir() and p.parent == DT2 and not (p / "errors.json").exists():
            pytest.skip(f"the capture run {p} has not finished")


def test_the_machine_tap_is_bit_identical_but_for_the_four_named_cases() -> None:
    ref, dut = DN2 / "tap-a", DT2 / "tap"
    need(ref, dut)
    rows = fmref_ab.tap(ref, dut)
    assert len(rows) == 62, "the golden subset, both machines"
    differ = {r["id"] for r in rows if (r.get("identical_tail") or 0) < TAP_BLOCKS}
    assert differ <= TAP_EXCEPTIONS, (
        f"records differ outside the named cases: {sorted(differ - TAP_EXCEPTIONS)}"
    )
    assert len(rows) - len(differ) >= 58


@pytest.mark.parametrize("machine", ["tone", "drum"])
def test_the_golden_tier_ab_holds_the_measured_null_level_and_spectrum(
    machine: str,
) -> None:
    ref, dut = DN2 / "matrix-a", DT2 / f"tier-{machine}"
    need(ref, dut)
    rows = fmref_ab.ab(ref, dut)
    s = fmref_ab.summary(rows)
    want = AB[machine]
    assert s["null_frac_median_db"] <= want["null"] + MARGIN_DB, s
    assert (
        abs(float(np.median([r["level_db"] for r in rows])) - LEVEL_DB) <= MARGIN_DB
    ), s
    spectral = float(
        np.median(
            [r["spectral_mean_db"] for r in rows if r["spectral_mean_db"] is not None]
        )
    )
    assert spectral <= want["spectral"] + MARGIN_DB, s


def test_velocity_levels_equal_the_dn2() -> None:
    ref = DN2 / "velocity-dn2.json"
    need(ref, DT2 / "tier-tone", DT2 / "tier-drum")
    rms: dict[str, float] = {}
    for machine in ("tone", "drum"):
        run = DT2 / f"tier-{machine}"
        known = fmref_ab.load_metrics(run) if (run / "metrics.json").exists() else {}
        for case, wav in fmref_ab.cases(run):
            if not re.search(r"/algo\d+/[A-G]\d-v\d+$", case["id"]):
                continue
            if case["id"] in known:
                rms[case["id"]] = known[case["id"]]["rms_db"]
            elif wav.exists():
                rms[case["id"]] = fmref_ab.metrics(case, fmref_ab.read_wav(wav))[
                    "rms_db"
                ]
    checked = 0
    for c in json.loads(ref.read_text())["cases"]:
        stem = f"{c['machine']}/algo{c['algo']}/{c['note']}-v"
        if not all(f"{stem}{v}" in rms for v in (1, 64, 127)):
            continue
        for v, dn2 in ((1, c["rel_db_v1"]), (64, c["rel_db_v64"])):
            dt2 = rms[f"{stem}{v}"] - rms[f"{stem}127"]
            assert abs(dt2 - dn2) <= VELOCITY_DB, (
                f"{stem}{v}: DT2 {dt2:.2f} dB, DN2 {dn2:.2f} dB"
            )
        checked += 1
    assert checked >= 50, f"only {checked} algorithm x note pairs in the runs"
