#ifndef VP_CHORD_VOICE_H
#define VP_CHORD_VOICE_H
#include <stdint.h>

/* DN2 keyboard setup: chromatic intervals in semitones, otherwise steps
   within the selected scale. Zero after the root ends a shape. */
typedef struct {
    char name[8];
    uint8_t steps[3];
} chord_shape;

static const chord_shape chord_types[] = {
    {"MAJ", {4, 7}},     {"MIN", {3, 7}},    {"7TH", {4, 7, 10}}, {"MIN7", {3, 7, 10}},
    {"MAJ7", {4, 7, 11}}, {"DIM", {3, 6}},    {"DIM7", {3, 6, 9}}, {"SUS2", {2, 7}},
    {"SUS4", {5, 7}},    {"6", {4, 7, 9}},   {"MIN6", {3, 7, 9}}, {"ADD9", {2, 4, 7}},
};
static const chord_shape chord_degrees[] = {
    {"1-3-5", {2, 4}}, {"1-2-5", {1, 4}}, {"1-3", {2}},         {"1-4", {3}},
    {"1-5", {4}},      {"1-4-5", {3, 4}}, {"1-3-5-7", {2, 4, 6}}, {"1-4-7", {3, 6}},
};

static inline unsigned chord_shape_count(uint16_t mask)
{
    return mask == 0xfff ? sizeof chord_types / sizeof *chord_types
                         : sizeof chord_degrees / sizeof *chord_degrees;
}

static inline const chord_shape *chord_lookup(uint16_t mask, unsigned shape)
{
    if (shape >= chord_shape_count(mask))
        shape = 0;
    return (mask == 0xfff ? chord_types : chord_degrees) + shape;
}

static inline const char *chord_shape_name(uint16_t mask, unsigned shape)
{
    return chord_lookup(mask, shape)->name;
}

/* Preserve shape order for TRUE arp. Skip pitches outside the MIDI range
   and avoid doubling a bass note that coincides with the centered root. */
static inline unsigned chord_append(uint8_t *notes, unsigned n, int pitch)
{
    if ((unsigned)pitch > 127)
        return n;
    for (unsigned i = 0; i < n; i++)
        if (notes[i] == pitch)
            return n;
    notes[n] = (uint8_t)pitch;
    return n + 1;
}

/* mask bit 0 is the key signature's root. pitch is the played MIDI note,
   already mapped to the selected keyboard scale. bass counts octaves down. */
static inline unsigned chord_voice(unsigned pitch, unsigned root, uint16_t mask, unsigned mode,
                                   unsigned shape, int center, unsigned bass, uint8_t out[16])
{
    if (pitch > 127 || root > 11 || mode < 1 || mode > 3 || (unsigned)center > 127 || bass > 3)
        return 0;
    unsigned pc = (pitch + 12 - root) % 12;
    if (!(mask & (1u << pc)))
        return 0;
    const uint8_t *steps = chord_lookup(mask, shape)->steps;
    unsigned n = 0, degree = 0;
    int note = (int)pitch, low = note - 12 * (int)bass;
    if (bass)
        n = chord_append(out, n, low);
    for (unsigned i = 0; i < 4; i++) {
        if (i) {
            if (!steps[i - 1])
                break;
            while (degree < steps[i - 1]) {
                note++;
                if (++pc == 12)
                    pc = 0;
                if (mask & (1u << pc))
                    degree++;
            }
        }
        /* On a four-note shape the bass replaces the original root. */
        if (!i && bass && steps[2])
            continue;
        int voice = note;
        if (mode != 1) {
            while (voice < center - 6)
                voice += 12;
            while (voice >= center + 6)
                voice -= 12;
        }
        /* Spread lifts alternate shape positions, even across inversions
           or when a bass note has replaced the root. */
        if (mode == 3 && (i & 1))
            voice += 12;
        n = chord_append(out, n, voice);
    }
    return n;
}
#endif
