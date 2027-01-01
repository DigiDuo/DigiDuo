// The setup, trigger and engine are supplied by the local DN2 lift.
#define OSC_REC _swarmer_sample_rec
#define OSC_CTL _swarmer_sample_ctl
#define OSC_SIZE 0x570
#define OSC_INIT _swm_init
#define OSC_TRIGGER _swm_trigger
#define OSC_SETUP _swm_setup
#define OSC_ENGINE _swm_engine
#define REC_WORDS 0x157
#define REC_NOTE 0x154
#define OSC_RESET(unused) NOP
// Convert the packed slot values to the stock float array.
#define OSC_CONVERT(unused) \
    OSC_LO(0); OSC_B(0); \
    OSC_HI(0); OSC_B(3); \
    OSC_LO(1); R1 = 0x38088889; R2 = 0x46f00000; OSC_C(1); \
    OSC_HI(1); R1 = 0x38088889; R2 = 0x46f00000; OSC_C(2); \
    OSC_LO(2); OSC_B(4); \
    OSC_HI(2); OSC_B(5); \
    OSC_LO(3); OSC_B(7); \
    OSC_HI(3); OSC_B(6); \
    R0 = 0x3f000000; DM(8, I0) = R0; DM(9, I0) = R0

.SECTION/PM seg_pmco;
.GLOBAL _swarmer_render;
.GLOBAL _swarmer_note_on;
.EXTERN _swm_init;
.EXTERN _swm_setup;
.EXTERN _swm_trigger;
.EXTERN _swm_engine;
_swarmer_render:
#include "../../../osc-voice.inc"
.SECTION/PM seg_pmco;
_swarmer_note_on:
    I3 = R4;
    R0 = 1;
    NOP; NOP;
    DM(ST_TRIG, I3) = R0;
    R0 = DK_OK;
    JUMP (M13, I13);


.SECTION/DM seg_dmda;
.GLOBAL _swarmer_desc;
.VAR _swarmer_desc = DK_MAGIC;
.VAR _osc_contract = 1;
.VAR _osc_words = 6;
.VAR _osc_voices = DK_MAX_VOICES;
.VAR _osc_size = OSC_SIZE;
.VAR _osc_clear_bytes = 0;
.VAR _osc_depth = 6;
.VAR _osc_stack = 768;


.PKDATA _swarmer_sample_rec, 512;
.PKDATA _swarmer_sample_ctl, 256;
