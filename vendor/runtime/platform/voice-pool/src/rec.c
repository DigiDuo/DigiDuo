/* core/voice-pool: live recording on a pool track (an audio track at VOICES above 1): a note recorded on a step that holds a trig
   is added to the trig's note list with its own velocity (a later pass overdubs a note under a chord instead of replacing it), and each note's
   length is set when its own key is let go. A step without a trig gets a new one from the stock recorder.
   Keyboard chords on audio tracks store the expanded notes for direct or arpeggiated playback. MIDI tracks remain stock.

   vp_rec_note stands in the recorder's call (cf.voice.hook.rec_note, the UI task), vp_rec_len the length call of the recorder's note-off
   (cf.voice.hook.rec_len, through vp_rec_len_shim in hooks.s, which adds the note). A trig holds NL_MAX notes; a note over that is dropped
   (as stock drops a fifth). */
#include <stdint.h>

#include "chord.h"
#include "notes.h"
#include "pool.h"

extern uint8_t vp_nl_cut; /* guard.c */

#pragma GCC optimize("no-jump-tables", "no-tree-loop-distribute-patterns")

/* Anchors (module.toml [object.externs], ports/fw/voice.toml). */
extern void vp_stock_rec(void *project, uint32_t track, int32_t note, int32_t vel, int32_t fresh,
                         int32_t step, int32_t micro, int32_t a, int32_t b, int32_t c);
extern void *vp_rec_pattern(void *project);
extern void *vp_rec_track(void *pattern, uint32_t track);
extern int32_t vp_track_len(void *track);
extern int32_t vp_rec_step_map(void *track, int32_t step);
extern void vp_len_set_all(void *track, int32_t step, int32_t len);
extern uint32_t vp_stock_not_midi(void *obj, uint32_t track);
/* These return a byte in d0: the upper 24 bits are not theirs. */
extern uint32_t vp_trig_on(void *track, int32_t step);
extern uint32_t vp_rec_remap(void *track);
#define BYTE(x) ((x) & 0xffu)

#define SEQ_OBJ 0xf4 /* the recorder's argument of track_not_midi: project + 0xf4 */

/* A pool track: an audio track at VOICES DYN or above 1. */
static int listed(void *project, uint32_t track)
{
    return track < 16 && vp_poly(track) &&
           BYTE(vp_stock_not_midi((uint8_t *)project + SEQ_OBJ, track));
}

extern uint32_t vp_overdub(uint32_t pitch, const uint8_t notes[NL_MAX]);

/* Decode the relative bytes for Rust. Check representability before the
   stock recorder changes the step or binds a note-off to it. */
static uint32_t destination(const nl_elem *l, uint32_t n, int32_t note)
{
    if (note < 0 || note > 127 || n > NL_MAX)
        return NL_MAX;
    if (!n || l[0].note == NL_NONE)
        return 0;
    int32_t rel = note - l[0].note + NL_REL;
    if (rel < 0 || rel > 127)
        return NL_MAX;
    uint8_t notes[NL_MAX];
    notes[0] = l[0].note;
    for (uint32_t k = 1; k < NL_MAX; k++) {
        if (k >= n || l[k].note == NL_NONE)
            notes[k] = NL_NONE;
        else
            notes[k] = (uint8_t)(l[0].note + l[k].note - NL_REL);
    }
    return vp_overdub((uint32_t)note, notes);
}

/* The recorder pairs releases with the played key, which need not occur
   in the voicing. Keep the actual pitches even if the shape changes. */
typedef struct {
    void *track;
    uint8_t step, key, count, pitches[NL_MAX];
} recorded_chord;

enum { HELD_KEYS = 32 };
static recorded_chord held[HELD_KEYS];
static nl_elem list[NL_READ]; /* recorder UI task only */

static recorded_chord *binding(void *tr, int32_t key)
{
    recorded_chord *free = 0;
    for (unsigned i = 0; i < HELD_KEYS; i++) {
        if (held[i].track == tr && held[i].key == key)
            return &held[i];
        if (!held[i].track)
            free = &held[i];
    }
    return free;
}

/* Insert a whole chord with one pool write. Keep the original trig intact
   if the note pool is full. All notes inherit the same micro timing. */
static void record_chord(recorded_chord *r, void *tr, int32_t step, int32_t key,
                         int32_t vel, uint32_t n, unsigned count, int replace)
{
    static nl_elem merged[NL_MAX];
    if (!n || n > NL_MAX)
        return;
    uint32_t size = replace || n < NL_STOCK ? NL_STOCK : n;
    for (unsigned i = 0; i < size; i++) {
        merged[i] = i < n ? list[i] : list[0];
        if (replace || i >= n)
            merged[i].note = NL_NONE;
    }
    unsigned accepted = 0;
    for (unsigned i = 0; i < count; i++) {
        int32_t pitch = r->pitches[i];
        uint32_t k = destination(merged, size, pitch);
        if (k >= NL_MAX) {
            vp_nl_stats[1]++;
            continue;
        }
        if (k == size || merged[k].note == NL_NONE) {
            if (k == size)
                size++;
            merged[k] = merged[0];
            merged[k].note = k ? pitch - merged[0].note + NL_REL : pitch;
        }
        merged[k].vel = vel < 0 ? 0 : vel > 127 ? 127 : vel;
        r->pitches[accepted++] = pitch;
    }
    if (nl_write(tr, step, merged, size) < 0) {
        vp_nl_stats[2]++;
        nl_write(tr, step, list, n);
        return;
    }
    r->track = tr;
    r->key = key;
    r->step = step;
    r->count = accepted;
}

void vp_rec_note(void *project, uint32_t track, int32_t note, int32_t vel, int32_t fresh,
                 int32_t step, int32_t micro, int32_t a, int32_t b, int32_t c)
{
    int audio = track < 16 && BYTE(vp_stock_not_midi((uint8_t *)project + SEQ_OBJ, track));
    void *tr = audio ? vp_rec_track(vp_rec_pattern(project), track) : 0;
    recorded_chord *r = tr ? binding(tr, note) : 0;
    if (r)
        r->track = 0;
    /* Stopping transport can cancel a pending length callback. Recycle
       stale bindings rather than permanently exhausting the table. */
    static unsigned recycle;
    static uint8_t pitches[NL_MAX];
    unsigned count = tr && (unsigned)note < 128 ? chord_expand(track, note, pitches) : 0;
    if (count > NL_MAX)
        return;
    if (count) {
        if (!r)
            r = &held[recycle++ % HELD_KEYS];
        r->track = 0;
        for (unsigned i = 0; i < count; i++)
            r->pitches[i] = pitches[i];
    }
    if (!tr || (!count && !vp_poly(track))) {
        vp_nl_cut = 1;
        vp_stock_rec(project, track, note, vel, fresh, step, micro, a, b, c);
        vp_nl_cut = 0;
        return;
    }
    int32_t s = step < 0 ? 0 : step > 127 ? 127 : step;
    if (BYTE(vp_rec_remap(tr)))
        s = vp_rec_step_map(tr, s);
    if (s < 0 || s >= vp_track_len(tr) || !BYTE(vp_trig_on(tr, s))) {
        vp_stock_rec(project, track, note, vel, fresh, step, micro, a, b, c);
        if (count && s >= 0 && s < vp_track_len(tr) && BYTE(vp_trig_on(tr, s))) {
            uint32_t n = nl_read(tr, s, list, NL_READ);
            record_chord(r, tr, s, note, vel, n, count, 1);
        }
        return;
    }
    uint32_t n = nl_read(tr, s, list, NL_READ);
    if (count && n) {
        if (n > NL_MAX)
            return;
        vp_stock_rec(project, track, note, vel, 0, step, micro, a, b, c);
        record_chord(r, tr, s, note, vel, n, count, 0);
        return;
    }
    uint32_t index = destination(list, n, note);
    if (index == NL_MAX) {
        vp_nl_stats[1]++;
        return;
    }
    /* The stock recorder keeps its record of the note (the note-off finds the step by it); then the list as it was plus the note. */
    vp_stock_rec(project, track, note, vel, 0, step, micro, a, b, c);
    nl_add(tr, s, list, n, index, note, vel);
}

/* The length of a note let go in live recording: on a pool track that note's own. */
void vp_rec_len(void *track, int32_t step, int32_t len, int32_t note, void *project)
{
    recorded_chord *r = binding(track, note);
    if (r && r->track && r->step == step) {
        r->track = 0;
        uint32_t n = nl_read(track, step, list, NL_READ);
        if (!n || n > NL_MAX || list[0].note == NL_NONE)
            return;
        for (unsigned i = 0; i < n; i++) {
            if (list[i].note == NL_NONE)
                continue;
            int32_t pitch = i ? list[0].note + list[i].note - NL_REL : list[0].note;
            for (unsigned j = 0; j < r->count; j++)
                if (r->pitches[j] == pitch)
                    list[i].len = len;
        }
        nl_write(track, step, list, n);
        return;
    }
    if (listed(project, nl_track(track)) && step >= 0 && step < vp_track_len(track)) {
        nl_elem e;
        /* the note's own entry; a note that has none (dropped: the trig or the pool was full) changes no other note's length */
        if (nl_set_len(track, step, note, len) || nl_read(track, step, &e, 1))
            return;
    }
    vp_len_set_all(track, step, len);
}
