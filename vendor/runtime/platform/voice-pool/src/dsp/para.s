// Only report active envelopes for release-aware slot allocation.
#include "dsp/contract/call.inc"
#define ENV_STRIDE 0x2c                   // the amp envelopes: _vp_engine + _vp_env_off, one 11-word record per voice
#define REC_SND 0x08                      // the reply record word: header +0x08 (no ColdFire reader; the rows from +0x1c are the Overbridge audio)
#define SND_MAGIC 0x5d010000
.SECTION/PM seg_pmco;
.GLOBAL _vp_render;
.EXTERN _vp_fw_render;
.EXTERN _vp_engine;                       // dsp.voice.value.engine
.EXTERN _vp_env_off;                      // dsp.voice.value.amp_env_offset
.EXTERN _dv_rec;                          // core/dsp-voice: [0] this block's reply record, [1] the one before (written by core/dsp-link's tail)
_vp_render:
    DK_ENTER(20);
    DK_SAVE(2, R3);
    DK_SAVE(3, R5);
    DK_SAVE(4, R6);
    DK_SAVE(5, R7);
    DK_SAVE(6, R9);
    DK_SAVE(7, R10);
    DK_SAVE(8, R11);
    DK_SAVE(9, R13);
    DK_SAVE(10, R15);
    R0 = I0;
    DK_SAVE(11, R0);
    R0 = I1;
    DK_SAVE(12, R0);
    R0 = I2;
    DK_SAVE(13, R0);
    R0 = I3;
    DK_SAVE(14, R0);
    DK_SAVE(15, R4);                      // the voice record
    DK_SAVE(16, R8);                      // the output block
    // the voice and its slot: v = 32 - R14 (R14 is callee-saved by the renderer)
    R5 = 32;
    R5 = R5 - R14;                        // v
    R0 = 31;
    R5 = R5 AND R0;
    R6 = LSHIFT R5 BY -1;                 // k
    R1 = ENV_STRIDE;                      // the voice's amp envelope record
    R1 = R5 * R1 (SSI);
    R0 = _vp_engine;
    R1 = R1 + R0;
    R0 = _vp_env_off;
    R1 = R1 + R0;
    DK_SAVE(17, R1);
    // the amp envelopes of the slot (its even voice): a bit of _vp_snd while the first note's sounds (stage below 5 and the level above -60 dB)
    R0 = 1;
    R0 = R5 AND R0;
    IF NE JUMP _vp_r_env_done;
    R3 = 1;
    R3 = LSHIFT R3 BY R6;
    R1 = DM(-17, I6);
    I4 = R1;
    R0 = DM(7, I4);                       // the stage: 4 falling to 0 (release, AHD decay), 5 done
    R2 = 5;
    COMP(R0, R2);
    IF GE JUMP _vp_r_env_pub;
    R0 = DM(10, I4);                      // the level (negated)
    F0 = ABS F0;
    R2 = 0x3a83126f;                      // 0.001 (-60 dB)
    COMP(F0, F2);
    IF LT JUMP _vp_r_env_pub;
_vp_r_env_set:
    R1 = DM(_vp_snd);
    R1 = R1 OR R3;
    DM(_vp_snd) = R1;
_vp_r_env_pub:
    R0 = 30;
    COMP(R5, R0);
    IF NE JUMP _vp_r_env_done;
    R1 = DM(_vp_snd);
    R0 = SND_MAGIC;
    R1 = R1 OR R0;
    R0 = _dv_rec;
    R0 = PASS R0;
    IF EQ JUMP _vp_r_env_clr;             // without core/dsp-voice no record addresses: the ColdFire estimates
    I4 = R0;
    R0 = DM(0, I4);
    R2 = DM(1, I4);
    R3 = REC_SND;
    R0 = PASS R0;
    IF EQ JUMP _vp_r_env_b;
    R0 = R0 + R3;
    I4 = R0;
    DM(0, I4) = R1;
_vp_r_env_b:
    R2 = PASS R2;
    IF EQ JUMP _vp_r_env_clr;
    R2 = R2 + R3;
    I4 = R2;
    DM(0, I4) = R1;
_vp_r_env_clr:
    R0 = 0;
    DM(_vp_snd) = R0;
_vp_r_env_done:
    R4 = DM(-15, I6);
    R8 = DM(-16, I6);
    R12 = 32;
    DK_CALL(_vp_fw_render, _vp_r_stocked);
_vp_r_leave:
    DK_RETADDR;
    DK_RESTORE(R3, 2);
    DK_RESTORE(R5, 3);
    DK_RESTORE(R6, 4);
    DK_RESTORE(R7, 5);
    DK_RESTORE(R9, 6);
    DK_RESTORE(R10, 7);
    DK_RESTORE(R11, 8);
    DK_RESTORE(R13, 9);
    DK_RESTORE(R15, 10);
    DK_RESTORE(I0, 11);
    DK_RESTORE(I1, 12);
    DK_RESTORE(I2, 13);
    DK_LEAVE(I3, 14);

.SECTION/DM seg_dmda;
.PKDATA _vp_snd, 4;                     // the slots whose amp envelope sounds, gathered over the voice loop
