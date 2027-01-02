/* The menu supplies device settings at boot. Stock sounds may use every
   slice, so only a valid DigiDuo extended sound gets embedded arp data.
   Preserve the stock loader's loop == start rule in the last four slots. */
#ifndef VP_ARP_STORE_H
#define VP_ARP_STORE_H

#include "arp.h"
extern const volatile uint8_t *volatile vp_kit;
extern int32_t dkrt_settings_put(const uint8_t *key, const uint8_t *value, uint32_t len);
arp_config vp_arp[16], arp_play[16];
static arp_config fallback[16], saved[16];
_Static_assert(sizeof(arp_config) == 24, "ARP1 format");

void arp_default(arp_config *cfg)
{
    cfg->mode = ARP_OFF;
    cfg->speed = 13;
    cfg->range = 1;
    cfg->nlen = 14;
    cfg->length = 16;
    cfg->previous = ARP_TRUE;
    cfg->muted = 0;
    for (unsigned i = 0; i < 16; i++)
        cfg->offsets[i] = 0;
}

static int valid(const arp_config *c)
{
    return c->mode <= ARP_CYCLE && c->previous >= ARP_TRUE && c->previous <= ARP_CYCLE &&
           c->speed <= 22 && c->range >= 1 && c->range <= 8 &&
           c->nlen <= 127 && c->length >= 1 && c->length <= 16;
}

static volatile uint8_t *preset_slot(unsigned t)
{
    volatile uint8_t *kit = (volatile uint8_t *)vp_kit;
    if (!kit)
        return 0;
    volatile uint8_t *sound = kit + 0x34 + 0x450 * t;
    volatile uint8_t *slab = sound + 0x140;
    if (sound[0xa2] < 16 || sound[0xa2] > 19 || slab[0] != 'D' || slab[1] != 'K' ||
        slab[2] != 'X' || slab[3] != '1' || slab[4] != sound[0xa2])
        return 0;
    return slab + 60 * 12;
}

static void put_preset(volatile uint8_t *p, const arp_config *cfg)
{
    const uint8_t *bytes = (const uint8_t *)cfg;
    p[0] = 0;
    for (unsigned i = 0; i < 3; i++) {
        volatile uint8_t *row = p + 12 + i * 12;
        for (unsigned j = 0; j < 12; j++)
            row[j] = bytes[8 * i + (j & 7)];
    }
    p[8] = 'A';
    p[1] = p[9] = 'R';
    p[2] = p[10] = 'P';
    p[3] = p[11] = '1';
    for (unsigned i = 4; i < 8; i++)
        p[i] = 0;
    p[0] = 'A';
}

/* Refresh on a new trig too, since a kit can change without opening ARP. */
void arp_follow(unsigned t)
{
    volatile uint8_t *p = preset_slot(t);
    arp_config cfg;
    /* Selecting a synth creates DKX1 before any arp is saved. Keep the
       track settings until an explicit preset (including OFF) overrides them. */
    if (p && p[0] == 'A' && p[1] == 'R' && p[2] == 'P' && p[3] == '1') {
        uint8_t *bytes = (uint8_t *)&cfg;
        for (unsigned i = 0; i < 3; i++)
            for (unsigned j = 0; j < 8; j++)
                bytes[8 * i + j] = p[12 + 12 * i + j];
        if (!valid(&cfg))
            arp_default(&cfg);
    } else {
        arp_copy(&cfg, &fallback[t], sizeof cfg);
    }
    arp_copy(&arp_play[t], &cfg, sizeof cfg);
}

void arp_load(void)
{
    for (unsigned t = 0; t < 16; t++) {
        arp_follow(t);
        arp_copy(&saved[t], &arp_play[t], sizeof(arp_config));
        arp_copy(&vp_arp[t], &arp_play[t], sizeof(arp_config));
    }
}

static void arp_init(const arp_config *stored)
{
    for (unsigned t = 0; t < 16; t++) {
        if (stored && valid(&stored[t]))
            arp_copy(&fallback[t], &stored[t], sizeof(arp_config));
        else
            arp_default(&fallback[t]);
    }
    arp_load();
}

void arp_save(void)
{
    int changed = 0;
    for (unsigned t = 0; t < 16; t++) {
        for (unsigned i = 0; i < sizeof(arp_config); i++) {
            if (((uint8_t *)&saved[t])[i] == ((uint8_t *)&vp_arp[t])[i])
                continue;
            volatile uint8_t *p = preset_slot(t);
            if (p)
                put_preset(p, &vp_arp[t]);
            else {
                arp_copy(&fallback[t], &vp_arp[t], sizeof(arp_config));
                changed = 1;
            }
            arp_copy(&saved[t], &vp_arp[t], sizeof(arp_config));
            arp_copy(&arp_play[t], &vp_arp[t], sizeof(arp_config));
            break;
        }
    }
    if (changed)
        dkrt_settings_put((const uint8_t *)"voice/arp1", (const uint8_t *)fallback, sizeof fallback);
}
#endif
