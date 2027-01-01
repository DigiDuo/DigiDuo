/* tkt/fm-drum: the machine FM DRUM, declared by builder calls in init from the row table (rows.c, finding 180). The voice is the
   Digitone II FM DRUM DSP code (src/dsp/fm_drum.s, finding 178); it reads its parameters from the per-track parameter block
   (src/dsp/fm_drum_params.inc), halfword `slot - 25` of each row, which the shared core writes (stage S4), not from parameter words.
   The 32 transients of the DN2 are a sample file the lift writes from the user's image (out/dsplift/fm-drum.transients.wav), stored on
   the device as FMD_TRANSIENTS; init loads it into pool entry 0, where the DSP finds it (a missing or other file leaves the transients
   silent, the rest of the voice plays).

   Storage (finding 174, D8): TUNE is the track's stock TUNE (slot 25), six rows are parameter words on the stock slots 26, 27, 31..34
   of the sound (knobs B C E F G H of the device's frame), the other 23 are extended rows 0..22 (values in the sound's slab,
   <dk/page/ext.h>). The four SYN pages are knob pages that bind both kinds and, on SYN1 A, the track's stock TUNE (finding 182). */
#include <dk/core/module.h>
#include <dk/page/ext.h>
#include <dk/page/page.h>
#include <dk/sample/pool.h>
#include "module_ids.h"
#include "rows.h"
#include "panel.h"

#define KEY "tkt/fm-drum:fm_drum"
#define FMD_TRANSIENTS "TKT/FM-DRUM-TRANSIENTS"

static void copy(char *to, const char *from, uint32_t cap)
{
    for (uint32_t i = 0; i + 1 < cap && from[i]; i++)
        to[i] = from[i];
}

/* The row's control word (finding 182): LFO and mod destination, fine turn, the Digitakt II CC and NRPN (decision D9), and no lock for a
   row without a knob (the macro rows). */
static uint32_t ctl_of(const fm_row *r)
{
    uint32_t c = 0;
    if (r->lfo)
        c |= DK_EXT_C_MOD;
    if (r->fine)
        c |= DK_EXT_C_FINE;
    if (r->cc >= 0)
        c |= DK_EXT_C_CC(r->cc);
    if (r->nrpn >= 0)
        c |= DK_EXT_C_NRPN((uint32_t)r->nrpn >> 7, (uint32_t)r->nrpn & 0x7fu);
    if (r->knob == FM_NO_KNOB)
        c |= DK_EXT_C_NOLOCK;
    return c;
}

static void add_params(dk_page *page)
{
    for (uint32_t w = 0; w < FMD_PARAMS; w++)
        for (uint32_t i = 0; i < FMD_ROWS; i++) {
            const fm_row *r = &fmd_rows[i];
            if (r->at != FM_AT_PARAM || r->index != w)
                continue;
            dk_param *p = dk_page_add_param(page, r->name, r->short_name, (uint32_t)(r->def >> 8));
            dk_param_range(p, (uint32_t)(r->min >> 8), (uint32_t)(r->max >> 8));
            if (r->fine)
                dk_param_fine(p);
        }
}

static void add_ext_rows(dk_module_ctx *ctx, uint32_t machine)
{
    for (uint32_t first = 0; first < FMD_EXT; first += 8) {
        dk_ext_rows rec = {.machine = machine, .first = first};
        rec.count = FMD_EXT - first < 8 ? FMD_EXT - first : 8;
        for (uint32_t i = 0; i < FMD_ROWS; i++) {
            const fm_row *r = &fmd_rows[i];
            if (r->at != FM_AT_EXT || r->index < first || r->index >= first + rec.count)
                continue;
            dk_ext_row *x = &rec.rows[r->index - first];
            x->min = r->min;
            x->max = r->max;
            x->def = r->def;
            x->display = DK_EXT_DISPLAY(r->display, r->flags, r->list);
            x->arg = r->arg;
            x->ctl = ctl_of(r);
            copy(x->name, r->name, sizeof x->name);
            copy(x->short_name, r->short_name, sizeof x->short_name);
        }
        dk_ext_rows_add(ctx, &rec);
    }
}

/* The six parameter words' display (the DN2 formats: HARM, MIX, the decimal rows) and MIDI (finding 182). */
static void add_param_shows(dk_module_ctx *ctx, uint32_t machine)
{
    dk_param_show s = {.machine = machine, .count = FMD_PARAMS};
    for (uint32_t i = 0; i < FMD_ROWS; i++) {
        const fm_row *r = &fmd_rows[i];
        if (r->at != FM_AT_PARAM)
            continue;
        s.p[r->index] =
            (dk_param_show_entry){.param = r->index,
                                  .display = DK_EXT_DISPLAY(r->display, r->flags, r->list),
                                  .arg = r->arg,
                                  .ctl = ctl_of(r) & ~DK_EXT_C_NOLOCK};
    }
    dk_param_show_add(ctx, &s);
}

static void add_pages(dk_module_ctx *ctx, uint32_t machine)
{
    for (uint32_t pg = 0; pg < FMD_PAGES; pg++) {
        dk_knob_page p = {.machine = machine, .index = pg, .count = FMD_PAGES};
        p.draw = (uint32_t)(uintptr_t)dk_fm_draws[pg];
        copy(p.title, fmd_page_title[pg], sizeof p.title);
        for (uint32_t i = 0; i < FMD_ROWS; i++) {
            const fm_row *r = &fmd_rows[i];
            if (r->page != pg || r->knob >= 8)
                continue;
            p.bind[r->knob] = r->at == FM_AT_TUNE    ? DK_EXT_BIND_STOCK(DK_PAGE_STOCK_TUNE)
                              : r->at == FM_AT_PARAM ? DK_EXT_BIND_PARAM(r->index)
                                                     : DK_EXT_BIND_ROW(r->index);
        }
        dk_knob_page_add(ctx, &p);
    }
}

/* The DSP block of the track (finding 184): halfword `slot - 25` of each row gets the row's value in effect for the block from the machines
   service: an extended row, a parameter word through its knob's stock mirror index ([adapter.machine] param_slots of devices/digitakt-ii.toml:
   knobs B C E F G H, mirror 25 + j + (j / 4) * 2), and TUNE as the constant 0x4000: the Digitakt II folds the stock TUNE into the voice's pitch (finding 180 section 3). */
static void add_dsp_map(dk_module_ctx *ctx, uint32_t machine)
{
    static const uint8_t param_mirror[FMD_PARAMS] = {26, 27, 31, 32, 33, 34};
    dk_dsp_map m = {.machine = machine, .count = 30, .flags = 0};
    for (uint32_t i = 0; i < FMD_ROWS; i++) {
        const fm_row *r = &fmd_rows[i];
        uint32_t k = (uint32_t)r->slot - 25u;
        m.src[k] = r->at == FM_AT_EXT     ? DK_DSP_SRC_EXT(r->index)
                   : r->at == FM_AT_PARAM ? DK_DSP_SRC_STOCK(param_mirror[r->index])
                                          : DK_DSP_SRC_CENTRE;
    }
    dk_dsp_map_add(ctx, &m);
}

static int32_t init(dk_module_ctx *ctx)
{
    dk_sample_pool *pool;
    int32_t r;

    dk_machine *m = dk_module_ctx_add_machine(ctx, DK_MACHINE_ID_FM_DRUM, "FM DRUM", "FMD");
    add_params(dk_machine_add_page(m, "FM DRUM", "FMD"));
    uint32_t key = dk_machine_key(KEY);
    add_ext_rows(ctx, key);
    add_param_shows(ctx, key);
    add_pages(ctx, key);
    add_dsp_map(ctx, key);
    r = dk_sample_pool_open(ctx, &pool);
    if (r != DK_OK)
        return r;
    /* entry 0 (the pool is empty at init); a failure leaves the transients silent, not the module */
    (void)dk_sample_pool_set(pool, 0, FMD_TRANSIENTS);
    return DK_OK;
}

const dk_module_def dk_module = {.init = init};
