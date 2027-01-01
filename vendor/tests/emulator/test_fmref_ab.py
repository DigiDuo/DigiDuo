"""tools/emulator/fmref_ab.py on synthetic runs: null residual, level, spectral error, identity and the tiered reduce."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np

from tools.emulator import fmref_ab
from tools.emulator.fmref import RATE, read_wav

N = int(1.5 * RATE)


def tone(f: float, delay: int = 140, gain: float = 0.2) -> np.ndarray:
    t = np.arange(N - delay) / RATE
    x = (
        gain
        * (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 3 * f * t))
        * np.exp(-t * 2)
    )
    return np.concatenate([np.zeros(delay), x]).astype(np.float32)


def write_case(run: Path, cid: str, x: np.ndarray, tier: str = "golden") -> None:
    cases = run / "cases"
    cases.mkdir(parents=True, exist_ok=True)
    stem = cid.replace("/", "__")
    stereo = np.stack([x, x], axis=1).astype("<f4").tobytes()
    header = (
        b"RIFF"
        + (36 + len(stereo)).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
    )
    header += (
        (3).to_bytes(2, "little")
        + (2).to_bytes(2, "little")
        + RATE.to_bytes(4, "little")
    )
    header += (
        (RATE * 8).to_bytes(4, "little")
        + (8).to_bytes(2, "little")
        + (32).to_bytes(2, "little")
    )
    (cases / f"{stem}.wav").write_bytes(
        header + b"data" + len(stereo).to_bytes(4, "little") + stereo
    )
    meta = {
        "id": cid,
        "tier": tier,
        "notes": [{"note": 69, "velocity": 127, "onSample": 0, "offSample": 48_000}],
        "triggerSample": 0,
        "wav": f"{stem}.wav",
    }
    (cases / f"{stem}.json").write_text(json.dumps(meta))


def runs(tmp_path: Path) -> tuple[Path, Path]:
    ref, dut = tmp_path / "ref", tmp_path / "dut"
    x = tone(440)
    rng = np.random.default_rng(1)
    write_case(ref, "same", x)
    write_case(dut, "same", x)
    write_case(ref, "gain-delay", x)
    write_case(
        dut,
        "gain-delay",
        np.concatenate([np.zeros(10), 0.5 * x[:-10]]).astype(np.float32),
    )
    write_case(ref, "noise", x)
    noisy = (x * (1 + 0.01 * rng.choice([-1.0, 1.0], N))).astype(
        np.float32
    )  # an error 40 dB under the signal
    write_case(dut, "noise", noisy)
    write_case(ref, "pitch", x)
    write_case(dut, "pitch", tone(660))
    return ref, dut


def by_id(rows: list[dict]) -> dict[str, dict]:
    return {r["id"]: r for r in rows}


def test_ab_on_synthetic_signals(tmp_path: Path) -> None:
    ref, dut = runs(tmp_path)
    rows = by_id(fmref_ab.ab(ref, dut))
    assert (
        rows["same"]["identical"] and rows["same"]["residual_db"] == fmref_ab.FLOOR_DB
    )
    assert rows["same"]["spectral_mean_db"] == 0
    g = rows["gain-delay"]
    assert not g["identical"]
    assert g["residual_db"] < -100 and g["lag"] == 10
    assert abs(g["gain_db"] - 6.0206) < 1e-3 and abs(g["level_db"] + 6.0206) < 0.01
    assert g["spectral_mean_db"] < 0.01
    n = rows["noise"]
    assert -41.5 < n["residual_db"] < -38.5 and abs(n["level_db"]) < 0.01
    p = rows["pitch"]
    assert p["residual_db"] > -3 and p["spectral_mean_db"] > 10
    s = fmref_ab.summary(list(rows.values()))
    assert s["identical"] == 1 and s["with_null"] == 4


def test_reduce_keeps_golden_mono_and_drops_metrics_tier(tmp_path: Path) -> None:
    ref, dut = runs(tmp_path)
    full = tmp_path / "full"
    shutil.copytree(dut, full)
    write_case(dut, "metrics-only", tone(220), tier="metrics")
    write_case(full, "metrics-only", tone(220), tier="metrics")
    fmref_ab.reduce(dut)
    assert not (dut / "cases" / "metrics-only.wav").exists()
    assert read_wav(dut / "cases" / "same.wav").shape == (N, 1)
    stored = fmref_ab.load_metrics(dut)
    assert set(stored) == {"same", "gain-delay", "noise", "pitch", "metrics-only"}
    rows = by_id(fmref_ab.ab(full, dut))
    assert all(r["identical"] for r in rows.values())
    assert (
        rows["metrics-only"].get("residual_db") is None
        and rows["metrics-only"]["spectral_mean_db"] == 0
    )
    assert rows["same"]["residual_db"] == fmref_ab.FLOOR_DB


def test_tap_aligns_the_record_traces_and_leaves_addresses_out() -> None:
    ref = [{"frame": f, "words": [f, 0x25D980 + f, 7]} for f in range(10)]
    dut = [{"frame": f, "words": [f + 2, 0x20021C80, 7]} for f in range(8)]
    got = fmref_ab.tap_case(ref, dut)
    assert (got["offset"], got["frames"], got["identical"]) == (2, 8, 8)
    dut[5]["words"][2] = 8
    got = fmref_ab.tap_case(ref, dut)
    assert (got["identical"], got["first_diff_frame"], got["diff_words"]) == (7, 5, [2])


def test_the_fractional_null_finds_a_half_sample_delay() -> None:
    # partials up to 15 kHz, the second run 0.5 samples later and 6 dB lower: an integer lag cannot null it, the fractional one does
    t = np.arange(30_000) / RATE
    f = [440.0 * k for k in range(1, 35)]

    def sig(delay: float) -> np.ndarray:
        x = sum(
            np.sin(2 * np.pi * fk * (t - delay / RATE)) / k for k, fk in enumerate(f, 1)
        )
        return np.concatenate([np.zeros(200), 0.1 * x * np.exp(-t)])

    x, y = sig(0.0), 0.5 * sig(0.5)
    got = fmref_ab.null_fractional(x, y, 16_000)
    assert got["residual_frac_db"] < -40 and abs(got["delay"] - 0.5) < 0.07
    assert fmref_ab.null_residual(x, y, held=16_000)["residual_db"] > -20
