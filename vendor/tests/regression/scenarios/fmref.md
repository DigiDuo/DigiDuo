# DN2 FM reference rig

Plays the stock Digitone II 1.12 machines FM TONE and FM DRUM on the emulator with the SHARC DSP and captures PCM over a
parameter matrix: the oracle for the A/B against the Digitakt II FM port. Results and determinism: finding
[170](../../../docs/findings/170-dn2-fm-reference-rig.md).

| file | role |
| --- | --- |
| `fmref-matrix.json` | the matrix: notes, velocities, fixed dry-path words, each machine's rows (slot, range, default), base patch, golden ids |
| `fmref.ts` | expands the matrix into cases (`node tests/regression/scenarios/fmref.ts` prints the counts) |
| `fmref.test.ts` | the capture runner, Vitest project `fmref-dn2` (in no gate) |
| `tools/emulator/fmref.py` | descriptors (`report`) and the repeat check (`compare`) |
| `tools/emulator/fmref_ab.py` | tiered storage (`reduce`), the A/B comparison (`ab`) and the machine tap (`tap`), findings [181](../../../docs/findings/181-dn2-fm-reference-matrix.md), [185](../../../docs/findings/185-dt2-fm-ab-results.md) |
| `fmref-dt2.test.ts` | the DT2 1.17 side: the same cases on the port (`tkt/fm-tone`, `tkt/fm-drum`), Vitest project `fmref-dt2` (in no gate), finding 185 |

## Commands

From a clean checkout with the DN2 1.12 ready inputs (`mise run emu:ready -- dn2`), the DN2 generated core
(`mise run perf:aot -- dn2`) and the daemons (`pnpm nx:pilot run digi-control:daemons`):

```sh
cd tests/regression
pnpm exec vitest run --project fmref-dn2                                   # the golden subset (62 cases, about 5 min)
FMREF_SET=all pnpm exec vitest run --project fmref-dn2                     # all 1815 cases (about 2.5 h, 1.05 GB)
FMREF_SET=tier pnpm exec vitest run --project fmref-dn2                    # the golden storage tier (468 cases, about 40 min)
FMREF_SET=watch pnpm exec vitest run --project fmref-dn2                   # the MIX-reset watch and NOP-patch cases (finding 181)
FMREF_MATCH='^tone/algo[0-7]/A4-v127$' pnpm exec vitest run --project fmref-dn2   # a regex over the case ids
FMREF_OUT=out/refs-dn2-fm/run-a ...                                       # output directory (default out/refs-dn2-fm/<set>-<time>)
FMREF_TRACE=0x2412a0:576 FMREF_TRACE_FRAMES=8 ...                         # also dump DSP bytes per block after the first note-on
cd ../.. && uv run python -m tools.emulator.fmref report out/refs-dn2-fm/run-a           # descriptors.json and a table
uv run python -m tools.emulator.fmref compare out/refs-dn2-fm/run-a out/refs-dn2-fm/run-b  # bit-identical per case (exit 1 if not)
uv run python -m tools.emulator.fmref_ab reduce out/refs-dn2-fm/run-a      # metrics.json; golden WAVs mono, metrics-tier WAVs deleted
uv run python -m tools.emulator.fmref_ab ab out/refs-dn2-fm/matrix-a RUN   # A/B of RUN against the reference: RUN/ab.json
```

DT2 side and the machine tap (finding 185; `DIGI_RUNTIME_MODULES` names a copy of `dist/modules` so that another lane's build does not
change the modules during a run):

```sh
cd tests/regression
FMREF_SET=tier FMREF_MATCH='^tone/' FMREF_OUT=out/refs-dt2-fm/tier-tone pnpm exec vitest run --project fmref-dt2     # golden tier of FM TONE
FMREF_SET=metrics FMREF_MATCH='^drum/' FMREF_OUT=out/refs-dt2-fm/metrics-drum pnpm exec vitest run --project fmref-dt2
FMREF_STATE_FRAMES=40 FMREF_OUT=out/refs-dn2-fm/tap-a pnpm exec vitest run --project fmref-dn2                # DN2 voice record per frame
FMREF_STATE=186 FMREF_STATE_FRAMES=40 FMREF_OUT=out/refs-dt2-fm/tap-b pnpm exec vitest run --project fmref-dt2  # DT2 module state per frame
cd ../..
uv run python -m tools.emulator.fmref_ab ab out/refs-dn2-fm/matrix-a out/refs-dt2-fm/tier-tone   # RUN/ab.json (+ held and fractional-delay nulls)
uv run python -m tools.emulator.fmref_ab tap out/refs-dn2-fm/tap-a out/refs-dt2-fm/tap-b         # RUN/tap.json: bit-identical records per case
```

## Tiers and the A/B

Every case has a `tier` (`fmref.ts`): **golden** (PCM kept: every algorithm x note x velocity, every continuous row at min, mid,
max on the first algorithm with the key-tracking notes, every mode case) or **metrics** (the continuous rows on the other
algorithms: only `metrics.json` is kept). `reduce` stores per case the SHA-256 of the left channel's float32 samples from the
onset (60,000 samples, so a constant trigger latency does not matter), the onset after the trigger, peak and RMS of the held
note, a 50 ms RMS envelope and a fingerprint (third-octave band powers 25 Hz..20 kHz in three windows: 0..0.1, 0.1..0.5,
0.5..1.5 s from the onset). `ab REF DUT` gives per case: `identical` (hashes equal), `level_db` (RMS difference), `onset_shift`,
`spectral_mean_db`/`spectral_max_db` (band differences after removing the level difference, bands within 60 dB of each window's
loudest), and where both runs hold PCM the level-matched null: best integer lag within 64 samples, least-squares gain
(`gain_db`), `residual_db` = residual energy against the reference's (-160 = equal). Host test:
`uv run pytest tests/emulator/test_fmref_ab.py`.

## Run layout (both devices)

The DT2 capture uses the same cases (`cases(loadMatrix())` from `fmref.ts`: parameters by row name as raw DN2 words, notes in DSP
frames from the capture start) and writes the same layout, so `ab` pairs cases by id: `RUN/cases/<id with / as __>.json` with at
least `id`, `tier`, `notes` (with `onSample`, `offSample`), `triggerSample` (the note-on's sample in the capture) and `wav`, and
`RUN/cases/<same>.wav` (float32 WAV, 48 kHz, 1 or 2 channels, the left channel is compared). The mapping from DN2 raw words to
the DT2 rows is the DT2 side's (findings 174, 180).

The daemon must have the `sharc` build feature. When `dist/daemons.json` names a DN2 daemon without it (the error is
`--coupled requires the sharc build feature`), point `DIGI_EMUD_DN2` at a coupled daemon, for example the DT2 one: hosts hold
no generated core, the DN2 core library comes from `DIGI_SHARC_CORE_LIB_DN2`.

Expected output: one passing Vitest test per case; under the output directory `manifest.json` (route, fixed words, capture
format, case list, matrix hash) and per case `cases/<id with / as __>.wav` (stereo float32, 48 kHz, the PCM tap of the main mix;
the voice is mono, L = R) and `.json` (every parameter's raw word and slot, the notes with their sample offsets, the MIDI bytes
as sent with their sample offsets, `triggerSample`, the capture start frame, the WAV hash, the voice block readback).

## What one case does

1. `restart`: the ready state of DN2 1.12 (ColdFire and DSP), paused.
2. Machine select on the panel: FUNC+SYN, UP/DOWN, YES. The ColdFire takes words written into the sound array into a voice only
   after the track's machine type changed (written words on an untouched sound never reach the voice; a re-select of the same
   machine does not help), so FM TONE is reached through FM DRUM (AMP page between the two selector visits, else FUNC+SYN does
   not reopen the selector).
3. Parameters: every row of the machine and the fixed words of `fixed` are written as raw s16 into track 1's sound array
   (`*0x800052a0 + 0x48 + 2 slot`) with `mem.cf.write`. The rig reads the array back, and 100 ms into the first note reads the
   voice blocks of the ColdFire-to-DSP frame (`0x80005e60 + 0xda + 0x92 v`) and fails when any written word in the block of
   the playing voice differs. Exact raw values, also for rows without a CC or NRPN (the FM TONE macros, slots 50..57).
4. 200 ms settle, then the capture starts on a DSP frame (a block of 32 samples) and MIDI note-on/note-off bytes go to the DIN
   input on channel 1 at fixed frames: one note of 1.0 s, or (mode cases) the probe note for 0.5 s and again from 0.5 s.
   Capture length 1.5 s.

## The matrix

Notes C1, C3, A4, C6 (MIDI 24, 48, 69, 84), velocities 1, 64, 127, probe note A4 at 127. Per machine: every algorithm x
note x velocity; every continuous row at min, mid, max x every algorithm at the probe note (key tracking rows also at every
note); the trig, reset and phase reset switches (FM TONE: ATRG ARST BTRG BRST x PHRT 0..4; FM DRUM: NRST x NRM, with noise level
NLEV 64 so the noise switches are audible) on a retrigger. Base patch: row defaults, with the changes in `base` so that modulators sound (FM TONE MIX centre, A and B level
64, decay 64, end 32; FM DRUM DEC A/B 64, MOD A/B 64, Body Decay 64). Case ids: `tone/algo3/C1-v64`, `tone/HARM=max/algo0`,
`tone/KSA=max/algo0/C6`, `tone/modes/ATRG1-ARST0-BTRG1-BRST0/PHRT1`, `drum/modes/NRST1-NRM0`.
