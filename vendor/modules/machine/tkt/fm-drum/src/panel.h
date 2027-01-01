#include "../../fm-panel.h"
#include "../../../../../out/dsplift/fm-drum.inc"

static void ratio(uint32_t *c, int y, unsigned raw)
{
    unsigned n = ((raw * 0x7cff) >> 15) + 1;
    int x = n % 1000 ? 25 : n >= 10000 ? 27 : 29;
    if (n >= 10000) {
        digit(c, digits, x, y, n / 10000);
        x += 4;
    }
    digit(c, digits, x, y, n / 1000);
    point(c, x + 4, y + 4, 1);
    digit(c, digits, x + 6, y, n / 100);
    if (n % 1000) {
        digit(c, digits, x + 10, y, n / 10);
        if (n < 10000)
            digit(c, digits, x + 14, y, n);
    }
}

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

static void dk_fm_render(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared)
{
    (void)shared;
    switch (page) {
    case 0:
        panel0(c, v);
        break;
    case 1:
        panel1(c, v);
        ratio(c, 20, v[0]);
        ratio(c, 47, v[4]);
        envelope(c, 0, 0, 0, v[1], v[2], 0, 1);
        envelope(c, 27, 0, 0, v[5], v[6], 0, 1);
        break;
    case 2:
        panel2(c, v);
        break;
    default:
        panel3(c, v);
        noise_band(c, v[4], v[5]);
    }
}

static void dk_fm_edit(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared,
                       unsigned knob)
{
    (void)shared;
    int x = 33 + 26 * (knob % 4), y = knob < 4 ? 32 : 59;
    if (page == 1 && knob % 4 == 0)
        return;
    if ((page == 2 && knob >= 6) || (page >= 2 && knob == 1 && v[knob] == 0x7f00)) {
        const uint8_t off[] = {14, 17, 17, 14, 0, 31, 5, 5, 1, 0, 31, 5, 5, 1};
        const uint8_t on[] = {14, 17, 17, 14, 0, 31, 2, 4, 31};
        const uint8_t inf[] = {31, 0, 31, 2, 4, 31, 0, 31, 5, 5, 1};
        const uint8_t *word = knob == 1 ? inf : v[knob] ? on : off;
        int width = knob == 1 ? 11 : v[knob] ? 9 : 14;
        for (int j = -11; j <= 11; j++)
            c[2 * (x - 17 + j)] &= ~(31u << (y - 32));
        for (int j = 0; j < width; j++)
            c[2 * (x - 17 + j - width / 2)] |= (uint32_t)word[j] << (y - 32);
        return;
    }
    const uint8_t decimals[4][8] = {{2, 2, 0, 0, 2, 2, 0, 2},
                                    {0, 1, 1, 0, 0, 1, 1, 0},
                                    {2, 2, 0, 0, 0, 0, 0, 0},
                                    {2, 2, 2, 0, 0, 0, 0, 0}};
    int n = v[knob];
    if (!page && !knob)
        n -= 0x4000;
    if (!page && knob == 3)
        n += 256;
    caption(c, wide, x, y, 11, n, decimals[page][knob]);
}
