// fm_tone_params.inc: the FM TONE parameter block, the DSP side's input contract (docs/findings/176-dn2-fm-tone-dsp-contract.md).
//
// The block is the track's DSP block of core/dsp-link, `_dk_ext_param` (sdk/dsp/contract/dk_ext_param.inc, finding 184): FMT_PB_TRACKS blocks of
// FMT_PB_BYTES, track t's at byte `_dk_ext_param + FMT_PB_BYTES * t`. The machines service fills it every block from the module's DSP map
// (src/module.c: halfword `slot - 25` of each row of src/rows.c, the tempo in word FMT_PB_W_BPM); the rig tests write it directly. A voice
// reads the block of its source track (dk_voice_in.track) at every render, so a value written before a block is heard in that block; the
// DSP code never writes it.
//
//   halfword k, k = 0 .. FMT_PB_SLOTS - 1 (bytes 2k .. 2k + 1, little endian; halfword 2j is the low half of word j):
//       the Digitone II 1.12 raw value of FM TONE slot 25 + k, exactly as the DN2 ColdFire puts it in the DSP frame (frame halfword
//       0x6d + 0x49 v + k, finding 168 section 2): signed 16 bit, most rows unit * 256 (0x7f00 = 127), LFO and p-locks already applied.
//       Slots 34, 49 and 65 are read by no FM TONE word (keep them 0). Halfword 41 is padding.
//   word FMT_PB_W_BPM: the tempo, IEEE float BPM as the DN2 passes it to the setup (`0x1c4f04`, R12); 0 means 120.0.
//       The operator envelope delays (ADEL, BDEL) are tempo synced: full scale = 1 bar = 360000 / BPM blocks.
//   word FMT_PB_W_LIVE: the block's generation. 0 until the writer has filled the block; while 0 the voice keeps the DN2 default
//       sound (the struct of the voice init, `0x1c4e78`). The writer changes it (counting 1, 2, ... and wrapping past 0 to 1) whenever
//       it changes a halfword, in the same transfer and after the halfwords; a voice unpacks the halfwords only when the generation or
//       its track's block differs from its last unpack (the unpack costs about 110 instructions a block). The tempo word needs no new
//       generation.
//   word 21: reserved, 0.

#define FMT_PB_TRACKS 16
#include "dk_ext_param.inc"
#define FMT_PB_BYTES DK_EXT_PARAM_BYTES
#define FMT_PB_WORDS 24
#define FMT_PB_SLOTS 41
#define FMT_PB_W_BPM DK_EXT_PARAM_W_TEMPO
#define FMT_PB_W_LIVE DK_EXT_PARAM_W_GEN
