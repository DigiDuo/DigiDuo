#include "../vendor/sdk/include/dk/platform/canvas.h"
#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

static uint8_t storage[256];
static int length;

static int dkrt_settings_put(const uint8_t *key, const uint8_t *src, unsigned n)
{
    assert(key[0] == 'k' && n <= sizeof storage);
    memcpy(storage, src, n);
    length = n;
    return 0;
}

static int dk_app_settings_get(const char *key, uint8_t *dst, unsigned n)
{
    if (key[1] != 'h' || !length)
        return -68;
    assert(n >= (unsigned)length);
    memcpy(dst, storage, length);
    return length;
}

#include "../vendor/runtime/apps/digikit-menu/src/keyboard-ui.h"

int main(void)
{
    kb_setup s = {0};
    char key[41] = "ch1/0000";
    uint8_t stock[] = {255, 0, 0};
    kb_panel p = {.live = &s, .stock = stock, .key = key, .shape_count = 12};
    keyboard_ui.sync(&p);
    assert(!s.mode && !s.folded);
    keyboard_ui.turn(&p, 5, 1);
    assert(!s.mode && s.folded);
    for (int mode = 1; mode <= 4; ++mode) {
        keyboard_ui.turn(&p, 5, 1);
        assert(s.mode == mode);
    }
    keyboard_ui.turn(&p, 6, 3);
    assert(s.transpose == 3 && stock[2] == 0);
    keyboard_ui.turn(&p, 5, -3);
    keyboard_ui.turn(&p, 4, -1);
    keyboard_ui.turn(&p, 8, 1);
    keyboard_ui.turn(&p, 6, 7);
    keyboard_ui.turn(&p, 7, 1);
    keyboard_ui.sync(&p);
    assert(s.mode == CH_ROOT && s.bass == 1 && s.shape == 1);
    p.track = 1;
    keyboard_ui.sync(&p);
    assert(!s.mode && s.root == 7 && s.scale == 0);
    p.held = 1;
    keyboard_ui.turn(&p, 6, 1);
    keyboard_ui.turn(&p, 7, 1);
    p.held = 0;
    keyboard_ui.turn(&p, 6, 2);
    keyboard_ui.turn(&p, 7, 3);
    keyboard_ui.sync(&p);
    assert(s.root == 2 && s.scale == 2 && stock[2] == 7 && stock[0] == 0);
    p.track = 0;
    keyboard_ui.sync(&p);
    assert(s.mode == CH_ROOT && s.bass == 1 && s.root == 0 && s.scale == -1);
    key[1] = 'z';
    keyboard_ui.sync(&p);
    assert(!s.mode);
    key[1] = 'h';
    keyboard_ui.sync(&p);
    assert(s.mode == CH_ROOT && s.bass == 1);
}
