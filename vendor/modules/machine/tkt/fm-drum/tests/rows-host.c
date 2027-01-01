/* Host dump of the FM DRUM row table (src/rows.c) as JSON, for tests/rows.test.ts. */
#include <stdio.h>
#include "rows.h"

int main(void)
{
    printf("{\"rows\":[");
    for (uint32_t i = 0; i < FMD_ROWS; i++) {
        const fm_row *r = &fmd_rows[i];
        printf(
            "%s{\"name\":\"%s\",\"short\":\"%s\",\"min\":%d,\"max\":%d,\"def\":%d,\"display\":%u,"
            "\"flags\":%u,\"list\":%u,\"arg\":%d,\"at\":%u,\"index\":%u,\"page\":%u,\"knob\":%u,"
            "\"slot\":%u,\"fine\":%u,\"lfo\":%u,\"cc\":%d,\"nrpn\":%d,\"cc_dn2\":%d,\"nrpn_dn2\":%d}",
            i ? "," : "", r->name, r->short_name, r->min, r->max, r->def, r->display, r->flags,
            r->list, r->arg, r->at, r->index, r->page, r->knob, r->slot, r->fine, r->lfo, r->cc,
            r->nrpn, r->cc_dn2, r->nrpn_dn2);
    }
    printf("],\"params\":%u,\"ext\":%u}\n", FMD_PARAMS, FMD_EXT);
    return 0;
}
