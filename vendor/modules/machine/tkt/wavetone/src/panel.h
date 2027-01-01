#include "../../fm-panel.h"
static void noise_band(uint32_t *c, unsigned base, unsigned width)
{
    int a = 21 + (base * 51) / 32768, b = a + (width * 51) / 32768;
    for (int x = 22; x < 71; x++) {
        int y = 46 + (x < a ? a - x : x > b ? x - b : 0);
        if (y < 56)
            point(c, x, y, 1);
        if (x == a || x == b)
            for (int j = 42; j < 56; j += 2)
                point(c, x, j, 1);
    }
}

static void noise_env(uint32_t *c, const uint16_t *v)
{
    int a = 21 + scale(v[0], 26), h = a + scale(v[1], 26), d = h + scale(v[2], 26);
    int end = v[2] == 32512 ? 13 : 29;
    line(c, 21, 29, a, 13);
    line(c, a, 13, h, 13);
    line(c, h, 13, d, end);
    if (d != 97)
        line(c, d < 97 ? d : 97, end, d > 97 ? d : 97, end);
    for (int y = 15; y <= 29; y += 2) {
        point(c, a, y, 1);
        point(c, h, y, 1);
    }
    if (v[1] == 32512) {
        int x = a + 13;
        static const uint8_t note[] = {8, 14, 15, 9, 8, 8, 8, 8, 8, 7, 15, 15, 14};
        for (int j = 0; j < 13; j++)
            for (int i = 0; i < 4; i++)
                if (note[j] & (8 >> i))
                    point(c, x + i - (j >= 9 ? 3 : 0), 15 + j, 1);
    }
    handle(c, h, 13);
    handle(c, a, 13);
    point(c, h, 13, 0);
    handle(c, d, end);
}

#include "../../../../../out/dsplift/wavetone.inc"
static void dk_fm_render(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared)
{
    (void)shared;
    if (page == 0)
        panel0(c, v);
    else if (page == 1) {
        panel1(c, v);
        for (int k = 0; k <= 4; k += 4)
            if (v[k] > 12800 && v[k] < 13056)
                point(c, 33, k ? 48 : 21, 1);
    } else
        panel2(c, v);
}

#include "../../osc-caption.h"
static void dk_fm_edit(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared,
                       unsigned knob)
{
    (void)shared;
    int value = v[knob];
    unsigned decimals = 0;
    if (page == 0 && knob % 4 == 0) {
        value -= 0x4000;
        decimals = 2;
    } else if (page == 0 && knob % 4 == 2) {
        /* Phase distortion is shown as a percentage. */
        osc_caption(c, knob, value, 0, 1);
        return;
    } else if (page == 1 && knob % 4 == 0) {
        value -= 12800;
        decimals = (value % 1280 == 0) ? 1 : 2;
        value = value / 5;
    } else if (page == 1 && knob != 7) {
        /* Table, modulation and reset already show the selected mode. */
        return;
    }
    osc_caption(c, knob, value, decimals, 0);
}
#define osc_draws dk_fm_draws
