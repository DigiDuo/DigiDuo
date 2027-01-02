#include <assert.h>
#include <string.h>
#include "../vendor/runtime/platform/voice-pool/src/chord-voice.h"

static void check(unsigned pitch, unsigned root, uint16_t mask, unsigned mode, unsigned shape,
                  int center, unsigned bass, const uint8_t *expected, unsigned count)
{
    uint8_t out[16];
    unsigned n = chord_voice(pitch, root, mask, mode, shape, center, bass, out);
    assert(n == count && !memcmp(out, expected, n));
}

#define CHECK(p, r, m, mode, shape, center, bass, ...) \
    check(p, r, m, mode, shape, center, bass, (uint8_t[]){__VA_ARGS__}, sizeof((uint8_t[]){__VA_ARGS__}))

int main(void)
{
    enum { chromatic = 0xfff, ionian = 0xab5, minor = 0x5ad };
    assert(chord_shape_count(chromatic) == 12);
    assert(chord_shape_count(ionian) == 8);
    assert(!strcmp(chord_shape_name(ionian, 6), "1-3-5-7"));
    assert(!strcmp(chord_shape_name(chromatic, 3), "MIN7"));
    /* Keyboard setup examples from the Digitone II manual, section 8.5.2. */
    CHECK(60, 0, ionian, 1, 0, 60, 0, 60, 64, 67);
    CHECK(62, 0, ionian, 1, 0, 60, 0, 62, 65, 69);
    CHECK(60, 0, ionian, 1, 6, 60, 0, 60, 64, 67, 71);
    CHECK(60, 0, ionian, 1, 0, 60, 1, 48, 60, 64, 67);
    CHECK(60, 0, ionian, 1, 6, 60, 1, 48, 64, 67, 71);
    CHECK(71, 0, ionian, 1, 0, 60, 0, 71, 74, 77);
    CHECK(69, 9, minor, 1, 0, 60, 3, 33, 69, 72, 76);
    CHECK(60, 0, chromatic, 1, 3, 60, 0, 60, 63, 67, 70);
    CHECK(60, 0, chromatic, 2, 0, 60, 0, 60, 64, 55);
    CHECK(60, 0, chromatic, 2, 0, 64, 0, 60, 64, 67);
    CHECK(60, 0, chromatic, 3, 0, 64, 0, 60, 76, 67);
    CHECK(60, 0, chromatic, 3, 4, 66, 0, 60, 76, 67, 83);
    /* Inversions keep the original shape order. +6 folds down, -6 stays. */
    CHECK(60, 0, chromatic, 2, 5, 60, 0, 60, 63, 54);
    CHECK(60, 0, chromatic, 2, 5, 66, 0, 60, 63, 66);
    CHECK(60, 0, chromatic, 3, 0, 60, 0, 60, 76, 55);
    CHECK(60, 0, ionian, 3, 0, 60, 1, 48, 60, 76, 55);
    CHECK(60, 0, ionian, 3, 6, 60, 1, 48, 76, 55, 71);
    CHECK(60, 0, chromatic, 3, 4, 60, 1, 48, 76, 55, 71);
    CHECK(60, 0, chromatic, 2, 0, 48, 1, 48, 52, 43);
    CHECK(0, 0, ionian, 1, 6, 64, 1, 4, 7, 11);
    CHECK(125, 0, chromatic, 1, 0, 64, 0, 125);
    CHECK(120, 0, chromatic, 3, 0, 122, 0, 120, 127);
    uint8_t out[16];
    assert(!chord_voice(61, 0, ionian, 1, 0, 60, 0, out));
    assert(!chord_voice(60, 0, 0, 1, 0, 60, 0, out));
    for (unsigned p = 0; p < 128; p++)
        for (unsigned mode = 1; mode <= 3; mode++)
            for (unsigned s = 0; s < 12; s++)
                for (unsigned b = 0; b <= 3; b++) {
                    unsigned n = chord_voice(p, 0, chromatic, mode, s, 60, b, out);
                    assert(n && n <= 4);
                    for (unsigned j = 0; j < n; j++) {
                        assert(out[j] <= 127);
                        for (unsigned k = 0; k < j; k++)
                            assert(out[k] != out[j]);
                    }
                }
    return 0;
}
