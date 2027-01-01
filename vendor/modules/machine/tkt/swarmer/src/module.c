/* Parameters in Digitone II 1.12 slot order. */
#include "../../osc-rows.h"
#include "panel.h"
#define KEY "tkt/swarmer:swarmer"
#define OSC_ID DK_MACHINE_ID_SWARMER
#define OSC_TITLE "SWARMER"
#define OSC_ABBR "SWM"
#define OSC_PAGES 1
#define OSC_ROWS 8
#define OSC_EXT 1
static const char *const osc_page_title[OSC_PAGES] = {"Swarmer"};
static const fm_row osc_rows[OSC_ROWS] = {
    {"Tune", "TUNE", 1024, 31744, 16384, DK_EXT_DEC2, 0, DK_EXT_NO_LIST, 16384, FM_AT_TUNE, 0, 0, 0,
     25, 1, 1, 40, 201},
    {"Swarm Detune", "DET", 0, 32512, 17920, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 0, 0, 2,
     26, 0, 1, 42, 203},
    {"Main Waveform", "MAIN", 0, 30720, 20480, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 1, 0,
     5, 27, 0, 1, 45, 206},
    {"Swarm Waveform", "SWRM", 0, 30720, 20480, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 2, 0,
     1, 28, 0, 1, 41, 202},
    {"Swarm Mix", "MIX", 0, 32512, 32512, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 3, 0, 3,
     29, 0, 1, 43, 204},
    {"Main Octave", "M.OCT", 0, 512, 512, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_EXT, 0, 0, 4, 30,
     0, 1, 44, 205},
    {"Swarm Animation", "ANIM", 0, 32512, 3840, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 4, 0,
     6, 31, 0, 1, 46, 207},
    {"Noise Modulation", "N.MOD", 0, 32512, 5120, DK_EXT_INT, 0, DK_EXT_NO_LIST, 0, FM_AT_PARAM, 5,
     0, 7, 32, 0, 1, 47, 208},
};

#include "../../osc-module.h"
