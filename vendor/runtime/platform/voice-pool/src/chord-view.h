#include "chord.h"
#include "chord-bank.h"
#include "chord-scale.h"
#include "chord-voice.h"

enum { CH_OFF, CH_ROOT, CH_CENTER, CH_SPREAD, CH_MEMORY };
enum { CH_EDIT, CH_LEARN, CH_STORE };
static struct {
    uint8_t mode, previous, shape, bass, center, root;
    int8_t scale;
} chords = {.previous = CH_ROOT, .center = 64, .scale = -1};
static dk_ui_view *ch_page, *ch_capture;
static uint8_t last_root = 255;
static unsigned ch_step, ch_slot, ch_track, ch_repeat, ch_opening;
static uint64_t ch_keys;
static dk_key ch_exit;
static int8_t ch_turns[9];
static const uint8_t empty_chord[17] = {0};
static uint8_t learned[17], ch_copy[17];
static const char ch_modes[][7] = {"OFF", "ROOT", "CENTER", "SPREAD", "MEM"};
static const char ch_names[][3] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};

static void ch_sync(void)
{
    uint8_t *s = chord_settings();
    if (s) {
        chords.root = s[2];
        chords.scale = (int8_t)s[0];
        if (chords.shape >= chord_shape_count(chord_mask(chords.scale)))
            chords.shape = 0;
    }
}

static void ch_mode(unsigned mode)
{
    if (mode)
        chords.previous = mode;
    chords.mode = mode;
}

static void ch_toggle(void)
{
    ch_mode(chords.mode ? CH_OFF : chords.previous);
    dk_ui_toast(dk_ui_core_handle(), chords.mode ? "CHORD ON" : "CHORD OFF");
}

void chord_learn_note(unsigned t, unsigned pitch)
{
    if (ch_step != CH_LEARN || t != ch_track || pitch > 127 || learned[0] >= 16)
        return;
    for (unsigned i = 1; i <= learned[0]; i++)
        if (learned[i] == pitch)
            return;
    learned[learned[0] + 1] = pitch;
    learned[0]++;
}

unsigned chord_expand(unsigned t, unsigned pitch, uint8_t out[16])
{
    if (!chords.mode || ch_step || t >= 16 || pitch >= 128)
        return 0;
    if (chords.mode == CH_MEMORY) {
        const uint8_t *entry = chord_bank()[pitch & 15];
        if (!entry[0])
            return 17;
        for (unsigned i = 0; i < entry[0]; i++)
            out[i] = entry[i + 1];
        return entry[0];
    }
    last_root = pitch;
    return chord_voice(pitch, chords.root, chord_mask(chords.scale), chords.mode, chords.shape,
                       chords.center, chords.bass, out);
}

int chord_map_trig(unsigned trig)
{
    if (!chords.mode || ch_step || trig >= 16 || !arp_audio(arp_active_track()))
        return -1;
    if (chords.mode == CH_MEMORY)
        return 48 + trig;
    if (trig < 8 && chords.scale >= 0) {
        chords.shape = trig;
        return -2;
    }
    int octave = chord_octave();
    int note = chord_key(chords.root, chords.scale, chords.scale >= 0, octave, trig);
    /* Chord keys span one scale octave. Fold would continue into the next. */
    if (chords.scale >= 0 && note >= 12 * octave + chords.root + 12)
        return -2;
    return note < 0 ? -2 : note;
}

/* Use the close voicing before Spread and before adding the bass. */
static int ch_invert(dk_key k)
{
    if ((chords.mode != CH_CENTER && chords.mode != CH_SPREAD) ||
        (k != DK_KEY_LEFT && k != DK_KEY_RIGHT) || ch_step)
        return 0;
    uint8_t close[16];
    unsigned count = chord_voice(last_root, chords.root, chord_mask(chords.scale), CH_CENTER,
                                 chords.shape, chords.center, 0, close);
    int up = k == DK_KEY_RIGHT;
    int edge = chords.center;
    for (unsigned i = 0; i < count; i++)
        if (!i || (up ? close[i] < edge : close[i] > edge))
            edge = close[i];
    chords.center = clamp(edge + (up ? 7 : -7), 4, 122);
    return 1;
}

static void ch_draw(void *arg, const dk_canvas *c)
{
    (void)arg;
    char b[24];
    c->fill_rect(0, 0, 127, 63, 0);
    arp_center(c, 64, 1,
               ch_step == CH_LEARN   ? "CHORD LEARN"
               : ch_step == CH_STORE ? "SAVE CHORD"
                                     : "CHORDS  2/2");
    c->invert_rect(0, 0, 127, 7);
    if (ch_step == CH_LEARN) {
        for (unsigned i = 0; i < learned[0]; i++) {
            unsigned n = learned[i + 1];
            put_u(put(b, ch_names[n % 12]), n / 12, 1)[0] = 0;
            arp_center(c, 16 + 32 * (i % 4), 11 + 8 * (i / 4), b);
        }
        if (!learned[0])
            arp_center(c, 64, 22, "PLAY NOTES");
        arp_center(c, 64, 45, "FUNC+YES PREVIEW");
        arp_center(c, 64, 55, "YES STORE  NO BACK");
        return;
    }
    if (ch_step == CH_STORE || chords.mode == CH_MEMORY) {
        uint8_t (*bank)[17] = chord_bank();
        for (unsigned i = 0; i < 16; i++) {
            int x = 1 + 16 * (i % 8), y = 12 + 13 * (i / 8);
            put_u(b, i + 1, 2)[0] = 0;
            arp_center(c, x + 7, y, b);
            if (bank[i][0])
                c->invert_rect(x, y - 1, x + 13, y + 6);
            if (i == ch_slot)
                c->fill_rect(x, y + 8, x + 13, y + 8, 1);
        }
        arp_center(c, 64, 41, ch_step ? "SELECT TRIG" : "A:MEMORY");
        arp_center(c, 64, 53,
                   !ch_step                           ? "FUNC+YES LEARN"
                   : ch_slot < 16 && bank[ch_slot][0] ? "YES REPLACE"
                                                      : "YES SAVE");
        return;
    }
    arp_center(c, 16, 12, ch_modes[chords.mode]);
    arp_center(c, 48, 12, chord_shape_name(chord_mask(chords.scale), chords.shape));
    put_u(put(b, "-"), chords.bass, 1)[0] = 0;
    arp_center(c, 80, 12, chords.bass ? b : "OFF");
    put_u(put(b, ch_names[chords.center % 12]), chords.center / 12, 1)[0] = 0;
    arp_center(c, 112, 12, b);
    arp_center(c, 16, 21, "MODE");
    arp_center(c, 48, 21, "SHAPE");
    arp_center(c, 80, 21, "BASS");
    arp_center(c, 112, 21, "CTR");
    arp_center(c, 16, 36, ch_names[chords.root]);
    arp_center(c, 16, 46, "ROOT");
    arp_center(c, 48, 36, chord_scale_name(chords.scale));
    arp_center(c, 48, 46, "SCALE");
    arp_center(c, 96, 36, "FUNC+YES");
    arp_center(c, 96, 46, "LEARN");
}

static void ch_turn(void *arg, uint32_t k, int32_t count)
{
    (void)arg;
    if (!k || k > 6 || ch_step || (chords.mode == CH_MEMORY && k != 1))
        return;
    int d = arp_delta(ch_turns + k, k, count);
    if (!d)
        return;
    uint8_t *s = chord_settings();
    switch (k) {
    case 1:
        ch_mode(clamp(chords.mode + d, 0, CH_MEMORY));
        break;
    case 2:
        chords.shape = clamp(chords.shape + d, 0, chord_shape_count(chord_mask(chords.scale)) - 1);
        break;
    case 3:
        chords.bass = clamp(chords.bass + d, 0, 3);
        break;
    case 4:
        chords.center = clamp(chords.center + d, 4, 122);
        break;
    case 5:
        if (s)
            s[2] = clamp(chords.root + d, 0, 11);
        break;
    case 6:
        if (s)
            s[0] = (uint8_t)clamp(chords.scale + d, -1, 34);
        break;
    }
    ch_sync();
}

static void ch_closed(void *arg)
{
    (void)arg;
    ch_page = 0;
    ch_step = 0;
}

static void ch_save(const uint8_t *entry)
{
    if (ch_slot >= 16)
        return;
    if (!chord_bank_save(ch_slot, entry)) {
        dk_ui_toast(dk_ui_core_handle(), "NOT SAVED");
        return;
    }
    if (ch_step == CH_STORE) {
        ch_step = CH_EDIT;
        ch_mode(CH_MEMORY);
    }
    dk_ui_toast(dk_ui_core_handle(), entry[0] ? "CHORD SAVED" : "CLEARED");
}

static int32_t ch_key(void *arg, dk_key k, uint32_t flags)
{
    (void)arg;
    uint64_t bit = (uint64_t)1 << (k & 63);
    if (!(flags & DK_UI_KEY_DOWN)) {
        if (k == ch_exit) {
            dk_ui_view_close(ch_page);
            return 0;
        }
        int used = (ch_keys & bit) != 0;
        ch_keys &= ~bit;
        return used;
    }
    if (ch_keys & bit)
        return 1;
    int func = BYTE(vp_ed_key_down(DK_KEY_FUNC));
    if (ch_invert(k)) {
        ch_keys |= bit;
        return 1;
    }
    if (k == DK_KEY_TRK || k == DK_KEY_FUNC)
        return 0;
    if (k >= DK_KEY_TRIG1 && k <= DK_KEY_TRIG16) {
        if (BYTE(vp_ed_key_down(DK_KEY_TRK)))
            return 0;
        if (ch_step == CH_STORE)
            ch_slot = k - DK_KEY_TRIG1;
        else if (!BYTE(vp_ed_grid_rec(vp_ed_ui_states()))) {
            if (!ch_step && chords.mode == CH_MEMORY)
                ch_slot = k - DK_KEY_TRIG1;
            return 0;
        }
    } else if (k == DK_KEY_NO) {
        if (ch_step == CH_LEARN && func)
            learned[0] = 0;
        else if (ch_step)
            ch_step--;
        else
            dk_ui_view_close(ch_page);
    } else if (k == DK_KEY_YES) {
        if (ch_step == CH_LEARN) {
            if (func)
                vp_chord_preview(ch_track, learned + 1, learned[0]);
            else if (learned[0]) {
                ch_slot = 16;
                ch_step = CH_STORE;
            }
        } else if (ch_step == CH_STORE)
            ch_save(learned);
        else if (func) {
            learned[0] = 0;
            ch_step = CH_LEARN;
        } else
            ch_toggle();
    } else if (!ch_step && func && chords.mode == CH_MEMORY && ch_slot < 16 &&
               (k == DK_KEY_RECORD || k == DK_KEY_STOP || k == DK_KEY_PLAY)) {
        if (k == DK_KEY_RECORD)
            arp_copy(ch_copy, chord_bank()[ch_slot], 17);
        else if (k == DK_KEY_PLAY)
            ch_save(empty_chord);
        else if (ch_copy[0])
            ch_save(ch_copy);
    } else {
        /* The third FUNC+KB passes through and opens stock page one. */
        if (func && k == DK_KEY_KEYBOARD)
            ch_opening = 1;
        ch_exit = k;
        return 0;
    }
    ch_keys |= bit;
    return 1;
}

static void ch_open(void)
{
    static const dk_ui_view_desc desc = {.draw = ch_draw, .key = ch_key, .closed = ch_closed};
    ch_track = arp_active_track();
    if (!arp_audio(ch_track))
        return;
    ch_slot = 16;
    ch_exit = DK_KEY_NONE;
    ch_keys = 0;
    for (unsigned i = 0; i < 9; i++)
        ch_turns[i] = 0;
    ch_page = dk_ui_view_open(dk_ui_core_handle(), &desc);
    if (ch_page) {
        dk_ui_view_turns(ch_page, ch_turn, 0);
        uint8_t *mode = arp_keyboard_mode();
        if (mode && !*mode && !BYTE(vp_ed_grid_rec(vp_ed_ui_states()))) {
            arp_keyboard = mode;
            *mode = 1;
        }
    }
}

static int32_t ch_capture_key(void *arg, dk_key k, uint32_t flags)
{
    (void)arg;
    if ((flags & DK_UI_KEY_DOWN) && ch_invert(k)) {
        ((uint8_t *)vp_ed_ui_states())[UI_KB_HELD] = 0;
        return 1;
    }
    if (k != DK_KEY_YES || BYTE(vp_ed_key_down(DK_KEY_FUNC)))
        return 0;
    if ((flags & DK_UI_KEY_DOWN) && !ch_repeat) {
        ch_toggle();
        ch_repeat = 1;
        ((uint8_t *)vp_ed_ui_states())[UI_KB_HELD] = 0;
    }
    return 1;
}

/* The first FUNC+KB opens the stock setup, the second closes it. Only
   overlay Chords once the second release has reached the stock handler. */
static void ch_poll(uint32_t ui, unsigned kb)
{
    unsigned func = BYTE(vp_ed_key_down(DK_KEY_FUNC));
    if (!func && ch_opening != 2)
        ch_opening = 0;
    if (ch_page) {
        unsigned t = arp_active_track();
        if (t != ch_track && arp_audio(t)) {
            ch_step = 0;
            ch_track = t;
        }
        return;
    }
    if (!kb && ch_capture) {
        dk_ui_view_close(ch_capture);
        ch_capture = 0;
    }
    if (kb && !g_kb && func)
        ch_opening = ch_opening == 1 ? 2 : 1;
    if (!kb && g_kb && ch_opening == 2) {
        ch_opening = 0;
        ch_open();
    } else if (kb && !g_kb && !func && !BYTE(vp_ed_grid_rec(ui)) && arp_audio(arp_active_track())) {
        static const dk_ui_view_desc capture = {
            .flags = DK_UI_KEY_OVERLAY, .draw = capture_draw, .key = ch_capture_key};
        ch_repeat = 0;
        ch_capture = dk_ui_view_open(dk_ui_core_handle(), &capture);
    }
}
