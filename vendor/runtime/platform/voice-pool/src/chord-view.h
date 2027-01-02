#include "chord.h"
#include "chord-bank.h"
#include "chord-scale.h"
#include "chord-voice.h"

#include "keyboard.h"
#define KB_DEFINE_LABELS
#include "keyboard-labels.h"
static kb_setup chords = {.previous = CH_ROOT, .center = 64, .scale = -1};
static const kb_ui *keyboard;
static kb_panel panel = {.live = &chords, .labels = kb_labels};
void vp_keyboard_bind(uint32_t fn) { keyboard = (const kb_ui *)(uintptr_t)fn; }

static dk_ui_view *ch_page;
static uint8_t last_root = 255;
static unsigned ch_step, ch_slot, ch_track, ch_opening, ch_entry_func;
static uint64_t ch_keys;
static dk_key ch_exit;
static int ch_kb_modified;
static unsigned ch_position_until;
static int8_t ch_turns[9];
static const uint8_t empty_chord[17] = {0};
static uint8_t learned[17], ch_copy[17];
static void ch_sync(void)
{
    if (!keyboard || !chord_current)
        return;
    panel.stock = chord_settings();
    panel.key = chord_current->key;
    panel.track = arp_active_track();
    keyboard->sync(&panel);
    panel.shape_count = chord_shape_count(chord_mask(chords.scale));
    if (chords.shape >= panel.shape_count)
        chords.shape = 0;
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
            out[i] = clamp(entry[i + 1] + chords.transpose, 0, 127);
        return entry[0];
    }
    last_root = pitch;
    return chord_voice(pitch, chords.root, chord_mask(chords.scale), chords.mode, chords.shape,
                       chords.center, chords.bass, out);
}

int chord_map_trig(unsigned trig)
{
    if (!keyboard || !panel.stock || ch_step || trig >= 16 || !arp_audio(arp_active_track()))
        return -1;
    if (!chords.mode) {
        int n = chord_key(chords.root, chords.scale, chords.folded, chord_octave(), trig);
        return n < 0 ? -2 : n;
    }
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
    if (BYTE(vp_ed_key_down(DK_KEY_KEYBOARD))) {
        chords.center = clamp(chords.center + (k == DK_KEY_RIGHT ? 1 : -1), 4, 122);
        return 1;
    }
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
    panel.slot = ch_slot;
    panel.step = ch_step;
    panel.learned = learned;
    panel.octave = chord_octave();
    panel.shape = chord_shape_name(chord_mask(chords.scale), chords.shape);
    panel.lit = 0;
    panel.held = !ch_entry_func && BYTE(vp_ed_key_down(DK_KEY_FUNC));
    panel.show_position = (int32_t)(ch_position_until - dkrt_blocks()) > 0;
    panel.occupied = 0;
    uint8_t (*bank)[17] = chord_bank();
    for (unsigned i = 0; i < 16; i++) {
        if (bank[i][0])
            panel.occupied |= 1u << i;
        if (chords.scale >= 0 && chord_key(chords.root, chords.scale, 0, panel.octave, i) >= 0)
            panel.lit |= 1u << i;
        if (BYTE(vp_ed_key_down(DK_KEY_TRIG1 + i))) {
            int n = chord_key(chords.root, chords.scale,
                              chords.mode ? chords.scale >= 0 : chords.folded, panel.octave, i);
            if (n >= 0)
                panel.held |= 2u << (n % 12);
        }
    }
    keyboard->draw(&panel, c);
}

static void ch_turn(void *arg, uint32_t k, int32_t count)
{
    (void)arg;
    if (k < 4 || k > 8 || ch_step || !panel.stock)
        return;
    int d = arp_delta(ch_turns + k, k, count);
    if (!d)
        return;
    panel.held = !ch_entry_func && BYTE(vp_ed_key_down(DK_KEY_FUNC));
    panel.step = ch_step;
    keyboard->turn(&panel, k, d);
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
        if (k == DK_KEY_FUNC)
            ch_entry_func = 0;
        if (k == DK_KEY_KEYBOARD && ch_kb_modified) {
            if (ch_exit == DK_KEY_KEYBOARD)
                ch_exit = DK_KEY_NONE;
            ch_kb_modified = 0;
            return 0;
        }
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
    /* Repeating the shortcut must not open stock setup behind our view. */
    if (k == DK_KEY_KEYBOARD && func) {
        ch_keys |= bit;
        return 1;
    }
    if (k == DK_KEY_UP || k == DK_KEY_DOWN) {
        if (ch_exit == DK_KEY_KEYBOARD) {
            ch_kb_modified = 1;
            ((uint8_t *)vp_ed_ui_states())[UI_KB_HELD] = 0;
        }
        int step = k == DK_KEY_UP ? 1 : -1;
        if (!ch_step && chords.mode == CH_MEMORY) {
            int next = chords.transpose + 12 * step;
            if (next >= -24 && next <= 24)
                chords.transpose = next;
        } else {
            int octave = chord_octave() + step;
            if (!ch_step && (chords.mode == CH_CENTER || chords.mode == CH_SPREAD)) {
                int next = chords.center + 12 * step;
                if (next < 4 || next > 122 || (unsigned)octave > 9)
                    return 1;
                chords.center = next;
                ch_position_until = dkrt_blocks() + 1500;
            }
            chord_set_octave(octave);
        }
        ch_keys |= bit;
        return 1;
    }
    if (ch_invert(k)) {
        ch_position_until = dkrt_blocks() + 1500;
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
    ch_position_until = dkrt_blocks();
    /* Only a fresh FUNC press should show per-track/pattern configuration. */
    ch_entry_func = BYTE(vp_ed_key_down(DK_KEY_FUNC));
    ch_exit = DK_KEY_NONE;
    ch_kb_modified = 0;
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

/* Plain KEYBOARD presses and releases always go through the native walker.
   Only take a matching shortcut, including its repeats and eventual release. */
int vp_chord_shortcut(uint32_t k, uint32_t flags)
{
    static unsigned taken;
    if (k != DK_KEY_KEYBOARD && k != DK_KEY_YES && k != DK_KEY_LEFT && k != DK_KEY_RIGHT)
        return 0;
    unsigned bit = 1u << k;
    if (taken & bit) {
        if (!(flags & DK_UI_KEY_DOWN))
            taken &= ~bit;
        return 1;
    }
    if (!(flags & DK_UI_KEY_DOWN) || !g_polling || g_view || ch_page || arp_view || arp_pending ||
        !keyboard)
        return 0;
    int func = BYTE(vp_ed_key_down(DK_KEY_FUNC));
    int trk = BYTE(vp_ed_key_down(DK_KEY_TRK));
    if (k == DK_KEY_KEYBOARD ? !(func || trk) : (func || trk || !BYTE(vp_ed_key_down(DK_KEY_KEYBOARD))))
        return 0;
    uint32_t ui = vp_ed_ui_states();
    if (!ui || !arp_audio(arp_active_track()))
        return 0;
    /* Capture only KB. A temporary overlay can swallow the TRK release
       when both keys come up together, leaving trigs in track select. */
    if (trk) {
        arp_pending = arp_active_track() + 1;
        arp_pressed_at = dkrt_blocks();
    } else if (k == DK_KEY_KEYBOARD)
        ch_opening = 1;
    else if (BYTE(vp_ed_grid_rec(ui)))
        return 0;
    else if (k == DK_KEY_YES)
        ch_toggle();
    else if (!ch_invert(k))
        return 0;
    taken |= bit;
    ((uint8_t *)ui)[UI_KB_HELD] = 0;
    return 1;
}

/* Open outside the key walker after the shortcut is released. */
static void ch_poll(unsigned kb)
{
    if (!kb && ch_opening) {
        ch_opening = 0;
        if (!ch_page)
            ch_open();
    }
    if (ch_entry_func && !BYTE(vp_ed_key_down(DK_KEY_FUNC)))
        ch_entry_func = 0;
    if (ch_page && panel.track != ch_track && arp_audio(panel.track)) {
        ch_step = 0;
        ch_track = panel.track;
    }
}
