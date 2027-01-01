/* Register the stock words and the additional page rows in one order. */
#define OSC_FILE "TKT/DN2-OSCILLATORS"
#define OSC_PARAMS 6

static void copy(char *to, const char *from, uint32_t cap)
{
    for (uint32_t i = 0; i + 1 < cap && from[i]; i++)
        to[i] = from[i];
}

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
    for (uint32_t w = 0; w < OSC_PARAMS; w++)
        for (uint32_t i = 0; i < OSC_ROWS; i++) {
            const fm_row *r = &osc_rows[i];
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
    for (uint32_t first = 0; first < OSC_EXT; first += 8) {
        dk_ext_rows rec = {.machine = machine, .first = first};
        rec.count = OSC_EXT - first < 8 ? OSC_EXT - first : 8;
        for (uint32_t i = 0; i < OSC_ROWS; i++) {
            const fm_row *r = &osc_rows[i];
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

static void add_param_shows(dk_module_ctx *ctx, uint32_t machine)
{
    dk_param_show s = {.machine = machine, .count = OSC_PARAMS};
    for (uint32_t i = 0; i < OSC_ROWS; i++) {
        const fm_row *r = &osc_rows[i];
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
    for (uint32_t pg = 0; pg < OSC_PAGES; pg++) {
        dk_knob_page p = {.machine = machine, .index = pg, .count = OSC_PAGES};
        p.draw = (uint32_t)(uintptr_t)osc_draws[pg];
        copy(p.title, osc_page_title[pg], sizeof p.title);
        for (uint32_t i = 0; i < OSC_ROWS; i++) {
            const fm_row *r = &osc_rows[i];
            if (r->page != pg || r->knob >= 8)
                continue;
            p.bind[r->knob] = r->at == FM_AT_TUNE    ? DK_EXT_BIND_STOCK(DK_PAGE_STOCK_TUNE)
                              : r->at == FM_AT_PARAM ? DK_EXT_BIND_PARAM(r->index)
                                                     : DK_EXT_BIND_ROW(r->index);
        }
        dk_knob_page_add(ctx, &p);
    }
}

static void add_dsp_map(dk_module_ctx *ctx, uint32_t machine)
{
    static const uint8_t param_mirror[OSC_PARAMS] = {26, 27, 31, 32, 33, 34};
    dk_dsp_map m = {.machine = machine, .count = OSC_ROWS, .flags = 0};
    for (uint32_t i = 0; i < OSC_ROWS; i++) {
        const fm_row *r = &osc_rows[i];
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

    dk_machine *m = dk_module_ctx_add_machine(ctx, OSC_ID, OSC_TITLE, OSC_ABBR);
    add_params(dk_machine_add_page(m, OSC_TITLE, OSC_ABBR));
    uint32_t key = dk_machine_key(KEY);
    add_ext_rows(ctx, key);
    add_param_shows(ctx, key);
    add_pages(ctx, key);
    add_dsp_map(ctx, key);
    r = dk_sample_pool_open(ctx, &pool);
    if (r != DK_OK)
        return r;
    (void)dk_sample_pool_set(pool, 0, OSC_FILE);
    return DK_OK;
}

const dk_module_def dk_module = {.init = init};
