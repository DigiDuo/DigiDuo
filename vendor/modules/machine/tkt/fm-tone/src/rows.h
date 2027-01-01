/* tkt/fm-tone: the rows of the Digitone II 1.12 machine FM TONE as the Digitakt II declares them (finding 180 section 2). One table,
   read by the ColdFire declarations (module.c) and by the host check (tests/rows.test.ts, against findings 163 and 174). */
#ifndef FMT_ROWS_H
#define FMT_ROWS_H

#include <stdint.h>

/* Where a row's value lives on the Digitakt II (finding 174 section 4, decision D8). FM_AT_PARAM: a parameter word of the module
   (`index`), whose knob is a stock slot of the sound (26, 27, 31..34). FM_AT_EXT: an extended row (`index` = e, mirror index
   0x47 + e), whose value is in the sound's slab. */
#define FM_AT_PARAM 1
#define FM_AT_EXT 2
#define FM_NO_KNOB 0xff
#define FM_NONE (-1)

/* One row. Names, range, default, fine flag, LFO mask, CC and NRPN are the DN2's T1 row (+0x28, +0x30, +0x08..+0x10, +0x14, +0x24,
   +0x18, +0x1c); `display`, `flags`, `list` and `arg` its formatter as a class of <dk/page/ext.h>; `page` 0..3 and `knob` 0..7 its
   SYN knob (FM_NO_KNOB: none on the DN2 either); `slot` the DN2 slot, which is halfword `slot - 25` of the DSP parameter block
   (fm_tone_params.inc); `cc` and `nrpn` (MSB * 128 + LSB, FM_NONE: none) the Digitakt II's after decision D9. */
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
    int16_t cc_dn2, nrpn_dn2;
} fm_row;

#define FMT_ROWS 38
#define FMT_PARAMS 6
#define FMT_EXT 32
#define FMT_PAGES 4

extern const fm_row fmt_rows[FMT_ROWS];

/* The text lists (NUL-separated entries) and their entry counts: 0 the ratios of C and B1/B2, 1 the ratios of A, 2 the PHRT names. */
#define FMT_LISTS 3
extern const char *const fmt_list_text[FMT_LISTS];
extern const uint32_t fmt_list_len[FMT_LISTS];
extern const uint32_t fmt_list_count[FMT_LISTS];

/* The SYN page titles. */
extern const char *const fmt_page_title[FMT_PAGES];

#endif
