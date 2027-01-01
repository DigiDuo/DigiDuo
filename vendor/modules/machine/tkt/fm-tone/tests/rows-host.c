/* Host dump of the FM TONE row table (src/rows.c) as JSON, for tests/rows.test.ts. */
#include <stdio.h>
#include "rows.h"

static void text(const char *s, uint32_t n)
{
    putchar('"');
    for (uint32_t i = 0; i < n; i++)
        putchar(s[i] ? s[i] : '|');
    putchar('"');
}

int main(void)
{
    printf("{\"rows\":[");
    for (uint32_t i = 0; i < FMT_ROWS; i++) {
        const fm_row *r = &fmt_rows[i];
        printf(
            "%s{\"name\":\"%s\",\"short\":\"%s\",\"min\":%d,\"max\":%d,\"def\":%d,\"display\":%u,"
            "\"flags\":%u,\"list\":%u,\"arg\":%d,\"at\":%u,\"index\":%u,\"page\":%u,\"knob\":%u,"
            "\"slot\":%u,\"fine\":%u,\"lfo\":%u,\"cc\":%d,\"nrpn\":%d,\"cc_dn2\":%d,\"nrpn_dn2\":%d}",
            i ? "," : "", r->name, r->short_name, r->min, r->max, r->def, r->display, r->flags,
            r->list, r->arg, r->at, r->index, r->page, r->knob, r->slot, r->fine, r->lfo, r->cc,
            r->nrpn, r->cc_dn2, r->nrpn_dn2);
    }
    printf("],\"lists\":[");
    for (uint32_t l = 0; l < FMT_LISTS; l++) {
        printf("%s{\"count\":%u,\"text\":", l ? "," : "", fmt_list_count[l]);
        text(fmt_list_text[l], fmt_list_len[l] - 1);
        putchar('}');
    }
    printf("],\"params\":%u,\"ext\":%u}\n", FMT_PARAMS, FMT_EXT);
    return 0;
}
