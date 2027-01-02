#ifndef VP_CHORD_H
#define VP_CHORD_H
#include <stdint.h>

/* Zero passes through, 1..16 are absolute pitches, 17 mutes an empty slot. */
unsigned chord_expand(unsigned track, unsigned pitch, uint8_t out[16]);
void chord_learn_note(unsigned track, unsigned pitch);
void vp_chord_preview(unsigned track, const uint8_t *notes, unsigned count);
void chord_bank_bind(uint32_t fn);
#endif
