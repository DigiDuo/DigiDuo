/* The code of the synthetic capacity modules (packages/patchkit/src/dkmsynth.rs): init reads the declaration table `synth_decl` of its own data
   and makes the builder calls for it. The packer replaces the data of `synth_decl`; the words below only give the object its shape.

   Table (32-bit words, in the byte order of the CPU):
     word 0                machine count n
     n machine records:    index (DK_MACHINE_ID_<ID>: the row of its key in the keys table), parameter count p, then p parameter records,
                           then the extended row count e, the machine's key (dk_machine_key) and whether the machine has a page
     parameter record:     min, max, default (knob units)
   The machine's name, its page and its parameters are named after their index (M3, page M3, P0, P1 ...); a machine has one page or none. Its e extended rows
   (<dk/page/ext.h>; each takes a parameter row, so a module fills more rows than its 32 records hold) are 0 to 127, named E0, E1 ..., in records of 8. */
#include <dk/core/module.h>
#include <dk/page/ext.h>

uint32_t synth_decl[4] __attribute__((aligned(4))) = {1, 0, 0, 0};

/* "<prefix><n>" into out (at most 5 characters of digits), returns out */
static char *label(char *out, char prefix, uint32_t n)
{
    char digits[6];
    int d = 0, o = 0;
    out[o++] = prefix;
    do {
        digits[d++] = (char)('0' + n % 10);
        n /= 10;
    } while (n && d < 5);
    while (d)
        out[o++] = digits[--d];
    out[o] = 0;
    return out;
}

static dk_ext_rows ext; /* one record at a time: dk_record_add copies it */

/* The e extended rows of the machine with key `key`, in records of up to 8 rows */
static void add_ext(dk_module_ctx *ctx, uint32_t key, uint32_t e)
{
    for (uint32_t first = 0; first < e; first += 8) {
        uint32_t n = e - first < 8 ? e - first : 8;
        volatile uint32_t *z = (volatile uint32_t *)&ext; /* no memset in a fixture's image */
        for (uint32_t k = 0; k < sizeof ext / 4; k++)
            z[k] = 0;
        ext.machine = key;
        ext.first = first;
        ext.count = n;
        for (uint32_t k = 0; k < n; k++) {
            dk_ext_row *r = &ext.rows[k];
            r->max = 127 << 8;
            r->display = DK_EXT_DISPLAY(DK_EXT_INT, 0, DK_EXT_NO_LIST);
            label(r->name, 'E', first + k);
            label(r->short_name, 'E', first + k);
        }
        dk_ext_rows_add(ctx, &ext);
    }
}

static int32_t init(dk_module_ctx *ctx)
{
    const uint32_t *t = synth_decl;
    uint32_t machines = *t++;
    for (uint32_t i = 0; i < machines; i++) {
        char name[8], pname[8];
        uint32_t index = *t++, params = *t++;
        dk_machine *m = dk_module_ctx_add_machine(ctx, index, label(name, 'M', i), name);
        const uint32_t *ps = t;
        t += 3 * params;
        uint32_t e = *t++, key = *t++, page = *t++;
        if (page) {
            dk_page *pg = dk_machine_add_page(m, name, name);
            for (uint32_t j = 0; j < params; j++, ps += 3) {
                dk_param *p = dk_page_add_param(pg, label(pname, 'P', j), pname, ps[2]);
                dk_param_range(p, ps[0], ps[1]);
            }
        }
        add_ext(ctx, key, e);
    }
    return DK_OK;
}

const dk_module_def dk_module = {.init = init};
