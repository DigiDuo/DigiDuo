# Digitone II synths on the local Digitakt II build

This branch uses Digitakt II 1.17 and the four voices from your Digitone II
1.12 image. It keeps XFADE, Direct Jump, Tune Snap and the Rust voice
allocator. All 16 tracks start in Dynamic and share the 16 available voices.

## Loading all five machines

Use the matching firmware, system package, DT2 port, machines and samples
services. Import both 48 kHz mono WAVs into the TKT sample folder. Enable
all five machines in one selection and restart once. No profile switching
is needed. Choose a sample with D on XFADE. Open SRC and use UP or DOWN
for the additional synth pages.

| Machine | SRC pages | Sample data |
| --- | ---: | --- |
| FM Tone | 4 | Internal |
| FM Drum | 4 | `TKT/FM-DRUM-TRANSIENTS` (32 transients) |
| Wavetone | 3 | `TKT/DN2-OSCILLATORS` |
| Swarmer | 1 | `TKT/DN2-OSCILLATORS` |
| XFADE | 2 | The track's stock SAMP slot |

Wavetone and Swarmer both need the oscillator bank for sound. They share
the file of 178 waveforms captured after the original DSP initializes its
tables. Each machine has a separate sample client, as do FM Drum and XFADE.

## Memory and voice allocation

The five machines use 104 of 105 parameter rows. The 29 regular parameters
and 75 extended parameters have separate formatter entries. The loader
queues every DSP image before the first audio block. It now stages images
over 32 KiB in the firmware heap, keeping the temporary FM Tone and FM Drum
copies out of the 508 KiB module arena. The copy is released on transfer
completion or safe cancellation. A failed allocation still rejects the load.
Rendering and parameter changes use no additional heap allocations. The file
staging buffer is 130 KiB. The combined static allocation for that buffer
and the module arena is 2 KiB smaller than before.

When a synth is stationary, its track can keep the previous DSP parameter
block. The firmware checks the machine, tempo, stored values and the stock
parameter block on each pass. A lock, release, turn or MIDI edit forces a fresh calculation. A held
value can be reused once its glide has stopped. Active modulation still
runs every block. The transport retries changed values and periodically
refreshes each track.

The allocator shares 16 slots across tracks. A single track can use all 16
if the others are idle. The all-Dynamic default and the DSP admission budget
are unchanged. This build is for local use with your source images. Keep
the generated banks and firmware-derived assets out of the source repository.

The local SDK supplies extended parameter rows, a per-track DSP block and
a drawing surface inside the Digitakt SRC page. All components must be
built together. Upstream digikit alone cannot load these modules.

## External control

Digitakt track parameters already use CC 52–57. Wavetone uses the same
substitutions as the FM machines for the five controls in that range.
The NRPN numbers remain unchanged.

| Wavetone parameter | Digitone II CC | Digitakt II CC | NRPN MSB / LSB |
| --- | ---: | ---: | --- |
| Osc 2 linear offset | 52 | 32 | 1 / 85 |
| Osc 2 wave table | 53 | 8 | 1 / 86 |
| Oscillator drift | 55 | 35 | 1 / 88 |
| Noise attack | 56 | 36 | 1 / 89 |
| Noise hold | 57 | 37 | 1 / 90 |

Swarmer uses the stock Digitakt TUNE control (CC 16). The other seven
controls retain their Digitone II CC and NRPN assignments.

## Preparing the local assets

Keep both original SysEx images in `firmware/`. Prepare the emulator
daemons, SHARC cores and ready inputs as described in the
[reference rig](../../../tests/regression/scenarios/fmref.md). Run the
following commands from the repository root with the DN2 ready image
configured. The extracted objects, samples, artwork and recordings stay
in `out/`. Keep these and the resulting machine packages local.

```sh
set -e
for synth in fm-tone fm-drum wavetone swarmer
do
  uv run python -m tools.dsplift.lift "$synth"
done
(
  cd tests/regression
  export DIGI_DEVICE=dn2
  capture_display() {
    ../../node_modules/.bin/vitest run --project proofs runtime/dn2-fm-display.test.ts -t "$1"
  }
  (
    export FM_WIDGETS=1
    capture_display 'DN2 FM widgets'
    FM_AXES=1 capture_display 'DN2 FM widgets'
    FM_DIGITS=1 capture_display 'DN2 FM widgets'
    FM_FOCUS=1 capture_display 'DN2 FM widgets'
    FM_MIXED=1 capture_display 'DN2 FM widgets'
    FM_CONTOUR=1 capture_display 'DN2 FM widgets'
    FM_PANELS=1 capture_display 'DN2 FM widgets'
    DN2_AXES=1 capture_display 'DN2 Wavetone'
    DN2_MIXED=1 DN2_EDITS=1 capture_display 'DN2 Wavetone'
  )
  unset FM_WIDGETS
  DN2_BANKS=1 capture_display 'DN2 oscillator banks'
  DN2_OSC_AUDIO=1 capture_display 'DN2 oscillator reference'
)
uv run python -m tools.dsplift.panel
uv run python -m tools.dsplift.test_panel
uv run python -m tools.dsplift.osc_panel
uv run python -m tools.dsplift.test_osc_panel
```

## Building and checking

The generic sample fixture lacks the DN2 bank and measures a silent block.
Wavetone and Swarmer use the oscillator bank in the rig. XFADE needs a
sounding sample to exercise the stretch search. Reserve 11,000 instructions
per voice for each of those three machines. The measured oscillator
peaks were 10,138 and 10,112 instructions. Reapply the allowance
after each generic check and before packing.

```sh
set -e
for synth in fm-tone fm-drum wavetone swarmer xfade
do
  mise run module:check -- "tkt/$synth" --device dt2
done
node_modules/.bin/vitest run --config vitest.host.config.ts --project module-rig \
  modules/machine/tkt/wavetone/tests/osc.rig.test.ts \
  modules/machine/tkt/xfade/tests/rig.rig.test.ts
for synth in wavetone swarmer xfade
do
  dist/patchkit/patchkit uses set --id "tkt/$synth" --device dt2 --dsp-cost-voice 11000
done
for synth in fm-tone fm-drum wavetone swarmer xfade
do
  mise run module:pack -- "tkt/$synth" --device dt2
done
```

For coupled tests point `DIGI_RUNTIME_MODULES` at the directory containing
the `dt2/` artifacts for all five modules and both services. Use the matching
local system package and DT2 emulator. The combined test assigns each
machine to a track and checks a 4/3/3/3/3 allocation, then plays all 16
notes on XFADE. It compares the allocator with the DSP voice masks and
times changes to XFD, START and SPEED from the first scheduled edit in
each direction. The harness pauses the emulator to enqueue the entire
burst, then steps the firmware to sample the changes every 5 ms. It also
checks for dropped audio blocks, stalled heartbeats and stuck gates.

Set `DIGI_ALL_TRACKS=1` for a separate run of the combined test with
XFADE on track 1 and the four synths repeated across tracks 2–16. This
case holds the 16 panel trigs. The default test project routes MIDI to
only eight distinct tracks. External controllers need their own channel
assignments to address more tracks. The voice pool is independent of
the receive channel configuration.

The panel tests use the same five machines when `DIGI_ALL_SYNTHS` is set.
Omit that flag to compare the smaller selections. The selection test also
checks switching between those selections without a firmware update.

```sh
(
  cd tests/regression
  DIGI_ALL_SYNTHS=1 DIGI_DEVICE=dt2 DIGI_EMU_DSP=sharc DIGI_PATCHKIT_LIVE=1 \
    ../../node_modules/.bin/vitest run --project runtime \
      fm-panel.device.test.ts oscillator.device.test.ts \
      synth-combined.device.test.ts synth-selection.device.test.ts
)
```

## What the comparisons establish

- The rig runs each voice against the original code before Digitakt track
  processing. See [Tone](fm-tone/README.md), [Drum](fm-drum/README.md) and
  the [oscillator rig](wavetone/tests/osc.rig.test.ts). Each oscillator has
  24 note and parameter combinations, including fractional pitches and both
  ends of the MIDI range. The rig compares the parameter block and six
  32-sample blocks per case at a fixed gain.
- The coupled runs compare 62 FM stereo recordings and a default note for
  each oscillator. The two instruments process the voice differently. The
  resulting stereo samples differ. See the [FM measurements](../../../docs/findings/185-dt2-fm-ab-results.md)
  for timing, level, spectral differences and residuals.
- The C renderer tests compare 2,478 FM and 984 oscillator states against
  the original control area (x 17–123, y 11–63). These include 79 active
  Wavetone and Swarmer edits. The coupled tests compare 48 actual DT2
  frames, covering four settings on each of 12 pages. The DT2 still draws
  the header and margins and schedules redraws. The comparisons establish
  pixel equality at sampled states. They do not cover every fine position
  or prove identical animation timing.
- Each machine holds 16 simultaneous notes through 96 turns in each
  direction across three encoders. The tests check DSP slot initialization,
  parameter changes, gate release, audio blocks and heartbeat stalls.
  These are emulated timings. Physical encoder latency remains unmeasured.

## Reading the encoder test

Each burst sends four counts to each of three knobs every 10 ms for
320 ms. The test enqueues the burst with guest execution paused, then
steps the firmware and samples the parameter words every 5 ms. Three
different times matter.

- `first` measures when each parameter first moves in the requested
  direction. The synth tests read DSP words. XFADE reads the Sound
  parameters so a deferred change to the loop start can be measured
  independently of when the playhead wraps.
- `crossing` measures when all three parameters have moved past their
  values at the start of the burst. A final packet from the previous
  burst can still be applied after the user reverses direction. Reversal
  also resets the stock encoder acceleration. This measures the cost of
  undoing that overshoot.
- `drain` runs from the last scheduled input to the firmware taking the
  last packet. A short drain time alone says little about responsiveness.

For XFADE the timing checks allow two 30 Hz display frames for a reversal
and one additional frame on the first turn after rest. The stock encoder
filter absorbs initial counts (finding 122). The test separately requires
the previous position to be crossed in under 200 ms. These limits detect
regressions in this workload. They are not a guarantee of imperceptible
latency.
