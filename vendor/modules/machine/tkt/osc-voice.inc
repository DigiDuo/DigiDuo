// Shared SHARC adapter. Keep the DN2's per-slot record across retriggers.
// The same mono PCM16 file backs five read-only address ranges. Admit and
// pin it for the whole synthesis call, including setup and any trigger.
#include "dk_machine.inc"
#include "call.inc"
#include "dk_ext_param.inc"
#include "dsp/sample/bank.inc"
#include "dsp/sample/pool.inc"

#define ST_TOKEN REC_WORDS
#define ST_TRIG (REC_WORDS + 1)
#define ST_I13 (REC_WORDS + 2)
#define ST_M12 (REC_WORDS + 3)

// One slot halfword, sign extended into R0: the low (even k) or high (odd k) half of word J of the block (I1).
#define OSC_LO(J) \
    R0 = DM(J, I1); \
    R0 = LSHIFT R0 BY 16; \
    R0 = ASHIFT R0 BY -16
#define OSC_HI(J) \
    R0 = DM(J, I1); \
    R0 = ASHIFT R0 BY -16
// p[P] (I0) = R0 / 32512 (F13 = 1/32512, `0x38010204`), R0 / 32768 (R14 = -15) or float(R0), as the DN2 forms them
#define OSC_D(P) \
    F0 = FLOAT R0; \
    F0 = F0 * F13; \
    DM(P, I0) = R0
#define OSC_B(P) \
    F0 = FLOAT R0 BY R14; \
    DM(P, I0) = R0
#define OSC_F(P) \
    F0 = FLOAT R0; \
    DM(P, I0) = R0
// p[P] = R0 / D with the DN2's correction step: q = x (1/D), q - (q D - x) (1/D); R1 = 1/D, R2 = D
#define OSC_C(P) \
    F3 = FLOAT R0; \
    F4 = F3 * F1; \
    F5 = F4 * F2; \
    F5 = F5 - F3; \
    F5 = F5 * F1; \
    F4 = F4 - F5; \
    DM(P, I0) = R4

.EXTERN _osc_bank0;
.EXTERN _osc_bank1;
.EXTERN _osc_bank2;
.EXTERN _osc_bank3;
.EXTERN _osc_bank4;

_osc_render:
    I3 = R4;
    I2 = R8;
    R0 = I13;
    NOP; NOP;
    DM(ST_I13, I3) = R0;
    R0 = M12;
    DM(ST_M12, I3) = R0;
    MODIFY(I7, -2) (NW);
    R0 = DK_BLOCK;
    DM(1, I7) = R0;
    R0 = OSC_REC;
    I5 = R0;
    R0 = OSC_CTL;
    I1 = R0;
    DK_SAMPLE_BANK_LOCK(R13);
    DK_SAMPLE_POOL_CHECK_ADMISSION(I5, I1, R0, R1, _osc_denied, _osc_fault);
    R0 = DM(DK_SAMPLE_POOL_W_FMT, I5);
    R1 = 1;
    COMP(R0, R1);
    IF NE JUMP _osc_denied;
    R0 = DM(DK_SAMPLE_POOL_W_CHANNELS, I5);
    COMP(R0, R1);
    IF NE JUMP _osc_denied;
    R0 = DM(DK_SAMPLE_POOL_W_FRAMES, I5);
    R1 = 182456;
    COMP(R0, R1);
    IF NE JUMP _osc_denied;
    DK_SAMPLE_POOL_ACQUIRE(I1, R0);
    DK_SAMPLE_BANK_UNLOCK(R13);
    R0 = DM(DK_SAMPLE_POOL_W_TOKEN, I5);
    R1 = DM(ST_TOKEN, I3);
    COMP(R0, R1);
    IF EQ JUMP _osc_ready;
    DM(ST_TOKEN, I3) = R0;
    // Convert the pool's normal-word address to a byte address.
    R0 = DM(DK_SAMPLE_POOL_W_BASE_L, I5);
    R1 = 0x10000000;
    COMP(R0, R1);
    R0 = LSHIFT R0 BY 2;
    R1 = 0x40000000;
    IF GE R0 = R0 + R1;
    DM(_osc_bank0) = R0;
    R1 = 67656;
    R0 = R0 + R1;
    DM(_osc_bank1) = R0;
    R1 = 2056;
    R0 = R0 + R1;
    DM(_osc_bank2) = R0;
    R1 = 98400;
    R0 = R0 + R1;
    DM(_osc_bank3) = R0;
    R0 = R0 + R1;
    DM(_osc_bank4) = R0;
    I0 = I3;
    R0 = 0;
    NOP; NOP;
    LCNTR = REC_WORDS, DO _osc_clear UNTIL LCE;
_osc_clear: DM(I0, M6) = R0;
    R4 = I3;
    R8 = _osc_params;
    DK_CALL(OSC_INIT, _osc_booted);
_osc_ready:
    R0 = DM(DK_IN_W_TRACK, I2);
    R1 = 15;
    R0 = R0 AND R1;
    R1 = DK_EXT_PARAM_BYTES;
    R0 = R0 * R1 (SSI);
    R1 = _dk_ext_param;
    R0 = R0 + R1;
    I1 = R0;
    R9 = _osc_params;
    I0 = R9;
    NOP; NOP;
    R0 = DM(DK_EXT_PARAM_W_GEN, I1);
    R0 = PASS R0;
    IF EQ JUMP _osc_pinned_silence;
    R14 = -15;
    R13 = 0x38010204;
    R1 = 0x38088889;
    R2 = 0x46f00000;
    OSC_CONVERT(0);
    R0 = DM(DK_IN_W_PITCH, I2);
    R1 = -8;
    F0 = FLOAT R0 BY R1;
    DM(REC_NOTE, I3) = R0;
    R4 = I3;
    R8 = R9;
    DK_CALL(OSC_SETUP, _osc_prepared);
    R0 = DM(ST_TRIG, I3);
    R0 = PASS R0;
    IF EQ JUMP _osc_engine;
    R0 = 0;
    DM(ST_TRIG, I3) = R0;
    OSC_RESET(0);
    R4 = I3;
    R8 = R9;
    DK_CALL(OSC_TRIGGER, _osc_triggered);
_osc_engine:
    R4 = I3;
    R8 = R9;
    R12 = DM(DK_IN_W_OUT, I2);
    DK_CALL(OSC_ENGINE, _osc_rendered);
    R10 = 1;
    JUMP _osc_drop;
_osc_pinned_silence:
    R10 = 0;
_osc_drop:
    R0 = OSC_REC;
    I5 = R0;
    R0 = OSC_CTL;
    I1 = R0;
    DK_SAMPLE_BANK_LOCK(R13);
    DK_SAMPLE_POOL_RELEASE(I1, R0, _osc_fault, _osc_closed);
_osc_closed:
    DK_SAMPLE_BANK_UNLOCK(R13);
    R10 = PASS R10;
    IF EQ JUMP _osc_silence;
    R0 = DM(DK_IN_W_OUT, I2);
    I0 = R0;
    I1 = R0;
    R1 = 0x3ef59fe5;
    NOP; NOP; NOP;
    R0 = DM(I0, M6);
    LCNTR = DK_BLOCK - 1, DO _osc_g UNTIL LCE;
        F2 = F0 * F1, R0 = DM(I0, M6);
_osc_g: DM(I1, M6) = R2;
    F2 = F0 * F1;
    DM(I1, M6) = R2;
    JUMP _osc_done;
_osc_fault:
    DK_SAMPLE_POOL_FAIL_CLOSED(I5, I1, R0);
    DK_SAMPLE_POOL_POISON_COUNT(I1, R0);
_osc_denied:
    DK_SAMPLE_BANK_UNLOCK(R13);
_osc_silence:
    R0 = DM(DK_IN_W_OUT, I2);
    I0 = R0;
    R0 = 0;
    NOP; NOP;
    LCNTR = DK_BLOCK, DO _osc_zero UNTIL LCE;
_osc_zero: DM(I0, M6) = R0;
_osc_done:
    MODIFY(I7, 2) (NW);
    R0 = DM(ST_M12, I3);
    M12 = R0;
    R0 = DM(ST_I13, I3);
    I13 = R0;
    NOP; NOP; NOP;
    R0 = DK_OK;
    JUMP (M13, I13);

.SECTION/DM seg_dmda;
.PKDATA _osc_params, 128;
