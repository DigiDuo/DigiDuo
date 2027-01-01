/* tkt/fm-drum: the 30 FM DRUM rows (rows.h). Names, ranges, defaults, flags, CC and NRPN are the Digitone II 1.12 rows (finding 165
   section 2, T1 codes 0x107..0x124), the pages its page table (the same section, column page/knob), the storage the map of finding
   174 section 4.2, the CC numbers decision D9 (174 section 6). */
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
#define T FM_AT_TUNE
#define NK FM_NO_KNOB
#define NO FM_NONE
#define NRPN(lsb) (128 + (lsb))
#define S DK_EXT_F_SIGN
#define I DK_EXT_F_INF

/* clang-format off: one row per line, the columns of ROW */
const fm_row fmd_rows[FMD_ROWS] = {
    /* SYN1 */
    ROW("Tune", "TUNE", 0x400, 0x7c00, 0x4000, DK_EXT_DEC2, 0, NL, 0x4000, T, 0, 0, 0, 25, 1, 1, 40,
        NRPN(73), 40, NRPN(73)),
    ROW("Sweep Time", "STIM", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, X, 0, 0, 1, 26, 1, 1, 41,
        NRPN(74), 41, NRPN(74)),
    ROW("Sweep Depth", "SDEP", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 1, 0, 2, 27, 1, 1, 42,
        NRPN(75), 42, NRPN(75)),
    ROW("Algorithm", "ALGO", 0, 0x600, 0, DK_EXT_INT, 0, NL, 1, X, 2, 0, 3, 29, 0, 1, 43, NRPN(76),
        43, NRPN(76)),
    ROW("Operator C Wave", "OP.C", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, P, 0, 0, 4, 31, 1, 1, 44,
        NRPN(77), 44, NRPN(77)),
    ROW("Operator AB Wave", "OP.AB", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, P, 1, 0, 5, 32, 1, 1, 45,
        NRPN(78), 45, NRPN(78)),
    ROW("Feedback", "FDBK", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 2, 0, 6, 30, 1, 1, 46, NRPN(79),
        46, NRPN(79)),
    ROW("Wave Fold", "FOLD", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, P, 3, 0, 7, 28, 1, 1, 47,
        NRPN(80), 47, NRPN(80)),
    /* SYN2: RATIO, DEC, END, MOD of A, then of B (the DN2's knob order) */
    ROW("Ratio A", "RATIO", 0, 0x7f00, 0x200, DK_EXT_RATIO, 0, NL, 0, X, 3, 1, 0, 35, 1, 1, 48,
        NRPN(81), 48, NRPN(81)),
    ROW("Decay A", "DEC", 0, 0x7f00, 0, DK_EXT_DEC1, 0, NL, 0, X, 4, 1, 1, 33, 1, 1, 49, NRPN(82),
        49, NRPN(82)),
    ROW("End A", "END", 0, 0x7f00, 0x4000, DK_EXT_DEC1, 0, NL, 0, X, 5, 1, 2, 34, 1, 1, 50,
        NRPN(83), 50, NRPN(83)),
    ROW("Mod A", "MOD", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 4, 1, 3, 36, 1, 1, 51, NRPN(84), 51,
        NRPN(84)),
    ROW("Ratio B", "RATIO", 0, 0x7f00, 0x800, DK_EXT_RATIO, 0, NL, 0, X, 6, 1, 4, 39, 1, 1, 32,
        NRPN(85), 52, NRPN(85)),
    ROW("Decay B", "DEC", 0, 0x7f00, 0, DK_EXT_DEC1, 0, NL, 0, X, 7, 1, 5, 37, 1, 1, 8, NRPN(86),
        53, NRPN(86)),
    ROW("End B", "END", 0, 0x7f00, 0x4000, DK_EXT_DEC1, 0, NL, 0, X, 8, 1, 6, 38, 1, 1, 11,
        NRPN(87), 54, NRPN(87)),
    ROW("Mod B", "MOD", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, P, 5, 1, 7, 40, 1, 1, 35, NRPN(88), 55,
        NRPN(88)),
    /* SYN3 (knobs E and F empty, as on the DN2) */
    ROW("Body Hold", "HOLD", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, X, 9, 2, 0, 41, 1, 1, 36,
        NRPN(89), 56, NRPN(89)),
    ROW("Body Decay", "DEC", 0, 0x7f00, 0x7f00, DK_EXT_DEC2, I, NL, 0, X, 10, 2, 1, 48, 1, 1, 37,
        NRPN(90), 57, NRPN(90)),
    ROW("Op C Phase", "PH.C", 0, 0x5b00, 0, DK_EXT_INT, 0, NL, 0, X, 11, 2, 2, 50, 0, 1, 58,
        NRPN(91), 58, NRPN(91)),
    ROW("Body Level", "LEV", 0, 0x7f00, 0x7f00, DK_EXT_INT, 0, NL, 0, X, 12, 2, 3, 49, 1, 1, 59,
        NRPN(92), 59, NRPN(92)),
    ROW("Noise Reset", "N.RST", 0, 0x100, 0, DK_EXT_ONOFF, 0, NL, 0, X, 13, 2, 6, 51, 0, 1, 62,
        NRPN(95), 62, NRPN(95)),
    ROW("Noise Ring Mod", "N.RM", 0, 0x100, 0, DK_EXT_ONOFF, 0, NL, 0, X, 14, 2, 7, 52, 0, 1, 63,
        NRPN(96), 63, NRPN(96)),
    /* SYN4 */
    ROW("Noise Hold", "N.HLD", 0, 0x7f00, 0, DK_EXT_DEC2, 0, NL, 0, X, 15, 3, 0, 53, 1, 1, 60,
        NRPN(97), 70, NRPN(97)),
    ROW("Noise Decay", "N.DEC", 0, 0x7f00, 0x4000, DK_EXT_DEC2, I, NL, 0, X, 16, 3, 1, 45, 1, 1, 39,
        NRPN(98), 71, NRPN(98)),
    ROW("Drum Transient", "TRAN", 0, 0x7c00, 0, DK_EXT_DEC2, 0, NL, 0, X, 17, 3, 2, 42, 1, 1, 67,
        NRPN(99), 72, NRPN(99)),
    ROW("Transient Level", "T.LEV", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 18, 3, 3, 47, 1, 1, 68,
        NRPN(105), 73, NRPN(100)),
    ROW("Noise Base", "BASE", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 19, 3, 4, 43, 1, 1, 69,
        NRPN(101), 74, NRPN(101)),
    ROW("Noise Width", "WDTH", 0, 0x7f00, 0x7f00, DK_EXT_INT, 0, NL, 0, X, 20, 3, 5, 44, 1, 1, 96,
        NRPN(102), 75, NRPN(102)),
    ROW("Noise Grain", "GRAN", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 21, 3, 6, 54, 0, 1, 97,
        NRPN(103), 76, NRPN(103)),
    ROW("Noise Level", "N.LEV", 0, 0x7f00, 0, DK_EXT_INT, 0, NL, 0, X, 22, 3, 7, 46, 1, 1, 61,
        NRPN(104), 77, NRPN(104)),
};
/* clang-format on */

const char *const fmd_page_title[FMD_PAGES] = {"SYN1", "SYN2", "SYN3", "SYN4"};
