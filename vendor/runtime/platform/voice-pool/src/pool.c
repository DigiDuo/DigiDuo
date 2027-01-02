/* core/voice-pool: the shared voice pool (DT2 1.17, docs/plans/voice-pool.md). Runs in the block interrupt (vector 191), called by the hooks in
   hooks.s: vp_note_on and vp_note_off for every note event of the block, vp_frame once the frame for the next block is built.

   The DSP plays frame slot k on its voice pair 2k, 2k+1, whatever the slot holds; the ColdFire puts track t in slot t. VOICES, as on the Digitone II:
   a track at n (1 to 16) reserves n slots (its home slot first, then the next free ones after it, `reserve`); no other track uses them, and it plays
   on them only. A DYN track plays on the slots no track reserves, shared with the other DYN tracks. Each note-on takes a free slot of its set (a slot
   whose gate is released: the home slot first, else the one released longest ago), else a releasing note's, else the oldest note's (Nina style; a DYN
   track its own first). A reserved track at its count reuses its own oldest note. The frame then gets, in
   every slot, the words and the sound block of the track that owns it, with the note's own pitch and velocity, and the track masks (trig, release,
   filter trig, filter release, the type-1 event) move with the slots. A slot that changes track while it may still sound is first faded: its volume
   word goes to 0 for VP_FADE blocks, then the new note starts (also a note left on a slot that a settings change gave to another track). With every
   track at VOICES 1 each track reserves its home slot, the slots never move and the frame is the stock one. */
#include <stdint.h>

#include "notes.h"
#include "pool.h"

#pragma GCC optimize("no-jump-tables", "no-tree-loop-distribute-patterns")
#include "arp.h"

/* Anchors (module.toml [object.externs]). */
extern volatile uint8_t vp_frame_buf[];   /* cf.voice.value.frame: the frame of the next block */
extern volatile int32_t vp_pitch[16];     /* cf.voice.value.pitch: the last note-on's note << 16 */
extern volatile uint16_t vp_velocity[16]; /* cf.voice.value.velocity */
extern volatile int32_t
    vp_amp_left[32]; /* cf.voice.value.amp_left: [t] the amp length, [16 + t] the filter length */
extern volatile int32_t vp_block_ticks; /* cf.voice.value.block_ticks */
extern const int32_t
    vp_len_table[129]; /* cf.voice.data.len_table: a length's counter at [len + 1] (len -1: [0]) */
extern uint32_t vp_stock_not_midi(void *obj, uint32_t track); /* cf.voice.fn.track_not_midi */
extern volatile uint32_t
    vp_rec_lit; /* cf.link.site.reply_copy_lit: the literal is the address of the copy of the DSP's last reply record */

/* The DSP's report of the slots whose amp envelope sounds (src/dsp/para.s): one word of the reply record, 0x5D01 << 16 | 16 bits. */
#define REC_SND                                                                                    \
    0x08 /* the reply record's header +0x08: read by no stock ColdFire code, outside the Overbridge rows */
#define SND_MAGIC 0x5d01u
static uint16_t g_snd;
static uint8_t g_snd_ok;
static uint16_t
    g_type[16]; /* each track's machine type (frame word 0x94 + 2t of the stock build) */

/* Frame layout (finding: docs/plans/voice-pool.md section 2). Byte offsets into the frame. */
#define F_TRIG 0x22
#define F_REL 0x24
#define F_FTRIG 0x26
#define F_FREL 0x28
#define F_EVT1 0x73a
#define F_SOUND 0xda /* + 0x60 t: the sound block */
#define SOUND_LEN 0x60
#define GAP_LO                                                                                     \
    0x14 /* sound block bytes 0x14..0x1f: the slice bounds, written only by a type-6 trig */
#define GAP_LEN 12
#define SOUND_VOL 0x50 /* AMP VOL (mirror 59) in the sound block */
#define SOUND_REL 0x46 /* AMP REL (mirror 54) */
#define TYPE_SLICE 6
#define NWORDS 11
static const uint16_t WORD_OFF[NWORDS] = {0x02,  0x34,  0x54,  0x74,  0x94, 0xb4,
                                          0x73c, 0x75c, 0x77c, 0x79c, 0x7bc};
#define W_PITCH 0
#define W_VEL 1
#define W_TYPE 4

#define FLAG_SAMPLE 0x80
#define FLAG_FILTER 0x200
#define FLAG_LFO 0x400

#define NQ 48 /* note events per block */

#define SOURCE_MAGIC 0xd200
/* 1/100 cent to 1/256 semitone, rounded */
static inline int32_t fine256(int32_t f)
{
    return (f * 256 + (f < 0 ? -5000 : 5000)) / 10000;
}
#define SOURCE_CHECK 0x5a5a

typedef struct {
    uint8_t owner; /* the track whose notes the slot plays (counts toward its VOICES) */
    uint8_t src;  /* the track whose sound is in the slot this block (the old owner while fading) */
    uint8_t gate; /* amp gate held */
    uint8_t fgate; /* filter gate held */
    uint8_t cur;   /* in the owner's latest note-on (follows its slide); else the pitch is frozen */
    uint8_t pend;  /* blocks left of the fade before the pending note starts; 0 none */
    uint8_t used;  /* the slot has played a note */
    uint8_t prel;  /* a release came for the pending note */
    uint8_t
        fresh; /* the note started this block: its pitch word is worked out once even when a newer note already took `cur` */
    uint8_t
        own; /* a note of a trig's list after NOT1: it ends at its own length, not with the track's (stock) gate */
    int8_t note; /* the raw note byte of the note (note-off match) */
    uint8_t
        live; /* a live note (played, not a sequencer trig): it ends at its note-off, never with the track's gate */
    uint8_t pn;     /* the transposed note, 0..127 */
    uint16_t pword; /* the pitch word (frozen when not cur) */
    uint16_t vel;   /* the velocity word */
    int32_t acd;    /* ticks left of the amp length; 0 none */
    int32_t fcd;    /* ticks left of the filter length */
    uint32_t t_on;  /* block of the note-on */
    uint32_t t_off; /* block of the release */
    uint32_t
        win; /* blocks the release may still sound after t_off (from the track's AMP REL); 0xffffffff for ever */
    /* the pending note (while pend) */
    int8_t n_note;
    uint8_t n_pn;
    uint16_t n_vel;
    uint16_t n_flags;
    int32_t n_acd;
    uint8_t n1;   /* the first note is held (gate = n1 or p_gate while a second note is on) */
    /* ANALOG: the virtual voice of each note */
    uint8_t vv;
} voice;

typedef struct {
    uint8_t kind; /* 1 on, 2 off */
    uint8_t track;
    uint8_t live; /* a live note: its priority above a sequencer trig's */
    int8_t note;
    int16_t idx;         /* a sequencer trig on a pool track: its first entry in `pool`; else -1 */
    const uint8_t *pool; /* the pattern's note pool */
    const uint8_t *tdat; /* the track's data (+0x480 its velocity, +0x481 its length) */
    uint16_t flags;
    uint16_t vel;
    int32_t pitch;
    int32_t acd;
} event;

/* A note of a trig: semitones from NOT1, its velocity word and its length's ticks (0 none). */
typedef struct {
    int8_t d;
    uint8_t own;
    uint16_t vel;
    int32_t acd;
} tnote;
static tnote g_tn
    [NL_MAX]; /* the notes of the trig vp_frame starts (the block interrupt's stack is small: not a local) */

uint8_t vp_voices
    [16] = {[0 ... 15] = VP_DYN};
static voice g_v[16];
static event g_q[NQ + 16 + 1]; /* one generated arp note per track and one preview */
static uint32_t g_nq;
static uint32_t g_now;
static uint8_t g_init;
static uint16_t g_mod;             /* slots written with another track's sound in the last block */
static uint16_t g_gap[16][GAP_LEN / 2]; /* the stock slice bounds of each slot */
static uint8_t g_lnote[16];        /* the transposed note of each track's last note-on */
/* Shadow of the stock frame: the words and the sound block of each track. */
static uint16_t g_sw[16][NWORDS];
/* Match the frame's halfword offset so the interior uses aligned longwords. */
typedef struct {
    uint16_t pad, sound[SOUND_LEN / 2], end_pad;
} sound_shadow;
static sound_shadow g_ss[16] __attribute__((aligned(4)));

/* Slice bounds are six halfwords at an even offset in the shared
   frame. Keep halfword access, as for the adjacent pitch fields. */
static inline void copy_gap(volatile uint16_t *dst, const volatile uint16_t *src)
{
    dst[0] = src[0];
    dst[1] = src[1];
    dst[2] = src[2];
    dst[3] = src[3];
    dst[4] = src[4];
    dst[5] = src[5];
}

/* DT2 frame + 0xda is two bytes past a longword boundary. Leave the
   two ends as halfwords. Never read or write an adjacent slot. */
typedef uint32_t copy_word __attribute__((may_alias));
static inline void copy_sound(volatile uint16_t *dst, const volatile uint16_t *src)
{
    volatile copy_word *out = (volatile copy_word *)(dst + 1);
    const volatile copy_word *in = (const volatile copy_word *)(src + 1);
    dst[0] = src[0];
#pragma GCC unroll 23
    for (uint32_t i = 0; i < SOUND_LEN / 4 - 1; ++i)
        out[i] = in[i];
    dst[SOUND_LEN / 2 - 1] = src[SOUND_LEN / 2 - 1];
}

/* Diagnostics, read by the device test: the last 32 note starts {block, track, slot, note, how}, the counts and the per-slot state. */
vp_log_entry vp_log[VP_LOG];
uint32_t vp_log_n;
uint32_t vp_stats[4]; /* note starts, steals (a gated note cut), fades, dropped events */
uint8_t vp_owner[16];
uint8_t vp_gate[16];
uint32_t vp_snd;     /* the DSP's report word of the last block */
uint8_t vp_vv[16];   /* the virtual voice (ANALOG) of the slot's first note */
int16_t vp_fine[16]; /* its fine pitch sent to the DSP, 1/100 cent */

static inline uint16_t rd16(uint32_t off)
{
    return *(volatile uint16_t *)(vp_frame_buf + off);
}
static inline void wr16(uint32_t off, uint16_t v)
{
    *(volatile uint16_t *)(vp_frame_buf + off) = v;
}
/* The voices track t reserves: 0 for DYN. */
uint32_t vp_reserve(uint32_t t)
{
    uint32_t v = vp_voices[t];
    return v == VP_DYN ? 0u : v > 16u ? 16u : v > 1u ? v : 1u;
}
/* A pool track: more than one voice (DYN, or a reservation of 2 and more); a track at 1 is the stock mono track. */
int vp_poly(uint32_t t)
{
    return vp_reserve(t) != 1u;
}

/* Rebuild only after a menu edit. The stock interface encodes DYN as 0xff,
   while the Rust plan uses the actual number of reserved voices. */
extern uint32_t vp_plan(const uint8_t counts[16], uint16_t masks[17]);
extern uint32_t vp_select(uint32_t track, uint32_t allowed, uint32_t started, uint32_t held,
                          uint32_t tails, uint32_t own, const uint32_t age[16]);

uint16_t vp_res[17];
static uint8_t g_vcfg[16];

static void reserve(void)
{
    for (uint32_t t = 0; t < 16; t++) {
        if (g_vcfg[t] == vp_voices[t])
            continue;
        uint8_t counts[16];
        for (uint32_t i = 0; i < 16; i++) {
            g_vcfg[i] = vp_voices[i];
            counts[i] = (uint8_t)vp_reserve(i);
        }
        vp_plan(counts, vp_res);
        break;
    }
}

#define TYPE_RT                                                                                    \
    7 /* the first type of an added machine (core/rows, the run-time machines of services/machines) */
static int type_rt(uint32_t t)
{
    return g_type[t] >= TYPE_RT;
}
static void init(void)
{
    for (uint32_t k = 0; k < 16; k++) {
        g_v[k].owner = (uint8_t)k;
        g_v[k].src = (uint8_t)k;
        g_v[k].cur = 1;
    }
    g_init = 1;
}


/* The slot of a pool track's held note `note` that has no length (a live key or a MIDI note; *second when it is the slot's second note), or 16.
   The stock keyboard is mono with a key stack: letting go of its latest key sends a note-on for the key held before it. On a pool track that key
   still holds its own voice, so the note-on starts nothing: a second voice would stay held when the key's one note-off releases the first. */
static uint32_t held_key(uint32_t t, int8_t note)
{
    if (!vp_poly(t)) /* one voice without PARA: the stock retrigger */
        return 16;
    for (uint32_t k = 0; k < 16; k++) {
        const voice *v = &g_v[k];
        if (v->owner != t)
            continue;
        if ((v->pend && !v->prel && v->n_note == note && v->n_acd <= 0) ||
            (!v->pend && v->gate && v->n1 && v->note == note && v->acd <= 0))
            return k;
    }
    return 16;
}

/* A note event's priority (+0x14) against the note that holds its track (cf.voice.site.seq_gate): sequencer trigs 1, live notes 2 (run time). */
#define EV_PRIO 0x14
#define EV_TYPE 4
#define PRIO_SEQ 1
/* The next DSP frame is sent at the start of the following interrupt.
   Bound live synth work here, before the stock per-note processing.
   Pattern trigs (including chord lists) keep their original block. */
/* Two live events use the spare time of the next block as well.
   The event hook checks this counter before consuming the list head. */
uint32_t vp_live_count;
static uint8_t recovering;

/* Same live kit layout as services/machines. The frame type can still
   refer to the previous machine until its first note. */
extern const volatile uint8_t *volatile vp_kit;

int vp_live_synth(const uint8_t *ev)
{
    if (*(const uint32_t *)ev > 1 || *(const int32_t *)(ev + EV_PRIO) <= PRIO_SEQ)
        return 0;
    uint32_t type = *(const uint32_t *)(ev + EV_TYPE);
    uint32_t t = *(const uint32_t *)(ev + 0x10);
    const volatile uint8_t *kit = vp_kit;
    if (!kit || t >= 16 || (type != 1 && type != 2) || !vp_poly(t))
        return 0;
    uint8_t machine = kit[0x34 + 0x450 * t + 0xa2];
    return machine >= 16 && machine <= 19;
}

uint32_t vp_under_n; /* note-ons let under a held note (read by the device test) */

/* cf.voice.hook.seq_gate: a note-on or note-off below the priority of the note that holds a pool track (a sequencer trig under a held live note)
   goes on: the pool plays the trig on other voices and the held note ends at its own note-off. Only while the pool holds a live note of the
   track (a sample trig's, so never on a MIDI track); a VOICES 1 track drops it (stock). */
int32_t vp_seq_under(uint32_t track, const uint8_t *ev)
{
    uint32_t type = *(const uint32_t *)(ev + EV_TYPE), k;
    if (track > 15 || !vp_poly(track) || (type != 1 && type != 2))
        return 0;
    for (k = 0; k < 16 && !(g_v[k].owner == track && g_v[k].live && g_v[k].n1 && !g_v[k].pend); k++)
        ;
    if (k == 16)
        return 0;
    if (type == 1)
        vp_under_n++;
    return 1;
}

void vp_note_on(uint32_t track, const uint8_t *entry, uint8_t *ev)
{
    uint32_t flags = *(const uint32_t *)(ev + 0x38);
    if (track > 15 || !(flags & FLAG_SAMPLE))
        return;
    if (g_nq >= NQ) {
        vp_stats[3]++;
        return;
    }
    vp_live_count += vp_live_synth(ev);
    event *e = &g_q[g_nq++];
    e->kind = 1;
    e->track = (uint8_t)track;
    e->note = (int8_t)entry[2];
    e->flags = (uint16_t)flags;
    e->pitch = vp_pitch[track];
    e->vel = vp_velocity[track];
    e->acd = vp_amp_left[track];
    e->live = *(const int32_t *)(ev + EV_PRIO) > PRIO_SEQ;
    e->idx = -1;
    /* A held key's note-on (held_key) restarts nothing: the track's LFOs and filter envelope lose their trig, unless a note-off of that key
       is already queued in this block (the key was struck again). */
    if (g_init && e->acd <= 0 && held_key(track, e->note) != 16) {
        uint32_t i = 0;
        while (i < g_nq - 1 &&
               !(g_q[i].kind == 2 && g_q[i].track == track && g_q[i].note == e->note))
            i++;
        if (i == g_nq - 1)
            *(uint32_t *)(ev + 0x38) = flags & ~(uint32_t)(FLAG_LFO | FLAG_FILTER);
    }
    /* The other notes of a sequencer trig are the next entries of its list (notes.h), read in vp_frame (the same interrupt: the list cannot
       change in between). Only for a pool track: a stock track plays NOT1 alone. */
    int32_t idx = *(const int32_t *)(ev + 0x20);
    arp_follow(track);
    if ((vp_poly(track) || arp_play[track].mode) && idx >= 0 && idx < NL_ENTRIES) {
        e->idx = (int16_t)idx;
        e->pool = *(const uint8_t *const *)(ev + 0x1c);
        e->tdat = *(const uint8_t *const *)(ev + 0x2c);
    }
}

#include "chord-live.h"

/* The notes of a note-on event: NOT1 as the stock code played it, then each further note of the trig's list with its own velocity and length (the
   track's for a byte with bit 7 set, as the block interrupt does for NOT1). */
static uint32_t trig_notes(const event *e, tnote *out)
{
    unsigned chord = chord_notes(e, out);
    if (chord)
        return chord <= NL_MAX ? chord : 0; /* empty memory slot */
    uint32_t n = 1;
    out[0].d = 0;
    out[0].own = 0;
    out[0].vel = e->vel;
    out[0].acd = e->acd;
    if (e->idx < 0)
        return 1;
    const uint8_t *p = e->pool;
    int32_t i = e->idx;
    for (uint32_t guard = 0; n < NL_MAX && guard < 4 * NL_MAX; guard++) {
        i = *(const int16_t *)(p + NL_LINK + 2 * i);
        if (i < 0 || i >= NL_ENTRIES)
            break;
        const uint8_t *en = p + 6 * i;
        if (en[2] == NL_NONE)
            continue;
        int32_t v = (int8_t)en[3] >= 0 ? en[3] : (int8_t)e->tdat[0x480];
        int32_t l = (int8_t)en[4] >= 0 ? en[4] : (int8_t)e->tdat[0x481];
        out[n].d = (int8_t)(en[2] - NL_REL);
        out[n].own = 1;
        out[n].vel = (uint16_t)(v << 8);
        out[n].acd = vp_len_table[(l < -1 ? -1 : l > 127 ? 127 : l) + 1];
        n++;
    }
    return n;
}

void vp_note_off(uint32_t track, const uint8_t *entry, const uint8_t *ev)
{
    if (track > 15)
        return;
    if (g_nq >= NQ) {
        vp_stats[3]++;
        return;
    }
    vp_live_count += vp_live_synth(ev);
    event *e = &g_q[g_nq++];
    e->kind = 2;
    e->track = (uint8_t)track;
    e->note = (int8_t)entry[2];
    e->live = *(const int32_t *)(ev + EV_PRIO) > PRIO_SEQ;
}

/* Does the track want a chord for a note recorded while others are held (0) or the stock answer? */
uint32_t vp_track_not_midi(void *obj, uint32_t track)
{
    if (track < 16 && vp_poly(track))
        return 0;
    return vp_stock_not_midi(obj, track);
}

static void log_start(uint32_t track, uint32_t k, uint32_t pn, uint32_t how)
{
    vp_log_entry *l = &vp_log[vp_log_n % VP_LOG];
    l->block = g_now;
    l->track = (uint8_t)track;
    l->slot = (uint8_t)k;
    l->note = (uint8_t)pn;
    l->how = (uint8_t)how;
    vp_log_n++;
    vp_stats[0]++;
}

static inline int active(const voice *v)
{
    return v->gate || v->pend;
}

/* The blocks a release of AMP REL `r` (0..127) may still sound: measured at REL 32 (the default), the tail of a stock sample voice is 60 dB down after
   about 5.5 s (8250 blocks); the release time is taken to double every 16 steps of REL (an estimate, docs/plans/voice-pool.md). REL 127: for ever. */
static uint32_t release_blocks(uint32_t r)
{
    static const uint16_t pow16[16] = {4096, 4277, 4467, 4664, 4871, 5087, 5312, 5547,
                                       5793, 6049, 6317, 6597, 6889, 7194, 7512, 7845};
    if (r >= 127)
        return 0xffffffffu;
    int32_t e = (int32_t)r - 32;
    uint32_t b = (8250u * pow16[e & 15]) >> 12;
    int32_t sh = e >> 4; /* floor */
    return sh >= 0 ? b << sh : b >> -sh;
}

/* A slot whose last note was released and may still sound (Nina style: these go after the free slots and before the held notes). */
static inline int releasing(const voice *v)
{
    if (active(v) || !v->used)
        return 0;
    if (g_snd_ok) /* the DSP's own envelope: in release and above -60 dB */
        return g_snd >> (uint32_t)(v - g_v) & 1;
    return g_now - v->t_off <
           v->win; /* no report (no core/dsp-voice in the image): the estimate from AMP REL */
}
static inline int is_free(const voice *v)
{
    return !active(v) && !releasing(v);
}

/* Feed Rust the actual envelope state so the allocator has no second clock,
   no duplicate gate records and no work on blocks without a note-on. */
static uint32_t pick(uint32_t track, uint32_t taken)
{
    static uint32_t age[16]; /* private to the block interrupt */
    uint32_t r = vp_reserve(track), set = r ? vp_res[track] : vp_res[16];
    /* Explicit mono keeps the stock last-note-wins rule. */
    if (r == 1)
        return track;
    uint32_t held = 0, tails = 0, own = 0;
    for (uint32_t k = 0; k < 16; k++) {
        uint32_t bit = 1u << k;
        if (!(set & bit) || (taken & bit))
            continue;
        const voice *v = &g_v[k];
        if (v->owner == track)
            own |= bit;
        if (active(v))
            held |= bit;
        else if (releasing(v))
            tails |= bit;
        age[k] = g_now - (((held | tails) & bit) ? v->t_on : v->t_off);
    }
    return vp_select(track, set, taken, held, tails, own, age);
}

static uint32_t vv_held(uint32_t t, const voice *skip)
{
    uint32_t m = 0;
    for (uint32_t k = 0; k < 16; k++) {
        const voice *v = &g_v[k];
        if (v->owner != t)
            continue;
        if (v != skip && v->n1 && v->gate)
            m |= 1u << v->vv;
    }
    return m;
}

static void start(voice *v, uint32_t track, int8_t note, uint32_t pn, uint16_t vel, int32_t acd,
                  uint32_t flags, int32_t fcd)
{
    v->owner = (uint8_t)track;
    v->src = (uint8_t)track;
    v->gate = 1;
    v->fgate = (flags & FLAG_FILTER) ? 1 : 0;
    v->fcd = v->fgate ? fcd : 0;
    v->used = 1;
    v->note = note;
    v->pn = (uint8_t)pn;
    v->vel = vel;
    v->acd = acd;
    v->t_on = g_now;
    v->fresh = 1;
    v->own = 0;
    v->n1 = 1;
    uint32_t held = (vp_vcm[track] & (VP_VCM_BACKTRACK | VP_VCM_RANDOM)) ? vv_held(track, v) : 0;
    v->vv = (uint8_t)vp_analog_assign(track, held);
}

/* Bits of `mask` (one per track) moved to the slots of each track's latest note-on; with `gate`, not to a trig's further notes that still count
   their own length (they end at it); one without a length (INF) ends with the track's gate, as NOT1 does (a STOP). */
static uint16_t remap(uint16_t mask, int gate)
{
    uint16_t out = 0;
    if (!mask)
        return 0;
    for (uint32_t k = 0; k < 16; k++)
        if ((g_v[k].cur || (gate && g_v[k].n1 && g_v[k].acd <= 0 && !g_v[k].live)) &&
            !g_v[k].pend && !(gate && g_v[k].own && g_v[k].acd > 0) && (mask >> g_v[k].owner & 1))
            out |= (uint16_t)(1u << k);
    return out;
}

static arp_track arp[16];

/* Capture key changes before allocation. Generated steps use the existing
   allocation, fades and per-note lengths, without re-entering the input queue. */
static uint16_t arp_events(int32_t ticks, uint16_t triggers, uint16_t releases)
{
    uint16_t mask = 0;
    for (unsigned t = 0; t < 16; t++) {
        if (!arp_play[t].mode || releases == 0xffff) {
            arp[t].count = 0;
            continue;
        }
        mask |= (uint16_t)(1u << t);
        arp_advance(&arp[t], ticks, releases >> t & 1);
    }
    if (!mask)
        return 0;
    for (unsigned i = 0; i < g_nq; i++) {
        event *e = &g_q[i];
        unsigned t = e->track;
        if (!(mask >> t & 1))
            continue;
        if (e->kind == 2) {
            if (e->live)
                chord_arp_release(&arp[t], &chord_arp[t], e->note);
            arp_key off;
            off.key = e->note;
            off.live = e->live;
            arp_key_event(&arp[t], &off, 0);
            continue; /* let the allocator release any pre-arp voice too */
        }
        e->kind = 0;
        if (!(triggers >> t & 1))
            continue;
        unsigned n = trig_notes(e, g_tn);
        unsigned holder = 0;
        if (n && g_tn[0].own == LIVE_CHORD) {
            holder = chord_press(&arp[t], &chord_arp[t], e->note);
            if (!holder)
                continue;
        }
        for (unsigned j = 0; j < n; j++) {
            int pitch = (e->pitch >> 16) + g_tn[j].d;
            arp_key key = {g_tn[j].acd, g_tn[j].vel, (int8_t)(e->note + g_tn[j].d),
                           (uint8_t)(pitch < 0 ? 0 : pitch > 127 ? 127 : pitch), e->live};
            if (holder)
                chord_arp_add(&arp[t], &chord_arp[t], holder, &key);
            else
                arp_key_event(&arp[t], &key, 1);
        }
    }
    for (unsigned t = 0; t < 16; t++) {
        arp_key next;
        if (!(mask >> t & 1) || !arp_next(&arp[t], &arp_play[t], &next))
            continue;
        event *e = &g_q[g_nq++];
        e->kind = 3;
        e->track = (uint8_t)t;
        e->live = !!next.live;
        /* Chord entry ids are not playable pitches. Their gate follows
           arp duration and the last holder, never an unrelated note-off. */
        e->note = next.live == ARP_CHORD ? -1 : next.key;
        e->pitch = (int32_t)next.pitch << 16;
        e->vel = next.velocity;
        e->flags = FLAG_SAMPLE | FLAG_FILTER;
        e->acd = next.left;
        e->idx = -1;
    }
    return mask;
}

void vp_frame(void)
{
    if (!g_init)
        init();
    reserve();
    g_now++;
    {
        const volatile uint16_t *rec = (const volatile uint16_t *)(uintptr_t)vp_rec_lit;
        uint32_t w =
            rec ? ((uint32_t)rec[REC_SND / 2] | ((uint32_t)rec[REC_SND / 2 + 1] << 16)) : 0;
        g_snd_ok = (w >> 16) == SND_MAGIC;
        g_snd = (uint16_t)w;
        vp_snd = w;
        for (uint32_t t = 0; t < 16; t++) {
            uint16_t ty = rd16(WORD_OFF[W_TYPE] + 2 * t);
            g_type[t] = ty;
        }
    }
    const int32_t q = vp_block_ticks;
    const uint16_t T = rd16(F_TRIG), R = rd16(F_REL), F = rd16(F_FTRIG), FR = rd16(F_FREL),
                   M = rd16(F_EVT1);
    uint16_t trig = 0, rel = 0, off = 0, ftrig = 0, frel = 0, taken = 0, noted = 0,
             kept = 0, started = 0, placed = 0;

    /* The DSP arms a retrigger one block after the frame trigger.
       Ramp the outgoing oscillator to zero during that last block. */
    static uint16_t previous_steals, rising;
    uint16_t steals = 0;

    uint16_t arping = arp_events(q, T, R);
    uint16_t audition = 0;
    if (preview.count) {
        unsigned t = preview.track;
        if (R == 0xffff || !chord_audio(t))
            preview.count = 0;
        else {
            event *e = &g_q[g_nq++];
            e->kind = PREVIEW;
            e->track = (uint8_t)t;
            e->live = 1;
            e->note = 0;
            e->pitch = 0;
            e->vel = 96 << 8;
            e->flags = FLAG_SAMPLE | FLAG_FILTER;
            e->acd = 0;
            e->idx = -1;
            audition = (uint16_t)(1u << t);
        }
    }
    /* Lengths of the notes that are not the latest of their track (the stock counters release the latest), and the fades. */
    for (uint32_t k = 0; k < 16; k++) {
        voice *v = &g_v[k];
        if (active(v) && ((v->own == 2 && !arp[v->owner].count) ||
                          (v->own == PREVIEW && (g_now - v->t_on >= 750 || audition)))) {
            if (v->pend)
                v->prel = 1;
            else {
                rel |= (uint16_t)(1u << k);
                frel |= (uint16_t)(1u << k);
            }
        }
        if (v->pend) {
            if (--v->pend == 0) { /* the fade is over: the pending note starts */
                uint8_t own = v->own;
                start(v, v->owner, v->n_note, v->n_pn, v->n_vel, v->n_acd, v->n_flags,
                      own ? v->n_acd : vp_amp_left[16 + v->owner]);
                v->own = own;
                trig |= (uint16_t)(1u << k);
                if (v->fgate)
                    ftrig |= (uint16_t)(1u << k);
                if (v->prel) {
                    rel |= (uint16_t)(1u << k);
                    v->prel = 0;
                }
                log_start(v->owner, k, v->pn, 2);
            }
            continue;
        }
        if (v->acd > 0 && (v->acd -= q) < 1 && (!v->cur || v->own))
            rel |= (uint16_t)(1u << k);
        if (v->fcd > 0 && (v->fcd -= q) < 1 && (!v->cur || v->own))
            frel |= (uint16_t)(1u << k);
    }

    /* The block's note events, in order. */
    for (uint32_t i = 0; i < g_nq; i++) {
        const event *e = &g_q[i];
        uint32_t t = e->track;
        if (e->kind ==
            2) { /* note-off: the oldest held note of the track with that note (a first or a second note); a live key's note-off and a
                    sequencer note's take a note of their own kind first (the same note number may sound from both) */
            uint32_t best = 16, tb = 0;
            int chord = 0;
            for (uint32_t pass = 0; pass < 2 && best == 16 && !chord; pass++)
                for (uint32_t k = 0; k < 16; k++) {
                    voice *v = &g_v[k];
                    if (v->owner != t || !active(v) || (!v->pend && !v->n1) ||
                        (v->pend ? v->n_note : v->note) != e->note)
                        continue;
                    /* A chord's voices share their input key. Release all
                       surviving members, including any pending fades. */
                    if (v->own == LIVE_CHORD && e->live) {
                        chord = 1;
                        if (v->pend)
                            v->prel = 1;
                        else {
                            rel |= (uint16_t)(1u << k);
                            frel |= (uint16_t)(1u << k);
                        }
                    } else if (v->own < LIVE_CHORD && (pass || v->live == e->live) &&
                               (best == 16 || (int32_t)(v->t_on - tb) < 0)) {
                        best = k;
                        tb = v->t_on;
                    }
                }
            if (chord)
                continue;
            if (best != 16) {
                if (g_v[best].pend)
                    g_v[best].prel = 1;
                else {
                    rel |= (uint16_t)(1u << best);
                    if (g_v[best].fgate)
                        frel |= (uint16_t)(1u << best);
                }
            }
            continue;
        }
        if (e->kind == 0 || (e->kind < 3 && !(T >> t & 1))) /* the stock frame has no trig for it (a muted track) */
            continue;
        if (!(noted >> t &
              1)) { /* the track's first note-on of the block: its older notes freeze their pitch */
            noted |= (uint16_t)(1u << t);
            for (uint32_t k = 0; k < 16; k++)
                if (g_v[k].owner == t)
                    g_v[k].cur = 0;
        }
        uint32_t hk = e->kind < 3 && e->acd <= 0 ? held_key(t, e->note) : 16;
        if (hk != 16 && g_v[hk].own == LIVE_CHORD &&
            ((rel >> hk & 1) || (g_v[hk].pend && g_v[hk].prel)))
            hk = 16; /* re-struck in the release block */
        if (hk !=
            16) { /* a held key's note-on: its voice is the track's latest note again, nothing starts */
                g_v[hk].cur = 1;
            kept |= (uint16_t)(1u << t);
            continue;
        }
        started |= (uint16_t)(1u << t);
        int32_t base = e->pitch >> 16;
        tnote *tn = g_tn;
        uint32_t nn = trig_notes(e, tn);
        if (e->kind == 3)
            tn[0].own = 2; /* synthetic gate, even on a one-voice track */
        for (uint32_t c = 0; c < nn; c++) {
            int8_t nt = tn[c].own == LIVE_CHORD ? e->note : (int8_t)(e->note + tn[c].d);
            int32_t pn = base + tn[c].d;
            pn = pn < 0 ? 0 : pn > 127 ? 127 : pn;
            uint32_t k = 16;
            if (e->kind == 3) {
                /* DN2 retriggers a held pitch instead of stacking copies. */
                for (unsigned j = 0; j < 16; j++)
                    if (g_v[j].owner == t && g_v[j].own == 2 && g_v[j].gate &&
                        g_v[j].pn == pn && !(taken >> j & 1)) {
                        k = j;
                        break;
                    }
            }
            if (k == 16)
                k = pick(t, taken);
            if (k < 16 && (e->kind == 3 || tn[c].own >= LIVE_CHORD)) {
                rel &= (uint16_t)~(1u << k);
                frel &= (uint16_t)~(1u << k);
            }
            if (k ==
                16) { /* over the track's VOICES within one trig, or a DYN track with no unreserved slot */
                vp_stats[3]++;
                continue;
            }
            voice *v = &g_v[k];
            taken |= (uint16_t)(1u << k);
            placed |= (uint16_t)(1u << t);
            uint32_t how = 0;
            if (v->gate)
                vp_stats[1]++, how = 1;
            if (v->owner != t &&
                v->used) { /* another track's slot that may still sound: fade it first */
                if (v->gate)
                    rel |= (uint16_t)(1u << k);
                if (v->fgate)
                    frel |= (uint16_t)(1u << k);
                v->gate = 0;
                v->fgate = 0;
                v->src = v->owner;
                v->owner = (uint8_t)t;
                v->pend = VP_FADE;
                v->prel = 0;
                v->cur = 1;
                v->own = tn[c].own;
                v->live = e->live;
                v->n_note = nt;
                v->n_pn = (uint8_t)pn;
                v->n_vel = tn[c].vel;
                v->n_flags = e->flags;
                v->n_acd = tn[c].acd;
                v->t_on = g_now;
                vp_stats[2]++;
                continue;
            }
            if (v->owner == t && g_type[t] >= 16 && g_type[t] <= 19 &&
                !is_free(v))
                steals |= (uint16_t)(1u << k);
            start(v, t, nt, (uint32_t)pn, tn[c].vel, tn[c].acd, e->flags,
                  tn[c].own ? tn[c].acd : vp_amp_left[16 + t]);
            v->cur = 1;
            v->own = tn[c].own;
            v->live = e->live;
            trig |= (uint16_t)(1u << k);
            if (v->fgate)
                ftrig |= (uint16_t)(1u << k);
            log_start(t, k, (uint32_t)pn, how);
        }
    }
    g_nq = 0;
    recovering = !recovering && vp_live_count >= 2;
    vp_live_count = recovering ? 2 : 0;
    if (noted)
        for (uint32_t t = 0; t < 16; t++)
            if (noted >> t & 1)
                g_lnote[t] = (uint8_t)(vp_pitch[t] >> 16);

    /* The stock masks, moved with the slots. A filter trig without a note-on goes to the track's latest notes. A release of every track (a stop
       that kills the sound) releases every slot. */
    uint16_t rm = R == 0xffff ? 0xffff : remap(R, 1);
    if (R)
        for (uint32_t k = 0; k < 16; k++)
            if (g_v[k].pend && g_v[k].cur && (R == 0xffff || !g_v[k].own || g_v[k].n_acd <= 0) &&
                (R >> g_v[k].owner & 1))
                g_v[k].prel = 1;
    rel |= rm;
    for (uint32_t k = 0; k < 16; k++) {
        voice *v = &g_v[k];
        uint16_t b = (uint16_t)(1u << k);
        if (rel & b)
            v->n1 = 0;
        if (!v->n1)
            off |= b;
    }
    ftrig |= remap((uint16_t)(F & ~(noted | arping)), 0);
    frel |= remap(FR, 1);
    uint16_t evt1 = remap((M & ~arping) | (noted & arping) | audition, 0);
    for (uint32_t k = 0; k < 16; k++) {
        voice *v = &g_v[k];
        if (rel >> k & 1)
            v->acd = 0;
        if (off >> k & 1) {
            if (v->gate) {
                v->t_off = g_now;
                v->win = release_blocks(rd16(F_SOUND + SOUND_LEN * v->owner + SOUND_REL) >> 8);
            }
            v->gate = 0;
        }
        if (frel >> k & 1) {
            v->fgate = 0;
            v->fcd = 0;
        }
    }


    /* A borrowed slot whose note has ended goes back to its own track, so the frame is the stock one again once nothing borrowed sounds (4
       blocks after the release at the earliest: the DSP's report is up to two blocks old). Its release age stays, for the order of the free slots. */
    for (uint32_t k = 0; k < 16; k++) {
        voice *v = &g_v[k];
        if (v->owner != k && !v->pend && is_free(v) && g_now - v->t_off >= 4u) {
            v->owner = (uint8_t)k;
            v->src = (uint8_t)k;
            v->cur = 1;
            v->used = 0;
            v->fgate = 0;
        }
    }

    /* Is the frame the stock one? Every slot holds its own track's latest note and no fade runs. */
    uint32_t stock = !(audition | steals | previous_steals | rising | (arping & (T | R | F | M)));
    /* Five DigiDuo machine types occupy slots 16..20. Count each track separately,
       including audible releases. Stock tracks keep their own gain.
       Q14 targets follow roughly 1/sqrt(notes), with reserve for loud attacks.
       Ramp down in one block, recover at most 1/128 per block. */
    static const uint16_t level[17] = {
        16384, 16384, 10240, 8192, 7168, 6400, 5888, 5376, 4992,
        4736, 4480, 4224, 4096, 3968, 3840, 3712, 3584
    };
    static uint16_t last[16];
    uint16_t before[16];
    static uint8_t notes[16];
    for (uint32_t k = 0; k < 16; k++) {
        const voice *v = &g_v[k];
        if (v->used && !v->pend && !is_free(v))
            notes[v->owner]++;
    }
    for (uint32_t t = 0; t < 16; t++) {
        uint8_t count = notes[t];
        notes[t] = 0;
        if (!count || g_type[t] < 16 || g_type[t] > 20) {
            before[t] = last[t] = 16384;
            continue;
        }
        uint16_t target = level[count];
        before[t] = last[t] ? last[t] : target;
        last[t] = target > before[t] + 128 ? before[t] + 128 : target;
        if (before[t] != 16384 || last[t] != 16384)
            stock = 0;
    }

    for (uint32_t k = 0; k < 16 && stock; k++) {
        const voice *v = &g_v[k];
        if (v->owner != k || v->pend || (v->own >= 2 && (v->gate || (rel >> k & 1))) ||
            (!v->cur && active(v)) ||
            (v->used && vp_analog[v->owner]))
            stock = 0;
    }
    if (stock) { /* the stock frame is right as it is; the latest notes take their pitch from it (it freezes when a newer note comes) */
        for (uint32_t t = 0; t < 16;
             t++) /* but the words a slot got in the last block go: the stock slice bounds again */
            if ((g_mod >> t & 1) && !((T >> t & 1) && g_type[t] == TYPE_SLICE)) {
                volatile uint16_t *gap = (volatile uint16_t *)(vp_frame_buf + F_SOUND + SOUND_LEN * t + GAP_LO);
                copy_gap(gap, g_gap[t]);
            }
        for (uint32_t k = 0; k < 16; k++) {
            if (g_v[k].cur)
                g_v[k].pword = rd16(WORD_OFF[W_PITCH] + 2 * k);
            g_v[k].fresh = 0;
            vp_owner[k] = g_v[k].owner;
            vp_gate[k] = g_v[k].gate;
        }
        g_mod = 0;
        kept &= (uint16_t)~started; /* a held key's note-on does not retrigger its voice */
        uint16_t lost =
            started &
            (uint16_t)~placed; /* a note that found no slot: its home slot does not play it */
        if (kept | lost) {
            wr16(F_TRIG, T & (uint16_t)~(kept | lost));
            wr16(F_FTRIG, F & (uint16_t)~(kept | lost));
        }
        if (lost)
            wr16(F_EVT1, M & (uint16_t)~lost);
        return;
    }

    /* The tracks whose sound other slots get (srcs). */
    uint16_t srcs = 0;
    for (uint32_t k = 0; k < 16; k++) {
        uint32_t src = g_v[k].pend ? g_v[k].src : g_v[k].owner;
        if (src != k)
            srcs |= (uint16_t)(1u << src);
    }
    /* The slice bounds are not rebuilt every block: put back the stock bounds of a slot written in the last block, unless its own trig wrote new
       ones, and keep the stock bounds of a slot written now; then shadow the stock pitch words and the words and sound blocks to be copied. */
    for (uint32_t t = 0; t < 16; t++) {
        volatile uint16_t *gap = (volatile uint16_t *)(vp_frame_buf + F_SOUND + SOUND_LEN * t + GAP_LO);
        if ((g_mod >> t & 1) && !((T >> t & 1) && g_type[t] == TYPE_SLICE))
            copy_gap(gap, g_gap[t]);
        else /* any slot may get words below (a second note, ANALOG, a run-time machine's track) */
            copy_gap(g_gap[t], gap);
        g_sw[t][W_PITCH] = rd16(WORD_OFF[W_PITCH] + 2 * t);
        if (!(srcs >> t & 1))
            continue;
#pragma GCC unroll 10
        for (uint32_t w = 1; w < NWORDS; w++)
            g_sw[t][w] = rd16(WORD_OFF[w] + 2 * t);
        copy_sound(g_ss[t].sound, (const volatile uint16_t *)(vp_frame_buf + F_SOUND + SOUND_LEN * t));
    }

    uint16_t mod = 0;
    for (uint32_t k = 0; k < 16; k++) {
        voice *v = &g_v[k];
        uint32_t src = v->pend ? v->src : v->owner;
        if (src != k) {
            /* Pitch and velocity are written from the voice below. */
#pragma GCC unroll 9
            for (uint32_t w = 2; w < NWORDS; w++)
                wr16(WORD_OFF[w] + 2 * k, g_sw[src][w]);
            copy_sound((volatile uint16_t *)(vp_frame_buf + F_SOUND + SOUND_LEN * k), g_ss[src].sound);
            mod |= (uint16_t)(1u << k);
        }
        if (!v->pend &&
            (v->cur ||
             v->fresh)) { /* the latest notes follow the track's pitch (slide) at their interval */
            v->fresh = 0;
            int32_t p =
                (int32_t)g_sw[src][W_PITCH] + ((int32_t)v->pn - (int32_t)g_lnote[src]) * 256;
            v->pword = (uint16_t)(p < 0 ? 0 : p > 0x7fff ? 0x7fff : p);
        }
        int32_t f1 = 0;
        if (v->used && !v->pend && vp_analog[v->owner]) {
            f1 = vp_analog_cents(v->owner, v->vv, v->pn, g_now);
        }
        int rt = type_rt(src);
        if (v->used || src != k) {
            int32_t p =
                (int32_t)v->pword +
                (rt ? fine256(f1) : 0); /* a run-time machine's fine pitch is in its pitch word */
            wr16(WORD_OFF[W_PITCH] + 2 * k, (uint16_t)(p < 0 ? 0 : p > 0x7fff ? 0x7fff : p));
            wr16(WORD_OFF[W_VEL] + 2 * k, v->vel);
        }
        if (v->pend) {
            wr16(F_SOUND + SOUND_LEN * k + SOUND_VOL, 0);
            mod |= (uint16_t)(1u << k);
        }
        if (v->used && !v->pend &&
            vp_analog[v->owner]) { /* ANALOG: the voice's components, its notes' fine pitch */
            vp_analog_sound(v->owner, v->vv, vp_frame_buf + F_SOUND + SOUND_LEN * k);
            mod |= (uint16_t)(1u << k);
        }
        /* The dispatch still needs the source track of each borrowed slot. */
        uint16_t from = before[src], to = last[src];
        /* The dispatch interpolates each slot independently. A zero pair
           bypasses gain, so use one Q14 unit at the trough. Ease the new
           attack in over two blocks without delaying its trigger. */
        if (g_type[src] >= 16 && g_type[src] <= 19 && !v->pend) {
            if (previous_steals >> k & 1) {
                from = 1;
                to >>= 2;
            } else if (rising >> k & 1) {
                from >>= 2;
            }
            if (steals >> k & 1)
                to = 1;
        }
        int trim = from != 16384 || to != 16384;
        if (rt && (src != k || f1 || trim)) { /* a run-time machine: the words of the dispatch */
            uint32_t g = F_SOUND + SOUND_LEN * k + GAP_LO;
            uint16_t g0 = (uint16_t)(SOURCE_MAGIC | src << 4 | trim);
            wr16(g, g0);
            wr16(g + 2, from);
            wr16(g + 4, to);
            wr16(g + 6, 0);
            wr16(g + 8, 0);
            wr16(g + 10, (uint16_t)(g0 ^ SOURCE_CHECK));
            mod |= (uint16_t)(1u << k);
        }
        vp_vv[k] = v->vv;
        vp_fine[k] = (int16_t)f1;
        vp_owner[k] = v->owner;
        vp_gate[k] = v->gate;
    }
    rising = previous_steals;
    previous_steals = steals;
    g_mod = mod;
    wr16(F_TRIG, trig);
    wr16(F_REL, rel);
    wr16(F_FTRIG, ftrig);
    wr16(F_FREL, frel);
    wr16(F_EVT1, evt1);
}
