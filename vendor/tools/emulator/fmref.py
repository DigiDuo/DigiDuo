"""Descriptors and repeat checks of the DN2 FM TONE / FM DRUM reference captures (tests/regression/scenarios/fmref.md).

`report DIR`: per case onset, pitch against the expected note, peak, RMS and crest of the first note; writes DIR/descriptors.json.
`compare A B`: per case, whether the PCM of two runs is bit-identical, else the residual in dB below the peak.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

RATE = 48_000
ONSET = 1e-4


def read_wav(path: Path) -> np.ndarray:
    """The float32 frames (n, channels) of a PCM-tap WAV (format 3, header of 44 bytes)."""
    data = path.read_bytes()
    channels = int.from_bytes(data[22:24], "little")
    if int.from_bytes(data[20:22], "little") != 3:
        raise ValueError(f"{path}: not a float WAV")
    return np.frombuffer(data[44:], dtype="<f4").reshape(-1, channels)


def note_hz(note: int) -> float:
    return 440.0 * 2 ** ((note - 69) / 12)


def pitch(x: np.ndarray, lo: float = 20.0, hi: float = 5000.0) -> float | None:
    """Fundamental by the cumulative mean normalised difference (YIN, threshold 0.15), with parabolic interpolation."""
    n = len(x)
    if n < 4096 or not np.any(x):
        return None
    w = n // 2
    lags = np.arange(int(RATE / hi), min(int(RATE / lo), w))
    size = 2 * n
    # r(tau) = sum_{j<w} x[j] x[j+tau], and d(tau) = sum (x[j] - x[j+tau])^2 over the same window
    r = np.fft.irfft(np.fft.rfft(x, size) * np.conj(np.fft.rfft(x[:w], size)), size)[:w]
    energy = np.concatenate(([0.0], np.cumsum(x * x)))
    tau = np.arange(1, w)
    d = energy[w] + (energy[tau + w] - energy[tau]) - 2 * r[tau]
    cmnd = d * tau / np.maximum(np.cumsum(d), 1e-30)
    region = cmnd[lags[0] - 1 : lags[-1]]
    below = np.flatnonzero(region < 0.15)
    if below.size:
        i = below[0]
        while i + 1 < len(region) and region[i + 1] < region[i]:
            i += 1
    else:
        i = int(np.argmin(region))
    t = i + lags[0]
    if 1 <= i < len(region) - 1:
        a, b, c = region[i - 1], region[i], region[i + 1]
        den = a - 2 * b + c
        if den:
            t += 0.5 * (a - c) / den
    return RATE / t


def describe(case: dict, wav: np.ndarray) -> dict:
    mono = wav.shape[1] == 1 or bool(np.array_equal(wav[:, 0], wav[:, 1]))
    x = wav[:, 0].astype(np.float64)
    first = case["notes"][0]
    hits = np.flatnonzero(np.abs(x) > ONSET)
    onset = int(hits[0]) if hits.size else None
    end = first["offSample"]
    held = x[(onset or 0) : end]
    peak = float(np.max(np.abs(held))) if held.size else 0.0
    rms = float(np.sqrt(np.mean(held * held))) if held.size else 0.0
    expected = note_hz(first["note"])
    f0 = None
    if onset is not None:
        a = onset + int(0.05 * RATE)
        f0 = pitch(x[a : a + int(0.2 * RATE)])
    return {
        "id": case["id"],
        "machine": case["machine"],
        "note": first["note"],
        "velocity": first["velocity"],
        "onset_samples": onset,
        "onset_after_trigger": None if onset is None else onset - case["triggerSample"],
        "expected_hz": round(expected, 3),
        "f0_hz": None if f0 is None else round(f0, 3),
        "cents": None if f0 is None else round(1200 * math.log2(f0 / expected), 1),
        "peak": round(peak, 6),
        "rms": round(rms, 6),
        "crest_db": None if not rms else round(20 * math.log10(peak / rms), 2),
        "mono": mono,
    }


def cases(run: Path) -> list[tuple[dict, Path]]:
    out = []
    for meta in sorted((run / "cases").glob("*.json")):
        if meta.name.endswith((".trace.json", ".state.json")):
            continue
        case = json.loads(meta.read_text())
        out.append((case, meta.with_name(case["wav"])))
    return out


def report(run: Path) -> list[dict]:
    rows = [describe(case, read_wav(wav)) for case, wav in cases(run)]
    (run / "descriptors.json").write_text(json.dumps(rows, indent=1) + "\n")
    print(
        f"{'case':44} {'onset':>5} {'exp Hz':>8} {'f0 Hz':>8} {'cents':>7} {'peak':>7} {'rms':>7} {'crest':>6}"
    )
    for r in rows:
        f0 = "-" if r["f0_hz"] is None else f"{r['f0_hz']:.1f}"
        cents = "-" if r["cents"] is None else f"{r['cents']:+.0f}"
        crest = "-" if r["crest_db"] is None else f"{r['crest_db']:.1f}"
        print(
            f"{r['id']:44} {str(r['onset_after_trigger']):>5} {r['expected_hz']:8.1f} {f0:>8} {cents:>7}"
            f" {r['peak']:7.4f} {r['rms']:7.4f} {crest:>6}"
        )
    return rows


def compare(a: Path, b: Path) -> list[dict]:
    other = {case["id"]: wav for case, wav in cases(b)}
    rows = []
    for case, wav in cases(a):
        if case["id"] not in other:
            continue
        x, y = read_wav(wav), read_wav(other[case["id"]])
        same = x.shape == y.shape and bool(np.array_equal(x, y))
        residual = None
        if not same and x.shape == y.shape:
            diff = float(np.max(np.abs(x.astype(np.float64) - y)))
            peak = float(np.max(np.abs(x))) or 1.0
            residual = round(20 * math.log10(diff / peak), 1)
        rows.append({"id": case["id"], "identical": same, "residual_db": residual})
        print(f"{case['id']:44} {'identical' if same else f'differs ({residual} dB)'}")
    print(f"{sum(r['identical'] for r in rows)}/{len(rows)} bit-identical")
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("report").add_argument("run", type=Path)
    c = sub.add_parser("compare")
    c.add_argument("a", type=Path)
    c.add_argument("b", type=Path)
    args = ap.parse_args(argv)
    if args.cmd == "report":
        report(args.run)
        return 0
    rows = compare(args.a, args.b)
    return 0 if rows and all(r["identical"] for r in rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
