// tkt/fm-drum: the Digitone II 1.12 FM DRUM voice on the Digitakt II machine contract (<dk/gen/machine.h>), finding 178.
//
// This file is the adapter only. The voice itself (init, setup, trigger, engine, the seven algorithm bodies, kernels, envelopes, noise,
// transient player, filter, fold, powf, the divide, the noise seeding) is the DN2's own DSP code, LIFTED at build time from the user's DN2
// image by tools/dsplift (manifest tools/dsplift/manifests/fm-drum.json) into out/dsplift/fm-drum.dko.json, which module.toml merges into
// this object (`merge`). Nothing lifted is in this repository. The 32 transients (331,200 bytes of s16 PCM) are not in the object: the
// lift writes them beside it (out/dsplift/fm-drum.transients.wav), the module loads that file into pool entry 0 of its sample pool
// (src/module.c) and this adapter adds the entry's base to the 32 directory words of the lifted data (`_transients_dir`, byte offsets
// as the lift leaves them) before the first trigger that uses it.
//
// Per voice and block, as the DN2 runs a voice slot of type FM DRUM (findings 166, 177): the slot words of the track's parameter block
// (fm_drum_params.inc) are converted into the float array p[] the way the DN2 unpack does it (`0x1c3381`, below), once per track and
// generation; the note goes into record word 0xb6 (8.8); then setup (`0x1c731a`), the trigger (`0x1c71c5`) in the block after the note-on
// (the DN2 calls it after the setup of the block that carries the trig bit), and the engine (`0x1c778b`, 32 samples at 48 kHz, no
// decimator) write the block; the output gain x 0.47974 (0x3ef59fe5) is the DN2's voice gain x 1.5849 (`0x1c949b`, 0x3fcade01, +4.0 dB,
// applied to every DN2 voice buffer before its chain) less the 10.38 dB by which the DT2 chain is louder than the DN2's at the same AMP VOL
// (finding 185 section 3), so that the DT2's default track settings give the DN2's level (finding 188 M4, 190); the rig's reference applies
// the same constant (tools/dsplift/voice_ref.py `gain`). The DT2 chain (stock filter, amp with its velocity curve, sends)
// takes it from here. FM DRUM has no release: the gate is not used.
//
// Calls into the lifted code use the C convention (sdk/dsp/contract/call.inc). It assumes M5 = M13 = 0, M6 = M14 = 1, M7 = M15 = -1,
// L0-L5 = 0 and the RND32 rounding of MODE1, which the DT2 voice adapter pins for every routine (finding 45); it writes no never_write
// register. Of the keep registers it clobbers I13 and M12: both are saved in the voice's state around the calls.
//
// State per voice (FMD_ST_BYTES; never cleared at note-on: the DN2 keeps the record across notes; zeroed when the track first plays a note
// after the module loads, as the DN2 record is zero at boot): the DN2 voice record (0x2e8 bytes, R4 of every call), then the adapter's
// words. p[] is per track (`_fmd_p`), shared by the voices of the track; `_fmd_pdef` is the default p[] the voice init writes.

#include "dk_machine.inc"
#include "call.inc"
#include "dsp/sample/bank.inc"
#include "dsp/sample/pool.inc"
#include "fm_drum_params.inc"

// word offsets in the state
#define FMD_ST_INIT 0xba
#define FMD_ST_TRIG 0xbb
#define FMD_ST_I13 0xbc
#define FMD_ST_M12 0xbd
#define FMD_ST_EPOCH 0xbe
#define FMD_ST_BYTES 0x300
// record words
#define FMD_REC_SEED 0x9b
// bytes 0x2bc, 0x2bd: the two transient streams play (1)
#define FMD_REC_TPLAY 0xaf
#define FMD_REC_NOTE 0xb6
// the transient file in pool entry 0: mono PCM16, 165,600 frames
#define FMD_TR_FRAMES 165600
#define FMD_TR_DIR 32

.SECTION/PM seg_pmco;
.GLOBAL _fm_drum_render;
.GLOBAL _fm_drum_note_on;
.EXTERN _fmd_init;
.EXTERN _fmd_setup;
.EXTERN _fmd_trigger;
.EXTERN _fmd_engine;
.EXTERN _noise_seed;
.EXTERN _transients_dir;

// One slot halfword, sign extended into R0: the low (even k) or high (odd k) half of word J of the block (I1).
#define FMD_LO(J) \
    R0 = DM(J, I1); \
    R0 = LSHIFT R0 BY 16; \
    R0 = ASHIFT R0 BY -16
#define FMD_HI(J) \
    R0 = DM(J, I1); \
    R0 = ASHIFT R0 BY -16
// p[P] (I0) = R0 / 32512 (F13 = 1/32512, `0x38010204`), R0 / 32768 (R14 = -15) or float(R0), as the DN2 forms them
#define FMD_D(P) \
    F0 = FLOAT R0; \
    F0 = F0 * F13; \
    DM(P, I0) = R0
#define FMD_B(P) \
    F0 = FLOAT R0 BY R14; \
    DM(P, I0) = R0
#define FMD_F(P) \
    F0 = FLOAT R0; \
    DM(P, I0) = R0
// p[P] = R0 / D with the DN2's correction step: q = x (1/D), q - (q D - x) (1/D); R1 = 1/D, R2 = D
#define FMD_C(P) \
    F3 = FLOAT R0; \
    F4 = F3 * F1; \
    F5 = F4 * F2; \
    F5 = F5 - F3; \
    F5 = F5 * F1; \
    F4 = F4 - F5; \
    DM(P, I0) = R4

_fm_drum_render:
    I3 = R4;                              // the state
    I2 = R8;                              // the voice input
    NOP; NOP; NOP;
    R0 = I13;
    DM(FMD_ST_I13, I3) = R0;
    R0 = M12;
    DM(FMD_ST_M12, I3) = R0;
    // two words of our own below the caller's: the lifted calls push from the lower one down, and the engine reads its sample count
    // from the upper one (DM(I6 + 1) of its frame, the caller's stack argument)
    MODIFY(I7, -2) (NW);
    R0 = DK_BLOCK;
    DM(1, I7) = R0;
    R0 = DM(FMD_ST_INIT, I3);
    R0 = PASS R0;
    IF NE JUMP _fmd_r_inited;
    // ---- the voice's first use since the state was zeroed: the DN2 boot init of the record (`0x1c7069`), with the noise seeds the DN2
    // boot loop gives voice slot v = the track (finding 177 section 3: the loop inits four machines per slot, and each FM DRUM seed pair
    // is the 3rd and 4th of the slot's six draws of the global LCG). `_fmd_seeds` holds the 16 pairs, drawn once before any init draws.
    R0 = DM(_fmd_seeded);
    R0 = PASS R0;
    IF NE JUMP _fmd_f_seeded;
    R0 = 1;
    DM(_fmd_seeded) = R0;
    R0 = _fmd_seeds;
    I5 = R0;
    R5 = 16;
_fmd_f_slot:
    R4 = _fmd_seedbuf;
    DK_CALL(_noise_seed, _fmd_f_s1);       // WAVETONE's pair
    R4 = _fmd_seedbuf;
    DK_CALL(_noise_seed, _fmd_f_s2);       // FM DRUM's
    R0 = _fmd_seedbuf;
    I4 = R0;
    NOP; NOP; NOP;
    R0 = DM(0, I4);
    DM(I5, 1) = R0;
    R0 = DM(1, I4);
    DM(I5, 1) = R0;
    R4 = _fmd_seedbuf;
    DK_CALL(_noise_seed, _fmd_f_s3);       // SWARMER's
    R5 = R5 - 1;
    IF NE JUMP _fmd_f_slot;
_fmd_f_seeded:
    R4 = I3;
    R8 = _fmd_pdef;                       // the init writes its default p[] there (the same words for every voice)
    DK_CALL(_fmd_init, _fmd_f_init);
    R0 = DM(DK_IN_W_TRACK, I2);
    R1 = 15;
    R0 = R0 AND R1;
    R0 = LSHIFT R0 BY 3;                  // 8 bytes a pair
    R1 = _fmd_seeds;
    R0 = R0 + R1;
    I5 = R0;
    NOP; NOP; NOP;
    R0 = DM(0, I5);
    DM(FMD_REC_SEED, I3) = R0;
    R0 = DM(1, I5);
    DM(FMD_REC_SEED + 1, I3) = R0;
    R0 = 1;
    DM(FMD_ST_INIT, I3) = R0;
_fmd_r_inited:
    // the track's parameter block (I1) and p[] (R9, kept by the C calls)
    R0 = DM(DK_IN_W_TRACK, I2);
    R1 = 15;
    R8 = R0 AND R1;                       // the track
    R1 = FMD_PB_BYTES;
    R0 = R8 * R1 (SSI);
    R1 = _dk_ext_param;
    R0 = R0 + R1;
    I1 = R0;
    R0 = LSHIFT R8 BY 7;                  // 128 bytes of p[] a track
    R1 = _fmd_p;
    R9 = R0 + R1;
    I0 = R9;
    R0 = LSHIFT R8 BY 2;
    R1 = _fmd_pgen;
    R0 = R0 + R1;
    I4 = R0;
    NOP;
    R0 = DM(FMD_PB_W_LIVE, I1);
    R0 = PASS R0;
    IF EQ JUMP _fmd_r_default;            // not written yet: the voice init's default p[]
    R1 = DM(0, I4);
    COMP(R0, R1);
    IF EQ JUMP _fmd_r_unpacked;           // this generation is converted (by any voice of the track)
    DM(0, I4) = R0;
    // ---- the DN2 unpack of FM DRUM (type 2, `0x1c3381..0x1c34ee`): slot halfwords to p[], operation for operation ----
    R13 = 0x38010204;                     // 1/32512
    R14 = -15;                            // / 32768
    FMD_LO(0);  FMD_B(0);                 // slot 25 TUNE
    FMD_HI(0);  FMD_D(1);                 // 26 STIM
    FMD_LO(1);  FMD_D(2);                 // 27 SDEP
    FMD_HI(1);  FMD_D(6);                 // 28 FOLD
    FMD_HI(2);  FMD_D(5);                 // 30 FDBK
    FMD_LO(3);  FMD_B(7);                 // 31 OP.C
    FMD_HI(3);  FMD_B(8);                 // 32 OP.AB
    FMD_LO(4);  FMD_D(9);                 // 33 DEC A
    FMD_HI(4);  FMD_D(10);                // 34 END A
    FMD_LO(5);  FMD_B(11);                // 35 RATIO A
    FMD_HI(5);  FMD_D(12);                // 36 MOD A
    FMD_LO(6);  FMD_D(13);                // 37 DEC B
    FMD_HI(6);  FMD_D(14);                // 38 END B
    FMD_LO(7);  FMD_B(15);                // 39 RATIO B
    FMD_HI(7);  FMD_D(16);                // 40 MOD B
    FMD_LO(8);  FMD_D(19);                // 41 BODY HOLD
    FMD_LO(9);  FMD_D(24);                // 43 BASE
    FMD_HI(9);  FMD_D(25);                // 44 WDTH
    FMD_LO(10); FMD_D(26);                // 45 N.DEC
    FMD_HI(10); FMD_D(29);                // 46 N.LEV
    FMD_LO(11); FMD_D(22);                // 47 T.LEV
    FMD_HI(11); FMD_D(17);                // 48 BODY DEC
    FMD_LO(12); FMD_D(18);                // 49 BODY LEV
    FMD_HI(12); FMD_B(20);                // 50 PH.C
    FMD_LO(13); FMD_F(31);                // 51 N.RST (0 or 256.0)
    FMD_HI(13); FMD_F(30);                // 52 N.RM
    FMD_LO(14); FMD_D(27);                // 53 N.HLD
    FMD_HI(14); FMD_B(28);                // 54 GRAN
    // slot 29 ALGO / 1536 and slot 42 TRAN / 31744 with the correction step (so that the multiples of 256 land exactly)
    R1 = 0x3a2aaaab;                      // 1/1536
    R2 = 0x44c00000;                      // 1536.0
    FMD_LO(2);  FMD_C(4);
    R1 = 0x38042108;                      // 1/31744
    R2 = 0x46f80000;                      // 31744.0
    FMD_HI(8);  FMD_C(23);
    JUMP _fmd_r_unpacked;
_fmd_r_default:
    R9 = _fmd_pdef;
_fmd_r_unpacked:
    // the note, 8.8 as the DN2 driver writes it (frame halfword 1 + v); the DT2 pitch has the tune folded in
    R0 = DM(DK_IN_W_PITCH, I2);
    DM(FMD_REC_NOTE, I3) = R0;
    R4 = I3;
    R8 = R9;
    DK_CALL(_fmd_setup, _fmd_r_setup_ret);
    // the pool entry of the transients: record I5, control set I1 (the parameter block is read)
    R0 = _fm_drum_sample_rec;
    I5 = R0;
    R0 = _fm_drum_sample_ctl;
    I1 = R0;
    R10 = 0;                              // 1: the entry is acquired for this block's engine
    R0 = DM(FMD_ST_TRIG, I3);
    R0 = PASS R0;
    IF EQ JUMP _fmd_r_playing;
    // a note-on: admit the entry and latch its token, put the entry's base into the directory, then the DN2 trigger
    R0 = 0;
    DM(FMD_ST_TRIG, I3) = R0;
    DK_SAMPLE_BANK_LOCK(R13);
    DK_SAMPLE_POOL_CHECK_ADMISSION(I5, I1, R0, R1, _fmd_r_tdenied, _fmd_r_tfault);
    R0 = DM(DK_SAMPLE_POOL_W_FMT, I5);
    R1 = 1;                               // PCM16
    COMP(R0, R1);
    IF NE JUMP _fmd_r_tdenied;
    R0 = DM(DK_SAMPLE_POOL_W_CHANNELS, I5);
    COMP(R0, R1);
    IF NE JUMP _fmd_r_tdenied;
    R0 = DM(DK_SAMPLE_POOL_W_FRAMES, I5);
    R1 = FMD_TR_FRAMES;
    COMP(R0, R1);
    IF LT JUMP _fmd_r_tdenied;
    DK_SAMPLE_POOL_LATCH_EPOCH(I5, I3, FMD_ST_EPOCH, R0, R1, _fmd_r_tdenied);
    DK_SAMPLE_POOL_ACQUIRE(I1, R0);
    DK_SAMPLE_BANK_UNLOCK(R13);
    R10 = 1;
    // the directory holds the base of the token it was last set for (`_fmd_dir_token`, `_fmd_dir_base`): add the difference
    R0 = DM(DK_SAMPLE_POOL_W_TOKEN, I5);
    R1 = DM(_fmd_dir_token);
    COMP(R0, R1);
    IF EQ JUMP _fmd_r_dir;
    DM(_fmd_dir_token) = R0;
    R0 = DM(DK_SAMPLE_POOL_W_BASE_L, I5); // a normal-word address: L2 (below 0x10000000) is byte = word * 4, DDR byte = word * 4 + 2^30
    R1 = 0x10000000;
    COMP(R0, R1);
    R0 = LSHIFT R0 BY 2;
    R1 = 0x40000000;
    IF GE R0 = R0 + R1;
    R1 = DM(_fmd_dir_base);
    DM(_fmd_dir_base) = R0;
    R0 = R0 - R1;
    R1 = _transients_dir;
    I4 = R1;
    NOP; NOP; NOP;
    LCNTR = FMD_TR_DIR, DO _fmd_r_dirw UNTIL LCE;
        R1 = DM(0, I4);
        R1 = R1 + R0;
_fmd_r_dirw: DM(I4, 2) = R1;
_fmd_r_dir:
    R4 = I3;
    R8 = R9;
    DK_CALL(_fmd_trigger, _fmd_r_trig_ret);
    JUMP _fmd_r_engine;
_fmd_r_tfault:
    DK_SAMPLE_POOL_FAIL_CLOSED(I5, I1, R0);
    DK_SAMPLE_POOL_POISON_COUNT(I1, R0);
_fmd_r_tdenied:
    DK_SAMPLE_BANK_UNLOCK(R13);
    R4 = I3;
    R8 = R9;
    DK_CALL(_fmd_trigger, _fmd_r_trig2_ret);
    JUMP _fmd_r_silent;
_fmd_r_playing:
    // no note-on: a transient that still plays needs the entry with the token of its note
    R0 = DM(FMD_REC_TPLAY, I3);
    R1 = 0xffff;
    R0 = R0 AND R1;
    IF EQ JUMP _fmd_r_engine;
    DK_SAMPLE_BANK_LOCK(R13);
    DK_SAMPLE_POOL_CHECK_ADMISSION(I5, I1, R0, R1, _fmd_r_pdenied, _fmd_r_pfault);
    DK_SAMPLE_POOL_CHECK_EPOCH(I5, I3, FMD_ST_EPOCH, R0, R1, _fmd_r_pdenied);
    DK_SAMPLE_POOL_ACQUIRE(I1, R0);
    DK_SAMPLE_BANK_UNLOCK(R13);
    R10 = 1;
    JUMP _fmd_r_engine;
_fmd_r_pfault:
    DK_SAMPLE_POOL_FAIL_CLOSED(I5, I1, R0);
    DK_SAMPLE_POOL_POISON_COUNT(I1, R0);
_fmd_r_pdenied:
    DK_SAMPLE_BANK_UNLOCK(R13);
_fmd_r_silent:
    // the entry is not there (not loaded, closed, another file): the streams stop, the engine reads no PCM
    R0 = DM(FMD_REC_TPLAY, I3);
    R1 = 0xffff0000;
    R0 = R0 AND R1;
    DM(FMD_REC_TPLAY, I3) = R0;
_fmd_r_engine:
    R4 = I3;
    R8 = R9;
    R12 = DM(DK_IN_W_OUT, I2);
    DK_CALL(_fmd_engine, _fmd_r_engine_ret);
    R10 = PASS R10;
    IF EQ JUMP _fmd_r_gain;
    DK_SAMPLE_BANK_LOCK(R13);
    DK_SAMPLE_POOL_RELEASE(I1, R0, _fmd_r_rfault, _fmd_r_released);
_fmd_r_rfault:
    DK_SAMPLE_POOL_FAIL_CLOSED(I5, I1, R0);
    DK_SAMPLE_POOL_POISON_COUNT(I1, R0);
_fmd_r_released:
    DK_SAMPLE_BANK_UNLOCK(R13);
_fmd_r_gain:
    // the output gain, sample x 0.47974 (the DN2's x 1.5849 less 10.38 dB, above): read ahead in I0, write behind in I1
    R0 = DM(DK_IN_W_OUT, I2);
    I0 = R0;
    I1 = R0;
    R1 = 0x3ef59fe5;
    NOP; NOP; NOP;
    R0 = DM(I0, M6);
    LCNTR = DK_BLOCK - 1, DO _fmd_r_g UNTIL LCE;
        F2 = F0 * F1, R0 = DM(I0, M6);
_fmd_r_g: DM(I1, M6) = R2;
    F2 = F0 * F1;
    DM(I1, M6) = R2;
    MODIFY(I7, 2) (NW);
    R0 = DM(FMD_ST_M12, I3);
    M12 = R0;
    R0 = DM(FMD_ST_I13, I3);
    I13 = R0;
    NOP; NOP; NOP;
    R0 = DK_OK;
    JUMP (M13, I13);

// Note-on: the DN2 calls the trigger in the block after the trig bit, after that block's setup: the next render does it. Velocity is not
// used: the DN2 FM DRUM takes none (finding 166 section 8.9); the amp after the machine applies it (finding 178 section 6).
_fm_drum_note_on:
    I3 = R4;
    NOP; NOP; NOP;
    R0 = 1;
    DM(FMD_ST_TRIG, I3) = R0;
    R0 = 0;
    JUMP (M13, I13);

.SECTION/DM seg_dmda;
.PKBSS _fmd_p, 2048;                      // p[] of each track (32 floats), written before it is read
.PKDATA _fmd_pgen, 64;                    // the generation each track's p[] was converted from (0: none)
.PKDATA _fmd_pdef, 128;                   // the default p[]: zero, the voice init writes its defaults
.PKDATA _fmd_seeds, 128;                  // the boot noise seeds of the 16 voice slots
.PKDATA _fmd_seeded, 4;
.PKDATA _fmd_seedbuf, 16;                 // the struct the seed routine writes (3 words)
.PKDATA _fmd_dir_token, 4;                // the pool token the directory words were last set for (0: offsets)
.PKDATA _fmd_dir_base, 4;                 // the byte base added to them
// The pool table (<dk/sample/pool.h>): the runtime fills the records and moves the control words; the module only reads them. Entry 0
// is the transient file (src/module.c).
.PKDATA _fm_drum_sample_rec, 512;             // 16 dk_sample_pool_entry records of 8 words
.PKDATA _fm_drum_sample_ctl, 256;             // 16 control sets of 4 words
// dk_machine_desc: magic, contract, n_params, voices, state_bytes, state_clear_bytes, max_call_depth, stack_bytes.
.GLOBAL _fm_drum_desc;
.VAR _fm_drum_desc = DK_MAGIC;
.VAR _fm_drum_desc1 = 1;                  // DK_MACHINE_V1
.VAR _fm_drum_desc2 = 6;                  // n_params: OP.C, OP.AB, FDBK, FOLD, MOD A, MOD B (src/rows.c); the voice reads the parameter block
.VAR _fm_drum_desc3 = DK_MAX_VOICES;
.VAR _fm_drum_desc4 = FMD_ST_BYTES;
.VAR _fm_drum_desc5 = 0;
.VAR _fm_drum_desc6 = 3;
.VAR _fm_drum_desc7 = 512;
