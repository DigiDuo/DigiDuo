"""Tiered storage and the A/B comparison of the FM reference matrix (tests/regression/scenarios/fmref.md, finding 181).

`reduce RUN`: per case of a capture run, the stored metrics (`RUN/metrics.json`: PCM hash, level, envelope, spectral
fingerprint); golden-tier WAVs are kept (rewritten mono when L = R), metrics-tier WAVs are deleted once their metrics exist.
`ab REF DUT`: per case of both runs, bit-identical flag, level difference, spectral error and, where both runs hold PCM, the
level-matched null residual; writes `DUT/ab.json` (or `--out`). REF is the DN2 reference, DUT the device under test (DT2 port).
`tap REF DUT`: the machine tap (finding 185 section 2): per case with a voice-record trace on both sides (REF `cases/<id>.state.json`
from `fmref.test.ts` with FMREF_STATE_FRAMES, DUT `stateDump` in the case JSON from `fmref-dt2.test.ts`), the frame offset that makes the
most records equal and how many of the frames both hold are bit-identical (words that are addresses on both sides left out: the
lift places the DN2's data elsewhere); writes `DUT/tap.json`.
A run is a directory with `cases/<id with / as __>.json` (+ `.wav` while it holds PCM), as written by `fmref.test.ts`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np

from tools.emulator.fmref import RATE, cases, read_wav

ONSET = 1e-4
# The PCM hash covers this many samples of the left channel from the onset, so a constant trigger latency does not matter.
HASH_SAMPLES = 60_000
# Fingerprint: third-octave bands 25 Hz .. 20 kHz over three windows from the onset (attack, body, tail).
BANDS = 30.0 * 2.0 ** (np.arange(30) / 3.0)
WINDOWS = ((0.0, 0.1), (0.1, 0.5), (0.5, 1.5))
ENVELOPE_STEP = 0.05
FLOOR_DB = -160.0
# Bands more than this far below the loudest band of a window are left out of the spectral error.
SPECTRAL_RANGE_DB = 60.0
# Null search: integer lags within this many samples around the onset alignment.
MAX_LAG = 64


def db(power: float) -> float:
    return round(10 * math.log10(power), 2) if power > 0 else FLOOR_DB


def onset(x: np.ndarray) -> int | None:
    hits = np.flatnonzero(np.abs(x) > ONSET)
    return int(hits[0]) if hits.size else None


def pcm_hash(x: np.ndarray) -> str:
    """SHA-256 of float32 LE samples from the onset (HASH_SAMPLES at most); of all samples when the signal is silent."""
    start = onset(x) or 0
    return hashlib.sha256(
        np.ascontiguousarray(x[start : start + HASH_SAMPLES], dtype="<f4").tobytes()
    ).hexdigest()


def fingerprint(x: np.ndarray, start: int) -> list[list[float]]:
    """Band powers in dB per window (Hann-windowed power spectrum summed per third-octave band)."""
    out = []
    for a, b in WINDOWS:
        seg = x[start + int(a * RATE) : start + int(b * RATE)].astype(np.float64)
        if seg.size < 64:
            out.append([FLOOR_DB] * len(BANDS))
            continue
        spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size))) ** 2 / seg.size
        freqs = np.fft.rfftfreq(seg.size, 1 / RATE)
        row = []
        for f in BANDS:
            sel = (freqs >= f * 2 ** (-1 / 6)) & (freqs < f * 2 ** (1 / 6))
            row.append(db(float(np.sum(spec[sel]))))
        out.append(row)
    return out


def metrics(case: dict, wav: np.ndarray) -> dict:
    x = wav[:, 0].astype(np.float64)
    start = onset(x)
    held = x[(start or 0) : case["notes"][0]["offSample"]]
    env = [
        db(float(np.mean(x[i : i + int(ENVELOPE_STEP * RATE)] ** 2)))
        for i in range((start or 0), len(x), int(ENVELOPE_STEP * RATE))
    ]
    return {
        "id": case["id"],
        "tier": case.get("tier", "golden"),
        "pcm_sha256": pcm_hash(wav[:, 0]),
        "wav_sha256": case.get("wavSha256"),
        "samples": int(len(x)),
        "mono": wav.shape[1] == 1 or bool(np.array_equal(wav[:, 0], wav[:, 1])),
        "onset_after_trigger": None if start is None else start - case["triggerSample"],
        "peak": round(float(np.max(np.abs(held))), 7) if held.size else 0.0,
        "rms_db": db(float(np.mean(held * held))) if held.size else FLOOR_DB,
        "envelope_db": env,
        "bands_db": fingerprint(x, start or 0),
    }


def write_mono(path: Path, x: np.ndarray) -> None:
    data = np.ascontiguousarray(x, dtype="<f4").tobytes()
    header = (
        b"RIFF"
        + (36 + len(data)).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
    )
    header += (
        (3).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + RATE.to_bytes(4, "little")
    )
    header += (
        (RATE * 4).to_bytes(4, "little")
        + (4).to_bytes(2, "little")
        + (32).to_bytes(2, "little")
    )
    path.write_bytes(header + b"data" + len(data).to_bytes(4, "little") + data)


def load_metrics(run: Path) -> dict[str, dict]:
    f = run / "metrics.json"
    return {m["id"]: m for m in json.loads(f.read_text())} if f.exists() else {}


def reduce(run: Path, keep_all: bool = False) -> dict[str, dict]:
    """Metrics for every case that still has PCM; mono golden WAVs; metrics-tier WAVs deleted after their metrics are written."""
    stored = load_metrics(run)
    drop: list[Path] = []
    for case, wav in cases(run):
        if not wav.exists():
            continue
        pcm = read_wav(wav)
        stored[case["id"]] = metrics(case, pcm)
        if case.get("tier") == "metrics" and not keep_all:
            drop.append(wav)
        elif pcm.shape[1] == 2 and np.array_equal(pcm[:, 0], pcm[:, 1]):
            write_mono(wav, pcm[:, 0])
    (run / "metrics.json").write_text(
        json.dumps(sorted(stored.values(), key=lambda m: m["id"])) + "\n"
    )
    for wav in drop:
        wav.unlink()
    print(f"{run}: {len(stored)} cases with metrics, {len(drop)} WAVs deleted")
    return stored


def null_residual(a: np.ndarray, b: np.ndarray, held: int | None = None) -> dict:
    """Level-matched null of B against A: onset-aligned, best integer lag within MAX_LAG, least-squares gain. With `held`, only the
    first `held` samples from the onset (the held note, before its release)."""
    oa, ob = onset(a), onset(b)
    if oa is None or ob is None:
        return {"residual_db": None, "gain_db": None, "lag": None}
    n = min(len(a) - oa, len(b) - ob) - 2 * MAX_LAG
    if held is not None:
        n = min(n, held - 2 * MAX_LAG)
    ref = a[oa + MAX_LAG : oa + MAX_LAG + n].astype(np.float64)
    best = None
    for lag in range(-MAX_LAG, MAX_LAG + 1):
        seg = b[ob + MAX_LAG + lag : ob + MAX_LAG + lag + n].astype(np.float64)
        den = float(np.dot(seg, seg))
        g = float(np.dot(ref, seg)) / den if den else 0.0
        err = float(np.sum((ref - g * seg) ** 2))
        if best is None or err < best[0]:
            best = (err, g, lag)
    assert best is not None
    err, g, lag = best
    energy = float(np.dot(ref, ref))
    return {
        "residual_db": db(err / energy) if energy else None,
        "gain_db": round(20 * math.log10(abs(g)), 3) if g else None,
        "lag": lag + (ob - oa),
    }


def null_fractional(a: np.ndarray, b: np.ndarray, held: int) -> dict:
    """Level-matched null of B against A over `held` samples from the onsets, with B delayed by a fractional number of samples
    (steps of 1/4 sample within 8 samples of the onset alignment, then 1/16 around the best): the two devices' output paths differ by a part of a sample
    (finding 185 section 3), which an integer lag cannot null for high-frequency content. `delay`: how many samples B lags A, from
    the samples (not the onsets)."""
    oa, ob = onset(a), onset(b)
    if oa is None or ob is None:
        return {"residual_frac_db": None, "delay": None}
    pre = MAX_LAG
    held = min(held, len(a) - oa, len(b) - ob)
    n = 1 << int(np.ceil(np.log2(held + 4 * pre)))
    x = np.zeros(n)
    y = np.zeros(n)
    x[: held + pre] = a[max(0, oa - pre) : oa + held][: held + pre]
    seg = b[max(0, ob - pre) : ob + held][: held + pre]
    y[: len(seg)] = seg
    X, Y = np.fft.rfft(x), np.fft.rfft(y)
    k = np.arange(len(X))
    energy = float(x.dot(x))

    def residual(d: float) -> float:
        yd = np.fft.irfft(Y * np.exp(-2j * np.pi * k * d / n), n)
        den = float(yd.dot(yd))
        g = float(x.dot(yd)) / den if den else 0.0
        return float(np.sum((x - g * yd) ** 2))

    # the segments start at their onsets: the delay is searched near 0 (a periodic signal correlates at every period)
    lag = min((h / 4 for h in range(-32, 33)), key=residual)
    best = None
    for d in lag + np.arange(-4, 5) / 16:
        r = residual(float(d))
        if best is None or r < best[0]:
            best = (r, float(d))
    assert best is not None
    return {
        "residual_frac_db": db(best[0] / energy) if energy else None,
        "delay": round((ob - oa) - best[1], 4),
    }


def spectral_error(a: dict, b: dict) -> dict:
    """Mean and max absolute band difference in dB after removing the overall level difference; bands within
    SPECTRAL_RANGE_DB of each window's loudest band of either run."""
    diffs = []
    for ra, rb in zip(a["bands_db"], b["bands_db"], strict=True):
        top = max(max(ra), max(rb))
        diffs += [
            x - y
            for x, y in zip(ra, rb, strict=True)
            if max(x, y) > top - SPECTRAL_RANGE_DB and min(x, y) > FLOOR_DB
        ]
    if not diffs:
        return {"spectral_mean_db": None, "spectral_max_db": None}
    d = np.array(diffs) - (a["rms_db"] - b["rms_db"])
    return {
        "spectral_mean_db": round(float(np.mean(np.abs(d))), 3),
        "spectral_max_db": round(float(np.max(np.abs(d))), 3),
    }


def pcm_of(run: Path) -> dict[str, Path]:
    return {case["id"]: wav for case, wav in cases(run) if wav.exists()}


def ab(ref: Path, dut: Path) -> list[dict]:
    ma, mb = load_metrics(ref), load_metrics(dut)
    pa, pb = pcm_of(ref), pcm_of(dut)
    case_of = {case["id"]: case for case, _ in cases(ref)}
    for run, m, p in ((ref, ma, pa), (dut, mb, pb)):
        for case, wav in cases(run):
            if case["id"] not in m and case["id"] in p:
                m[case["id"]] = metrics(case, read_wav(wav))
    rows = []
    for cid in sorted(set(ma) & set(mb)):
        a, b = ma[cid], mb[cid]
        row = {
            "id": cid,
            "identical": a["pcm_sha256"] == b["pcm_sha256"],
            "level_db": round(b["rms_db"] - a["rms_db"], 3),
            "onset_shift": None
            if a["onset_after_trigger"] is None or b["onset_after_trigger"] is None
            else b["onset_after_trigger"] - a["onset_after_trigger"],
            **spectral_error(a, b),
        }
        if cid in pa and cid in pb:
            xa, xb = read_wav(pa[cid])[:, 0], read_wav(pb[cid])[:, 0]
            row.update(null_residual(xa, xb))
            # the held part only (onset to the first note-off): the chains' release laws differ (finding 185 section 3)
            off = case_of[cid]["notes"][0]["offSample"] - (
                a["onset_after_trigger"] or 0
            )
            held = null_residual(xa, xb, held=off)
            row.update(
                {
                    "residual_held_db": held["residual_db"],
                    "gain_held_db": held["gain_db"],
                }
            )
            row.update(null_fractional(xa, xb, off))
        rows.append(row)
    return rows


def summary(rows: list[dict]) -> dict:
    nulls = [r["residual_db"] for r in rows if r.get("residual_db") is not None]
    held = [
        r["residual_held_db"] for r in rows if r.get("residual_held_db") is not None
    ]
    frac = [
        r["residual_frac_db"] for r in rows if r.get("residual_frac_db") is not None
    ]
    spec = [r["spectral_mean_db"] for r in rows if r["spectral_mean_db"] is not None]
    return {
        "cases": len(rows),
        "identical": sum(r["identical"] for r in rows),
        "with_null": len(nulls),
        "null_worst_db": max(nulls) if nulls else None,
        "null_median_db": float(np.median(nulls)) if nulls else None,
        "null_held_worst_db": max(held) if held else None,
        "null_held_median_db": float(np.median(held)) if held else None,
        "null_frac_worst_db": max(frac) if frac else None,
        "null_frac_median_db": float(np.median(frac)) if frac else None,
        "spectral_mean_worst_db": max(spec) if spec else None,
        "level_worst_db": max((abs(r["level_db"]) for r in rows), default=None),
    }


def is_address(v: int) -> bool:
    """A DSP data address of the DN2 image (L1 0x240000..0x280000) or of the DT2 module placement (L2 bytes, DDR bytes)."""
    return (
        0x240000 <= v < 0x280000
        or 0x20000000 <= v < 0x20200000
        or 0x80000000 <= v < 0x90000000
    )


def record_diff(a: list[int], b: list[int]) -> list[int]:
    """Indexes of the words that differ, addresses on both sides left out."""
    return [
        i
        for i, (x, y) in enumerate(zip(a, b, strict=False))
        if x != y and not (is_address(x) and is_address(y))
    ]


def tap_case(ref: list[dict], dut: list[dict], max_offset: int = 12) -> dict:
    """Align DUT frames to REF frames (DUT frame f against REF frame f + offset) and count bit-identical records."""
    ra = {r["frame"]: r["words"] for r in ref}
    best: dict | None = None
    for off in range(-max_offset, max_offset + 1):
        pairs = [
            (d["words"], ra[d["frame"] + off]) for d in dut if d["frame"] + off in ra
        ]
        if not pairs:
            continue
        diffs = [record_diff(x, y) for x, y in pairs]
        same = sum(not d for d in diffs)
        if best is None or same > best["identical"]:
            first = next((k for k, d in enumerate(diffs) if d), None)
            # the pairs from the last differing one on: the DUT state is zeroed before its note-on, the REF record is the ready
            # state's, so the frames before the trigger differ by design
            last = max((k for k, d in enumerate(diffs) if d), default=-1)
            best = {
                "offset": off,
                "frames": len(pairs),
                "identical": same,
                "identical_tail": len(pairs) - 1 - last,
                "first_diff_frame": None if first is None else first,
                "diff_words": sorted({i for d in diffs for i in d})[:16],
            }
    return best or {"offset": None, "frames": 0, "identical": 0}


def tap(ref: Path, dut: Path) -> list[dict]:
    rows = []
    for case, _ in cases(dut):
        if not case.get("stateDump"):
            continue
        rf = ref / "cases" / (case["id"].replace("/", "__") + ".state.json")
        if not rf.exists():
            continue
        rows.append(
            {
                "id": case["id"],
                **tap_case(json.loads(rf.read_text()), case["stateDump"]),
            }
        )
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("reduce")
    r.add_argument("run", type=Path)
    r.add_argument(
        "--keep-all", action="store_true", help="keep every WAV (metrics only)"
    )
    c = sub.add_parser("ab")
    c.add_argument("ref", type=Path)
    c.add_argument("dut", type=Path)
    c.add_argument("--out", type=Path)
    t = sub.add_parser("tap")
    t.add_argument("ref", type=Path)
    t.add_argument("dut", type=Path)
    args = ap.parse_args(argv)
    if args.cmd == "reduce":
        reduce(args.run, args.keep_all)
        return 0
    if args.cmd == "tap":
        rows = tap(args.ref, args.dut)
        (args.dut / "tap.json").write_text(json.dumps(rows, indent=1) + "\n")
        for row in rows:
            print(
                f"{row['id']:48} offset {row['offset']} identical {row['identical']}/{row['frames']} tail {row.get('identical_tail')} words {row.get('diff_words')}"
            )
        return 0
    rows = ab(args.ref, args.dut)
    s = summary(rows)
    (args.out or args.dut / "ab.json").write_text(
        json.dumps({"summary": s, "cases": rows}, indent=1) + "\n"
    )
    for row in sorted(
        rows, key=lambda x: -(x.get("residual_db") or x["spectral_mean_db"] or 0)
    )[:20]:
        print(
            f"{row['id']:48} {'identical' if row['identical'] else '':9} level {row['level_db']:+7.2f} dB"
            f" null {row.get('residual_db')} spec {row['spectral_mean_db']}"
        )
    print(json.dumps(s))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
