#ifndef VP_CHORD_SCALE_H
#define VP_CHORD_SCALE_H

#include <stdint.h>

extern uint32_t vp_ed_project(void);
extern void *vp_rec_pattern(void *project);

/* DT2 1.17 Keyboard Setup, same pattern getter as KeyboardView. Resolve it
   anew in the UI task: the active pattern can change while the page is open.
   The three bytes are signed scale (-1 = chromatic), fold and root. */
static inline uint8_t *chord_settings(void)
{
    uint32_t project = vp_ed_project();
    uint8_t *pattern = project ? vp_rec_pattern((void *)(uintptr_t)project) : 0;
    if (!pattern)
        return 0;
    uint8_t *settings = pattern + 0x2c;
    typedef uint8_t *(*getter)(void *);
    uint8_t *data = (*(getter *)(*(uint8_t **)settings + 0x28))(settings);
    if (!data || data[0x1f] >= 12 || (int8_t)data[0x1d] < -1 || (int8_t)data[0x1d] > 34)
        return 0;
    return data + 0x1d;
}

/* The keyboard follows its own selected track. Use the same getter and
   octave byte as the DT2 mapper, independent of the grid's active track. */
static inline int chord_octave(void)
{
    uint32_t project = vp_ed_project();
    if (!project)
        return 5;
    typedef void *(*track_fn)(uint32_t);
    typedef int32_t (*octave_fn)(void *);
    void *track = ((track_fn)0x4004294e)(project);
    int octave = track ? (int8_t)((octave_fn)0x4005565a)(track) : 5;
    return (unsigned)octave <= 9 ? octave : 5;
}

static inline const char *chord_scale_name(int scale)
{
    static const char names[][6] = {
        "CHROM", "ION",   "DOR",   "PHRY",  "LYD",   "MIX",   "AEO",   "LOC",   "P.MIN",
        "P.MAJ", "M.MIN", "H.MIN", "WHOLE", "BLUES", "COMBO", "PERS",  "IWATO", "INSEN",
        "HIRA",  "PELOG", "P.DOM","WH.D",  "HW.D",  "SPAN",  "M.LOC", "S.LOC", "DORb2",
        "LYD+",  "LYD7",  "D.HAR", "L#2#6", "U.PHR", "HUNG",  "ORIEN", "I#2#5", "Locbb"};
    return scale >= -1 && scale <= 34 ? names[scale + 1] : "?";
}

/* KeyboardView's 35 rows of 13 scale degrees. The final column repeats
   the tonic one octave higher. Use only the twelve pitch classes. */
static inline uint16_t chord_mask(int scale)
{
    if ((unsigned)scale >= 35)
        return 0xfff;
    const uint8_t (*degrees)[13] = (const uint8_t (*)[13])0x402258c4;
    uint16_t mask = 0;
    for (unsigned i = 0; i < 12; ++i)
        if (degrees[scale][i])
            mask |= 1u << i;
    return mask;
}

/* DT2 1.17 KeyboardView key_fold and key_offset table layouts. Indices
   are physical TRIG 1..16 minus one. A black-key root can yield -1. */
static inline int chord_key(int root, int scale, int fold, int octave, int trig)
{
    if ((unsigned)root >= 12 || scale < -1 || scale > 34 ||
        (unsigned)octave > 9 || (unsigned)trig >= 16)
        return -1;
    int base = octave * 12 + root;
    int offset;
    if (fold) {
        const int32_t (*keys)[16] = (const int32_t (*)[16])0x40224fc4;
        offset = keys[scale + 1][trig];
    } else {
        const int8_t (*keys)[8] = (const int8_t (*)[8])
            (uintptr_t)(trig < 8 ? 0x40224ab1 : 0x40224a51);
        offset = keys[root][trig & 7];
        int degree = offset < 0 ? offset + 12 : offset == 12 ? 0 : offset;
        if (offset < -1 || offset > 12 || !(chord_mask(scale) & (1u << degree)))
            return -1;
    }
    int note = base + offset;
    return (unsigned)note < 128 ? note : -1;
}

/* KeyboardView allocates four int32_t slots before this call. Only
   remap physical keys. The stock caller owns the vector and note-offs. */
typedef struct {
    int32_t *begin, *next, *end;
} chord_note_vector;
extern uint32_t vp_stock_chord_key(void *view, chord_note_vector *notes, int32_t trig);
extern int chord_map_trig(unsigned trig);

uint32_t vp_keyboard_map(void *view, chord_note_vector *notes, int32_t trig)
{
    int pitch = chord_map_trig((unsigned)trig);
    if (pitch == -1)
        return vp_stock_chord_key(view, notes, trig);
    if ((unsigned)pitch > 127 || !notes->next || notes->next == notes->end)
        return 0;
    *notes->next++ = pitch;
    return 1;
}

#endif
