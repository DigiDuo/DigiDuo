/* Parameters in Digitone II 1.12 slot order. CC 52..57 already belong
   to the Digitakt track. Use the FM machines' assignments (finding 186). */
#include "../../osc-rows.h"
#include "panel.h"
#define KEY "tkt/wavetone:wavetone"
#define OSC_ID DK_MACHINE_ID_WAVETONE
#define OSC_TITLE "WAVETONE"
#define OSC_ABBR "WVT"
#define OSC_PAGES 3
#define OSC_ROWS 25
#define OSC_EXT 19
static const char *const osc_page_title[OSC_PAGES] = {"WaveTone (1/3)", "WaveTone (2/3)",
                                                      "WaveTone (3/3)"};
static const fm_row osc_rows[OSC_ROWS] = {
    {"Osc1 Tune", "TUN1", 1024, 31744, 16384, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 16384, FM_AT_EXT, 0,
     0, 0, 25, 1, 1, 40, 201},
    {"Osc1 Waveform", "WAV1", 0, 30720, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 0, 0, 1,
     26, 0, 1, 41, 202},
    {"Osc1 Wave Table", "TBL1", 0, 256, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 1, 1, 1, 27,
     0, 1, 49, 210},
    {"Osc1 Lin Offset", "OFS1", 0, 25600, 12800, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 12800,
     FM_AT_PARAM, 1, 1, 0, 28, 0, 1, 48, 209},
    {"Osc1 Phase Dist", "PD1", 0, 25600, 12800, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 12800,
     FM_AT_PARAM, 2, 0, 2, 29, 0, 1, 42, 203},
    {"Osc1 Level", "LEV1", 0, 32512, 25600, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 3, 0, 3,
     30, 1, 1, 43, 204},
    {"Osc2 Tune", "TUN2", 1024, 31744, 16384, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 16384, FM_AT_PARAM, 4,
     0, 4, 31, 1, 1, 44, 205},
    {"Osc2 Waveform", "WAV2", 0, 30720, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 5, 0, 5,
     32, 0, 1, 45, 206},
    {"Osc2 Wave Table", "TBL2", 0, 256, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 2, 1, 5, 33,
     0, 1, 8, 214},
    {"Osc2 Lin Offset", "OFS2", 0, 25600, 12800, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 12800, FM_AT_EXT,
     3, 1, 4, 34, 0, 1, 32, 213},
    {"Osc2 Phase Dist", "PD2", 0, 25600, 12800, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 12800, FM_AT_EXT,
     4, 0, 6, 35, 0, 1, 46, 207},
    {"Osc2 Level", "LEV2", 0, 32512, 25600, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 5, 0, 7,
     36, 1, 1, 47, 208},
    {"Osc Mod", "MOD", 0, 768, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 6, 1, 2, 37, 0, 1,
     50, 211},
    {"Osc Drift", "DRIF", 0, 32512, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 7, 1, 7, 38, 0,
     1, 35, 216},
    {"Osc Phase Reset", "RSET", 0, 512, 256, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 8, 1, 3,
     39, 0, 1, 51, 212},
    {"Noise Attack", "ATK", 0, 32512, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 9, 2, 0, 40,
     0, 1, 36, 217},
    {"Noise Hold Time", "HOLD", 0, 32512, 32512, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 10, 2,
     1, 41, 0, 1, 37, 218},
    {"Noise Decay", "DEC", 0, 32512, 32512, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 11, 2, 2,
     42, 0, 1, 58, 219},
    {"Noise Level", "NLEV", 0, 32512, 0, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 12, 2, 3, 43,
     1, 1, 59, 220},
    {"Noise Filt Base", "BASE", 0, 32512, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 13, 2, 4,
     44, 0, 1, 60, 221},
    {"Noise Filt Width", "WDTH", 0, 32512, 32512, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 14,
     2, 5, 45, 0, 1, 61, 222},
    {"Noise Type", "TYPE", 0, 512, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 15, 2, 6, 46, 0,
     1, 62, 223},
    {"Noise Character", "CHAR", 0, 32512, 0, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 16, 2, 7,
     47, 0, 1, 63, 224},
    {"Master Tune", "MAST", 0, 32512, 16384, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 16384, FM_AT_EXT, 17,
     255, 255, 48, 0, 1, -1, -1},
    {"Master Fine", "FINE", 0, 32512, 16384, DK_EXT_SIGNED, 0, DK_EXT_NO_LIST, 16384, FM_AT_EXT, 18,
     255, 255, 49, 0, 1, -1, -1},
};

#include "../../osc-module.h"
