# core/voice-pool

Optional. On the stock Digitakt II every track has one voice: a new note cuts the last one. With this adapter in the image, **SETTINGS > DIGIKIT > VOICES** sets each track's voices as on the Digitone II (TRACK 1 .. TRACK 16: DYN or 1 to 16; default DYN):

- **1 to 16** reserves that many of the 16 voices for the track: no other track uses or steals them, even while they are idle, and the track plays on them only (that many notes at once). Reservations never pass 16 in all: the menu's list stops a track at 16 less the other tracks' reservations (`TRACK n  MAX m`). VOICES 1 on every track is the stock Digitakt, frame for frame.
- **DYN**: the track plays on the voices no track reserves, shared with the other DYN tracks: a note takes a free one, else the oldest note that is releasing (Nina style; its own first), else the oldest held note (its own first). With no unreserved voice a DYN track plays no new note: the note is dropped (`vp_stats[3]`), no reserved voice is taken, the notes it already holds play on to their note-off.

A track at 4 or DYN plays chords from its trigs (NOT1..NOT4 and note lists), from held keys and from MIDI, each note with its own pitch and envelope. DT2 1.17 only; in no default patch set.

## How it works

The DSP plays block-frame slot k on its voice pair 2k, 2k+1; the block interrupt (vector 191) fills slot t from track t. The pool moves notes between slots on the ColdFire (`ports/fw/voice.toml`, `src/`):

- `cf.voice.hook.note_on` (`0x4002e4a0`) and `cf.voice.hook.note_off` (`0x4002e64c`) record every note event of the block (a trig's NOT2..NOT4 too, for a pool track).
- `cf.voice.hook.frame_end` (`0x4002f162`) runs the allocator (`src/pool.c`) on the finished frame. The slots each track reserves are worked out when `vp_voices` changes (`reserve`, exported as `vp_res`: 16 masks and the unreserved one): its home slot first, then the next slots after it that no reserving track's home is, going round (deterministic; a track's voices stay together). Each new note gets a slot of its set (a reserving track: its slots; DYN: the unreserved ones): at its count its own oldest releasing, else held, note; else the home slot when free, else the slot released longest ago, else the oldest releasing note (DYN: its own first), else the oldest held note (DYN: its own first); VOICES 1 always its home slot, as stock; releasing = the DSP reports its amp envelope still above -60 dB. A note that finds no slot is dropped, and its home slot does not play it either (its trig bits leave the stock frame); and every slot gets the words and the sound block of its track with the note's own pitch and velocity; the trig, release, filter trig, filter release and type-1 masks move with the slots. A slot that changes track is faded first: volume 0 for 2 blocks (1.3 ms), then the new note.
- `cf.voice.hook.rec_chord` (the recorder's `track_not_midi` call): a held chord records as one trig with NOT2..NOT4 on a pool track, as on a MIDI track.
- Note lists (`src/notes.c`): a trig's notes are its list in the pattern's note pool (out/runs/note-list): NOT1 absolute, the others `0x40` + semitones, each entry with its own velocity and length (`0xff`: the track's). A pool track plays every note of the list (`vp_note_on` keeps the trig's first entry, `vp_frame` walks the links), each at its own velocity and for its own length (the length table `cf.voice.data.len_table`); a note after NOT1 ends at its own length, not with the track's gate.
- `cf.voice.hook.rec_note` (the recorder's call, `src/rec.c`): on a pool track (an audio track at VOICES above 1) a note recorded on a step that holds a trig is added to its list with its own velocity (overdub: a bass played on a later pass joins the chord; the same note again sets its velocity); a step without a trig gets a new one from the stock recorder. A list holds up to 16 notes (`NL_MAX`); a 17th is dropped, as stock drops a fifth. A new entry carries entry 0's micro timing (the loader sorts a list by micro). When the pool (8192 entries per pattern) has no free entry the note is dropped and the list stays as it was.
- `cf.voice.hook.not_resize`, `cf.voice.hook.note_add_resize` and `cf.voice.hook.reset_notes` (`src/guard.c`): the NOTn setter (the recorder's NOT writes, a NOTn set) and the relative NOT1 edit (the NOTE knob on a held trig) resized every list to four; their resize now only pads a shorter list, so notes 5 to 16 stay (a stock list is four entries: there it is the stock resize). A trig reset (a cleared or new trig, the steps a held note passes in live recording) cuts the list to four first. The stock recorder on any other track keeps trigs of four as before. Copy and paste of a trig or a pattern, pattern reload, save and load move whole lists (stock).
- `cf.voice.hook.trig_vel_set` and `cf.voice.hook.trig_len_set` (TrigParameterSet::vfunc_17, a trig's VEL or LEN set to a value): when the notes of the trig differ, only NOT1 and the notes that follow it (its value or `0xff`) take the new value; a note with its own value keeps it. The relative edit (a knob turn) moves every note by the same amount (stock).
- Within one trig a track never takes more than its VOICES: the notes past the count are not played (`vp_stats[3]`), and other tracks' voices are left alone.
- A settings change while notes sound hangs nothing and does not click: a note keeps its slot until its note-off (which finds it wherever it is), and a track that now reserves a slot another track's note still holds takes it with the steal fade.
- `cf.voice.hook.rec_pass_clear` (the sequencer's step callback, `0x40062d78`, found by its words): in live recording a held note clears the trigs of the steps it passes; on a pool track it no longer does (a bass held under later chords leaves them), a VOICES 1 track keeps the stock clear. Explicit clears (grid, FUNC + NO, trig removal) are other paths and unchanged.
- `cf.voice.hook.rec_len` (the recorder's note-off, `vp_rec_len_shim` in `src/hooks.s`): on a pool track a released note's length goes to its own entry only, so each note of a trig keeps the length of its own key; a note that was not added (a full trig or pool) changes no length.
- While every slot holds its own track's latest note the frame is not touched: VOICES 1 everywhere (each track reserves its home slot) is the stock frame.

`voice_pool_ctl(track, val)` accepts 0 for DYN or 1–16 for a reservation.
The DIGIKIT menu stores 16 bytes under `voice/slots`. Missing, invalid or
obsolete settings leave all tracks in DYN. The total cannot exceed 16.

### Local Rust integration

The allocator and its host tests live in `src/rust/polyphony`. The local
copy is identical to the parent project's `Digitakt/polyphony` prototype.
Keep the crate inside the workspace so Nx can track its sources when packing
the firmware. The ColdFire build links the Rust decisions into this
adapter alongside the existing interrupt hooks. The host-only pool does not
run a second set of gates on the device.

- Rust derives reservation masks on edits and chooses slots on note-on.
  The interrupt supplies per-slot age, ownership, active gates and release
  state. The local build keeps own-track-first stealing and the two-block fade.
- The recorder decodes relative pitches before asking Rust which entry to
  overwrite or append. The stock recorder handles time and pattern storage.
- The frame still shadows every borrowed source before writing destinations.
  Each 96-byte sound now moves in groups of eight halfwords. Frame accesses
  stay volatile and require only the existing two-byte alignment.

Rebuild from the digikit worktree using its pinned toolchain and patchkit.
The menu belongs to the matching system package. Keep the pair together.

```sh
mkdir -p out/patch
mise run module:build -- core/voice-pool
mise run module:build -- core/digikit-menu
dist/patchkit/patchkit apply --firmware firmware/Digitakt_II_OS1.17.syx --set devtest -o out/patch/rust-voices.syx
pnpm nx:pilot run core/voice-pool:test-device--dt2
```

The controls test boots the local devtest roots with the SHARC emulator.
It verifies the DYN defaults, counts actual Rust selections and measures guest
instructions between frame entry and return. Encoder latency starts at input
injection and ends at the track write and corresponding DSP level movement.
Initial filter motion is reported separately. The burst schedules 32 pairs of
A and H turns 10 ms apart independently of UI progress. Drain time measures
the input queue only. The 67 ms regression limit allows two 30 Hz redraws
and is a local test threshold.

### Local emulator comparison

The DT2 1.17 emulator budgets 88,000 ColdFire instructions per audio block.
With DYN on all tracks and one stock sample track playing, the measured
median cost of the voice frame routine fell from 17,148 to 9,299 instructions
with all 16 slots held. The comparison used the same daemon, card setup and
input sequence on both firmware images. It includes the frame copy changes.

| Held notes | Build | Instructions per frame | Median track write | Median DSP response | Max DSP response |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | Previous | 2,784 | 28 ms | 34 ms | 38 ms |
| 1 | Rust | 2,683 | 28 ms | 34 ms | 37 ms |
| 16 | Previous | 17,148 | 28 ms | 34 ms | 37 ms |
| 16 | Rust | 9,299 | 28 ms | 34 ms | 37 ms |

Each row covers 24 continuous Level changes. Timing excludes the initial
movement after rest because the [stock encoder filter](../../../docs/findings/122-ui-surfaces-for-mods-dt2-1-17.md#encoder-filter-d)
can discard the first counts.
Both images needed four input groups to observe two consecutive writes in
the one-note warm-up and two groups with 16 voices. In the 64-event burst,
both queues drained within 2 ms of the last scheduled input. Neither run
missed an audio block during the sweeps or burst. These measurements use
guest time. Physical encoder and display latency remain unmeasured.

A separate XFADE run on the same Rust image checked 16 distinct pitches
before scheduling 32 groups of simultaneous Tune, Speed and Level turns at
10 ms intervals. All three sound parameters changed, every gate stayed held
and the audio missed no blocks. The input queue drained within 2 ms after
the last group. That check covers aggregate response. It does not establish
a separate latency for each turn in the burst.

A separate `coupled_ab.py` comparison ran `dt2-rec-play` for six seconds
per image with the same SHARC core. PCM matched byte for byte and neither
run missed a block. Host CPU seconds per audio second were 0.715 vs 0.787
for ColdFire (+10%) and 24.352 vs 24.343 for the DSP. This single pair
measures host work for the whole replay. It cannot predict hardware timing
or isolate the cost of the 16-note frame routine.

ANALOG (SETTINGS > DIGIKIT > ANALOG: ALL and TRACK 1..16, 0..127; ANALOG VOICES: per track 4, 5, 6 or 8 virtual voices, RR or BACKTRACK, or RANDOM) is voice component modelling after voicecomponentmodeling.com: each virtual voice has a fixed, curated set of component offsets (at 127: pitch up to about 35 cents, a key-tracking pitch error up to about 12.6 cents at five octaves, filter cutoff, filter envelope amount and times, amp envelope, level and drive up to about 14 knob steps) and a slow pitch drift of about 3 cents, all scaled linearly by ANALOG (36 gives what 127 gave before the 3.5x scale of 2026-12-05); 0 is the stock frame. RANDOM has no virtual voices: each note draws its own offsets, every one uniform within the span its parameter has over the eight profiles (a xorshift draw at the note-on; the drift as before). The offsets go into the slot's sound block (`src/analog.c`); the fine pitch is applied by the DSP hook to the voice's step.

## Include it

```sh
mise run patch -- --firmware firmware/Digitakt_II_OS1.17.syx \
  --modules core/runtime,core/rows,core/dyndsp,core/ui,core/voice-pool \
  -o out/patch/digikit-dt2-voices.syx
```

## Scope

- KEYBOARD: the stock keyboard is mono with a key stack (letting go of the latest key sends a note-on for the key held before it); on a pool track that key keeps its own voice.
- The sound parameters (knobs, p-locks, LFOs) are the track's: every voice of a track follows them. Only pitch and velocity are per note (the latest notes also follow the track's slide). A p-lock on a later trig changes the earlier notes still sounding.
- A voice that is not the track's home slot (a reserved one past the home, or a DYN track's) comes out of that slot's own channel in USB multi-track audio.
- A note-off of a muted track is dropped by the stock code before the hook: a key held while its track is muted keeps sounding until its length ends or the track plays again.
- PARA (SETTINGS > DIGIKIT > PARA, per track: OFF or ON; ON is TIME. The module still has TIME RTRG, DIST and DIST RTRG (modes 2..4, archived: the menu no longer offers them, a saved 2..4 loads as ON; `runtime/apps/digikit-menu/src/menu.c` `g_para_names` says how to offer them again)): a note over the pool pairs onto one of its track's voices as a second note with its own sample cursor, pitch and amp envelope, sharing the voice's filter and sends (Delia style), so 32 notes. Each note of a pair has the track's AMP envelope (ADSR or AHD, the values the voice gets, p-locks and LFOs included) from its own note-on to its own note-off: the DSP steps the stock envelope generator once per block for each note and ramps the note's gain to the level, before the two are mixed into the voice's filter (`src/dsp/para.s`; the voice loop's own envelope call leaves such a voice alone). A second note let go fades alone and gives its place to the next note once it is silent; the voice stays open until both envelopes have ended. TIME/DIST pick the voice of the latest note or the nearest in pitch, RTRG restarts the voice's envelopes. The second note plays at its own velocity (stock's 40 dB curve); velocity modulation of the filter or envelopes stays with the host voice. The filter envelope is the voice's (it releases with the first note). The DSP side is `src/dsp/para.s` (a retarget of the voice loop's sample render call and of its amp envelope call).

## Tests

`tests/voice-pool.device.test.ts` (`pnpm nx:pilot run core/voice-pool:test-device--dt2`): track 1 plays a 440 Hz sine and track 2 a 300 Hz sine from stock slots 1 and 2 (test/stock-pool); MIDI notes on channels 1 and 2. VOICES 1: mono, no slot moves. VOICES 4: a held C-E-G is three slots with their own pitch words and the three tones in the output; the same with three trig keys held in the KEYBOARD view. PARA amp envelopes: a second note's level over 950 ms against a stock note's with the same ADSR and AHD settings, a second note let go while the first sounds on, its place free for the next note, a second note held after the first. Every track DYN: 16 held notes fill the pool, track 2's note takes the oldest one after a fade (no sample step above the steady chord's), track 1's next note the next oldest; every note-off releases; with three of 16 held notes let go, new notes take the releasing slots, oldest first, and the held ones stay. A recorded chord plays back from its trig as three notes in one block; `tests/note-list.device.test.ts`: the pool facts, a bass overdubbed under a recorded chord keeps the chord with its own velocity and length (PCM levels and durations per note); a 16-note trig records, plays in one block, survives the stock NOTn setter, trig copy and paste, pattern reload, project save and load and pattern copy and paste; a cleared trig leaves no notes; a full pool drops the new note and keeps the lists; held chords of 6, 8, 12 and 16 notes record as one trig each and play back in one block. PARA with OVERDRIVE: a note that pairs onto a voice at a low level is never louder than the same note alone. A sequencer trig, a MIDI note and a key start alike. The DSP's cycles per block are read with no voice and with 16. Reservations: track 1 at 4 and track 2 at 2 play on their own slots only (`vp_res`), six notes of track 1 leave track 2's two alone; a DYN track with no unreserved voice drops its note (no start, no tone); a change of the reservations while eight notes sound takes their slots after the fade, without a click, and no note hangs. A saved `voice/slots` plan reaches the module at boot. A project with only the obsolete `voice/reserve` key starts with all tracks in DYN. The menu rows are host tested (`runtime/platform/ui/host/tests/menu.rs`, `voices_*`).

## NOTE EDIT

`src/edit.c`: in GRID RECORDING, hold a trig of an audio track and press KEYBOARD (stock: keyboard mode on its release, which ends grid recording; not run while the screen is open). A full-screen core/ui view lists the trig's notes (note, VEL, LEN; a value taken from the trig in brackets), UP/DOWN or DATA selects, knob A pitch, B velocity, C length (FUNC: 12, 10, 8 a detent), YES adds a note, FUNC + NO deletes, NO or letting go of the trig leaves. Every change writes the whole list with `nl_write` (pool full: nothing written, NOTE POOL FULL; 16 notes: MAX NOTES REACHED). The key poll starts at the DIGIKIT menu's first `voice_pool_ctl` call. Device test: `tests/note-edit.device.test.ts`.
