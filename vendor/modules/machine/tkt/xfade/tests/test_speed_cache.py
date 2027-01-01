"""Check the bar stops and the tempo publisher with the real speed callbacks."""

import shutil
import subprocess

import pytest
from support.paths import REPO_ROOT

HERE = REPO_ROOT / "modules/machine/tkt/xfade"
MAIN = r"""
#include <assert.h>
#include "speed.c"
static uint32_t tempo, writes, words[16];
static int fail = -1;
static int fake, held, value[16];
static dk_param_click_fn *click;
void dk_param_on_click(dk_param *p, dk_param_click_fn *fn, void *a) { click = fn; }
int32_t dk_param_get(uint32_t t, uint32_t w) { assert(w == XFADE_P_SPEED); return value[t]; }
int32_t dk_param_set(uint32_t t, uint32_t w, int32_t v) {
    assert(w == XFADE_P_SPEED);
    if (held) return -1;
    value[t] = v;
    return DK_OK;
}
int32_t dk_selected_track(void) { return 0; }
uint32_t dk_machine_tempo(void) { return tempo; }
void dk_param_step(dk_param *p, dk_param_step_fn *fn, void *a) {}
void dk_param_plain(dk_param *p, dk_param_step_fn *fn, void *a) {}
void dk_param_fine(dk_param *p) {}
int32_t dk_ui_tick(dk_ui *u, dk_ui_tick_fn *fn, void *a, uint32_t ms) { return 0; }
int32_t dk_ui_open(dk_module_ctx *ctx, dk_ui **out) { return -1; }
int32_t dk_dsp_link_open(dk_module_ctx *ctx, dk_dsp_link **out) {
    *out = (dk_dsp_link *)&fake;
    return 0;
}
int32_t dk_dsp_link_page_word_set(dk_dsp_link *l, uint32_t t, uint32_t i, int32_t v) {
    assert(t < 16 && i == 7);
    if ((int)t == fail) return -1;
    writes++;
    words[t] = v;
    return 0;
}
int main(void) {
    xfade_speed_open(0, 0);
    tempo_tick(0);
    assert(!writes);
    tempo = 14400;
    tempo_tick(0);
    tempo_tick(0);
    assert(writes == 16);
    fail = 5;
    tempo = 7200;
    tempo_tick(0);
    assert(writes == 21);
    fail = -1;
    tempo = 14400;
    tempo_tick(0);
    for (unsigned t = 0; t < 16; t++) assert(words[t] == tempo);
    xfade_speed_close();
    xfade_speed_open(0, 0);
    tempo_tick(0);
    assert(writes == 53);

    int32_t stops[XFADE_BARS];
    assert(!track_stops(0, stops));
    seen[0].frames = 96000;
    seen[0].len = 64 * 256;
    assert(track_stops(0, stops) && stops[3] == 8285);
    for (int c = 0; c < XFADE_BARS; c++) assert(stops[c] == 8285 + 8192 * (c - 3));
    value[0] = 16389;
    held = 1;
    click(0, 0);
    assert(value[0] == 16389 && !edit[0].bars);
    held = 0;
    click(0, 0);
    assert(value[0] == (126 << 8) && edit[0].bars && !edit[1].bars);
    for (int n = 125; n >= 122; n--) {
        for (int i = 0; i < 5; i++)
            assert(xfade_speed_plain(0, value[0], 1 * 4096) == value[0]);
        assert(xfade_speed_plain(0, value[0], 0) == value[0]);
        value[0] = xfade_speed_plain(0, value[0], 1);
        assert(value[0] == n << 8);
    }
    assert(xfade_speed_knob(0, value[0]) == 127);
    assert(xfade_speed_plain(0, value[0], 1) == value[0]);
    for (int n = 123; n <= 127; n++) {
        for (int i = 0; i < 5; i++)
            assert(xfade_speed_plain(0, value[0], -1 * 4096) == value[0]);
        assert(xfade_speed_plain(0, value[0], 0) == value[0]);
        value[0] = xfade_speed_plain(0, value[0], -1);
        assert(value[0] == n << 8);
    }
    assert(xfade_speed_knob(0, value[0]) == 0);
    for (int i = 0; i < 12; i++)
        assert(xfade_speed_step(0, value[0], -1) == value[0]);
    for (int i = 0; i < 5; i++)
        assert(xfade_speed_plain(0, value[0], 1) == value[0]);
    click(0, 0);
    click(0, 0);
    for (int i = 0; i < 5; i++)
        assert(xfade_speed_plain(0, value[0], 1) == value[0]);
    assert(xfade_speed_plain(0, value[0], 1) == (125 << 8));
    click(0, 0);
    assert(value[0] == 16389 && !edit[0].bars);
    seen[0].frames = 192000;
    assert(track_stops(0, stops) && stops[3] == 8285 + 8192);
    tempo = 7200;
    assert(track_stops(0, stops) && stops[3] == 8285);
    seen[0].start = 95 * 256; /* end clamped to 127 */
    assert(track_stops(0, stops) && stops[3] == 8285 - 8192);
    seen[0].start = 127 * 256;
    assert(!track_stops(0, stops) && !track_stops(15, stops));
    return 0;
}
"""


@pytest.mark.skipif(shutil.which("cc") is None, reason="no host C compiler")
def test_tempo_and_bar_stops(tmp_path):
    source = tmp_path / "main.c"
    source.write_text(MAIN)
    binary = tmp_path / "speed"
    subprocess.run(
        [
            "cc",
            "-std=c11",
            "-Wall",
            "-Werror",
            "-fsanitize=address,undefined",
            "-I",
            str(HERE / "src"),
            "-I",
            str(REPO_ROOT / "sdk/include"),
            str(source),
            str(HERE / "src/speed_sweep.c"),
            "-o",
            str(binary),
        ],
        check=True,
    )
    subprocess.run([str(binary)], check=True)
