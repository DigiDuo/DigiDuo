#include "../../fm-panel.h"

static void swarm(uint32_t *c, const uint8_t *x, unsigned mix)
{
    int top = 27 - (int)(mix * 12 / 32512);
    for (int k = 0; k < 3; k++)
        for (int y = top; y <= 27; y++) {
            if (y == top + 1)
                continue;
            point(c, x[k], y, 1);
            point(c, 196 - x[k], y, 1);
        }
}

#include "../../../../../out/dsplift/swarmer.inc"
static void dk_fm_render(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared)
{
    (void)page;
    (void)shared;
    panel0(c, v);
}

#include "../../osc-caption.h"
static void dk_fm_edit(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared,
                       unsigned knob)
{
    (void)shared;
    int value = v[knob];
    unsigned decimals = 0;
    (void)page;
    if (knob == 0) {
        value -= 0x4000;
        decimals = 2;
    } else if (knob == 4)
        value -= 512;
    osc_caption(c, knob, value, decimals, 0);
}
#define osc_draws dk_fm_draws
