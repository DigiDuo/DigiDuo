// tkt/fm-tone: the Digitone II 1.12 FM TONE voice on the Digitakt II machine contract (<dk/gen/machine.h>), finding 176.
//
// This file is the adapter only. The voice itself (voice init, per-block setup, engine, the 2x decimator, powf, the divides) is the DN2's
// own DSP code, LIFTED at build time from the user's DN2 image by tools/dsplift (manifest tools/dsplift/manifests/fm-tone.json) into
// out/dsplift/fm-tone.dko.json, which module.toml merges into this object (`merge`). Nothing lifted is in this repository.
//
// Per voice and block, as the DN2 runs it (findings 168, 171): the slot words of the track's parameter block (fm_tone_params.inc) are
// unpacked into the DN2 float parameter struct the way the DN2 unpack does it (`0x1c29ac`, below; the RTOB split through the lifted divide
// `0xb8b4dc`), the note goes into the voice record (8.8), the trigger as the DN2's setter (`0x1c4e3c`) leaves it at note-on, the
// release as byte +0x226 when the gate falls; then setup (`0x1c4f04`, R12 = BPM), the MIX reset (`0x1c4e5c`) in a note-on block,
// engine (`0x1c54c7`, 64 samples at 96 kHz) and the
// decimator (`0xb82728`, 32 samples at 48 kHz) write the block, and the output gain x 0.47974 (0x3ef59fe5): the DN2's voice gain x 1.5849
// (`0x1c949b`, 0x3fcade01, +4.0 dB, applied to every DN2 voice before its amp and filter) less the 10.38 dB by which the DT2 chain after the
// machine is louder than the DN2's at the same AMP VOL (finding 185 section 3, median of 1,815 cases), so that the DT2's default track
// settings (VOL 0x6e00) give the DN2's level and stay out of the DT2 chain's soft clip (finding 188 M4, 190). One multiply as before: the
// lifted voice up to the decimator is the DN2's bit for bit; the rig's reference applies the same constant (tools/dsplift/voice_ref.py).
// The DT2 chain (stock filter, amp, sends) takes it from here.
//
// Calls into the lifted code use the C convention (sdk/dsp/contract/call.inc). It assumes M5 = M13 = 0, M6 = M14 = 1, M7 = M15 = -1,
// L0-L5 = 0 and the RND32 rounding of MODE1, which the DT2 voice adapter pins for every routine (finding 45); the DN2 runs this code in
// the same voice context (MODE1 0x39011cf8 on both devices, finding 45 section 3). It writes no never_write register. Of the module
// contract's keep registers it clobbers I13 and M12 (its kernels' scratch): both are saved in the voice's state around the calls; the
// C code restores MODE1, I6 (RFRAME), S0 and its callee-saved registers itself.
//
// State per voice (FMT_ST_BYTES; never cleared at note-on: the DN2 keeps the record across notes; zeroed when the track first plays a note
// after the module loads, as the DN2 record is zero at boot): the DN2 voice record (0x240 bytes, R4 of setup and engine), the float
// parameter struct (0x234 bytes, R8), the decimator's 18 words, then the adapter's words.

#include "dk_machine.inc"
#include "call.inc"
#include "fm_tone_params.inc"

// word offsets in the state
#define FMT_ST_REC 0
#define FMT_ST_STRUCT 0x90
#define FMT_ST_DECIM 0x11d
#define FMT_ST_INIT 0x12f
#define FMT_ST_GATE 0x130
#define FMT_ST_I13 0x131
#define FMT_ST_M12 0x132
// the block's FMT_PB_W_LIVE and address at this voice's last unpack (a voice may play another track's note next)
#define FMT_ST_PGEN 0x133
#define FMT_ST_PBLK 0x134
// 1 from the note-on to the render of its block: the DN2's MIX reset runs in that render
#define FMT_ST_MIXR 0x135
// core/dsp-voice's block count (`_dv_diag` word 0) at this voice's last render; 0: never rendered since the state was zeroed
#define FMT_ST_BEAT 0x136
// the byte addresses of the struct and of the decimator state (the lifted calls' arguments), set by the first-use init
#define FMT_ST_SB 0x137
#define FMT_ST_DB 0x138
// the byte address of the voice's track's parameter block (`_dk_ext_param`), set at each note-on and by the first-use init
#define FMT_ST_PB 0x139
#define FMT_ST_BYTES 0x4e8
// byte offsets of the struct and the decimator state (arguments of the lifted calls)
#define FMT_STRUCT_B 0x240
#define FMT_DECIM_B 0x474
// record words
#define FMT_REC_TRIG 0x89
#define FMT_REC_NOTE 0x8a
// operator k (0 C, 1 A, 2 B1, 3 B2) at record word 3 + 0x21 k: the u24 phase at +2, its increment per 96 kHz sample at +3 (finding 168 section 3)
#define FMT_OP_PH(k) (5 + 0x21 * (k))
#define FMT_OP_INC(k) (6 + 0x21 * (k))

.SECTION/PM seg_pmco;
.GLOBAL _fm_tone_render;
.GLOBAL _fm_tone_note_on;
.EXTERN _fmt_voice_init;
.EXTERN _fmt_setup;
.EXTERN _fmt_mix_reset;
.EXTERN _fmt_engine;
.EXTERN _fmt_decim;
.EXTERN _udiv;
.EXTERN _dv_diag;

// The parameter block of the input's track (I2 = the voice input) into the state. Clobbers R0, R1.
#define FMT_PBADDR \
    R0 = DM(DK_IN_W_TRACK, I2); \
    R0 = FEXT R0 BY 0:4; \
    R1 = FMT_PB_BYTES; \
    R0 = R0 * R1 (SSI); \
    R1 = _dk_ext_param; \
    R0 = R0 + R1; \
    DM(FMT_ST_PB, I3) = R0;

// The voice's first use since the state was zeroed: the DN2 boot init of the record and the struct (`0x1c4e78`: default struct, operators,
// rates, 440 Hz); I3 = the state. Clobbers what a C call clobbers.
#define FMT_INIT(DONE, RET) \
    R0 = DM(FMT_ST_INIT, I3); \
    R0 = PASS R0; \
    IF NE JUMP DONE; \
    R4 = I3; \
    R0 = FMT_STRUCT_B; \
    R8 = R4 + R0; \
    DK_CALL(_fmt_voice_init, RET); \
    R0 = 1; \
    DM(FMT_ST_INIT, I3) = R0; \
    R4 = I3; \
    R0 = FMT_STRUCT_B; \
    R1 = R4 + R0; \
    DM(FMT_ST_SB, I3) = R1; \
    R0 = FMT_DECIM_B; \
    R1 = R4 + R0; \
    DM(FMT_ST_DB, I3) = R1; \
    FMT_PBADDR \
DONE:

_fm_tone_render:
    I3 = R4;                              // the state
    I2 = R8;                              // the voice input
    MODIFY(I7, -1) (NW);                  // the word at I7 is the caller's: the C calls push from the next one down
    DM(FMT_ST_I13, I3) = I13;
    DM(FMT_ST_M12, I3) = M12;
    FMT_INIT(_fmt_r_inited, _fmt_r_init_ret);
    // the track's parameter block; R5 = its address
    R5 = DM(FMT_ST_PB, I3);               // (the note-on's track: a voice keeps it to the next note-on)
    I1 = R5;
    R0 = DM(_dv_diag);                    // this block's count: the voice renders in it
    DM(FMT_ST_BEAT, I3) = R0;
    // the note in 8.8 (semitones << 8), as the DN2 writes it (`0x1c908f`: trunc(pitch x 256)); the setup reads the low halfword of
    // record word 0x8a as a short word and shifts it by 8 itself (`0x1c4f48`, finding 185 section 4.1). The DT2 pitch has the tune
    // folded in. (These four between the write of I1 and its first use.)
    R2 = DM(DK_IN_W_PITCH, I2);
    DM(FMT_REC_NOTE, I3) = R2;
    R0 = DM(FMT_PB_W_LIVE, I1);
    R0 = PASS R0;
    IF EQ JUMP _fmt_r_default;            // not written yet: the voice init's default struct stays, 120 BPM
    I4 = R5;
    R1 = DM(FMT_ST_PGEN, I3);
    R2 = DM(FMT_ST_PBLK, I3);
    // The struct words 0..38 are a function of the block's halfwords only (setup and engine do not write them): unpacked once per
    // generation and block in each voice: a voice keeps its own struct and the generation and block of its last unpack (finding 188 L8: with
    // several voices on a track each voice unpacks a new generation once).
    COMP(R0, R1);
    IF NE JUMP _fmt_r_unpack;
    COMP(R5, R2);
    IF EQ JUMP _fmt_r_unpacked;
_fmt_r_unpack:
    DM(FMT_ST_PGEN, I3) = R0;
    DM(FMT_ST_PBLK, I3) = R5;
    // ---- the DN2 unpack of FM TONE (type 0, `0x1c29ac..0x1c2ad3`): slot halfwords to struct words 0..38 (finding 176 section 3.4) ----
    // Each struct word gets the value the DN2 unpack gives it, by exact operations (D13, finding 180 section 4): a halfword h moved to
    // the top of a word (h << 16, or the word with its low half cleared) is h * 65536, which FLOAT converts exactly; BY -31 gives
    // h / 32768 (the DN2's float(h) BY -15) and BY -16 gives float(h) (the switches). The RTOB split divides by 19 with a multiply
    // ((i * 55189) >> 20 is i div 19 for every i < 65536, as the DN2's divide `0xb8b4dc` gives it: both checked for all 65536 values).
    // I4 reads the block's words in order, R0 holds the current one; I0 points at struct word 19, so word n is at offset n - 19.
    R1 = I3;
    R2 = 0x28c;                            // bytes of struct word 19: 4 * (FMT_ST_STRUCT + 19)
    R1 = R1 + R2;
    I0 = R1;
    R12 = 16;
    R13 = 0xffff0000;
    R14 = -31;
    R0 = DM(I4, M6);                       // word 0: ALGO, RTOC
    R11 = -16;
    R10 = -2;
    R9 = 55189;
    // w0 = clamp(ALGO >> 8, 0, 7) / 7: x / 7 as the DN2 forms it, x * (1/7) and one correction step; w1 = RTOC >> 8
    R1 = LSHIFT R0 BY R12;
    R1 = ASHIFT R1 BY -24;
    R2 = ASHIFT R0 BY -24, R0 = DM(I4, M6);   // word 1: RTOA, RTOB
    R3 = R3 - R3, DM(-18, I0) = R2;
    R1 = MAX(R1, R3);
    R3 = 7;
    R1 = MIN(R1, R3);
    F5 = FLOAT R1;
    R3 = 0x3e124925;                       // 1/7
    F15 = F5 * F3;
    R1 = 0x40e00000;                       // 7.0
    F2 = F15 * F1;
    F2 = F2 - F5;
    F2 = F2 * F3;
    F15 = F15 - F2;
    // w2 = RTOA >> 8; RTOB: i = (raw >> 1) & 0xffff, w3 = min(i div 19, 18), w4 = i mod 19
    R1 = LSHIFT R0 BY R12;
    R1 = ASHIFT R1 BY -24;
    R2 = ASHIFT R0 BY -17, R0 = DM(I4, M6);   // word 2
    R2 = FEXT R2 BY 0:16;
    R3 = R2 * R9 (UUI), DM(-17, I0) = R1;
    R3 = LSHIFT R3 BY -20;
    R4 = 19;
    R4 = R3 * R4 (SSI), DM(-19, I0) = R15;
    R5 = 18;
    R3 = MIN(R3, R5);
    R2 = R2 - R4, DM(-16, I0) = R3;        // R2 = w4, stored by the next step
// A word of two plain halfwords: the low one to struct word OA (scale SA), the high one to OB (scale SB); stores the pending R2 at
// OPREV first and leaves OB's value in R2, loads the next word into R0.
#define FMT_PAIR(OPREV, OA, SA, OB, SB) \
    R1 = LSHIFT R0 BY R12, DM(OPREV, I0) = R2; \
    R2 = R0 AND R13, R0 = DM(I4, M6); \
    F1 = FLOAT R1 BY SA; \
    F2 = FLOAT R2 BY SB, DM(OA, I0) = R1;
    FMT_PAIR(-15, -14, R14, -13, R14)      // word 2: slots 29, 30 -> w5, w6
    FMT_PAIR(-13, -12, R14, -11, R14)      // word 3: slots 31, 32 -> w7, w8
    // word 4: w27 = (PHRT >> 8) / 4; slot 34 is read by nothing
    R1 = LSHIFT R0 BY R12, R0 = DM(I4, M6);
    R1 = ASHIFT R1 BY -24;
    F2 = FLOAT R1 BY R10, DM(-11, I0) = R2;
    FMT_PAIR(8, -10, R14, -9, R14)         // word 5: slots 35, 36 -> w9, w10
    FMT_PAIR(-9, -8, R14, -7, R14)         // word 6: slots 37, 38 -> w11, w12
    FMT_PAIR(-7, -6, R14, -5, R14)         // word 7: slots 39, 40 -> w13, w14
    FMT_PAIR(-5, -4, R14, -3, R14)         // word 8: slots 41, 42 -> w15, w16
    FMT_PAIR(-3, 5, R14, 6, R11)           // word 9: slots 43, 44 -> w24, float(ATRG) w25
    FMT_PAIR(6, 7, R11, 9, R14)            // word 10: slots 45, 46 -> float(ARST) w26, w28
    FMT_PAIR(9, 10, R11, 11, R11)          // word 11: slots 47, 48 -> float(BTRG) w29, float(BRST) w30
    // word 12: slot 49 is read by nothing; slot 50 -> w31
    R2 = R0 AND R13, DM(11, I0) = R2;
    F2 = FLOAT R2 BY R14, R0 = DM(I4, M6);
    FMT_PAIR(12, 13, R14, 14, R14)         // word 13: slots 51, 52 -> w32, w33
    FMT_PAIR(14, 15, R14, 16, R14)         // word 14: slots 53, 54 -> w34, w35
    FMT_PAIR(16, 17, R14, 18, R14)         // word 15: slots 55, 56 -> w36, w37
    FMT_PAIR(18, 19, R14, -2, R14)         // word 16: slots 57, 58 -> w38, w17
    FMT_PAIR(-2, -1, R14, 0, R14)          // word 17: slots 59, 60 -> w18, w19
    FMT_PAIR(0, 1, R14, 2, R14)            // word 18: slots 61, 62 -> w20, w21
    FMT_PAIR(2, 3, R14, 4, R14)            // word 19: slots 63, 64 -> w22, w23 (loads word 20, slot 65, read by nothing)
    DM(4, I0) = R2;
_fmt_r_unpacked:
    // the tempo for the setup (R12 = BPM), 120 until the block says otherwise. The tempo word is the seam of stage S4: its writer puts the
    // sequencer's tempo there (dk_machine_tempo() / 120 as a float).
    R12 = DM(FMT_PB_W_BPM, I1);
    R12 = PASS R12;
    IF NE JUMP _fmt_r_note;
_fmt_r_default:
    R12 = 0x42f00000;                     // 120.0
_fmt_r_note:
    // the release: the gate fell since the last block: byte +0x226 for this block (the engine clears it at the block's end)
    // (the gate is 0 or 1, as core/dsp-voice and the note-on write it: it fell when the old one minus the new one is positive)
    R0 = DM(DK_IN_W_GATE, I2);
    R1 = DM(FMT_ST_GATE, I3);
    DM(FMT_ST_GATE, I3) = R0;
    R1 = R1 - R0;
    IF LE JUMP _fmt_r_held;
    R0 = DM(FMT_REC_TRIG, I3);
    R1 = 0x10000;
    R0 = R0 OR R1;
    DM(FMT_REC_TRIG, I3) = R0;
_fmt_r_held:
    // setup (R12 = BPM, above), engine, decimator
    R4 = I3;
    R8 = DM(FMT_ST_SB, I3);
    DK_CALL(_fmt_setup, _fmt_r_setup_ret);
    // The DN2's MIX ramp reset `0x1c4e5c` (record w0x88 = struct w8 x 0.3162), once per note, in the note's first block after the
    // setup (finding 181 section 4). The engine ramps the X/Y gain over its block from w0x88 to struct w8 x 0.3162 and stores that
    // target in w0x88 at the block's end, so the reset counts only before the first render of a note: without it a note ramps from the
    // gain where the voice's last block left it (0 after the voice init).
    R0 = DM(FMT_ST_MIXR, I3);
    R0 = PASS R0;
    IF NE JUMP _fmt_r_mixr;
_fmt_r_mixr_done:
    R4 = I3;
    R8 = DM(FMT_ST_SB, I3);
    R12 = _fmt_eout;
    DK_CALL(_fmt_engine, _fmt_r_engine_ret);
    R4 = DM(FMT_ST_DB, I3);
    R8 = _fmt_eout;
    R12 = DM(DK_IN_W_OUT, I2);
    DK_CALL(_fmt_decim, _fmt_r_decim_ret);
    // the output gain, sample x 0.47974 (the DN2's x 1.5849 of `0x1c949b` less 10.38 dB, above): read ahead through I12 on the PM bus, write behind through I1, one sample an
    // instruction (L12 is a keep register: linear for the loop, restored after it)
    R3 = L12;
    L12 = 0;
    R0 = DM(DK_IN_W_OUT, I2);
    I12 = R0;
    I1 = R0;
    R1 = 0x3ef59fe5;
    NOP;
    R0 = PM(I12, M14);
    F2 = F0 * F1, R0 = PM(I12, M14);
    LCNTR = DK_BLOCK - 2, DO _fmt_r_gain UNTIL LCE;
_fmt_r_gain: F2 = F0 * F1, DM(I1, M6) = R2, R0 = PM(I12, M14);
    F2 = F0 * F1, DM(I1, M6) = R2;
    DM(I1, M6) = R2;
    L12 = R3;
    I13 = DM(FMT_ST_I13, I3);
    MODIFY(I7, 1) (NW);
    M12 = DM(FMT_ST_M12, I3);
    R0 = DK_OK;
    JUMP (M13, I13);

// R0 = FMT_ST_MIXR, not 0: this render is the note-on block's
_fmt_r_mixr:
    R0 = 0;
    DM(FMT_ST_MIXR, I3) = R0;
    R4 = I3;
    R8 = DM(FMT_ST_SB, I3);
    DK_CALL(_fmt_mix_reset, _fmt_r_mixr_ret);
    JUMP _fmt_r_mixr_done;

// Note-on: the DN2 trigger (`0x1c4e3c`: record bytes +0x224 = 0, +0x225 = 1); the engine starts the envelopes in the next render.
// Velocity is not used: the DN2 FM TONE ignores it too (finding 168 section 2), the amp applies it.
_fm_tone_note_on:
    I3 = R4;
    I2 = R8;
    NOP; NOP; NOP;
    R0 = I13;
    DM(FMT_ST_I13, I3) = R0;
    R0 = M12;
    DM(FMT_ST_M12, I3) = R0;
    MODIFY(I7, -1) (NW);
    FMT_INIT(_fmt_n_inited, _fmt_n_init_ret);
    FMT_PBADDR
    // The DN2 renders an idle FM TONE voice every block: its four operator phases move on by 64 increments a block while no note plays
    // (finding 185 section 2, 187 section 4). The DT2 dispatch renders no idle voice, so at the note-on the phases take the blocks this voice
    // did not render since its last render (u24 phases, the increments of that render; nothing for a voice never rendered).
    R0 = DM(_dv_diag);
    R1 = DM(FMT_ST_BEAT, I3);
    R1 = PASS R1;
    IF EQ JUMP _fmt_n_idle_done;
    R0 = R0 - R1;
    R1 = 1;
    R0 = R0 - R1;
    IF LE JUMP _fmt_n_idle_done;
    R0 = LSHIFT R0 BY 6;
    R2 = 0xffffff;
#define FMT_IDLE_OP(k) \
    R1 = DM(FMT_OP_INC(k), I3); \
    R1 = R0 * R1 (SSI); \
    R3 = DM(FMT_OP_PH(k), I3); \
    R3 = R3 + R1; \
    R3 = R3 AND R2; \
    DM(FMT_OP_PH(k), I3) = R3;
    FMT_IDLE_OP(0)
    FMT_IDLE_OP(1)
    FMT_IDLE_OP(2)
    FMT_IDLE_OP(3)
_fmt_n_idle_done:
    // the trigger as the DN2 note-on (`0x1c9c9d`, through `0x1c4e3c`) leaves the record: byte +0x224 = 0, +0x225 = 1, one word store,
    // bytes +0x226/+0x227 kept. The lifted `0x1c4e3c` (two byte stores through I4 and M6, a post-modify then a pre-modify) puts its
    // 1 at +0x226, the release byte, when it runs as a module on the DT2 emulator (and on the Python reference core): every note was
    // released in its first block. On the DN2 the envelopes start; the record then matches the DN2's block for block (finding 185
    // section 4.1).
    R0 = DM(FMT_REC_TRIG, I3);
    R1 = 0xffff0000;
    R0 = R0 AND R1;
    R1 = 0x100;
    R0 = R0 OR R1;
    DM(FMT_REC_TRIG, I3) = R0;
    R0 = 1;
    DM(FMT_ST_GATE, I3) = R0;
    DM(FMT_ST_MIXR, I3) = R0;             // the MIX reset in this block's render
    MODIFY(I7, 1) (NW);
    R0 = DM(FMT_ST_M12, I3);
    M12 = R0;
    R0 = DM(FMT_ST_I13, I3);
    I13 = R0;
    NOP; NOP; NOP;
    R0 = 0;
    JUMP (M13, I13);

.SECTION/DM seg_dmda;
.PKBSS _fmt_eout, 256;                    // the engine's 64 samples at 96 kHz, shared: voices render one after the other
// dk_machine_desc: magic, contract, n_params, voices, state_bytes, state_clear_bytes, max_call_depth, stack_bytes.
.GLOBAL _fm_tone_desc;
.VAR _fm_tone_desc = DK_MAGIC;
.VAR _fm_tone_desc1 = 513;                // DK_MACHINE_V1 | DK_MACHINE_GATE (an expression is not accepted here)
.VAR _fm_tone_desc2 = 6;                  // n_params: HARM, DTUN, FDBK, MIX, LEV A, LEV B (src/rows.c); the voice reads the parameter block
.VAR _fm_tone_desc3 = DK_MAX_VOICES;
.VAR _fm_tone_desc4 = FMT_ST_BYTES;
.VAR _fm_tone_desc5 = 0;
.VAR _fm_tone_desc6 = 2;
.VAR _fm_tone_desc7 = 512;
