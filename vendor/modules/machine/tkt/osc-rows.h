/* Static row descriptors for the two oscillator machines. */
#include <dk/core/module.h>
#include <dk/page/ext.h>
#include <dk/page/page.h>
#include <dk/sample/pool.h>
#include "module_ids.h"
#define FM_AT_PARAM 1
#define FM_AT_EXT 2
#define FM_AT_TUNE 3
#define FM_NO_KNOB 0xff
#define FM_NONE (-1)

typedef struct {
    const char *name;
    const char *short_name;
    int32_t min, max, def;
    uint8_t display, flags, list;
    int32_t arg;
    uint8_t at, index;
    uint8_t page, knob;
    uint8_t slot;
    uint8_t fine, lfo;
    int16_t cc, nrpn;
} fm_row;
