/* test/ext-rows: machine `ext` with one DSP word (Level; test/sine's DSP reads word 0) and twelve extended rows, one of each display class of <dk/page/ext.h>,
 * on four stock knob pages. The rows are values of the sound (its slab), not DSP words. Neutral names and ranges; the classes are those of the Digitone II's
 * FM rows (docs/findings/163, 165). Control words (finding 182): rows 0, 3 and 11 are LFO and mod destinations, row 11 has CC 41 and NRPN 1:74, row 10 turns
 * fine and shows INF at its maximum; the Level word shows signed around 64 with CC 42 (`dk_param_show`); page 3 binds the track's stock TUNE on encoder B. */
#include <dk/core/module.h>
#include <dk/page/ext.h>
#include <dk/page/page.h>
#include "module_ids.h"

#define KEY "test/ext-rows:ext"

/* Row numbers. */
enum {
    R_ALGO,
    R_LIST,
    R_PAIR,
    R_HARM,
    R_MIX,
    R_SWITCH,
    R_OFFSET,
    R_DECAY,
    R_RATIO,
    R_NAMES,
    R_FINE,
    R_PLAIN,
    ROWS
};

#define ROWC(lo, hi, d, cls, flags, list, a, c, n, s)                                              \
    {.min = (lo),                                                                                  \
     .max = (hi),                                                                                  \
     .def = (d),                                                                                   \
     .display = DK_EXT_DISPLAY(cls, flags, list),                                                  \
     .arg = (a),                                                                                   \
     .ctl = (c),                                                                                   \
     .name = n,                                                                                    \
     .short_name = s}
#define ROW(lo, hi, d, cls, flags, list, a, n, s) ROWC(lo, hi, d, cls, flags, list, a, 0, n, s)

static const dk_ext_row rows[ROWS] = {
    [R_ALGO] =
        ROWC(0, 0x700, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 1, DK_EXT_C_MOD, "Ext Algo", "ALGO"),
    [R_LIST] = ROW(0, 0x400, 0x100, DK_EXT_TEXT, 0, 0, 0, "Ext List", "LIST"),
    [R_PAIR] = ROW(0, 48, 12, DK_EXT_PAIR, 0, 0, 0, "Ext Pair", "PAIR"),
    [R_HARM] = ROWC(0x2500, 0x5900, 0x3f00, DK_EXT_DEC2, DK_EXT_F_SIGN, DK_EXT_NO_LIST, 0x3f00,
                    DK_EXT_C_MOD | DK_EXT_C_FINE, "Ext Fine Signed", "FSGN"),
    [R_MIX] = ROW(0, 0x7f00, 0x4000, DK_EXT_SIGNED, DK_EXT_F_SIGN, DK_EXT_NO_LIST, 0x4000,
                  "Ext Signed", "SGN"),
    [R_SWITCH] = ROW(0, 0x100, 0x100, DK_EXT_ONOFF, 0, DK_EXT_NO_LIST, 0, "Ext Switch", "SWCH"),
    [R_OFFSET] = ROW(0, 0x7ffe, 0x4000, DK_EXT_MILLI, DK_EXT_F_SIGN, DK_EXT_NO_LIST, 0,
                     "Ext Offset", "OFFS"),
    [R_DECAY] =
        ROW(0, 0x7f00, 0x7f00, DK_EXT_DEC1, DK_EXT_F_INF, DK_EXT_NO_LIST, 0, "Ext Decay", "DEC"),
    [R_RATIO] = ROW(0, 0x7f00, 0x200, DK_EXT_RATIO, 0, DK_EXT_NO_LIST, 0, "Ext Ratio", "RATI"),
    [R_NAMES] = ROW(0, 0x400, 0x100, DK_EXT_TEXT, 0, 1, 0, "Ext Names", "NAME"),
    [R_FINE] = ROWC(0, 0x7f00, 0, DK_EXT_DEC2, DK_EXT_F_INF, DK_EXT_NO_LIST, 0, DK_EXT_C_FINE,
                    "Ext Fine", "FINE"),
    [R_PLAIN] = ROWC(0, 0x7f00, 0x2000, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0,
                     DK_EXT_C_MOD | DK_EXT_C_CC(41) | DK_EXT_C_NRPN(1, 74), "Ext Plain", "PLN"),
};

static void add_rows(dk_module_ctx *ctx, uint32_t machine)
{
    for (uint32_t first = 0; first < ROWS; first += 8) {
        dk_ext_rows r = {
            .machine = machine, .first = first, .count = ROWS - first < 8 ? ROWS - first : 8};
        for (uint32_t i = 0; i < r.count; i++)
            r.rows[i] = rows[first + i];
        dk_ext_rows_add(ctx, &r);
    }
}

static void add_list(dk_module_ctx *ctx, uint32_t machine, uint32_t list, uint32_t count,
                     const char *text, uint32_t len)
{
    dk_ext_text t = {.machine = machine, .list = list, .count = count};
    for (uint32_t i = 0; i < len && i < sizeof t.text; i++)
        t.text[i] = text[i];
    dk_ext_text_add(ctx, &t);
}

static void add_page(dk_module_ctx *ctx, uint32_t machine, uint32_t index, const char *title,
                     const uint32_t bind[8])
{
    dk_knob_page p = {.machine = machine, .index = index, .count = 4};
    for (uint32_t i = 0; title[i] && i < sizeof p.title - 1; i++)
        p.title[i] = title[i];
    for (uint32_t i = 0; i < 8; i++)
        p.bind[i] = bind[i];
    dk_knob_page_add(ctx, &p);
}

static const char ratios[] = "0.25\0"
                             "0.5\0"
                             "1\0"
                             "2\0"
                             "4";
static const char names[] = "OFF\0"
                            "ALL\0"
                            "C\0"
                            "A+B1+B2\0"
                            "A+B2";

static int32_t init(dk_module_ctx *ctx)
{
    dk_machine *m = dk_module_ctx_add_machine(ctx, DK_MACHINE_ID_EXT, "Ext Rows", "EXT");
    dk_page *knobs = dk_machine_add_page(m, "Ext Rows", "EXT");
    dk_page_add_param(knobs, "Level", "LEVEL", 100);
    uint32_t key = dk_machine_key(KEY);
    add_rows(ctx, key);
    add_list(ctx, key, 0, 5, ratios, sizeof ratios);
    add_list(ctx, key, 1, 5, names, sizeof names);
    static const uint32_t p0[8] = {DK_EXT_BIND_PARAM(0),      DK_EXT_BIND_ROW(R_ALGO),
                                   DK_EXT_BIND_ROW(R_LIST),   DK_EXT_BIND_ROW(R_PAIR),
                                   DK_EXT_BIND_ROW(R_HARM),   DK_EXT_BIND_ROW(R_MIX),
                                   DK_EXT_BIND_ROW(R_SWITCH), DK_EXT_BIND_ROW(R_OFFSET)};
    static const uint32_t p1[8] = {DK_EXT_BIND_ROW(R_DECAY),
                                   DK_EXT_BIND_ROW(R_RATIO),
                                   DK_EXT_BIND_ROW(R_NAMES),
                                   DK_EXT_BIND_ROW(R_FINE),
                                   0,
                                   0,
                                   0,
                                   DK_EXT_BIND_ROW(R_PLAIN)};
    static const uint32_t p2[8] = {
        DK_EXT_BIND_ROW(R_PLAIN), DK_EXT_BIND_STOCK(DK_PAGE_STOCK_TUNE), 0, 0, 0, 0, 0, 0};
    static const uint32_t p3[8] = {DK_EXT_BIND_PARAM(0), 0, 0, 0, 0, 0, 0, DK_EXT_BIND_ROW(R_ALGO)};
    add_page(ctx, key, 0, "EXT1", p0);
    add_page(ctx, key, 1, "EXT2", p1);
    add_page(ctx, key, 2, "EXT3", p2);
    add_page(ctx, key, 3, "EXT4", p3);
    dk_param_show show = {.machine = key, .count = 1};
    show.p[0] = (dk_param_show_entry){
        .param = 0,
        .display = DK_EXT_DISPLAY(DK_EXT_SIGNED, DK_EXT_F_SIGN, DK_EXT_NO_LIST),
        .arg = 0x4000,
        .ctl = DK_EXT_C_CC(42)};
    dk_param_show_add(ctx, &show);
    return DK_OK;
}

const dk_module_def dk_module = {.init = init};
