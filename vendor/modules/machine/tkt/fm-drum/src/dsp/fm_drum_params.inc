// fm_drum_params.inc: the FM DRUM parameter block, the DSP side's input contract (docs/findings/178-dn2-fm-drum-dsp-contract.md).
//
// The block is the track's DSP block of core/dsp-link, `_dk_ext_param` (sdk/dsp/contract/dk_ext_param.inc, finding 184): FMD_PB_TRACKS blocks of
// FMD_PB_BYTES, track t's at byte `_dk_ext_param + FMD_PB_BYTES * t`. The machines service fills it every block from the module's DSP map
// (src/module.c: halfword `slot - 25` of each row of src/rows.c, TUNE as 0x4000); the rig tests write it directly. A voice reads the block
// of its source track (dk_voice_in.track) at every render, so a value written before a block is heard in that block; the DSP code never
// writes it.
//
//   halfword k, k = 0 .. FMD_PB_SLOTS - 1 (bytes 2k .. 2k + 1, little endian; halfword 2j is the low half of word j):
//       the Digitone II 1.12 raw value of FM DRUM slot 25 + k (TUNE .. GRAN, finding 165), exactly as the DN2 ColdFire puts it in the
//       DSP frame (frame halfword 0x6d + 0x49 v + k): signed 16 bit, most rows unit * 256 (0x7f00 = 127; ALGO 0 .. 0x600, TRAN 0 ..
//       0x7c00, N.RM and N.RST 0 or 0x100), LFO and p-locks already applied. Every value -0x8000 .. 0x7fff is converted as the DN2 does.
//   word FMD_PB_W_LIVE: the block's generation. 0 until the writer has filled the block; while 0 the voices of the track play the
//       DN2 default sound (the p[] the voice init `0x1c7069` writes into a zero array: BODY LEV 1.0, every other word 0). The writer
//       changes it (counting 1, 2, ... and wrapping past 0 to 1) whenever it changes a halfword, in the same transfer and after the
//       halfwords. The DSP converts the halfwords once per track and generation (about 160 instructions), not per voice: every voice of
//       the track reads the same converted p[].
//
// FM DRUM takes no tempo and no velocity (finding 166 section 8.9): velocity is applied after the machine (finding 178 section 6).

#define FMD_PB_TRACKS 16
#include "dk_ext_param.inc"
#define FMD_PB_BYTES DK_EXT_PARAM_BYTES
#define FMD_PB_WORDS 16
#define FMD_PB_SLOTS 30
#define FMD_PB_W_LIVE DK_EXT_PARAM_W_GEN
