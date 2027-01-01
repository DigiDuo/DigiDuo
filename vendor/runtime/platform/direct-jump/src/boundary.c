/* The renderer consumes one step behind the sequencer. On a manual jump,
   replace the outgoing step already in the timed queue. The regular reader
   continues preparing the following step. All calls run inside the tick. */
#include <stdint.h>

typedef uint32_t *reader(uint32_t, uint8_t *, uint8_t *, uint32_t, void *, int32_t *, int32_t *);
extern reader dj_read, dj_step_trig_alt;
extern uint8_t *dj_pattern, *dj_scheduled_kit;
extern uint32_t dj_running_tracks[16];
extern uint16_t dj_prior_step;
extern uint8_t dj_prior_track_step[16];
extern void dj_visit_pending(uint32_t, void (*)(uint32_t *, uint32_t), uint32_t);
extern void dj_enqueue(uint32_t *, uint32_t);

/* Same cancellation flag as the stock change. The queue retains ownership
   of the event, any lock block and the linked MIDI payload. */
static void cancel(uint32_t *event, uint32_t unused)
{
    (void)unused;
    if ((event[0] == 0 || event[0] == 3) && event[4] < 16 && event[5] == 1)
        event[5] = UINT32_MAX;
}

void dj_boundary(uint32_t now)
{
    uint8_t *pattern = dj_pattern;
    uint8_t *kit = dj_scheduled_kit;
    uint32_t alternate = *(uint16_t *)(kit + 0x552e);
    dj_visit_pending(now - 1, cancel, 0);
    for (unsigned t = 0; t < 16; ++t) {
        if (dj_running_tracks[t] != 1)
            continue;
        unsigned length = ((unsigned)pattern[t * 0x6a5 + 0x48c] << 8) | pattern[t * 0x6a5 + 0x48d];
        unsigned step = pattern[0x1db79] == 1 ? dj_prior_track_step[t] : dj_prior_step;
        if (pattern[0x1db79] != 1)
            length = *(uint16_t *)(pattern + 0x1db74);
        if (!length || length > 128)
            continue;
        int32_t micro = 0, swing = 0;
        reader *read = (alternate & (1u << t)) ? dj_step_trig_alt : dj_read;
        uint32_t *event = read(t, pattern, kit, step % length, 0, &micro, &swing);
        if (!event)
            continue;
        uint32_t base = now + swing;
        event[2] = base;
        int32_t offset = swing + 1500 * ((micro * (int32_t)event[3]) >> 16);
        dj_enqueue(event, now + (offset > 0 ? (uint32_t)offset : 0));
    }
}
