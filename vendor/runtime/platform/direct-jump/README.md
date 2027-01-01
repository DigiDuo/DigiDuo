# core/direct-jump

Optional. On the stock firmware a pattern picked while the sequencer plays waits for the end of the playing pattern and starts at step 1. With this adapter in the image and **SETTINGS > DIGIKIT > DIRECT JUMP** on, the pick switches on the next step and the new pattern goes on from the position the old one reached, as Direct Jump on the Analog Rytm. Off (the default) the change is the stock one. DT2 1.17 only; it is in no default patch set.

## How it works

The sequencer reads a step ahead. Changing the pattern pointer alone leaves the old step in the timed queue. The five hooks in `src/jump.s` and the queue handling in `src/boundary.c` work together inside vector 121 ([finding 161](../../../docs/findings/161-pattern-change.md)).

1. At `apply_test` save the advanced position before applying any pick. Accept a fresh request for a different pattern from the pattern ring, excluding song and stop requests. Send the program change only if stock has not already staged it.
2. At `start_load` and `reseat_tail` set up normal prefetch at the saved position modulo the destination length. In PER TRACK mode each track uses its own next position and length.
3. For the step about to sound, cancel pending sequenced trigs using the stock cancellation flag. Read the destination at the position before the advance, and queue its trigs and kit for this boundary. The stock queue retains ownership of cancelled events. A negative timing offset cannot move a replacement before the boundary.
4. At `read_begin` check once more for picks that arrived during the final tick. Reuse the change path and return via `tick_tail` to the regular reader. A second pick uses the original saved position even if the first pattern was shorter.

The switch is one byte of `.bss` (`dj_on`, off at every boot). `direct_jump_ctl(key, val)` (key 0) sets it; the image's info table has `direct_jump_info` = { `direct_jump_ctl`, version 1 }. The DIGIKIT menu (system package) finds the entry by name, shows the DIRECT JUMP toggle only when it is there, applies the saved key `seq/direct_jump` (one byte, 1 on) when the boot builds the SETTINGS list, and saves the key on every change.

## Include it

```sh
mise run patch -- --firmware firmware/Digitakt_II_OS1.17.syx \
  --modules core/runtime,core/rows,core/dyndsp,core/ui,core/direct-jump \
  -o out/patch/digikit-dt2-jump.syx
```

## Scope

- A chain (several patterns picked at once) jumps to its first pattern on the next step; the rest of the chain plays at the pattern ends, as stock. Song mode and a request that stops after the pattern keep the stock change. Picking the playing pattern changes nothing.
- Timing is relative to when the firmware receives the pick. Notes already delivered to the voice engine cannot be recalled.
- The kit follows the pattern as the stock change does (the kit-follow flags are the stock ones).
- A pattern's speed is taken one step after the change, as at a stock change (the first step of a 2x pattern after a 1x one lasts a 1x step).
- Not tested: song mode (left to the stock change: the request source must be the ring), chains, external clock, swing, hardware.

## Tests

`tests/direct-jump.device.test.ts`: the playing pattern, the global step and track 1's step are read where the firmware keeps them while it plays, and the trig reads of track 1 are probed (`cf.seq.fn.step_trig`). Off: the change comes at the end of the pattern, at step 0. On: at the next boundary, at the step after the last one played, and the next trigs come from the new pattern at that step. A PER TRACK pattern with a 5-step track 1 puts it at its old next step modulo 5. A card with `seq/direct_jump` = 1 boots with the switch on; YES on DIRECT JUMP turns it off and on. `tests/direct-jump-stress.device.test.ts` picks A/B rapidly (once a step, several a step, at random places in the step, the same pattern again, 16 against 12 steps, pattern 2 at 2x speed, PER TRACK) at 120 BPM and a higher measured tempo and checks that every pick is queued, track 1's steps and the global step are continuous, never past the length and one step apart in sequencer time, each unsuperseded pick takes effect at the next boundary, the last pick wins, and reports the tick interrupt's length. Device test because only the firmware shows it. The note timing test switches between an empty pattern and one with a trig on every step. It pairs voice starts with the step grid in both directions, including picks after the ordinary change check. The menu's row logic is host tested (`runtime/platform/ui/host/tests/menu.rs`, `direct_jump_*`).
