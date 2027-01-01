/* tkt/fm-tone: the 38 FM TONE rows (rows.h). Names, ranges, defaults, flags, CC and NRPN are the Digitone II 1.12 rows (finding 163
   section 1, T1 codes 0xc8..0xed), the pages SYN1..SYN4 its page table (163 section 2), the storage the map of finding 174 section 4.1,
   the CC numbers decision D9 (174 section 6: the DN2 CCs that are Digitakt II track CCs move). Ratios and names of the lists are the
   values the Digitone II manual lists (B.4 FM RATIOS, PHRT). */
#include <dk/page/ext.h>
#include "rows.h"

#define ROW(n_, s_, lo_, hi_, d_, cls_, fl_, li_, a_, at_, i_, pg_, kn_, sl_, fi_, lf_, cc_, nr_,  \
            ccd_, nrd_)                                                                            \
    {.name = n_,                                                                                   \
     .short_name = s_,                                                                             \
     .min = lo_,                                                                                   \
     .max = hi_,                                                                                   \
     .def = d_,                                                                                    \
     .display = cls_,                                                                              \
     .flags = fl_,                                                                                 \
     .list = li_,                                                                                  \
     .arg = a_,                                                                                    \
     .at = at_,                                                                                    \
     .index = i_,                                                                                  \
     .page = pg_,                                                                                  \
     .knob = kn_,                                                                                  \
     .slot = sl_,                                                                                  \
     .fine = fi_,                                                                                  \
     .lfo = lf_,                                                                                   \
     .cc = cc_,                                                                                    \
     .nrpn = nr_,                                                                                  \
     .cc_dn2 = ccd_,                                                                               \
     .nrpn_dn2 = nrd_}

#define NL DK_EXT_NO_LIST
#define P FM_AT_PARAM
#define X FM_AT_EXT
#define NK FM_NO_KNOB
#define NO FM_NONE
#define NRPN(lsb) (128 + (lsb))
#define S DK_EXT_F_SIGN

/* clang-format off: one row per line, the columns of ROW */
const fm_row fmt_rows[FMT_ROWS] = {
    /* SYN1 */
    ROW("Algorithm", "ALGO", 0, 0x700, 0, DK_EXT_INT, 0, NL, 1, X, 0, 0, 0, 25, 0, 1, 40, NRPN(73),
        40, NRPN(73)),
    ROW("Ratio C", "RTOC", 0, 0x1200, 0x300, DK_EXT_TEXT, 0, 0, 0, X, 1, 0, 1, 26, 0, 1, 41,
        NRPN(74), 41, NRPN(74)),
    ROW("Ratio A", "RTOA", 0, 0x2300, 0x300, DK_EXT_TEXT, 0, 1, 0, X, 2, 0, 2, 27, 0, 1, 42,
        NRPN(75), 42, NRPN(75)),
    ROW("Ratio B", "RTOB", 0, 720, 120, DK_EXT_PAIR, 0, 0, 0, X, 3, 0, 3, 28, 1, 1, 43, NRPN(76),
        43, NRPN(76)),
    ROW("Harmonics", "HARM", 0x2500, 0x5900, 0x3f00, DK_EXT_DEC2, 0, NL, 0x3f00, P, 0, 0, 4, 29, 1,
        1, 44, NRPN(77), 44, NRPN(77)),
    ROW("Detune", "DTUN", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, P, 1, 0, 5, 30, 1, 1, 45, NRPN(78),
        45, NRPN(78)),
    ROW("Feedback", "FDBK", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 2, 0, 6, 31, 1, 1, 46, NRPN(79),
        46, NRPN(79)),
    ROW("Mix", "MIX", 0, 0x7f00, 0, DK_EXT_SIGNED, 0, NL, 0x4000, P, 3, 0, 7, 32, 1, 1, 47,
        NRPN(80), 47, NRPN(80)),
    /* SYN2 */
    ROW("A Env Attack", "ATK", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 4, 1, 0, 35, 0, 1, 48,
        NRPN(81), 48, NRPN(81)),
    ROW("A Env Decay", "DEC", 0, 0x7f00, 0x2000, DK_EXT_INT, 0, NL, 0, X, 5, 1, 1, 36, 0, 1, 49,
        NRPN(82), 49, NRPN(82)),
    ROW("A Env End", "END", 0, 0x7f00, 0x7f00, DK_EXT_INT, 0, NL, 0, X, 6, 1, 2, 37, 0, 1, 50,
        NRPN(83), 50, NRPN(83)),
    ROW("A Level", "LEV", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 4, 1, 3, 38, 0, 1, 51, NRPN(84),
        51, NRPN(84)),
    ROW("B Env Attack", "ATK", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 7, 1, 4, 39, 0, 1, 32,
        NRPN(85), 52, NRPN(85)),
    ROW("B Env Decay", "DEC", 0, 0x7f00, 0x2000, DK_EXT_INT, 0, NL, 0, X, 8, 1, 5, 40, 0, 1, 8,
        NRPN(86), 53, NRPN(86)),
    ROW("B Env End", "END", 0, 0x7f00, 0x7f00, DK_EXT_INT, 0, NL, 0, X, 9, 1, 6, 41, 0, 1, 11,
        NRPN(87), 54, NRPN(87)),
    ROW("B Level", "LEV", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 5, 1, 7, 42, 0, 1, 35, NRPN(88),
        55, NRPN(88)),
    /* SYN3 (knob H empty) */
    ROW("A Delay", "ADEL", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 10, 2, 0, 43, 0, 1, 36, NRPN(89),
        56, NRPN(89)),
    ROW("A Trig", "ATRG", 0, 0x100, 0x100, DK_EXT_ONOFF, 0, NL, 0, X, 24, 2, 1, 44, 0, 0, 37,
        NRPN(90), 57, NRPN(90)),
    ROW("A Env Reset", "ARST", 0, 0x100, 0x100, DK_EXT_ONOFF, 0, NL, 0, X, 25, 2, 2, 45, 0, 0, 58,
        NRPN(91), 58, NRPN(91)),
    ROW("Phase Reset", "PHRT", 0, 0x400, 0x100, DK_EXT_TEXT, 0, 2, 0, X, 26, 2, 3, 33, 0, 0, 59,
        NRPN(92), 59, NRPN(92)),
    ROW("B Delay", "BDEL", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 11, 2, 4, 46, 0, 1, 60, NRPN(93),
        60, NRPN(93)),
    ROW("B Trig", "BTRG", 0, 0x100, 0x100, DK_EXT_ONOFF, 0, NL, 0, X, 27, 2, 5, 47, 0, 0, 61,
        NRPN(94), 61, NRPN(94)),
    ROW("B Env Reset", "BRST", 0, 0x100, 0x100, DK_EXT_ONOFF, 0, NL, 0, X, 28, 2, 6, 48, 0, 0, 62,
        NRPN(95), 62, NRPN(95)),
    /* SYN4 (knob E empty) */
    ROW("Ratio C Offset", "COFF", 0, 0x7ffe, 0x4000, DK_EXT_MILLI, S, NL, 0, X, 12, 3, 0, 58, 1, 1,
        63, NRPN(97), 70, NRPN(97)),
    ROW("Ratio A Offset", "AOFF", 0, 0x7ffe, 0x4000, DK_EXT_MILLI, S, NL, 0, X, 13, 3, 1, 59, 1, 1,
        39, NRPN(98), 71, NRPN(98)),
    ROW("Ratio B1 Offset", "B1OF", 0, 0x7ffe, 0x4000, DK_EXT_MILLI, S, NL, 0, X, 14, 3, 2, 60, 1, 1,
        67, NRPN(99), 72, NRPN(99)),
    ROW("Ratio B2 Offset", "B2OF", 0, 0x7ffe, 0x4000, DK_EXT_MILLI, S, NL, 0, X, 15, 3, 3, 61, 1, 1,
        68, NRPN(105), 73, NRPN(100)),
    ROW("Key Tracking A", "KSA", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 29, 3, 5, 62, 0, 0, 69,
        NRPN(102), 75, NRPN(102)),
    ROW("Key Tracking B1", "KSB1", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 30, 3, 6, 63, 0, 0, 96,
        NRPN(103), 76, NRPN(103)),
    ROW("Key Tracking B2", "KSB2", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 31, 3, 7, 64, 0, 0, 97,
        NRPN(104), 77, NRPN(104)),
    /* the macro rows: no knob, CC or NRPN on the DN2; LFO and mod destinations only */
    ROW("Pitch All", "PITCH", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 16, NK, NK, 50, 0,
        1, NO, NO, NO, NO),
    ROW("Pitch A and B2", "P2A4", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 17, NK, NK,
        51, 0, 1, NO, NO, NO, NO),
    ROW("Ratio All", "RALL", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 18, NK, NK, 52, 0,
        1, NO, NO, NO, NO),
    ROW("AB Level", "LVAB", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 19, NK, NK, 53, 0,
        1, NO, NO, NO, NO),
    ROW("AB Attack", "ATAB", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 20, NK, NK, 54, 0,
        1, NO, NO, NO, NO),
    ROW("AB Decay", "DCAB", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 21, NK, NK, 55, 0,
        1, NO, NO, NO, NO),
    ROW("AB End", "EDAB", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 22, NK, NK, 56, 0, 1,
        NO, NO, NO, NO),
    ROW("AB Delay", "DEAB", 0, 0x7f00, 0x4000, DK_EXT_SIGNED, 0, NL, 0x4000, X, 23, NK, NK, 57, 0,
        1, NO, NO, NO, NO),
};
/* clang-format on */

static const char ratios_c[] = "0.25\0"
                               "0.50\0"
                               "0.75\0"
                               "1.00\0"
                               "2.00\0"
                               "3.00\0"
                               "4.00\0"
                               "5.00\0"
                               "6.00\0"
                               "7.00\0"
                               "8.00\0"
                               "9.00\0"
                               "10.0\0"
                               "11.0\0"
                               "12.0\0"
                               "13.0\0"
                               "14.0\0"
                               "15.0\0"
                               "16.0";
static const char ratios_a[] = "0.25\0"
                               "0.50\0"
                               "0.75\0"
                               "1.00\0"
                               "1.25\0"
                               "1.50\0"
                               "1.75\0"
                               "2.00\0"
                               "2.25\0"
                               "2.50\0"
                               "2.75\0"
                               "3.00\0"
                               "3.25\0"
                               "3.50\0"
                               "3.75\0"
                               "4.00\0"
                               "4.25\0"
                               "4.50\0"
                               "4.75\0"
                               "5.00\0"
                               "5.50\0"
                               "6.00\0"
                               "6.50\0"
                               "7.00\0"
                               "7.50\0"
                               "8.00\0"
                               "8.50\0"
                               "9.00\0"
                               "9.50\0"
                               "10.0\0"
                               "11.0\0"
                               "12.0\0"
                               "13.0\0"
                               "14.0\0"
                               "15.0\0"
                               "16.0";
static const char phase_resets[] = "OFF\0"
                                   "ALL\0"
                                   "C\0"
                                   "A+B1+B2\0"
                                   "A+B2";

const char *const fmt_list_text[FMT_LISTS] = {ratios_c, ratios_a, phase_resets};
const uint32_t fmt_list_len[FMT_LISTS] = {sizeof ratios_c, sizeof ratios_a, sizeof phase_resets};
const uint32_t fmt_list_count[FMT_LISTS] = {19, 36, 5};

const char *const fmt_page_title[FMT_PAGES] = {"SYN1", "SYN2", "SYN3", "SYN4"};
