// dk_ext_param.inc: the DSP block of each track, written from the ColdFire every block (docs/findings/184-dt2-fm-dsp-link.md). Hand-written.
//
// `_dk_ext_param` (core/dsp-link, exported by core/dyndsp) holds DK_EXT_PARAM_BYTES for each of the 16 tracks: track t's block starts at byte
// `_dk_ext_param + DK_EXT_PARAM_BYTES t`. A machine with a DSP map (`dk_dsp_map` of <dk/page/ext.h>) gets in halfword k (k = 0 to 41; halfword 2j is the
// low half of word j) the value of its map's source k on its track, in effect for the block: locks, glide, mod sources and LFOs applied, clamped to the
// row (the machines service computes it after the stock LFO pass); word DK_EXT_PARAM_W_TEMPO the tempo as an IEEE float BPM when the map asks for it
// (0 before the first block); word DK_EXT_PARAM_W_TYPE the machine type whose map fills the block (the machines dispatch computes no parameter words
// for a voice of that type: it reads its values here); word DK_EXT_PARAM_W_GEN a generation that changes (1, 2, ..., never 0 again after the first change) whenever a halfword of
// the track changed. 0 everywhere at boot: generation 0 means "nothing written yet".
// The ColdFire sends only changed halfwords, three times each, and a full block of one track every 64 blocks (a lost frame repaired). core/dsp-voice takes
// the block's chunk before the first voice renders (`_dl_ext_pull`), so a value computed for a block is in force in the render of the frame that carries
// it, as the stock frame words are; the block tail takes it otherwise (one block later).
// The block belongs to the track, not to the module: a machine reads it only while its map is the track's.
#ifndef DK_EXT_PARAM_INC
#define DK_EXT_PARAM_INC
.EXTERN _dk_ext_param;
#define DK_EXT_PARAM_BYTES 96
#define DK_EXT_PARAM_W_TYPE 21
#define DK_EXT_PARAM_W_TEMPO 22
#define DK_EXT_PARAM_W_GEN 23
#endif
