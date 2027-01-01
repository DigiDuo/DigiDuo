/* Extended parameter rows and knob pages of a machine (Digitakt II; docs/findings/175-dt2-extended-param-rows.md).
 *
 * An extended row is a parameter of the machine that is not a DSP word: the firmware shows, edits and saves it like a parameter of the sound (its value
 * lives in the sound and travels with it), but the machine's DSP code does not get it in `params`. A machine has up to 51 of them, numbered 0 to 50 in
 * the order of its `dk_ext_rows` records. Knob pages (`dk_knob_page`) put the machine's parameters and extended rows on up to five stock knob pages;
 * the firmware draws their names and values. The records are generic records (`dk_record_add`): write them in `init` after the machine.
 *
 * Records are big-endian words, the ColdFire's own order: fill the structs below and pass them to the `dk_*_add` helpers. */
#ifndef DK_PAGE_EXT_H
#define DK_PAGE_EXT_H

#include <stdint.h>
#include <dk/core/module.h>
#include <dk/gen/records.h>

/* The display of a row (`display` = class | flags << 8 | list << 16; DK_EXT_NO_LIST for a class without a list). `arg` is the class's argument. */
#define DK_EXT_INT 0    /* (v >> 8) + arg */
#define DK_EXT_SIGNED 1 /* (v - arg) >> 8 with its sign */
#define DK_EXT_DEC2 2   /* (v - arg) / 256 with two decimals */
#define DK_EXT_DEC1 3   /* (v - arg) / 256 with one decimal; INF at the maximum with DK_EXT_F_INF */
#define DK_EXT_ONOFF 4  /* OFF or ON */
#define DK_EXT_TEXT 5   /* entry (v >> 8) + arg of the list */
#define DK_EXT_PAIR 6   /* i = v >> 1: entries i % n and i / n of a list of n, as x/y */
#define DK_EXT_MILLI 7  /* ((v * 2000) >> 15) - 1000 thousandths */
#define DK_EXT_RATIO 8  /* ((v * 0x7cff) >> 15) + 1 as thousandths */
#define DK_EXT_F_SIGN 1u /* a + before a positive number */
#define DK_EXT_F_INF 2u
#define DK_EXT_NO_LIST 0xffu
#define DK_EXT_DISPLAY(cls, flags, list)                                                           \
    ((uint32_t)(cls) | (uint32_t)(flags) << 8 | (uint32_t)(list) << 16)

/* Knob page bindings: a parameter of the module (the order of `dk_page_add_param` calls over the module, from 0), an extended row of the machine, or a stock knob of
 * the track (DK_PAGE_STOCK_TUNE or DK_PAGE_STOCK_LEVEL of <dk/page/page.h>: the track's own row, shown and edited as the stock page does). */
#define DK_EXT_BIND_PARAM(index) (1u << 24 | (uint32_t)(index))
#define DK_EXT_BIND_ROW(row) (2u << 24 | (uint32_t)(row))
#define DK_EXT_BIND_STOCK(stock) (3u << 24 | (uint32_t)(stock))

/* The control word of a row (`ctl`; 0: no MIDI, no modulation, whole-unit turns, lockable): its MIDI CC (0 to 127) and NRPN (MSB and LSB 0 to 127) in and out, and
 * the flags. DK_EXT_C_MOD makes the row an LFO and modulation destination (it shows in the DEST lists, the LFOs and the mod sources of the track move it; the
 * modulated value is clamped to the row's range); DK_EXT_C_FINE gives it the firmware's fine turn; DK_EXT_C_NOLOCK marks a row without a knob, which no p-lock names
 * (the Digitone II's macro rows). Combine with |. */
#define DK_EXT_C_CC(cc) (0x80u | ((uint32_t)(cc) & 0x7fu))
#define DK_EXT_C_NRPN(msb, lsb)                                                                    \
    ((0x8000u | ((uint32_t)(msb) & 0x7fu) << 7 | ((uint32_t)(lsb) & 0x7fu)) << 8)
#define DK_EXT_C_MOD (1u << 24)
#define DK_EXT_C_FINE (1u << 25)
#define DK_EXT_C_NOLOCK (1u << 26)

typedef struct {
    int32_t min, max, def; /* raw s16 values */
    uint32_t display;      /* DK_EXT_DISPLAY */
    int32_t arg;
    uint32_t ctl;  /* DK_EXT_C_*, 0 for none */
    char name[20]; /* shown while the knob turns */
    char short_name[8];
} dk_ext_row;

typedef struct {
    uint32_t machine; /* dk_machine_key */
    uint32_t first;   /* the number of rows[0] */
    uint32_t count;   /* 1 to 8; the unused rows stay zero */
    dk_ext_row rows[8];
} dk_ext_rows;

typedef struct {
    uint32_t machine;
    uint32_t list;  /* 0 to 3 */
    uint32_t count; /* entries, 1 to 64 */
    char text[244]; /* the entries, each NUL-terminated, at most 8 characters */
} dk_ext_text;

typedef struct {
    uint32_t machine;
    uint32_t index; /* 0 to count - 1 */
    uint32_t count; /* the machine's pages, 1 to 5 */
    /* Optional void draw(const dk_knob_frame *) from <dk/page/page.h>.
       The overlay covers x17..123. Register pages in order to share the
       first page's A value in word_values[0] on subsequent pages and the
       following page's A..G in word_values[1..7]. Unbound values are zero. */
    uint32_t draw;
    char title[24];
    uint32_t bind[8]; /* encoders A to H: DK_EXT_BIND_* or 0 */
} dk_knob_page;

/* The display, MIDI and modulation of a module's parameter words on a knob page (a word whose knob is a stock slot of the sound): up to eight words of a machine,
 * each by its parameter index (as DK_EXT_BIND_PARAM) with a display as a row's (DK_EXT_DISPLAY and its argument; a TEXT or PAIR list of the machine) and a control
 * word (DK_EXT_C_CC, DK_EXT_C_NRPN; DK_EXT_C_MOD is always on for a word, DK_EXT_C_FINE follows `dk_param_fine`). A word without such an entry shows 0 to 127. */
typedef struct {
    uint32_t param;
    uint32_t display;
    int32_t arg;
    uint32_t ctl;
} dk_param_show_entry;

typedef struct {
    uint32_t machine;
    uint32_t count; /* 1 to 8; the unused entries stay zero */
    dk_param_show_entry p[8];
} dk_param_show;

/* The DSP block of a machine's track (docs/findings/184-dt2-fm-dsp-link.md): every block the machines service fills halfword k (0 to count - 1) of the track's block in
 * `_dk_ext_param` (core/dsp-link, sdk/dsp/contract/dk_ext_param.inc: 96 bytes a track) from source byte `src[k]`, for each track whose sound plays this machine: the
 * value in effect after the block's locks, glide, mod sources and LFOs, clamped to its row. Word 21 names the machine type (the dispatch then computes no parameter words for the voice); a changed block arrives with a new generation word (word 23). */
#define DK_DSP_SRC_ZERO 0x00u                  /* the halfword stays 0 */
#define DK_DSP_SRC_EXT(e) (1u + (uint32_t)(e)) /* extended row e (0 to 50) */
#define DK_DSP_SRC_CENTRE 0x40u                /* the constant 0x4000 */
#define DK_DSP_SRC_STOCK(j)                                                                        \
    (0x80u |                                                                                       \
     (uint32_t)(j)) /* the track's stock mirror index j (0 to 0x46), e.g. a parameter word's knob slot */
#define DK_DSP_MAP_TEMPO                                                                           \
    1u /* word 22 (halfwords 44 and 45) gets the sequencer's tempo as an IEEE float BPM */
#define DK_DSP_MAP_HALFWORDS 42

typedef struct {
    uint32_t machine;
    uint32_t count;  /* halfwords sent, 1 to DK_DSP_MAP_HALFWORDS */
    uint32_t flags;  /* DK_DSP_MAP_* */
    uint8_t src[64]; /* DK_DSP_SRC_* per halfword; past count 0 */
} dk_dsp_map;

_Static_assert(sizeof(dk_ext_rows) + 8 == DK_RECORD_LEN_EXT_ROWS, "dk_ext_rows");
_Static_assert(sizeof(dk_ext_text) + 8 == DK_RECORD_LEN_EXT_TEXT, "dk_ext_text");
_Static_assert(sizeof(dk_knob_page) + 8 == DK_RECORD_LEN_KNOB_PAGE, "dk_knob_page");
_Static_assert(sizeof(dk_param_show) + 8 == DK_RECORD_LEN_PARAM_SHOW, "dk_param_show");
_Static_assert(sizeof(dk_dsp_map) + 8 == DK_RECORD_LEN_DSP_MAP, "dk_dsp_map");

/* The key a record names its machine by: the machine key of `<module id>:<machine id>` (FNV-1a 32 of the text, low 24 bits, shifted up by 8), e.g.
 * dk_machine_key("test/ext-rows:ext"). */
static inline uint32_t dk_machine_key(const char *module_and_machine)
{
    uint32_t h = 0x811c9dc5u;
    for (const char *p = module_and_machine; *p; p++)
        h = (h ^ (uint8_t)*p) * 0x01000193u;
    return (h & 0x00ffffffu) << 8;
}

static inline int32_t dk_ext_rows_add(dk_module_ctx *ctx, const dk_ext_rows *r)
{
    return dk_record_add(ctx, DK_RECORD_KIND_EXT_ROWS, r, sizeof *r);
}

static inline int32_t dk_ext_text_add(dk_module_ctx *ctx, const dk_ext_text *t)
{
    return dk_record_add(ctx, DK_RECORD_KIND_EXT_TEXT, t, sizeof *t);
}

static inline int32_t dk_knob_page_add(dk_module_ctx *ctx, const dk_knob_page *p)
{
    return dk_record_add(ctx, DK_RECORD_KIND_KNOB_PAGE, p, sizeof *p);
}

static inline int32_t dk_param_show_add(dk_module_ctx *ctx, const dk_param_show *s)
{
    return dk_record_add(ctx, DK_RECORD_KIND_PARAM_SHOW, s, sizeof *s);
}

static inline int32_t dk_dsp_map_add(dk_module_ctx *ctx, const dk_dsp_map *m)
{
    return dk_record_add(ctx, DK_RECORD_KIND_DSP_MAP, m, sizeof *m);
}

#endif
