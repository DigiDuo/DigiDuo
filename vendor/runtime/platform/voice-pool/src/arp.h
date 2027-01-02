/* DigiDuo track arpeggiator. Storage order is key-down order. Pitch order
   is computed only at step boundaries, never once per audio block. */
#ifndef VP_ARP_H
#define VP_ARP_H
#include <stdint.h>

/* The resident ColdFire image has no libc. */
static inline void arp_copy(void *dst, const void *src, unsigned n)
{
    volatile uint8_t *d = dst;
    const uint8_t *s = src;
    for (unsigned i = 0; i < n; i++)
        d[i] = s[i];
}

enum { ARP_OFF, ARP_TRUE, ARP_UP, ARP_DOWN, ARP_CYCLE };
typedef struct {
    uint8_t mode, speed, range, nlen, length, previous;
    uint16_t muted;
    int8_t offsets[16];
} arp_config;
extern arp_config vp_arp[16];
void arp_save(void);
void arp_load(void);
extern arp_config arp_play[16];
void arp_follow(unsigned t);
void arp_default(arp_config *cfg);
void vp_arp_open(unsigned track);

/* Raw panel counts, without velocity acceleration. Keep partial turns
   independent and discard the remainder when the direction changes. */
static inline int arp_delta(int8_t *rest, unsigned knob, int count)
{
    int unit = knob == 1 || knob == 3 ? 24 : knob == 2 || knob == 8 ? 12 : 10;
    if ((*rest < 0) == (count < 0))
        count += *rest;
    *rest = count % unit;
    return count / unit;
}

static inline void arp_toggle(arp_config *a)
{
    a->mode = a->mode ? ARP_OFF : a->previous;
}

/* The DSP block clock runs at 1500 Hz. Unsigned subtraction handles wrap. */
static inline int arp_held(uint32_t start, uint32_t now)
{
    return now - start >= 450; /* 300 ms */
}

typedef struct {
    int32_t left;
    uint16_t velocity;
    int8_t key;
    uint8_t pitch, live;
} arp_key;
typedef struct {
    arp_key held[16];
    int32_t until_step;
    uint8_t count, step, last, octave, descending;
} arp_track;

static inline void arp_remove(arp_track *a, unsigned i)
{
    --a->count;
    for (; i < a->count; i++)
        arp_copy(&a->held[i], &a->held[i + 1], sizeof(arp_key));
}

static inline void arp_advance(arp_track *a, int32_t ticks, int release)
{
    if (!a->count)
        return;
    a->until_step -= ticks;
    for (unsigned i = a->count; i; i--) {
        arp_key *k = &a->held[i - 1];
        if ((!k->live && release && k->left <= 0) ||
            (k->left > 0 && (k->left -= ticks) <= 0))
            arp_remove(a, i - 1);
    }
}

static inline void arp_key_event(arp_track *a, const arp_key *key, int on)
{
    for (unsigned i = 0; i < a->count; i++) {
        if (a->held[i].key == key->key && a->held[i].live == key->live) {
            if (on)
                arp_copy(&a->held[i], key, sizeof *key);
            else
                arp_remove(a, i);
            return;
        }
    }
    if (!on || a->count == 16)
        return;
    if (!a->count) {
        a->until_step = 0;
        a->step = a->octave = a->descending = 0;
        a->last = 255;
    }
    arp_copy(&a->held[a->count++], key, sizeof *key);
}

/* 1500 blocks/s at BPM * 120 ticks/block = 43,200,000 ticks/whole.
   Offset pattern and chord cycles have independent lengths. */
static inline int arp_next(arp_track *a, const arp_config *cfg, arp_key *out)
{
    unsigned mode = cfg->mode;
    static const int32_t ticks[23] = {
        43200000, 32400000, 21600000, 16200000, 14400000, 10800000, 8640000, 8100000,
        7200000, 5400000, 4320000, 4050000, 3600000, 2700000, 2160000, 2025000,
        1800000, 1350000, 1080000, 900000, 675000, 540000, 450000
    };
    if (!mode || !a->count || a->until_step > 0 || cfg->speed > 22)
        return 0;
    a->until_step += ticks[cfg->speed];
    if (a->step >= cfg->length || a->step >= 16)
        a->step = 0;
    unsigned step = a->step++;
    if (cfg->muted >> step & 1)
        return 0; /* muted steps consume time but no chord note */
    unsigned n = a->count;
    uint8_t order[16];
    for (unsigned i = 0; i < n; i++) {
        unsigned j = i;
        while (mode != ARP_TRUE && j && a->held[order[j - 1]].pitch > a->held[i].pitch) {
            order[j] = order[j - 1];
            j--;
        }
        order[j] = (uint8_t)i;
    }
    unsigned index = 0;
    while (index < n && a->held[order[index]].pitch != a->last)
        index++;
    if (index == n) {
        index = mode == ARP_DOWN ? n - 1 : 0;
        /* As on DN2, the first live key sounds immediately. */
        if (!step && a->last == 255 && a->held[0].live) {
            for (unsigned j = 0; j < n; j++)
                if (order[j] == 0)
                    index = j;
        } else if (a->last != 255 && mode != ARP_TRUE) {
            /* The last key was released between steps. Continue at the
               next pitch in the direction of travel. */
            unsigned j = 0;
            while (j < n && a->held[order[j]].pitch < a->last)
                j++;
            if (mode == ARP_DOWN || (mode == ARP_CYCLE && a->descending)) {
                if (j)
                    index = j - 1;
                else {
                    a->octave++;
                    a->descending = 0;
                }
            } else if (j < n) {
                index = j;
            } else if (mode == ARP_CYCLE) {
                index = n - 1;
                a->descending = 1;
            } else {
                a->octave++;
            }
        }
    } else if (mode == ARP_CYCLE && n > 1) {
        if (a->descending && !index) {
            a->descending = 0;
            a->octave++;
        } else if (index == n - 1) {
            a->descending = 1;
        }
        index = a->descending ? index - 1 : index + 1;
    } else if (mode == ARP_DOWN) {
        if (!index) {
            index = n;
            a->octave++;
        }
        index--;
    } else if (++index == n) {
        index = 0;
        a->octave++;
    }
    if (a->octave >= cfg->range)
        a->octave = 0;
    arp_copy(out, &a->held[order[index]], sizeof *out);
    a->last = out->pitch;
    int pitch = out->pitch + 12 * a->octave + cfg->offsets[step];
    if (pitch < 0 || pitch > 127)
        return 0;
    out->pitch = (uint8_t)pitch;
    /* Measured on DN2 1.12: the counter uses the next displayed length.
       The final position holds until note-off. */
    unsigned i = cfg->nlen + 1;
    if (i >= 128)
        out->left = 0;
    else if (i <= 62)
        out->left = (i + 2) * 84375;
    else if (i <= 78)
        out->left = 5400000 + (i - 62) * 337500;
    else if (i <= 94)
        out->left = 10800000 + (i - 78) * 675000;
    else if (i <= 110)
        out->left = 21600000 + (i - 94) * 1350000;
    else if (i <= 123)
        out->left = 43200000 + (i - 110) * 10800000;
    else
        out->left = (i - 119) * 43200000;
    return 1;
}
#endif
