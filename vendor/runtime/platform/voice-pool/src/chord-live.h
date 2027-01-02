/* The keyboard and MIDI merge into live audio events. Store the original
   key for release even when the shape, mode or memory slot changes. */
#include "chord.h"

enum { LIVE_CHORD = 3, PREVIEW = 4, ARP_CHORD = 2 };

static int chord_audio(unsigned t)
{
    const volatile uint8_t *kit = vp_kit;
    return kit && t < 16 && kit[0x34 + t * 0x450 + 0xa2] != 5;
}

/* UI producer, block interrupt consumer. Publish count last. A separate
   voice lifetime keeps the preview out of recording and the held arp. */
static volatile struct {
    uint8_t count, track, pitch[16];
} preview;

void vp_chord_preview(unsigned t, const uint8_t *pitches, unsigned count)
{
    if (!chord_audio(t) || !count || count > NL_MAX)
        return;
    preview.count = 0;
    preview.track = t;
    for (unsigned i = 0; i < count; i++)
        preview.pitch[i] = pitches[i];
    preview.count = count;
}

static unsigned chord_notes(const event *e, tnote *out)
{
    static uint8_t pitch[NL_MAX];
    unsigned n;
    if (e->kind == PREVIEW) {
        n = preview.count;
        for (unsigned i = 0; i < n; i++)
            pitch[i] = preview.pitch[i];
        preview.count = 0;
    } else {
        if (!e->live || e->kind == 3 || e->note < 0 || !chord_audio(e->track))
            return 0;
        chord_learn_note(e->track, e->note);
        n = chord_expand(e->track, e->note, pitch);
    }
    if (n <= NL_MAX)
        for (unsigned i = 0; i < n; i++) {
            out[i].d = (int8_t)(pitch[i] - e->note);
            out[i].own = e->kind == PREVIEW ? PREVIEW : LIVE_CHORD;
            out[i].vel = e->vel;
            out[i].acd = e->acd;
        }
    return n;
}

/* An arp chord can share pitches with another held chord. Keep each pitch
   once, with a bit per holding key. The small ids travel with the arp's
   entries as its gate timer removes notes and shifts the list. */
typedef struct {
    int8_t root[16];
    uint16_t holders[16];
} chord_keys;
static chord_keys chord_arp[16];

static unsigned chord_press(arp_track *a, chord_keys *keys, int8_t root)
{
    unsigned busy = 0;
    for (unsigned i = 0; i < a->count; i++)
        if (a->held[i].live == ARP_CHORD)
            busy |= keys->holders[(unsigned)a->held[i].key];
    unsigned free_key = 0;
    for (unsigned i = 0; i < 16; i++) {
        if (!(busy >> i & 1))
            free_key = i + 1;
        else if (keys->root[i] == root)
            return 0; /* stock mono stack reasserted an earlier key */
    }
    if (!free_key)
        return 0;
    keys->root[free_key - 1] = root;
    return 1u << (free_key - 1);
}

static void chord_arp_add(arp_track *a, chord_keys *keys, unsigned holder, arp_key *key)
{
    unsigned used = 0;
    for (unsigned i = 0; i < a->count; i++) {
        const arp_key *k = &a->held[i];
        if (k->live != ARP_CHORD)
            continue;
        unsigned id = (unsigned)k->key;
        if (k->pitch == key->pitch) {
            keys->holders[id] |= holder;
            return;
        }
        used |= 1u << id;
    }
    if (a->count == 16)
        return;
    unsigned id = 0;
    while (used >> id & 1)
        id++;
    keys->holders[id] = holder;
    key->live = ARP_CHORD;
    key->key = (int8_t)id;
    arp_key_event(a, key, 1);
}

static void chord_arp_release(arp_track *a, chord_keys *keys, int8_t root)
{
    unsigned released = 0;
    for (unsigned i = 0; i < 16; i++)
        if (keys->root[i] == root)
            released |= 1u << i;
    for (unsigned i = a->count; i; i--) {
        const arp_key *k = &a->held[i - 1];
        if (k->live == ARP_CHORD && !(keys->holders[(unsigned)k->key] &= ~released))
            arp_remove(a, i - 1);
    }
}
