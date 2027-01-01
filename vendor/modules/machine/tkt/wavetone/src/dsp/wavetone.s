// The setup, trigger and engine are supplied by the local DN2 lift.
#define OSC_REC _wavetone_sample_rec
#define OSC_CTL _wavetone_sample_ctl
#define OSC_SIZE 0x320
#define OSC_INIT _wvt_init
#define OSC_TRIGGER _wvt_trigger
#define OSC_SETUP _wvt_setup
#define OSC_ENGINE _wvt_engine
#define REC_WORDS 0xc3
#define REC_NOTE 0xbf
.EXTERN _wvt_reset;
#define OSC_RESET(unused) R4 = I3; R8 = DM(REC_NOTE, I3); DK_CALL(_wvt_reset, _wvt_reset_back)
// Convert the packed slot values to the stock float array.
#define OSC_CONVERT(unused) \
    OSC_LO(0); OSC_B(0); \
    OSC_HI(0); R1 = 0x38088889; R2 = 0x46f00000; OSC_C(1); \
    OSC_LO(1); OSC_B(6); \
    OSC_HI(1); R1 = 0x3823d70a; R2 = 0x46c80000; OSC_C(7); \
    OSC_LO(2); R1 = 0x3823d70a; R2 = 0x46c80000; OSC_C(2); \
    OSC_HI(2); OSC_D(4); \
    OSC_LO(3); OSC_B(8); \
    OSC_HI(3); R1 = 0x38088889; R2 = 0x46f00000; OSC_C(9); \
    OSC_LO(4); OSC_B(15); \
    OSC_HI(4); R1 = 0x3823d70a; R2 = 0x46c80000; OSC_C(13); \
    OSC_LO(5); R1 = 0x3823d70a; R2 = 0x46c80000; OSC_C(10); \
    OSC_HI(5); OSC_D(12); \
    OSC_LO(6); OSC_B(24); \
    OSC_HI(6); OSC_D(25); \
    OSC_LO(7); OSC_B(5); \
    OSC_HI(7); OSC_D(16); \
    OSC_LO(8); OSC_D(17); \
    OSC_HI(8); OSC_D(18); \
    OSC_LO(9); OSC_D(20); \
    OSC_HI(9); OSC_D(22); \
    OSC_LO(10); OSC_D(23); \
    OSC_HI(10); OSC_B(21); \
    OSC_LO(11); OSC_B(19); \
    OSC_HI(11); OSC_B(26); \
    OSC_LO(12); OSC_B(27); \
    R0 = DM(5, I0); DM(14, I0) = R0; \
    R0 = 0x3f000000; DM(3, I0) = R0; DM(11, I0) = R0

.SECTION/PM seg_pmco;
.GLOBAL _wavetone_render;
.GLOBAL _wavetone_note_on;
.EXTERN _wvt_init;
.EXTERN _wvt_setup;
.EXTERN _wvt_trigger;
.EXTERN _wvt_engine;
_wavetone_render:
#include "../../../osc-voice.inc"
.SECTION/PM seg_pmco;
_wavetone_note_on:
    I3 = R4;
    R0 = 1;
    NOP; NOP;
    DM(ST_TRIG, I3) = R0;
    R0 = DK_OK;
    JUMP (M13, I13);


.SECTION/DM seg_dmda;
.GLOBAL _wavetone_desc;
.VAR _wavetone_desc = DK_MAGIC;
.VAR _osc_contract = 1;
.VAR _osc_words = 6;
.VAR _osc_voices = DK_MAX_VOICES;
.VAR _osc_size = OSC_SIZE;
.VAR _osc_clear_bytes = 0;
.VAR _osc_depth = 6;
.VAR _osc_stack = 768;


.PKDATA _wavetone_sample_rec, 512;
.PKDATA _wavetone_sample_ctl, 256;
