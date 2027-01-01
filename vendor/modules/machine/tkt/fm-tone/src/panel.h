#include "../../fm-panel.h"
#include "../../../../../out/dsplift/fm-tone.inc"

/* The three decimal offset loses its leading zero to fit the sign. */
static void offset(uint32_t *c, int x, unsigned raw)
{
    int v = (int)((raw * 2000) >> 15) - 1000;
    if (v) {
        line(c, x - 8, 21, x - 6, 21);
        if (v > 0)
            line(c, x - 7, 20, x - 7, 22);
    }
    unsigned n = v < 0 ? -v : v;
    if (n == 1000 || !v) {
        int i = x - (v ? 4 : 6);
        digit(c, digits, i, 19, n / 1000);
        point(c, i + 4, 23, 1);
        digit(c, digits, i + 6, 19, 0);
        digit(c, digits, i + 10, 19, 0);
    } else {
        point(c, x - 4, 23, 1);
        digit(c, digits, x - 2, 19, n / 100);
        digit(c, digits, x + 2, 19, n / 10);
        digit(c, digits, x + 6, 19, n);
    }
}

static void dk_fm_render(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared)
{
    switch (page) {
    case 0:
        panel0(c, v);
        break;
    case 1:
        panel1(c, v);
        envelope(c, 0, 1, v[0], v[1], v[2], v[8], v[9] != 0);
        envelope(c, 27, 1, v[4], v[5], v[6], v[12], v[13] != 0);
        break;
    case 2:
        panel2(c, v);
        break;
    default:
        panel3(c, v);
        for (int i = 0; i < 4; i++)
            offset(c, 54 + 20 * i, v[i]);
        for (int i = 5; i < 8; i++) {
            unsigned n = v[i] >> 8;
            int x = 74 + 20 * (i - 5) - (n > 99 ? 5 : n > 9 ? 3 : 1);
            if (n > 99) {
                digit(c, digits, x, 49, n / 100);
                x += 4;
            }
            if (n > 9) {
                digit(c, digits, x, 49, n / 10);
                x += 4;
            }
            digit(c, digits, x, 49, n);
        }
    }
    routing(c, limit((page ? shared : v[0]) >> 8, 7));
}

static void toggle(uint32_t *c, int x, int y, int on)
{
    const uint8_t letters[] = {31, 17, 31, 0, 31, 1, 30, 0, 31, 5, 1, 0, 31, 5, 1};
    for (int i = -10; i <= 10; i++)
        c[2 * (x - 17 + i)] &= ~(31u << (y - 32));
    for (int i = 0; i < (on ? 7 : 11); i++) {
        unsigned index = i < 4 || on ? i : i + 4;
        c[2 * (x - 17 + i - (on ? 3 : 5))] |= (uint32_t)letters[index] << (y - 32);
    }
}

static void dk_fm_edit(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared,
                       unsigned knob)
{
    unsigned algo = limit((page ? shared : v[0]) >> 8, 7);
    unsigned mask = op_masks[32 * algo + page * 8 + knob];
    for (unsigned i = 0; i < 4; i++)
        if (mask & (1u << i)) {
            const uint8_t *box = op_positions + 12 * algo + 3 * i;
            for (unsigned j = 0; j < box[2]; j++)
                for (unsigned y = box[1]; y < box[1] + 7u; y++)
                    c[2 * (box[0] + j - 17) + (y < 32)] ^= 1u << (y & 31);
        }
    int x = 54 + 20 * (knob % 4), y = knob < 4 ? 32 : 59;
    if (!page && knob >= 4) {
        int raw = (int)v[knob] - (knob == 4 ? 0x3f00 : knob == 7 ? 0x4000 : 0);
        caption(c, digits, x, y, 9, raw, knob >= 6 ? 0 : 2);
    } else if (page == 1) {
        const int centres[] = {62, 80, 98, 114};
        caption(c, digits, centres[knob % 4], y, 6, v[knob], 0);
    } else if (page == 2) {
        if (knob % 4 == 0)
            caption(c, digits, x, y, 9, v[knob], 0);
        else if (knob % 4 != 3)
            toggle(c, x, y, v[knob] != 0);
    }
}
